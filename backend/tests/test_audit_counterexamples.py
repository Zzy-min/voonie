from datetime import date, datetime, timezone
from pathlib import Path
from unittest.mock import patch

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from voonie.backend.app.core.config import Settings
from voonie.backend.app.db.models import (
    Base,
    DiaryArtifact,
    DiaryEntry,
    GuestDeviceQuota,
    Job,
    SharePost,
    ShareReaction,
    ShareReport,
    User,
)
from voonie.backend.app.services.guest_account_merge import merge_guest_account
from voonie.backend.app.services.guest_generation_limit import require_guest_generation_slot
from voonie.backend.app.services.memory_service import resolve_past_date
from voonie.backend.app.services.storage_service import StorageService
from voonie.backend.app.workers.comic_job import execute_comic_job
from voonie.backend.app.core.exceptions import ApiError


def test_counterexample_4_resolve_past_date_rolls_back_across_year_and_leap_day():
    jan2 = datetime(2026, 1, 2, 10, 0, tzinfo=timezone.utc)
    assert resolve_past_date(jan2, 12, 31) == date(2025, 12, 31)
    assert resolve_past_date(jan2, 1, 2) == date(2026, 1, 2)
    assert resolve_past_date(jan2, 2, 29) == date(2024, 2, 29)
    assert resolve_past_date(jan2, 12, 31, year=2026) == date(2026, 12, 31)


def test_counterexample_7_storage_delete_blocks_dot_dot_traversal(tmp_path):
    base = tmp_path / "media"
    base.mkdir()
    outside = tmp_path / "voonie.db"
    outside.write_text("keep", encoding="utf-8")

    storage = StorageService(Settings(TEMP_MEDIA_DIR=base))
    assert storage.delete(Path(f"{base}/../voonie.db")) is False
    assert outside.exists()


@pytest.mark.asyncio
async def test_counterexamples_2_and_3_merge_preserves_device_quota_and_dedupes_reactions(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'merge.db').as_posix()}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    Session = async_sessionmaker(engine, expire_on_commit=False)

    async with Session() as db:
        owner = User(wechat_openid="wx_owner_1", nickname="Owner")
        guest = User(device_id="dev-uuid-1", device_secret_hash="h", guest_generated_count=2, nickname="Guest")
        db.add_all([owner, guest])
        await db.flush()

        entry = DiaryEntry(
            user_id=owner.id, local_id="e1", entry_date=datetime.now(timezone.utc),
            timezone="UTC", input_type="text", redacted_text="text", status="confirmed",
        )
        job = Job(user_id=owner.id, type="comic", idempotency_key="k1", status="done")
        db.add_all([entry, job])
        await db.flush()
        artifact = DiaryArtifact(
            user_id=owner.id, job_id=job.id, entry_id=entry.id, title="t",
            emotion_label="开心", mood_score=80, transcript_redacted="text",
            companion_note="note", panel_keys_json=[], character_snapshot_json={},
        )
        db.add(artifact)
        await db.flush()
        post = SharePost(user_id=owner.id, artifact_id=artifact.id, caption="hi", is_public=True)
        db.add(post)
        await db.flush()

        db.add_all([
            ShareReaction(post_id=post.id, user_id=owner.id, kind="like"),
            ShareReaction(post_id=post.id, user_id=guest.id, kind="like"),
            ShareReport(post_id=post.id, reporter_user_id=owner.id, reason="spam"),
            ShareReport(post_id=post.id, reporter_user_id=guest.id, reason="spam"),
        ])
        await db.flush()

        await merge_guest_account(db, guest, owner)
        await db.commit()

        quota = await db.get(GuestDeviceQuota, "dev-uuid-1")
        assert quota is not None
        assert quota.used_count == 2

        re_guest = User(device_id="dev-uuid-1", device_secret_hash="h2", guest_generated_count=quota.used_count)
        db.add(re_guest)
        await db.flush()
        with pytest.raises(ApiError) as exc_info:
            await require_guest_generation_slot(db, re_guest)
        assert exc_info.value.code == "wechat_login_required_after_trial"

        reactions = (await db.scalars(select(ShareReaction).where(ShareReaction.post_id == post.id))).all()
        assert len(reactions) == 1
    await engine.dispose()


@pytest.mark.asyncio
async def test_counterexample_1_embedding_runs_outside_sqlite_write_transaction(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'job.db').as_posix()}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    Session = async_sessionmaker(engine, expire_on_commit=False)

    async with Session() as db:
        user = User(wechat_openid="wx_embed_1", memory_opt_in=True)
        db.add(user)
        await db.flush()
        job = Job(user_id=user.id, type="comic", idempotency_key="j1", status="queued", request_json={"text": "今天天气很好。", "panel_count": 1})
        db.add(job)
        await db.commit()
        job_id = job.id

    observed_job_status_during_embed = []

    class FakeEmbedder:
        async def embed(self, text: str):
            async with Session() as check_db:
                j = await check_db.get(Job, job_id)
                observed_job_status_during_embed.append(j.status)
            return [0.1, 0.2]

    class FakeStoryboardAgent:
        async def generate_storyboard(self, *args, **kwargs):
            from voonie.backend.app.models.schemas import EmotionSummary, EmotionPoint, ComicPanel, Storyboard
            return Storyboard(
                title="暖心一天",
                organized_diary="今天天气很好。",
                key_quote="很好",
                companion_note="今天也值得被好好收藏呢。",
                emotion=EmotionSummary(primary_emotion="joy", emotion_label_zh="开心", mood_score=8, analysis="心情不错"),
                emotion_curve=[EmotionPoint(label="开心", intensity=8, evidence="天气很好")],
                panels=[ComicPanel(panel_id=1, scene_desc="公园散步", character_action="微笑散步")],
            )

    class FakeImageService:
        def __init__(self):
            self.settings = Settings(TEMP_MEDIA_DIR=tmp_path)
            self.provider = None

        async def generate_panel_image(self, *args, **kwargs):
            p = tmp_path / "p1.png"
            p.write_bytes(b"png")
            return p, "prompt"

    context = {
        "session_factory": Session,
        "storyboard_agent": FakeStoryboardAgent(),
        "image_service": FakeImageService(),
        "storage": StorageService(Settings(TEMP_MEDIA_DIR=tmp_path)),
        "embedding_provider": FakeEmbedder(),
        "image_deadline_seconds": 30,
        "settings": Settings(TEMP_MEDIA_DIR=tmp_path),
    }

    await execute_comic_job(context, job_id)
    assert observed_job_status_during_embed == ["done"]
    await engine.dispose()
