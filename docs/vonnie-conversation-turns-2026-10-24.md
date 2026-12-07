# Vonnie 第二轮对话优化（2026-10-24）

状态：完成本地实现、111 项定向回归及独立代码审查；用户明确要求“部署”后，本轮三个后端文件已部署并完成健康、哈希与离线检查。未调用真实付费模型。上一轮开发版 1.0.5 的表情发送及回复已获用户确认。

## 参考与取舍

查看并核对了用户提供的两个仓库及相关源码：

- [emotional_chat 动态提示构建器](https://github.com/congde/emotional_chat/blob/HEAD/backend/modules/intent/core/dynamic_prompt_builder.py)、[提示组合器](https://github.com/congde/emotional_chat/blob/HEAD/backend/services/prompt_composer.py)、[分层提示](https://github.com/congde/emotional_chat/blob/HEAD/backend/runtime/prompt_builder.py)：借鉴“按当轮意图选择回应方式、分离身份与沟通策略”的做法。没有照搬其情绪强度推断、身份故事、固定回应缓存、知识库、插件和工具调用。
- [RealtimeVoiceChat LLM 消息组织](https://github.com/KoljaB/RealtimeVoiceChat/blob/HEAD/code/llm_module.py)：其 generate 以 system、history、current user 消息构建对话。借鉴角色明确、历史连续的组织方式，替换当前将历史拼接成单个文本块的生成路径。[项目 README](https://github.com/KoljaB/RealtimeVoiceChat) 的实时语音、打断和轮次检测依赖独立语音链路，本轮未接入，也不将其宣称为已实现的文字聊天能力。

上述为实现思路参考，本轮代码自行实现；未复制仓库代码、安装新依赖、拉取模型、接入新服务或开启持续录音。

## 本地实现

### 当轮意图与表达方式

`backend/app/services/pet_agent.py` 的现有输入范围检查仍先判断 allowed/category，在同一次调用内增加 response_style：

|方式|适用请求|生成约束|
|---|---|---|
|listen|普通倾诉、分享好事、默认情况|接具体内容，不主动排练习，不强行安慰或每轮追问|
|quiet|明确不想说、不要追问、想安静一会儿|一句简短确认，不追问、不建议|
|practical|明确希望听日常情绪应对办法|最多一两个小办法，不诊断、不讲专业知识或代做任务|
|repair|纠正理解、嫌像客服、要求少套话|按最新纠正接话，不辩解、不重复整段安慰|

服务端使用不可变 `PetTurnDecision` 保存本轮结果，经路由传给生成器；不使用共享可变状态。仅接受四个固定枚举；缺失、未知或类型错误回落到 listen。风格不得授权越界请求，allowed 不明确仍拒绝。纯表情和固定危机处理保留此前短路机制。

表达风格属于生成要求，不把语气或长度不理想当成越界事件，否则会误触发固定范围拒绝，反而增加套话。输出范围检查仍负责外部知识、伪造事实、未经支持的功能与其他原有安全边界。表达遵从度尚需真实模型评估。

### 真实多轮消息

`backend/app/providers/llm.py` 为 OpenAI 和 DeepSeek 实现 `complete_chat_json`。实际生成请求为：

```
system: 固定角色 + 安全边界 + 本轮白名单表达要求
user/assistant: 最近最多20条历史，每条最多600字符
user: 当前请求及本轮获准的日记上下文
```

历史只接受 user、assistant 和旧版 bot（转为 assistant），不允许历史注入 system/developer/tool 角色；空白消息丢弃，emoji 保留。当前 prompt 不再重复整段历史。历史依然是不可信数据，旧助手内容不能高于用户最新纠正。

`complete_json` 继续发送原来的 system/user 两条消息，日记生成、分类和其他使用方不会带入聊天历史。没有原生聊天方法的现有测试替身保持旧调用路径；生产两个模型 Provider 均支持新方法。

本轮没有新增模型调用：常规消息仍是输入范围检查、生成、输出范围检查；纯表情保持生成、输出范围检查。没有新增搜索工具、外部知识、网络地址、长期情绪画像、数据库表、日志正文或客户端功能。远程模型 API 沿用原接口，这不是完全离线推理。

## 验证与限制

运行：

```
python -m pytest backend/tests/test_pet.py backend/tests/test_pet_scope.py backend/tests/test_pet_natural_chat.py backend/tests/test_pet_turns.py backend/tests/test_providers.py -q
```

结果 **111 passed**。使用既有测试环境及 httpx.MockTransport，不产生真实模型费用。原有 3 条依赖弃用警告仍存在。

新增覆盖：四种意图传递、错误枚举回落、跨请求不串状态、路由传递、拒绝请求不生成、原生角色顺序、屏蔽伪造 system、长度和条数边界、普通 JSON 调用不带历史、历史不重复插入、输出越界继续拦截。Python 编译及 diff 空白检查通过。

独立 Python 审查未发现重要回归；控制测试不证明真实模型的分类语义、自然程度或所有对抗输入均可靠。本轮没有 UI 改动，无需重新上传小程序。

## 发布与验证

本轮发布内容为三份后端文件（相对已部署版本）：

- `backend/app/services/pet_agent.py`
- `backend/app/routers/pet_router.py`
- `backend/app/providers/llm.py`

已部署基线副本位于 `outputs/chat-turns-20261024/baseline/`；候选哈希、定向差异和测试摘要位于同目录下的回执文件。原来的 1.0.5 发布回执不代表本轮已上线。

用户批准本轮发布后，已重新读取线上基线并只替换这三份文件，复用备份、锁、空闲检查、校验、回滚和就绪流程。模型调用层也发生变化，本轮将 llm.py 明确列入更新文件，另外 10 份范围外后端源码及 .env 保持原哈希。发布包装器独立审查无阻塞问题，复验已有发布事务测试 10 项通过。

2026-10-24 发布结果：

- `voonie-backend.service` active，公开 `/health/ready` 返回 ready、database=ok。
- 线上 SHA-256 与审查候选逐项一致：pet_agent.py `4514a87b74a8e626e9a68c6099504d35ef44aae054ff63138708c91cdaa66412`；pet_router.py `80f6821bb1fa44dd247edfcfd9d04a2c4fa688a85fb071576a9485d9cf8b6089`；llm.py `257f2c37c92a25e4fa5cfa34da5cb687c4b076b4385c28dcb5719bb9c9cfd084`。
- 原文件及数据库的服务器备份：`/opt/sites/vonnie.xyz/backups/flash-shared-20261024-075847-590810`。目录前缀沿用既有事务发布器，没有变更绘图模型。
- 切换前下载至 `outputs/chat-turns-20261024/rollback/` 并校验原三份代码、数据库备份和公开配置文件的哈希；SQLite 完整性检查通过，完整 .env 备份只保留服务器。
- 安装目标环境中的 OpenAI/DeepSeek Provider 均通过注入 MockTransport 的离线检查：当轮 quiet 传递、三次调用、历史角色顺序、当前 prompt 不重复历史、普通 JSON 两条消息；原有百科拦截、混合请求拒绝、纯表情和输出越界拦截也通过。没有真实付费模型请求。
- 发布回执：`outputs/chat-turns-20261024/backend-deployment-receipt.json`；独立线上复核：`backend-live-verification.json`。
- 本轮无客户端变更，未重新上传小程序、提交审核或正式发布客户端；继续使用开发版 1.0.5 即可访问新后端。

之后用同一组真实输入评估：“我就是想吐槽，不用给办法”“不想说了，别再问”“给我一个容易做到的小办法”“不是难过，是生气”“你说话太像客服”。另测夹带代码、天气查询与百科的混合请求仍拒绝。真实模型验证会产生原服务的调用费用，不能用本地替身通过代替该验收。
