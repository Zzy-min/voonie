"""One process, multiple asyncio loops. Never share asyncio locks across job threads."""
from contextvars import ContextVar
import logging
import os
import sqlite3
import threading
import time
from collections import deque
from contextlib import closing

import httpx

from voonie.backend.app.core.exceptions import ApiError

before_paid = ContextVar("before_paid", default=None)
log = logging.getLogger("uvicorn.error")


def rejected(code, seconds=15):
    log.warning("provider_guard status=%s", code)
    return ApiError(503, code, "服务繁忙，请稍后重试", headers={"Retry-After": str(seconds)})


def reserve(now):
    limits = [(3600, int(os.getenv("VOLING_PAID_HOUR", "0"))),
              (86400, int(os.getenv("VOLING_PAID_DAY", "0")))]
    if not any(limit for _, limit in limits):
        return
    try:
        with closing(sqlite3.connect(os.getenv("VOLING_BUDGET_DB", "paid-budget.sqlite3"), timeout=.25)) as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("CREATE TABLE IF NOT EXISTS usage(period INTEGER PRIMARY KEY, start INTEGER, calls INTEGER)")
            for period, limit in limits:
                if not limit:
                    continue
                start = now - now % period
                count = db.execute("SELECT calls FROM usage WHERE period=? AND start=?", (period,start)).fetchone()
                if (count[0] if count else 0) >= limit:
                    raise rejected("paid_budget_exhausted", start + period - now)
                db.execute("INSERT OR REPLACE INTO usage VALUES(?,?,?)",
                           (period, start, (count[0] if count else 0) + 1))
            db.commit()
    except sqlite3.Error:
        raise rejected("paid_budget_unavailable") from None


class Circuit:
    def __init__(self, capacity, threshold=12):
        self.capacity = capacity
        self.slots = threading.BoundedSemaphore(capacity)
        self.lock = threading.Lock()
        self.errors = deque()
        self.threshold = threshold
        self.until = 0
        self.testing = False

    async def send(self, client, url, **kwargs):
        if not self.slots.acquire(False):
            raise rejected("provider_busy")
        failed = False
        probe = False
        try:
            with self.lock:
                if self.testing or time.monotonic() < self.until:
                    raise rejected("provider_open", 30)
                if self.until:
                    self.testing = probe = True
            reserve(int(time.time()))
            if before_paid.get():
                await before_paid.get()(True)
            try:
                resp = await client.post(url, **kwargs)
            except (httpx.TransportError, TimeoutError):
                failed = True
                raise
            failed = resp.status_code == 429 or resp.status_code >= 500
            if probe and not failed:
                with self.lock:
                    self.until = 0
                    self.errors.clear()
            return resp
        finally:
            with self.lock:
                if probe:
                    self.testing = False
                if failed:
                    now = time.monotonic()
                    while self.errors and self.errors[0] <= now - 60:
                        self.errors.popleft()
                    self.errors.append(now)
                    if probe or len(self.errors) >= self.threshold:
                        self.until = now + 30
                        log.warning("provider_guard status=open")
            self.slots.release()


circuits = {k: Circuit(int(os.getenv("VOLING_"+k.upper()+"_LIMIT", str(v))))
            for k,v in {"dashscope":12, "ark":8, "deepseek":6, "openai":6}.items()}

