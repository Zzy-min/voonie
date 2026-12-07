# 百炼语音识别接入记录

用户最终指定模型：`fun-asr-flash-2026-06-15`，北京地域。已配置到 Git 忽略的 `backend/.env`，明确设置 `ASR_PROVIDER=dashscope`。密钥未写入代码、测试、文档或发布包。此前评估的 Paraformer WebSocket 方案已被用户指定的模型替代，当前适配器只使用该模型的原生 HTTP 接口。

## 当前流程

录音结束 → 小程序上传原录音 → 服务端解码验证 → ≤220 秒且更小的 ADTS AAC 保留原字节；其他长分片选择更小的 FLAC 无损压缩，短分片使用 WAV → 私有 Base64 经 HTTPS 发送百炼 → 立即显示本地分段文字 → 后台独立整理校对，未被用户编辑时自动应用 → 用户确认 → 生成日记。AAC 使用自身采样率元数据，FLAC/WAV 为 16 kHz 单声道；不增加公网音频地址或付费自动重试。

## 最新状态：控制台排查与传输优化已部署（2026-10-18）

### 后续真机 40 秒录音仍等待约 26 秒

本节为最新进展，不以此前合成音频的 6.507 秒代替真机验收。线上 2026-10-18 22:48:21 的对应语音请求实际服务端耗时 **23,938.9 ms**：metadata 1.4、reserve 7.2、ASR 22,880.8、review 1,044.7、save 4.8。慢点仍位于 ASR 链路；旧日志未记录具体容器与云端内部阶段，因此尚不能区分此次云端发送慢或模型返回慢。

发现上一轮只对原始 ADTS AAC 直接使用紧凑数据；MP4/M4A 包裹的 AAC 仍会转成 FLAC。本轮补上经解码验证后的 MP4/M4A 音轨提取：固定 ffmpeg 参数 `-map 0:a:0 -vn -c:a copy -f adts`，不重新编码 AAC、不发送视频/封面/容器 metadata。非 AAC 音轨或不兼容的本地提取回退原有 FLAC/WAV，超过 220 秒仍分片，不重复发送整段原录音。**尚未确认该真机请求实际是否为 MP4/M4A，不能把这一路径遗漏认定为此次已证实根因。**

增加 `voice_audio` 数字/布尔日志（mp4、原大小、decode_ms、extract_ms、compact_aac）及 `voice_cloud` 日志（format、encoded_bytes、总耗时、TCP/TLS/发送体/响应头完成时刻），仅记录固定阶段和数字；HTTPX trace 不输出 info 对象、录音、转录、文件名、身份信息或凭证。

28 项定向测试通过，包含真实 ffmpeg AAC 音频包逐字节保留（去除 ADTS 传输头后比较）、非 AAC 回退与诊断隐私测试；两位审查通过。已备份并部署，就绪检查正常；备份 `/opt/sites/vonnie.xyz/backups/voice-latency-20261018-150245-792661`，线上 provider SHA256 `47fafe5abd36d76717f66cc88a6a78e8a7f4d8860f520b689ebbdecf19490068`，entries.py 未变。界面及 1.0.4 开发版不变，无需重新上传。

**最新真机验收：用户按要求重录后反馈首次显示约 7 秒。** 23:06:25–23:06:31 的新请求已确认 `mp4=True`，原始 277,928 字节，提取后的 AAC 279,274 字节，`compact_aac=True`；解码 76.2 ms、无重新编码提取 50.2 ms。云端调用 5,234.3 ms，其中请求体发送完成为 2,897.0 ms、响应头完成为 5,233.2 ms。服务器总耗时 **6,512.3 ms**：ASR 5,378.5 ms、内容检查 1,120.2 ms、保存 4.3 ms，HTTP 201。用户端约 7 秒与本次真实服务日志相符，已非合成音频推测。该手机确会返回 MP4 封装；此前未覆盖的紧凑 AAC 提取路径已实际命中。

这是新录音的一次真机验收，不能声称所有网络下均固定 7 秒，也不能还原上一条 26 秒请求未记录的内部细节。当前阶段已完成实际改善验证，无需更改 UI 或重新上传开发版。证据：`C:/Users/Lenovo/VolingBackups/voice-m4a-phone-7s-20261018.png`；数字记录 `voice-m4a-phone-evidence-20261018.json`。

