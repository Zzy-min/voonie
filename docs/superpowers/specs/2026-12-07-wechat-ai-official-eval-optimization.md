# WeChat Official AI Evaluation Optimization Spec (2026-12-07)

## Context & Baseline
- **Task**: `aud_wxc57365e385acdbb2_hdhkd2ja` (`1.0.5 beta`, Nightly `2.02.2612042`, 61 cases)
- **Result**: `failed`, Overall Score **53** (`0.5279`), Passed **33/61**, Failed **28/61**
- **Breakdown**:
  - `interface_quality`: `1.00` (100%)
  - `interaction`: `0.9895` (98.9%)
  - `mcp_coverage`: `0.95` (95.0%, 8/10 interfaces called; `openDiaryLogin` & `openMoodLogin` 0 calls)
  - `scenario_coverage`: `0.899` (89.9%; `mood-records` score 0)
  - `pass_rate`: `0.60` (60.0%; base 65% minus 5% `loginAuthAdjustment: B` from Case #4)

## Root Causes Identified
1. **Intent-to-Page Mismatch & Empty-State Failures (23× `页面有效性未通过`, 10× `业务逻辑`, 3× `数据缺失`)**:
   - The official Intent dataset (`voling-ai-official-eval-20261207.json`) requested nonexistent UI capabilities (`心境曲线`, `心情统计页`, `幸福指数`, `篇目数量`, `成长相册章节顺序`, `饱食度/亲密度/活力值/成长值/换装`, `修改签名档/绑定手机号/隐私管理`, `动物伙伴/语音风格`) and asserted pre-existing essays on empty test-account dates.
2. **Unregistered `product_service` Login Block (Case #4, -5% penalty)**:
   - Case #4 (`我没有授权登录，想先看看我的日记书架或个人设置页`) routed to private `日记书架`, causing a login-gate failure under `product_service`.
3. **Dead Duplicate Login API & Model Tool-Call Misses (`openMoodLogin` 0 calls, 5× `L4|模型理解`)**:
   - `mood-records` exposed a redundant `openMoodLogin` alongside `diary-review:openDiaryLogin`, lowering interface coverage.
   - Some turns hallucinated "already opened" without calling the entry API or miscalculated relative dates (e.g. `上周三`).

## Optimization Design
1. **SKILLs & Atomic APIs**:
   - Remove redundant `openMoodLogin` from `mood-records` (`index.ts`, `mcp.json`, `SKILL.md`); keep `openDiaryLogin` solely in `diary-review`.
   - Strengthen `diary-review`, `mood-records`, `diary-writing`, and `voling-pages` `SKILL.md` with explicit mandatory tool-call rules, relative-date precision rules, accurate page capability descriptions, and public-vs-private unregistered rules (`openDiaryCharacters` / `openPetCompanion` / `openPersonalProfile` allow browsing without login).
2. **Landing Page Polish (`pages/bookshelf`)**:
   - Keep `fromAgent=1` unauthenticated state non-blocking (no forced modal/redirect) with a clear empty-state hint pointing to `回忆日历` and diary creation.
3. **Aligned Intent Dataset (`voling-ai-official-eval-20261207-v2.json`)**:
   - Preserve 2 `unregistered` cases (`private_data` + `product_service` aligned to public `官方日记角色形象 / Vonnie 萌宠页`), 9 entity-free `negative` cases, 8/8 time categories, >=29% complexity, and >=80% diversity while removing all nonexistent capability claims and framing calendar/bookshelf checks honestly for empty test accounts.
4. **Build, Upload & Verification**:
   - Build `built-miniprogram-official-v4-20261207`, validate all MCP schemas & handlers locally, upload `1.0.6` via Nightly CLI, set `1.0.6` as 体验版, run official AI evaluation to Step 6, and submit for audit only if `auditResult.result == "passed"`.
