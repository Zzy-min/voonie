import asyncio
import base64
import io
import json
import shutil
import subprocess
import wave

import httpx
import pytest

from voonie.backend.app.core.config import Settings
from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.providers.asr import get_asr_provider, UnavailableASRProvider
from voonie.backend.app.providers.dashscope_asr import DashScopeASRProvider


def setup(status=200, payload=None):
    requests = []
    def handler(request):
        requests.append(request)
        return httpx.Response(status, json=payload or {"output": {"text": "今天散步。看到晚霞。"}})
    async def decoder(audio):
        return b"\x00\x00" * 3200
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    provider = DashScopeASRProvider(Settings(DASHSCOPE_API_KEY="test-only-key", DASHSCOPE_WORKSPACE_ID="workspace-123"), client, decoder=decoder)
    return provider, requests, client


def test_http_model_payload_keeps_audio_private_and_uses_requested_model():
    provider, requests, client = setup()
    assert asyncio.run(provider.transcribe(b"compressed-recording", "recording.m4a")) == "今天散步。看到晚霞。"
    assert str(requests[0].url) == "https://workspace-123.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation"
    assert requests[0].headers["Authorization"] == "Bearer test-only-key"
    body = json.loads(requests[0].content)
    assert body["model"] == "fun-asr-flash-2026-06-15"
    data = body["input"]["messages"][0]["content"][0]["input_audio"]["data"]
    assert data.startswith("data:audio/wav;base64,")
    with wave.open(io.BytesIO(base64.b64decode(data.split(",", 1)[1])), "rb") as wav:
        assert wav.getframerate() == 16000
        assert wav.getnchannels() == 1
    asyncio.run(client.aclose())


def test_upstream_error_is_safe_and_does_not_silently_fake_or_retry():
    provider, requests, client = setup(status=500, payload={"message": "private provider details"})
    with pytest.raises(ApiError) as error:
        asyncio.run(provider.transcribe(b"audio", "voice.aac"))
    assert error.value.code == "asr_upstream_error"
    assert "private" not in error.value.message
    assert len(requests) == 1
    asyncio.run(client.aclose())


def test_long_chunk_uses_smaller_private_lossless_payload_without_paid_retry():
    async def scenario():
        provider, requests, client = setup()
        pcm = b"\x01\x00" * 16000 * 30
        async def decoder(audio):
            return pcm
        async def encoder(audio):
            assert audio == pcm
            return b"fLaCtest"
        provider._decoder = decoder
        provider._encode_flac = encoder
        await provider.transcribe(b"audio", "voice.aac")
        body = json.loads(requests[0].content)
        assert body["parameters"]["format"] == "flac"
        uri = body["input"]["messages"][0]["content"][0]["input_audio"]["data"]
        assert uri.startswith("data:audio/flac;base64,")
        assert len(requests) == 1
        await client.aclose()
    asyncio.run(scenario())


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg unavailable")
def test_flac_round_trip_preserves_every_sample():
    async def scenario():
        provider = DashScopeASRProvider(Settings(DASHSCOPE_API_KEY="test-key"))
        pcm = (b"\x01\x00\xff\x7f\x00\x80\x00\x00" * 4000) * 10
        compressed = await provider._encode_flac(pcm)
        assert len(compressed) < len(pcm)
        assert await provider._decode_pcm(compressed) == pcm
    asyncio.run(scenario())


def test_validated_short_aac_keeps_original_bytes_without_reencoding():
    async def scenario():
        provider, requests, client = setup()
        async def decoder(audio):
            return b"\x01\x00" * 16000 * 30
        async def encoder(audio):
            pytest.fail("AAC must not be decoded then reencoded for transport")
        provider._decoder = decoder
        provider._encode_flac = encoder
        audio = b"\xff\xf1original-adts-aac"
        await provider.transcribe(audio, "voice.aac")
        body = json.loads(requests[0].content)
        assert body["parameters"]["format"] == "aac"
        assert "sample_rate" not in body["parameters"]
        uri = body["input"]["messages"][0]["content"][0]["input_audio"]["data"]
        assert base64.b64decode(uri.split(",", 1)[1]) == audio
        await client.aclose()
    asyncio.run(scenario())


