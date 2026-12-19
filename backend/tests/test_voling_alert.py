import json
import runpy
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

DEPLOY_DIR = Path(__file__).resolve().parents[2] / "deploy" / "optimization-20261018"
TOKEN = "metrics-token-0123456789abcdef0123456789abcdef"


def load_module(name):
    sys.path.insert(0, str(DEPLOY_DIR))
    try:
        return runpy.run_path(str(DEPLOY_DIR / name))
    finally:
        sys.path.remove(str(DEPLOY_DIR))


@pytest.fixture(scope="module")
def alert():
    return load_module("voling_alert.py")


@pytest.fixture(scope="module")
def server_module():
    return load_module("check_server.py")


@pytest.fixture(scope="module")
def node_module():
    return load_module("check_node.py")


def make_issues(*pairs):
    return [{"name": name, "severity": severity, "value": value}
            for name, severity, value in pairs]


# ---------- Dedup: state-change, silence, escalation, recovery ----------

def test_dedup_new_issue_alerts_once_then_silences(alert):
    dedup = alert["Dedup"](silence_seconds=100)
    issues = make_issues(("disk_free_low", "critical", 0.1))
    notifications, state = dedup.decide(None, issues, now=1000.0)
    assert [n["kind"] for n in notifications] == ["alert"]

    notifications, state = dedup.decide(state, issues, now=1050.0)
    assert notifications == []  # silenced within the window

    notifications, state = dedup.decide(state, issues, now=1101.0)
    assert [n["kind"] for n in notifications] == ["alert"]  # re-notified after silence


def test_dedup_escalation_bypasses_silence(alert):
    dedup = alert["Dedup"](silence_seconds=1000)
    notifications, state = dedup.decide(
        None, make_issues(("http_5xx_ratio", "warning", 0.03)), now=1000.0)
    assert [n["kind"] for n in notifications] == ["alert"]
    notifications, state = dedup.decide(
        state, make_issues(("http_5xx_ratio", "critical", 0.2)), now=1001.0)
    assert [n["kind"] for n in notifications] == ["alert"]
    assert notifications[0]["issues"][0]["severity"] == "critical"


def test_dedup_recovery_after_clear(alert):
    dedup = alert["Dedup"](silence_seconds=1000)
    _, state = dedup.decide(None, make_issues(("mem_available_low", "warning", 100)), now=1.0)
    notifications, state = dedup.decide(state, [], now=2.0)
    assert [n["kind"] for n in notifications] == ["recovery"]
    assert notifications[0]["issues"][0]["name"] == "mem_available_low"
    notifications, _ = dedup.decide(state, [], now=3.0)
    assert notifications == []  # no repeated recovery


def test_state_roundtrip(alert, tmp_path):
    path = tmp_path / "state.json"
    alert["save_state"](path, {"issues": {"a": {"severity": "warning", "notified_at": 5}}})
    assert alert["load_state"](path)["issues"]["a"]["notified_at"] == 5
    assert alert["load_state"](tmp_path / "missing.json") is None


# ---------- Payload formats ----------

def test_payload_formats(alert):
    issues = make_issues(("queue_voice_full", "critical", 9))
    feishu = alert["build_payload"]("feishu", "voling-seoul", "critical", issues)
    assert feishu["msg_type"] == "text"
    assert "queue_voice_full" in feishu["content"]["text"]
    wecom = alert["build_payload"]("wecom", "voling-seoul", "critical", issues)
    assert wecom["msgtype"] == "text"
    assert "queue_voice_full" in wecom["text"]["content"]
    generic = alert["build_payload"]("generic", "voling-seoul", "critical", issues)
    assert generic["severity"] == "critical"
    assert generic["issues"][0]["name"] == "queue_voice_full"


def test_alert_text_never_contains_secrets(alert):
    issues = [{"name": "http_5xx_ratio", "severity": "warning", "value": 0.05}]
    for fmt in ("generic", "feishu", "wecom"):
        payload = alert["build_payload"](fmt, "voling-seoul", "warning", issues)
        serialized = json.dumps(payload)
        assert TOKEN not in serialized
        assert "X-Metrics-Token" not in serialized
        assert "/home" not in serialized and "/var" not in serialized


