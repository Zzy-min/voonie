# Phase 2 & 3 Code Completion Plan (2026-12-13)

1. Write `miniprogram/skills/AGENTS.md`, register `agent.instruction` in `miniprogram/app.json`, and add `lazy-load` to `bookshelf`, `diary`, and `index` WXML.
2. Add `"仅存文字"` (`onSaveQuickNote`) dual-track recording to `miniprogram/pages/record/index.{ts,wxml,wxss}`.
3. Implement `backend/app/services/weekly_letter_service.py`, expose `/pet/weekly-letter` and `/pet/companion-growth`, add `subscribe.ts` + feature flags + `pet` & `generation` UI integration.
4. Mount `hardware.router` in `backend/app/main.py`, and add unit tests (`test_weekly_letter.py`, `test_hardware_router.py`, `phase2Features.test.mjs`) + update `.github/workflows/ci.yml` (membership, store, and paid quota consumption features deferred per user decision).
5. Update `c:\Users\Lenovo\OneDrive\Desktop\voling_2026.html` with verified post-implementation metrics & statuses.
6. Run `npm test`, CI package budget script, and `pytest`, then commit and push clean changes to `origin/main`.
