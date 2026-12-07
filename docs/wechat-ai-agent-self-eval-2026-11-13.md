# Voling 日记 — 微信 AI Skill 接入与官方自测知识库 (2026-11-13)

## 1. 隔离 Beta 工程与上传部署状态

- **工作目录**：`work/wechat-ai-beta-20261112`（主工程 `miniprogram/` 保持隔离）
- **最新构建产物**：`work/wechat-ai-beta-20261112/built-miniprogram-coverage-v3-20261113`
- **已上传版本**：`1.0.5`（体验版，`wechat-upload-beta-1.0.5-v3.json`）
  - `TOTAL`: `1,986,280 B`（`1.9 MB`）
  - `main`: `1,961,488 B`
  - `/skills/`: `24,792 B`（`24.2 KB`）
- **构建与上传命令**：
  ```powershell
  cd "C:\Users\Lenovo\OneDrive\文档\邮件\voonie\work\wechat-ai-beta-20261112"
  node --test *.test.cjs
  node build.cjs <output-dir-name>
  & "C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat" upload `
    --project "C:\Users\Lenovo\OneDrive\文档\邮件\voonie\work\wechat-ai-beta-20261112\<output-dir-name>" `
    -v "1.0.5" -d "<description>" `
    --info-output "C:\Users\Lenovo\OneDrive\文档\邮件\voonie\work\wechat-ai-beta-20261112\ai-self-eval\wechat-upload-beta-1.0.5-v3.json"
  ```
- **后端部署说明**：本轮改动仅涉及小程序端页面接力、`fromAgent=1` 访客态保护、萌宠状态展示与 `skills/` 声明，未修改 `backend/`，无需重启后端服务。

---

## 2. 4 个 Skill 与 10 个原子接口架构

所有接口均为**只读/页面接力**（统一返回 `navigation_pending`），不在 AI 对话中检索、返回或转述私人日记正文，不触发付费生成。

| Skill | 原子接口 | 落地页面 | 核心边界 |
| --- | --- | --- | --- |
| `diary-review` | `openDiaryReview`, `openDiaryLogin` | `pages/calendar/index`, `pages/auth/index` | 仅接受用户明确给出的 `YYYY-MM-DD` 日期（1900–2100 真实日期）；拒绝登录时停用接口并温和说明查看需先登录 |
| `mood-records` | `openMoodRecords`, `openMoodLogin` | `pages/calendar/index`, `pages/auth/index` | 同上；非日记/心情通用任务（编程、数学等）禁止调用或直接代答 |
| `diary-writing` | `openDiaryEditor`, `prepareDiaryDraft` | `pages/record/index` | `prepareDiaryDraft` 仅预填草稿，绝不自动提交或触发生成 |
| `voling-pages` | `openDiaryLibrary`, `openPetCompanion`, `openPersonalProfile`, `openDiaryCharacters` | `pages/bookshelf/index`, `pages/pet/index`, `pages/profile/index`, `pages/characters/index` | 均仅提供页面入口，不读取/返回私人数据 |

---

## 3. 官方自测踩坑与已验证修复清单

1. **基础库版本必须 `>= 3.17.2`（`build.cjs` 固定 `libVersion: "3.17.6"`）**：
   - `wx.onAgentHandoff` 仅在基础库 `3.17.2+` 暴露，旧版本会导致接力回调未注册。
2. **`fromAgent=1` 访客态禁止自动劫持到登录页**：
   - **现象**：`ayv8qh4t` 中 8 条用例（`caseIdx` 4–10, 13）在 `page_unblocked` / `page_consistency` 失败，原因是模拟器默认访客会话，`calendar/index.ts` 与 `bookshelf/index.ts` 自动 `wx.redirectTo` 到 `/pages/auth/index`。
   - **修复**：在 `pages/calendar/index.ts`（`consumeAgentHandoff`、`ensureAgentHistoryAccount`）与 `pages/bookshelf/index.ts`（`loadBookshelf`）移除 `fromAgent=1` 自动跳转 `/pages/auth/index`；访客态保留 `target.date` 日期定位并渲染空状态，同时保持 `reads === 0`（不读取私人日记）。
3. **萌宠页 `openPetCompanion` 需直接呈现宠物状态**：
   - **现象**：`qyiefvv0` 中 `caseIdx 14`（查看 Vonnie 状态并陪聊）因 `pages/pet/index` 仅展示聊天框而未直接展示状态信息被扣分（`0.5`）。
   - **修复**：在 `pages/pet/index.ts` 初始化 `petStatus: "ready"`、`petStatusLabel: "在这儿陪你"`，并在 `pages/pet/index.wxml` / `.wxss` 顶部增加 `.pet-status-card`，使 `caseIdx 14` 在 `kk917zqv` 达到 `1.0` 满分。
4. **未注册场景拒绝登录的话术边界**：
   - **修复**：在 `diary-review/SKILL.md` 与 `mood-records/SKILL.md` 明确要求拒绝登录后“停止调用接口，不强求授权，但温和说明查看以往记录仍需先完成登录”。

---

## 4. 2026-11-13 四轮自测成绩演变

| 轮次 Task ID | 版本 | 综合得分 | 服务交付 (`pass_rate`) | 交互体验 | 性能质量 | 场景覆盖 | 关键结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `z9tt9w8o` | v1 | `50` | — | — | — | `40.0%` | 初始单 Skill 基线 |
| `ayv8qh4t` | `1.0.5` v1 | `86` (`0.8598`) | `84.67%` (`17/25`) | `92.0%` | `100%` | `75.1%` | 发现访客态登录页劫持问题 |
| `qyiefvv0` | `1.0.5` v2 | **`94`** (`0.9385`) | **`93.0%` (`22/25`)** | `97.6%` | `100%` | `89.9%` | 修复 8 条 `auth` 劫持用例 |
| `kk917zqv` | `1.0.5` v3 | `90` (`0.9035`) | `88.0%` (`21/25`) | **`97.6%`** | **`100%`** | **`89.9%`** | **21/21 自动用例 100% 通过**（含 `caseIdx 14`）；3 条人工用例命中平台 `unregistered_admission: EVAL_ERROR` |

### 场景覆盖说明（`89.9%`）
- **100% 覆盖（4/6）**：`查看生活记录`、`查看宠物状态`、`查看书架收藏`、`查看角色形象设定`。
- **`浏览日记内容`（`88.11%`，权重 `0.69`）**：因隐私隔离不向 AI 暴露具体 `diaryId` 直达正文页入口，属预期设计上限。
- **`查看生成日记结果`（`0%`，权重 `0.03`）**：按隔离边界不开放 AI 触发付费生成结果页。

---

## 5. 关键报告与测试文件索引

- 单元测试（34/34 通过）：[auth-handoff.test.cjs](file:///C:/Users/Lenovo/OneDrive/文档/邮件/voonie/work/wechat-ai-beta-20261112/auth-handoff.test.cjs)、[handoff.test.cjs](file:///C:/Users/Lenovo/OneDrive/文档/邮件/voonie/work/wechat-ai-beta-20261112/handoff.test.cjs)、[coverage-handoff.test.cjs](file:///C:/Users/Lenovo/OneDrive/文档/邮件/voonie/work/wechat-ai-beta-20261112/coverage-handoff.test.cjs)、[skill-contract.test.cjs](file:///C:/Users/Lenovo/OneDrive/文档/邮件/voonie/work/wechat-ai-beta-20261112/skill-contract.test.cjs)
- 最新评测汇总：[evaluation-summary-20261113.md](file:///C:/Users/Lenovo/OneDrive/文档/邮件/voonie/work/wechat-ai-beta-20261112/ai-self-eval/evaluation-summary-20261113.md)、[run-status.json](file:///C:/Users/Lenovo/OneDrive/文档/邮件/voonie/work/wechat-ai-beta-20261112/ai-self-eval/run-status.json)
- 评测报告原件：[eval-report-20261113-coverage-v2.html](file:///C:/Users/Lenovo/OneDrive/文档/邮件/voonie/work/wechat-ai-beta-20261112/ai-self-eval/eval-report-20261113-coverage-v2.html)、[eval-report-20261113-coverage-v3.html](file:///C:/Users/Lenovo/OneDrive/文档/邮件/voonie/work/wechat-ai-beta-20261112/ai-self-eval/eval-report-20261113-coverage-v3.html)