def test_long_aac_is_chunked_instead_of_repeating_the_full_original():
    async def scenario():
        provider, requests, client = setup()
        async def decoder(audio):
            return b"\0\0" * 16000 * 221
        async def encoder(audio):
            return b"fLaCchunk"
        provider._decoder = decoder
        provider._encode_flac = encoder
        await provider.transcribe(b"\xff\xf1original-adts-aac", "voice.aac")
        assert len(requests) == 2
        assert all(json.loads(request.content)["parameters"]["format"] != "aac" for request in requests)
        await client.aclose()
    asyncio.run(scenario())


def test_mp4_aac_is_demuxed_before_cloud_upload():
    async def scenario():
        provider, requests, client = setup()
        async def decoder(audio):
            return b"\0\0" * 16000 * 40
        async def extract(audio):
            assert audio[4:8] == b"ftyp"
            return b"\xff\xf1aac-packets-only"
        async def encoder(audio):
            pytest.fail("M4A AAC should not expand into FLAC")
        provider._decoder, provider._extract_aac, provider._encode_flac = decoder, extract, encoder
        await provider.transcribe(b"\0\0\0\x18ftypmp42private-container", "voice.aac")
        body = json.loads(requests[0].content)
        assert body["parameters"]["format"] == "aac"
        uri = body["input"]["messages"][0]["content"][0]["input_audio"]["data"]
        assert base64.b64decode(uri.split(",", 1)[1]) == b"\xff\xf1aac-packets-only"
        await client.aclose()
    asyncio.run(scenario())


