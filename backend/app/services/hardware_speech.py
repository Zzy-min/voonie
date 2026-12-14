"""Private, immutable hardware speech tasks. GET never submits paid work."""

import asyncio
import hashlib
import json
import os
import re
import subprocess
import tempfile
import time
from contextlib import nullcontext
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import httpx
from sqlalchemy import and_, func, or_, select, update

from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.db.models import DiaryArtifact, DiaryEntry, Job
from voonie.backend.app.db.hardware import HardwareDevice
from voonie.backend.app.services.hardware import (
    consume_limit,
    lock_device_for_publication,
)

MAX_PCM = 8_000_000
MAX_WAV = 16_000_000
LEASE = 300
RESULT_HOSTS = {
    "dashscope-result-bj.oss-cn-beijing.aliyuncs.com",
    "dashscope-result-sg.oss-ap-southeast-1.aliyuncs.com",
}


def result_url(value):
    parsed = urlsplit(value)
    if (
        parsed.scheme not in {"http", "https"}
        or parsed.hostname not in RESULT_HOSTS
        or parsed.username
        or parsed.password
        or parsed.port not in (None, 443)
        or parsed.fragment
    ):
        raise ValueError("invalid speech result URL")
    return urlunsplit(("https", parsed.netloc, parsed.path, parsed.query, ""))


async def bounded_download(client, url):
    data = bytearray()
    async with client.stream(
        "GET", result_url(url), follow_redirects=False, timeout=45
    ) as response:
        response.raise_for_status()
        async for chunk in response.aiter_bytes(65536):
            if len(data) + len(chunk) > MAX_WAV:
                raise ValueError("speech download exceeds limit")
            data.extend(chunk)
    if not data.startswith(b"RIFF") or data[8:12] != b"WAVE":
        raise ValueError("speech result must be WAV")
    return bytes(data)


