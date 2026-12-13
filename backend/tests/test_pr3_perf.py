from datetime import datetime, timezone
from io import BytesIO
from PIL import Image
import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from voonie.backend.app.core.config import Settings
from voonie.backend.app.db.models import Base, DiaryEntry, User
from voonie.backend.app.providers.embeddings import EmbeddingProvider
from voonie.backend.app.services.image_gen_service import ImageGenService
from voonie.backend.app.services.memory_service import MemoryService
from voonie.backend.app.services.storage_service import StorageService


def test_storage_thumbnail_caches_on_disk_and_deletes_with_parent(tmp_path):
    storage = StorageService(Settings(TEMP_MEDIA_DIR=tmp_path))
    img = Image.new("RGB", (800, 600), (240, 200, 160))
    buf = BytesIO()
    img.save(buf, format="PNG")
    src = storage.save_bytes(buf.getvalue(), suffix=".png")

    thumb1 = storage.thumbnail(src)
    cache_file = src.with_name(f"{src.stem}_thumb.jpg")
    assert cache_file.is_file()
    assert len(thumb1) > 100

    # Mutate cache file sentinel to prove second call reads cached file instead of recomputing
    cache_file.write_bytes(b"CACHED_THUMB_BYTES")
    assert storage.thumbnail(src) == b"CACHED_THUMB_BYTES"

    assert storage.delete(src) is True
    assert not src.exists()
    assert not cache_file.exists()


def test_image_gen_service_has_no_global_fit_lock(tmp_path):
    svc = ImageGenService(app_settings=Settings(TEMP_MEDIA_DIR=tmp_path), storage=StorageService(Settings(TEMP_MEDIA_DIR=tmp_path)))
    assert not hasattr(svc, "_fit_lock")
    img = Image.new("RGB", (512, 512), (200, 220, 240))
    buf = BytesIO()
    img.save(buf, format="PNG")
    fitted = svc._fit_without_crop(buf.getvalue(), "4:3")
    with Image.open(BytesIO(fitted)) as out:
        assert out.size == (1024, 768)


@pytest.mark.asyncio
async def test_memory_service_fts5_pre_filter_matches_entries(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'mem.db').as_posix()}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    Session = async_sessionmaker(engine, expire_on_commit=False)

    class DummyEmb(EmbeddingProvider):
        async def embed(self, text: str) -> list[float]:
            return []

    async with Session() as db:
        user = User(wechat_openid="wx_fts_1", memory_opt_in=True)
        db.add(user)
        await db.flush()
        db.add_all([
            DiaryEntry(
                user_id=user.id, local_id="m1", entry_date=datetime(2026, 12, 10, tzinfo=timezone.utc),
                timezone="Asia/Shanghai", input_type="text",
                redacted_text="今天在咖啡馆喝了热拿铁，非常放松。", status="confirmed",
            ),
            DiaryEntry(
                user_id=user.id, local_id="m2", entry_date=datetime(2026, 12, 11, tzinfo=timezone.utc),
                timezone="Asia/Shanghai", input_type="text",
                redacted_text="晚上下雨了，在家看电影。", status="confirmed",
            ),
        ])
        await db.commit()

        svc = MemoryService(DummyEmb())
        hits = await svc.search(db, user.id, "咖啡馆喝拿铁", now=datetime(2026, 12, 13, tzinfo=timezone.utc))
        assert len(hits) >= 1
        assert "咖啡馆" in hits[0].summary
    await engine.dispose()
