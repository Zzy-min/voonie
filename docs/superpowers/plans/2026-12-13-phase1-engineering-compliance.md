# Phase 1 Implementation Plan (2026-12-13)

1. Write spec and plan docs in `docs/superpowers/`.
2. Merge `work/wechat-ai-beta-20261112/miniprogram/` AI skills, `page-meta.json`, `agent-handoff.js`, and 10 page diffs into `miniprogram/`; configure `app.json` subPackages, `lazyCodeLoading`, `__usePrivacyCheck__`, and `agent`; clean unused images and update `project.config.json`.
3. Add `miniprogram/utils/telemetry.ts` and wire `onError`, `onUnhandledRejection`, `onPageNotFound`, `setupUpdateManager`, and `initPrivacyListener` into `miniprogram/app.ts`.
4. Implement `miniprogram/utils/privacy.ts`, `miniprogram/components/privacy-dialog/`, and integrate into `recorder.ts`, `pages/record/index.{ts,json,wxml}`, `pages/characters/index.{ts,json,wxml}`, and `pages/diary/index.{json,wxml}`.
5. Implement `backend/app/services/aigc_labeling.py`, integrate into `image_gen_service.py` and `comic_composer.py`, and add `backend/tests/test_aigc_labeling.py`.
6. Modularize `miniprogram/utils/api.ts` (`apiTypes.ts`, `apiJwt.ts`, `apiAdapter.ts`), add root `package.json`, decouple `loadMiniProgram.mjs`, add `skillContract.test.mjs` & `phase1Hardening.test.mjs`, and add `.github/workflows/ci.yml`.
7. Run fresh verification: `npm test`, `pytest voonie/backend/tests/test_aigc_labeling.py`, full backend `pytest`, and WeChat package-size & asset-integrity check.
