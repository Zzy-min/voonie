"""Durable opt-in voice submissions. Only pre-dispatch work is restartable."""
import asyncio
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

from sqlalchemy import select, update, func

from voonie.backend.app.api.content_review import review_text
from voonie.backend.app.db.models import DiaryEntry, User
from voonie.backend.app.services.burst import busy, transcribe


async def capacity(db):
    await db.execute(update(DiaryEntry).where(False).values(status="processing"))
    n = await db.scalar(select(func.count()).select_from(DiaryEntry).where(
        DiaryEntry.status == "processing", DiaryEntry.audio_key.like("voice_%")))
    if n >= 9:
        raise busy("asr")


def schedule(app, entry_id):
    if entry_id in app.state.voice_pending:
        return
    app.state.voice_pending.add(entry_id)
    task = asyncio.create_task(process(app, entry_id))
    app.state.inline_tasks.add(task)
    task.add_done_callback(app.state.inline_tasks.discard)
    task.add_done_callback(lambda _: app.state.voice_pending.discard(entry_id))


async def process(app, key):
    async with app.state.voice_workers, app.state.db_session_factory() as db:
        entry = await db.get(DiaryEntry, key)
        if not entry or entry.status != "processing" or not entry.audio_key:
            return
        name = entry.audio_key
        if Path(name).name != name or not name.startswith("voice_"):
            return
        path = app.state.settings.TEMP_MEDIA_DIR / name
        state = entry.event_json.copy()
        queued = state.get("_voice_phase") == "queued"
        if queued:
            claim = await db.execute(update(DiaryEntry).where(
                DiaryEntry.id == key, DiaryEntry.status == "processing",
                DiaryEntry.event_json["_voice_phase"].as_string() == "queued"
            ).values(event_json={**state, "_voice_phase":"dispatched"}))
            await db.commit()
            if not claim.rowcount:
                return
        status, text = "analysis_failed", ""
        events = {"_source_hash":state["_source_hash"],"voice_failed":True}
        try:
            deadline = entry.audio_delete_after
            if not queued or not deadline or deadline.replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc):
                return
            if path.is_symlink() or path.stat().st_size > app.state.settings.MAX_AUDIO_BYTES:
                return
            owner = await db.get(User, entry.user_id)
            if not owner:
                return
            audio = await asyncio.to_thread(path.read_bytes)
            async with asyncio.timeout(150):
                transcript = await transcribe(app, owner.id, audio, name)
                await review_text(SimpleNamespace(app=app), owner, transcript)
            status, text = "draft", transcript
            events = {"_raw_transcript": text, "_source_hash":state["_source_hash"],
                      "_confirmed":False,"analysis_pending":True}
        except Exception:
            # The provider may have accepted the audio. Never auto-resubmit.
            pass
        finally:
            path.unlink(missing_ok=True)
            await db.execute(update(DiaryEntry).where(
                DiaryEntry.id == key, DiaryEntry.status == "processing", DiaryEntry.audio_key == name
            ).values(status=status,redacted_text=text,event_json=events,audio_key=None,audio_delete_after=None))
            await db.commit()


async def recover(app):
    async with app.state.db_session_factory() as db:
        ids = (await db.scalars(select(DiaryEntry.id).where(
            DiaryEntry.status == "processing", DiaryEntry.audio_key.like("voice_%"),
            DiaryEntry.event_json["_voice_phase"].as_string().in_(["queued","dispatched"])))).all()
    for key in ids:
        schedule(app, key)

