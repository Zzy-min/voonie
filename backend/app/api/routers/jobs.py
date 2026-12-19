import asyncio
from voonie.backend.app.services.burst import admit_comic
import json

from fastapi import APIRouter, Body, Depends, Header, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from voonie.backend.app.api.deps import get_current_user
from voonie.backend.app.api.content_review import review_embedded_reference, review_text
from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.db.models import DailyDiary, Job, User
from voonie.backend.app.db.session import get_db
from voonie.backend.app.schemas.jobs import (
    ComicJobRequest,
    JobQueuedResponse,
    JobRetryRequest,
    JobStatusResponse,
    JobSubscribeRequest,
    JobSubscribeResponse,
)
from voonie.backend.app.services.guest_generation_limit import require_guest_generation_slot
from voonie.backend.app.services.wechat_subscribe import deliver_job_notification
from voonie.backend.app.workers.comic_job import run_inline_comic_job


router = APIRouter(prefix="/jobs", tags=["Jobs"])
_JOB_EVENT_SUBSCRIBERS: dict[str, set[asyncio.Event]] = {}
_EVENT_LOOPS = {}


def notify_job_event(job_id: str) -> None:
    """Wake any in-process SSE listener waiting on job_id."""
    for event in list(_JOB_EVENT_SUBSCRIBERS.get(job_id, ())):
        loop = _EVENT_LOOPS.get(event)
        if loop and not loop.is_closed():
            loop.call_soon_threadsafe(event.set)
        elif not loop:
            event.set()


def serialize_job(job: Job) -> JobStatusResponse:
    return JobStatusResponse(
        job_id=job.id,
        status=job.status,
        stage=job.stage,
        progress=job.progress,
        error=job.error,
        result=job.result_json,
        created_at=job.created_at,
        updated_at=job.updated_at,
        finished_at=job.finished_at,
    )


async def owned_job(db: AsyncSession, job_id: str, user_id: str) -> Job:
    job = await db.scalar(select(Job).where(Job.id == job_id, Job.user_id == user_id))
    if job is None:
        raise ApiError(status.HTTP_404_NOT_FOUND, "job_not_found", "Job not found")
    return job



def _apply_default_subscribe_notification(
    payload: dict,
    settings,
    owner: User | None,
    *,
    notify_on_complete: bool | None = None,
    miniprogram_state: str | None = None,
) -> dict:
    updated = dict(payload or {})
    if notify_on_complete is not None:
        updated["notify_on_complete"] = notify_on_complete
    if miniprogram_state in {"developer", "trial", "formal"}:
        updated["miniprogram_state"] = miniprogram_state

    if not updated.get("notify_on_complete", True):
        updated.pop("subscribe_notification", None)
        return updated

    template_id = (getattr(settings, "WECHAT_DIARY_READY_TEMPLATE_ID", None) or "").strip()
    if (
        owner is not None
        and owner.wechat_openid
        and getattr(settings, "WECHAT_APP_ID", None)
        and getattr(settings, "WECHAT_APP_SECRET", None)
        and template_id
    ):
        state = updated.get("miniprogram_state")
        if state not in {"developer", "trial", "formal"}:
            state = "formal"
        updated["subscribe_notification"] = {
            "template_id": template_id,
            "miniprogram_state": state,
            "sent": False,
        }
    return updated


