import json
import runpy
import socket
import sys
import threading
from pathlib import Path

import pytest

DEPLOY_DIR = Path(__file__).resolve().parents[2] / "deploy" / "optimization-20261018"


def load_module(name):
    sys.path.insert(0, str(DEPLOY_DIR))
    try:
        return runpy.run_path(str(DEPLOY_DIR / name))
    finally:
        sys.path.remove(str(DEPLOY_DIR))


@pytest.fixture(scope="module")
def net():
    return load_module("net_baseline.py")


def test_summarize_stats(net):
    summary = net["summarize"]([10.0, 20.0, 30.0, 40.0, None])
    assert summary["samples"] == 5
    assert summary["ok"] == 4
    assert summary["loss"] == 0.2
    assert summary["rtt_ms"]["min"] == 10.0
    assert summary["rtt_ms"]["median"] == 25.0
    assert summary["rtt_ms"]["max"] == 40.0


def test_summarize_all_failed(net):
    summary = net["summarize"]([None, None])
    assert summary["loss"] == 1.0
    assert summary["rtt_ms"] is None


class DrainServer:
    """Accepts connections, drains until EOF, closes. Local self-test peer."""

    def __init__(self):
        self.sock = socket.socket()
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        self.port = self.sock.getsockname()[1]
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _serve(self):
        import time
        while True:
            try:
                connection, _ = self.sock.accept()
            except OSError:
                if self.sock.fileno() < 0:
                    return  # socket closed by close()
                # Transient accept error (Windows raises WSAECONNRESET when a
                # queued connection is aborted before accept). Keep serving.
                time.sleep(0.01)
                continue
            threading.Thread(target=self._drain, args=(connection,), daemon=True).start()

    @staticmethod
    def _drain(connection):
        with connection:
            try:
                while connection.recv(65536):
                    pass
            except OSError:
                pass

    def close(self):
        self.sock.close()


@pytest.fixture()
def drain_server():
    server = DrainServer()
    yield server
    server.close()


def test_tcp_probe_local(net, drain_server):
    samples = net["tcp_probe"]("127.0.0.1", drain_server.port, samples=3)
    assert all(sample is not None and sample >= 0 for sample in samples)
    summary = net["summarize"](samples)
    assert summary["loss"] == 0.0


def test_tcp_probe_closed_port(net):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        closed_port = probe.getsockname()[1]
    samples = net["tcp_probe"]("127.0.0.1", closed_port, samples=2, timeout=1)
    assert samples == [None, None]


def test_ssh_probe_with_fake_runner(net):
    calls = []

    def runner(argv, input_bytes=None, timeout=30):
        calls.append(argv)
        return (0, 0.25) if len(calls) < 3 else (255, 0.1)

    samples = net["ssh_probe"]("voling-compute", "/etc/voling-compute/client",
                               samples=4, runner=runner)
    assert samples[:2] == [250.0, 250.0]
    assert samples[2:] == [None, None]
    assert "BatchMode=yes" in calls[0]
    summary = net["summarize"](samples)
    assert summary["loss"] == 0.5


def test_ssh_transfer_with_fake_runner(net):
    def ok_runner(argv, input_bytes=None, timeout=30):
        assert input_bytes == b"\x5a" * 1024
        assert argv[-1] == "cat > /dev/null"
        return (0, 0.5)

    assert net["ssh_transfer"]("alias", "config", 1024, runner=ok_runner) == 0.5

    def fail_runner(argv, input_bytes=None, timeout=30):
        return None

    assert net["ssh_transfer"]("alias", "config", 1024, runner=fail_runner) is None


def test_measure_tcp_mode_end_to_end(net, drain_server):
    report = net["measure"]("127.0.0.1", drain_server.port, "unused", "unused",
                            samples=3, sizes=(64 * 1024, 256 * 1024), mode="tcp")
    assert report["target"]["mode"] == "tcp"
    assert report["tcp"]["loss"] == 0.0, report
    assert report["ssh"] is None
    assert len(report["transfers"]) == 2
    for entry in report["transfers"]:
        assert entry["seconds"] is not None and entry["seconds"] >= 0, report
        assert entry["mbps"] is not None and entry["mbps"] > 0, report
    assert report["bandwidth_estimate_mbps"] > 0, report


def test_measure_treats_instant_transfer_as_valid(net, drain_server, monkeypatch):
    """A 0.0 s loopback measurement is valid, not a failure (regression).

    runpy.run_path returns a copy of the module globals, so the patch must
    target the function's real __globals__ where the lambda looks up names.
    """
    def instant(host, port, size, timeout=60, attempts=2):
        return 0.0

    monkeypatch.setitem(net["measure"].__globals__, "tcp_transfer", instant)
    report = net["measure"]("127.0.0.1", drain_server.port, "u", "u",
                            samples=1, sizes=(1024,), mode="tcp")
    entry = report["transfers"][0]
    assert entry["seconds"] == 0.0
    assert entry["mbps"] is not None and entry["mbps"] > 0
    assert report["bandwidth_estimate_mbps"] > 0


def test_main_tcp_mode(net, drain_server, monkeypatch, capsys):
    monkeypatch.setenv("VOLING_NET_MODE", "tcp")
    monkeypatch.setenv("VOLING_NET_HOST", "127.0.0.1")
    monkeypatch.setenv("VOLING_NET_PORT", str(drain_server.port))
    monkeypatch.setenv("VOLING_NET_SAMPLES", "2")
    monkeypatch.setenv("VOLING_NET_SIZES", "65536")
    assert net["main"]() == 0
    report = json.loads(capsys.readouterr().out)
    assert report["target"]["host"] == "127.0.0.1"
    assert report["transfers"][0]["size_bytes"] == 65536


def test_main_requires_host(net, monkeypatch, capsys):
    monkeypatch.delenv("VOLING_NET_HOST", raising=False)
    assert net["main"]() == 2
    assert "VOLING_NET_HOST" in capsys.readouterr().out


def test_main_ssh_mode_requires_dedicated_alias(net, monkeypatch, capsys):
    """ssh mode must not silently default to the forced-command relay alias."""
    monkeypatch.setenv("VOLING_NET_HOST", "127.0.0.1")
    monkeypatch.setenv("VOLING_NET_MODE", "ssh")
    monkeypatch.delenv("VOLING_NET_SSH_ALIAS", raising=False)
    assert net["main"]() == 2
    out = capsys.readouterr().out
    assert "VOLING_NET_SSH_ALIAS" in out
    assert "forced-command" in out
