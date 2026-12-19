from fastapi.testclient import TestClient

from voonie.backend.app.core.config import Settings
from voonie.backend.app.main import create_app
from voonie.backend.app.services.metrics import StatusWindow

TOKEN = "test-metrics-token-0123456789abcdef0123456789abcdef"


def make_settings(**overrides):
    values = {
        "DATABASE_URL": "sqlite+aiosqlite:///:memory:",
        "REDIS_URL": "redis://127.0.0.1:1/0",
        "ARQ_INLINE": True,
        "CORS_ORIGINS": ["http://localhost:3000"],
        "TESTING": True,
    }
    values.update(overrides)
    return Settings(**values)


def test_metrics_endpoint_hidden_without_token(monkeypatch):
    monkeypatch.delenv("VOLING_METRICS_TOKEN", raising=False)
    with TestClient(create_app(make_settings())) as client:
        assert client.get("/internal/metrics").status_code == 404
        assert client.get("/internal/metrics", headers={"X-Metrics-Token": TOKEN}).status_code == 404


def test_metrics_endpoint_rejects_wrong_token(monkeypatch):
    monkeypatch.setenv("VOLING_METRICS_TOKEN", TOKEN)
    with TestClient(create_app(make_settings())) as client:
        assert client.get("/internal/metrics").status_code == 404
        assert client.get(
            "/internal/metrics", headers={"X-Metrics-Token": "wrong-token"}
        ).status_code == 404


def test_metrics_endpoint_reports_counters_only(monkeypatch):
    monkeypatch.setenv("VOLING_METRICS_TOKEN", TOKEN)
    with TestClient(create_app(make_settings())) as client:
        client.get("/health")
        response = client.get("/internal/metrics", headers={"X-Metrics-Token": TOKEN})

    assert response.status_code == 200
    payload = response.json()
    assert set(payload) == {"gates", "compute", "providers", "http", "jobs", "voice_processing"}
    assert set(payload["gates"]) == {"voice", "comic", "audio", "image"}
    for gate in payload["gates"].values():
        assert set(gate) == {"active", "waiting", "capacity", "max_waiting", "full"}
    assert payload["compute"]["enabled"] is False
    assert payload["compute"]["breaker_open"] is False
    assert payload["http"]["total"] >= 1
    assert payload["http"]["5xx"] == 0
    assert payload["voice_processing"] == 0
    # No user content, paths or secrets may appear anywhere in the payload.
    def walk(value):
        if isinstance(value, dict):
            for item in value.values():
                yield from walk(item)
        elif isinstance(value, list):
            for item in value:
                yield from walk(item)
        elif isinstance(value, str):
            yield value
    for text in walk(payload):
        assert "/" not in text and "\\" not in text and "@" not in text
        assert "token" not in text.lower() and "secret" not in text.lower()


def test_status_window_sliding_and_ratios():
    window = StatusWindow(window=300)
    now = 1000.0
    for status in (200, 200, 503, 500, 404):
        window.record(status, now=now, busy=status == 503)
    window.record(200, now=now + 301)  # outside the window, prunes old events
    snapshot = window.snapshot(now=now + 301)
    assert snapshot["total"] == 1
    assert snapshot["5xx"] == 0
    assert snapshot["5xx_ratio"] == 0.0

    window = StatusWindow(window=300)
    for status in (200, 200, 503, 500):
        window.record(status, now=now, busy=status == 503)
    snapshot = window.snapshot(now=now)
    assert snapshot["total"] == 4
    assert snapshot["5xx"] == 2
    assert snapshot["503"] == 1
    assert snapshot["5xx_ratio"] == 0.5
    # Graceful 503 backpressure is split out from true server errors.
    assert snapshot["server_5xx"] == 1
    assert snapshot["server_error_ratio"] == 0.25
    assert snapshot["busy_503_ratio"] == 0.25


def test_status_window_pure_backpressure_is_not_a_server_error():
    window = StatusWindow(window=300)
    for _ in range(10):
        window.record(503, now=1000.0, busy=True)
    window.record(200, now=1000.0)
    snapshot = window.snapshot(now=1000.0)
    assert snapshot["5xx"] == 10
    assert snapshot["server_5xx"] == 0
    assert snapshot["server_error_ratio"] == 0.0
    assert snapshot["busy_503_ratio"] == round(10 / 11, 4)


def test_unclassified_503_is_a_server_error():
    window = StatusWindow()
    window.record(503)
    assert window.snapshot()["server_5xx"] == 1
    assert window.snapshot()["busy_503_ratio"] == 0


def test_status_window_cap():
    window = StatusWindow(window=300, cap=10)
    for index in range(25):
        window.record(200, now=1000.0 + index)
    assert window.snapshot(now=1024.0)["total"] == 10