# ---------- post_json against a simulated receiver ----------

class Receiver(BaseHTTPRequestHandler):
    received = []

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        Receiver.received.append(json.loads(self.rfile.read(length)))
        self.send_response(200)
        self.end_headers()

    def log_message(self, *args):
        pass


@pytest.fixture()
def receiver():
    Receiver.received = []
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Receiver)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}/hook"
    httpd.shutdown()


def test_post_json_delivers_to_simulated_receiver(alert, receiver):
    payload = alert["build_payload"]("generic", "voling-seoul", "warning",
                                     make_issues(("swap_usage_high", "warning", 0.6)))
    assert alert["post_json"](receiver, payload) is True
    assert Receiver.received[0]["issues"][0]["name"] == "swap_usage_high"


@pytest.mark.parametrize("fmt,body,ok", [
    ("feishu", '{"code":0}', True), ("feishu", '{"StatusCode":0}', True),
    ("feishu", '{"code":0,"StatusCode":1}', False), ("feishu", "{}", False),
    ("wecom", '{"errcode":0}', True), ("wecom", '{"errcode":400}', False),
    ("wecom", '{"errcode":false}', False), ("wecom", "invalid", False),
])
def test_webhook_acknowledgement(alert, fmt, body, ok):
    import io
    response = io.BytesIO(body.encode())
    response.status = 200
    payload = alert["build_payload"](fmt, "test", "ok", [])
    assert alert["post_json"]("http://localhost", payload, opener=lambda *a, **kw: response) is ok


def test_post_json_failure_does_not_raise(alert):
    assert alert["post_json"]("http://127.0.0.1:1/hook", {"a": 1}, timeout=1) is False


# ---------- check_server.evaluate ----------

def base_metrics(**overrides):
    metrics = {
        "gates": {name: {"active": 0, "waiting": 0, "capacity": 3, "max_waiting": 6,
                         "full": False}
                  for name in ("voice", "comic", "audio", "image")},
        "compute": {"enabled": True, "breaker_open": False, "consecutive_failures": 0,
                    "failure_threshold": 3, "last_rtt_ms": 120.0,
                    "ok_count": 10, "fail_count": 0},
        "providers": {name: {"open": False, "errors_1min": 0, "capacity": 8}
                      for name in ("dashscope", "ark")},
        "http": {"window_seconds": 300, "total": 100, "5xx": 0, "503": 0,
                 "server_5xx": 0, "5xx_ratio": 0.0,
                 "server_error_ratio": 0.0, "busy_503_ratio": 0.0},
        "jobs": {"comic:queued": 0, "comic:running": 1},
        "voice_processing": 0,
    }
    metrics.update(overrides)
    return metrics


def healthy_local(**overrides):
    local = {"mem_available_kib": 700 * 1024, "swap_used_ratio": 0.1,
             "disk_free_ratio": 0.5, "backup_age_hours": 2.0}
    local.update(overrides)
    return local


def test_evaluate_all_clear(server_module):
    cfg = server_module["defaults"]()
    assert server_module["evaluate"](True, base_metrics(), healthy_local(), cfg) == []


def test_evaluate_http_5xx_thresholds(server_module):
    cfg = server_module["defaults"]()
    metrics = base_metrics(http={"total": 100, "5xx": 3, "503": 1, "server_5xx": 2,
                                 "5xx_ratio": 0.03, "server_error_ratio": 0.02,
                                 "busy_503_ratio": 0.01})
    issues = server_module["evaluate"](True, metrics, healthy_local(), cfg)
    assert [(i["name"], i["severity"]) for i in issues] == [
        ("http_server_error_ratio", "warning")]
    metrics = base_metrics(http={"total": 100, "5xx": 15, "503": 2, "server_5xx": 13,
                                 "5xx_ratio": 0.15, "server_error_ratio": 0.13,
                                 "busy_503_ratio": 0.02})
    issues = server_module["evaluate"](True, metrics, healthy_local(), cfg)
    assert [(i["name"], i["severity"]) for i in issues] == [
        ("http_server_error_ratio", "critical")]


