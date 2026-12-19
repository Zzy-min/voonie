import asyncio
from datetime import datetime, timezone
from pathlib import Path
import uuid

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from sqlalchemy import func, null, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from voonie.backend.app.api.deps import get_current_user
from voonie.backend.app.api.content_review import review_embedded_reference, review_text
from voonie.backend.app.services.guest_generation_limit import require_guest_generation_slot
from voonie.backend.app.api.deps import TEST_USER_ID
from voonie.backend.app.db.models import Base, DiaryArtifact, DiaryEntry, DiaryReference, Job, Panel, User
from voonie.backend.app.db.session import get_db
from voonie.backend.app.models.schemas import (
    CharacterConfig,
    ComicGenerationResponse,
    ComicPanel,
    DiaryEditRequest,
    GenerateComicFromTextRequest,
    RegeneratePanelRequest,
    Storyboard,
)
from voonie.backend.app.services.audio_duration import (
    AudioMetadataError,
    audio_duration_seconds,
    is_within_audio_duration_limit,
    resolve_audio_content_type,
)
from voonie.backend.app.services.legacy_diary_sanitizer import sanitize_legacy_diary_result
from voonie.backend.app.workers.comic_job import execute_comic_job

router = APIRouter(prefix="/diaries", tags=["Diaries"])


def normalized_created_at(value: str | None, fallback: datetime) -> str:
    parsed = fallback
    if value:
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            parsed = fallback
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat()


def utc_isoformat(value: datetime | None) -> str | None:
    """Serialize SQLite datetimes as explicit UTC instead of ambiguous local time."""
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat()


def compatibility_response(job: Job, entry: DiaryEntry | None = None) -> ComicGenerationResponse:
    result = sanitize_legacy_diary_result(job.result_json or {}, job.request_json)
    user_edit = (job.result_json or {}).get("user_edit") or {}
    return ComicGenerationResponse(
        task_id=job.id,
        job_id=job.id,
        entry_id=result.get("entry_id", job.request_json.get("entry_id")),
        title=user_edit.get("title") or result["title"],
        raw_transcript=result.get("raw_transcript", job.request_json.get("text", "")),
        organized_diary=user_edit.get("content") or result.get(
            "organized_diary",
            result.get("raw_transcript", job.request_json.get("text", "")),
        ),
        emotion=result["emotion"],
        emotion_curve=result.get(
            "emotion_curve",
            [{
                "label": result["emotion"]["emotion_label_zh"],
                "intensity": result["emotion"]["mood_score"],
                "evidence": result.get("raw_transcript", job.request_json.get("text", ""))[:40],
            }],
        ),
        key_quote=result.get("key_quote"),
        panels=result["panels"],
        composite_comic_url=result.get("composite_comic_url"),
        companion_note=result["companion_note"],
        created_at=normalized_created_at(result.get("created_at"), job.created_at),
        edit_version=int(user_edit.get("version") or 0),
        entry_date=utc_isoformat(entry.entry_date) if entry else None,
        timezone=entry.timezone if entry else None,
        updated_at=user_edit.get("updated_at") or (job.updated_at.isoformat() if job.updated_at else None),
        reference_images=job.request_json.get("reference_images") or (
            [job.request_json["reference_image"]] if job.request_json.get("reference_image") else []
        ),
    )


def _quick_note_response(entry: DiaryEntry) -> ComicGenerationResponse:
    """Serialize a text/voice-only DiaryEntry as a ComicGenerationResponse."""
    text_val = (entry.redacted_text or "").strip()
    first_line = text_val.splitlines()[0].strip() if text_val else ""
    title = (first_line[:18] + "…") if len(first_line) > 18 else (first_line or "轻量文字记录")
    emotion_data = dict(entry.emotion_json or {}) if isinstance(entry.emotion_json, dict) else {}
    label_zh = str(emotion_data.get("emotion_label_zh") or emotion_data.get("label") or "平静")
    score = int(emotion_data.get("mood_score") or 6)
    score = max(1, min(10, score))
    primary = str(emotion_data.get("primary_emotion") or "relaxed")
    analysis = str(emotion_data.get("analysis") or "轻记录已温柔收进日记本。")
    note_id = f"note-{entry.id}"
    return ComicGenerationResponse(
        task_id=note_id,
        job_id=note_id,
        entry_id=entry.id,
        title=entry.title or title,
        raw_transcript=text_val,
        organized_diary=text_val,
        emotion={
            "primary_emotion": primary,
            "secondary_emotion": emotion_data.get("secondary_emotion"),
            "emotion_label_zh": label_zh,
            "mood_score": score,
            "emotion_intensity": int(emotion_data.get("emotion_intensity") or 5),
            "confidence": float(emotion_data.get("confidence") or 0.7),
            "analysis": analysis,
        },
        emotion_curve=[{"label": label_zh, "intensity": score, "evidence": text_val[:40] or title}],
        key_quote=first_line[:60] or None,
        panels=[],
        composite_comic_url=None,
        companion_note="已记录为轻量文字日记。",
        created_at=utc_isoformat(entry.entry_date or entry.created_at) or datetime.now(timezone.utc).isoformat(),
        edit_version=entry.edit_version,
        entry_date=utc_isoformat(entry.entry_date),
        timezone=entry.timezone,
        updated_at=utc_isoformat(entry.updated_at),
        reference_images=[],
    )


