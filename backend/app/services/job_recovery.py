from datetime import datetime, timezone

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from voonie.backend.app.db.models import DailyDiary, Job


async def recover_interrupted_jobs(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    include_queued: bool = True,
) -> int:
    """Move orphaned inline jobs to a retryable terminal state after restart."""

    interrupted_statuses = ["running"]
    if include_queued:
        interrupted_statuses.append("queued")
    now = datetime.now(timezone.utc)
    async with session_factory() as session:
        # Under single-process startup the previous lease holder is gone.
        # NULL means legacy/unknown billing state. Never replay it.
        safe = await session.execute(update(Job).where(Job.type.in_(["comic","panel_retry","storybook"]),
            Job.status=="running", Job.paid_started.is_(False)).values(
            status="queued",stage="queued",lease_id=None,lease_until=None,progress=0))
        result = await session.execute(
            update(Job)
            .where(Job.status.in_(interrupted_statuses), ~((Job.type.in_(["comic","panel_retry","storybook"])) & (Job.status=="queued")))
            .values(
                status="failed",
                stage="failed",
                error="worker_interrupted",
                finished_at=now,
            )
        )
        await session.execute(
            update(DailyDiary)
            .where(DailyDiary.status == "generating", ~DailyDiary.id.in_(
                select(Job.request_json["daily_diary_id"].as_string()).where(
                    Job.type=="storybook",Job.status=="queued",
                    Job.request_json["daily_diary_id"].as_string().is_not(None))))
            .values(status="ready")
        )
        await session.commit()
        return int(result.rowcount or 0) + int(safe.rowcount or 0)
