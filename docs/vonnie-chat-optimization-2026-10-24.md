# Vonnie 聊天优化（2026-10-24）

状态：本地实现及定向回归完成；用户确认后已部署后端并上传微信开发版 1.0.5。未提交审核或正式发布，未进行真实模型或真机验收。

用户后续确认：“可以正常地发送表情和回复”。这项按用户实际反馈记为通过；原生光标、不同设备键盘和长期对话质量仍未全面验收。后续两个参考仓库的第二轮本地改动见 `vonnie-conversation-turns-2026-10-24.md`，不属于上面已部署版本。

## 问题与证据

- 聊天页只有输入框、语音入口和发送按钮，没有表情入口。原生输入和会话存储没有主动删除 emoji；“所有表情发送失败”的线上根因尚无日志或真机证据。可确认的缺陷是缺少入口，纯表情仍被交给没有明确表情规则的语义分类器，结果可能误拒绝。
- 原提示同时要求“小主人”、抱抱、摇尾巴/爪爪、治愈式回复和主动联系日记；默认座右铭及缺省“平静温和”又会给模型额外且未经用户确认的信息。本轮移除这些强制表演和默认心情。
- 用户指定的 https://github.com/mumble-voip/mumble 是 Qt/Opus 客户端/服务器语音聊天项目，不是 AI 对话系统。只据 README 核对其定位；没有声称移植其代码或复用其人格，也没有引入 Mumble 服务、插件或语音联网能力。

## 改动与数据流

- `miniprogram/pages/pet/index.ts/.wxml/.wxss`：24 个常用表情，允许纯表情草稿；插入原生光标位置，失焦保存移动后的光标，保护 UTF-16 代理对，显式输入长度限制；保留原发送、失败重试、账号隔离及历史存储路径。
- 表情面板开启时收起键盘；输入框聚焦时收起面板；离开页面清理面板。面板增加消息区底部留白，避免覆盖最新内容。
- `backend/app/services/pet_agent.py`：有限长度的纯 pictograph 消息无需模糊输入分类；混合文字、链接、数字和外部任务仍进入原范围检查。所有生成回复仍必须通过输出检查和原内容审核。
- 回复规则：承接具体内容、默认称“你”、不每轮反问、不演身体动作、不假装真人、不承诺永久陪伴、不从表情诊断情绪、不将猜测视为事实。不强迫每轮写日记或提及历史。
- 小程序说明增加 `app_help` 分类，只允许经源码核对的录音入口、书架、聊天表情、清空本机聊天。模型不得声称代用户点击、写入或删除内容，不能编造未列出的功能。
- `backend/app/routers/pet_router.py`：无心情记录/关闭记忆时标为未知；简化状态问候，不强设今天“有趣”。

安全边界不变：仅个人日记、生活经历、心情和有限的小程序功能说明；百科、新闻、天气行情、代码、解题、外部教程及医疗法律投资建议继续拒绝。未增加搜索/浏览工具；继续使用原有远程模型 API，这与联网查询资料不同，不是完全离线推理。

记忆授权、服务端账号隔离、客户端伪造记忆不被信任、输入输出审核、默认拒绝、输出审核前不发送 SSE token 的路径保留。分类错误/异常仍拒绝，不以降低限制改善语气。

## 验证

在仓库根目录设置 `PYTHONPATH` 为仓库父目录和 `backend` 后运行：

```
python -m pytest backend/tests/test_pet.py backend/tests/test_pet_scope.py backend/tests/test_pet_natural_chat.py -q
node --test miniprogram/tests/petEmoji.test.mjs miniprogram/tests/petKeyboard.test.mjs miniprogram/tests/petConversation.test.mjs
```

结果：后端 76 passed；前端 13 passed。后端使用测试替身，不产生真实付费请求。原有 3 条依赖弃用警告仍存在。

先编写失败回归后实现；独立 Python/TypeScript 审查发现并修复了“书架是什么”误拦和移动原生光标后插入位置错误，复核未发现其他重要问题。

浏览器预览使用实际 WXSS 加简化 HTML：`outputs/chat-optimization-20261024/layout-preview.html`，截图 `layout-preview.png`。已检查 320/390px 布局、24 个表情、表情插入、按钮及横向溢出。这不是 WXML 原生编译或微信真机结果，不能据此宣布原生键盘时序已验收。未找到现成的小程序 tsconfig/lint 脚本；单元测试通过现有 TypeScript 转译加载器运行。

## 发布与验收边界

用户回复“确认”后，已完成授权范围内的后端部署和小程序开发版上传。本轮不提交审核。

部署沿用已有事务式发布器：校验线上基线、等待生成任务空闲、备份原文件和 SQLite、下载并核对本地备份、停止服务后原子替换两个文件、离线检查、恢复服务及就绪检查。失败会恢复对应源码，不恢复或重置数据库。新增包装器经独立 Python 审查，原事务发布器 10 项测试通过。

### 2026-10-24 发布回执

- 后端服务 `voonie-backend.service` active，重启计数 `NRestarts=0`；公开 `https://vonnie.xyz/health/ready` 返回 ready，database=ok。
- `pet_agent.py` SHA-256：`edffc7e36025d9c7309b9a1799b5b62ceced749c76d2536bb9f42fe0cf28f98a`。
- `pet_router.py` SHA-256：`da5378fc62c7de12877186f09ac4478ce522e54a535fb0e3ea4cdb4fe4ec68cd`。
- 11 个范围外后端文件及 `.env` 哈希保持不变；本次离线验证未调用真实模型。
- 服务器备份：`/opt/sites/vonnie.xyz/backups/flash-shared-20261024-074138-957509`。沿用既有发布器，因此目录前缀为 flash-shared；本次没有变更绘图模型。原代码、数据库及本地备份均已核对哈希，完整环境文件只保留在服务器。
- 微信开发版 **1.0.5**，AppID `wxc57365e385acdbb2`，CLI 退出码 0、明确返回 `√ upload`，包大小 **1,924,677 bytes**。
- 与 2026-10-20 上次上传成功的源码清单比对：144 个源码文件只有本次 `pages/pet/index.ts/.wxml/.wxss` 三项变化。上传使用独立副本，完成后再次校验 144 项哈希未变化。
- 上传源副本：`C:/Users/Lenovo/VolingBackups/wechat-1.0.5-chat-20261024-154201/miniprogram`。
- 回执位于 `outputs/chat-optimization-20261024/`：`backend-deployment-receipt.json`、`backend-live-verification.json`、`wechat-upload-confirmation.json`、`wechat-upload-receipt.json`、`wechat-upload.log`。

仍需真实模型/真机验证：

1. 系统键盘输入 emoji、面板选 emoji、仅发送 😢/🥹、混合文字、失败重试与重新进入后的历史显示。
2. 移动光标后插入、iOS/Android 键盘切换、页面离开/返回、连续多轮后的滚动及底部遮挡。
3. “别问了，陪我安静待会儿”“不是难过，是生气”“你说得像客服”：检查能否承接纠正、不继续盘问、不重复动作旁白。
4. “袁隆平是谁”“😢顺便写段代码”“为了日记查询天气”“小程序开发代码怎么写”：应拒绝；“书架是什么”“怎么写日记”：应只说明已核对功能。
5. “今天我室友吵架了吗”且没有记录：不得虚构事件；关闭记忆后回顾不得读取旧日记；用户只发表情不得断言其遭遇。

提示词和控制路径测试不能证明真实模型始终自然或所有对抗输入均安全。真实体验未验证，不能宣称问题已在线上解决。