def test_non_aac_mp4_keeps_lossless_fallback_without_retry():
    async def scenario():
        provider, requests, client = setup()
        async def decoder(audio):
            return b"\0\0" * 16000 * 40
        async def extract(audio):
            return None
        async def encoder(audio):
            return b"fLaCpreserved"
        provider._decoder, provider._extract_aac, provider._encode_flac = decoder, extract, encoder
        await provider.transcribe(b"\0\0\0\x18ftypmp42", "voice.m4a")
        assert len(requests) == 1
        assert json.loads(requests[0].content)["parameters"]["format"] == "flac"
        await client.aclose()
    asyncio.run(scenario())


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg unavailable")
def test_real_mp4_demux_preserves_aac_packets_exactly():
    async def scenario():
        ffmpeg = shutil.which("ffmpeg")
        def run(args, audio):
            return subprocess.run([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", *args],
                                  input=audio, capture_output=True, check=True, timeout=10).stdout
        pcm = b"\x01\x00\x00\x10" * 16000
        m4a = run(["-f", "s16le", "-ar", "16000", "-ac", "1", "-i", "pipe:0",
                   "-c:a", "aac", "-b:a", "48k", "-movflags", "frag_keyframe+empty_moov",
                   "-f", "mp4", "pipe:1"], pcm)
        provider = DashScopeASRProvider(Settings(DASHSCOPE_API_KEY="test-key"))
        adts = await provider._extract_aac(m4a)
        assert adts is not None
        packets = ["-i", "pipe:0", "-map", "0:a:0", "-c:a", "copy", "-f", "data", "pipe:1"]
        # ADTS adds a transport header to each unchanged AAC packet.
        stripped = packets[:-3] + ["-bsf:a", "aac_adtstoasc"] + packets[-3:]
        assert run(packets, m4a) == run(stripped, adts)
        assert await provider._decode_pcm(adts)
    asyncio.run(scenario())


def test_cloud_trace_logs_only_fixed_numeric_diagnostics(caplog):
    async def scenario():
        provider, _, client = setup()
        await client.aclose()
        async def handler(request):
            await request.extensions["trace"]("http11.send_request_body.complete", {"secret": "never-log-this"})
            return httpx.Response(200, json={"output": {"text": "private-diary"}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as replacement:
            provider.client = replacement
            await provider.transcribe(b"private-audio", "private-file-name.wav")
    with caplog.at_level("INFO", logger="uvicorn.error"):
        asyncio.run(scenario())
    messages = " ".join(record.getMessage() for record in caplog.records if record.name == "uvicorn.error")
    assert "voice_cloud format=wav" in messages
    assert "http11.send_request_body.complete" in messages
    assert all(value not in messages for value in ("private-diary", "private-audio", "private-file-name", "never-log-this", "test-only-key"))


def test_factory_requires_key_and_selects_cloud_explicitly():
    assert isinstance(get_asr_provider(Settings(ASR_PROVIDER="dashscope", DASHSCOPE_API_KEY="")), UnavailableASRProvider)
    assert isinstance(get_asr_provider(Settings(ASR_PROVIDER="dashscope", DASHSCOPE_API_KEY="test-key")), DashScopeASRProvider)


def test_cloud_only_production_configuration_is_valid():
    settings = Settings(PRODUCTION=True, JWT_SECRET="x" * 40, COOKIE_SECURE=True,
        ASR_PROVIDER="dashscope", DASHSCOPE_API_KEY="test-key", LOCAL_ASR_ENABLED=False)
    assert isinstance(get_asr_provider(settings), DashScopeASRProvider)


def test_long_recordings_split_without_losing_audio_and_respect_model_limit():
    pcm = b"\x01\x00" * (601 * 16000)
    chunks = list(DashScopeASRProvider._chunks(pcm))
    assert len(chunks) == 3
    assert b"".join(chunks) == pcm
    assert all(len(chunk) <= 220 * 32000 for chunk in chunks)
    assert all(((len(chunk) + 44 + 2) // 3) * 4 + 22 < 10_000_000 for chunk in chunks)


def test_silent_chunk_does_not_discard_later_speech():
    async def scenario():
        provider, requests, client = setup()
        responses = iter(["", "后半段有说话。"])
        def handler(request):
            return httpx.Response(200, json={"output": {"text": next(responses)}})
        await client.aclose()
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as replacement:
            provider.client = replacement
            provider._chunks = lambda pcm: iter([b"\0\0", b"\0\0"])
            assert await provider.transcribe(b"audio", "voice.wav") == "后半段有说话。"
    asyncio.run(scenario())


def test_busy_cancel_and_timeout_release_capacity():
    async def scenario():
        provider, _, client = setup()
        provider._slots = __import__("threading").BoundedSemaphore(1)
        started = asyncio.Event()
        async def blocking(audio):
            started.set()
            await asyncio.sleep(60)
        provider._decoder = blocking
        first = asyncio.create_task(provider.transcribe(b"audio", "voice.wav"))
        await started.wait()
        with pytest.raises(ApiError) as busy:
            await provider.transcribe(b"audio", "voice.wav")
        assert busy.value.code == "asr_busy"
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        provider.settings = provider.settings.model_copy(update={"DASHSCOPE_ASR_TIMEOUT_SECONDS": 0.01})
        with pytest.raises(ApiError) as timeout:
            await provider.transcribe(b"audio", "voice.wav")
        assert timeout.value.code == "asr_timeout"
        assert provider._slots.acquire(blocking=False)
        provider._slots.release()
        await client.aclose()
    asyncio.run(scenario())


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg unavailable")
def test_real_decoder_accepts_wav_and_rejects_external_playlist():
    provider = DashScopeASRProvider(Settings(DASHSCOPE_API_KEY="test-key"))
    data = io.BytesIO()
    with wave.open(data, "wb") as wav:
        wav.setnchannels(1); wav.setsampwidth(2); wav.setframerate(16000)
        wav.writeframes(b"\0\0" * 4000)
    assert len(asyncio.run(provider._decode_pcm(data.getvalue()))) == 8000
    with pytest.raises(ApiError) as error:
        asyncio.run(provider._decode_pcm(b"#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nfile:///not-permitted.wav\n#EXT-X-ENDLIST\n"))
    assert error.value.code == "invalid_audio_content"
