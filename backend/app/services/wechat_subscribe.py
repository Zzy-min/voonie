"""Server-side WeChat one-time subscribe message delivery."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
import re
import threading
import time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from voonie.backend.app.core.config import Settings

logger = logging.getLogger("voonie.wechat_subscribe")

_VALID_MINIPROGRAM_STATES = frozenset({"developer", "trial", "formal"})
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")

_TOKEN_CACHE_LOCK = threading.Lock()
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
) -> str:
    cache_key = (settings.WECHAT_APP_ID, settings.WECHAT_APP_SECRET)
    if not force_refresh:
        with _TOKEN_CACHE_LOCK:
            cached = _TOKEN_CACHE.get(cache_key)
            if cached is not None and time.monotonic() < cached[1]:
                return cached[0]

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
    template_id: str | None = None,
    miniprogram_state: str = "formal",
    client: httpx.AsyncClient | None = None,
) -> tuple[bool, str | None]:
    """Send a WeChat one-time subscribe notification when a comic diary finishes.

    Best-effort: never raises into job completion or HTTP handlers.
    """
    resolved_template_id = (template_id or settings.WECHAT_DIARY_READY_TEMPLATE_ID or "").strip()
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
        for attempt in range(2):
            try:
                token = await _get_stable_access_token(
                    settings, http_client, force_refresh=(attempt == 1)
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

            errcode = payload.get("errcode", 0)
            if errcode == 0:
                return True, None
            if errcode == 40001 and attempt == 0:
                with _TOKEN_CACHE_LOCK:
                    _TOKEN_CACHE.pop((settings.WECHAT_APP_ID, settings.WECHAT_APP_SECRET), None)
                continue

            errmsg = str(payload.get("errmsg") or "")[:200]
            logger.warning(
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
