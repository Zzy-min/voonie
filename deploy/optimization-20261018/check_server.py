"""Voling primary-node monitor: health, queues, breakers, resources, backup.

One-shot script intended to run every 60 s from a systemd timer (see
voling-monitor.service/.timer beside this file). Prints state-change events
as JSON lines for journald and optionally delivers webhook alerts through
voling_alert (Feishu / WeCom / generic). Alert content never includes
secrets, paths or user data.

Configuration (environment):
  VOLING_HEALTH_URL      default http://172.17.0.1:18390/health/ready
                         (direct to the backend; the public Caddy only proxies
                         /health* /api/* /media/*, everything else is the SPA)
  VOLING_METRICS_URL     default http://172.17.0.1:18390/internal/metrics
                         (never expose /internal/metrics through public Caddy)
  VOLING_METRICS_TOKEN   token for the internal metrics endpoint
  VOLING_ALERT_WEBHOOK   webhook URL; empty disables delivery
  VOLING_ALERT_FORMAT    generic | feishu | wecom   (default generic)
  VOLING_ALERT_SILENCE   re-notify silence seconds   (default 1800)
  VOLING_MONITOR_STATE   state file   (default /var/lib/voling-monitor/state.json)
  VOLING_BACKUP_FILE     backup archive (default /var/backups/voling/latest.tar.gz)
  VOLING_NODE_NAME       node label in alerts (default voling-seoul)
"""
import json
import os
import time
import urllib.request
from pathlib import Path

import voling_alert

OK, WARNING, CRITICAL = voling_alert.OK, voling_alert.WARNING, voling_alert.CRITICAL


def env(key, default):
    value = os.getenv(key)
    return value if value not in (None, "") else default


def env_float(key, default):
    try:
        return float(os.getenv(key, default))
    except ValueError:
        return float(default)


def fetch_json(url, token=None, timeout=10):
    headers = {"Accept": "application/json"}
    if token:
        headers["X-Metrics-Token"] = token
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except Exception:
        return None, None


def collect_local(backup_file, now=None):
    now = time.time() if now is None else now
    local = {}
    try:
        memory = {line.split(":")[0]: int(line.split()[1])
                  for line in Path("/proc/meminfo").read_text().splitlines()}
        local["mem_available_kib"] = memory.get("MemAvailable", 0)
        total = memory.get("SwapTotal", 0)
        free = memory.get("SwapFree", 0)
        local["swap_used_ratio"] = round((total - free) / total, 4) if total else 0.0
    except OSError:
        local["mem_available_kib"] = None
        local["swap_used_ratio"] = None
    try:
        disk = os.statvfs("/")
        local["disk_free_ratio"] = round(disk.f_bavail / disk.f_blocks, 4)
    except (OSError, AttributeError):
        local["disk_free_ratio"] = None
    try:
        latest = Path(backup_file)
        local["backup_age_hours"] = round(
            (now - latest.stat().st_mtime) / 3600, 2) if latest.exists() else None
    except OSError:
        local["backup_age_hours"] = None
    return local


def defaults():
    """Threshold configuration; every value can be overridden by env."""
    return {
        "http_5xx_warn": env_float("VOLING_T_5XX_WARN", 0.02),
        "http_5xx_crit": env_float("VOLING_T_5XX_CRIT", 0.10),
        "http_503_warn": env_float("VOLING_T_503_WARN", 0.30),
        "http_503_crit": env_float("VOLING_T_503_CRIT", 0.60),
        "queue_warn": env_float("VOLING_T_QUEUE_WARN", 0.8),
        "voice_processing_warn": int(env_float("VOLING_T_VOICE_WARN", 7)),
        "voice_processing_crit": int(env_float("VOLING_T_VOICE_CRIT", 9)),
        "job_backlog_warn": int(env_float("VOLING_T_JOBS_WARN", 10)),
        "job_backlog_crit": int(env_float("VOLING_T_JOBS_CRIT", 14)),
        "ssh_rtt_warn_ms": env_float("VOLING_T_SSH_RTT_WARN", 4000),
        "provider_errors_warn": int(env_float("VOLING_T_PROVIDER_ERRORS", 6)),
        "mem_warn_kib": int(env_float("VOLING_T_MEM_WARN_KIB", 300 * 1024)),
        "mem_crit_kib": int(env_float("VOLING_T_MEM_CRIT_KIB", 150 * 1024)),
        "swap_warn": env_float("VOLING_T_SWAP_WARN", 0.5),
        "swap_crit": env_float("VOLING_T_SWAP_CRIT", 0.9),
        "disk_warn": env_float("VOLING_T_DISK_WARN", 0.20),
        "disk_crit": env_float("VOLING_T_DISK_CRIT", 0.15),
        "backup_warn_hours": env_float("VOLING_T_BACKUP_WARN_H", 30),
        "backup_crit_hours": env_float("VOLING_T_BACKUP_CRIT_H", 36),
    }


