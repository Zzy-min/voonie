"""Wi-Fi recorder API. Ownership comes from pairing, never request user IDs."""
import asyncio
import hashlib
import hmac
import io
import json
import secrets
import uuid
import wave
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, File, Form, Header, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from voonie.backend.app.api.deps import get_current_user
from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.db.hardware import HardwareDevice, HardwareRecording
from voonie.backend.app.db.models import Job, User
from voonie.backend.app.db.session import get_db
from voonie.backend.app.services.hardware import consume_limit, enqueue_recording, utcnow


def enabled(request: Request) -> None:
    if not request.app.state.settings.HARDWARE_ENABLED:
        raise ApiError(503, "hardware_disabled", "硬件接入暂未启用")


router = APIRouter(prefix="/hardware", tags=["Hardware"], dependencies=[Depends(enabled)])


class PairRequest(BaseModel):
    name: str = Field(default="Vonnie", min_length=1, max_length=64)


class ClaimRequest(BaseModel):
    code: str = Field(min_length=8, max_length=16, pattern=r"^[A-Za-z0-9 -]+$")


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def new_code() -> str:
    return "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(8))


def device_view(device: HardwareDevice) -> dict:
    return {"id": device.id, "name": device.name,
            "state": "revoked" if device.revoked_at else "bound" if device.user_id else "unclaimed",
            "bound_at": device.bound_at}


async def current_device(request: Request, authorization: str = Header(default=""),
                         db: AsyncSession = Depends(get_db)) -> HardwareDevice:
    try:
        scheme, token = authorization.split(" ", 1)
        head, secret = token.split(".", 1)
        device_id = str(uuid.UUID(head.removeprefix("hw_")))
        if scheme != "Bearer" or not head.startswith("hw_") or len(secret) != 43:
            raise ValueError
    except (ValueError, AttributeError):
        raise ApiError(401, "invalid_device_token", "设备凭据无效") from None
    device = await db.get(HardwareDevice, device_id)
    if not device or device.revoked_at or not hmac.compare_digest(device.credential_hash, digest(token)):
        raise ApiError(401, "invalid_device_token", "设备凭据无效或已解绑")
    return device


def require_bound(device: HardwareDevice) -> None:
    if not device.user_id:
        raise ApiError(403, "device_not_bound", "请先将设备绑定到 Voling 账号")


def speech_enabled(request: Request):
    if not request.app.state.settings.HARDWARE_SPEECH_ENABLED:
        raise ApiError(503, "hardware_speech_disabled", "绘本朗读暂未启用")


@router.post("/playback/latest", status_code=202, dependencies=[Depends(speech_enabled)])
async def latest_playback(request: Request, device: HardwareDevice = Depends(current_device),
                          db: AsyncSession = Depends(get_db)):
    require_bound(device)
    from voonie.backend.app.services.hardware_speech import latest
    return await latest(request.app, db, device)


class PreviousPlaybackRequest(BaseModel):
    after_job_id: uuid.UUID | None = None


@router.post("/playback/previous", status_code=202, dependencies=[Depends(speech_enabled)])
async def previous_playback(request: Request, body: PreviousPlaybackRequest | None = None,
                            device: HardwareDevice = Depends(current_device),
                            db: AsyncSession = Depends(get_db)):
    require_bound(device)
    from voonie.backend.app.services.hardware_speech import previous
    anchor = str(body.after_job_id) if body and body.after_job_id is not None else None
    return await previous(request.app, db, device, anchor)


@router.post("/playback/source/{job_id}", status_code=202, dependencies=[Depends(speech_enabled)])
async def source_playback(job_id: uuid.UUID, request: Request,
                          device: HardwareDevice = Depends(current_device),
                          db: AsyncSession = Depends(get_db)):
    require_bound(device)
    from voonie.backend.app.services.hardware_speech import play_source
    return await play_source(request.app, db, device, str(job_id))


@router.get("/playback/{playback_id}", dependencies=[Depends(speech_enabled)])
async def playback_status(playback_id: str, request: Request,
                          device: HardwareDevice = Depends(current_device), db: AsyncSession = Depends(get_db)):
    require_bound(device)
    from voonie.backend.app.services.hardware_speech import read_manifest, validate, view
    data = read_manifest(request.app, playback_id)
    await validate(db, data, device)
    return view(data)


