"""Shared connection policy for API and background workers."""
from sqlalchemy import event
from sqlalchemy.engine import make_url
from sqlalchemy.pool import AsyncAdaptedQueuePool
from sqlalchemy.ext.asyncio import create_async_engine


def database_engine(url):
    parsed = make_url(url)
    options = {}
    if parsed.drivername == "sqlite+aiosqlite" and parsed.database in (None, "", ":memory:"):
        # StaticPool can interleave unrelated transactions on the same connection.
        options.update(poolclass=AsyncAdaptedQueuePool, pool_size=1, max_overflow=0)
    engine = create_async_engine(url, **options)
    if engine.dialect.name == "sqlite":
        @event.listens_for(engine.sync_engine, "connect")
        def configure_sqlite(connection, _):
            cursor = connection.cursor()
            try:
                cursor.execute("PRAGMA busy_timeout=15000")
                cursor.execute("PRAGMA foreign_keys=ON")
                cursor.execute("PRAGMA synchronous=NORMAL")
                cursor.execute("PRAGMA journal_mode")
                if cursor.fetchone()[0] not in {"wal", "memory"}:
                    cursor.execute("PRAGMA journal_mode=WAL")
                    if cursor.fetchone()[0] != "wal":
                        raise RuntimeError("SQLite WAL unavailable")
            finally:
                cursor.close()
    return engine