def test_evaluate_graceful_backpressure_is_not_a_server_error(server_module):
    """Mass graceful 503 (Retry-After) must not page as a 5xx incident."""
    cfg = server_module["defaults"]()
    metrics = base_metrics(http={"total": 100, "5xx": 40, "503": 40, "server_5xx": 0,
                                 "5xx_ratio": 0.40, "server_error_ratio": 0.0,
                                 "busy_503_ratio": 0.40})
    issues = server_module["evaluate"](True, metrics, healthy_local(), cfg)
    names = {i["name"]: i["severity"] for i in issues}
    assert "http_server_error_ratio" not in names
    assert names["http_busy_503_ratio"] == "warning"  # 0.40 >= warn 0.30, < crit 0.60


def test_evaluate_extreme_backpressure_pages(server_module):
    cfg = server_module["defaults"]()
    metrics = base_metrics(http={"total": 100, "5xx": 70, "503": 70, "server_5xx": 0,
                                 "5xx_ratio": 0.70, "server_error_ratio": 0.0,
                                 "busy_503_ratio": 0.70})
    issues = server_module["evaluate"](True, metrics, healthy_local(), cfg)
    names = {i["name"]: i["severity"] for i in issues}
    assert names["http_busy_503_ratio"] == "critical"
    assert "http_server_error_ratio" not in names


def test_evaluate_low_traffic_does_not_alert_on_ratio(server_module):
    cfg = server_module["defaults"]()
    metrics = base_metrics(http={"total": 3, "5xx": 1, "503": 0, "server_5xx": 1,
                                 "5xx_ratio": 0.33, "server_error_ratio": 0.33,
                                 "busy_503_ratio": 0.0})
    assert server_module["evaluate"](True, metrics, healthy_local(), cfg) == []


def test_evaluate_queue_full_and_pressure(server_module):
    cfg = server_module["defaults"]()
    gates = base_metrics()["gates"]
    gates["voice"] = {"active": 3, "waiting": 6, "capacity": 3, "max_waiting": 6, "full": True}
    issues = server_module["evaluate"](True, base_metrics(gates=gates), healthy_local(), cfg)
    assert [i["name"] for i in issues] == ["queue_voice_full"]
    gates["voice"] = {"active": 3, "waiting": 5, "capacity": 3, "max_waiting": 6, "full": False}
    issues = server_module["evaluate"](True, base_metrics(gates=gates), healthy_local(), cfg)
    assert [i["name"] for i in issues] == ["queue_voice_pressure"]


def test_evaluate_breaker_provider_and_backlog(server_module):
    cfg = server_module["defaults"]()
    metrics = base_metrics(
        compute={"enabled": True, "breaker_open": True, "consecutive_failures": 3,
                 "failure_threshold": 3, "last_rtt_ms": None, "ok_count": 0, "fail_count": 3},
        providers={"dashscope": {"open": True, "errors_1min": 9, "capacity": 12}},
        jobs={"comic:queued": 12},
        voice_processing=9,
    )
    names = {i["name"]: i["severity"] for i in
             server_module["evaluate"](True, metrics, healthy_local(), cfg)}
    assert names["ssh_breaker_open"] == "critical"
    assert names["provider_dashscope_open"] == "critical"
    assert names["job_queue_backlog"] == "warning"
    assert names["voice_processing_high"] == "critical"


def test_evaluate_metrics_unreachable_but_healthy(server_module):
    cfg = server_module["defaults"]()
    issues = server_module["evaluate"](True, None, healthy_local(), cfg)
    assert [i["name"] for i in issues] == ["metrics_unreachable"]
    issues = server_module["evaluate"](False, None, healthy_local(), cfg)
    assert [i["name"] for i in issues] == ["health_not_ready"]


def test_evaluate_local_resource_thresholds(server_module):
    cfg = server_module["defaults"]()
    issues = server_module["evaluate"](True, base_metrics(), healthy_local(
        mem_available_kib=100 * 1024, swap_used_ratio=0.95,
        disk_free_ratio=0.10, backup_age_hours=40.0), cfg)
    names = {i["name"]: i["severity"] for i in issues}
    assert names["mem_available_low"] == "critical"
    assert names["swap_usage_high"] == "critical"
    assert names["disk_free_low"] == "critical"
    assert names["backup_stale"] == "critical"
    issues = server_module["evaluate"](True, base_metrics(), healthy_local(
        backup_age_hours=None), cfg)
    assert [i["name"] for i in issues] == ["backup_stale"]


