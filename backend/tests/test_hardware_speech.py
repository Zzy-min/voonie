import asyncio
import io
import wave
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from voonie.backend.app.api.deps import TEST_USER_ID
from voonie.backend.app.core.config import Settings
from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.db.models import DiaryArtifact, Job
from voonie.backend.app.main import create_app
from voonie.backend.app.services import hardware_speech as speech


@pytest.fixture
def recorder(tmp_path):
    app = create_app(Settings(
        _env_file=None, TESTING=True, ARQ_INLINE=True, REQUIRE_WECHAT_BINDING=False,
        HARDWARE_ENABLED=True, HARDWARE_SPEECH_ENABLED=True,
        HARDWARE_TTS_MODEL="test-model", HARDWARE_TTS_VOICE="test-voice",
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'device.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    ))
    with TestClient(app) as client:
        pair = client.post("/api/v1/hardware/pairings", json={}).json()
        claim = client.post("/api/v1/hardware/claim", json={"code": pair["pairing_code"]})
        assert claim.status_code == 200
        client.headers.update({"Authorization": f"Bearer {pair['device_token']}"})
        app.state.asr_service = SimpleNamespace(
            supports_real_transcription=True, transcribe=AsyncMock(return_value=""),
        )
        app.state.hardware_speech_provider = SimpleNamespace(synthesize=AsyncMock())
        yield client


def chat(client):
    data = io.BytesIO()
    with wave.open(data, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(bytes(3200))
    return client.post("/api/v1/hardware/chat", files={"audio_file": ("a.wav", data.getvalue())})


@pytest.mark.parametrize("encoded", [False, True])
def test_chat_encodes_exactly_once(recorder, encoded):
    provider = recorder.app.state.hardware_speech_provider.synthesize
    raw = bytes(range(64))
    expected = speech.pcm_to_ima(raw)
    provider.return_value = expected if encoded else raw
    response = chat(recorder)
    assert response.status_code == 200
    assert response.content == expected
    provider.assert_awaited_once()
    assert provider.await_args.args[1:] == ("test-model", "test-voice")


def test_chat_provider_failure_is_not_silent_or_retried(recorder, monkeypatch):
    recorder.app.state.hardware_speech_provider = None
    synthesize = AsyncMock(side_effect=RuntimeError("sensitive details"))
    monkeypatch.setattr(speech.DashScopeSpeech, "synthesize", synthesize)
    response = chat(recorder)
    assert response.status_code == 503
    assert "sensitive details" not in response.text
    synthesize.assert_awaited_once()


async def seed(app):
    async with app.state.db_session_factory() as db:
        job = Job(user_id=TEST_USER_ID, type="comic", status="done", result_json={"organized_diary": "a story"})
        db.add(job)
        await db.flush()
        db.add(DiaryArtifact(user_id=TEST_USER_ID, job_id=job.id, title="day",
                             emotion_label="happy", mood_score=6, companion_note="note"))
        await db.commit()


async def drain(app):
    await asyncio.gather(*app.state.inline_tasks)


@pytest.mark.parametrize("success", [False, True])
def test_only_pre_dispatch_rejection_releases_claim(recorder, monkeypatch, success):
    app = recorder.app
    recorder.portal.call(seed, app)
    provider = app.state.hardware_speech_provider.synthesize
    audio = speech.pcm_to_ima(bytes(range(64)))
    if success:
        provider.return_value = audio
    else:
        provider.side_effect = TimeoutError()
    latest = "/api/v1/hardware/playback/latest"
    with monkeypatch.context() as patch:
        patch.setattr(speech, "consume_limit", AsyncMock(side_effect=ApiError(429, "limit", "wait")))
        assert recorder.post(latest).status_code == 429
    provider.assert_not_awaited()
    assert not list(speech.root(app).iterdir())
    queued = recorder.post(latest)
    assert queued.status_code == 202
    recorder.portal.call(drain, app)
    playback_id = queued.json()["playback_id"]
    duplicate = recorder.post(latest).json()
    assert duplicate["state"] == ("ready" if success else "failed")
    assert duplicate["playback_id"] == playback_id
    provider.assert_awaited_once()
    if success:
        response = recorder.get(f"/api/v1/hardware/playback/{playback_id}/audio")
        assert response.status_code == 200
        assert response.content == audio


def test_legacy_rate_limit_marker_is_recoverable_once(recorder, monkeypatch):
    app = recorder.app
    recorder.portal.call(seed, app)
    provider = app.state.hardware_speech_provider.synthesize
    provider.return_value = bytes(range(64))
    latest = "/api/v1/hardware/playback/latest"

    async def simulate_old_denial(*_):
        claim, = speech.root(app).glob("*.claim")
        prior = speech.read_manifest(app, claim.stem)
        prior.update(state="failed", error="speech_rate_limited")
        speech.write_manifest(claim.with_suffix(".json"), prior)
        raise ApiError(429, "limit", "wait")

    with monkeypatch.context() as patch:
        patch.setattr(speech, "consume_limit", simulate_old_denial)
        assert recorder.post(latest).status_code == 429
    legacy, = speech.root(app).glob("*.json")
    speech.write_manifest(legacy.with_suffix(".claim"), speech.read_manifest(app, legacy.stem))
    first = recorder.post(latest).json()
    assert first["playback_id"] != legacy.stem
    recorder.portal.call(drain, app)
    duplicate = recorder.post(latest).json()
    assert duplicate["playback_id"] == first["playback_id"]
    assert duplicate["state"] == "ready"
    provider.assert_awaited_once()
