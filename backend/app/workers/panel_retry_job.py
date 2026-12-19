from datetime import datetime, timezone
from pathlib import Path
import asyncio

from voonie.backend.app.services.leases import owns_job
from sqlalchemy import select, update

from voonie.backend.app.db.models import DiaryArtifact, Job, Panel, User
from voonie.backend.app.models.schemas import CharacterConfig, ComicPanel, Storyboard
from voonie.backend.app.workers.comic_job import update_job


async def execute_panel_retry_job(context: dict, job_id: str) -> None:
    session_factory = context["session_factory"]
    async with session_factory() as session:
        claimed = await session.execute(
            update(Job).where(owns_job(job_id, context.get("lease_id"), starting=True))
            .values(status="running", stage="rendering", progress=0.3)
        )
        await session.commit()
        if claimed.rowcount != 1:
            return
        job = await session.get(Job, job_id)
        owner = await session.get(User, job.user_id)
        request_data = dict(job.request_json)
        artifact = await session.get(DiaryArtifact, request_data["artifact_id"])
        panel = await session.scalar(
            select(Panel).where(
                Panel.artifact_id == request_data["artifact_id"],
                Panel.panel_no == request_data["panel_no"],
            )
        )
        if artifact is None or panel is None:
            await session.execute(
                update(Job).execution_options(synchronize_session=False).where(owns_job(job_id, context.get("lease_id"))).values(
                    status="failed", stage="failed", error="artifact_or_panel_missing",
                    finished_at=datetime.now(timezone.utc))
            )
            await session.commit()
            return
        storyboard_panel = ComicPanel.model_validate(panel.storyboard_json)
        snapshot = artifact.character_snapshot_json or {}
        source_job = await session.get(Job, artifact.job_id)
        source_data = dict(source_job.request_json or {}) if source_job else {}
        character = CharacterConfig(
            character_name=snapshot.get("character_name", "我"),
            appearance_prompt=snapshot.get("appearance_prompt", CharacterConfig().appearance_prompt),
            style_preset=snapshot.get("style_preset", "chibi_manga"),
            visual_identity=snapshot.get("visual_identity", "human"),
        )
        sibling = await session.scalar(
            select(Panel).where(
                Panel.artifact_id == artifact.id,
                Panel.panel_no != panel.panel_no,
            ).order_by(Panel.panel_no)
        )
        identity_reference = (
            Path(sibling.image_key).read_bytes()
            if sibling is not None and sibling.image_key and Path(sibling.image_key).is_file()
            else None
        )

    try:
        image_service = context["image_service"]
        if getattr(image_service.provider, "scene_prompt_required", False):
            style = source_data.get("custom_style") or image_service.settings.STYLE_PRESETS[character.style_preset]
            identity_reference = await image_service.independent_identity(
                job.user_id, character, snapshot.get("bible"), style, source_data,
            )
        image_path, prompt = await context["image_service"].generate_panel_image(
            storyboard_panel,
            character,
            source_data.get("custom_style"),
            ref_image=identity_reference,
            character_bible=snapshot.get("bible"),
            seed=source_data.get("character_seed"),
            review_openid=owner.wechat_openid if owner else None,
        )
        storyboard_panel.image_url = context["storage"].get_file_url(image_path)
        async with session_factory() as session:
            completed = await session.execute(
                update(Job).where(owns_job(job_id, context.get("lease_id")))
                .values(status="done", stage="done", progress=1.0, finished_at=datetime.now(timezone.utc))
            )
            if completed.rowcount != 1:
                await session.rollback()
                context["storage"].delete(image_path)
                return
            artifact = await session.get(DiaryArtifact, request_data["artifact_id"])
            panels = (await session.scalars(
                select(Panel).where(Panel.artifact_id == artifact.id).order_by(Panel.panel_no)
            )).all()
            target = next(item for item in panels if item.panel_no == request_data["panel_no"])
            target.image_key = str(image_path)
            target.prompt_snapshot = prompt
            target.status = "completed"
            target.retry_count += 1
            target.storyboard_json = storyboard_panel.model_dump(mode="json")
            rebuilt_panels = [ComicPanel.model_validate(item.storyboard_json) for item in panels]
            if len(rebuilt_panels) < 4:
                rebuilt_panels.extend(rebuilt_panels[: 4 - len(rebuilt_panels)])
            storyboard = Storyboard(
                title=artifact.title,
                emotion={
                    "primary_emotion": artifact.emotion_label,
                    "emotion_label_zh": artifact.emotion_label,
                    "mood_score": artifact.mood_score,
                    "analysis": artifact.companion_note,
                },
                panels=rebuilt_panels[:4],
                companion_note=artifact.companion_note,
            )
            panel_paths = [Path(item.image_key) for item in panels][:4]
            composite_path = await asyncio.to_thread(
        context["composer"].compose_4panel_strip, storyboard, panel_paths, job_id
            )
            artifact.composite_key = str(composite_path)
            artifact.panel_keys_json = [str(path) for path in panel_paths]
            job = await session.get(Job, job_id)
            job.result_json = {
                "artifact_id": artifact.id,
                "panel_no": target.panel_no,
                "image_url": context["storage"].get_file_url(image_path),
                "composite_comic_url": context["storage"].get_file_url(composite_path),
            }
            await session.commit()
    except Exception as exc:
        await update_job(
            session_factory,
            job_id,
            lease_id=context.get("lease_id"),
            status="failed",
            stage="failed",
            progress=0.0,
            error=f"{type(exc).__name__}: {exc}",
            finished=True,
        )
        raise
