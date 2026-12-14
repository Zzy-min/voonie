"""Shared connection policy for API and background workers."""
from sqlalchemy import event
from sqlalchemy.ext.asyncio import create_async_engine


def database_engine(url):
    engine = create_async_engine(url)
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
