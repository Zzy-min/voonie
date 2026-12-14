"""Server-side WeChat one-time subscribe message delivery."""

from __future__ import annotations

import asyncio
import logging
import re
import threading
import time
from concurrent.futures import Future
from datetime import datetime, timedelta, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from voonie.backend.app.core.config import Settings
from voonie.backend.app.db.models import Job

logger = logging.getLogger("voonie.wechat_subscribe")

_VALID_MINIPROGRAM_STATES = frozenset({"developer", "trial", "formal"})
_RETRYABLE_TOKEN_ERRCODES = frozenset({40001, 42001, 40014})
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")

_TOKEN_CACHE_LOCK = threading.Lock()
_TOKEN_FETCHES: dict[tuple[str, str], tuple[Future[str], bool]] = {}
_TOKEN_CACHE: dict[tuple[str, str], tuple[str, float]] = {}

try:
    _SHANGHAI_TZ = ZoneInfo("Asia/Shanghai")
except ZoneInfoNotFoundError:
    _SHANGHAI_TZ = timezone(timedelta(hours=8))


def clear_token_cache() -> None:
    """Clear the cached WeChat stable access tokens (for unit tests)."""
    with _TOKEN_CACHE_LOCK:
        _TOKEN_CACHE.clear()


def _clean_text(value: str | None) -> str:
    if not value:
        return ""
    return _CONTROL_CHARS_RE.sub(" ", value).strip()


def _truncate_thing(value: str, max_len: int = 20, fallback: str = "你的日记绘本已生成") -> str:
    cleaned = _clean_text(value)
    if not cleaned:
        return fallback
    if len(cleaned) <= max_len:
        return cleaned
    return f"{cleaned[: max_len - 1]}…"


def _format_tip(title: str | None) -> str:
    cleaned = _clean_text(title)
    if not cleaned:
        return "你的日记绘本已生成"
    candidate = f"《{cleaned}》已生成"
    if len(candidate) <= 20:
        return candidate
    return f"《{cleaned[:14]}…》已生成"


def _format_shanghai_time(dt: datetime | None) -> str:
    target = dt or datetime.now(timezone.utc)
    if target.tzinfo is None:
        target = target.replace(tzinfo=timezone.utc)
    local = target.astimezone(_SHANGHAI_TZ)
    return f"{local.year}年{local.month}月{local.day}日 {local.strftime('%H:%M')}"


async def _get_stable_access_token(
    settings: Settings,
    client: httpx.AsyncClient,
    *,
    force_refresh: bool = False,
    rejected_token: str | None = None,
) -> str:
    cache_key = (settings.WECHAT_APP_ID, settings.WECHAT_APP_SECRET)
    # Inline jobs may run in separate event loops. Share the in-flight result
    # across threads, and never hold the mutex over network I/O.
    while True:
        with _TOKEN_CACHE_LOCK:
            cached = _TOKEN_CACHE.get(cache_key)
            if rejected_token is not None and (cached is None or cached[0] == rejected_token):
                _TOKEN_CACHE.pop(cache_key, None)
                force_refresh = True
                cached = None
            if not force_refresh and cached is not None and time.monotonic() < cached[1]:
                return cached[0]
            in_flight = _TOKEN_FETCHES.get(cache_key)
            if in_flight is not None:
                pending, in_flight_forced = in_flight
                leader = False
            else:
                pending = Future()
                in_flight_forced = force_refresh
                _TOKEN_FETCHES[cache_key] = (pending, force_refresh)
                leader = True
        if not leader:
            token = await asyncio.shield(asyncio.wrap_future(pending))
            if (rejected_token is not None and token == rejected_token) or (
                force_refresh and not in_flight_forced
            ):
                continue
            return token
        try:
            token = await _fetch_token(settings, client, force_refresh)
            pending.set_result(token)
            return token
        except BaseException as exc:
            pending.set_exception(exc)
            raise
        finally:
            with _TOKEN_CACHE_LOCK:
                current = _TOKEN_FETCHES.get(cache_key)
                if current is not None and current[0] is pending:
                    _TOKEN_FETCHES.pop(cache_key, None)


