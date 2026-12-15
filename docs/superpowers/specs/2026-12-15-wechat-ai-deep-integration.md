# Voling 日记 × 微信 AI（小微）深度结合技术规范

- **基准日期**：2026-12-15
- **目标版本**：微信小程序 `1.0.6`（AppID: `wxc57365e385acdbb2`）
- **后端域名**：`https://vonnie.xyz`（`/api/v1/*`）

## 1. 分层隐私安全架构（L0 – L3）

| 等级 | 能力范围 | 鉴权与隐私红线 |
| --- | --- | --- |
| **L0 公开免登录** | 官方角色集（小夏/阿澈/南乔/木木）、画风目录、官方知识库问答 | 无需登录，不读写个人数据 |
| **L1 元数据检索与脱敏聚合** | `searchDiaryEntries`、`getMoodSummary`、`getWeeklyLetterOverview` | 需登录；仅返回标题/日期/心情/统计与 `pagePath` 蓝链，**严禁返回 `full_content` 或日记正文** |
| **L2 轻交互写入与多模态接力** | `prepareDiaryDraft`（原话透传 + 参考图）、`chatWithVonnie`、`setDefaultCharacter`、`triggerDiaryGeneration`、`checkGenerationJob` | 需登录与半屏隐私授权；草稿仅预填待用户确认 |
| **L3 高敏/不可逆操作** | 删除日记、清空聊天记录、账号注销、手机号换绑 | 严禁小微静默执行，仅引导用户进入小程序页面亲自确认 |

## 2. 独立分包约束与真实存储契约

`miniprogram/skills` 为 `app.json` 中的 `"independent": true` 独立分包，所有公共逻辑内聚于 `miniprogram/skills/shared/`，与主包共享以下真实 `wx.getStorageSync` 键和接口：
- Token：`voonie_access_token`、`voonie_refresh_token`
- 设备标识：`voonie_device_id`
- 角色与通知偏好：`voling_active_character_id`、`voling_diary_notify_enabled`
- 登录与刷新：`POST /api/v1/auth/wechat`、`POST /api/v1/auth/refresh`
- 业务接口：`GET /api/v1/diaries`、`POST /api/v1/entries/text`、`POST /api/v1/entries/{id}/references`、`POST /api/v1/entries/{id}/comic-jobs`、`GET /api/v1/jobs/{id}`、`POST /api/v1/jobs/{id}/subscribe`、`GET /api/v1/characters`、`POST /api/v1/pet/chat`、`GET /api/v1/pet/weekly-letter`

## 3. 6 大技能与字节上限约束

- `AGENTS.md` < 10,000 字节
- 各 `SKILL.md` < 16,000 字节
- 各 `mcp.json`（去除 `outputSchema` 与空白符）< 24,000 字节
- `page-meta.json` < 8,000 字节
- 技能清单：`diary-review`、`diary-writing`、`voling-pages`、`diary-generation`、`pet-companion`、`character-style`
