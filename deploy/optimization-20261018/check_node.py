"""Voling compute-node (Beijing) monitor.

One-shot script for the Huawei Cloud backup/compute node, intended to run
every 60 s from voling-node-monitor.timer. Checks the voling-compute
service, local resources, backup inbox freshness and optionally the SSH
channel back to the primary node. Delivers alerts through voling_alert
exactly like check_server.py. No secrets, paths or user data in alerts.

Configuration (environment):
  VOLING_NODE_NAME       node label in alerts (default voling-beijing)
  VOLING_NODE_BACKUP_DIR incoming backup directory (default /var/backups/voling-in;
                         set to the real intake path on this host at install time)
  VOLING_NODE_PEER_HOST  optional primary-node host for TCP connect RTT probes
  VOLING_NODE_PEER_PORT  peer TCP port (default 22; plain connect, no remote
                         command — the relay key is forced-command)
  VOLING_ALERT_WEBHOOK / VOLING_ALERT_FORMAT / VOLING_ALERT_SILENCE
  VOLING_MONITOR_STATE   state file (default /var/lib/voling-monitor/node-state.json)
  Threshold env vars: same names as check_server.py defaults().
"""
import json
import os
import subprocess
import time
from pathlib import Path

import voling_alert
from check_server import (CRITICAL, OK, WARNING, collect_local, defaults,
                          env, env_float, issue)


def service_active(unit="voling-compute.service"):
    try:
        result = subprocess.run(["systemctl", "is-active", "--quiet", unit],
                                capture_output=True, timeout=10)
        return result.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return None


def backup_inbox_age_hours(directory, now=None):
    now = time.time() if now is None else now
    try:
        files = [p for p in Path(directory).iterdir() if p.is_file()]
    except OSError:
        return None
    if not files:
        return None
    latest = max(p.stat().st_mtime for p in files)
    return round((now - latest) / 3600, 2)


def peer_tcp_rtt_ms(host, port, samples=3, timeout=5):
    """Best TCP connect RTT to the peer's SSH port, in milliseconds.

    Uses a plain TCP connect instead of executing a remote command: the
    voling-compute relay key is a forced-command key (node.py relay), so
    `ssh ... true` would measure the relay, not the network. TCP connect
    RTT is read-only and forced-command agnostic. Returns None if all
    samples fail.
    """
    import socket
    best = None
    for _ in range(samples):
        started = time.monotonic()
        try:
            with socket.create_connection((host, port), timeout=timeout):
                rtt = (time.monotonic() - started) * 1000
                best = rtt if best is None else min(best, rtt)
        except OSError:
            continue
    return round(best, 1) if best is not None else None


def evaluate_node(service, local, inbox_age, peer_rtt, cfg):
    issues = []
    if service is False:
        issues.append(issue("compute_service_inactive", CRITICAL))
    elif service is None:
        issues.append(issue("compute_service_unknown", WARNING))

    mem = local.get("mem_available_kib")
    if mem is not None:
        if mem < cfg["mem_crit_kib"]:
            issues.append(issue("mem_available_low", CRITICAL, mem))
        elif mem < cfg["mem_warn_kib"]:
            issues.append(issue("mem_available_low", WARNING, mem))
    swap = local.get("swap_used_ratio")
    if swap is not None:
        if swap >= cfg["swap_crit"]:
            issues.append(issue("swap_usage_high", CRITICAL, swap))
        elif swap >= cfg["swap_warn"]:
            issues.append(issue("swap_usage_high", WARNING, swap))
    disk = local.get("disk_free_ratio")
    if disk is not None:
        if disk < cfg["disk_crit"]:
            issues.append(issue("disk_free_low", CRITICAL, disk))
        elif disk < cfg["disk_warn"]:
            issues.append(issue("disk_free_low", WARNING, disk))

    if inbox_age is None:
        issues.append(issue("backup_inbox_stale", CRITICAL, "missing"))
    elif inbox_age >= cfg["backup_crit_hours"]:
        issues.append(issue("backup_inbox_stale", CRITICAL, inbox_age))
    elif inbox_age >= cfg["backup_warn_hours"]:
        issues.append(issue("backup_inbox_stale", WARNING, inbox_age))

    if peer_rtt is None:
        issues.append(issue("ssh_peer_unreachable", CRITICAL))
    elif peer_rtt >= cfg["ssh_rtt_warn_ms"] * 2:
        issues.append(issue("ssh_peer_rtt_high", CRITICAL, peer_rtt))
    elif peer_rtt >= cfg["ssh_rtt_warn_ms"]:
        issues.append(issue("ssh_peer_rtt_high", WARNING, peer_rtt))
    return issues


def main():
    os.umask(0o077)
    node = env("VOLING_NODE_NAME", "voling-beijing")
    backup_dir = env("VOLING_NODE_BACKUP_DIR", "/var/backups/voling-in")
    peer_host = os.getenv("VOLING_NODE_PEER_HOST", "")
    peer_port = int(env("VOLING_NODE_PEER_PORT", "22"))
    state_file = Path(env("VOLING_MONITOR_STATE",
                          "/var/lib/voling-monitor/node-state.json"))
    webhook = os.getenv("VOLING_ALERT_WEBHOOK", "")
    fmt = env("VOLING_ALERT_FORMAT", "generic")
    silence = int(env_float("VOLING_ALERT_SILENCE", voling_alert.DEFAULT_SILENCE_SECONDS))
    cfg = defaults()

    service = service_active()
    local = collect_local(str(Path(backup_dir) / "latest.tar.gz"))
    inbox_age = backup_inbox_age_hours(backup_dir)
    peer_rtt = peer_tcp_rtt_ms(peer_host, peer_port) if peer_host else None
    issues = evaluate_node(service, local, inbox_age, peer_rtt, cfg)
    if not peer_host:
        issues = [i for i in issues if i["name"] != "ssh_peer_unreachable"]
    level = voling_alert.overall_level(issues)

    state_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    previous = voling_alert.load_state(state_file)
    notifications, state = voling_alert.Dedup(silence).decide(previous, issues)

    previous_signature = sorted(
        (name, data.get("severity"))
        for name, data in (previous or {}).get("issues", {}).items())
    if previous is None or previous_signature != voling_alert.signature(issues):
        print(json.dumps({"event": "voling_node_monitor_state_changed",
                          "node": node, "level": level,
                          "issues": [i["name"] for i in issues]}), flush=True)

    # Deliver first, persist state only after every delivery succeeded
    # (same lost-alert protection as check_server.py).
    delivered_all = True
    for notification in notifications:
        text_level = (voling_alert.overall_level(notification["issues"])
                      if notification["kind"] == "alert" else OK)
        payload = voling_alert.build_payload(fmt, node, text_level, notification["issues"])
        delivered = voling_alert.post_json(webhook, payload) if webhook else False
        delivered_all = delivered_all and (delivered or not webhook)
        print(json.dumps({"event": "voling_node_monitor_alert",
                          "kind": notification["kind"], "delivered": delivered}),
              flush=True)
    if delivered_all:
        voling_alert.save_state(state_file, state)
    elif notifications:
        print(json.dumps({"event": "voling_node_monitor_state_not_advanced",
                          "reason": "delivery_failed"}), flush=True)
    return 0 if level == OK else (1 if level == WARNING else 2)


if __name__ == "__main__":
    raise SystemExit(main())