@router.get("/playback/{playback_id}/audio", dependencies=[Depends(speech_enabled)])
async def playback_audio(playback_id: str, request: Request,
                         device: HardwareDevice = Depends(current_device), db: AsyncSession = Depends(get_db)):
    require_bound(device)
    from voonie.backend.app.services.hardware_speech import read_manifest, validate, root, MAX_PCM
    from voonie.backend.app.services.hardware import lock_device_for_publication
    if not await lock_device_for_publication(db, device.id, device.user_id):
        raise ApiError(401, "invalid_device_token", "设备已解绑")
    data = read_manifest(request.app, playback_id)
    await db.execute(update(Job).where(Job.id == data['source_job']).values(status=Job.status))
    await validate(db, data, device)
    if data['state'] != 'ready':
        raise ApiError(409, "playback_not_ready", "朗读尚未就绪")
    try:
        with (root(request.app) / (playback_id + '.pcm')).open('rb') as handle:
            pcm = handle.read(MAX_PCM + 1)
    except FileNotFoundError:
        raise ApiError(404, "playback_not_found", "朗读不存在") from None
    if not 0 < len(pcm) <= MAX_PCM or len(pcm) % 2:
        raise ApiError(409, "playback_invalid", "朗读缓存不可用")
    await db.commit()
    return Response(pcm, media_type='application/octet-stream',
                    headers={'Cache-Control': 'private, no-store', 'X-Audio-Sample-Rate': '16000'})


@router.post("/pairings", status_code=201)
async def create_pairing(body: PairRequest, request: Request, db: AsyncSession = Depends(get_db)):
    ip = request.client.host if request.client else "unknown"
    await consume_limit(db, "pair:" + digest(ip), 10)
    device_id = str(uuid.uuid4()); token = f"hw_{device_id}.{secrets.token_urlsafe(32)}"; code = new_code()
    db.add(HardwareDevice(id=device_id, name=body.name, credential_hash=digest(token),
        pair_code_hash=digest(code), pair_expires_at=utcnow() + timedelta(minutes=10)))
    await db.commit()
    return {"device_id": device_id, "device_token": token, "pairing_code": code, "expires_in": 600}


@router.post("/pairings/refresh")
async def refresh_pairing(device: HardwareDevice = Depends(current_device), db: AsyncSession = Depends(get_db)):
    if device.user_id:
        raise ApiError(409, "device_already_bound", "设备已绑定")
    await consume_limit(db, f"refresh:{device.id}", 12)
    code = new_code(); device.pair_code_hash = digest(code); device.pair_expires_at = utcnow() + timedelta(minutes=10)
    await db.commit()
    return {"device_id": device.id, "pairing_code": code, "expires_in": 600}


@router.post("/claim")
async def claim_pairing(body: ClaimRequest, user: User = Depends(get_current_user),
                        db: AsyncSession = Depends(get_db)):
    await consume_limit(db, f"claim:{user.id}", 30)
    code_hash = digest(body.code.replace("-", "").replace(" ", "").upper())
    changed = await db.execute(update(HardwareDevice).where(
        HardwareDevice.pair_code_hash == code_hash, HardwareDevice.user_id.is_(None),
        HardwareDevice.revoked_at.is_(None), HardwareDevice.pair_expires_at > utcnow(),
    ).values(user_id=user.id, bound_at=utcnow()))
    if not changed.rowcount:
        await db.rollback()
        raise ApiError(409, "pairing_unavailable", "配对码无效、过期或已使用")
    await db.commit()
    device = await db.scalar(select(HardwareDevice).where(HardwareDevice.pair_code_hash == code_hash))
    return device_view(device)


