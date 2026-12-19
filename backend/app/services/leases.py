import asyncio
from datetime import datetime, timedelta, timezone
from secrets import token_hex

from sqlalchemy import select, update
from voonie.backend.app.db.models import Job
from voonie.backend.app.providers.guard import before_paid


def now():
    return datetime.now(timezone.utc)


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
            r = await db.execute(update(Job).where(Job.id==job_id,Job.lease_id==lease,
                Job.lease_until>now(),Job.status=="running").values(**values))
            await db.commit()
            if not r.rowcount:
                raise RuntimeError("job lease expired")

    async def heartbeat():
        while True:
            await asyncio.sleep(20)
            await renew()
    task = asyncio.create_task(heartbeat())
    token = before_paid.set(renew)
    try:
        await execute({**context,"lease_id":lease},job_id)
    finally:
        before_paid.reset(token)
        task.cancel()
        await asyncio.gather(task,return_exceptions=True)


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

