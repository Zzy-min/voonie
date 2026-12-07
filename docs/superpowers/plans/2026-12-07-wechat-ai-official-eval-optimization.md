# WeChat Official AI Evaluation Optimization Plan (2026-12-07)

1. **Edit `skills/mood-records/{index.ts,mcp.json,SKILL.md}`**: remove `openMoodLogin`, tighten `openMoodRecords` description, add mandatory tool-call & relative-date precision rules.
2. **Edit `skills/diary-review/{SKILL.md,mcp.json}`**: add mandatory tool-call & relative-date precision rules; clarify `openDiaryLogin` usage.
3. **Edit `skills/voling-pages/{SKILL.md,mcp.json}`**: add mandatory tool-call rule, public-vs-private unregistered browsing rules, and exact page capability boundaries.
4. **Edit `skills/diary-writing/SKILL.md`**: add mandatory tool-call rule for `openDiaryEditor` and `prepareDiaryDraft`.
5. **Edit `pages/bookshelf/index.{ts,wxml}`**: ensure non-blocking empty state on `fromAgent=1` unauthenticated state with clear guidance.
6. **Create `ai-self-eval/voling-ai-official-eval-20261207-v2.json`**: aligned ~58–60 case dataset covering all 9 atomic APIs, 9 negative cases, 2 unregistered cases, 8/8 time categories, zero fabricated features.
7. **Build & Verify**:
   - `node build.cjs built-miniprogram-official-v4-20261207`
   - Run Node.js validation on all `mcp.json`, `app.json`, `page-meta.json`, and API handlers.
8. **Upload & Evaluate `1.0.6`**:
   - Upload `1.0.6` via `E:\微信web开发者工具\cli.bat upload`
   - Set `1.0.6` as `体验版` on `mp.weixin.qq.com`
   - Run official AI eval in Nightly DevTools (`2.02.2612042`) -> Step 6 (`查看报告`) -> parse HTML report -> submit `1.0.6` audit only if `passed`.