本节更新下文“SSH 失败、计时尚未部署”的历史状态。通过用户打开的阿里云 Workbench 已登录同一服务器；未改变本机代理、云防火墙或 SSH 配置。SSH 日志只见连接被重置，尚不能定位本机直连失败的具体网络原因。

30 秒合成音频在服务器直接识别复现 30.572 秒，独立内容检查仅 0.821 秒。对请求逐阶段计时：WAV 示例共 39.345 秒，其中发送请求体到完成为 36.619 秒，返回响应头为 39.343 秒；FLAC 示例共 4.834 秒，其中请求体发送完成为 2.490 秒。解码约 0.06 秒、FLAC 压缩约 0.07 秒。请求体发送占主导，而非分段或文本整理。上述样本有网络波动，不能将单次数字视为稳定延迟。

保留原 ADTS AAC 避免上传膨胀后的 PCM/WAV；其他容器使用 FLAC，无损往返测试验证每个 PCM 样本一致。官方输入规格支持当前 Fun-ASR-Flash 的 AAC、FLAC Base64 输入：<https://help.aliyun.com/zh/model-studio/asr-model>。

最终以 **voling 服务账号**对同一份 30 秒合成 AAC 录音调用旧/新实现：旧链路 **31.189 秒**，新链路 **6.507 秒**，两次均为 104 字且识别文字完全一致，约减少 79% 等待。该结果只覆盖服务器识别链路，未计入手机上传、内容检查和渲染；手机端总耗时仍待复验。先前另一组同音频 WAV/FLAC 对照为 27.802/15.987 秒，进一步反映跨地域上传存在波动。

24 项后端定向测试通过，代码审查通过。两次部署均先校验线上原文件 SHA256、检查活动任务、备份代码与 SQLite 并完成 integrity_check，然后重启后端并检查 readiness；失败会恢复代码，不自动恢复数据库。最终备份：`/opt/sites/vonnie.xyz/backups/voice-latency-20261018-143119-635687`；首次修改前备份：`/opt/sites/vonnie.xyz/backups/voice-latency-20261018-142248-741566`。

最终线上校验和：entries.py `b6fafae855a0422a3db10c3255d32292d1713891e9f5196bfb072835ccf8a7ef`，dashscope_asr.py `9092ada4d038dbc85d413f5f1e2119bf924eff32f9dc90fd7cecc127f70d89b1`。后端 active、NRestarts=0，就绪检查 ready/数据库 ok。服务端阶段计时包含 metadata/reserve/asr/review/save，仅输出数值，不记录日记正文；正常新语音请求可在响应 Server-Timing 和服务日志中取得。

本轮只部署后端，无需重新上传小程序；当前开发版仍为 1.0.4，未提交审核或发布正式版。证据截图：`C:/Users/Lenovo/VolingBackups/voice-latency-server-verified-20261018.png`（裁去含临时会话标识的状态栏）。

- 原生接口：`/api/v1/services/aigc/multimodal-generation/generation`，`input.messages[].content[].input_audio.data`，读取 `output.text`。无需公开音频下载链接，不改用 OpenAI 兼容接口。
- 单次模型音频上限五分钟；另有 Base64 输入大小限制。因此长录音按最多 220 秒的 PCM 分片，在靠近低能量位置切分，每片实际 Data URI 再检查 10,000,000 字节上限。所有样本连续保留，不重叠；边界准确率仍需长录音实测。
- 成功但为空的静音片段不会丢弃后续有声片段；仅全部为空时返回明确错误。
- 限制两个已接纳请求；整体默认 90 秒超时。ffmpeg 仅允许 `pipe` 输入协议，取消时终止并排空管道。不自动重试付费请求，也不将失败伪装为成功。
- `auto` 模式保持旧的本地/OpenAI 选择逻辑；仅添加百炼密钥不会自动切换。明确配置 `ASR_PROVIDER=dashscope` 才会调用百炼；切回 `local` 可恢复本地识别。
- 该模型当前未开放原生润色，继续使用项目独立校对流程。无文本模型凭证时仅进行基础格式整理。
- 这是录完再识别。HTTP SSE 输出不等于手机麦克风实时流输入，当前没有宣称实现边说边显示。

## 已实际验证

