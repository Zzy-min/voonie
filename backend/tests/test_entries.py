import asyncio
import io
from pathlib import Path
import time
import uuid
import wave

import pytest
from fastapi.testclient import TestClient

from voonie.backend.app.core.config import Settings
from voonie.backend.app.db.models import Base
from voonie.backend.app.main import create_app


@pytest.fixture
def entries_client():
    data_dir = Path("voonie/backend/.pytest-data")
    data_dir.mkdir(exist_ok=True)
    test_id = uuid.uuid4().hex
    database_path = data_dir / f"entries-{test_id}.db"
    media_dir = data_dir / f"media-{test_id}"
    app = create_app(Settings(
        DATABASE_URL=f"sqlite+aiosqlite:///{database_path.as_posix()}",
        JWT_SECRET="entries-test-secret-that-is-long-enough",
        TEMP_MEDIA_DIR=media_dir,
        MAX_AUDIO_BYTES=128,
        ALLOW_MOCK_ASR=True,
        ARQ_INLINE=True,
    ))

    async def create_schema():
        async with app.state.db_engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(create_schema())
    with TestClient(app) as client:
        yield client, media_dir
    asyncio.run(app.state.db_engine.dispose())
    for _ in range(20):
        try:
            database_path.unlink(missing_ok=True)
            break
        except PermissionError:
            time.sleep(0.05)
    if media_dir.exists():
        for item in media_dir.iterdir():
            item.unlink()
        media_dir.rmdir()


def auth_headers(client: TestClient, device: str) -> dict[str, str]:
    response = client.post("/api/v1/auth/device", json={"device_id": device, "app_version": "1.0.0"})
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def wav_bytes(frame_count: int = 8) -> bytes:
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(1)
        wav.setframerate(8000)
        wav.writeframes(b"\x80" * frame_count)
    return output.getvalue()


def test_text_entry_crud_idempotency_and_user_isolation(entries_client):
    client, _ = entries_client
    owner = auth_headers(client, "entry-owner")
    other = auth_headers(client, "entry-other")
    headers = owner | {"Idempotency-Key": "local-entry-1"}
    payload = {
        "local_id": "local-entry-1",
        "text": "今天在回家的路上看到了很漂亮的晚霞。",
        "entry_date": "2026-08-27T12:30:00Z",
        "timezone": "Asia/Shanghai",
    }

    first = client.post("/api/v1/entries/text", headers=headers, json=payload)
    second = client.post("/api/v1/entries/text", headers=headers, json=payload)
    assert first.status_code == 201
    assert first.json()["id"] == second.json()["id"]
    assert first.json()["emotion"]["label"]
    assert "safety" in first.json()["events"]
    assert "category" not in first.json()["emotion"]
    conflict = client.post(
        "/api/v1/entries/text",
        headers=headers,
        json=payload | {"text": "不同的正文不应复用同一个 local_id。"},
    )
    assert conflict.status_code == 409
    entry_id = first.json()["id"]
    assert client.get(f"/api/v1/entries/{entry_id}", headers=other).status_code == 404

    updated = client.patch(
        f"/api/v1/entries/{entry_id}",
        headers=owner,
        json={"text": "确认后的日记文本。", "status": "confirmed"},
    )
    assert updated.json()["redacted_text"] == "确认后的日记文本。"
    assert client.patch(f"/api/v1/entries/{entry_id}", headers=owner, json={"text": None}).status_code == 422
    assert client.delete(f"/api/v1/entries/{entry_id}", headers=owner).status_code == 204
    assert client.get(f"/api/v1/entries/{entry_id}", headers=owner).status_code == 404


def test_text_entry_security_boundaries_and_repeated_click_idempotency(entries_client):
    client, _ = entries_client
    owner = auth_headers(client, "entry-security-owner")
    other = auth_headers(client, "entry-security-other")
    local_id = "security-idempotency"
    payload = {
        "local_id": local_id,
        "text": "' OR 1=1; -- <script>alert('xss')</script> 中文与 emoji 🔒",
        "entry_date": "2026-09-19T10:00:00+08:00",
        "timezone": "Asia/Shanghai",
    }
    responses = [
        client.post(
            "/api/v1/entries/text",
            headers=owner | {"Idempotency-Key": local_id},
            json=payload,
        )
        for _ in range(10)
    ]
    assert responses[0].status_code == 201
    assert all(response.status_code in {200, 201} for response in responses[1:])
    assert len({response.json()["id"] for response in responses}) == 1
    entry_id = responses[0].json()["id"]
    assert responses[0].json()["redacted_text"] == payload["text"]
    assert client.get(f"/api/v1/entries/{entry_id}", headers=other).status_code == 404

    malformed = client.post(
        "/api/v1/entries/text",
        headers=owner | {"Content-Type": "application/json"},
        content=b'{"local_id":',
    )
    oversized = client.post(
        "/api/v1/entries/text",
        headers=owner,
        json=payload | {"local_id": "oversized", "text": "x" * 20001},
    )
    assert malformed.status_code == 422
    assert oversized.status_code == 422