async def diary_entry_for_job(job: Job, db: AsyncSession) -> DiaryEntry | None:
    entry_id = (job.result_json or {}).get("entry_id") or (job.request_json or {}).get("entry_id")
    return await db.get(DiaryEntry, entry_id) if entry_id else None


def deprecate(response: Response) -> None:
    response.headers["Deprecation"] = "true"
    response.headers["Sunset"] = "Wed, 27 Aug 2027 00:00:00 GMT"
    response.headers["Link"] = '</api/v1/jobs/comic>; rel="successor-version"'


async def run_compat_job(
    request: Request, db: AsyncSession, user: User, payload: dict, key: str | None
) -> Job | JSONResponse:
    user_id = user.id
    await review_text(request, user, "\n".join(str(payload.get(key) or "") for key in ("text", "custom_style")))
    await review_embedded_reference(request, user, payload.get("ref_image_b64"))
    # Some legacy tests instantiate TestClient without entering its lifespan.
    if request.app.state.settings.TESTING:
        async with request.app.state.db_engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        if await db.get(User, TEST_USER_ID) is None:
            db.add(User(id=TEST_USER_ID, device_id="test-device"))
            await db.commit()
    if key:
        existing = await db.scalar(select(Job).where(Job.user_id == user_id, Job.idempotency_key == key))
        if existing is not None:
            if existing.status == "done":
                return existing
            raise HTTPException(status_code=409, detail="An unfinished request already uses this idempotency key")
    await request.app.state.rate_limiter.consume(
        db,
        user_id,
        "comic",
        request.app.state.settings.COMIC_HOURLY_LIMIT,
        commit=False,
    )
    await require_guest_generation_slot(db, user)
    job = Job(user_id=user_id, type="comic", request_json=payload, idempotency_key=key)
    db.add(job)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if key is None:
            raise
        existing = await db.scalar(select(Job).where(Job.user_id == user_id, Job.idempotency_key == key))
        if existing is None:
            raise
        if existing.status == "done":
            return existing
        raise HTTPException(status_code=409, detail="An unfinished request already uses this idempotency key")
    # The committed job already has an ID. Do not pin a connection while waiting.
    context = {
        "settings": request.app.state.settings,
        "wechat_subscribe_client": getattr(request.app.state, "wechat_subscribe_client", None),
        "session_factory": request.app.state.db_session_factory,
        "storyboard_agent": request.app.state.storyboard_agent,
        "image_service": request.app.state.image_service,
        "composer": request.app.state.composer,
        "storage": request.app.state.storage,
        "embedding_provider": request.app.state.embedding_provider,
    }
    from voonie.backend.app.services.leases import run_claimed
    task = asyncio.create_task(run_claimed(context, job.id, execute_comic_job))
    request.app.state.inline_tasks.add(task)
    task.add_done_callback(request.app.state.inline_tasks.discard)
    done, _ = await asyncio.wait({task}, timeout=request.app.state.settings.COMPAT_WAIT_SECONDS)
    if not done:
        return JSONResponse(status_code=202, content={"job_id": job.id, "status": "queued"})
    await task
    await db.refresh(job)
    if job.status != "done":
        raise HTTPException(status_code=502, detail=job.error or "Comic generation failed")
    return job


