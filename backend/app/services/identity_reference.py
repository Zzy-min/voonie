"""Reuse a retained illustration only for the same owner's exact visual setup."""
import asyncio
import logging
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import or_, select

from voonie.backend.app.db.models import DiaryArtifact, Job, Panel
from voonie.backend.app.models.schemas import CharacterConfig
from voonie.backend.app.services.prompt_builder import character_snapshot


def _read_retained_image(key: str, media_root: Path) -> bytes | None:
    try:
        path = Path(key).resolve()
        path.relative_to(media_root.resolve())
        if not path.is_file() or not 0 < path.stat().st_size <= 5 * 1024 * 1024:
            return None
        data = path.read_bytes()
        if len(data) > 5 * 1024 * 1024:
            return None
        if data.startswith(b'\x89PNG\r\n\x1a\n') or data.startswith(b'\xff\xd8\xff'):
            return data
    except (OSError, ValueError):
        return None
    return None


async def retained_identity_reference(
    session_factory,
    user_id: str,
    character: CharacterConfig,
    bible: dict | None,
    seed: int | None,
    custom_style: str | None,
    media_root: Path,
) -> bytes | None:
    # Human/animal reinterpretations must never inherit an unrelated narrator.
    if character.visual_identity != 'human':
        return None
    expected = character_snapshot(character, bible)
    async with session_factory() as session:
        candidates = (await session.execute(
            select(
                DiaryArtifact, Panel.image_key,
                Job.request_json['character_seed'].as_integer(),
                Job.request_json['custom_style'].as_string(),
            )
            .join(Job, DiaryArtifact.job_id == Job.id)
            .join(Panel, Panel.artifact_id == DiaryArtifact.id)
            .where(
                DiaryArtifact.user_id == user_id,
                Job.user_id == user_id,
                Job.status == 'done',
                DiaryArtifact.artifact_type == 'illustrated_diary',
                Panel.panel_no == 1,
                Panel.retry_count == 0,
                Panel.status == 'completed',
                Job.request_json['ref_image_b64'].as_string().is_(None),
                or_(Job.request_json['reference_inputs'].as_string().is_(None),
                    Job.request_json['reference_inputs'].as_string() == '[]'),
                or_(DiaryArtifact.expires_at.is_(None), DiaryArtifact.expires_at > datetime.now(timezone.utc)),
            )
            .order_by(DiaryArtifact.created_at.desc(), DiaryArtifact.id.desc())
            .limit(20)
        )).all()
    for artifact, image_key, prior_seed, prior_style in candidates:
        if artifact.character_snapshot_json != expected:
            continue
        if prior_seed != seed or (prior_style or '') != (custom_style or ''):
            continue
        # Repainted panels may no longer match the original artifact snapshot.
        if not artifact.panel_keys_json or artifact.panel_keys_json[0] != image_key:
            continue
        image = await asyncio.to_thread(_read_retained_image, artifact.panel_keys_json[0], media_root)
        if image:
            logging.getLogger('uvicorn.error').info('diary_identity_reused=1')
            return image
    return None
