# Vonnie local evaluation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Reproducible, private, budget-controlled 64-scenario baseline/candidate evaluation without changing production behavior.

**Architecture:** Keep the current Agent and safety gates. Separate authored voice constants, pin the deployed baseline, and expose both through Promptfoo's Python provider with offline fixture mode by default. Deterministic graders enforce contracts; human rubric owns naturalness.

**Tech Stack:** Existing Python/pytest, SQLite budget ledger, local Promptfoo 0.125.0 on Node22.23.3.

**Spec:** docs/superpowers/plans/2026-10-25-vonnie-evals-design.md

## Global Constraints
- Synthetic data only; no production DB or diary import.
- No paid calls or deployment; current release stays1.0.5.
- Real provider requires opt-in, explicit per-run cap and atomic shared ledger.
- Disable telemetry and update checks; no cloud sharing or automatic LLM grading.

## Review Focus
- Malformed/missing fixture data cannot silently fall into real provider execution.
- Parallel provider workers cannot exceed one shared cap.
- Baseline source is pinned, not whatever happens to be on disk.
- Persona extraction does not remove/reorder any safety instruction.
- Offline pass is labeled fixture validation, not naturalness success.

### Task1: Corpus
- [x] Build original64 cases (8categories×8) under evals/vonnie/cases.json.
- [x] Validate unique ids, balanced categories, multi-turn history, references and negative facts.

### Task2: Persona boundaries
- [x] Extract expression styles, identity/persona text and examples into pet_persona.py; safety constants remain in pet_agent.py.
- [x] Compare complete SYSTEM_PROMPT before/after and run existing tests.

### Task3: Harness
- [x] Write failing schema/grader/budget tests, implement Python provider and offline assertion path.
- [x] Add pinned baseline, Promptfoo local dev package/config and safe launcher.
- [x] Prove explicit opt-in/cap and concurrent ledger enforcement without live providers.
- [x] Execute real Promptfoo CLI offline for64×2; save report marked fixtures only.
- [x] Review, fix findings, document real-run workflow/manual rubric and known limits.

## Execution rulings
- Inline execution with one final Python/JS review batch; no production deploy or paid calls.
- Persona extraction preserves complete SYSTEM_PROMPT bytes.
- Shared budget caps message attempts, not financial/token expenditure.
- Actual HTTP count is metadata.model_http_requests; Promptfoo provider-invocation statistics include fixtures.
- Offline passes are contracts only; human quality scores stay unfilled.
- Initial npm fallback incident is documented; all subsequent installs isolated.
