"""Only grant access through an authenticated owner's live media records."""
from sqlalchemy import func, select, union_all

from voonie.backend.app.db.models import (
    Character, CharacterReference, DiaryArtifact, DiaryEntry, DiaryReference, Panel,
)


async def owns_media(db, user_id, filename, root):
    keys = [filename, str(root / filename), str(root.resolve() / filename)]
    sources = [
        select(1).select_from(Panel).join(DiaryArtifact, DiaryArtifact.id == Panel.artifact_id)
        .where(DiaryArtifact.user_id == user_id, Panel.image_key.in_(keys)),
        select(1).select_from(DiaryArtifact)
        .where(DiaryArtifact.user_id == user_id, DiaryArtifact.composite_key.in_(keys)),
        select(1).select_from(CharacterReference).join(Character)
        .where(Character.user_id == user_id, CharacterReference.media_key.in_(keys)),
        select(1).select_from(DiaryReference).join(DiaryEntry)
        .where(DiaryReference.user_id == user_id, DiaryEntry.user_id == user_id, DiaryReference.media_key.in_(keys)),
    ]
    if await db.scalar(union_all(*sources).limit(1)):
        return True
    # Older illustration jobs may only have the ordered keys in their JSON list.
    if db.get_bind().dialect.name == "sqlite":
        values = func.json_each(DiaryArtifact.panel_keys_json).table_valued("value")
        match = select(1).select_from(values).where(values.c.value.in_(keys)).correlate(DiaryArtifact)
        return bool(await db.scalar(select(1).select_from(DiaryArtifact).where(
            DiaryArtifact.user_id == user_id, match.exists()).limit(1)))
    rows = await db.stream_scalars(select(DiaryArtifact.panel_keys_json).where(DiaryArtifact.user_id == user_id))
    async for group in rows:
        if any(key in keys for key in group or []):
            return True
    return False
