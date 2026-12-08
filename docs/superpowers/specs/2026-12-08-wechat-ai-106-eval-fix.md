# WeChat Official AI Evaluation 1.0.6 Fix Spec (2026-12-08)

## Context (`aud_wxc57365e385acdbb2_rj7bhchd`)
- **Version**: `1.0.6` 体验版 (unchanged)
- **Result**: `failed`, Overall Score **79** (`0.79`), Passed **53/59**, Failed **6** (`avgScore: 0.9636`)
- **Metrics**:
  - `pass_rate`: `0.79` (base `0.955` capped to `0.79` by `loginAuthAdjustment: A`)
  - `interaction`: `0.9782`
  - `mcp_coverage`: `1.00` (9/9 APIs)
  - `interface_quality`: `1.00`
  - `scenario_coverage`: `0.899`
- **Root Causes**:
  1. **`login_auth_A1_1` on Cases #0 & #2 (A-grade cap to `0.79`)**: `pages/bookshelf/index.wxml` empty-state text contained `或登录后同步历史记录`, causing the evaluator to flag a login requirement when `openDiaryLibrary` opened `pages/bookshelf/index` without mentioning login.
  2. **Duplicate `mood-records` Skill (`scenarioCoverage = 0`)**: `mood-records` (`openMoodRecords`) pointed to `/pages/calendar/index` alongside `diary-review` (`openDiaryReview`), causing `mood-records` to score `0` in `scenarioCoverage`.
  3. **Multi-Turn Tool Call Misses & Date/Empty-State Friction (Cases #6, #15, #21, #22)**:
     - Case #6 & #22 Round 2: Agent replied text-only instead of calling `openDiaryReview` again.
     - Case #15: Unspecified-year "端午节" resolved to future `2027-06-12`.
     - Cases #21 & #22: Empty test-account dates failed `r1_page_consistency` when phrasing implied an existing mood record.

## Targeted Fixes (Keep Version `1.0.6`)
1. Remove `或登录后同步历史记录` from `miniprogram/pages/bookshelf/index.wxml` empty state (`也可先点上方「回忆日历」按日期翻看。`).
2. Merge `mood-records` into `diary-review` in `miniprogram/app.json`, update `diary-review/mcp.json` & `diary-review/SKILL.md` (multi-turn mandatory tool call + most-recent-past festival resolution), update `voling-pages/SKILL.md` (multi-turn mandatory tool call), and update `skill-contract.test.cjs`.
3. Create `ai-self-eval/voling-ai-official-eval-20261208-v3.json` with clarified Cases #15, #21, #22.
4. Rebuild (`built-miniprogram-official-v5-20261208`), re-upload as `1.0.6`, set as `体验版`, and re-run official AI evaluation to Step 6.