def wav_to_pcm(wav):
    # Files bound both input and output memory; -fs is a guard, never a silent truncation.
    with tempfile.TemporaryDirectory(prefix="voonie-tts-") as directory:
        source, target = Path(directory) / "input.wav", Path(directory) / "output.pcm"
        source.write_bytes(wav)
        subprocess.run(
            [
                "ffmpeg",
                "-nostdin",
                "-v",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-f",
                "wav",
                "-i",
                str(source),
                "-map",
                "0:a:0",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-f",
                "s16le",
                "-fs",
                str(MAX_PCM + 2),
                str(target),
            ],
            shell=False,
            check=True,
            timeout=30,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        size = target.stat().st_size
        if not 0 < size <= MAX_PCM or size % 2:
            raise ValueError("invalid speech PCM size")
        return target.read_bytes()


# Same tables and nibble order as firmware/src/ima_adpcm.h. Predictor and index start at 0.
_IMA_STEP = (
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17,
    19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
    50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
    130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
    337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
    876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
    2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
    5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
    15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
)
_IMA_INDEX = (-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8)
IMA_MAGIC = b"VIMA0001"


def _decode_nibble(predictor, index, nibble):
    step = _IMA_STEP[index]
    index += _IMA_INDEX[nibble & 15]
    if index < 0:
        index = 0
    elif index > 88:
        index = 88
    diff = ((2 * (nibble & 7) + 1) * step) >> 3
    predictor += -diff if nibble & 8 else diff
    if predictor > 32767:
        predictor = 32767
    elif predictor < -32768:
        predictor = -32768
    return predictor, index, predictor


def pcm_to_ima(pcm):
    """Pack 16 kHz s16le into the device IMA blob. Re-encoding a cache is not a TTS call."""
    if not pcm or len(pcm) % 2:
        raise ValueError("invalid speech PCM size")
    count = len(pcm) // 2
    # Two samples per byte, and the audio route rejects an odd blob length.
    padded = count + (-count % 4)
    predictor = 0
    index = 0
    out = bytearray(IMA_MAGIC)
    low = None
    for i in range(padded):
        if i < count:
            sample = int.from_bytes(pcm[2 * i : 2 * i + 2], "little", signed=True)
        else:
            sample = 0
        step = _IMA_STEP[index]
        delta = sample - predictor
        magnitude = -delta if delta < 0 else delta
        nibble = min(7, (magnitude * 4) // step)
        if delta < 0:
            nibble |= 8
        predictor, index, _ = _decode_nibble(predictor, index, nibble)
        if low is None:
            low = nibble
        else:
            out.append(low | (nibble << 4))
            low = None
    if low is not None or len(out) % 2 or len(out) > MAX_PCM:
        raise ValueError("invalid speech PCM size")
    return bytes(out)


def ima_to_pcm(blob):
    if not blob.startswith(IMA_MAGIC) or (len(blob) - len(IMA_MAGIC)) % 2:
        raise ValueError("invalid speech PCM size")
    predictor = 0
    index = 0
    out = bytearray()
    for byte in blob[len(IMA_MAGIC) :]:
        for nibble in (byte & 15, byte >> 4):
            predictor, index, sample = _decode_nibble(predictor, index, nibble)
            out += int(sample).to_bytes(2, "little", signed=True)
    return bytes(out)


class DashScopeSpeech:
    def __init__(self, settings, client=None):
        self.client = client
        self.key = settings.DASHSCOPE_API_KEY

    async def synthesize(self, text, model, voice):
        if not self.key:
            raise ValueError("speech credentials unavailable")
        pcm = bytearray()
        pool = nullcontext(self.client) if self.client is not None else httpx.AsyncClient()
        async with pool as client:
            for offset in range(0, len(text), 500):
                response = await client.post(
                    "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
                    headers={"Authorization": "Bearer " + self.key},
                    timeout=45, follow_redirects=False,
                    json={
                        "model": model,
                        "input": {
                            "text": text[offset : offset + 500],
                            "voice": voice,
                            "language_type": "Chinese",
                        },
                    },
                )
                response.raise_for_status()
                url = response.json()["output"]["audio"]["url"]
                # API key is request-local and never sent to the OSS download host.
                wav = await bounded_download(client, url)
                chunk = await asyncio.to_thread(wav_to_pcm, wav)
                if len(pcm) + len(chunk) > MAX_PCM:
                    raise ValueError("speech PCM exceeds limit")
                pcm.extend(chunk)
        # 16 kHz s16le is 32KB/s, faster than the device link, so the board would
        # have to finish the whole download before speaking. IMA is about 8KB/s.
        return await asyncio.to_thread(pcm_to_ima, bytes(pcm))


async def synthesize_ima(app, text, model, voice):
    """Accept legacy raw PCM providers and native IMA without re-encoding."""
    provider = getattr(app.state, "hardware_speech_provider", None) or DashScopeSpeech(
        app.state.settings, getattr(app.state, "http_client", None),
    )
    async with asyncio.timeout(240):
        audio = await provider.synthesize(text, model, voice)
        if not isinstance(audio, bytes) or not 0 < len(audio) <= MAX_PCM or len(audio) % 2:
            raise ValueError("invalid speech audio")
        if audio.startswith(IMA_MAGIC):
            if len(audio) == len(IMA_MAGIC):
                raise ValueError("empty speech audio")
            return audio
        return await asyncio.to_thread(pcm_to_ima, audio)


def root(app):
    directory = app.state.settings.TEMP_MEDIA_DIR / "hardware_speech"
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def write_manifest(path, data, *, exclusive=False):
    temp = path.with_suffix("." + os.urandom(8).hex() + ".tmp")
    try:
        with temp.open("x", encoding="utf-8") as handle:
            json.dump(data, handle)
        if exclusive:
            # Publish a complete recovery record only if no publisher won the path.
            try:
                os.link(temp, path)
            except FileExistsError:
                return False
        else:
            os.replace(temp, path)
        return True
    finally:
        temp.unlink(missing_ok=True)


def read_manifest(app, playback_id):
    if not re.fullmatch("[0-9a-f]{64}", playback_id):
        raise ApiError(404, "playback_not_found", "朗读不存在")
    try:
        path = root(app) / (playback_id + ".json")
        try:
            serialized = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            # A process can die between its exclusive claim and the first manifest write.
            serialized = path.with_suffix(".claim").read_text(encoding="utf-8")
        data = json.loads(serialized)
    except (FileNotFoundError, ValueError):
        raise ApiError(404, "playback_not_found", "朗读不存在") from None
    if data["state"] in {"queued", "running"} and time.time() > data["lease_until"]:
        # Project expiry only. A writer may have published ready after this read.
        data.update(state="failed", error="speech_interrupted")
    return data


def view(data):
    return {key: data[key] for key in ("playback_id", "state", "error", "source_job")}


def source_statement(owner):
    """One ownership/completion predicate for selection and cache revalidation."""
    return (
        select(Job, DiaryArtifact)
        .join(DiaryArtifact, DiaryArtifact.job_id == Job.id)
        .outerjoin(DiaryEntry, DiaryEntry.id == DiaryArtifact.entry_id)
        .where(
            Job.user_id == owner,
            DiaryArtifact.user_id == owner,
            Job.type == "comic",
            Job.status == "done",
            (DiaryArtifact.entry_id.is_(None)) | (DiaryEntry.user_id == owner),
        )
    )


async def source(db, owner, job_id=None):
    statement = source_statement(owner)
    if job_id:
        statement = statement.where(Job.id == job_id)
    row = (
        await db.execute(
            statement.order_by(Job.created_at.desc(), Job.id.desc()).limit(1)
        )
    ).first()
    if not row:
        raise ApiError(404, "playback_source_missing", "暂无可朗读的绘本")
    job, artifact = row
    result = job.result_json or {}
    edit = result.get("user_edit") or {}
    title = edit.get("title") or result.get("title") or artifact.title
    content = (
        edit.get("content")
        or result.get("organized_diary")
        or artifact.transcript_redacted
        or ""
    )
    text = title + "\n" + content
    if not content.strip() or len(text) > 5000:
        raise ApiError(422, "speech_text_limit", "绘本文字为空或超出朗读限制")
    return {
        "source_job": job.id,
        "entry_id": artifact.entry_id,
        "text_hash": hashlib.sha256(text.encode()).hexdigest(),
    }, text


async def validate(db, data, device):
    if (
        data["device"] != device.id
        or data["owner"] != device.user_id
        or device.revoked_at
    ):
        raise ApiError(404, "playback_not_found", "朗读不存在")
    current, _ = await source(db, data["owner"], data["source_job"])
    if (
        current["text_hash"] != data["text_hash"]
        or current["entry_id"] != data["entry_id"]
    ):
        raise ApiError(404, "playback_source_changed", "绘本已变更")


async def generate(app, data, text):
    path = root(app) / (data["playback_id"] + ".json")
    pcm_path = root(app) / (data["playback_id"] + ".pcm")
    try:
        data["state"] = "running"
        write_manifest(path, data)
        async with app.state.db_session_factory() as db:
            device = await db.get(HardwareDevice, data["device"])
            if not device:
                raise ValueError("device unavailable")
            await validate(db, data, device)
        audio = await synthesize_ima(app, text, data["model"], data["voice"])
        async with app.state.db_session_factory() as db:
            if not await lock_device_for_publication(db, data["device"], data["owner"]):
                raise ValueError("device revoked")
            # Serialize the short publication against job edit/deletion, never cloud calls.
            await db.execute(
                update(Job)
                .where(Job.id == data["source_job"])
                .values(status=Job.status)
            )
            fresh, _ = await source(db, data["owner"], data["source_job"])
            if (
                fresh["text_hash"] != data["text_hash"]
                or fresh["entry_id"] != data["entry_id"]
            ):
                raise ValueError("source changed")
            if read_manifest(app, data["playback_id"])["state"] != "running":
                raise ValueError("lease no longer active")
            pcm_path.write_bytes(audio)
            data.update(state="ready", error=None)
            write_manifest(path, data)
            await db.commit()
    except asyncio.CancelledError:
        pcm_path.unlink(missing_ok=True)
        if path.exists():
            data.update(state="failed", error="speech_interrupted")
            write_manifest(path, data)
        raise
    except Exception:
        pcm_path.unlink(missing_ok=True)
        if path.exists():
            data.update(state="failed", error="speech_generation_failed")
            write_manifest(path, data)


async def latest(app, db, device):
    return await play_source(app, db, device)


async def previous(app, db, device, after_job_id=None):
    ordered = source_statement(device.user_id).order_by(
        Job.created_at.desc(), Job.id.desc()
    )
    anchor_statement = ordered
    if after_job_id is not None:
        anchor_statement = anchor_statement.where(Job.id == after_job_id)
    anchor = (await db.execute(anchor_statement.limit(1))).first()
    if anchor is None:
        raise ApiError(404, "playback_source_missing", "绘本不存在")
    anchor_job, _ = anchor
    # SQLite stores second-precision text, while a bound datetime carries
    # ".000000". Compare both sides through datetime() so the anchor is not older than itself.
    instant = func.datetime(Job.created_at)
    anchor_instant = func.datetime(anchor_job.created_at)
    earlier = (
        await db.execute(
            ordered.where(
                or_(
                    instant < anchor_instant,
                    and_(instant == anchor_instant, Job.id < anchor_job.id),
                )
            ).limit(1)
        )
    ).first()
    wrapped = earlier is None
    selected = earlier or (await db.execute(ordered.limit(1))).first()
    if selected is None:
        raise ApiError(404, "playback_source_missing", "绘本不存在")
    result = await play_source(app, db, device, selected[0].id)
    return {**result, "wrapped_to_latest": wrapped}


async def play_source(app, db, device, job_id=None):
    """All explicit playback requests share the same immutable paid-work claim."""
    metadata, text = await source(db, device.user_id, job_id)
    settings = app.state.settings
    data = {
        **metadata,
        "device": device.id,
        "owner": device.user_id,
        "model": settings.HARDWARE_TTS_MODEL,
        "voice": settings.HARDWARE_TTS_VOICE,
    }
    playback_id = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    path = root(app) / (playback_id + ".json")
    if path.exists():
        # Earlier releases persisted a failed manifest before dispatch on 429.
        # Keep that claim immutable and agree on one replacement across processes.
        prior = read_manifest(app, playback_id)
        if prior["state"] == "failed" and prior["error"] == "speech_rate_limited":
            playback_id = hashlib.sha256(("admission:" + playback_id).encode()).hexdigest()
            path = root(app) / (playback_id + ".json")
    data.update(
        playback_id=playback_id,
        state="queued",
        error=None,
        lease_until=time.time() + LEASE,
    )
    # Publish a complete claim atomically before any provider can be called.
    claim = path.with_suffix(".claim")
    if not write_manifest(claim, data, exclusive=True):
        for _ in range(20):
            try:
                return view(read_manifest(app, playback_id))
            except ApiError as exc:
                if exc.status_code != 404:
                    raise
            await asyncio.sleep(0.01)
        # An empty/partial exclusive claim can mean another process is still
        # initializing it. Never synthesize again or overwrite its publication.
        try:
            expired = time.time() - claim.stat().st_mtime >= LEASE
        except FileNotFoundError:
            expired = False
        if expired:
            data.update(state="failed", error="speech_interrupted")
            write_manifest(path, data, exclusive=True)
            try:
                return view(read_manifest(app, playback_id))
            except ApiError as exc:
                if exc.status_code != 404:
                    raise
        return view(data)
    try:
        await consume_limit(db, "speech:" + device.id, 10)
    except (Exception, asyncio.CancelledError):
        # Only the exclusive owner reaches this branch. No manifest or task
        # exists yet, so a later explicit request can safely claim this work.
        claim.unlink(missing_ok=True)
        raise
    # Keep the claim after dispatch, even on timeout or provider failure.
    write_manifest(path, data)
    task = asyncio.create_task(generate(app, data.copy(), text))
    app.state.inline_tasks.add(task)
    task.add_done_callback(app.state.inline_tasks.discard)
    return view(data)


def clear_derived(app, owner, *, entry_id=None, job_id=None):
    directory = app.state.settings.TEMP_MEDIA_DIR / "hardware_speech"
    for path in directory.glob("*.json"):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (ValueError, FileNotFoundError):
            continue
        if data["owner"] == owner and (
            (entry_id and data["entry_id"] == entry_id)
            or (job_id and data["source_job"] == job_id)
        ):
            # The deleted source cannot be selected again; remove its private metadata too.
            path.with_suffix(".pcm").unlink(missing_ok=True)
            path.unlink(missing_ok=True)
            path.with_suffix(".claim").unlink(missing_ok=True)
