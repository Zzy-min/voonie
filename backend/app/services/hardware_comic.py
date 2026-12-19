"""Bridge durable hardware text into the existing comic job and diary artifact pipeline."""
import asyncio
import logging
from types import SimpleNamespace

from pydantic import ValidationError
from sqlalchemy import and_, exists, or_, select

from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.db.hardware import HardwareDevice, HardwareRecording
from voonie.backend.app.db.models import Character, DiaryArtifact, DiaryEntry, Job, User
from voonie.backend.app.models.schemas import CharacterConfig
from voonie.backend.app.schemas.jobs import EntryComicJobRequest

logger = logging.getLogger(__name__)


def comic_key(row: HardwareRecording) -> str:
    return f"hardware-comic:{row.device_id}:{row.recording_id}"


async def visual_choices(db, user_id: str) -> EntryComicJobRequest:
    """Reuse the owner's last visual choices, never prior text or scene photos."""
    latest = await db.scalar(select(Job).where(Job.user_id == user_id, Job.type == "comic",
        Job.status == "done").order_by(Job.created_at.desc(), Job.id.desc()).limit(1))
    if latest is None:
        return EntryComicJobRequest()
    payload = latest.request_json or {}
    try:
        character = CharacterConfig.model_validate(payload.get("character") or {})
    except ValidationError:
        character = CharacterConfig()
    aspect = payload.get("aspect_ratio", "4:3")
    if aspect not in {"1:1", "4:3", "3:4"}:
        aspect = "4:3"
    selected = payload.get("character_id")
    if not isinstance(selected, str) or not await db.scalar(select(Character.id).where(
            Character.id == selected, Character.user_id == user_id)):
        selected = None
    return EntryComicJobRequest(character=character, character_id=selected, aspect_ratio=aspect)


async def comic_status(db, row: HardwareRecording) -> dict:
    job = await db.scalar(select(Job).where(Job.user_id == row.user_id,
                                           Job.idempotency_key == comic_key(row)))
    if job is None and row.entry_id:
        job = await db.scalar(select(Job).join(DiaryArtifact, DiaryArtifact.job_id == Job.id).where(
            DiaryArtifact.user_id == row.user_id, DiaryArtifact.entry_id == row.entry_id,
            Job.user_id == row.user_id, Job.status == "done").order_by(Job.created_at.desc()).limit(1))
    if job is not None:
        return {"comic_job_id": job.id, "comic_state": job.status,
                "comic_error": "generation_failed" if job.status in {"failed", "cancelled"} else None}
    entry = await db.get(DiaryEntry, row.entry_id) if row.entry_id else None
    intent = bool(entry and entry.user_id == row.user_id and entry.event_json.get("_hardware_auto_comic"))
    error = entry.event_json.get("_hardware_comic_error") if intent else None
    return {"comic_job_id": None, "comic_state": "failed" if error else "queued" if intent else "not_requested",
            "comic_error": error}


async def _resume_queued(app, job_id: str) -> None:
    if app.state.settings.ARQ_INLINE:
        from voonie.backend.app.workers.comic_job import run_inline_comic_job
        context = {"settings": app.state.settings, "inline_job_semaphore": app.state.inline_job_semaphore,
                   "session_factory": app.state.db_session_factory, "storyboard_agent": app.state.storyboard_agent,
                   "image_service": app.state.image_service, "composer": app.state.composer,
                   "storage": app.state.storage, "embedding_provider": app.state.embedding_provider}
        # The worker atomically claims queued -> running, so a replay never renders twice.
        await run_inline_comic_job(context, job_id)
    elif app.state.arq_pool is not None:
        await app.state.arq_pool.enqueue_job("generate_comic_job", job_id)


