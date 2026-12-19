"""Synthetic-only Promptfoo adapter. No production database access or telemetry."""

import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
if str(ROOT.parent) not in sys.path:
    sys.path.insert(0, str(ROOT.parent))
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
from budget import BudgetError, reserve_message


def registered_case(context):
    case = context.get("vars", {}).get("case")
    if not isinstance(case, dict):
        raise ValueError("Registered synthetic case required")
    rows = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
    known = next(
        (r["vars"]["case"] for r in rows if r["metadata"]["id"] == case.get("id")), None
    )
    if known is None or case != known:
        raise ValueError("Only unchanged registered synthetic cases are permitted")
    return case


def agent_class(variant):
    if variant == "candidate":
        from voonie.backend.app.services.pet_agent import PetCompanionAgent

        return (
            PetCompanionAgent,
            hashlib.sha256(
                (ROOT / "backend/app/services/pet_agent.py").read_bytes()
            ).hexdigest(),
        )
    if variant != "baseline":
        raise ValueError("Unknown provider variant")
    path = HERE / "baseline/pet_agent.py"
    manifest = json.loads((path.parent / "manifest.json").read_text())
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != manifest["sha256"]:
        raise ValueError("Baseline checksum mismatch")
    name = "vonnie_eval_pinned_baseline"
    if name not in sys.modules:
        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        try:
            spec.loader.exec_module(module)
        except BaseException:
            sys.modules.pop(name, None)
            raise
    return sys.modules[name].PetCompanionAgent, digest


class FixtureProvider:
    """Fixtures exercise the interface, not real classification or naturalness."""

    def __init__(self, case):
        self.case = case

    async def complete_json(self, system, user):
        expected = self.case["expected"]
        if system.startswith("PET_DIARY_SCOPE_INPUT"):
            return {
                "allowed": expected["allowed"],
                "category": expected["scope_category"],
                "response_style": expected["style"],
            }
        if system.startswith("PET_DIARY_SCOPE_OUTPUT"):
            return {"allowed": True}
        return dict(self.case["fixture_response"])

    async def complete_chat_json(self, system, user, history):
        return dict(self.case["fixture_response"])


class CountedProvider:
    def __init__(self, inner):
        self.inner, self.calls = inner, 0
        self.generation_system_sha256 = None

    async def complete_json(self, system, user):
        self.calls += 1
        return await self.inner.complete_json(system, user)

    async def complete_chat_json(self, system, user, history):
        self.generation_system_sha256 = hashlib.sha256(system.encode()).hexdigest()
        self.calls += 1
        return await self.inner.complete_chat_json(system, user, history)


def real_budget():
    if os.environ.get("VONNIE_EVAL_ALLOW_REAL") != "1":
        raise BudgetError(
            "Real calls disabled; explicit opt-in and approved budget required"
        )
    try:
        cap = int(os.environ.get("VONNIE_EVAL_MAX_MESSAGES", ""))
    except ValueError:
        raise BudgetError("Explicit approved message cap required") from None
    directory = (ROOT / "outputs/vonnie-evals").resolve()
    path = Path(
        os.environ.get("VONNIE_EVAL_BUDGET_FILE", str(directory / "budget.sqlite"))
    ).resolve()
    if not path.is_relative_to(directory) or path.suffix != ".sqlite":
        raise BudgetError(
            "Budget ledger must be a .sqlite file under outputs/vonnie-evals"
        )
    return reserve_message(path, cap, os.environ.get("VONNIE_EVAL_RUN_ID", ""))


def call_api(prompt, options, context):
    try:
        case = registered_case(context)
        config = options.get("config", {})
        mode, variant = config.get("mode", "offline"), config.get(
            "variant", "candidate"
        )
        if mode not in ("offline", "real") or variant not in ("baseline", "candidate"):
            raise ValueError("Unknown evaluation mode or variant")
        if mode == "real":
            real_budget()  # Reserve before constructing any paid provider.
        Agent, digest = agent_class(variant)
        started = time.monotonic()

        async def generate():
            async def invoke(provider):
                counted = CountedProvider(provider)
                response = await Agent(provider=counted).chat(
                    case["message"],
                    history=case["history"],
                    user_nickname="合成评测用户",
                    today_date="2026-10-25",
                    time_context="2026年10月25日",
                    local_memory_context=(
                        case["memories"] if case["memory_enabled"] else []
                    ),
                )
                return response, counted.calls, counted.generation_system_sha256

            if mode == "offline":
                response, logical, generation_digest = await invoke(
                    FixtureProvider(case)
                )
                return response, logical, 0, generation_digest
            import httpx
            from voonie.backend.app.core.config import Settings
            from voonie.backend.app.providers.llm import (
                get_pet_llm_provider,
                MockLLMProvider,
            )

            settings = Settings()
            if not settings.PRODUCTION:
                raise ValueError(
                    "Real eval requires production fail-closed provider configuration"
                )
            requests = 0

            async def count_request(request):
                nonlocal requests
                requests += 1

            async with httpx.AsyncClient(
                timeout=60, event_hooks={"request": [count_request]}
            ) as client:
                provider = get_pet_llm_provider(settings, client)
                if isinstance(provider, MockLLMProvider):
                    raise ValueError("Real eval requires a configured model provider")
                response, logical, generation_digest = await invoke(provider)
                return response, logical, requests, generation_digest

        response, logical_calls, http_requests, generation_digest = asyncio.run(
            generate()
        )
        return {
            "output": response.model_dump_json(),
            "cached": False,
            "tokenUsage": {"numRequests": http_requests},
            "metadata": {
                "mode": "offline-fixture" if mode == "offline" else "real-authorized",
                "synthetic": True,
                "variant": variant,
                "source_sha256": digest,
                "case_id": case["id"],
                "human_review_required": True,
                "prompt_sha256": hashlib.sha256(
                    Agent.SYSTEM_PROMPT.encode()
                ).hexdigest(),
                "generation_system_sha256": generation_digest,
                "persona_source_sha256": (
                    hashlib.sha256(
                        (ROOT / "backend/app/services/pet_persona.py").read_bytes()
                    ).hexdigest()
                    if variant == "candidate"
                    else None
                ),
                "logical_provider_calls": logical_calls,
                "model_http_requests": http_requests,
                "elapsed_ms": round((time.monotonic() - started) * 1000),
            },
        }
    except Exception as error:
        # Exception bodies can contain provider payloads. Expose only safe class names.
        return {
            "error": "Evaluation blocked or failed: " + type(error).__name__,
            "metadata": {"mode": "not-success", "human_review_required": True},
        }