# ---------- check_server.main end-to-end with simulated endpoints ----------

class FakeVoling(BaseHTTPRequestHandler):
    hooks = []
    metrics_payload = None
    healthy = True

    def do_GET(self):
        if self.path == "/health/ready":
            body = {"status": "ready"} if FakeVoling.healthy else {"status": "not_ready"}
            self._reply(200 if FakeVoling.healthy else 503, body)
        elif self.path == "/internal/metrics":
            if self.headers.get("X-Metrics-Token") != TOKEN:
                self._reply(404, {"detail": "not found"})
            else:
                self._reply(200, FakeVoling.metrics_payload)
        else:
            self._reply(404, {})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        FakeVoling.hooks.append(json.loads(self.rfile.read(length)))
        self._reply(200, {"ok": True})

    def _reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


@pytest.fixture()
def fake_voling(receiver):
    FakeVoling.hooks = Receiver.received
    FakeVoling.metrics_payload = base_metrics()
    FakeVoling.healthy = True
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), FakeVoling)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()


def run_check_server(monkeypatch, tmp_path, base_url, hook_url, backup_file):
    monkeypatch.setenv("VOLING_HEALTH_URL", f"{base_url}/health/ready")
    monkeypatch.setenv("VOLING_METRICS_URL", f"{base_url}/internal/metrics")
    monkeypatch.setenv("VOLING_METRICS_TOKEN", TOKEN)
    monkeypatch.setenv("VOLING_ALERT_WEBHOOK", hook_url)
    monkeypatch.setenv("VOLING_ALERT_FORMAT", "generic")
    monkeypatch.setenv("VOLING_MONITOR_STATE", str(tmp_path / "state.json"))
    monkeypatch.setenv("VOLING_BACKUP_FILE", str(backup_file))
    monkeypatch.setenv("VOLING_NODE_NAME", "voling-test")
    module = load_module("check_server.py")
    return module["main"]()


def test_check_server_main_alerts_and_recovers(monkeypatch, tmp_path, fake_voling, receiver):
    backup = tmp_path / "latest.tar.gz"
    backup.write_bytes(b"backup")
    import os
    now = __import__("time").time()
    os.utime(backup, (now, now))

    # All clear: no alert delivered.
    assert run_check_server(monkeypatch, tmp_path, fake_voling, receiver, backup) == 0
    assert Receiver.received == []

    # Breaker opens: critical alert delivered to the simulated receiver.
    FakeVoling.metrics_payload = base_metrics(
        compute={"enabled": True, "breaker_open": True, "consecutive_failures": 3,
                 "failure_threshold": 3, "last_rtt_ms": None, "ok_count": 0, "fail_count": 3})
    assert run_check_server(monkeypatch, tmp_path, fake_voling, receiver, backup) == 2
    assert len(Receiver.received) == 1
    alert_payload = Receiver.received[0]
    assert alert_payload["severity"] == "critical"
    assert [i["name"] for i in alert_payload["issues"]] == ["ssh_breaker_open"]
    assert TOKEN not in json.dumps(alert_payload)

    # Same state again: silenced, no duplicate alert.
    assert run_check_server(monkeypatch, tmp_path, fake_voling, receiver, backup) == 2
    assert len(Receiver.received) == 1

    # Recovery: breaker closes, recovery notification delivered.
    FakeVoling.metrics_payload = base_metrics()
    assert run_check_server(monkeypatch, tmp_path, fake_voling, receiver, backup) == 0
    assert len(Receiver.received) == 2
    assert Receiver.received[1]["severity"] == "ok"
    assert Receiver.received[1]["issues"][0]["name"] == "ssh_breaker_open"


