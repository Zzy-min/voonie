import asyncio
from datetime import datetime, timezone
import inspect
import json
from pathlib import Path
from types import SimpleNamespace

import httpx
from fastapi.testclient import TestClient
from hypothesis import given, strategies as st
from sqlalchemy import select

from voonie.backend.app.core.config import Settings
from voonie.backend.app.core.security import create_token
from voonie.backend.app.db.hardware import HardwareDevice, HardwareRecording
from voonie.backend.app.db.models import DiaryArtifact, DiaryEntry, Job, User
from voonie.backend.app.main import create_app
from voonie.backend.app.services import hardware_speech
from voonie.backend.app.services.guest_account_merge import merge_guest_account
from voonie.backend.app.services.memory_service import MemoryService
from voonie.backend.app.services.storage_service import StorageService
from voonie.backend.app.services.wechat_subscribe import (
    clear_token_cache,
    send_diary_ready_notification,
)


def test_r3_1_merge_guest_preserves_hardware_device_and_recordings(tmp_path):
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'r3_1.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    app = create_app(settings)
    with TestClient(app):
        async def run():
            async with app.state.db_session_factory() as db:
                guest = User(device_id="guest-hw-1", nickname="Guest")
                owner = User(wechat_openid="wx-hw-owner-1", nickname="Owner")
                db.add_all([guest, owner])
                await db.flush()

                device = HardwareDevice(
                    user_id=guest.id,
                    name="Voonie Badge",
                    credential_hash="tokhash-1",
                    pair_expires_at=datetime.now(timezone.utc),
                )
                db.add(device)
                await db.flush()

                rec = HardwareRecording(
                    device_id=device.id,
                    user_id=guest.id,
                    recording_id="rec-1",
                    source_hash="a" * 64,
                    audio_hash="b" * 64,
                    audio_path="a.wav",
                    captured_at=datetime.now(timezone.utc),
                    timezone="Asia/Shanghai",
                )
                db.add(rec)
                await db.flush()

                await merge_guest_account(db, guest, owner)
                await db.commit()

                hw_after = await db.scalar(select(HardwareDevice).where(HardwareDevice.id == device.id))
                rec_after = await db.scalar(select(HardwareRecording).where(HardwareRecording.id == rec.id))
                assert hw_after is not None and hw_after.user_id == owner.id
                assert rec_after is not None and rec_after.user_id == owner.id

        asyncio.run(run())


def test_r3_4_register_device_rejects_logged_out_jwt(tmp_path):
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'r3_4.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    app = create_app(settings)
    with TestClient(app) as client:
        async def seed():
            async with app.state.db_session_factory() as db:
                user = User(device_id="legacy-dev-1", auth_version=5, device_secret_hash=None)
                db.add(user)
                await db.commit()
                return user.id

        user_id = asyncio.run(seed())
        stale_token, _ = create_token(user_id, "access", settings, auth_version=0)
        resp = client.post(
            "/api/v1/auth/device",
            headers={"Authorization": f"Bearer {stale_token}"},
            json={"device_id": "legacy-dev-1", "app_version": "1.0.6"},
        )
        assert resp.status_code == 401


def test_r3_5_memory_search_handles_long_zh_query_quick_note_title_and_edited_artifact(tmp_path):
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'r3_5.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    app = create_app(settings)
    with TestClient(app):
        async def run():
            async with app.state.db_session_factory() as db:
                user = User(device_id="mem-r3-5", memory_opt_in=True)
                db.add(user)
                await db.flush()

                note = DiaryEntry(
                    user_id=user.id,
                    local_id="note-q-1",
                    entry_date=datetime.now(timezone.utc),
                    timezone="Asia/Shanghai",
                    input_type="text",
                    title="量子咖啡馆",
                    redacted_text="今天下午在街角写了一段代码。",
                    emotion_json={"label": "专注", "mood_score": 8},
                    event_json={},
                    status="confirmed",
                )
                db.add(note)

                raw_entry = DiaryEntry(
                    user_id=user.id,
                    local_id="art-entry-1",
                    entry_date=datetime.now(timezone.utc),
                    timezone="Asia/Shanghai",
                    input_type="text",
                    redacted_text="未编辑前的旧正文",
                    emotion_json={"label": "平静", "mood_score": 7},
                    event_json={},
                    status="confirmed",
                )
                db.add(raw_entry)
                await db.flush()

                job = Job(user_id=user.id, type="comic", status="done", stage="done", progress=1.0, request_json={}, result_json={})
                db.add(job)
                await db.flush()

                artifact = DiaryArtifact(
                    user_id=user.id,
                    job_id=job.id,
                    entry_id=raw_entry.id,
                    artifact_type="illustrated_diary",
                    title="修订后标题",
                    emotion_label="开心",
                    mood_score=9,
                    transcript_redacted="这是编辑后的全新海边烟花回忆",
                    companion_note="很棒",
                )
                db.add(artifact)
                await db.commit()

                mem = MemoryService(None)
                by_title = await mem.search(db, user.id, "帮我找一下上次去量子咖啡馆写代码的那一篇日记", limit=5)
                assert any("量子咖啡馆" in item.title for item in by_title)

                by_edited = await mem.search(db, user.id, "海边烟花", limit=5)
                assert any("海边烟花" in item.summary for item in by_edited)

        asyncio.run(run())


