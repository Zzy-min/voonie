# Phase 1 Spec: 工程止血与合规护城河 (2026-12-13)

## Live Audit Findings & Corrections to `voling_2026.html`
1. **Miniprogram Unit Tests**: Current repo has `289/289` passing tests (`miniprogram/tests/*.test.mjs`), not `12/217` failing. However, `miniprogram/tests/helpers/loadMiniProgram.mjs` hardcodes `../web-v2/node_modules/typescript`, so decoupling via root `package.json` is still required.
2. **Main Package Bloat & Non-Recursive Glob**: `miniprogram/project.config.json` uses `"assets/images/*.png"`, which in WeChat DevTools only matches top-level `assets/images/*.png` and does **not** exclude `assets/images/voonie/*.png` (`1.14 MB`) or `assets/images/ui/*.png` (`586.5 KB`). Meanwhile `**/*.md` conflicts with `skills/*/SKILL.md` once AI skills are merged into `miniprogram/`.
3. **Dual-Source Drift**: `work/wechat-ai-beta-20261112/miniprogram/` has `25` AI-skill/handoff files and `12` modified files vs `miniprogram/`.
4. **Observability & Compliance Gaps**:
   - `miniprogram/app.ts` lacks `onError`, `onUnhandledRejection`, `onPageNotFound`, `wx.getRealtimeLogManager`, and `wx.getUpdateManager`.
   - `miniprogram/` lacks `wx.onNeedPrivacyAuthorization` / `wx.requirePrivacyAuthorize` and `<button open-type="agreePrivacyAuthorization">`.
   - `backend/app/services/image_gen_service.py` and `comic_composer.py` lack AIGC explicit corner watermark + PNG `tEXt` (`AIGC`) metadata.
   - `miniprogram/utils/api.ts` (1,617 lines) lacks `=` Base64 padding in `setTokens` JWT decoding and bundles types/JWT/diary-adapter in one file.
   - Backend `pytest` expects parent directory of `voonie/` on `PYTHONPATH`.

## 4-Pillar Phase 1 Architecture
1. **Pillar A (Single-Source, Subpackages & `< 1.2 MB` Main Package)**:
   - Merge `skills/`, `page-meta.json`, `utils/agent-handoff.js`, and 10 code/template diffs from `work/wechat-ai-beta-20261112/miniprogram/` into `miniprogram/`.
   - Configure `lazyCodeLoading: "requiredComponents"`, `__usePrivacyCheck__: true`, `agent` (3 skills: `diary-review`, `diary-writing`, `voling-pages`), and 8 subPackages (`pages/auth`, `pages/characters`, `pages/generation`, `pages/diary-edit`, `pages/account-security`, `pages/feedback`, `pages/legal`, `skills` independent) while keeping all routes unchanged.
   - Delete confirmed-unused asset duplicates (9.6 MB `characters/*.png`, unused `voonie/*.png`, unused `ui/*.png`, unused `*.webp`) and fix `packOptions.ignore` (`libVersion: "3.17.6"`, remove `**/*.md` so `skills/*/SKILL.md` are packaged).
2. **Pillar B (Observability & Lifecycle)**:
   - Add `miniprogram/utils/telemetry.ts` (`RealtimeLogManager` + `UpdateManager`) and wire `onError`, `onUnhandledRejection`, `onPageNotFound` into `miniprogram/app.ts`.
3. **Pillar C (Compliance Gate)**:
   - Add `miniprogram/utils/privacy.ts` + `miniprogram/components/privacy-dialog/` and enforce `ensurePrivacyAuthorized()` before `wx.authorize({ scope: "scope.record" })` and `wx.chooseMedia`.
   - Add `backend/app/services/aigc_labeling.py` (`AI 生成` corner badge + PNG `AIGC` JSON `tEXt` chunk) and integrate into `image_gen_service.py` & `comic_composer.py`.
4. **Pillar D (Modularization, Test Decoupling & CI)**:
   - Extract `apiTypes.ts`, `apiJwt.ts` (with `=` padding + UTF-8 decode), and `apiAdapter.ts` from `utils/api.ts` with full barrel re-exports.
   - Add root `package.json`, update `loadMiniProgram.mjs`, add `skillContract.test.mjs` + `phase1Hardening.test.mjs`, add `backend/tests/test_aigc_labeling.py`, and add `.github/workflows/ci.yml`.
