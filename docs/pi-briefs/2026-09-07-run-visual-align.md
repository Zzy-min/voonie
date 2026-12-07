# Pi 执行：视觉对齐案例模板（GPT 生成提示词）

日期：2026-09-07  
完整提示词：`docs/pi-briefs/2026-09-07-chatgpt-visual-align-prompt.md`（约 37KB，由 ChatGPT 根据案例图 + 5 张当前截图生成）

## 任务
请**完整阅读**上述提示词并严格执行。以 `docs/design/voonie-ui-case.jpg` 为最高视觉基准，对 `miniprogram/` 做高保真视觉对齐。

## 额外硬约束（覆盖提示词冲突时以本条为准）
- Tab 文案固定：首页 / 日记 / 萌宠 / 书架 / 我的（禁止回退录制/绘本）
- 保持 `packOptions.ignore` 主包瘦身；勿把 reference-ui / reference/ 打回包
- 不改业务 API / 不写密钥 / **不 git push**
- 改完写 `miniprogram/CHANGELOG_VISUAL_ALIGN_2026-09-07.md` 并简短汇报

当前已对齐基线：底栏输入+麦、日记手帐空态、萌宠页 chips、我的时光胶囊等；本轮重点是案例级房间场景、手帐纸质感、书架/萌宠/我的气质与十屏未截图页的视觉补齐。