async def process_hardware_comic(app, row_id: str) -> None:
    if not app.state.settings.HARDWARE_AUTO_COMIC_ENABLED:
        return
    queued_job_id = None
    async with app.state.db_session_factory() as db:
        row = await db.get(HardwareRecording, row_id)
        if row is None or row.state != "ready" or not row.entry_id:
            return
        entry = await db.get(DiaryEntry, row.entry_id)
        device = await db.get(HardwareDevice, row.device_id)
        user = await db.get(User, row.user_id)
        if not entry or entry.user_id != row.user_id or not entry.event_json.get("_hardware_auto_comic"):
            return
        if not user or not device or device.user_id != row.user_id or device.revoked_at:
            return
        if app.state.settings.REQUIRE_WECHAT_BINDING and not user.wechat_openid:
            return
        if entry.event_json.get("_hardware_comic_error"):
            return
        # A user may have already turned this same entry into a comic manually.
        if await db.scalar(select(DiaryArtifact.id).where(DiaryArtifact.entry_id == entry.id,
                                                         DiaryArtifact.user_id == row.user_id).limit(1)):
            return
        job = await db.scalar(select(Job).where(Job.user_id == row.user_id,
                                               Job.idempotency_key == comic_key(row)))
        if job is not None:
            if job.status == "queued":
                queued_job_id = job.id
            # Failed paid work is deliberately not auto-retried by recovery scans.
        else:
            entry_id = entry.id
            idempotency_key = comic_key(row)
            try:
                body = await visual_choices(db, row.user_id)
                from voonie.backend.app.services.hardware import lock_device_for_publication
                if not await lock_device_for_publication(db, row.device_id, row.user_id):
                    await db.rollback()
                    return
                # Re-read after admission's lock: deletion or editing may have
                # committed while we waited. Never use the pre-lock snapshot.
                await db.refresh(entry)
                # Another process may have committed the same job while this
                # process waited for the device row lock. Never retry its failure.
                if await db.scalar(select(Job.id).where(Job.user_id == row.user_id,
                                                        Job.idempotency_key == idempotency_key)):
                    await db.rollback()
                    return
                from voonie.backend.app.api.routers.entries import create_entry_comic_job
                request = SimpleNamespace(app=app, state=SimpleNamespace())
                await create_entry_comic_job(entry_id, request, user, db, body=body,
                                             idempotency_key=idempotency_key)
            except Exception as exc:
                await db.rollback()
                if isinstance(exc, ApiError) and exc.code == "comic_busy":
                    return  # recovery scan retries admission, never paid work
                fresh = await db.get(DiaryEntry, entry_id)
                if fresh is not None:
                    metadata = dict(fresh.event_json)
                    metadata["_hardware_comic_error"] = exc.code if isinstance(exc, ApiError) else "generation_unavailable"
                    fresh.event_json = metadata
                    await db.commit()
                logger.warning("Hardware comic enqueue failed: %s", type(exc).__name__)
    if queued_job_id:
        await _resume_queued(app, queued_job_id)


def enqueue_hardware_comic(app, row_id: str) -> None:
    if not app.state.settings.HARDWARE_AUTO_COMIC_ENABLED:
        return
    inflight = getattr(app.state, "hardware_comic_inflight", None)
    if inflight is None:
        inflight = app.state.hardware_comic_inflight = set()
    if row_id in inflight:
        return
    inflight.add(row_id)
    task = asyncio.create_task(process_hardware_comic(app, row_id))
    app.state.inline_tasks.add(task)
    task.add_done_callback(app.state.inline_tasks.discard)
    def finished(result):
        inflight.discard(row_id)
        if not result.cancelled() and result.exception() is not None:
            logger.error("Hardware comic background task failed: %s", type(result.exception()).__name__)
    task.add_done_callback(finished)


async def recover_hardware_comics(app) -> None:
    if not app.state.settings.HARDWARE_AUTO_COMIC_ENABLED:
        return
    async with app.state.db_session_factory() as db:
        key = "hardware-comic:" + HardwareRecording.device_id + ":" + HardwareRecording.recording_id
        has_artifact = exists(select(DiaryArtifact.id).where(
            DiaryArtifact.entry_id == DiaryEntry.id, DiaryArtifact.user_id == HardwareRecording.user_id))
        rows = (await db.scalars(select(HardwareRecording.id)
            .join(DiaryEntry, and_(DiaryEntry.id == HardwareRecording.entry_id,
                                  DiaryEntry.user_id == HardwareRecording.user_id))
            .join(HardwareDevice, and_(HardwareDevice.id == HardwareRecording.device_id,
                                       HardwareDevice.user_id == HardwareRecording.user_id,
                                       HardwareDevice.revoked_at.is_(None)))
            .join(User, User.id == HardwareRecording.user_id)
            .outerjoin(Job, and_(Job.user_id == HardwareRecording.user_id, Job.idempotency_key == key))
            .where(HardwareRecording.state == "ready",
                   or_(not app.state.settings.REQUIRE_WECHAT_BINDING,
                       and_(User.wechat_openid.is_not(None), User.wechat_openid != "")),
                   DiaryEntry.event_json["_hardware_auto_comic"].as_boolean().is_(True),
                   DiaryEntry.event_json["_hardware_comic_error"].as_string().is_(None),
                   or_(Job.id.is_(None), Job.status == "queued"), ~has_artifact)
            .order_by(HardwareRecording.created_at).limit(20))).all()
    for row_id in rows:
        enqueue_hardware_comic(app, row_id)
