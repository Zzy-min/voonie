"""Read-only cross-border network baseline diagnostic for Voling.

Measures the Seoul <-> Beijing link that voling-compute actually uses:
TCP connect RTT and loss, SSH round-trip time, and 100KB / 1MB / 2MB
payload transfer times over the SSH channel, plus a bandwidth estimate.
Prints a JSON report to stdout. Never sends user data and never prints
credentials; SSH runs in BatchMode with the existing client config.

Configuration (environment):
  VOLING_NET_HOST        peer host for TCP probes      (required)
  VOLING_NET_PORT        peer TCP port                 (default 22)
  VOLING_NET_SSH_ALIAS   ssh host alias for SSH mode   (required in ssh mode;
                         must NOT be the voling-compute relay alias: that key
                         is forced-command (node.py relay) and intercepts any
                         remote command such as `true` or `cat > /dev/null`.
                         Use a dedicated diagnostics key with shell access.)
  VOLING_NET_SSH_CONFIG  ssh client config             (default /etc/voling-compute/client)
  VOLING_NET_SAMPLES     probes per measurement        (default 5)
  VOLING_NET_SIZES       comma-separated payload sizes (default 102400,1048576,2097152)
  VOLING_NET_MODE        ssh | tcp                     (default ssh; tcp needs no
                         ssh alias and works for local self-test)

Usage:
  python net_baseline.py                      # full baseline over SSH
  VOLING_NET_MODE=tcp VOLING_NET_HOST=127.0.0.1 VOLING_NET_PORT=9000 python net_baseline.py
"""
import json
import os
import socket
import statistics
import subprocess
import time

DEFAULT_SIZES = (100 * 1024, 1024 * 1024, 2 * 1024 * 1024)


def env(key, default):
    value = os.getenv(key)
    return value if value not in (None, "") else default


def run_command(argv, input_bytes=None, timeout=30):
    """Run a command, returning (returncode, seconds) or None on failure."""
    started = time.monotonic()
    try:
        result = subprocess.run(argv, input=input_bytes, capture_output=True,
                                timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return None
    return result.returncode, time.monotonic() - started


def summarize(samples):
    """samples: list of float milliseconds or None (failed probe)."""
    ok = [s for s in samples if s is not None]
    total = len(samples)
    if not ok:
        return {"samples": total, "ok": 0, "loss": 1.0 if total else 0.0,
                "rtt_ms": None}
    ordered = sorted(ok)
    p95 = ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))]
    return {
        "samples": total,
        "ok": len(ok),
        "loss": round(1 - len(ok) / total, 4) if total else 0.0,
        "rtt_ms": {
            "min": round(ordered[0], 2),
            "median": round(statistics.median(ordered), 2),
            "p95": round(p95, 2),
            "max": round(ordered[-1], 2),
        },
    }


def tcp_probe(host, port, samples=5, timeout=5):
    """TCP connect RTT in milliseconds; None per failed attempt."""
    results = []
    for _ in range(samples):
        started = time.monotonic()
        try:
            with socket.create_connection((host, port), timeout=timeout):
                results.append((time.monotonic() - started) * 1000)
        except OSError:
            results.append(None)
    return results


def ssh_probe(alias, config, samples=5, timeout=15, runner=run_command):
    """SSH round-trip time in milliseconds; None per failed attempt."""
    results = []
    for _ in range(samples):
        outcome = runner(["ssh", "-F", config, "-o", "BatchMode=yes",
                          "-o", f"ConnectTimeout={timeout}", alias, "true"],
                         timeout=timeout + 5)
        results.append(None if outcome is None or outcome[0] != 0
                       else outcome[1] * 1000)
    return results


def ssh_transfer(alias, config, size_bytes, timeout=60, runner=run_command, attempts=2):
    """Push a payload through the SSH channel to /dev/null. Returns seconds or None."""
    payload = b"\x5a" * size_bytes
    for attempt in range(attempts):
        outcome = runner(["ssh", "-F", config, "-o", "BatchMode=yes", alias,
                          "cat > /dev/null"], input_bytes=payload, timeout=timeout)
        if outcome is not None and outcome[0] == 0:
            return outcome[1]
        if attempt + 1 < attempts:
            time.sleep(0.2)
    return None


def tcp_transfer(host, port, size_bytes, timeout=60, attempts=2):
    """Push a payload over a raw TCP connection (local self-test mode).

    Returns elapsed seconds once the payload has been handed to the peer
    and the write side closed; the drain loop afterwards is best-effort
    (a reset from the peer closing early does not invalidate the push).
    Transient OSError (ephemeral port pressure etc.) is retried once.
    """
    payload = b"\x5a" * size_bytes
    for attempt in range(attempts):
        started = time.monotonic()
        try:
            with socket.create_connection((host, port), timeout=timeout) as connection:
                connection.settimeout(timeout)
                connection.sendall(payload)
                try:
                    connection.shutdown(socket.SHUT_WR)
                except OSError:
                    pass
                elapsed = time.monotonic() - started
                try:
                    while connection.recv(65536):
                        pass
                except OSError:
                    pass
                return elapsed
        except OSError:
            if attempt + 1 < attempts:
                time.sleep(0.2)
    return None


def measure(host, port, alias, config, samples, sizes, mode, runner=run_command):
    report = {"target": {"host": host, "port": port, "ssh_alias": alias, "mode": mode}}
    report["tcp"] = summarize(tcp_probe(host, port, samples=samples))
    if mode == "ssh":
        report["ssh"] = summarize(ssh_probe(alias, config, samples=samples, runner=runner))
        transfer = lambda size: ssh_transfer(alias, config, size, runner=runner)
    else:
        report["ssh"] = None
        transfer = lambda size: tcp_transfer(host, port, size)
    transfers = []
    for size in sizes:
        seconds = transfer(size)
        entry = {"size_bytes": size, "seconds": None, "mbps": None}
        if seconds is not None:
            # Loopback transfers can measure exactly 0.0 s; that is a valid
            # (instant) measurement, not a failure. Floor only for mbps math.
            entry["seconds"] = round(seconds, 3)
            entry["mbps"] = round(size * 8 / max(seconds, 1e-6) / 1e6, 3)
        transfers.append(entry)
    report["transfers"] = transfers
    best = [t["mbps"] for t in transfers if t["mbps"]]
    report["bandwidth_estimate_mbps"] = max(best) if best else None
    return report


def main():
    mode = env("VOLING_NET_MODE", "ssh")
    alias = os.getenv("VOLING_NET_SSH_ALIAS", "")
    config = env("VOLING_NET_SSH_CONFIG", "/etc/voling-compute/client")
    host = env("VOLING_NET_HOST", "")
    port = int(env("VOLING_NET_PORT", "22"))
    samples = max(1, int(env("VOLING_NET_SAMPLES", "5")))
    sizes = tuple(int(s) for s in env(
        "VOLING_NET_SIZES", ",".join(str(s) for s in DEFAULT_SIZES)).split(",") if s.strip())
    if not host:
        print(json.dumps({"error": "VOLING_NET_HOST is required "
                                    "(peer address for TCP probes)"}))
        return 2
    if mode == "ssh" and not alias:
        print(json.dumps({"error": "VOLING_NET_SSH_ALIAS is required in ssh mode; "
                                    "do not use the forced-command voling-compute "
                                    "relay alias (it intercepts remote commands)"}))
        return 2
    report = measure(host, port, alias, config, samples, sizes, mode)
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
