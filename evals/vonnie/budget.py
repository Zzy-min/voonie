"""Transactional, per-run message budget shared by Promptfoo Python workers."""

import re
import sqlite3
from pathlib import Path


class BudgetError(RuntimeError):
    pass


def reserve_message(path: Path, maximum: int, run_id: str) -> int:
    if (
        isinstance(maximum, bool)
        or not isinstance(maximum, int)
        or not 1 <= maximum <= 128
    ):
        raise BudgetError("Message cap must be an integer from1 to128")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", run_id):
        raise BudgetError("A nonempty explicit run id is required")
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(path, timeout=15) as db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS budgets (run_id TEXT PRIMARY KEY, maximum INTEGER NOT NULL, used INTEGER NOT NULL)"
        )
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT maximum, used FROM budgets WHERE run_id=?", (run_id,)
        ).fetchone()
        if row is None:
            db.execute("INSERT INTO budgets VALUES (?,?,?)", (run_id, maximum, 1))
            return 1
        cap, used = row
        if cap != maximum:
            raise BudgetError("Existing run cap is immutable; do not reset its budget")
        if used >= cap:
            raise BudgetError("Authorized message budget exhausted")
        db.execute("UPDATE budgets SET used=used+1 WHERE run_id=?", (run_id,))
        return used + 1