使用先前生成的六条合成日常语音（每条约 5.76–8.66 秒），向百炼真实请求六次，均成功；没有上传用户历史录音，没有自动重试。

| 测试 | 字符错误 / 142 字 | 中位耗时 | 最大耗时 |
|---|---:|---:|---:|
| 同机 Whisper small/int8，beam=5 | 4 | 4.038 秒 | 4.436 秒 |
| 百炼 Fun-ASR-Flash | 4 | 0.553 秒 | 0.774 秒 |

百炼四个严格字符差异全部来自同义数字写法（“三／3”“十五／15”“七／7”）；“Voling”和口头停顿识别正确。耗时包含本机解码与网络往返；只有六条合成录音、每配置一次，不是实际手机端等待时间、真实口音准确率或服务器容量证明。

结果：`C:/Users/Lenovo/VolingBackups/speech-evaluation-20261018-local/bailian-fun-asr-flash.json`。

## 已授权部署与开发版上传

用户随后明确批准部署服务器并上传 1.0.4 开发版。实际完成：

- 安装服务器缺失的 ffmpeg 运行依赖；未进行整机软件升级。
- 备份线上代码、私密配置和 SQLite（一致性检查通过），备份目录 `/opt/sites/vonnie.xyz/backups/bailian-20261018-095306`。部署十个后端文件，私密配置经 SSH stdin 单独传递，不在普通代码包中。
- 服务健康检查 `ready`、数据库 `ok`，服务 `active`、自动重启次数 0。
- 使用实际 `voling` 服务账号和线上私密配置，对合成录音再执行一次真实识别及 AI 校对：模型正确，识别包含预期关键词，耗时 1.341 秒，校对模式 `ai`、成功，识别原文保留。该冒烟使用服务账号直接调用服务类，不冒称手机端完整 HTTP 录音验收。
- 后端相关回归 61 项通过；小程序 51 项通过，相关 TypeScript 类型检查通过。审核发现的分片大小、静音片段、输入路径限制和生产配置校验问题均已修复。
- 微信 CLI 返回上传成功：开发版 **1.0.4**，1,923,193 字节；另生成新预览码。未提交审核或发布正式版。上传回执：`C:/Users/Lenovo/VolingBackups/wechat-upload-1.0.4-bailian-20261018.json`。
- 最新源文件快照：`C:/Users/Lenovo/VolingBackups/release-1.0.4-bailian`；预览码：`C:/Users/Lenovo/VolingBackups/wechat-preview-1.0.4-bailian-20261018.png`。手机实录和电脑开发版加载仍需实际客户端验收。

## 配置

### 手机验收后的界面调整

用户手机实录 30 秒日记，确认识别与整理均正常，整体约等待 10 秒；随后要求保留原界面、直接显示整理后的文字。已按最新偏好移除新增校对、原文和应用建议面板，使用原有文本框。录音上传后等待校对结束再显示最终文字；失败时保留识别文字并提示，原始识别文本和修改记录仍存于草稿/后端。旧版本已保存且未被用户编辑的建议会自动迁移应用。

本轮只修改小程序，无需重启服务器。54 项小程序测试通过，原有范围的类型检查通过；开发者工具已渲染检查，未见运行异常。以 `--noImplicitAny` 额外启用严格检查时，项目仍有既有未标注回调类型，不作为已通过的检查声称。

已重新上传开发版 **1.0.4**（1,921,580 字节），回执 `C:/Users/Lenovo/VolingBackups/wechat-upload-1.0.4-auto-cleanup-20261018.json`；源文件快照 `release-1.0.4-auto-cleanup`。未提交审核或发布正式版。截图 `C:/Users/Lenovo/VolingBackups/record-auto-cleanup-layout-20261018.png`；本轮布局改动尚待手机复验。

```dotenv
ASR_PROVIDER=dashscope
DASHSCOPE_API_KEY=                  # 仅填写到 Git 忽略的本地/服务器配置
DASHSCOPE_ASR_MODEL=fun-asr-flash-2026-06-15
DASHSCOPE_WORKSPACE_ID=             # 可选；有值时使用北京业务空间域名
DASHSCOPE_ASR_VOCABULARY_ID=         # 可选，事先创建的热词列表 ID
DASHSCOPE_ASR_TIMEOUT_SECONDS=90
DASHSCOPE_ASR_MAX_PENDING=2
```

