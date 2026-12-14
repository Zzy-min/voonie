from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from voonie.backend.app.db.models import DiaryArtifact, DiaryEntry

SHANGHAI_TZ = ZoneInfo("Asia/Shanghai")

_STAGE_RULES = (
    (30, "时光策展人"),
    (12, "暖心树洞"),
    (3, "陪伴伙伴"),
    (0, "初遇小狗"),
)

_UNLOCKABLE_ITEMS = (
    (1, "暖茶杯"),
    (3, "银杏书签"),
    (7, "星光小灯"),
    (15, "手工画册"),
)


def compute_companion_growth(
    entry_dates: list[date],
    moods: list[str],
    total_diaries: int,
    *,
    today: date | None = None,
) -> dict[str, Any]:
    """Compute lightweight Vonnie companion growth and unlockable desk trinkets."""
    anchor = today or datetime.now(SHANGHAI_TZ).date()
    date_set = {d for d in entry_dates if d <= anchor}
    streak_days = 0
    if date_set:
        cursor = max(date_set)
        if (anchor - cursor).days <= 1:
            while cursor in date_set:
                streak_days += 1
                if cursor == date.min:
                    break
                cursor -= timedelta(days=1)

    stage = next(label for threshold, label in _STAGE_RULES if total_diaries >= threshold)
    unlocked_items = [name for threshold, name in _UNLOCKABLE_ITEMS if total_diaries >= threshold]
    if len(set(m for m in moods if m)) >= 3 and "彩虹贴纸" not in unlocked_items:
        unlocked_items.append("彩虹贴纸")

    # After the final stage, keep the same rolling weekly target as the local client.
    next_milestone = next(
        (threshold for threshold, _ in _UNLOCKABLE_ITEMS if total_diaries < threshold),
        30 if total_diaries < 30 else total_diaries + 7,
    )
    return {
        "total_diaries": total_diaries,
        "streak_days": streak_days,
        "stage": stage,
        "unlocked_items": unlocked_items,
        "next_milestone": next_milestone,
    }


def _to_shanghai_date(dt: datetime | None) -> date | None:
    if dt is None:
        return None
    aware = dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return aware.astimezone(SHANGHAI_TZ).date()


async def _load_user_growth_inputs(
    db: AsyncSession, user_id: str
) -> tuple[list[date], list[str], int]:
    total_artifacts = (
        await db.scalar(select(func.count()).select_from(DiaryArtifact).where(DiaryArtifact.user_id == user_id))
    ) or 0
    entry_rows = await db.stream(
        select(DiaryEntry.entry_date, DiaryEntry.emotion_json)
        .where(DiaryEntry.user_id == user_id, DiaryEntry.status == "confirmed")
        .execution_options(yield_per=500)
    )
    dates: set[date] = set()
    moods: set[str] = set()
    entry_count = 0
    async for entry_dt, emotion_json in entry_rows:
        entry_count += 1
        d = _to_shanghai_date(entry_dt)
        if d:
            dates.add(d)
        if len(moods) < 3 and isinstance(emotion_json, dict):
            label = emotion_json.get("label") or emotion_json.get("emotion_label_zh")
            if isinstance(label, str) and label.strip():
                moods.add(label.strip())
    return list(dates), list(moods), max(int(total_artifacts), entry_count)


async def build_companion_growth(
    db: AsyncSession,
    user_id: str,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    now_cn = (now or datetime.now(timezone.utc)).astimezone(SHANGHAI_TZ)
    dates, moods, total_count = await _load_user_growth_inputs(db, user_id)
    return compute_companion_growth(dates, moods, total_count, today=now_cn.date())


async def build_weekly_letter(
    db: AsyncSession,
    user_id: str,
    *,
    days: int = 7,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Generate a factual, privacy-isolated multi-entry weekly summary letter."""
    now_cn = (now or datetime.now(timezone.utc)).astimezone(SHANGHAI_TZ)
    end_date = now_cn.date()
    start_date = end_date - timedelta(days=max(0, days - 1))

    start_utc = datetime.combine(start_date, time.min, SHANGHAI_TZ).astimezone(timezone.utc)
    stop_utc = datetime.combine(end_date + timedelta(days=1), time.min, SHANGHAI_TZ).astimezone(timezone.utc)
    entry_rows = (
        await db.execute(
            select(DiaryEntry)
            .where(
                DiaryEntry.user_id == user_id, DiaryEntry.status == "confirmed",
                DiaryEntry.entry_date >= start_utc, DiaryEntry.entry_date < stop_utc,
            )
            .order_by(DiaryEntry.entry_date.asc(), DiaryEntry.created_at.asc())
        )
    ).scalars().all()

    recent_entries: list[tuple[date, DiaryEntry]] = []
    for entry in entry_rows:
        d = _to_shanghai_date(entry.entry_date or entry.created_at)
        if d and start_date <= d <= end_date:
            recent_entries.append((d, entry))

    mood_counter: Counter[str] = Counter()
    active_dates: set[date] = set()
    highlights: list[str] = []
    for d, entry in recent_entries:
        active_dates.add(d)
        mood = ""
        if isinstance(entry.emotion_json, dict):
            mood = str(entry.emotion_json.get("label") or entry.emotion_json.get("emotion_label_zh") or "").strip()
        if mood:
            mood_counter[mood] += 1
        snippet = (entry.redacted_text or "").strip().splitlines()[0] if (entry.redacted_text or "").strip() else ""
        if snippet:
            short = snippet[:42] + ("…" if len(snippet) > 42 else "")
            highlights.append(f"{d.month}月{d.day}日：{short}")

    growth = await build_companion_growth(db, user_id, now=now_cn)
    dominant_mood = mood_counter.most_common(1)[0][0] if mood_counter else "平静"
    entry_count = len(recent_entries)
    active_days = len(active_dates)

    if entry_count == 0:
        title = f"Vonnie 的周日来信（{start_date.month}.{start_date.day}–{end_date.month}.{end_date.day}）"
        letter_body = (
            f"这 {days} 天里还没有留下新的日记。不用有压力，哪怕深夜只记下一两句轻量随想，"
            "Vonnie 也会安安静静帮你收好。"
        )
        closing_note = "想说的时候点开「仅存文字」或语音，随时都在。"
    else:
        title = f"这周你记下了 {entry_count} 个片段（{start_date.month}.{start_date.day}–{end_date.month}.{end_date.day}）"
        preview = "；".join(highlights[:3])
        letter_body = (
            f"过去 {days} 天里，你在 {active_days} 天留下了 {entry_count} 条记录，"
            f"出现最多的是「{dominant_mood}」。印象最深的片段：{preview}。"
        )
        closing_note = f"当前陪伴阶段：{growth['stage']}（连续记录 {growth['streak_days']} 天）。"

    return {
        "period_days": days,
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "entry_count": entry_count,
        "active_days": active_days,
        "dominant_mood": dominant_mood,
        "mood_breakdown": dict(mood_counter),
        "highlights": highlights[:5],
        "title": title,
        "letter_body": letter_body,
        "closing_note": closing_note,
        "companion_growth": growth,
    }
