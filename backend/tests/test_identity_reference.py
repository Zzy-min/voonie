import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from voonie.backend.app.db.models import Base, DiaryArtifact, Job, Panel, User
from voonie.backend.app.models.schemas import CharacterConfig
from voonie.backend.app.services.identity_reference import retained_identity_reference
from voonie.backend.app.services.prompt_builder import character_snapshot


@pytest.mark.parametrize('case', [
    'match', 'other_owner', 'job_owner', 'snapshot', 'bible', 'seed', 'style',
    'uploaded_identity', 'uploaded_scene', 'expired', 'missing', 'outside',
    'animal', 'failed', 'empty', 'invalid_image', 'repainted', 'mismatched_key', 'empty_uploads',
])
def test_retained_identity_is_scoped_to_owner_and_exact_setup(tmp_path, case):
    async def run():
        engine = create_async_engine(f'sqlite+aiosqlite:///{(tmp_path / "test.db").as_posix()}')
        factory = async_sessionmaker(engine, expire_on_commit=False)
        media = tmp_path / 'media'
        media.mkdir()
        image = media / 'first.png'
        image.write_bytes(b'\x89PNG\r\n\x1a\nretained output')
        character = CharacterConfig()
        try:
            async with engine.begin() as connection:
                await connection.run_sync(Base.metadata.create_all)
            async with factory() as db:
                owner = User(device_id='owner')
                other = User(device_id='other')
                db.add_all([owner, other])
                await db.flush()
                owner_id = owner.id
                request = {'character_seed': 17, 'custom_style': None}
                if case == 'uploaded_identity':
                    request['ref_image_b64'] = 'different portrait'
                if case == 'uploaded_scene':
                    request['reference_inputs'] = [{'type': 'scene'}]
                if case == 'empty_uploads':
                    request['reference_inputs'] = []
                job = Job(user_id=other.id if case == 'job_owner' else owner.id, type='comic',
                          status='failed' if case == 'failed' else 'done', request_json=request)
                db.add(job)
                await db.flush()
                snapshot = character_snapshot(character)
                if case == 'snapshot':
                    snapshot['appearance_prompt'] = 'different appearance'
                if case == 'outside':
                    image = tmp_path / 'private.png'
                    image.write_bytes(b'\x89PNG\r\n\x1a\noutside')
                if case == 'missing':
                    image = media / 'gone.png'
                if case == 'invalid_image':
                    image.write_bytes(b'not an image')
                artifact = DiaryArtifact(
                    user_id=other.id if case == 'other_owner' else owner.id,
                    job_id=job.id, artifact_type='illustrated_diary', title='test',
                    emotion_label='平静', mood_score=5, companion_note='test',
                    panel_keys_json=[] if case == 'empty' else [str(image)],
                    character_snapshot_json=snapshot,
                    expires_at=datetime.now(timezone.utc) - timedelta(days=1) if case == 'expired' else None,
                )
                db.add(artifact)
                await db.flush()
                db.add(Panel(artifact_id=artifact.id, panel_no=1, storyboard_json={},
                             image_key=str(media / 'different.png') if case == 'mismatched_key' else str(image),
                             prompt_snapshot='test', status='completed',
                             retry_count=1 if case == 'repainted' else 0))
                await db.commit()
            if case == 'animal':
                character = character.model_copy(update={'visual_identity': 'animal'})
            result = await retained_identity_reference(
                factory, owner_id, character, {'hair': 'different'} if case == 'bible' else None,
                18 if case == 'seed' else 17, 'different' if case == 'style' else None, media,
            )
            if case in {'match', 'empty_uploads'}:
                assert result == image.read_bytes()
            else:
                assert result is None
        finally:
            await engine.dispose()

    asyncio.run(run())
