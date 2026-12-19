"""Shared alerting core for Voling monitoring scripts.

Turns metric findings into Warning/Critical issues, deduplicates and
silences notifications, and delivers generic webhook payloads compatible
with Feishu and WeCom robots. Alert content never includes secrets,
file paths or user data: issue names and numeric values only.
"""
import json
import time
import urllib.request
from datetime import datetime, timezone

OK, WARNING, CRITICAL = "ok", "warning", "critical"
RANK = {OK: 0, WARNING: 1, CRITICAL: 2}
DEFAULT_SILENCE_SECONDS = 1800


def overall_level(issues):
    """issues: list of dicts with a 'severity' key."""
    level = OK
    for issue in issues:
        if RANK.get(issue.get("severity", OK), 0) > RANK[level]:
            level = issue["severity"]
    return level


def signature(issues):
    """Stable identity of an issue set, ignoring numeric values."""
    return sorted((i["name"], i["severity"]) for i in issues)


class Dedup:
    """State-change notification with per-issue silence window.

    Notifies on: new issue, severity escalation, and full recovery.
    Re-notifies an unchanged issue only after the silence window expires.
    """

    def __init__(self, silence_seconds=DEFAULT_SILENCE_SECONDS):
        self.silence = silence_seconds

    def decide(self, state, issues, now=None):
        """state: dict loaded from disk (or None). Returns (notifications, new_state).

        notifications: list of dicts {kind: 'alert'|'recovery', issues: [...]}.
        Every issue tracked in state has been notified at least once.
        """
        now = time.time() if now is None else now
        state = state or {}
        previous = state.get("issues", {})
        current = {i["name"]: i for i in issues}

        alert_issues = []
        tracked = {}
        for name, issue in current.items():
            old = previous.get(name)
            if (old is None
                    or RANK[issue["severity"]] > RANK[old["severity"]]
                    or now - float(old.get("notified_at", 0)) >= self.silence):
                alert_issues.append(issue)
                notified_at = now
            else:
                notified_at = old.get("notified_at", now)
            tracked[name] = {"severity": issue["severity"], "notified_at": notified_at}

        notifications = []
        if alert_issues:
            notifications.append({"kind": "alert", "issues": alert_issues})
        cleared = sorted(set(previous) - set(current))
        if cleared:
            notifications.append({"kind": "recovery", "issues": [
                {"name": name, "severity": OK, "value": "recovered"} for name in cleared
            ]})
        new_state = {
            "issues": tracked,
            "level": overall_level(issues),
            "notified_at": now if notifications else state.get("notified_at", 0),
        }
        return notifications, new_state


def render_text(node, level, issues):
    lines = [f"[{level.upper()}] voling monitor node={node}"]
    for issue in issues:
        value = issue.get("value")
        suffix = f" value={value}" if value is not None else ""
        lines.append(f"- {issue['severity']}: {issue['name']}{suffix}")
    lines.append(f"time={datetime.now(timezone.utc).isoformat(timespec='seconds')}")
    return "\n".join(lines)


def build_payload(fmt, node, level, issues):
    """fmt: 'generic' | 'feishu' | 'wecom'."""
    text = render_text(node, level, issues)
    if fmt == "feishu":
        return {"msg_type": "text", "content": {"text": text}}
    if fmt == "wecom":
        return {"msgtype": "text", "text": {"content": text}}
    return {
        "node": node,
        "severity": level,
        "issues": [{"name": i["name"], "severity": i["severity"], "value": i.get("value")}
                   for i in issues],
        "time": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def post_json(url, payload, timeout=10, opener=None):
    """POST a JSON payload. Require an explicit success code for Feishu and WeCom. Never raises."""
    opener = opener or urllib.request.urlopen
    try:
        request = urllib.request.Request(
            url, data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        with opener(request, timeout=timeout) as response:
            if not 200 <= response.status < 300:
                return False
            if "msg_type" not in payload and "msgtype" not in payload:
                return True
            body = response.read(65537)
            if len(body) > 65536:
                return False
            result = json.loads(body)
            if not isinstance(result, dict):
                return False
            fields = ("errcode",) if "msgtype" in payload else ("code", "StatusCode")
            codes = [result[key] for key in fields if key in result]
            return bool(codes) and all(type(code) is int and code == 0 for code in codes)
    except Exception:
        return False


def load_state(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def save_state(path, state):
    import os
    os.umask(0o077)
    tmp = str(path) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(state, handle)
    os.replace(tmp, path)
