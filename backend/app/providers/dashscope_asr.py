"""Server-side Fun-ASR-Flash adapter; audio stays private via Base64."""
import asyncio
import base64
import io
import logging
from array import array
import shutil
import sys
import threading
import wave
from time import perf_counter

import httpx
from voonie.backend.app.providers.guard import circuits

from voonie.backend.app.core.config import Settings
from voonie.backend.app.core.exceptions import ApiError


class DashScopeASRProvider:
    supports_real_transcription = True

    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None, *, decoder=None):
        self.settings = settings
        self.client = client
        self._decoder = decoder or self._decode_pcm
        self._slots = threading.BoundedSemaphore(settings.DASHSCOPE_ASR_MAX_PENDING)

    @property
    def endpoint(self) -> str:
        workspace = self.settings.DASHSCOPE_WORKSPACE_ID
        host = f"{workspace}.cn-beijing.maas.aliyuncs.com" if workspace else "dashscope.aliyuncs.com"
        return f"https://{host}/api/v1/services/aigc/multimodal-generation/generation"

    async def _decode_pcm(self, audio: bytes) -> bytes:
        from voonie.backend.app.services.burst import decode_node
        node = decode_node.get()
        if node:
            pcm = await node.decode(audio)
            if pcm:
                return pcm
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise ApiError(503, "asr_decoder_unavailable", "服务器缺少音频解码组件")
        process = await asyncio.create_subprocess_exec(
            ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "1",
            "-protocol_whitelist", "pipe", "-i", "pipe:0", "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000",
            "-t", str(self.settings.MAX_AUDIO_SECONDS + 1), "-f", "s16le", "pipe:1",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        communication = asyncio.create_task(process.communicate(audio))
        try:
            pcm, _ = await asyncio.shield(communication)
            if process.returncode != 0 or not pcm:
                raise ApiError(415, "invalid_audio_content", "录音解码失败，请重试或重新录制")
            if len(pcm) > self.settings.MAX_AUDIO_SECONDS * 32000:
                raise ApiError(413, "audio_too_long", "录音超过允许时长")
            return pcm
        finally:
            if process.returncode is None:
                process.kill()
            if not communication.done():
                try:
                    await asyncio.wait_for(asyncio.shield(communication), 3)
                except (Exception, asyncio.CancelledError):
                    communication.cancel()
                    await asyncio.gather(communication, return_exceptions=True)

    async def transcribe(self, audio: bytes, filename: str) -> str:
        if not self.settings.DASHSCOPE_API_KEY:
            raise ApiError(503, "asr_not_configured", "百炼语音识别尚未配置")
        if len(audio) > self.settings.MAX_AUDIO_BYTES:
            raise ApiError(413, "audio_too_large", "录音文件超过允许大小")
        if not self._slots.acquire(blocking=False):
            raise ApiError(503, "asr_busy", "语音识别正忙，请稍后重试", headers={"Retry-After": "3"})
        try:
            async with asyncio.timeout(self.settings.DASHSCOPE_ASR_TIMEOUT_SECONDS):
                started = perf_counter()
                pcm = await self._decoder(audio)
                decoded_ms = round((perf_counter() - started) * 1000, 1)
                # ADTS AAC is already the small, audio-only format recorded by
                # the mini program. Validate by decoding, then preserve its bytes.
                original_aac = audio if (len(pcm) <= 220 * 32000 and len(audio) >= 2
                    and audio[0] == 0xFF and audio[1] & 0xF6 == 0xF0) else None
                is_mp4 = len(audio) >= 8 and audio[4:8] == b"ftyp"
                extract_started = perf_counter()
                if is_mp4 and len(pcm) <= 220 * 32000:
                    original_aac = await self._extract_aac(audio)
                logging.getLogger("uvicorn.error").info(
                    "voice_audio mp4=%s input_bytes=%d decode_ms=%.1f extract_ms=%.1f compact_aac=%s",
                    is_mp4, len(audio), decoded_ms, (perf_counter() - extract_started) * 1000,
                    original_aac is not None,
                )
                return await self._recognize(pcm, original_aac)
        except TimeoutError:
            raise ApiError(504, "asr_timeout", "语音识别超时，可稍后重试") from None
        except ApiError:
            raise
        except Exception:
            # Provider bodies/handshake details may contain private text; do not echo or log them.
            raise ApiError(502, "asr_upstream_error", "百炼语音识别暂不可用，请稍后重试") from None
        finally:
            self._slots.release()

    async def _extract_aac(self, audio: bytes) -> bytes | None:
        # Strip an MP4/M4A container without reencoding AAC packets. Send audio
        # only: video, cover art and container metadata never leave the server.
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            return None
        process = await asyncio.create_subprocess_exec(
            ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "1",
            "-protocol_whitelist", "pipe", "-i", "pipe:0", "-map", "0:a:0", "-vn",
            "-c:a", "copy", "-f", "adts", "pipe:1",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        communication = asyncio.create_task(process.communicate(audio))
        try:
            encoded, _ = await asyncio.shield(communication)
            if (process.returncode == 0 and len(encoded) >= 2 and encoded[0] == 0xFF
                    and encoded[1] & 0xF6 == 0xF0 and len(encoded) <= self.settings.MAX_AUDIO_BYTES):
                return encoded
            # Non-AAC audio keeps the validated PCM/FLAC path; no cloud retry.
            return None
        finally:
            if process.returncode is None:
                process.kill()
            if not communication.done():
                try:
                    await asyncio.wait_for(asyncio.shield(communication), 3)
                except (Exception, asyncio.CancelledError):
                    communication.cancel()
                    await asyncio.gather(communication, return_exceptions=True)

    async def _encode_flac(self, pcm: bytes) -> bytes:
        # Lossless compression reduces cross-region Base64 upload time without
        # changing samples or requiring a public audio URL.
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise ApiError(503, "asr_decoder_unavailable", "服务器缺少音频解码组件")
        process = await asyncio.create_subprocess_exec(
            ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "1",
            "-f", "s16le", "-ar", "16000", "-ac", "1", "-i", "pipe:0",
            "-c:a", "flac", "-f", "flac", "pipe:1",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        communication = asyncio.create_task(process.communicate(pcm))
        try:
            encoded, _ = await asyncio.shield(communication)
            if process.returncode != 0 or not encoded.startswith(b"fLaC"):
                raise ApiError(503, "asr_encoder_unavailable", "语音压缩暂不可用，请稍后重试")
            return encoded
        finally:
            if process.returncode is None:
                process.kill()
            if not communication.done():
                try:
                    await asyncio.wait_for(asyncio.shield(communication), 3)
                except (Exception, asyncio.CancelledError):
                    communication.cancel()
                    await asyncio.gather(communication, return_exceptions=True)

    @staticmethod
    def _chunks(pcm: bytes):
        # Five-minute model limit: cut near quiet boundaries without losing samples.
        # 220 s also stays below the 10 MB Base64 input limit including WAV headers.
        limit, lookback, window = 220 * 32000, 5 * 32000, 6400
        while len(pcm) > limit:
            def energy(offset):
                samples = array("h", pcm[offset:offset + window])
                if sys.byteorder != "little":
                    samples.byteswap()
                return sum(value * value for value in samples)
            cut = min(range(limit - lookback, limit - window + 1, window), key=energy) + window // 2
            yield pcm[:cut]
            pcm = pcm[cut:]
        if pcm:
            yield pcm

    async def _recognize(self, pcm: bytes, original_aac: bytes | None = None) -> str:
        if not pcm or len(pcm) % 2:
            raise ApiError(415, "invalid_audio_content", "录音解码失败")
        if len(pcm) > self.settings.MAX_AUDIO_SECONDS * 32000:
            raise ApiError(413, "audio_too_long", "录音超过允许时长")
        if self.client is not None:
            return await self._request_chunks(self.client, pcm, original_aac)
        async with httpx.AsyncClient(timeout=self.settings.DASHSCOPE_ASR_TIMEOUT_SECONDS,
                                     follow_redirects=False) as client:
            return await self._request_chunks(client, pcm, original_aac)

    async def _request_chunks(self, client: httpx.AsyncClient, pcm: bytes, original_aac: bytes | None = None) -> str:
        headers = {"Authorization": f"Bearer {self.settings.DASHSCOPE_API_KEY}", "X-DashScope-SSE": "disable"}
        if self.settings.DASHSCOPE_WORKSPACE_ID:
            headers["X-DashScope-WorkSpace"] = self.settings.DASHSCOPE_WORKSPACE_ID
        texts = []
        for chunk in self._chunks(pcm):
            output = io.BytesIO()
            with wave.open(output, "wb") as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(16000)
                wav.writeframes(chunk)
            audio_format, encoded = "wav", output.getvalue()
            if original_aac is not None and len(original_aac) < len(encoded):
                audio_format, encoded = "aac", original_aac
            elif len(chunk) >= 10 * 32000:
                compressed = await self._encode_flac(chunk)
                if len(compressed) < len(encoded):
                    audio_format, encoded = "flac", compressed
            data_uri = f"data:audio/{audio_format};base64," + base64.b64encode(encoded).decode("ascii")
            if len(data_uri) > 10_000_000:
                raise ApiError(413, "audio_too_large", "录音分片超过云端输入限制")
            parameters = {"format": audio_format, "language_hints": ["zh"]}
            if audio_format != "aac":
                parameters["sample_rate"] = "16000"
            if self.settings.DASHSCOPE_ASR_VOCABULARY_ID:
                parameters["vocabulary_id"] = self.settings.DASHSCOPE_ASR_VOCABULARY_ID
            # No automatic retries: an ambiguous failure may already have been billed.
            request_started, phases = perf_counter(), {}
            async def trace(name, info):
                if name in {"connection.connect_tcp.complete", "connection.start_tls.complete",
                            "http11.send_request_body.complete", "http11.receive_response_headers.complete",
                            "http2.send_request_body.complete", "http2.receive_response_headers.complete"}:
                    phases[name] = round((perf_counter() - request_started) * 1000, 1)
            try:
                response = await circuits["dashscope"].send(client, self.endpoint, headers=headers, json={
                    "model": self.settings.DASHSCOPE_ASR_MODEL,
                    "input": {"messages": [{"role": "user", "content": [
                        {"type": "input_audio", "input_audio": {"data": data_uri}}]}]},
                    "parameters": parameters,
                }, timeout=self.settings.DASHSCOPE_ASR_TIMEOUT_SECONDS, follow_redirects=False,
                    extensions={"trace": trace})
            finally:
                logging.getLogger("uvicorn.error").info(
                    "voice_cloud format=%s encoded_bytes=%d ms=%.1f phases=%s",
                    audio_format, len(encoded), (perf_counter() - request_started) * 1000, phases,
                )
            if response.status_code in {401, 403}:
                raise ApiError(503, "asr_auth_failed", "百炼语音识别鉴权失败，请检查服务端配置")
            if response.status_code == 429:
                raise ApiError(503, "asr_busy", "百炼语音识别繁忙，请稍后重试", headers={"Retry-After": "3"})
            if response.status_code != 200:
                raise ApiError(502, "asr_upstream_error", "百炼语音识别暂不可用，请稍后重试")
            payload = response.json()
            if payload.get("code"):
                raise ApiError(502, "asr_upstream_error", "百炼语音识别任务失败")
            text = payload.get("output", {}).get("text")
            if not isinstance(text, str):
                raise ApiError(502, "asr_upstream_error", "百炼语音识别返回结果格式异常")
            if text.strip():
                texts.append(text.strip())
            if sum(map(len, texts)) > 20000:
                raise ApiError(413, "transcript_too_long", "识别文字超过允许长度")
        if not texts:
            raise ApiError(422, "empty_transcript", "没有识别到清晰语音，请重试")
        return "\n".join(texts)
