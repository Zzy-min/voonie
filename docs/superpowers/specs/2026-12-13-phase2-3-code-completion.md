# Phase 2 & 3 Code Completion Spec (2026-12-13)

## Scope
Completes all remaining code deliverables identified in `voling_2026.html` (building on Phase 1's single-source merge, subPackages, telemetry, privacy dialog, and AIGC labeling):
1. **WeChat AI Global `AGENTS.md` + `lazy-load`**:
   - Add `miniprogram/skills/AGENTS.md` (< 10 KB) and register `"instruction": "skills/AGENTS.md"` in `miniprogram/app.json`.
   - Add `lazy-load` to feed/detail `<image>` tags in `pages/bookshelf/index.wxml`, `pages/diary/index.wxml`, and `pages/index/index.wxml`.
2. **Dual-Track Recording (`pages/record`)**:
   - Add a lightweight `"仅存文字"` (`onSaveQuickNote`) path alongside `"整理成日记"` (`onSubmitText`) so users can save text/voice entries immediately via `createTextEntry`/`confirmVoiceEntry` without triggering `createComicJob`.
3. **Weekly Memory Letter, Vonnie Light Growth & Subscribe Notification**:
   - Add `backend/app/services/weekly_letter_service.py` + `GET /api/v1/pet/weekly-letter` and `GET /api/v1/pet/companion-growth` in `pet_router.py`.
   - Add `miniprogram/utils/subscribe.ts`, config-driven flags in `miniprogram/utils/featureFlags.ts`, `getWeeklyLetter` / `getCompanionGrowth` in `api.ts`/`apiTypes.ts`, weekly-letter + growth UI in `pages/pet/index.*`, and `"完成后通知我"` subscribe trigger in `pages/generation/index.*`.
4. **Phase 3 Infrastructure (Hardware Router)**:
   - Mount `hardware.router` in `backend/app/main.py` (gated by `HARDWARE_ENABLED`).
   - Membership, WeChat Store, and paid consumption/quota features are intentionally deferred per user decision and not added to the codebase yet.
   - Note: Seedream 5.0 Flash identity cache decoupling (`ArkImageProvider` + `test_flash_identity_flow.py`) is already implemented and passing (`16/16`).
