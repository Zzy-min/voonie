"""Process-local operational metrics for the internal metrics endpoint.

Only counters, ratios and state flags leave this module. No user content,
file paths, tokens or credentials are ever included.
"""
import time
from collections import deque
from threading import Lock

from sqlalchemy import func, select

from voonie.backend.app.db.models import DiaryEntry, Job

WINDOW_SECONDS = 300
MAX_EVENTS = 200_000


class StatusWindow:
    """Sliding window of HTTP response statuses (process-local, thread-safe)."""

    def __init__(self, window=WINDOW_SECONDS, cap=MAX_EVENTS):
        self.window = window
        self.cap = cap
        self.events = deque()
        self.lock = Lock()

    def record(self, status, now=None, *, busy=False):
        now = time.monotonic() if now is None else now
        with self.lock:
            self.events.append((now, status, busy and status == 503))
            self._prune(now)

    def _prune(self, now):
        cutoff = now - self.window
        while self.events and self.events[0][0] <= cutoff:
            self.events.popleft()
        while len(self.events) > self.cap:
            self.events.popleft()

    def snapshot(self, now=None):
        now = time.monotonic() if now is None else now
        with self.lock:
            self._prune(now)
            total = len(self.events)
            server_errors = sum(1 for _, status, _ in self.events if status >= 500)
            busy = sum(1 for _, _, flag in self.events if flag)
            unavailable = sum(1 for _, status, _ in self.events if status == 503)
        true_errors = server_errors - busy
        return {
            "window_seconds": self.window,
            "total": total,
            "5xx": server_errors,
            "503": unavailable,
            # Graceful 503 backpressure (Retry-After) is not a crash: real
            # server errors and busy ratio are reported separately so normal
            # load shedding never pages as a 5xx incident.
            "server_5xx": true_errors,
            "5xx_ratio": round(server_errors / total, 4) if total else 0.0,
            "server_error_ratio": round(true_errors / total, 4) if total else 0.0,
            "busy_503_ratio": round(busy / total, 4) if total else 0.0,
        }


def gate_snapshot(compute):
    gates = {}
    for name in ("voice", "comic", "audio", "image"):
        gate = getattr(compute, name, None)
        if gate is None:
            continue
        gates[name] = {
            "active": gate.active,
            "waiting": gate.waiting,
            "capacity": gate.count,
            "max_waiting": gate.maximum,
            "full": gate.active >= gate.count and gate.waiting >= gate.maximum,
        }
    return gates


def compute_snapshot(compute):
    now = time.monotonic()
    return {
        "enabled": compute.enabled,
        "breaker_open": now < compute.until,
        "consecutive_failures": compute.failures,
        "failure_threshold": compute.threshold,
        "last_rtt_ms": compute.last_rtt_ms,
        "ok_count": compute.ok_count,
        "fail_count": compute.fail_count,
    }


def provider_snapshot():
    from voonie.backend.app.providers.guard import circuits

    now = time.monotonic()
    providers = {}
    for name, circuit in circuits.items():
        with circuit.lock:
            errors = sum(1 for stamp in circuit.errors if stamp > now - 60)
            providers[name] = {
                "open": circuit.until > now,
                "errors_1min": errors,
                "capacity": circuit.capacity,
            }
    return providers


async def collect(app):
    state = app.state
    compute = state.compute
    async with state.db_session_factory() as db:
        rows = (await db.execute(
            select(Job.type, Job.status, func.count()).group_by(Job.type, Job.status)
        )).all()
        voice_processing = await db.scalar(
            select(func.count()).select_from(DiaryEntry).where(
                DiaryEntry.status == "processing",
                DiaryEntry.audio_key.like("voice_%"),
            )
        )
    jobs = {}
    for job_type, status, count in rows:
        key = f"{job_type}:{status}"
        jobs[key] = jobs.get(key, 0) + int(count)
    return {
        "gates": gate_snapshot(compute),
        "compute": compute_snapshot(compute),
        "providers": provider_snapshot(),
        "http": state.status_window.snapshot(),
        "jobs": jobs,
        "voice_processing": int(voice_processing or 0),
    }
