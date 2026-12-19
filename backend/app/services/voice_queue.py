"""Durable opt-in voice submissions. Only pre-dispatch work is restartable."""
import asyncio
import logging
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

from sqlalchemy import select, update, func

from voonie.backend.app.api.content_review import review_text
from voonie.backend.app.db.models import DiaryEntry, User
from voonie.backend.app.services.burst import busy, transcribe_admitted
from voonie.backend.app.core.exceptions import ApiError

log = logging.getLogger("uvicorn.error")


async def capacity(db):
    await db.execute(update(DiaryEntry).where(False).values(status="processing"))
    n = await db.scalar(select(func.count()).select_from(DiaryEntry).where(
        DiaryEntry.status == "processing", DiaryEntry.audio_key.like("voice_%")))
    if n >= 9:
        raise busy("asr")


def schedule(app, entry_id, ticket=None):
    if entry_id in app.state.voice_pending:
        if ticket is not None:
            app.state.compute.voice.release(ticket)
        return
    app.state.voice_pending.add(entry_id)
    task = asyncio.create_task(process(app, entry_id, ticket))
    app.state.inline_tasks.add(task)
    task.add_done_callback(app.state.inline_tasks.discard)
    task.add_done_callback(lambda _: app.state.voice_pending.discard(entry_id))


async def process(app, key, ticket=None):
    gate = app.state.compute.voice
    factory = app.state.db_session_factory
    try:
        async with factory() as db:
            entry = await db.get(DiaryEntry, key)
            if not entry or entry.status != "processing" or not entry.audio_key:
                return
            name, owner_id = entry.audio_key, entry.user_id
            state = entry.event_json.copy()
            deadline = entry.audio_delete_after
        if Path(name).name != name or not name.startswith("voice_"):
            return
        path = app.state.settings.TEMP_MEDIA_DIR / name
        where = (DiaryEntry.id == key, DiaryEntry.status == "processing", DiaryEntry.audio_key == name)
        status, text = "analysis_failed", ""
        events = {"_source_hash":state["_source_hash"],"voice_failed":True}
        # A recovered dispatched request may have incurred a charge. Never replay it.
        while state.get("_voice_phase") == "queued" and deadline:
            remaining = (deadline.replace(tzinfo=timezone.utc) - datetime.now(timezone.utc)).total_seconds()
            if remaining <= 0:
                break
            dispatched = False
            try:
                size = path.stat().st_size
                if path.is_symlink() or size > app.state.settings.MAX_AUDIO_BYTES:
                    break
                # New submissions own a place before the HTTP 202. Recovered
                # submissions may have to wait for byte capacity after restart.
                slot, ticket = ticket, None
                async with gate.take(owner_id, size, ticket=slot, timeout=remaining):
                    async with factory() as db:
                        owner = await db.get(User, owner_id)
                        if not owner:
                            return
                        claim = await db.execute(update(DiaryEntry).where(
                            *where, DiaryEntry.event_json["_voice_phase"].as_string() == "queued"
                        ).values(event_json={**state, "_voice_phase":"dispatched"}))
                        await db.commit()
                        if not claim.rowcount:
                            return
                    audio = await asyncio.to_thread(path.read_bytes)
                    dispatched = True
                    async with asyncio.timeout(150):
                        transcript = await transcribe_admitted(app, audio, name)
                async with asyncio.timeout(30):
                    await review_text(SimpleNamespace(app=app), owner, transcript)
                status, text = "draft", transcript
                events = {"_raw_transcript": text, "_source_hash":state["_source_hash"],
                          "_confirmed":False,"analysis_pending":True}
                break
            except ApiError as exc:
                if not dispatched and getattr(exc, "before_provider", False):
                    await asyncio.sleep(min(1, remaining))
                    continue
                log.warning("async_voice_failed code=%s", exc.code)
                break
            except Exception as exc:
                log.warning("async_voice_failed error=%s", type(exc).__name__)
                break
        async with factory() as db:
            await db.execute(update(DiaryEntry).where(*where).values(
                status=status,redacted_text=text,event_json=events,audio_key=None,audio_delete_after=None))
            await db.commit()
        path.unlink(missing_ok=True)
    finally:
        if ticket is not None:
            gate.release(ticket)


async def recover(app):
    async with app.state.db_session_factory() as db:
        ids = (await db.scalars(select(DiaryEntry.id).where(
            DiaryEntry.status == "processing", DiaryEntry.audio_key.like("voice_%"),
            DiaryEntry.event_json["_voice_phase"].as_string().in_(["queued","dispatched"])))).all()
    for key in ids:
        schedule(app, key)

