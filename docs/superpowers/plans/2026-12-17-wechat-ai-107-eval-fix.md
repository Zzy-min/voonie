# Voling 日记 1.0.7 官方微信 AI 评测全量修复实现计划

## 涉及文件
1. `miniprogram/pages/record/index.ts`、`index.wxml`、`index.wxss`（统一画风文案并同步存储；非阻塞草稿提示条替代 `wx.showModal`；`fromAgent` 跳过游客弹窗）
2. `miniprogram/pages/characters/index.ts`、`index.wxml`、`index.wxss`（新增默认画风展示与切换区）
3. `miniprogram/skills/character-style/apis/setDefaultStyle.ts`、`mcp.json`（`pagePath` 指向 `/pages/characters/index?fromAgent=1`）
4. `miniprogram/utils/agent-handoff.js`（扩展 `pages/pet/index` 与 `pages/bookshelf/index` 允许参数）
5. `miniprogram/utils/api.ts`（`getWeeklyLetter(days)`、`getSessionScope()` JWT `sub` 兜底、`authenticatedMediaUrl()` 魔数与写盘容错）
6. `miniprogram/skills/pet-companion/apis/getWeeklyLetterOverview.ts`（透传 `showWeeklyLetter=1&days=...`）
7. `miniprogram/pages/pet/index.ts`、`index.wxml`、`index.wxss`（首屏自动拉取并展示本周来信/陪伴小结卡片）
8. `miniprogram/pages/generation/index.ts`、`index.wxml`、`index.wxss`（`fromAgent` 隔离旧草稿、完成态保留进度与订阅入口、禁止盲跳旧日记）
9. `miniprogram/pages/diary/index.ts`（无会话等待 `initSession` 重试图片）
10. `miniprogram/skills/shared/apiClient.ts`、`authMiddleware.ts`、`diary-generation/apis/triggerDiaryGeneration.ts`（持久化 profile、游客静默升级、403 限额提示）
11. `miniprogram/pages/bookshelf/index.ts`、`index.wxml`、`pages/calendar/index.ts`（修复 `agentEntry` 误判空态、书架常显心情筛选与 `mood`/`keyword` 落地参数）
12. `miniprogram/skills/diary-review/apis/searchDiaryEntries.ts`、`openDiaryDetail.ts`、`login.ts`、`index.ts`、`mcp.json`、`SKILL.md`、`diary-generation/SKILL.md`、`voling-pages/SKILL.md`、`AGENTS.md`
13. `miniprogram/tests/skillContract.test.mjs`

## 验证命令
- `npm run typecheck:miniprogram`
- `npm run test:miniprogram`
- `node scripts/check-mini-assets.mjs`