def issue(name, severity, value=None):
    return {"name": name, "severity": severity, "value": value}


def evaluate(healthy, metrics, local, cfg):
    """Turn collected inputs into a list of issues (empty means all clear)."""
    issues = []
    if not healthy:
        issues.append(issue("health_not_ready", CRITICAL))

    if metrics is None:
        if healthy:
            issues.append(issue("metrics_unreachable", WARNING))
    else:
        http = metrics.get("http") or {}
        total = http.get("total") or 0
        if total >= 20:
            # True crashes only (500/502/504...): graceful 503 backpressure
            # with Retry-After is reported separately as busy ratio.
            ratio = http.get("server_error_ratio") or 0.0
            if ratio >= cfg["http_5xx_crit"]:
                issues.append(issue("http_server_error_ratio", CRITICAL, ratio))
            elif ratio >= cfg["http_5xx_warn"]:
                issues.append(issue("http_server_error_ratio", WARNING, ratio))
            busy_ratio = http.get("busy_503_ratio") or 0.0
            if busy_ratio >= cfg["http_503_crit"]:
                issues.append(issue("http_busy_503_ratio", CRITICAL, busy_ratio))
            elif busy_ratio >= cfg["http_503_warn"]:
                issues.append(issue("http_busy_503_ratio", WARNING, busy_ratio))

        for name, gate in (metrics.get("gates") or {}).items():
            capacity = (gate.get("capacity") or 0) + (gate.get("max_waiting") or 0)
            used = (gate.get("active") or 0) + (gate.get("waiting") or 0)
            if gate.get("full"):
                issues.append(issue(f"queue_{name}_full", CRITICAL, used))
            elif capacity and used / capacity >= cfg["queue_warn"]:
                issues.append(issue(f"queue_{name}_pressure", WARNING,
                                    round(used / capacity, 3)))

        voice = metrics.get("voice_processing") or 0
        if voice >= cfg["voice_processing_crit"]:
            issues.append(issue("voice_processing_high", CRITICAL, voice))
        elif voice >= cfg["voice_processing_warn"]:
            issues.append(issue("voice_processing_high", WARNING, voice))

        jobs = metrics.get("jobs") or {}
        backlog = sum(count for key, count in jobs.items() if key.endswith(":queued"))
        if backlog >= cfg["job_backlog_crit"]:
            issues.append(issue("job_queue_backlog", CRITICAL, backlog))
        elif backlog >= cfg["job_backlog_warn"]:
            issues.append(issue("job_queue_backlog", WARNING, backlog))

        compute = metrics.get("compute") or {}
        if compute.get("enabled"):
            if compute.get("breaker_open"):
                issues.append(issue("ssh_breaker_open", CRITICAL))
            elif (compute.get("consecutive_failures") or 0) >= max(
                    1, (compute.get("failure_threshold") or 3) - 1):
                issues.append(issue("ssh_failures_elevated", WARNING,
                                    compute.get("consecutive_failures")))
            rtt = compute.get("last_rtt_ms")
            if rtt is not None and rtt >= cfg["ssh_rtt_warn_ms"]:
                issues.append(issue("ssh_rtt_high", WARNING, rtt))

        for name, provider in (metrics.get("providers") or {}).items():
            if provider.get("open"):
                issues.append(issue(f"provider_{name}_open", CRITICAL))
            elif (provider.get("errors_1min") or 0) >= cfg["provider_errors_warn"]:
                issues.append(issue(f"provider_{name}_errors", WARNING,
                                    provider.get("errors_1min")))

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
    backup = local.get("backup_age_hours")
    if backup is None:
        issues.append(issue("backup_stale", CRITICAL, "missing"))
    elif backup >= cfg["backup_crit_hours"]:
        issues.append(issue("backup_stale", CRITICAL, backup))
    elif backup >= cfg["backup_warn_hours"]:
        issues.append(issue("backup_stale", WARNING, backup))
    return issues