async def retry_failed_job(
    request: Request,
    db: AsyncSession,
    job: Job,
    *,
    notify_on_complete: bool | None = None,
    miniprogram_state: str | None = None,
) -> JobQueuedResponse:
    if job.status not in {"failed", "cancelled"}:
        return JobQueuedResponse(job_id=job.id)
    await admit_comic(request, db)
    if job.id in request.app.state.compute.comic.ids:
        from voonie.backend.app.services.burst import busy
        raise busy("comic")
    await db.refresh(job)
    if job.status not in {"failed", "cancelled"}:
        return JobQueuedResponse(job_id=job.id)
    owner = await db.get(User, job.user_id)
    if owner is not None:
        await require_guest_generation_slot(db, owner)
    job.request_json = _apply_default_subscribe_notification(
        job.request_json or {},
        request.app.state.settings,
        owner,
        notify_on_complete=notify_on_complete,
        miniprogram_state=miniprogram_state,
    )
    job.status = "queued"
    job.stage = "queued"
    job.progress = 0
    job.error = None
    job.finished_at = None
    await db.commit()
    await db.refresh(job)
    request.state.job_id = job.id
    if request.app.state.settings.ARQ_INLINE:
        context = {
            "settings": request.app.state.settings,
            "wechat_subscribe_client": getattr(request.app.state, "wechat_subscribe_client", None),
            "queue_owner": job.user_id,
            "inline_job_semaphore": request.app.state.inline_job_semaphore,
            "session_factory": request.app.state.db_session_factory,
            "storyboard_agent": request.app.state.storyboard_agent,
            "image_service": request.app.state.image_service,
            "composer": request.app.state.composer,
            "storage": request.app.state.storage,
            "embedding_provider": request.app.state.embedding_provider,
        }
        task = asyncio.create_task(run_inline_comic_job(context, job.id))
        request.app.state.inline_tasks.add(task)
        task.add_done_callback(request.app.state.inline_tasks.discard)
    else:
        if request.app.state.arq_pool is None:
            job.status = "failed"
            job.stage = "failed"
            job.error = "queue_unavailable"
            await db.commit()
            raise ApiError(status.HTTP_503_SERVICE_UNAVAILABLE, "queue_unavailable", "Job queue is unavailable")
        try:
            enqueued = await request.app.state.arq_pool.enqueue_job("generate_comic_job", job.id)
            if enqueued is None:
                raise RuntimeError("queue rejected job")
        except Exception as exc:
            job.status = "failed"
            job.stage = "failed"
            job.error = "queue_unavailable"
            await db.commit()
            raise ApiError(
                status.HTTP_503_SERVICE_UNAVAILABLE, "queue_unavailable", "Job queue is unavailable"
            ) from exc
    return JobQueuedResponse(job_id=job.id)


async def enqueue_comic_job(
    request: Request,
    db: AsyncSession,
    current_user: User,
    payload: dict,
    idempotency_key: str | None,
    *,
    reference_already_stored: bool = False,
) -> JobQueuedResponse:
    # Cache scalar identity before any rollback. SQLAlchemy expires ORM objects on
    # rollback; dereferencing current_user.id afterwards can trigger async IO from
    # the wrong context under a real idempotency race.
    user_id = current_user.id
    await review_text(request, current_user, "\n".join(str(payload.get(key) or "") for key in ("text", "custom_style")))
    if not reference_already_stored:
        await review_embedded_reference(request, current_user, payload.get("ref_image_b64"))
    if idempotency_key:
        existing = await db.scalar(
            select(Job).where(Job.user_id == user_id, Job.idempotency_key == idempotency_key)
        )
        if existing is not None:
            if existing.status == "failed":
                return await retry_failed_job(
                    request,
                    db,
                    existing,
                    notify_on_complete=payload.get("notify_on_complete"),
                    miniprogram_state=payload.get("miniprogram_state"),
                )
            return JobQueuedResponse(job_id=existing.id)
    await admit_comic(request, db)
    await request.app.state.rate_limiter.consume(
        db,
        user_id,
        "comic",
        request.app.state.settings.COMIC_HOURLY_LIMIT,
        commit=False,
    )
    await require_guest_generation_slot(db, current_user)
    prepared_payload = _apply_default_subscribe_notification(
        payload, request.app.state.settings, current_user
    )
    job = Job(user_id=user_id, type="comic", request_json=prepared_payload, idempotency_key=idempotency_key)
    db.add(job)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if not idempotency_key:
            raise
        existing = await db.scalar(
            select(Job).where(Job.user_id == user_id, Job.idempotency_key == idempotency_key)
        )
        if existing is None:
            raise
        if existing.status in {"failed", "cancelled"}:
            return await retry_failed_job(
                request,
                db,
                existing,
                notify_on_complete=payload.get("notify_on_complete"),
                miniprogram_state=payload.get("miniprogram_state"),
            )
        return JobQueuedResponse(job_id=existing.id)
    await db.refresh(job)
    request.state.job_id = job.id
    if request.app.state.settings.ARQ_INLINE:
        context = {
            "settings": request.app.state.settings,
            "wechat_subscribe_client": getattr(request.app.state, "wechat_subscribe_client", None),
            "queue_owner": job.user_id,
            "inline_job_semaphore": request.app.state.inline_job_semaphore,
            "session_factory": request.app.state.db_session_factory,
            "storyboard_agent": request.app.state.storyboard_agent,
            "image_service": request.app.state.image_service,
            "composer": request.app.state.composer,
            "storage": request.app.state.storage,
            "embedding_provider": request.app.state.embedding_provider,
        }
        task = asyncio.create_task(run_inline_comic_job(context, job.id))
        request.app.state.inline_tasks.add(task)
        task.add_done_callback(request.app.state.inline_tasks.discard)
    else:
        if request.app.state.arq_pool is None:
            job.status = "failed"
            job.stage = "failed"
            job.error = "queue_unavailable"
            await db.commit()
            raise ApiError(status.HTTP_503_SERVICE_UNAVAILABLE, "queue_unavailable", "Job queue is unavailable")
        try:
            enqueued = await request.app.state.arq_pool.enqueue_job("generate_comic_job", job.id)
            if enqueued is None:
                raise RuntimeError("queue rejected job")
        except Exception as exc:
            job.status = "failed"
            job.stage = "failed"
            job.error = "queue_unavailable"
            await db.commit()
            raise ApiError(
                status.HTTP_503_SERVICE_UNAVAILABLE, "queue_unavailable", "Job queue is unavailable"
            ) from exc
    return JobQueuedResponse(job_id=job.id)


