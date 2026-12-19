"""Durable recording processing with optional automatic comic generation."""
import asyncio
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import or_, select, update
from sqlalchemy.exc import IntegrityError

from voonie.backend.app.api.content_review import review_text
from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.db.hardware import HardwareDevice, HardwareLimit, HardwareRecording
from voonie.backend.app.db.models import DiaryEntry, User

logger = logging.getLogger(__name__)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


async def consume_limit(db, key: str, limit: int) -> None:
    now = utcnow()
    bucket = f"{key}:{now.strftime('%Y%m%d%H')}"
    changed = await db.execute(update(HardwareLimit).where(
        HardwareLimit.key == bucket, HardwareLimit.count < limit,
    ).values(count=HardwareLimit.count + 1))
    if changed.rowcount:
        await db.commit(); return
    db.add(HardwareLimit(key=bucket, count=1, expires_at=now + timedelta(hours=2)))
    try:
        await db.commit(); return
    except IntegrityError:
        await db.rollback()
    changed = await db.execute(update(HardwareLimit).where(
        HardwareLimit.key == bucket, HardwareLimit.count < limit,
    ).values(count=HardwareLimit.count + 1))
    if changed.rowcount:
        await db.commit(); return
    await db.rollback()
    raise ApiError(429, "hardware_rate_limit", "设备请求过于频繁，请稍后重试", headers={"Retry-After": "3600"})


async def lock_device_for_publication(db, device_id: str, user_id: str) -> bool:
    # A conditional no-op UPDATE acquires the same write/row lock as revoke,
    # on both SQLite and PostgreSQL. Keep it until the diary transaction commits.
    changed = await db.execute(update(HardwareDevice).where(
        HardwareDevice.id == device_id, HardwareDevice.user_id == user_id,
        HardwareDevice.revoked_at.is_(None),
    ).values(name=HardwareDevice.name))
    return changed.rowcount == 1


async def process_recording(app, row_id: str) -> None:
    async with app.state.hardware_semaphore:
        async with app.state.db_session_factory() as db:
            now = utcnow()
            changed = await db.execute(update(HardwareRecording).where(
                HardwareRecording.id == row_id,
                or_(HardwareRecording.state == "queued",
                    (HardwareRecording.state == "processing") & (HardwareRecording.lease_until < now)),
            ).values(state="processing", lease_until=now + timedelta(minutes=10), error=None))
            await db.commit()
            if not changed.rowcount:
                return
            row = await db.get(HardwareRecording, row_id)
            try:
                async with asyncio.timeout(240):
                    device = await db.get(HardwareDevice, row.device_id)
                    user = await db.get(User, row.user_id)
                    if not user or not device or device.revoked_at or device.user_id != row.user_id:
                        raise ApiError(403, "device_revoked", "设备已解绑")
                    if app.state.settings.REQUIRE_WECHAT_BINDING and not user.wechat_openid:
                        raise ApiError(403, "wechat_binding_required", "请先绑定微信")
                    local_id = f"hardware:{row.device_id}:{row.recording_id}"
                    existing = await db.scalar(select(DiaryEntry).where(
                        DiaryEntry.user_id == row.user_id, DiaryEntry.local_id == local_id))
                    if existing:
                        row.entry_id = existing.id; row.state = "ready"; row.lease_until = None
                        await db.commit(); return
                    if not app.state.asr_service.supports_real_transcription:
                        raise ApiError(503, "asr_not_configured", "尚未配置真实语音识别")
                    audio = await asyncio.to_thread(Path(row.audio_path).read_bytes)
                    from voonie.backend.app.services.burst import transcribe
                    transcript = await transcribe(app, row.user_id, audio, filename="hardware.wav")
                    if not transcript.strip() or len(transcript) > 20000:
                        raise ValueError("invalid transcript")
                    # Review both original and any automated cleanup. Ambiguous
                    # changes requiring confirmation retain the original speech.
                    request = type("HardwareRequest", (), {"app": app})()
                    await review_text(request, user, transcript)
                    polished = await app.state.transcript_polisher.polish(transcript)
                    text = transcript if polished.requires_confirmation else polished.text
                    await review_text(request, user, text)
                    analysis = await app.state.diary_analyzer.analyze(text)
                    # Re-check revocation after model calls and before publication.
                    if not await lock_device_for_publication(db, row.device_id, row.user_id):
                        raise ApiError(403, "device_revoked", "设备已解绑")
                    await db.refresh(device)
                    if device.revoked_at or device.user_id != row.user_id:
                        raise ApiError(403, "device_revoked", "设备已解绑")
                    extra = {"_raw_transcript": transcript, "_source_hash": row.source_hash,
                             "_confirmed": True, "_hardware_device_id": row.device_id,
                             "_hardware_recording_id": row.recording_id}
                    if app.state.settings.HARDWARE_AUTO_COMIC_ENABLED:
                        extra["_hardware_auto_comic"] = True
                    entry = DiaryEntry(user_id=row.user_id, local_id=local_id,
                        entry_date=row.captured_at, timezone=row.timezone, input_type="voice",
                        redacted_text=text, status="confirmed", emotion_json=analysis.public_emotion(),
                        event_json=analysis.stored_events(extra))
                    db.add(entry)
                    await db.flush()
                    row.entry_id = entry.id; row.state = "ready"; row.lease_until = None; row.error = None
                    await db.commit()
                    from voonie.backend.app.services import hardware_comic
                    hardware_comic.enqueue_hardware_comic(app, row_id)
            except Exception as exc:
                await db.rollback()
                row = await db.get(HardwareRecording, row_id)
                if row:
                    # Admission can fail before any provider call. Only this
                    # case is safe to defer to the next hardware recovery scan.
                    row.state = "queued" if isinstance(exc, ApiError) and exc.code == "asr_busy" and getattr(exc, "before_provider", False) else "failed"
                    row.lease_until = None
                    row.error = exc.code if isinstance(exc, ApiError) else "processing_failed"
                    await db.commit()
                logger.warning("Hardware recording processing failed: %s", type(exc).__name__)


def enqueue_recording(app, row_id: str) -> None:
    if row_id in app.state.hardware_inflight or len(app.state.hardware_inflight) >= 9:
        return
    app.state.hardware_inflight.add(row_id)
    task = asyncio.create_task(process_recording(app, row_id))
    app.state.inline_tasks.add(task)
    task.add_done_callback(app.state.inline_tasks.discard)
    task.add_done_callback(lambda _: app.state.hardware_inflight.discard(row_id))


async def recovery_loop(app) -> None:
    while True:
        try:
            async with app.state.db_session_factory() as db:
                rows = (await db.scalars(select(HardwareRecording.id).where(or_(
                    HardwareRecording.state == "queued",
                    (HardwareRecording.state == "processing") & (HardwareRecording.lease_until < utcnow()),
                )).limit(20))).all()
            for row_id in rows:
                enqueue_recording(app, row_id)
            from voonie.backend.app.services.hardware_comic import recover_hardware_comics
            await recover_hardware_comics(app)
        except Exception as exc:
            logger.error("Hardware recovery scan failed: %s", type(exc).__name__)
        await asyncio.sleep(30)
