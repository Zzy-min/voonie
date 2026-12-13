import math
import re
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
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
        async for a, entry in await db.stream(artifact_stmt):
            if a.entry_id and (entry is None or entry.status != "confirmed"):
                continue
            summary = (entry.redacted_text if entry else None) or a.transcript_redacted or a.companion_note or a.title or ""
            offer({"title": a.title or "绘本日记", "summary": summary,
                   "emotion": a.emotion_label or "记录",
                   "text_for_search": f"{a.title} {summary} {a.emotion_label}", "embedding": None},
                  f"entry:{entry.id}" if entry else f"artifact:{a.id}",
                  entry.entry_date if entry else a.created_at, entry.timezone if entry else "Asia/Shanghai")

        entry_stmt = (select(DiaryEntry)
                      .where(DiaryEntry.user_id == user_id, DiaryEntry.status == "confirmed")
                      .order_by(DiaryEntry.entry_date.desc(), DiaryEntry.id).execution_options(yield_per=100))
        async for e in await db.stream_scalars(entry_stmt):
            text = e.redacted_text or ""
            emotion = e.emotion_json.get("label", "记录") if isinstance(e.emotion_json, dict) else "记录"
            if f"entry:{e.id}" in pool:
                continue
            offer({"title": f"手帐日记 ({emotion})", "summary": text, "emotion": emotion,
                   "text_for_search": f"{text} {emotion}", "embedding": None},
                  f"entry:{e.id}", e.entry_date, e.timezone)

        memory_stmt = (select(MemoryItem).where(MemoryItem.user_id == user_id)
                       .order_by(MemoryItem.happened_on.desc(), MemoryItem.id).execution_options(yield_per=100))
        async for m in await db.stream_scalars(memory_stmt):
            # Derived memories must not duplicate (or resurrect) their source diary.
            if m.artifact_id:
                continue
            offer({"title": m.title or "回忆记录", "summary": m.summary,
                   "emotion": m.emotion or "记录",
                   "text_for_search": f"{m.title} {m.summary} {' '.join(m.tags_json or [])} {m.emotion}",
                   "embedding": m.embedding}, f"memory:{m.id}", m.happened_on or m.created_at)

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