@router.post("/comic", response_model=JobQueuedResponse, status_code=status.HTTP_202_ACCEPTED)
async def create_comic_job(
    body: ComicJobRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key", max_length=255),
) -> JobQueuedResponse:
    return await enqueue_comic_job(
        request, db, current_user, body.model_dump(mode="json"), idempotency_key
    )



@router.post("/{job_id}/retry", response_model=JobQueuedResponse, status_code=status.HTTP_202_ACCEPTED)
async def retry_job(
    job_id: str,
    request: Request,
    body: JobRetryRequest | None = Body(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JobQueuedResponse:
    job = await owned_job(db, job_id, current_user.id)
    if job.status not in {"failed", "cancelled"}:
        return JobQueuedResponse(job_id=job.id)
    return await retry_failed_job(
        request,
        db,
        job,
        notify_on_complete=body.notify_on_complete if body else None,
        miniprogram_state=body.miniprogram_state if body else None,
    )


@router.get("/by-key/{idempotency_key}", response_model=JobStatusResponse)
async def get_job_by_key(
    idempotency_key: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    job = await db.scalar(select(Job).where(Job.user_id == current_user.id, Job.idempotency_key == idempotency_key))
    if job is None:
        raise ApiError(404, "job_not_found", "Job not found")
    return serialize_job(job)


@router.get("/{job_id}", response_model=JobStatusResponse)
async def get_job(
    job_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JobStatusResponse:
    return serialize_job(await owned_job(db, job_id, current_user.id))


@router.post("/{job_id}/subscribe", response_model=JobSubscribeResponse)
async def subscribe_job_notification(
    job_id: str,
    body: JobSubscribeRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JobSubscribeResponse:
    job = await owned_job(db, job_id, current_user.id)
    settings = request.app.state.settings
    template_id = (settings.WECHAT_DIARY_READY_TEMPLATE_ID or "").strip()
    if not template_id:
        return JobSubscribeResponse(job_id=job.id, subscribed=False, reason="template_unconfigured")
    if not current_user.wechat_openid:
        return JobSubscribeResponse(job_id=job.id, subscribed=False, reason="wechat_binding_required")
    if not settings.WECHAT_APP_ID or not settings.WECHAT_APP_SECRET:
        return JobSubscribeResponse(job_id=job.id, subscribed=False, reason="wechat_not_configured")
    if job.status in {"failed", "cancelled"}:
        return JobSubscribeResponse(job_id=job.id, subscribed=False, reason=f"job_{job.status}")

    if job.status in {"queued", "running"}:
        updated_req = dict(job.request_json or {})
        updated_req["subscribe_notification"] = {
            "template_id": template_id,
            "miniprogram_state": body.miniprogram_state,
            "sent": False,
        }
        updated = await db.execute(
            update(Job)
            .where(Job.id == job_id, Job.user_id == current_user.id, Job.status.in_(("queued", "running")))
            .values(request_json=updated_req)
        )
        await db.commit()
        if updated.rowcount == 1:
            return JobSubscribeResponse(job_id=job.id, subscribed=True, delivered=False)
        await db.refresh(job)

    if job.status == "done":
        ok, err_reason = await deliver_job_notification(
            db,
            settings,
            openid=current_user.wechat_openid,
            job_id=job.id,
            miniprogram_state=body.miniprogram_state,
            client=getattr(request.app.state, "wechat_subscribe_client", None),
        )
        return JobSubscribeResponse(job_id=job.id, subscribed=True, delivered=ok, reason=err_reason)

    return JobSubscribeResponse(job_id=job.id, subscribed=False, reason=f"job_{job.status}")


@router.post("/{job_id}/cancel", response_model=JobStatusResponse)
async def cancel_job(
    request: Request,
    job_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JobStatusResponse:
    user_id = current_user.id
    job = await owned_job(db, job_id, user_id)
    if job.status in {"done", "failed", "cancelled"}:
        return serialize_job(job)
    cancelled = await db.execute(
        update(Job)
        .where(Job.id == job_id, Job.user_id == user_id, Job.status.in_(("queued", "running")))
        .values(status="cancelled", stage="cancelled", error="cancelled_by_user")
    )
    if cancelled.rowcount == 1 and job.type == "storybook":
        daily_id = (job.request_json or {}).get("daily_diary_id")
        if daily_id:
            await db.execute(
                update(DailyDiary)
                .where(
                    DailyDiary.id == daily_id,
                    DailyDiary.user_id == user_id,
                    DailyDiary.status == "generating",
                )
                .values(status="ready")
            )
    await db.commit()
    db.expire_all()
    if cancelled.rowcount:
        request.app.state.compute.comic.discard(job_id)
    notify_job_event(job_id)
    return serialize_job(await owned_job(db, job_id, user_id))


@router.get("/{job_id}/events")
async def job_events(
    job_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    await owned_job(db, job_id, current_user.id)

    async def event_stream():
        event = asyncio.Event()
        subscribers = _JOB_EVENT_SUBSCRIBERS.setdefault(job_id, set())
        subscribers.add(event)
        _EVENT_LOOPS[event] = asyncio.get_running_loop()
        previous = None
        try:
            while True:
                event.clear()
                async with request.app.state.db_session_factory() as event_session:
                    job = await event_session.scalar(
                        select(Job).where(Job.id == job_id, Job.user_id == current_user.id)
                    )
                    if job is None:
                        return
                    state = (job.status, job.stage, job.progress, job.error)
                    if state != previous:
                        event_name = job.status if job.status in {"done", "failed", "cancelled"} else job.stage
                        payload = serialize_job(job).model_dump(mode="json")
                        yield f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
                        previous = state
                    if job.status in {"done", "failed", "cancelled"} or await request.is_disconnected():
                        return
                try:
                    await asyncio.wait_for(event.wait(), timeout=1.0)
                except asyncio.TimeoutError:
                    pass
        finally:
            _EVENT_LOOPS.pop(event, None)
            subscribers.discard(event)
            if not subscribers:
                _JOB_EVENT_SUBSCRIBERS.pop(job_id, None)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
