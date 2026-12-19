"""Atomic admission control for the two successful guest diaries."""

import os

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.db.models import GuestDeviceQuota, Job, User


# Default preserves the product rule (two trial generations per guest).
# Isolated load-test instances raise it via VOLING_GUEST_GENERATION_LIMIT so
# device-account VUs do not hit the trial quota and pollute the results.
GUEST_GENERATION_LIMIT = int(os.getenv("VOLING_GUEST_GENERATION_LIMIT", "2"))
GUEST_GENERATION_JOB_TYPES = ("comic", "storybook")


async def require_guest_generation_slot(db: AsyncSession, user: User) -> None:
    if user.wechat_openid:
        return
    # This write serializes competing requests for the same guest account.
    # It also works on SQLite, where SELECT FOR UPDATE is ignored.
    await db.execute(
        update(User).where(User.id == user.id)
        .values(guest_generated_count=User.guest_generated_count)
    )
    completed = await db.scalar(select(User.guest_generated_count).where(User.id == user.id)) or 0
    if user.device_id:
        quota_used = await db.scalar(
            select(GuestDeviceQuota.used_count).where(GuestDeviceQuota.device_id == user.device_id)
        ) or 0
        completed = max(completed, quota_used)
    active = await db.scalar(
        select(func.count()).select_from(Job).where(
            Job.user_id == user.id,
            Job.type.in_(GUEST_GENERATION_JOB_TYPES),
            Job.status.in_(("queued", "running")),
        )
    ) or 0
    if completed + active >= GUEST_GENERATION_LIMIT:
        raise ApiError(403, "wechat_login_required_after_trial", "已体验两篇日记，请登录微信后继续生成")