def test_r3_6_wechat_subscribe_retries_42001_and_40014():
    for code in (40001, 42001, 40014):
        clear_token_cache()
        calls = []

        def handler(request: httpx.Request, err_code=code) -> httpx.Response:
            if request.url.path.endswith("/cgi-bin/stable_token"):
                body = json.loads(request.content.decode("utf-8"))
                tok = "fresh-tok" if body.get("force_refresh") else "stale-tok"
                return httpx.Response(200, json={"access_token": tok, "expires_in": 7200})
            if request.url.path.endswith("/cgi-bin/message/subscribe/send"):
                tok = request.url.params.get("access_token")
                calls.append(tok)
                if tok == "stale-tok":
                    return httpx.Response(200, json={"errcode": err_code, "errmsg": "expired"})
                return httpx.Response(200, json={"errcode": 0, "errmsg": "ok"})
            return httpx.Response(404)

        settings = Settings(TESTING=True, WECHAT_APP_ID="wx_r3_6", WECHAT_APP_SECRET="sec_r3_6")

        async def run():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await send_diary_ready_notification(
                    settings,
                    openid="openid-r3-6",
                    job_id="job-r3-6",
                    title="测试",
                    client=client,
                )

        ok, reason = asyncio.run(run())
        assert ok is True and reason is None
        assert calls == ["stale-tok", "fresh-tok"]


def test_r3_11_list_diaries_date_range_keeps_entryless_artifacts(tmp_path):
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'r3_11.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    app = create_app(settings)
    with TestClient(app) as client:
        reg = client.post("/api/v1/auth/register", json={"email": "r311@example.com", "password": "Password123!"})
        headers = {"Authorization": f"Bearer {reg.json()['access_token']}"}
        user_id = reg.json()["user_id"]

        async def seed():
            async with app.state.db_session_factory() as db:
                job = Job(
                    user_id=user_id,
                    type="comic",
                    status="done",
                    stage="done",
                    progress=1.0,
                    request_json={"text": "无 entry 绘本"},
                    result_json={
                        "title": "孤立绘本",
                        "organized_diary": "无 entry 绘本",
                        "emotion": {"primary_emotion": "calm", "emotion_label_zh": "平静", "mood_score": 7, "analysis": "好"},
                        "panels": [],
                        "companion_note": "加油",
                    },
                )
                db.add(job)
                await db.flush()
                db.add(DiaryArtifact(
                    user_id=user_id,
                    job_id=job.id,
                    entry_id=None,
                    artifact_type="illustrated_diary",
                    title="孤立绘本",
                    emotion_label="平静",
                    mood_score=7,
                    transcript_redacted="无 entry 绘本",
                    companion_note="加油",
                ))
                await db.commit()
                return job.id

        job_id = asyncio.run(seed())
        resp = client.get(
            "/api/v1/diaries",
            headers=headers,
            params={
                "start_date": "2020-01-01T00:00:00Z",
                "end_date": "2035-01-01T00:00:00Z",
            },
        )
        assert resp.status_code == 200
        assert any(item["job_id"] == job_id for item in resp.json())


@given(name=st.from_regex(r"[a-zA-Z0-9_-]{1,16}\.png", fullmatch=True))
def test_r3_11_property_storage_delete_relative_and_rejects_traversal(name):
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        storage = StorageService(Settings(TEMP_MEDIA_DIR=Path(tmp)))
        target = Path(tmp) / name
        target.write_bytes(b"png")
        assert storage.delete(name) is True
        assert not target.exists()
        assert storage.delete(f"../{name}") is False


def test_r3_12_hardware_speech_uses_no_sqlite_datetime():
    src = inspect.getsource(hardware_speech)
    assert "func.datetime" not in src
