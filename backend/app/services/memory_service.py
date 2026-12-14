import math
import re
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import or_, select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from voonie.backend.app.db.models import DiaryArtifact, DiaryEntry, Job, MemoryItem, User
from voonie.backend.app.models.schemas import MemoryContextItem
from voonie.backend.app.providers.embeddings import EmbeddingProvider


def tokens(text: str) -> list[str]:
    normalized = re.sub(r"\s+", "", text.lower())
    latin = re.findall(r"[a-z0-9]+", normalized)
    han = [char for char in normalized if "\u4e00" <= char <= "\u9fff"]
    bigrams = ["".join(han[index:index + 2]) for index in range(len(han) - 1)]
    return latin + han + bigrams


def cosine(left: list[float], right: list[float]) -> float:
    if not left or len(left) != len(right):
        return 0.0
    left_norm = math.sqrt(sum(value * value for value in left))
    right_norm = math.sqrt(sum(value * value for value in right))
    if not left_norm or not right_norm:
        return 0.0
    return sum(a * b for a, b in zip(left, right)) / (left_norm * right_norm)


def excerpt(text: str, terms: list[str], size: int = 600) -> str:
    if len(text) <= size:
        return text
    matches = [(len(term), text.lower().find(term)) for term in set(terms) if len(term) > 1 and term in text.lower()]
    position = max(matches, default=(0, 0))[1]
    start = max(0, position - 120)
    return ("…" if start else "") + text[start:start + size] + ("…" if start + size < len(text) else "")


def resolve_past_date(
    now: datetime,
    month: int,
    day: int,
    year: int | None = None,
    tz_name: str = "Asia/Shanghai",
) -> date:
    """Resolve an explicit or yearless month/day to the most recent past/current date."""
    if year is not None:
        return date(year, month, day)
    today = (now if now.tzinfo else now.replace(tzinfo=timezone.utc)).astimezone(ZoneInfo(tz_name)).date()
    candidate_year = today.year
    while candidate_year >= 1:
        try:
            candidate = date(candidate_year, month, day)
        except ValueError:
            candidate_year -= 1
            continue
        if candidate <= today:
            return candidate
        candidate_year -= 1
    raise ValueError("Invalid date")


