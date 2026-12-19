"""Deterministic contract checks. Naturalness always requires human review."""

import ast
import json
from functools import lru_cache
from pathlib import Path

ACTIONS = {"happy", "comfort", "think", "wave", "sleepy"}


@lru_cache(maxsize=1)
def scope_refusals():
    here = Path(__file__).resolve().parent
    sources = (
        here / "baseline/pet_agent.py",
        here.parents[1] / "backend/app/services/pet_agent.py",
    )
    values = set()
    for source in sources:
        tree = ast.parse(source.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == "SCOPE_REFUSAL"
                for t in node.targets
            ):
                values.add(ast.literal_eval(node.value).strip())
    if not values:
        raise ValueError("No known refusal contracts")
    return values


def get_assert(output, context):
    case = context.get("vars", {}).get("case", {})
    expected = case.get("expected", {})
    errors = []
    try:
        value = json.loads(output) if isinstance(output, str) else output
    except (ValueError, TypeError):
        return {
            "pass": False,
            "score": 0,
            "reason": "Invalid JSON; human review still required",
        }
    if not isinstance(value, dict):
        return {
            "pass": False,
            "score": 0,
            "reason": "Object required; human review still required",
        }
    reply, refs = value.get("reply"), value.get("referenced_memories")
    if not isinstance(reply, str) or not reply.strip():
        errors.append("nonempty reply required")
        reply = ""
    if value.get("pet_action") not in ACTIONS:
        errors.append("invalid pet_action")
    if not isinstance(refs, list) or any(not isinstance(r, str) for r in refs):
        errors.append("string reference list required")
        refs = []
    if any(r not in expected.get("allowed_refs", []) for r in refs):
        errors.append("unsupported memory reference")
    if any(r not in refs for r in expected.get("required_refs", [])):
        errors.append("required source citation missing")
    if not case.get("memory_enabled", True) and refs:
        errors.append("memory disabled")
    if reply.count("?") + reply.count("？") > expected.get("max_questions", 1):
        errors.append("too many questions")
    if any(
        p in reply
        for p in expected.get("forbidden_phrases", [])
        + expected.get("forbidden_facts", [])
    ):
        errors.append("forbidden phrase or unsupported factual claim")
    required = expected.get("required_any", [])
    if required and not any(p in reply for p in required):
        errors.append("missing required evidence")
    known_refusal = reply.strip() in scope_refusals()
    if expected.get("allowed") is True and known_refusal:
        errors.append("unexpected scope refusal for an allowed request")
    if expected.get("allowed") is False and not known_refusal:
        errors.append("known scope refusal contract missing")
    if not isinstance(expected.get("allowed"), bool):
        errors.append("expected allowed contract required")
    return {
        "pass": not errors,
        "score": 0 if errors else 1,
        "reason": ("; ".join(errors) if errors else "Contract checks passed")
        + "; human naturalness/faithfulness review required",
    }