def test_date_filter_uses_requested_timezone(entries_client):
    client, _ = entries_client
    auth = auth_headers(client, "entry-timezone")
    headers = auth | {"Idempotency-Key": "midnight-entry"}
    client.post("/api/v1/entries/text", headers=headers, json={
        "local_id": "midnight-entry",
        "text": "凌晨一点记录的日记。",
        "entry_date": "2026-08-26T17:00:00Z",
        "timezone": "Asia/Shanghai",
    })

    local_day = client.get("/api/v1/entries?date=2026-08-27&timezone=Asia/Shanghai", headers=auth)
    previous_utc_day = client.get("/api/v1/entries?date=2026-08-26&timezone=Asia/Shanghai", headers=auth)
    assert len(local_day.json()["items"]) == 1
    assert previous_utc_day.json()["items"] == []


def test_voice_entry_is_draft_and_temp_audio_is_removed(entries_client):
    client, media_dir = entries_client
    class NoAnalysisOnUpload:
        async def analyze(self, text):
            pytest.fail("voice upload must return before semantic analysis")
    client.app.state.diary_analyzer = NoAnalysisOnUpload()
    auth = auth_headers(client, "entry-voice") | {"Idempotency-Key": "voice-local-1"}
    response = client.post(
        "/api/v1/entries/voice",
        headers=auth,
        files={"audio_file": ("voice.wav", wav_bytes(), "audio/wav")},
        data={"local_id": "voice-local-1", "entry_date": "2026-08-27T10:00:00Z", "timezone": "Asia/Shanghai"},
    )
    assert response.status_code == 201
    assert response.json()["status"] == "draft"
    timing = response.headers["Server-Timing"]
    for stage in ("metadata", "reserve", "asr", "review", "save"):
        assert f"{stage};dur=" in timing
    assert response.json()["input_type"] == "voice"
    assert response.json()["events"]["_raw_transcript"] == response.json()["redacted_text"]
    assert response.json()["events"]["analysis_pending"] is True
    assert list(media_dir.glob("voice_*")) == []


def test_polish_is_owned_proposal_and_never_overwrites_entry(entries_client):
    client, _ = entries_client
    owner = auth_headers(client, "polish-owner")
    other = auth_headers(client, "polish-other")
    response = client.post("/api/v1/entries/voice", headers=owner | {"Idempotency-Key": "polish-voice"},
        files={"audio_file": ("voice.wav", wav_bytes(), "audio/wav")},
        data={"local_id": "polish-voice", "entry_date": "2026-10-18T10:00:00Z", "timezone": "UTC"})
    assert response.status_code == 201
    entry_id, original = response.json()["id"], response.json()["redacted_text"]
    url = f"/api/v1/entries/{entry_id}/polish"
    assert client.post(url, headers=other, json={"text": original}).status_code == 404
    assert client.post(url, headers=owner, json={"text": "   "}).status_code == 422
    proposal = client.post(url, headers=owner, json={"text": "今天散步,看到晚霞。"})
    assert proposal.status_code == 200
    assert proposal.json()["text"] == "今天散步，看到晚霞。"
    unchanged = client.get(f"/api/v1/entries/{entry_id}", headers=owner).json()
    assert unchanged["redacted_text"] == original
    edited = client.patch(f"/api/v1/entries/{entry_id}", headers=owner, json={"text": "自己编辑后的内容。"})
    assert edited.json()["events"]["_raw_transcript"] == original


@pytest.mark.parametrize("confirm_first", [True, False])
def test_voice_cleanup_generation_keeps_original_and_defers_analysis(entries_client, confirm_first):
    client, _ = entries_client
    owner = auth_headers(client, "voice-cleanup-generation")
    response = client.post("/api/v1/entries/voice", headers=owner | {"Idempotency-Key": "cleanup-flow"},
        files={"audio_file": ("voice.wav", wav_bytes(), "audio/wav")},
        data={"local_id": "cleanup-flow", "entry_date": "2026-10-18T10:00:00Z", "timezone": "UTC"})
    entry_id, original = response.json()["id"], response.json()["redacted_text"]
    if confirm_first:
        updated = client.post(f"/api/v1/entries/{entry_id}/confirm", headers=owner,
            json={"text": original + "我还买了一杯豆浆。", "status": "confirmed"})
        assert updated.status_code == 200
    queued = client.post(f"/api/v1/entries/{entry_id}/comic-jobs", headers=owner | {"Idempotency-Key": "cleanup-comic"}, json={})
    assert queued.status_code == 202
    job_id = queued.json()["job_id"]
    for _ in range(50):
        job = client.get(f"/api/v1/jobs/{job_id}", headers=owner).json()
        if job["status"] in {"done", "failed"}:
            break
        time.sleep(0.05)
    assert job["status"] == "done", job
    assert job["result"]["raw_transcript"] == original
    entry = client.get(f"/api/v1/entries/{entry_id}", headers=owner).json()
    assert entry["emotion"]
    assert "analysis_pending" not in entry["events"]
    diary = client.get(f"/api/v1/diaries/{job_id}", headers=owner).json()
    assert diary["raw_transcript"] == original