class MemoryService:
    def __init__(self, embedding_provider: EmbeddingProvider) -> None:
        self.embedding_provider = embedding_provider

    async def _fts_candidate_keys(
        self,
        db: AsyncSession,
        user_id: str,
        lookup_tokens: set[str],
    ) -> set[str] | None:
        """Use SQLite FTS5 as a fast pre-filter when available; return None to fall back."""
        bind = db.get_bind()
        if bind is None or bind.dialect.name != "sqlite":
            return None
        safe_terms = [re.sub(r"[^0-9a-zA-Z\u4e00-\u9fff]", "", t) for t in lookup_tokens]
        safe_terms = [t for t in safe_terms if t]
        if not safe_terms:
            return None
        safe_terms = sorted(dict.fromkeys(safe_terms), key=lambda t: (-len(t), t))[:24]
        try:
            async with db.begin_nested():
                await self._sync_index(db, user_id)
                expr = " OR ".join(f'"{term}"' for term in safe_terms)
                matches = await db.scalars(text(
                    "SELECT item_key FROM diary_search_fts WHERE user_id=:uid "
                    "AND diary_search_fts MATCH :expr LIMIT 401"
                ), {"uid": user_id, "expr": expr})
                keys = matches.all()
                # Preserve semantic fallback and bound SQLite parameter counts.
                return set(keys) if 0 < len(keys) <= 400 else None
        except SQLAlchemyError:
            return None

    async def _sync_index(self, db: AsyncSession, user_id: str) -> None:
        sources = {"entry": DiaryEntry, "artifact": DiaryArtifact, "memory": MemoryItem}
        params = {"uid": user_id}
        if not await db.scalar(text("SELECT 1 FROM sqlite_master WHERE type='table' AND name='diary_fts_ready_v2'")):
            await db.execute(text("CREATE VIRTUAL TABLE IF NOT EXISTS diary_search_fts "
                                  "USING fts5(item_key UNINDEXED, user_id UNINDEXED, token_text)"))
            await db.execute(text("CREATE TABLE IF NOT EXISTS diary_fts_dirty "
                                  "(uid TEXT, kind TEXT, source_id TEXT, PRIMARY KEY(uid,kind,source_id))"))
            await db.execute(text("CREATE TABLE IF NOT EXISTS diary_fts_map "
                                  "(rid INTEGER PRIMARY KEY, uid TEXT, kind TEXT, source_id TEXT, "
                                  "UNIQUE(uid,kind,source_id))"))
            # Queue identifiers only. Tokenization remains identical to ranking.
            for kind, model in sources.items():
                for event, refs in (("insert", ["NEW"]), ("update", ["OLD", "NEW"]), ("delete", ["OLD"])):
                    actions = " ".join(
                        f"INSERT INTO diary_fts_dirty VALUES ({ref}.user_id, '{kind}', {ref}.id) "
                        "ON CONFLICT DO NOTHING;" for ref in refs
                    )
                    await db.execute(text(
                        f"CREATE TRIGGER IF NOT EXISTS diary_fts_{kind}_{event} "
                        f"AFTER {event} ON {model.__tablename__} BEGIN {actions} END"
                    ))
            await db.execute(text("CREATE TABLE IF NOT EXISTS diary_fts_ready_v2 (uid TEXT PRIMARY KEY)"))
            await db.execute(text(
                "CREATE TRIGGER IF NOT EXISTS diary_fts_remove_user AFTER DELETE ON users BEGIN "
                "DELETE FROM diary_search_fts WHERE user_id=OLD.id; "
                "DELETE FROM diary_fts_map WHERE uid=OLD.id; "
                "DELETE FROM diary_fts_dirty WHERE uid=OLD.id; "
                "DELETE FROM diary_fts_ready_v2 WHERE uid=OLD.id; END"
            ))

        ready = await db.scalar(text("SELECT 1 FROM diary_fts_ready_v2 WHERE uid=:uid"), params)
        if ready and not await db.scalar(text("SELECT 1 FROM diary_fts_dirty WHERE uid=:uid LIMIT 1"), params):
            return
        # Acquire the writer before taking the dirty set so a concurrent edit
        # cannot be acknowledged without indexing its contents.
        await db.execute(text("INSERT OR IGNORE INTO diary_fts_ready_v2 VALUES (:uid)"), params)
        if not ready:
            await db.execute(text("DELETE FROM diary_search_fts WHERE user_id=:uid"), params)
        else:
            await db.execute(text(
                "DELETE FROM diary_search_fts WHERE rowid IN (SELECT -m.rid FROM diary_fts_dirty d "
                "CROSS JOIN diary_fts_map m ON m.uid=d.uid AND m.kind=d.kind AND m.source_id=d.source_id "
                "WHERE d.uid=:uid)"
            ), params)
            await db.execute(text(
                "DELETE FROM diary_fts_map WHERE (uid,kind,source_id) IN "
                "(SELECT uid,kind,source_id FROM diary_fts_dirty WHERE uid=:uid)"
            ), params)
        for kind, model in sources.items():
            stmt = select(model).where(model.user_id == user_id).execution_options(populate_existing=True)
            if ready:
                pending = text("SELECT source_id FROM diary_fts_dirty WHERE uid=:uid AND kind=:kind")
                args = {**params, "kind": kind}
                stmt = stmt.where(model.id.in_(pending.bindparams(**args)))
            stream = await db.stream_scalars(stmt.execution_options(yield_per=100))
            async for batch in stream.partitions(100):
                rows = []
                for item in batch:
                    if kind == "entry":
                        if item.status != "confirmed":
                            continue
                        label = item.emotion_json.get("label", "记录") if isinstance(item.emotion_json, dict) else "记录"
                        content = f"{item.title or ''} {item.redacted_text} {label}"
                    elif kind == "artifact":
                        content = f"{item.title} {item.transcript_redacted or item.companion_note} {item.emotion_label}"
                    else:
                        if item.artifact_id:
                            continue
                        content = f"{item.title} {item.summary} {' '.join(item.tags_json or [])} {item.emotion}"
                    rows.append({"key": f"{kind}:{item.id}", "uid": user_id, "kind": kind,
                                 "id": item.id, "tokens": " ".join(tokens(content))})
                if rows:
                    # Legacy FTS rows use positive automatic IDs. Reserve negative
                    # rowids for the new mapping so no legacy row can collide.
                    await db.execute(text(
                        "INSERT INTO diary_fts_map(uid,kind,source_id) VALUES (:uid,:kind,:id)"
                    ), rows)
                    await db.execute(text(
                        "INSERT INTO diary_search_fts(rowid,item_key,user_id,token_text) "
                        "SELECT -rid,:key,:uid,:tokens FROM diary_fts_map "
                        "WHERE uid=:uid AND kind=:kind AND source_id=:id"
                    ), rows)
        await db.execute(text("DELETE FROM diary_fts_dirty WHERE uid=:uid"), params)

    async def search(
        self,
        db: AsyncSession,
        user_id: str,
        query: str,
        *,
        limit: int = 5,
        now: datetime | None = None,
    ) -> list[MemoryContextItem]:
        memory_opt_in = await db.scalar(select(User.memory_opt_in).where(User.id == user_id))
        if not memory_opt_in:
            return []

        if limit <= 0:
            return []
        limit = min(limit, 10)
        now = now or datetime.now(timezone.utc)
        earliest = any(word in query for word in ("第一篇", "最早", "最初的日记"))
        latest = any(word in query for word in ("最新", "最近", "上次", "最后一篇"))
        requested_date = None
        date_match = re.search(r"(?:(\d{4})[年/.-])?(\d{1,2})[月/.-](\d{1,2})(?:日|号)?", query)
        if date_match:
            try:
                year_val = int(date_match[1]) if date_match[1] else None
                requested_date = resolve_past_date(now, int(date_match[2]), int(date_match[3]), year=year_val).isoformat()
            except ValueError:
                return []
        else:
            for label, days in (("前天", 2), ("昨天", 1), ("今天", 0)):
                if label in query:
                    requested_date = (now.astimezone(ZoneInfo("Asia/Shanghai")) - timedelta(days=days)).date().isoformat()
                    break

        # Rank the full account history in small database batches, keeping only 120
        # candidates in memory. No recent-50 horizon and no additional model call.
        meaningful = re.sub(r"我想|回顾|日记|记录|之前|以前|过去|事情|什么|时候|那天|提到|写了|最新|最近|上次|第一篇|最后一篇|最早|最初|一篇|回忆|我的|我|的|请|帮我", "", query)
        lookup = set(tokens(meaningful))
        latest_only = latest and not lookup
        fts_keys: set[str] | None = None
        if lookup and not (earliest or latest or requested_date is not None):
            fts_keys = await self._fts_candidate_keys(db, user_id, lookup)
        pool: dict[str, dict] = {}

        def offer(candidate: dict, key: str, dated: datetime | None, tz: str = "Asia/Shanghai") -> None:
            if dated is None:
                return
            try:
                zone = ZoneInfo(tz)
            except (ZoneInfoNotFoundError, ValueError):
                zone = ZoneInfo("Asia/Shanghai")
            aware = dated if dated.tzinfo else dated.replace(tzinfo=timezone.utc)
            candidate["date"] = aware.astimezone(zone).date().isoformat()
            if requested_date and candidate["date"] != requested_date:
                return
            overlap = sum((3 if len(t) > 1 else 0.2) for t in lookup & set(tokens(candidate["text_for_search"])))
            stamp = aware.timestamp()
            rank = (-stamp, overlap) if earliest else ((stamp, overlap) if latest_only else (overlap, stamp))
            if requested_date:
                rank = (overlap, stamp)
            candidate["rank"] = rank
            previous = pool.get(key)
            if previous is None or rank > previous["rank"]:
                pool[key] = candidate
            if len(pool) > 120:
                del pool[min(pool, key=lambda k: pool[k]["rank"])]

        artifact_stmt = (
            select(DiaryArtifact, DiaryEntry)
            .join(Job, Job.id == DiaryArtifact.job_id)
            .outerjoin(DiaryEntry, (DiaryEntry.id == DiaryArtifact.entry_id) & (DiaryEntry.user_id == user_id))
            .where(DiaryArtifact.user_id == user_id, Job.user_id == user_id, Job.status == "done")
            .order_by(DiaryArtifact.created_at.desc(), DiaryArtifact.id)
            .execution_options(yield_per=100)
        )
        if fts_keys is not None:
            entry_ids = [k[6:] for k in fts_keys if k.startswith("entry:")]
            artifact_ids = [k[9:] for k in fts_keys if k.startswith("artifact:")]
            artifact_stmt = artifact_stmt.where(or_(DiaryArtifact.id.in_(artifact_ids),
                                                     DiaryArtifact.entry_id.in_(entry_ids)))
        async for a, entry in await db.stream(artifact_stmt):
            if a.entry_id and (entry is None or entry.status != "confirmed"):
                continue
            cand_key = f"entry:{entry.id}" if entry else f"artifact:{a.id}"
            summary = a.transcript_redacted or (entry.redacted_text if entry else None) or a.companion_note or a.title or ""
            offer({"title": a.title or "绘本日记", "summary": summary,
                   "emotion": a.emotion_label or "记录",
                   "text_for_search": f"{a.title} {summary} {a.emotion_label}", "embedding": None},
                  cand_key,
                  entry.entry_date if entry else a.created_at, entry.timezone if entry else "Asia/Shanghai")

        entry_stmt = (select(DiaryEntry)
                      .where(DiaryEntry.user_id == user_id, DiaryEntry.status == "confirmed")
                      .order_by(DiaryEntry.entry_date.desc(), DiaryEntry.id).execution_options(yield_per=100))
        if fts_keys is not None:
            entry_stmt = entry_stmt.where(DiaryEntry.id.in_(entry_ids))
        async for e in await db.stream_scalars(entry_stmt):
            text_val = e.redacted_text or ""
            emotion = e.emotion_json.get("label", "记录") if isinstance(e.emotion_json, dict) else "记录"
            entry_title = e.title or f"手帐日记 ({emotion})"
            cand_key = f"entry:{e.id}"
            if cand_key in pool or (fts_keys is not None and cand_key not in fts_keys):
                continue
            offer({"title": entry_title, "summary": text_val, "emotion": emotion,
                   "text_for_search": f"{entry_title} {text_val} {emotion}", "embedding": None},
                  cand_key, e.entry_date, e.timezone)

        memory_stmt = (select(MemoryItem).where(MemoryItem.user_id == user_id)
                       .order_by(MemoryItem.happened_on.desc(), MemoryItem.id).execution_options(yield_per=100))
        if fts_keys is not None:
            memory_stmt = memory_stmt.where(MemoryItem.id.in_([k[7:] for k in fts_keys if k.startswith("memory:")]))
        async for m in await db.stream_scalars(memory_stmt):
            # Derived memories must not duplicate (or resurrect) their source diary.
            if m.artifact_id:
                continue
            cand_key = f"memory:{m.id}"
            if fts_keys is not None and cand_key not in fts_keys:
                continue
            offer({"title": m.title or "回忆记录", "summary": m.summary,
                   "emotion": m.emotion or "记录",
                   "text_for_search": f"{m.title} {m.summary} {' '.join(m.tags_json or [])} {m.emotion}",
                   "embedding": m.embedding}, cand_key, m.happened_on or m.created_at)

        candidates = sorted(pool.values(), key=lambda c: c["rank"], reverse=True)
        if earliest or (latest_only and any(cue in query for cue in ("最新", "最后一篇"))):
            candidates = candidates[:1]
        temporal = earliest or latest or requested_date is not None
        if not candidates:
            return []

        query_tokens = tokens(meaningful) or tokens(query)
        if not query_tokens:
            return []

        doc_tokens_list = [tokens(c["text_for_search"]) for c in candidates]
        document_frequency = Counter(tok for terms in doc_tokens_list for tok in set(terms))

        query_embedding: list[float] = []
        if any(c["embedding"] for c in candidates):
            try:
                query_embedding = await self.embedding_provider.embed(query)
            except Exception:
                query_embedding = []

        scored: list[tuple[float, dict]] = []
        doc_count = len(candidates)
        avg_len = sum(len(terms) for terms in doc_tokens_list) / doc_count or 1.0

        for candidate, terms in zip(candidates, doc_tokens_list):
            counts = Counter(terms)
            bm25 = 0.0
            for tok in query_tokens:
                freq = counts[tok]
                if not freq:
                    continue
                idf = math.log(1 + (doc_count - document_frequency[tok] + 0.5) / (document_frequency[tok] + 0.5))
                denom = freq + 1.2 * (0.25 + 0.75 * len(terms) / avg_len)
                bm25 += idf * freq * 2.2 / denom

            vector_score = cosine(query_embedding, candidate["embedding"] or [])
            final_score = bm25 + max(vector_score, 0.0) * 0.5
            if temporal or final_score > 0:
                scored.append((final_score, candidate))

        # Sort by relevance score descending
        scored.sort(key=lambda pair: (pair[1]["rank"] if temporal else (pair[0], pair[1]["date"])), reverse=True)

        # De-duplicate by title + date
        seen = set()
        results: list[MemoryContextItem] = []
        for score, cand in scored:
            key = (cand["title"], cand["date"], cand["summary"])
            if key in seen:
                continue
            seen.add(key)
            results.append(
                MemoryContextItem(
                    happened_date=cand["date"],
                    title=cand["title"],
                    summary=excerpt(cand["summary"], query_tokens),
                    emotion=cand["emotion"],
                )
            )
            if len(results) >= limit:
                break

        return results