def main():
    os.umask(0o077)
    node = env("VOLING_NODE_NAME", "voling-seoul")
    health_url = env("VOLING_HEALTH_URL", "http://172.17.0.1:18390/health/ready")
    metrics_url = env("VOLING_METRICS_URL", "http://172.17.0.1:18390/internal/metrics")
    token = os.getenv("VOLING_METRICS_TOKEN", "")
    backup_file = env("VOLING_BACKUP_FILE", "/var/backups/voling/latest.tar.gz")
    state_file = Path(env("VOLING_MONITOR_STATE", "/var/lib/voling-monitor/state.json"))
    webhook = os.getenv("VOLING_ALERT_WEBHOOK", "")
    fmt = env("VOLING_ALERT_FORMAT", "generic")
    silence = int(env_float("VOLING_ALERT_SILENCE", voling_alert.DEFAULT_SILENCE_SECONDS))

    status, health = fetch_json(health_url)
    healthy = status == 200 and isinstance(health, dict) and health.get("status") == "ready"
    metrics = None
    if token:
        status, metrics = fetch_json(metrics_url, token=token)
        if status != 200 or not isinstance(metrics, dict):
            metrics = None

    local = collect_local(backup_file)
    issues = evaluate(healthy, metrics, local, defaults())
    level = voling_alert.overall_level(issues)

    state_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    previous = voling_alert.load_state(state_file)
    notifications, state = voling_alert.Dedup(silence).decide(previous, issues)

    previous_signature = sorted(
        (name, data.get("severity"))
        for name, data in (previous or {}).get("issues", {}).items())
    if previous is None or previous_signature != voling_alert.signature(issues):
        print(json.dumps({"event": "voling_monitor_state_changed",
                          "node": node, "level": level,
                          "issues": [i["name"] for i in issues]}), flush=True)

    # Deliver first, persist state only after every delivery succeeded.
    # A failed webhook must not advance notified_at, otherwise the alert is
    # silenced for the whole silence window and effectively lost.
    delivered_all = True
    for notification in notifications:
        text_level = (voling_alert.overall_level(notification["issues"])
                      if notification["kind"] == "alert" else OK)
        payload = voling_alert.build_payload(fmt, node, text_level, notification["issues"])
        if webhook:
            delivered = voling_alert.post_json(webhook, payload)
            delivered_all = delivered_all and delivered
            print(json.dumps({"event": "voling_monitor_alert",
                              "kind": notification["kind"], "delivered": delivered}),
                  flush=True)
        else:
            print(json.dumps({"event": "voling_monitor_alert",
                              "kind": notification["kind"], "delivered": False,
                              "reason": "no_webhook_configured"}), flush=True)
    if delivered_all:
        voling_alert.save_state(state_file, state)
    elif notifications:
        # Keep the previous state so the next round re-notifies. Partial
        # failure may duplicate an already-delivered alert; that is the safe
        # direction (better a duplicate than a lost page).
        print(json.dumps({"event": "voling_monitor_state_not_advanced",
                          "reason": "delivery_failed"}), flush=True)
    return 0 if level == OK else (1 if level == WARNING else 2)


if __name__ == "__main__":
    raise SystemExit(main())
