"""Optional artificial latency for mock providers (isolated load testing).

Disabled by default: when the environment variable is unset or unparsable
the delay is zero and mock providers behave exactly as before.
"""
import os
import random


def delay_seconds(env_var):
    """Parse 'MIN-MAX' or a single 'SECONDS' value; returns 0.0 when unset."""
    raw = os.getenv(env_var, "").strip()
    if not raw:
        return 0.0
    try:
        if "-" in raw:
            low, high = (float(part) for part in raw.split("-", 1))
            return random.uniform(min(low, high), max(low, high))
        return max(0.0, float(raw))
    except ValueError:
        return 0.0