@router.get("", response_model=list[ComicGenerationResponse])
async def list_diaries(
    limit: int | None = Query(default=None, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    start_date: datetime | None = Query(default=None),
    end_date: datetime | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    for field_name, value in (("start_date", start_date), ("end_date", end_date)):
        if value is not None and value.tzinfo is None:
            raise HTTPException(status_code=422, detail=f"{field_name} must include a UTC offset")
    if start_date is not None:
        start_date = start_date.astimezone(timezone.utc)
    if end_date is not None:
        end_date = end_date.astimezone(timezone.utc)
    if start_date is not None and end_date is not None and start_date > end_date:
        raise HTTPException(status_code=422, detail="start_date must not be after end_date")

    # Page lightweight keys first so the DB only loads full job payloads for
    # the requested slice. Keep comics whose source entry is no longer present.
    comics = (
        select(
            Job.id.label("job_id"),
            DiaryEntry.id.label("entry_id"),
            func.coalesce(DiaryEntry.entry_date, Job.created_at).label("recorded_at"),
            Job.created_at.label("created_at"),
        )
        .join_from(Job, DiaryArtifact, DiaryArtifact.job_id == Job.id)
        .outerjoin(
            DiaryEntry,
            (DiaryEntry.id == DiaryArtifact.entry_id) & (DiaryEntry.user_id == current_user.id),
        )
        .where(Job.user_id == current_user.id, DiaryArtifact.user_id == current_user.id, Job.status == "done")
    )
    has_artifact = select(DiaryArtifact.id).where(
        DiaryArtifact.entry_id == DiaryEntry.id, DiaryArtifact.user_id == current_user.id,
    ).exists()
    notes = select(null(), DiaryEntry.id, DiaryEntry.entry_date, DiaryEntry.created_at).where(
        DiaryEntry.user_id == current_user.id,
        DiaryEntry.status == "confirmed",
        ~has_artifact,
    )
    if start_date is not None:
        comics = comics.where(func.coalesce(DiaryEntry.entry_date, Job.created_at) >= start_date)
        notes = notes.where(DiaryEntry.entry_date >= start_date)
    if end_date is not None:
        comics = comics.where(func.coalesce(DiaryEntry.entry_date, Job.created_at) <= end_date)
        notes = notes.where(DiaryEntry.entry_date <= end_date)

    combined = comics.union_all(notes).subquery()

    def ordering(keys):
        return (
            keys.recorded_at.desc(), keys.job_id.is_(None), keys.created_at.desc(),
            keys.job_id.desc(), keys.entry_id.desc(),
        )

    page = select(combined).order_by(*ordering(combined.c)).offset(offset).limit(limit).subquery()
    statement = (
        select(Job, DiaryEntry)
        .select_from(page)
        .outerjoin(Job, Job.id == page.c.job_id)
        .outerjoin(DiaryEntry, DiaryEntry.id == page.c.entry_id)
        .order_by(*ordering(page.c))
    )
    return [
        compatibility_response(job, entry) if job is not None else _quick_note_response(entry)
        for job, entry in await db.execute(statement)
    ]


@router.get("/{job_id}", response_model=ComicGenerationResponse)
async def get_diary(
    job_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if job_id.startswith("note-"):
        entry = await db.scalar(
            select(DiaryEntry).where(
                DiaryEntry.id == job_id[5:],
                DiaryEntry.user_id == current_user.id,
                DiaryEntry.status == "confirmed",
            )
        )
        if entry is None:
            raise HTTPException(status_code=404, detail="Diary not found")
        return _quick_note_response(entry)
    job = await db.scalar(
        select(Job)
        .join(DiaryArtifact, DiaryArtifact.job_id == Job.id)
        .where(Job.id == job_id, Job.user_id == current_user.id, Job.status == "done")
    )
    if job is None:
        raise HTTPException(status_code=404, detail="Diary not found")
    return compatibility_response(job, await diary_entry_for_job(job, db))


@router.put("/{job_id}", response_model=ComicGenerationResponse)
@router.patch("/{job_id}", response_model=ComicGenerationResponse)
async def edit_diary(
    job_id: str,
    payload: DiaryEditRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if job_id.startswith("note-"):
        owned_note = (
            DiaryEntry.id == job_id[5:],
            DiaryEntry.user_id == current_user.id,
            DiaryEntry.status == "confirmed",
        )
        version_query = select(DiaryEntry.edit_version).where(*owned_note)
        current_version = await db.scalar(version_query)
        if current_version is None:
            raise HTTPException(status_code=404, detail="Diary not found")
        if payload.expected_version == current_version:
            await review_text(request, current_user, f"{payload.title}\n{payload.content}")
            updated = await db.scalar(
                update(DiaryEntry)
                .where(*owned_note, DiaryEntry.edit_version == payload.expected_version)
                .values(title=payload.title, redacted_text=payload.content, edit_version=DiaryEntry.edit_version + 1)
                .returning(DiaryEntry)
            )
            if updated is not None:
                response = _quick_note_response(updated)
                await db.commit()
                return response
            current_version = await db.scalar(version_query)
            if current_version is None:
                raise HTTPException(status_code=404, detail="Diary not found")
        raise HTTPException(status_code=409, detail={
            "code": "edit_conflict",
            "message": "Diary was edited on another device",
            "current_version": current_version,
        })
    job = await db.scalar(
        select(Job)
        .join(DiaryArtifact, DiaryArtifact.job_id == Job.id)
        .where(Job.id == job_id, Job.user_id == current_user.id, Job.status == "done")
    )
    if job is None:
        raise HTTPException(status_code=404, detail="Diary not found")
    result = dict(job.result_json or {})
    current_edit = result.get("user_edit") or {}
    current_version = int(current_edit.get("version") or 0)
    if payload.expected_version != current_version:
        raise HTTPException(status_code=409, detail={
            "code": "edit_conflict",
            "message": "Diary was edited on another device",
            "current_version": current_version,
        })
    await review_text(request, current_user, f"{payload.title}\n{payload.content}")
    await db.refresh(job)
    latest_result = dict(job.result_json or {})
    latest_edit = latest_result.get("user_edit") or {}
    latest_version = int(latest_edit.get("version") or 0)
    if payload.expected_version != latest_version:
        raise HTTPException(status_code=409, detail={
            "code": "edit_conflict",
            "message": "Diary was edited on another device",
            "current_version": latest_version,
        })
    latest_result["user_edit"] = {
        "title": payload.title,
        "content": payload.content,
        "version": latest_version + 1,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    job.result_json = latest_result
    artifact = await db.scalar(select(DiaryArtifact).where(DiaryArtifact.job_id == job.id))
    if artifact is not None:
        artifact.title = payload.title
        artifact.transcript_redacted = payload.content
        artifact.version += 1
    await db.commit()
    await db.refresh(job)
    return compatibility_response(job, await diary_entry_for_job(job, db))


@router.delete("/{job_id}", status_code=204)
async def delete_diary(
    job_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if job_id.startswith("note-"):
        entry = await db.scalar(select(DiaryEntry).where(DiaryEntry.id == job_id[5:], DiaryEntry.user_id == current_user.id))
        if entry is None:
            raise HTTPException(status_code=404, detail="Diary not found")
        references = list((await db.scalars(select(DiaryReference).where(
            DiaryReference.entry_id == entry.id,
            DiaryReference.user_id == current_user.id,
        ))).all())
        for reference in references:
            request.app.state.storage.delete(reference.media_key)
        request.app.state.storage.delete(entry.audio_key)
        await db.delete(entry)
        await db.commit()
        return
    job = await db.scalar(select(Job).where(Job.id == job_id, Job.user_id == current_user.id))
    if job is None:
        raise HTTPException(status_code=404, detail="Diary not found")
    artifact = await db.scalar(select(DiaryArtifact).where(DiaryArtifact.job_id == job.id, DiaryArtifact.user_id == current_user.id))
    entry = None
    if artifact is not None:
        if artifact.entry_id:
            entry = await db.scalar(select(DiaryEntry).where(
                DiaryEntry.id == artifact.entry_id,
                DiaryEntry.user_id == current_user.id,
            ))
        panels = list((await db.scalars(select(Panel).where(Panel.artifact_id == artifact.id))).all())
        for key in [artifact.composite_key, *artifact.panel_keys_json, *(panel.image_key for panel in panels)]:
            request.app.state.storage.delete(key)
        await db.delete(artifact)
    await db.delete(job)
    # A generated diary owns its source entry in the current product model.
    # Remove the retained recording as part of the same user action instead of
    # leaving an inaccessible audio row/file behind.
    if entry is not None:
        references = list((await db.scalars(select(DiaryReference).where(
            DiaryReference.entry_id == entry.id,
            DiaryReference.user_id == current_user.id,
        ))).all())
        for reference in references:
            request.app.state.storage.delete(reference.media_key)
        request.app.state.storage.delete(entry.audio_key)
        await db.delete(entry)
    await db.commit()
    from voonie.backend.app.services.hardware_speech import clear_derived
    clear_derived(request.app, current_user.id, job_id=job_id)


@router.post("/{job_id}/panels/{panel_no}/regenerate", response_model=ComicGenerationResponse)
async def regenerate_panel(
    job_id: str,
    panel_no: int,
    request: Request,
    body: RegeneratePanelRequest | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if panel_no < 1 or panel_no > 5:
        raise HTTPException(status_code=400, detail="panel_no must be between 1 and 5")
    job = await db.scalar(select(Job).where(Job.id == job_id, Job.user_id == current_user.id))
    if job is None:
        raise HTTPException(status_code=404, detail="Diary not found")
    artifact = await db.scalar(select(DiaryArtifact).where(DiaryArtifact.job_id == job.id, DiaryArtifact.user_id == current_user.id))
    if artifact is None:
        raise HTTPException(status_code=404, detail="Diary artifact not found")
    panels = list((await db.scalars(select(Panel).where(Panel.artifact_id == artifact.id).order_by(Panel.panel_no))).all())
    target_panel = next((p for p in panels if p.panel_no == panel_no), None)
    if target_panel is None:
        raise HTTPException(status_code=404, detail=f"Panel {panel_no} not found")

    await request.app.state.rate_limiter.consume(
        db,
        current_user.id,
        "comic",
        request.app.state.settings.COMIC_HOURLY_LIMIT,
    )

    storyboard_panel = ComicPanel.model_validate(target_panel.storyboard_json)
    if body and body.custom_prompt:
        storyboard_panel.scene_desc = f"{storyboard_panel.scene_desc}, {body.custom_prompt}"

    snapshot = artifact.character_snapshot_json or {}
    character = (body.character if body and body.character else None) or CharacterConfig(
        character_name=snapshot.get("character_name", "我"),
        appearance_prompt=snapshot.get("appearance_prompt", CharacterConfig().appearance_prompt),
        style_preset=snapshot.get("style_preset", "chibi_manga"),
    )
    custom_style = (body.custom_style if body and body.custom_style else None)
    identity_panel = next(
        (item for item in panels if item.panel_no != panel_no and item.image_key and Path(item.image_key).is_file()),
        None,
    )
    identity_reference = (
        await asyncio.to_thread(Path(identity_panel.image_key).read_bytes)
        if identity_panel
        else None
    )
    if getattr(request.app.state.image_service.provider, "scene_prompt_required", False):
        source_data = dict(job.request_json or {})
        style = custom_style or source_data.get("custom_style") or request.app.state.settings.STYLE_PRESETS[character.style_preset]
        identity_reference = await request.app.state.image_service.independent_identity(
            current_user.id, character, snapshot.get("bible"), style, source_data,
        )

    image_path, prompt = await request.app.state.image_service.generate_panel_image(
        storyboard_panel,
        character,
        custom_style,
        ref_image=identity_reference,
        character_bible=snapshot.get("bible"),
        review_openid=current_user.wechat_openid,
    )
    storyboard_panel.image_url = request.app.state.storage.get_file_url(image_path)

    if target_panel.image_key and target_panel.image_key != str(image_path):
        request.app.state.storage.delete(target_panel.image_key)

    target_panel.image_key = str(image_path)
    target_panel.prompt_snapshot = prompt
    target_panel.status = "completed"
    target_panel.retry_count += 1
    target_panel.storyboard_json = storyboard_panel.model_dump(mode="json")

    rebuilt_panels = [ComicPanel.model_validate(item.storyboard_json) for item in panels]
    previous_result = job.result_json or {}

    storyboard = Storyboard(
        title=artifact.title,
        organized_diary=previous_result.get("organized_diary", artifact.transcript_redacted),
        emotion={
            "primary_emotion": artifact.emotion_label,
            "emotion_label_zh": artifact.emotion_label,
            "mood_score": artifact.mood_score,
            "analysis": artifact.companion_note,
        },
        emotion_curve=previous_result.get("emotion_curve") or [{
            "label": artifact.emotion_label,
            "intensity": artifact.mood_score,
            "evidence": artifact.transcript_redacted[:40],
        }],
        key_quote=previous_result.get("key_quote"),
        panels=rebuilt_panels,
        companion_note=artifact.companion_note,
    )
    panel_paths = [Path(item.image_key) for item in panels]
    if artifact.composite_key:
        request.app.state.storage.delete(artifact.composite_key)
    artifact.composite_key = None
    artifact.panel_keys_json = [str(path) for path in panel_paths]
    job.result_json = {
        **previous_result,
        "title": storyboard.title,
        "organized_diary": storyboard.organized_diary,
        "emotion": storyboard.emotion.model_dump(mode="json"),
        "emotion_curve": [point.model_dump(mode="json") for point in storyboard.emotion_curve],
        "key_quote": storyboard.key_quote,
        "panels": [panel.model_dump(mode="json") for panel in storyboard.panels],
        "composite_comic_url": None,
        "companion_note": storyboard.companion_note,
        "raw_transcript": job.request_json.get("raw_transcript", job.request_json.get("text", "")) if job.request_json else previous_result.get("raw_transcript", ""),
        "created_at": previous_result.get("created_at") or normalized_created_at(None, job.created_at),
    }
    await db.commit()
    await db.refresh(job)
    return compatibility_response(job, await diary_entry_for_job(job, db))


@router.post("/text-generate", response_model=ComicGenerationResponse)
async def generate_from_text(
    req: GenerateComicFromTextRequest,
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
):
    deprecate(response)
    payload = req.model_dump(mode="json") | {
        "local_id": idempotency_key or uuid.uuid4().hex,
        "input_type": "text",
    }
    job = await run_compat_job(request, db, current_user, payload, idempotency_key)
    if isinstance(job, JSONResponse):
        return job
    return compatibility_response(job)


@router.post("/voice-generate", response_model=ComicGenerationResponse)
async def generate_from_voice(
    request: Request,
    response: Response,
    audio_file: UploadFile = File(...),
    character_name: str = Form(default="我"),
    appearance_prompt: str = Form(default="a cute girl with short hair and yellow hoodie"),
    style_preset: str = Form(default="chibi_manga"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
):
    deprecate(response)
    declared_type = (audio_file.content_type or "").split(";", 1)[0].strip().lower()
    if (
        not request.app.state.asr_service.supports_real_transcription
        and not request.app.state.settings.ALLOW_MOCK_ASR
        and not request.app.state.settings.TESTING
    ):
        raise HTTPException(
            status_code=503,
            detail="服务器尚未配置真实语音识别；请使用浏览器实时识别或直接输入文字",
        )
    chunks: list[bytes] = []
    size = 0
    while chunk := await audio_file.read(1024 * 1024):
        size += len(chunk)
        if size > request.app.state.settings.MAX_AUDIO_BYTES:
            raise HTTPException(status_code=413, detail="Audio file exceeds the configured size limit")
        chunks.append(chunk)
    audio = b"".join(chunks)
    if not audio:
        raise HTTPException(status_code=400, detail="Empty audio file")
    content_type = resolve_audio_content_type(declared_type, audio[:16])
    if content_type not in request.app.state.settings.ALLOWED_AUDIO_TYPES:
        raise HTTPException(status_code=415, detail="Unsupported audio MIME type")
    if content_type == "audio/wav" and not (audio.startswith(b"RIFF") and audio[8:12] == b"WAVE"):
        raise HTTPException(status_code=415, detail="Audio content does not match its declared type")
    suffix = Path(audio_file.filename or "voice.bin").suffix.lower() or ".bin"
    temp_path = request.app.state.settings.TEMP_MEDIA_DIR / f"compat_voice_{uuid.uuid4().hex}{suffix}"
    try:
        temp_path.write_bytes(audio)
        try:
            duration = await asyncio.to_thread(audio_duration_seconds, temp_path, content_type)
        except AudioMetadataError as exc:
            raise HTTPException(status_code=415, detail="Audio duration metadata is invalid") from exc
        if not is_within_audio_duration_limit(duration, request.app.state.settings.MAX_AUDIO_SECONDS):
            raise HTTPException(status_code=413, detail="Audio duration exceeds the configured limit")
        from voonie.backend.app.services.burst import transcribe
        transcript = await transcribe(request.app, current_user.id, audio, filename=audio_file.filename)
    finally:
        temp_path.unlink(missing_ok=True)
    character = CharacterConfig(
        character_name=character_name,
        appearance_prompt=appearance_prompt,
        style_preset=style_preset,
    )
    payload = {
        "text": transcript,
        "character": character.model_dump(mode="json"),
        "custom_style": None,
        "local_id": idempotency_key or uuid.uuid4().hex,
        "input_type": "voice",
    }
    job = await run_compat_job(request, db, current_user, payload, idempotency_key)
    if isinstance(job, JSONResponse):
        return job
    return compatibility_response(job)
