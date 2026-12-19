"""Per-event-loop admission. Primary node alone owns jobs and paid calls."""
import asyncio
import logging
import os
from collections import OrderedDict, deque
from contextlib import asynccontextmanager
from contextvars import ContextVar
from hashlib import sha256
from time import monotonic

from sqlalchemy import func, select, update

from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.db.models import Job

log = logging.getLogger("uvicorn.error")
decode_node = ContextVar("decode_node", default=None)


def busy(name):
    err = ApiError(503, name + "_busy", "任务繁忙，请稍后重试", headers={"Retry-After": "3"})
    err.before_provider = True
    return err


class Gate:
    """One FIFO per owner, round-robin across owners. No unbounded task spawning."""
    def __init__(self, name, count, maximum, seconds, byte_limit=0):
        self.name, self.count, self.maximum = name, count, maximum
        self.seconds, self.byte_limit = seconds, byte_limit
        self.active = self.waiting = self.size = 0
        self.users = OrderedDict()
        self.ids = {}

    def discard(self, key):
        f = self.ids.get(key)
        if f is not None and not f.done():
            f.cancel()

    def advance(self):
        while self.active < self.count and self.users:
            user, queue = self.users.popitem(last=False)
            fut = queue.popleft()
            if queue:
                self.users[user] = queue
            self.waiting -= 1
            if not fut.done():
                self.active += 1
                fut.set_result(True)

    def reserve(self, user, size=0, key=None):
        if (self.active >= self.count and self.waiting >= self.maximum) or (
                self.byte_limit and self.size + size > self.byte_limit):
            raise busy(self.name)
        if key is not None and key in self.ids:
            raise busy(self.name)
        f = asyncio.get_running_loop().create_future()
        self.users.setdefault(user, deque()).append(f)
        self.waiting += 1
        self.size += size
        if key is not None:
            self.ids[key] = f
        self.advance()
        return (user, size, key, f)

    def release(self, ticket):
        user, size, key, f = ticket
        self.size -= size
        if key is not None:
            self.ids.pop(key, None)
        if f.done() and not f.cancelled():
            self.active -= 1
        elif user in self.users and f in self.users[user]:
            self.users[user].remove(f)
            self.waiting -= 1
            if not self.users[user]:
                del self.users[user]
        self.advance()

    @asynccontextmanager
    async def take(self, user, size=0, key=None, *, ticket=None, timeout=None):
        slot = ticket if ticket is not None else self.reserve(user, size, key)
        try:
            try:
                async with asyncio.timeout(self.seconds if timeout is None else timeout):
                    await slot[3]
            except TimeoutError:
                raise busy(self.name) from None
            yield
        finally:
            self.release(slot)


class Compute:
    def __init__(self, settings):
        self.voice = Gate("asr", settings.DASHSCOPE_ASR_MAX_PENDING, 6, 8, 64 << 20)
        self.comic = Gate("comic", settings.INLINE_JOB_CONCURRENCY, 12, 180)
        self.audio = Gate("decode", 1, 4, 1)
        self.image = Gate("image", 2, 8, 5)
        self.until = 0
        self.failures = 0
        self.last_rtt_ms = None
        self.ok_count = 0
        self.fail_count = 0
        self.threshold = max(1, int(os.getenv("VOLING_SSH_FAILURES", "3")))
        self.probing = False
        self.local_image = asyncio.Lock()
        self.rpc_timeout = 5
        self.enabled = os.getenv("VOLING_COMPUTE") == "1"
        self.command = ["ssh", "-F", "/etc/voling-compute/client", "voling-compute"]

    async def remote(self, op, data):
        if not self.enabled or not 0 < len(data) <= 2097152 or monotonic() < self.until:
            return None
        if self.probing:
            return None
        probe = bool(self.until)
        self.probing = probe
        started = monotonic()
        state = "cancelled"
        proc = None
        try:
            async with asyncio.timeout(self.rpc_timeout):
                proc = await asyncio.create_subprocess_exec(*self.command,
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.DEVNULL)
                raw, _ = await proc.communicate(op + data)
            result = raw[64:]
            if (proc.returncode or raw[:32] != sha256(op + data).digest()
                    or raw[32:64] != sha256(result).digest() or not result):
                raise ValueError
            if op == b"A" and (len(result) % 2 or len(result) > 1920000):
                raise ValueError
            if op == b"I" and not (result.startswith(b"\xff\xd8") and result.endswith(b"\xff\xd9")):
                raise ValueError
            self.failures = self.until = 0
            self.last_rtt_ms = round((monotonic() - started) * 1000, 1)
            self.ok_count += 1
            state = "recovered" if probe else "ok"
            return result
        except (TimeoutError, OSError, ValueError):
            self.failures += 1
            self.fail_count += 1
            state = "fallback"
            if probe or self.failures >= self.threshold:
                self.until = monotonic() + min(120, 5 * 2 ** min(5, max(0, self.failures-self.threshold)))
                state = "open"
            return None
        finally:
            if probe:
                self.probing = False
            log.info("compute status=%s ms=%.1f", state, (monotonic()-started)*1000)
            if proc and proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
                await proc.wait()

    async def decode(self, audio):
        try:
            async with self.audio.take("audio"):
                return await self.remote(b"A", audio)
        except ApiError:
            return None

    async def thumbnail(self, storage, path, user):
        async with self.image.take(user):
            cached = await asyncio.to_thread(storage.cached_thumbnail, path)
            if cached is not None:
                return cached
            # Keep one cold render local. Other cold requests can use the worker.
            if not self.local_image.locked():
                async with self.local_image:
                    return await asyncio.to_thread(storage.thumbnail, path)
            if self.enabled and monotonic() >= self.until and path.stat().st_size <= 2097152:
                result = await self.remote(b"I", await asyncio.to_thread(path.read_bytes))
                if result:
                    await asyncio.to_thread(storage.cache_thumbnail, path, result)
                    return result
            async with self.local_image:
                return await asyncio.to_thread(storage.thumbnail, path)


async def transcribe(app, owner, audio, filename):
    node = app.state.compute
    async with node.voice.take(owner, len(audio)):
        return await transcribe_admitted(app, audio, filename)


async def transcribe_admitted(app, audio, filename):
    node = app.state.compute
    token = decode_node.set(node if node.enabled and node.voice.active > 1 else None)
    try:
        return await app.state.asr_service.transcribe(audio, filename=filename)
    finally:
        decode_node.reset(token)


async def admit_comic(request, db):
    if not request.app.state.settings.ARQ_INLINE:
        return
    gate = request.app.state.compute.comic
    # Obtain the SQLite writer lock before counting, in the same transaction
    # as quota usage and insertion. The empty update does not change rows.
    await db.execute(update(Job).where(False).values(status="queued"))
    n = await db.scalar(select(func.count()).select_from(Job).where(
        Job.type == "comic", Job.status.in_(("queued", "running"))))
    if n >= gate.count + gate.maximum or gate.active + gate.waiting >= gate.count + gate.maximum:
        raise busy("comic")

