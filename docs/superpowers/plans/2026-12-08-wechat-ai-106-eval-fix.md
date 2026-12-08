# WeChat Official AI Evaluation 1.0.6 Fix Plan (2026-12-08)

1. Edit `miniprogram/pages/bookshelf/index.wxml` to remove `或登录后同步历史记录` from the empty-state copy.
2. Remove `mood-records` from `miniprogram/app.json` (`agent.skills`), update `miniprogram/skills/diary-review/{mcp.json,SKILL.md}`, `miniprogram/skills/voling-pages/SKILL.md`, and `skill-contract.test.cjs`.
3. Create `ai-self-eval/voling-ai-official-eval-20261208-v3.json` from `v2.json` with updated Cases #15, #21, and #22.
4. Build `built-miniprogram-official-v5-20261208`, run `node --test skill-contract.test.cjs`, and verify 3 skills / 8 APIs / 7 pages / 57 intents.
5. Upload via WeChat DevTools CLI as `--version 1.0.6`, set the new `2026-12-08` `1.0.6` build as `体验版` on `mp.weixin.qq.com`, and re-run Official AI Evaluation in Nightly DevTools (`w-1051728`) through Step 6 (`查看报告`).