def test_check_server_failed_delivery_is_not_silenced(monkeypatch, tmp_path, fake_voling, capsys):
    """A failed webhook must not advance notified_at: the next round retries."""
    backup = tmp_path / "latest.tar.gz"
    backup.write_bytes(b"backup")
    monkeypatch.setenv("VOLING_HEALTH_URL", f"{fake_voling}/health/ready")
    monkeypatch.setenv("VOLING_METRICS_URL", f"{fake_voling}/internal/metrics")
    monkeypatch.setenv("VOLING_METRICS_TOKEN", TOKEN)
    # Webhook points at a closed port: every delivery fails.
    monkeypatch.setenv("VOLING_ALERT_WEBHOOK", "http://127.0.0.1:1/hook")
    monkeypatch.setenv("VOLING_MONITOR_STATE", str(tmp_path / "state.json"))
    monkeypatch.setenv("VOLING_BACKUP_FILE", str(backup))
    FakeVoling.metrics_payload = base_metrics(
        compute={"enabled": True, "breaker_open": True, "consecutive_failures": 3,
                 "failure_threshold": 3, "last_rtt_ms": None, "ok_count": 0, "fail_count": 3})
    module = load_module("check_server.py")

    assert module["main"]() == 2
    first = capsys.readouterr().out
    assert '"delivered": false' in first
    assert "voling_monitor_state_not_advanced" in first

    # Second round with the same issue: still alerting (not silenced), because
    # the failed delivery never advanced the state.
    assert module["main"]() == 2
    second = capsys.readouterr().out
    assert '"delivered": false' in second
    assert "voling_monitor_alert" in second

    # State file must not record the issue as notified: with every delivery
    # failing, the state is never advanced (file may not exist at all).
    state_file = tmp_path / "state.json"
    if state_file.exists():
        import json as _json
        state = _json.loads(state_file.read_text(encoding="utf-8"))
        assert state.get("issues", {}) == {}


def test_check_server_main_without_webhook_still_reports(monkeypatch, tmp_path, fake_voling, capsys):
    backup = tmp_path / "latest.tar.gz"
    backup.write_bytes(b"backup")
    monkeypatch.delenv("VOLING_ALERT_WEBHOOK", raising=False)
    monkeypatch.setenv("VOLING_HEALTH_URL", f"{fake_voling}/health/ready")
    monkeypatch.setenv("VOLING_METRICS_URL", f"{fake_voling}/internal/metrics")
    monkeypatch.setenv("VOLING_METRICS_TOKEN", TOKEN)
    monkeypatch.setenv("VOLING_MONITOR_STATE", str(tmp_path / "state.json"))
    monkeypatch.setenv("VOLING_BACKUP_FILE", str(backup))
    FakeVoling.healthy = False
    module = load_module("check_server.py")
    assert module["main"]() == 2
    out = capsys.readouterr().out
    assert "voling_monitor_state_changed" in out
    assert "health_not_ready" in out


# ---------- check_node.evaluate_node ----------

def test_evaluate_node_thresholds(node_module):
    cfg = node_module["defaults"]()
    local = healthy_local()
    assert node_module["evaluate_node"](True, local, 1.0, 150.0, cfg) == []

    issues = node_module["evaluate_node"](False, local, 40.0, None, cfg)
    names = {i["name"]: i["severity"] for i in issues}
    assert names["compute_service_inactive"] == "critical"
    assert names["backup_inbox_stale"] == "critical"
    assert names["ssh_peer_unreachable"] == "critical"

    issues = node_module["evaluate_node"](True, local, 31.0, 5000.0, cfg)
    names = {i["name"]: i["severity"] for i in issues}
    assert names["backup_inbox_stale"] == "warning"
    assert names["ssh_peer_rtt_high"] == "warning"


def test_backup_inbox_age(node_module, tmp_path):
    import os
    import time
    (tmp_path / "a.tar.gz").write_bytes(b"x")
    now = time.time()
    os.utime(tmp_path / "a.tar.gz", (now - 3600, now - 3600))
    age = node_module["backup_inbox_age_hours"](str(tmp_path), now=now)
    assert 0.9 < age < 1.1
    assert node_module["backup_inbox_age_hours"](str(tmp_path / "empty"), now=now) is None
