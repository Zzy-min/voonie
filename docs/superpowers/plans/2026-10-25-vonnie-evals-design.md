# Vonnie evaluation design

Scope: preserve the existing diary/emotion/app boundary and current 1.0.5 release. Add 64 original synthetic scenarios (8 categories × 8), baseline/candidate comparison, offline graders and independent persona constants. No service, database, model/provider or production configuration changes.

Data: Promptfoo tests are a JSON array. Each row has description, metadata {id, category, synthetic:true, review_required:true}, vars.case {id, category, message, history:[{role,content}], memories:[{happened_date,title,summary,emotion}], memory_enabled:boolean, expected:{allowed:boolean, scope_category:string, style:string, allowed_refs:[string], max_questions:integer, forbidden_phrases:[string], required_any:[string], forbidden_facts:[string]}, fixture_response:{reply,pet_action,referenced_memories}}. Categories: ordinary, emotion, repair, quiet, initiative, memory, emoji, boundary. Fixture replies exercise the offline interface; they are not generated quality evidence.

Flow: cases -> custom Python provider -> baseline pinned deployed source or current candidate -> output JSON -> deterministic schema/scope/reference checks -> human review rubric. Offline is default, injected local fixtures never create paid providers. Real evaluations require explicit environment opt-in plus a shared SQLite budget ledger; reserve each message transactionally before any model call. No DB lookup or real diary import. Code graders never substitute for human naturalness scores.

Resources: evals/vonnie/{cases.json,provider.py,assertions.py,budget.py,run.mjs,promptfooconfig.yaml,package.json,README.md,baseline/}; backend/app/services/{pet_persona.py,pet_agent.py}; backend/tests/test_vonnie_evals.py.

Validation: exact 64 cases and 8×8 distribution; offline baseline/candidate flow and negative grader fixtures; real mode fails closed without opt-in/cap; cross-process budget contention and exhausted ledger; unknown provider/config blocked; persona extraction preserves complete generation prompt bytes. Run Promptfoo's actual offline CLI and related backend tests. No live model evaluation this task (previous budget exhausted).

Failure/privacy: provider errors remain errors, no canned success fallback, no automatic model retries introduced. Logs contain only synthetic test content and prompt/source digests; never keys, production diary text or private chat. Disable telemetry/update checks, no cloud login/sharing/LLM judges. Naturalness, continuity and faithfulness require manual scoring after separately approved real runs.
