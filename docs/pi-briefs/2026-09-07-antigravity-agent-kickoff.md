# Antigravity 视觉对齐任务（请用 Gemini 3.8 Flash 看图执行）

## 打开并阅读
1. `docs/design/voonie-ui-case.jpg`（案例十屏）
2. `docs/design/current-*.png`（5 张现状）
3. `docs/pi-briefs/2026-09-07-chatgpt-visual-align-prompt.md`（完整提示词）
4. `docs/pi-briefs/2026-09-07-run-visual-align.md`

## 硬约束
- 只改 `miniprogram` 视觉/文案/布局
- Tab：首页 / 日记 / 萌宠 / 书架 / 我的
- 保持 packOptions.ignore；不改 API；不写密钥；不 git push
- 改完写 `miniprogram/CHANGELOG_VISUAL_ALIGN_ANTIGRAVITY_2026-09-07.md`

## 优先 P0
首页室内场景去卡片化、日记手帐纸质感、书架空态放大+日历入口、萌宠大图+奶油/浅橙气泡、我的去设置页感。
