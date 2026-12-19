import asyncio
from datetime import datetime, timedelta, timezone
from secrets import token_hex

from sqlalchemy import select, update
from voonie.backend.app.db.models import DailyDiary, Job
from voonie.backend.app.providers.guard import before_paid


def now():
    return datetime.now(timezone.utc)


HEARTBEAT_SECONDS = 20


def owns_job(job_id, lease, *, starting=False):
    if lease is None:
        return (Job.id == job_id) & (Job.status == ("queued" if starting else "running")) & Job.lease_id.is_(None)
    return ((Job.id == job_id) & (Job.status == "running")
            & (Job.lease_id == lease) & (Job.lease_until > now()))


async def _stop_orphan(factory, job_id, lease):
    # Only the supervisor may retire an expired lease, after the work has
    # stopped. Never touch a replacement lease or replay a paid operation.
    async with factory() as db:
        if not await db.scalar(select(Job.id).where(
            Job.id == job_id, Job.lease_id == lease, Job.status == "running"
        )):
            return
        stopped = await db.execute(update(Job).where(
            Job.id == job_id, Job.lease_id == lease, Job.status == "running"
        ).values(status="failed", stage="failed", error="lease_lost", finished_at=now()))
        if stopped.rowcount:
            job = await db.get(Job, job_id)
            if job.type == "storybook":
                await db.execute(update(DailyDiary).where(
                    DailyDiary.id == job.request_json.get("daily_diary_id"),
                    DailyDiary.status == "generating"
                ).values(status="failed"))
        await db.commit()


async def run_claimed(context, job_id, execute):
    factory = context["session_factory"]
    lease = token_hex(16)
    async with factory() as db:
        claim = await db.execute(update(Job).where(Job.id == job_id, Job.status == "queued")
            .values(status="running", stage="leased", lease_id=lease, paid_started=False,
                    lease_until=now()+timedelta(seconds=90)))
        await db.commit()
        if not claim.rowcount:
            return

    async def renew(paid=False):
        async with factory() as db:
            values = {"lease_until":now()+timedelta(seconds=90)}
            if paid:
                values["paid_started"] = True
            result = await db.execute(update(Job).where(owns_job(job_id, lease)).values(**values))
            await db.commit()
            if result.rowcount:
                return True
            # Publication may have succeeded while notifications are in flight.
            if not paid and await db.scalar(select(Job.id).where(
                Job.id == job_id, Job.lease_id == lease, Job.status.in_(["done", "failed"])
            )):
                return False
            raise RuntimeError("job lease expired")

    async def heartbeat():
        while True:
            await asyncio.sleep(HEARTBEAT_SECONDS)
            if not await renew():
                return

    beat = asyncio.create_task(heartbeat())
    token = before_paid.set(renew)
    work = asyncio.create_task(execute({**context, "lease_id": lease}, job_id))
    try:
        done, _ = await asyncio.wait((work, beat), return_when=asyncio.FIRST_COMPLETED)
        if beat in done:
            try:
                await beat
            except Exception:
                work.cancel()
                await asyncio.gather(work, return_exceptions=True)
                await _stop_orphan(factory, job_id, lease)
                raise
        try:
            return await work
        finally:
            # A fenced write can return before the next heartbeat.
            await _stop_orphan(factory, job_id, lease)
    finally:
        before_paid.reset(token)
        beat.cancel()
        work.cancel()
        await asyncio.gather(beat, work, return_exceptions=True)


async def resume(app):
    from voonie.backend.app.workers.comic_job import run_inline_comic_job
    from voonie.backend.app.workers.storybook_job import execute_storybook_job
    from voonie.backend.app.workers.panel_retry_job import execute_panel_retry_job
    state = app.state
    async with state.db_session_factory() as db:
        rows = (await db.execute(select(Job.id,Job.user_id,Job.type).where(Job.type.in_(["comic","panel_retry","storybook"]),
            Job.status=="queued").order_by(Job.created_at))).all()
    for key, owner, kind in rows:
        ctx = {k:getattr(state,k) for k in ("settings","wechat_subscribe_client",
            "inline_job_semaphore","storyboard_agent","image_service","composer","storage","embedding_provider")}
        ctx.update(queue_owner=owner,session_factory=state.db_session_factory)
        if kind == "comic":
            task=asyncio.create_task(run_inline_comic_job(ctx,key))
        else:
            execute = execute_storybook_job if kind == "storybook" else execute_panel_retry_job
            task=asyncio.create_task(run_claimed(ctx,key,execute))
        state.inline_tasks.add(task)
        task.add_done_callback(state.inline_tasks.discard)