@router.get("/devices")
async def list_devices(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    devices = (await db.scalars(select(HardwareDevice).where(HardwareDevice.user_id == user.id))).all()
    return {"devices": [device_view(d) for d in devices]}


@router.post("/devices/{device_id}/revoke")
async def revoke_device(device_id: uuid.UUID, user: User = Depends(get_current_user),
                        db: AsyncSession = Depends(get_db)):
    device = await db.get(HardwareDevice, str(device_id))
    if not device or device.user_id != user.id:
        raise ApiError(404, "device_not_found", "设备不存在")
    device.revoked_at = utcnow()
    await db.flush()  # Serialize admission first, then cancel its pending image work.
    await db.execute(update(Job).where(
        Job.user_id == user.id, Job.idempotency_key.startswith(f"hardware-comic:{device.id}:"),
        Job.status.in_(("queued", "running")),
    ).values(status="cancelled", stage="cancelled", error="device_revoked", finished_at=utcnow()))
    await db.commit()
    return device_view(device)


@router.get("/device")
async def get_device(device: HardwareDevice = Depends(current_device)):
    return {"device_id": device.id, **device_view(device)}


def recording_view(row: HardwareRecording) -> dict:
    return {"recording_id": row.recording_id, "state": row.state, "entry_id": row.entry_id,
            "error": row.error, "retry_after": 10 if row.state != "ready" else 0}


@router.get("/recordings/{recording_id}")
async def recording_status(recording_id: uuid.UUID, device: HardwareDevice = Depends(current_device),
                           db: AsyncSession = Depends(get_db)):
    require_bound(device)
    row = await db.scalar(select(HardwareRecording).where(
        HardwareRecording.device_id == device.id, HardwareRecording.recording_id == str(recording_id),
        HardwareRecording.user_id == device.user_id))
    if not row:
        raise ApiError(404, "recording_not_found", "尚未收到这段录音")
    from voonie.backend.app.services.hardware_comic import comic_status
    return {**recording_view(row), **await comic_status(db, row)}


@router.post("/recordings", status_code=202)
async def upload_recording(request: Request, recording_id: uuid.UUID = Form(), captured_at: datetime = Form(),
                           timezone_name: str = Form(alias="timezone", max_length=64),
                           audio_file: UploadFile = File(), device: HardwareDevice = Depends(current_device),
                           db: AsyncSession = Depends(get_db)):
    require_bound(device)
    if captured_at.tzinfo is None or captured_at.utcoffset() is None or captured_at > utcnow() + timedelta(minutes=5):
        raise ApiError(422, "invalid_capture_time", "录音时间尚未同步")
    try:
        ZoneInfo(timezone_name)
    except (ZoneInfoNotFoundError, ValueError):
        raise ApiError(422, "invalid_timezone", "录音时区无效") from None
    limit = min(request.app.state.settings.MAX_AUDIO_BYTES, 4_000_000)
    buf = bytearray()
    while chunk := await audio_file.read(65536):
        if len(buf) + len(chunk) > limit:
            raise ApiError(413, "audio_too_large", "录音文件过大")
        buf.extend(chunk)
    try:
        with wave.open(io.BytesIO(buf), "rb") as wav:
            duration = wav.getnframes() / wav.getframerate()
            if (wav.getnchannels() not in (1, 2) or wav.getsampwidth() != 2 or wav.getframerate() != 16000
                    or not 0 < duration <= min(60, request.app.state.settings.MAX_AUDIO_SECONDS)
                    or len(wav.readframes(wav.getnframes())) != wav.getnframes() * wav.getnchannels() * 2):
                raise ValueError
    except (wave.Error, EOFError, ValueError, ZeroDivisionError):
        raise ApiError(415, "invalid_audio", "需要完整的 16kHz PCM WAV 录音") from None
    audio_hash = hashlib.sha256(buf).hexdigest()
    captured_at = captured_at.astimezone(timezone.utc)
    source_hash = digest(json.dumps([audio_hash, captured_at.isoformat(), timezone_name]))
    row = await db.scalar(select(HardwareRecording).where(
        HardwareRecording.device_id == device.id, HardwareRecording.recording_id == str(recording_id)))
    if row:
        if row.source_hash != source_hash or row.user_id != device.user_id:
            raise ApiError(409, "recording_conflict", "该录音标识已对应其他内容")
        if row.state == "failed":
            await consume_limit(db, f"retry:{device.id}", 10)
            row.state = "queued"; row.error = None; await db.commit()
            enqueue_recording(request.app, row.id)
        return recording_view(row)
    await consume_limit(db, f"upload:{device.id}", 30)
    await consume_limit(db, f"user-upload:{device.user_id}", 60)
    storage = request.app.state.settings.TEMP_MEDIA_DIR / "hardware"
    storage.mkdir(parents=True, exist_ok=True)
    row_id = str(uuid.uuid4()); path = storage / f"{row_id}.wav"
    def save():
        with path.open("xb") as fp:
            fp.write(buf)
    await asyncio.to_thread(save)
    row = HardwareRecording(id=row_id, device_id=device.id, user_id=device.user_id,
        recording_id=str(recording_id), source_hash=source_hash, audio_hash=audio_hash, audio_path=str(path.resolve()),
        captured_at=captured_at, timezone=timezone_name, state="queued")
    db.add(row)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        path.unlink(missing_ok=True)  # This request's private, never-published temporary file only.
        row = await db.scalar(select(HardwareRecording).where(
            HardwareRecording.device_id == device.id, HardwareRecording.recording_id == str(recording_id)))
        if not row or row.source_hash != source_hash:
            raise ApiError(409, "recording_conflict", "该录音标识已对应其他内容") from None
    enqueue_recording(request.app, row.id)
    return recording_view(row)


@router.post("/chat")
async def hardware_voice_chat(
    request: Request,
    audio_file: UploadFile = File(),
    device: HardwareDevice = Depends(current_device),
    db: AsyncSession = Depends(get_db),
):
    """Hardware voice chat endpoint: receives user speech WAV, passes through ASR and

    Vonnie PetCompanionAgent (emotion & companion boundary enforced), synthesizes TTS audio,
    and returns IMA ADPCM stream for real-time ESP32 playback.
    """
    require_bound(device)
    await consume_limit(db, f"chat:{device.id}", 60)
    await consume_limit(db, f"user-chat:{device.user_id}", 120)

    limit = min(request.app.state.settings.MAX_AUDIO_BYTES, 2_000_000)
    buf = bytearray()
    while chunk := await audio_file.read(65536):
        if len(buf) + len(chunk) > limit:
            raise ApiError(413, "audio_too_large", "语音片段过大")
        buf.extend(chunk)

    try:
        with wave.open(io.BytesIO(buf), "rb") as wav:
            duration = wav.getnframes() / wav.getframerate()
            if (
                wav.getnchannels() not in (1, 2)
                or wav.getsampwidth() != 2
                or wav.getframerate() != 16000
                or not 0 < duration <= 30
                or len(wav.readframes(wav.getnframes())) != wav.getnframes() * wav.getnchannels() * 2
            ):
                raise ValueError
    except (wave.Error, EOFError, ValueError, ZeroDivisionError):
        raise ApiError(415, "invalid_audio", "需要完整的 16kHz PCM WAV 语音") from None

    asr = getattr(request.app.state, "asr_service", None)
    if not asr or not getattr(asr, "supports_real_transcription", False):
        raise ApiError(503, "asr_not_configured", "语音识别服务暂不可用")

    from voonie.backend.app.services.hardware_speech import synthesize_ima

    try:
        from voonie.backend.app.services.burst import transcribe
        transcript = await transcribe(request.app, device.user_id, bytes(buf), filename="chat.wav")
        if not transcript or not transcript.strip():
            reply_text = "我好像没有听清，能再说一遍吗？"
        else:
            user = await db.get(User, device.user_id)
            if not user:
                raise ApiError(401, "invalid_device_token", "用户不存在或已解绑")

            pet_agent = getattr(request.app.state, "pet_agent", None)
            if pet_agent:
                turn = await pet_agent.classify_message(transcript)
                if not turn.allowed:
                    reply_text = "作为你的专属陪伴小宠物，我只能陪你聊天、分享心情和日常日记哦。"
                else:
                    user_nickname = user.nickname or "小主人"
                    chat_res = await pet_agent.chat(
                        message=transcript,
                        pet_name="Vonnie",
                        pet_type="dog",
                        user_nickname=user_nickname,
                        scope_checked=True,
                        response_style=turn.response_style,
                    )
                    reply_text = chat_res.reply
            else:
                reply_text = f"听到了你的声音：{transcript}。Vonnie 一直在身边陪着你。"

        settings = request.app.state.settings
        ima_bytes = await synthesize_ima(
            request.app, reply_text, settings.HARDWARE_TTS_MODEL, settings.HARDWARE_TTS_VOICE,
        )
    except ApiError:
        raise
    except Exception:
        raise ApiError(503, "hardware_chat_unavailable", "语音服务暂不可用") from None
    return Response(
        ima_bytes,
        media_type="application/octet-stream",
        headers={
            "Cache-Control": "private, no-store",
            "X-Audio-Sample-Rate": "16000",
        },
    )