未设置 Workspace ID 时使用北京原域名 `https://dashscope.aliyuncs.com`；本次真实调用已验证可用。密钥如果已在聊天或其他公开位置出现，应在控制台轮换后替换环境配置。

## 官方依据

- [模型支持与输入规格](https://help.aliyun.com/zh/model-studio/asr-model/)
- [Fun-ASR-Flash 原生 HTTP API、Base64 与响应字段](https://help.aliyun.com/zh/model-studio/fun-asr-flash-recorded-speech-recognition-http-api)

## 发布边界

## 最新修复：首次显示速度与分段（2026-10-18）

本节替代上文“等待自动整理后显示”的客户端行为。识别上传返回后，立即按标点、句长生成空行分段并解除输入锁定；AI 纠错在后台执行，结果再次经过分段处理后自动应用。用户已编辑、账号变化、页面卸载或请求过期时，不覆盖输入。原始识别文字继续保留，录音页布局不变。

57 项小程序测试和受影响文件 TypeScript 检查通过，两位代码审查无阻断问题。开发者工具渲染无异常，截图已目视确认有段落空行：`C:/Users/Lenovo/VolingBackups/record-fast-paragraphs-20261018.png`。分段为标点与长度规则，并非语义分段；没有标点的长句可能仍为一段。

开发版 **1.0.4** 已上传成功，1,922,302 字节；回执 `C:/Users/Lenovo/VolingBackups/wechat-upload-1.0.4-fast-paragraphs-20261018.json`。源文件和 SHA256 快照 `C:/Users/Lenovo/VolingBackups/release-1.0.4-fast-paragraphs`；新预览码 `C:/Users/Lenovo/VolingBackups/wechat-preview-1.0.4-fast-paragraphs-20261018.png`。未提交审核或发布正式版。本轮仅修改客户端，无服务器重启。

首次显示仍包含音频上传与 ASR 耗时；本轮 SSH 连接被远端关闭，未取得新的服务器阶段耗时日志。不能声称已测得手机端加速秒数，需手机重新录制验收。

## 原部署范围

### 首次文字约 26 秒：进一步排查与局部修复

用户明确反馈是停止录音到首次文字显示约 26 秒，分段与转换效果可接受。客户端源码确认 `handleRecordFinished` 在上传前调用 `canGenerateDiary`，后者串行等待 `initSession` 内 `/auth/me` 和自身第二次 `/auth/me`。本轮去掉上传前的资料预检；上传接口继续执行身份鉴权，401 仍按原逻辑刷新凭证，账号切换期间的上传响应和重试增加会话版本保护。

上传记录最近一次的 `totalMs`、上传进度达到 100% 的 `sentMs`、状态、重试次数与固定服务端阶段名/数值，仅保存在本机 `voling_voice_last_timing` 并输出数字诊断日志。不含正文、音频、路径、用户标识或凭证。进度达到 100% 只代表客户端发送进度，不等于服务端收齐或处理完成。

本地后端新增 `Server-Timing` 阶段（metadata/reserve/asr/review/save）和数字日志；**尚未部署**。OpenSSH 默认握手、IPv4、指定 KEX，以及 Paramiko 回退均未完成 SSH 握手，无法取得近期服务端阶段日志。HTTPS `/health` 200、数据库 ok，一次本机请求约 1.64 秒；这不是手机上传/ASR 耗时证据。未更改整机网络或代理设置，不能把全部 26 秒归因于重复资料查询。

客户端 60 项测试和正常 TypeScript 检查通过；后端 entries 测试 12 项通过，审查通过。开发版 **1.0.4** 上传成功，1,923,056 字节；回执 `C:/Users/Lenovo/VolingBackups/wechat-upload-1.0.4-upload-latency-20261018.json`；源码快照 `C:/Users/Lenovo/VolingBackups/release-1.0.4-upload-latency-20261018`。没有提交审核或发布正式版。首次文字耗时主瓶颈仍未确诊，手机加速效果尚未验证。

部署需包含本次云端适配器和前一阶段独立整理流程的后端文件；微信开发版需包含录音页及 API 的修改。保留当前线上文件、配置和数据库备份后再切换。私密环境文件与密钥不进入普通代码包。若云端连接或鉴权失败，先保留录音并显示明确错误；人工切回本地识别，不自动重复付费或删除录音。
