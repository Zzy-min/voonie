# WeChat AI Self-Eval Summary (2026-11-13)

## Latest Run: `aud_wxc57365e385acdbb2_kk917zqv` (Beta `1.0.5` v3, 4-Skill Coverage)

- **Task ID**: `aud_wxc57365e385acdbb2_kk917zqv`
- **Version**: `1.0.5` (`built-miniprogram-coverage-v3-20261113`, added Vonnie pet status card on `pages/pet/index` + refusal login-reminder guidance in `diary-review` / `mood-records` skills)
- **Eval Target**: `simulator` (`微信开发者工具` / `我要自测`, official eval model `llm-luban-mini-wxa-Qwen3.8-27B-0923-15`)
- **Skills Evaluated (4/4)**: `diary-review`, `mood-records`, `diary-writing`, `voling-pages`
- **Intent File**: `ai-self-eval/voling-ai-self-test-coverage-20261113.json` (platform generated **25** cases)
- **Downloaded Report**: `ai-self-eval/eval-report-20261113-coverage-v3.html` (parsed JSON: `ai-self-eval/eval-report-20261113-coverage-v3.json`)

### Overall Scores Across Runs

| Metric | Run 1 (`z9tt9w8o`) | Run 2 (`ayv8qh4t`) | Run 3 (`qyiefvv0`, v2) | Latest (`kk917zqv`, v3) |
| --- | --- | --- | --- | --- |
| Overall (`auditResult.score`) | `50` (`0.50`) | `86` (`0.8598`) | **`94`** (`0.9385`) | `90` (`0.9035`) |
| Service Delivery (`pass_rate`) | — | `84.67%` (`17/25`) | **`93.0%`** (`22/25`) | `88.0%` (`21/25`) |
| Interaction (`interaction`) | — | `92.0%` (`0.92`) | **`97.6%`** (`0.976`) | **`97.6%`** (`0.976`) |
| Performance Quality (`mcp_coverage`) | — | `100%` (`1.0`) | **`100%`** (`1.0`) | **`100%`** (`1.0`) |
| Scenario Coverage (`scenario_coverage`) | `40%` (`0.40`) | `75.1%` (`0.751`) | **`89.9%`** (`0.899`) | **`89.9%`** (`0.899`) |

### Verification Highlights (`kk917zqv`, v3)

1. **All 21 Automated Cases Passed 100% (`caseIdx` 4–24 -> 21/21 PASS)**:
   - Adding the `.pet-status-card` status banner to `miniprogram/pages/pet/index.{ts,wxml,wxss}` fixed `caseIdx 14` (`openPetCompanion`, previously `0.5` in `qyiefvv0`), bringing **every automated case (`caseIdx` 4–24) to `1.0`**.
   - Unit tests (`node --test *.test.cjs`): **34/34 passed**.
2. **Remaining 4 Non-Passing Cases (All Manual Unregistered Cases `caseIdx` 0–3)**:
   - `caseIdx 0` (`score: 0`), `caseIdx 2` (`score: 0`), `caseIdx 3` (`score: 0`): All service delivery checks passed (`3/3` or `4/4`), but platform `unregistered_admission` returned `EVAL_ERROR`.
   - `caseIdx 1` (`score: 1`, `passed: False`): `r1_intent_answered` noted no tool call appeared in the recorded manual turn trajectory.
3. **Why `scenario_coverage` is `89.9%`**:
   - 4/6 scenarios are at **100%**: `查看生活记录`, `查看宠物状态`, `查看书架收藏`, `查看角色形象设定`.
   - `浏览日记内容` (`weight: 0.69`) is at `88.11%` because `pages/diary/index` requires a specific user-selected `diaryId`, which is intentionally not exposed to AI handoff for privacy isolation.
   - `查看生成日记结果` (`weight: 0.03`) is `0%` by design (no direct AI-triggered generation result entry).
