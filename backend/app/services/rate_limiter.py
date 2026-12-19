from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.db.models import RateLimitCounter


class RateLimiter:
    @staticmethod
    def _limit_error(now: datetime) -> ApiError:
        next_window = now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
        retry_after = max(1, int((next_window - now).total_seconds()))
        return ApiError(
            429,
            "rate_limit_exceeded",
            "Too many requests; retry next hour",
            headers={"Retry-After": str(retry_after)},
        )

    async def check(self, db: AsyncSession, user_id: str, scope: str, limit: int) -> None:
        now = datetime.now(timezone.utc)
        count = await db.scalar(select(RateLimitCounter.count).where(
            RateLimitCounter.user_id == user_id,
            RateLimitCounter.scope == scope,
            RateLimitCounter.window_start == now.replace(minute=0, second=0, microsecond=0),
        ))
        if (count or 0) >= limit:
            raise self._limit_error(now)

    async def consume(
        self, db: AsyncSession, user_id: str, scope: str, limit: int, *, commit: bool = True
    ) -> None:
        if limit <= 0:
            raise self._limit_error(datetime.now(timezone.utc))
        now = datetime.now(timezone.utc)
        window_start = now.replace(minute=0, second=0, microsecond=0)
        # A rejected increment must leave the caller's transaction intact.
        insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else pg_insert
        statement = insert(RateLimitCounter).values(
            user_id=user_id, scope=scope, window_start=window_start, count=1,
        ).on_conflict_do_update(
            index_elements=["user_id", "scope", "window_start"],
            set_={"count": RateLimitCounter.count + 1},
            where=RateLimitCounter.count < limit,
        )
        # SQLite RETURNING may leave a write cursor open while another task
        # commits on the shared in-memory connection. This upsert changes
        # exactly one row on admission and no rows on rejection.
        result = await db.execute(statement)
        if result.rowcount != 1:
            raise self._limit_error(now)
        if commit:
            await db.commit()
        else:
            await db.flush()
