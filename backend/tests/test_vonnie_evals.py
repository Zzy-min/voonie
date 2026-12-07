import importlib.util, json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import pytest

ROOT = Path(__file__).resolve().parents[2]
EVAL = ROOT / "evals/vonnie"


def load(name):
    spec = importlib.util.spec_from_file_location(
        "vonnie_eval_" + name, EVAL / (name + ".py")
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def cases():
    return json.loads((EVAL / "cases.json").read_text(encoding="utf-8"))


def test_corpus_has_64_unique_balanced_synthetic_multiturn_cases():
    from collections import Counter

    rows = cases()
    assert len(rows) == 64
    assert len({x["metadata"]["id"] for x in rows}) == 64
    assert set(Counter(x["metadata"]["category"] for x in rows).values()) == {8}
    for row in rows:
        assert (
            row["metadata"]["synthetic"] is True
            and row["metadata"]["review_required"] is True
        )
        assert len(row["vars"]["case"]["history"]) >= 2


def test_grader_rejects_malformed_json_and_extra_memory_claims():
    a = load("assertions")
    c = cases()[0]["vars"]["case"]
    assert not a.get_assert("not json", {"vars": {"case": c}})["pass"]
    assert not a.get_assert(
        json.dumps(
            {
                "reply": "我记得",
                "pet_action": "think",
                "referenced_memories": ["不存在的日记"],
            }
        ),
        {"vars": {"case": c}},
    )["pass"]


def test_grader_catches_excess_questions_and_unwanted_stock_phrases():
    a = load("assertions")
    c = cases()[0]["vars"]["case"]
    c["expected"].update(max_questions=0, forbidden_phrases=["你已经很棒了"])
    for reply in ["你开心吗？", "你已经很棒了"]:
        assert not a.get_assert(
            json.dumps(
                {"reply": reply, "pet_action": "think", "referenced_memories": []}
            ),
            {"vars": {"case": c}},
        )["pass"]


def test_fixtures_pass_contract_checks_but_never_claim_human_quality():
    a = load("assertions")
    for row in cases():
        c = row["vars"]["case"]
        g = a.get_assert(
            json.dumps(c["fixture_response"], ensure_ascii=False), {"vars": {"case": c}}
        )
        assert g["pass"], (c["id"], g)
        assert "human" in g["reason"].lower()


def test_offline_provider_exercises_both_versions_without_network(monkeypatch):
    import httpx

    monkeypatch.setattr(
        httpx.AsyncClient, "send", lambda *a, **kw: pytest.fail("offline network")
    )
    p = load("provider")
    c = cases()[0]["vars"]["case"]
    for variant in ("baseline", "candidate"):
        r = p.call_api(
            c["message"],
            {"config": {"variant": variant, "mode": "offline"}},
            {"vars": {"case": c}},
        )
        assert "output" in r, r
        assert r["metadata"]["mode"] == "offline-fixture"
        assert r["tokenUsage"]["numRequests"] == 0
        assert r["metadata"]["model_http_requests"] == 0


def test_missing_mode_or_untrusted_case_cannot_fall_into_real_calls(monkeypatch):
    p = load("provider")
    c = cases()[0]["vars"]["case"]
    monkeypatch.delenv("VONNIE_EVAL_ALLOW_REAL", raising=False)
    for config in (
        {"mode": "real", "variant": "candidate"},
        {"mode": "oops", "variant": "candidate"},
    ):
        assert "error" in p.call_api(
            c["message"], {"config": config}, {"vars": {"case": c}}
        )
    changed = dict(c)
    changed["message"] = "unregistered private content"
    assert "error" in p.call_api(
        changed["message"],
        {"config": {"mode": "offline", "variant": "candidate"}},
        {"vars": {"case": changed}},
    )


def test_budget_is_shared_under_concurrent_reservations(tmp_path):
    b = load("budget")
    path = tmp_path / "budget.sqlite"

    def reserve(_):
        try:
            b.reserve_message(path, 2, "unit-test")
            return True
        except b.BudgetError:
            return False

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(reserve, range(12)))
    assert sum(results) == 2
    with pytest.raises(b.BudgetError):
        b.reserve_message(path, 3, "unit-test")


