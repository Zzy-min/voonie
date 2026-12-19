import asyncio
import time

import pytest

from voonie.backend.app.providers.asr import MockASRProvider
from voonie.backend.app.providers.image import MockImageProvider
from voonie.backend.app.providers.mocking import delay_seconds


def test_delay_unset_is_zero(monkeypatch):
    monkeypatch.delenv("VOLING_MOCK_ASR_DELAY", raising=False)
    assert delay_seconds("VOLING_MOCK_ASR_DELAY") == 0.0


def test_delay_single_value(monkeypatch):
    monkeypatch.setenv("VOLING_MOCK_ASR_DELAY", "5")
    assert delay_seconds("VOLING_MOCK_ASR_DELAY") == 5.0


def test_delay_range(monkeypatch):
    monkeypatch.setenv("VOLING_MOCK_ASR_DELAY", "3-6")
    for _ in range(20):
        assert 3.0 <= delay_seconds("VOLING_MOCK_ASR_DELAY") <= 6.0


def test_delay_reversed_range(monkeypatch):
    monkeypatch.setenv("VOLING_MOCK_ASR_DELAY", "6-3")
    assert 3.0 <= delay_seconds("VOLING_MOCK_ASR_DELAY") <= 6.0


def test_delay_invalid_is_zero(monkeypatch):
    monkeypatch.setenv("VOLING_MOCK_ASR_DELAY", "abc")
    assert delay_seconds("VOLING_MOCK_ASR_DELAY") == 0.0


def test_mock_asr_delay_applied(monkeypatch):
    monkeypatch.setenv("VOLING_MOCK_ASR_DELAY", "0.1")
    started = time.monotonic()
    asyncio.run(MockASRProvider().transcribe(b"audio", "voice.wav"))
    # Windows monotonic granularity can under-measure slightly; half the
    # delay still proves the sleep happened.
    assert time.monotonic() - started >= 0.05


def test_mock_asr_no_delay_by_default(monkeypatch):
    monkeypatch.delenv("VOLING_MOCK_ASR_DELAY", raising=False)
    started = time.monotonic()
    asyncio.run(MockASRProvider().transcribe(b"audio", "voice.wav"))
    assert time.monotonic() - started < 0.5


def test_mock_image_delay_applied(monkeypatch):
    monkeypatch.setenv("VOLING_MOCK_IMAGE_DELAY", "0.1")
    provider = MockImageProvider()
    started = time.monotonic()
    data = asyncio.run(provider.generate("prompt", ref_image=None, seed=1))
    assert time.monotonic() - started >= 0.05
    assert data.startswith(b"\x89PNG")