async def _fetch_token(settings: Settings, client: httpx.AsyncClient, force_refresh: bool) -> str:
    cache_key = (settings.WECHAT_APP_ID, settings.WECHAT_APP_SECRET)
    response = await client.post(
        "https://api.weixin.qq.com/cgi-bin/stable_token",
        json={
            "grant_type": "client_credential",
            "appid": settings.WECHAT_APP_ID,
            "secret": settings.WECHAT_APP_SECRET,
            "force_refresh": force_refresh,
        },
        timeout=settings.WECHAT_LOGIN_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    payload = response.json()
    if not isinstance(payload, dict) or payload.get("errcode", 0) != 0 or not payload.get("access_token"):
        errcode = payload.get("errcode") if isinstance(payload, dict) else "invalid_payload"
        raise RuntimeError(f"wechat_token_error_{errcode}")

    token = str(payload["access_token"])
    expires_in = int(payload.get("expires_in", 7200) or 7200)
    expires_at = time.monotonic() + max(0, expires_in - 120)
    with _TOKEN_CACHE_LOCK:
        _TOKEN_CACHE[cache_key] = (token, expires_at)
    return token


async def send_diary_ready_notification(
    settings: Settings,
    *,
    openid: str,
    job_id: str,
    title: str | None = None,
    finished_at: datetime | None = None,
    miniprogram_state: str = "formal",
    client: httpx.AsyncClient | None = None,
) -> tuple[bool, str | None]:
    """Send a WeChat one-time subscribe notification when a comic diary finishes.

    Best-effort: never raises into job completion or HTTP handlers.
    """
    resolved_template_id = (settings.WECHAT_DIARY_READY_TEMPLATE_ID or "").strip()
    if not openid:
        return False, "wechat_binding_required"
    if not settings.WECHAT_APP_ID or not settings.WECHAT_APP_SECRET:
        return False, "wechat_not_configured"
    if not resolved_template_id:
        return False, "template_unconfigured"

    state = miniprogram_state if miniprogram_state in _VALID_MINIPROGRAM_STATES else "formal"
    body = {
        "touser": openid,
        "template_id": resolved_template_id,
        "page": f"pages/diary/index?id={job_id}",
        "miniprogram_state": state,
        "lang": "zh_CN",
        "data": {
            "thing2": {"value": _truncate_thing("绘本日记", 20, "绘本日记")},
            "thing1": {"value": _format_tip(title)},
            "time3": {"value": _format_shanghai_time(finished_at)},
        },
    }

    async def _dispatch(http_client: httpx.AsyncClient) -> tuple[bool, str | None]:
        rejected_token = None
        for attempt in range(2):
            try:
                token = await _get_stable_access_token(
                    settings, http_client, rejected_token=rejected_token
                )
            except (httpx.HTTPError, ValueError) as exc:
                logger.warning(
                    "WeChat subscribe token fetch failed for job_id=%s: %s",
                    job_id,
                    type(exc).__name__,
                )
                return False, "wechat_network_error"
            except Exception as exc:
                logger.warning(
                    "WeChat subscribe token rejected for job_id=%s: %s",
                    job_id,
                    exc,
                )
                return False, "wechat_token_error"

            try:
                response = await http_client.post(
                    "https://api.weixin.qq.com/cgi-bin/message/subscribe/send",
                    params={"access_token": token},
                    json=body,
                    timeout=settings.WECHAT_LOGIN_TIMEOUT_SECONDS,
                )
                response.raise_for_status()
                payload = response.json()
            except (httpx.HTTPError, ValueError) as exc:
                logger.warning(
                    "WeChat subscribe send HTTP error for job_id=%s: %s",
                    job_id,
                    type(exc).__name__,
                )
                return False, "wechat_network_error"

            if not isinstance(payload, dict):
                logger.warning("WeChat subscribe send returned non-dict payload for job_id=%s", job_id)
                return False, "wechat_invalid_response"

            errcode = payload.get("errcode")
            if type(errcode) is not int:
                return False, "wechat_invalid_response"
            if errcode == 0:
                return True, None
            if errcode in _RETRYABLE_TOKEN_ERRCODES and attempt == 0:
                rejected_token = token
                continue

            errmsg = str(payload.get("errmsg") or "")[:200]
            log_fn = logger.info if errcode == 43101 else logger.warning
            log_fn(
                "WeChat subscribe send rejected for job_id=%s errcode=%s errmsg=%s",
                job_id,
                errcode,
                errmsg,
            )
            return False, f"wechat_err_{errcode}"
        return False, "wechat_err_unknown"

    if client is not None:
        return await _dispatch(client)
    async with httpx.AsyncClient(timeout=settings.WECHAT_LOGIN_TIMEOUT_SECONDS) as managed_client:
        return await _dispatch(managed_client)

async def deliver_job_notification(
    db: AsyncSession,
    settings: Settings,
    *,
    job_id: str,
    openid: str,
    miniprogram_state: str,
    client: httpx.AsyncClient | None,
) -> tuple[bool, str | None]:
    """Serialize API and worker claims, releasing the DB before contacting WeChat."""
    # SQLite ignores FOR UPDATE. A no-op write serializes claimants on both
    # SQLite and PostgreSQL without changing the visible job timestamp.
    row = (await db.execute(
        update(Job)
        .where(Job.id == job_id, Job.status == "done")
        .values(updated_at=Job.updated_at)
        .returning(Job.request_json, Job.result_json, Job.finished_at)
        .execution_options(synchronize_session=False)
    )).first()
    if row is None:
        await db.rollback()
        return False, "job_unavailable"
    request_data = dict(row.request_json or {})
    previous = request_data.get("subscribe_notification") or {}
    if previous.get("sent"):
        await db.commit()
        return True, "already_delivered"
    if previous.get("lease_until", 0) > time.time():
        await db.commit()
        return False, "delivery_in_progress"

    claim = uuid4().hex
    cfg = {
        "template_id": settings.WECHAT_DIARY_READY_TEMPLATE_ID,
        "miniprogram_state": miniprogram_state,
        "sent": False,
    }
    # A crashed worker must not permanently block a later subscription.
    timeout = max(30, 8 * settings.WECHAT_LOGIN_TIMEOUT_SECONDS)
    request_data["subscribe_notification"] = {**cfg, "claim": claim, "lease_until": time.time() + timeout + 30}
    await db.execute(update(Job).where(Job.id == job_id).values(request_json=request_data))
    await db.commit()

    ok = False
    try:
        async with asyncio.timeout(timeout):
            ok, reason = await send_diary_ready_notification(
                settings,
                openid=openid,
                job_id=job_id,
                title=row.result_json.get("title") if isinstance(row.result_json, dict) else None,
                finished_at=row.finished_at,
                miniprogram_state=miniprogram_state,
                client=client,
            )
    except TimeoutError:
        reason = "wechat_network_error"
    finally:
        async def _release_lease() -> None:
            request_data["subscribe_notification"] = {**cfg, "sent": ok}
            await db.execute(
                update(Job)
                .where(Job.id == job_id, Job.request_json["subscribe_notification"]["claim"].as_string() == claim)
                .values(request_json=request_data)
                .execution_options(synchronize_session=False)
            )
            await db.commit()

        await asyncio.shield(_release_lease())
    return ok, reason