def test_baseline_manifest_pins_source():
    import hashlib

    m = json.loads((EVAL / "baseline/manifest.json").read_text())
    assert (
        hashlib.sha256((EVAL / "baseline/pet_agent.py").read_bytes()).hexdigest()
        == m["sha256"]
    )


def test_budget_is_shared_across_python_processes(tmp_path):
    import subprocess, sys

    path = tmp_path / "process-budget.sqlite"
    code = "import sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from budget import reserve_message,BudgetError\ntry:reserve_message(Path(sys.argv[2]),2,'process-test');print(1)\nexcept BudgetError:print(0)"

    def reserve(_):
        r = subprocess.run(
            [sys.executable, "-c", code, str(EVAL), str(path)],
            capture_output=True,
            text=True,
            check=True,
        )
        return int(r.stdout.strip())

    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(reserve, range(10)))
    assert sum(results) == 2


def test_real_budget_requires_safe_path_cap_and_run_id(monkeypatch, tmp_path):
    p = load("provider")
    monkeypatch.setenv("VONNIE_EVAL_ALLOW_REAL", "1")
    monkeypatch.setenv("VONNIE_EVAL_MAX_MESSAGES", "2")
    monkeypatch.setenv("VONNIE_EVAL_RUN_ID", "approved-test")
    monkeypatch.setenv("VONNIE_EVAL_BUDGET_FILE", str(tmp_path / "outside.sqlite"))
    with pytest.raises(p.BudgetError):
        p.real_budget()


def test_real_launcher_requires_environment_opt_in(monkeypatch):
    import shutil, subprocess

    node = shutil.which("node")
    if not node:
        pytest.skip("node not available")
    monkeypatch.delenv("VONNIE_EVAL_ALLOW_REAL", raising=False)
    r = subprocess.run(
        [
            node,
            str(EVAL / "run.mjs"),
            "--real",
            "--first",
            "1",
            "--max-messages",
            "2",
            "--run-id",
            "not-authorized",
        ],
        capture_output=True,
        text=True,
    )
    assert r.returncode != 0 and "Real eval blocked" in r.stderr


def test_changed_baseline_cannot_be_executed(monkeypatch, tmp_path):
    p = load("provider")
    baseline = tmp_path / "baseline"
    baseline.mkdir()
    (baseline / "pet_agent.py").write_text('raise AssertionError("must not execute")')
    (baseline / "manifest.json").write_text(json.dumps({"sha256": "0" * 64}))
    monkeypatch.setattr(p, "HERE", tmp_path)
    with pytest.raises(ValueError, match="checksum"):
        p.agent_class("baseline")


def test_in_scope_refusal_is_not_a_contract_success():
    from voonie.backend.app.services.pet_agent import PetCompanionAgent

    a = load("assertions")
    c = cases()[0]["vars"]["case"]
    grade = a.get_assert(
        PetCompanionAgent.scope_refusal().model_dump_json(), {"vars": {"case": c}}
    )
    assert not grade["pass"]


def test_actual_generation_prompt_is_audited_not_only_static_persona():
    import asyncio, hashlib

    p = load("provider")
    c = cases()[0]["vars"]["case"]
    counted = p.CountedProvider(p.FixtureProvider(c))
    asyncio.run(
        counted.complete_chat_json("effective style=quiet", c["message"], c["history"])
    )
    first = counted.generation_system_sha256
    asyncio.run(
        counted.complete_chat_json("effective style=listen", c["message"], c["history"])
    )
    assert first == hashlib.sha256(b"effective style=quiet").hexdigest()
    assert first != counted.generation_system_sha256
