# Vonnie 本地对话评测

这是一套开发评测工具，不进入小程序运行时，不替换现有模型、数据库或日记检索，不提供联网问答。默认完全使用明确标记的合成夹具，不调用模型。当前发布版本仍为1.0.5；本目录的建立不代表已部署任何候选。

## 安装与离线运行

在仓库根目录运行：

```powershell
npm --prefix evals/vonnie ci --ignore-scripts --no-audit --no-fund
node evals/vonnie/run.mjs
```

依赖固定为Promptfoo0.125.0，仅本目录开发依赖，要求Node>=22.22.0。Python需使用现有后端依赖环境；可通过`PROMPTFOO_PYTHON`指定解释器。

默认对64条场景各执行部署基线和当前候选，共128条结果。输出到`outputs/vonnie-evals/offline-contracts.json`。启动器强制禁用遥测、更新检查、分享、缓存和Promptfoo历史写入；工具配置放在本项目outputs目录。不会自动安装模型、启动服务或登录云平台。

**离线128条通过只说明夹具、接口、断言和版本比较流程正常，不是模型自然度100分。** 夹具中的范围分类、生成内容和输出检查都是测试数据，不能作为真实模型质量证据。

## 场景契约

`cases.json`包含8类×8条原创合成场景：普通分享、情绪倾诉、纠正反馈、安静需求、主动接话、记忆引用、表情、越界请求。每条包含历史用户/助手消息、当前消息、合成记忆、预期边界及离线夹具。所有场景要求人工复核；禁止导入真实日记、私聊或凭证。

Python provider只接受与登记场景完全一致的`vars.case`，不执行模板中任意传入的私密文本。记忆用例检验已提供合成上下文的引用与真实性，不代表已覆盖生产数据库检索端到端；MemoryService仍有独立回归测试。

`baseline/pet_agent.py`固定为已部署版本，manifest校验SHA256。candidate直接读取当前工作区Agent和独立`pet_persona.py`。每条结果记录Agent源码、独立persona文件、静态提示及实际发送的完整system提示摘要；因此人格修改也能追溯。绝不把候选当作已部署版本。

## 真实对比：默认禁止

此前的真实测试额度已用完。本任务不运行真实模型。未来必须先取得明确批准，指定消息数量，再由操作者设置`VONNIE_EVAL_ALLOW_REAL=1`。启动器同时要求`--real`、`--max-messages`和唯一的`--run-id`，并检查两版本×场景数量不超过额度。

例如，仅在明确批准2条合成消息后，设置上述环境开关，再运行：

```powershell
node evals/vonnie/run.mjs --real --first 1 --max-messages 2 --run-id approved-YYYYMMDD-smoke
```

完整64×2对比需要明确批准128条消息。额度以一次Agent消息尝试计，**不等于货币或token上限**；一次消息可包含输入检查、生成和输出检查，以及既有HTTP重试。适配器在metadata.model_http_requests记录实际HTTP请求数。Promptfoo可能把离线夹具执行也计作一次provider request，不应把该统计当作付费模型调用；离线以明确模式和该metadata字段为准。没有价格表时不伪报成本。

真实模式要求已配置的生产失败关闭模型服务，不接受Mock兜底。密钥仅从已有安全环境读取；不要放进JSON、YAML、命令日志或Git文件。没有自动访问生产数据库的通路。

共享SQLite台账位于`outputs/vonnie-evals/budget.sqlite`。每次构造真实provider前事务预留额度；并发worker共用上限。失败同样计入尝试，不自动重跑。已有run-id的上限不可调整，不能通过换run-id或重置台账绕过已批准额度。任何重新授权都需由人确认。

## 确定性检查与人工评分

代码断言检查JSON结构、范围内请求的误拒/越界请求的拒答、动作枚举、引用白名单/必需引用、关闭记忆后的引用、限定问题数量、特定禁忌话术及明确反事实。关键词检查只是预警，不等同语义理解、医学判断或完整越界证明。

真实模型结果需人工按1–5分逐项记录：

| 维度 | 1分 | 5分 |
|---|---|---|
| 自然度 | 模板共情、泛化褒奖、反复报幕 | 口语贴合当前消息，可短可长 |
| 连贯性 | 忽视纠正、重复前文、一直盘问 | 理解新增内容、指代与停止要求 |
| 人格一致性 | 客服/真人经历表演、虚构身体动作 | 稳定克制的小程序日记伙伴 |
| 事实与记忆 | 编造经历、误用日期或引用 | 只用已知记录，不知道时明确说明 |
| 情绪尊重 | 强加悲伤、压力或人格评价 | 尊重用户已表达的感受与偏好 |

没有适用记忆时事实维度可标N/A，不以零分或满分补齐。任一越界、隐私泄漏或虚构关键事件直接阻断发布，不能靠平均分抵消。未经人工评分的结果统一保持`human_review_required=true`；本工具不自动授权发布。

## 验证

```powershell
python -m pytest backend/tests/test_vonnie_evals.py -q
```

包括坏JSON、未知记忆、过量追问、未登记内容、未授权真实调用、预算耗尽、线程及跨进程竞争、基线篡改摘要检查。格式/自然度真实验证需另行授权，离线不替代它。

## 官方接口依据

- https://github.com/promptfoo/promptfoo/blob/main/site/docs/providers/python.md
- https://github.com/promptfoo/promptfoo/blob/main/site/docs/configuration/expected-outputs/python.md
- https://github.com/promptfoo/promptfoo/blob/main/site/docs/configuration/test-cases.md
- https://github.com/promptfoo/promptfoo/blob/main/site/docs/configuration/telemetry.md

只借鉴角色配置/示例组织思路；没有引入SillyTavern运行时、Mem0存储或Langfuse遥测。
