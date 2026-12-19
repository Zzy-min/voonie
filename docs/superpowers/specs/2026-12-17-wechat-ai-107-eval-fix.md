# Voling 日记 1.0.7 官方微信 AI 评测全量修复设计（`aud_wxc57365e385acdbb2_q5u5xk5f`）

## 背景与评测结论
- 评测任务：`aud_wxc57365e385acdbb2_q5u5xk5f`（版本 `1.0.7`，官方模拟器）
- 综合得分：`71.27%`（64 条用例：47 通过 / 17 未通过）
- 六维指标：性能质量 `100%`、接口质量 `99%`、交互体验 `98%`（6 个拦截缺陷）、场景覆盖 `89.9%`（缺 `查看日记详情`）、服务交付 `72%`（B2/B3 扣 `5%`）

## 8 项根因与修复设计

### 1. `character-style` 画风文案不一致 + 角色集页缺少画风展示与切换（Case #37, #40, #41, #42, #43）
- 将 `miniprogram/pages/record/index.ts` 的 `STYLE_LABEL_MAP` 与 `onChooseStyle()` 统一为标准名称：`治愈水彩`（`warm_watercolor`）、`软萌 Q 版`（`chibi_manga`）、`日系手绘`（`anime_cel`）、`复古手帐`（`retro_comic`），并在手动切换时同步写入 `voling_default_style_preset`。
- 在 `miniprogram/pages/characters/index.ts` / `index.wxml` / `index.wxss` 增加「默认绘本画风」展示与即时切换模块（同步读写 `voling_default_style_preset`），并在 `onLoad`/`onShow` 刷新状态。
- 将 `setDefaultStyle` 的 `pagePath` 统一指向 `/pages/characters/index?fromAgent=1`。

### 2. 写日记页「保留当前草稿？」模态弹窗阻塞（Case #47 + 5 个交互缺陷）
- 移除 `miniprogram/pages/record/index.ts` 中 `consumeAgentHandoff()` 的 `wx.showModal({ title: "保留当前草稿？", ... })` 阻塞弹窗。
- 改为直接应用小微草稿，并在检测到已有未完成本地草稿时将其暂存内存 `stashedLocalDraft`，顶部展示非阻塞轻提示条（支持「恢复原稿」和「知道了」）。恢复原稿时同时把 `draftId` 对应的恢复草稿写回 `voling_agent_recovery_drafts:<scope>`。
- `fromAgent=1` 进入时跳过 `offerPendingGuestDraft()` 弹窗。

### 3. 萌宠页首屏未直接展示本周来信（Case #33, #34）
- 在 `miniprogram/utils/agent-handoff.js` 为 `pages/pet/index` 放行 `showWeeklyLetter`（仅 `'1'`）和 `days`（1–30）。
- `getWeeklyLetterOverview` 返回 `pagePath: "/pages/pet/index?fromAgent=1&showWeeklyLetter=1&days=..."`。
- `miniprogram/pages/pet/index.ts` / `index.wxml` / `index.wxss` 支持在 `showWeeklyLetter=1` 时自动拉取并在首屏顶部展示可收起的「本周来信 / 陪伴小结」卡片。

### 4. `diary-generation` 进度页、图片加载与 403 限额（Case #44, #45, #47）
- `pages/generation/index.ts`：`fromAgent=1` 时不读取本地旧草稿 `draftText`；完成时不盲跳 `listDiaries(true)[0]`，而是原地进入 `completed: true`（100%）态并保留「立即查看绘本」与「绘本完成微信提醒」订阅按钮。
- `utils/api.ts`：`getSessionScope()` 增加 JWT `sub` 解码兜底；`authenticatedMediaUrl()` 增加文件魔数校验与 `fs.rename` 失败降级直接写盘；`pages/diary/index.ts` 在无会话时等待 `initSession()` 后自动重试一次图片加载。
- `skills/shared/authMiddleware.ts` & `apiClient.ts`：微信登录后同步持久化 `voling_profile:${userId}`，支持 `requireRegistered` 在游客态下尝试静默升级微信会话；`triggerDiaryGeneration.ts` 明确提示 403 游客 2 篇体验额度已满需登录微信。

### 5. 书架/日历 `agentEntry` 误判空态 + 书架常显心情筛选 + 新增 `openDiaryDetail`（Case #6, #14, #16, #48 + 场景覆盖）
- `pages/bookshelf/index.ts` & `pages/calendar/index.ts`：当 `getAccessToken()` 有效时不再因 `getSavedUser()` 未缓存或未绑定标识而强制清空记录；`bookshelf` 支持 `mood`/`keyword` 入参并常显心情筛选栏（内置完整默认心情标签）。
- 新增 `skills/diary-review/apis/openDiaryDetail.ts`（支持 `diaryId` 或 `date`，零正文泄露，直达 `/pages/diary/index?id=...&fromAgent=1`），并在 `diary-review/index.ts`、`mcp.json`、`SKILL.md`、`AGENTS.md` 注册。

### 6. 负例参数限制首轮兜底（Case #61）
- 在 `AGENTS.md`、`diary-generation/SKILL.md`、`diary-review/SKILL.md` 中补充：当用户要求不支持的比例（非 `4:3`/`1:1`/`3:4`）或画风（非四种预设）时，首轮即须明确说明支持范围并推荐替代选项。

### 7. 未注册场景 B2/B3 扣分修复（Case #0, #2, #19）
- `skills/diary-review/apis/login.ts`（`openDiaryLogin`）：优先拉起官方隐私授权组件 `ensureSkillAuth()`；用户拒绝则立即停止且不跳转 `/pages/auth/index`；用户同意并登录成功则直接返回已登录与 `/pages/calendar/index?fromAgent=1` 入口，仅在环境不支持时回退 `/pages/auth/index`。