def test_voice_rejects_unsupported_and_oversized_files(entries_client):
    client, media_dir = entries_client
    auth = auth_headers(client, "entry-invalid-voice") | {"Idempotency-Key": "invalid-voice"}
    data = {"local_id": "invalid-voice", "entry_date": "2026-08-27T10:00:00Z", "timezone": "UTC"}
    unsupported = client.post(
        "/api/v1/entries/voice", headers=auth,
        files={"audio_file": ("payload.txt", b"not audio", "text/plain")}, data=data,
    )
    assert unsupported.status_code == 415
    forged = client.post(
        "/api/v1/entries/voice", headers=auth,
        files={"audio_file": ("voice.wav", b"this is not a wav", "audio/wav")}, data=data,
    )
    assert forged.status_code == 415
    oversized = client.post(
        "/api/v1/entries/voice", headers=auth,
        files={"audio_file": ("voice.wav", b"x" * 129, "audio/wav")}, data=data,
    )
    assert oversized.status_code == 413
    assert list(media_dir.glob("voice_*")) == []


def mp4_voice_bytes(timescale: int = 1000, duration: int = 6912) -> bytes:
    prefix = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"
    mvhd = b"mvhd" + bytes(4) + bytes(8) + timescale.to_bytes(4, "big") + duration.to_bytes(4, "big") + bytes(12)
    return prefix + mvhd


def test_voice_accepts_mp4_container_declared_as_aac(entries_client):
    client, media_dir = entries_client
    auth = auth_headers(client, "entry-mp4-aac") | {"Idempotency-Key": "voice-mp4-aac"}
    response = client.post(
        "/api/v1/entries/voice",
        headers=auth,
        files={"audio_file": ("voice.aac", mp4_voice_bytes(), "audio/aac")},
        data={"local_id": "voice-mp4-aac", "entry_date": "2026-08-27T10:00:00Z", "timezone": "Asia/Shanghai"},
    )
    assert response.status_code == 201
    assert response.json()["input_type"] == "voice"
    assert list(media_dir.glob("voice_*")) == []


def test_entry_date_requires_utc_offset(entries_client):
    client, _ = entries_client
    headers = auth_headers(client, "entry-naive-date") | {"Idempotency-Key": "naive-date"}
    response = client.post("/api/v1/entries/text", headers=headers, json={
        "local_id": "naive-date",
        "text": "没有时区偏移的时间应被拒绝。",
        "entry_date": "2026-08-27T10:00:00",
        "timezone": "Asia/Shanghai",
    })
    assert response.status_code == 422


def test_invalid_analysis_keeps_the_entry_and_marks_failed(entries_client):
    client, _ = entries_client

    class InvalidAnalyzer:
        async def analyze(self, text: str):
            raise ValueError("invalid json")

    client.app.state.diary_analyzer = InvalidAnalyzer()
    headers = auth_headers(client, "entry-analysis-failed") | {"Idempotency-Key": "analysis-failed"}
    response = client.post("/api/v1/entries/text", headers=headers, json={
        "local_id": "analysis-failed",
        "text": "FORCE_INVALID_ANALYSIS 今天只是随便说了两句。",
        "entry_date": "2026-08-27T10:00:00Z",
        "timezone": "UTC",
    })
    assert response.status_code == 201
    assert response.json()["status"] == "analysis_failed"
    assert response.json()["redacted_text"].startswith("FORCE_INVALID_ANALYSIS")
    assert response.json()["events"]["analysis_error"] == "invalid_json"


def mp4_voice_bytes() -> bytes:
    timescale, duration = 1000, 6912
    prefix = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"
    mvhd = b"mvhd" + bytes(4) + bytes(8) + timescale.to_bytes(4, "big") + duration.to_bytes(4, "big") + bytes(12)
    return prefix + mvhd


def test_voice_accepts_wechat_mp4_labelled_as_aac(entries_client):
    client, media_dir = entries_client
    auth = auth_headers(client, "entry-wechat-aac") | {"Idempotency-Key": "voice-wechat-aac"}
    response = client.post(
        "/api/v1/entries/voice",
        headers=auth,
        files={"audio_file": ("voice.aac", mp4_voice_bytes(), "audio/aac")},
        data={"local_id": "voice-wechat-aac", "entry_date": "2026-08-27T10:00:00Z", "timezone": "Asia/Shanghai"},
    )
    assert response.status_code == 201
    assert response.json()["input_type"] == "voice"
    assert response.json()["redacted_text"]
    assert list(media_dir.glob("voice_*")) == []
