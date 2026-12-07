# 三模型最终对照与部署候选选择

用户要求百炼Qwen 2.1 Turbo、Seedream 4.0、Seedream 5.0 Flash再对比一次并选出部署候选，已批准最多9张、预算上限¥1.50。此次先给出测试结果及推荐，不自动切换线上。

需求与资源：deploy/compare_three_diary_models_20261020.py复用前一双模型对照的同一匿名日记、坐姿/行走/煮面三个分镜和完整提示构建，仅扩展第三模型；复用匿名头像，不新建人物图、不读真实日记。共同prompt/reference字节、精确2048×1536、单图、无水印完全相同，全部省略seed。Qwen开启direct提示增强及思考；Seedream4.0与Flash为standard提示优化。各厂内部增强机制不同，不宣称内部推理参数相同。

费用按当前官方标准价估计：Qwen0.10、4.0 0.20、Flash0.12元/张，各3张共¥1.26。执行前计划及每次预留记录落盘，固定最多9POST，不重试已提交请求、不模型fallback。输出目录排他创建防重复；HTTPX只在该客户端绑定IPv4并关闭连接重试，不改系统网络/代理。先做不计费的无鉴权GET检查，全部完成后九POST在一个开始窗口发出，每模型最多3并发，记录启动偏移。单请求180秒总上限，失败也不自动追加费用。

判定顺序在查看输出前固定：先核实实际输出/model/尺寸/共同输入哈希，再逐图检查地点物件、坐/走/搅面动作、看窗外/看天空/看锅视线、疲惫/开心/放松表情以及发型、发带、耳饰、针织裙一致性。错场景、姿态视线没有变化、服装明显替换等优先作为质量缺陷；质量接近时比较平均/最慢时延与单价。不能用单次3图评估P95或承诺高峰稳定性。平台排队/推理不可从POST耗时完全拆开，不把网络失败或下载时间当生成质量问题。

输出只存隔离backups目录，含匿名图、payload、prompt、request_id、usage、耗时、SHA，不记录Authorization或Key。执行前后比对生产配置与关键源码SHA，原文/小程序UI/1.0.4不变；没有已获授权的正式模型切换。

本地6项离线测试通过：三家共同输入一致、Flash参数兼容、9POST/126分、预算不足零请求、预检失败零POST、超时不重试、同目录禁止重跑、凭证不落盘、返回模型不匹配不能通过。独立代码/Python审查后再执行本轮付费生成。

部署候选说明：此轮为统一输入的供应商生图能力比较，生产的参考选择、身份图缓存、规划和重绘链路仍须核对，不能仅切换provider却假定仍使用此轮同一参考/提示流程。若获准切换，先备份并做服务/组包检查，真实日记质量和手机总等待另行验收。失败不自动再次收费重绘。

价格来源：[火山官方模型价格](https://docs.volcengine.com/docs/ark/model-pricing?lang=en&redirect=1)、[百炼北京单价](https://help.aliyun.com/en/model-studio/qwen-image-2-1-turbo)。

## 最终结果与选择

2026-10-20 本轮9次生成全部成功，没有补发、重试或模型回退。九次请求在37毫秒内启动；各场景三家完整提示词SHA及参考JPEG字节SHA一致，下载后9张原图SHA均与服务器记录一致，实际尺寸均2048×1536。两Seedream响应返回的模型版本与请求一致；Qwen请求固定qwen-image-2.1-turbo，响应未提供model字段，不将其描述为响应确认。服务器执行前后配置、两个provider和prompt_builder哈希比对记录为production_unchanged=true。

| 模型 | 坐姿持杯 | 行走看晚霞 | 低头搅面 | 单图平均（含下载） | POST平均 | 估算单价 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 百炼Qwen 2.1 Turbo | 24.923秒 | 25.295秒 | 29.945秒 | 26.721秒 | 26.031秒 | ¥0.10 |
| Seedream 4.0 | 25.693秒 | 26.618秒 | 31.226秒 | 27.846秒 | 26.937秒 | ¥0.20 |
| Seedream 5.0 Flash | 15.575秒 | 15.614秒 | 25.709秒 | 18.966秒 | 12.983秒 | ¥0.12 |

POST包括网络、供应商排队及处理，不能拆解为纯推理时间。Flash第三张POST为12.291秒、下载13.405秒，总计25.709秒；该慢项主要出现在本次下载阶段。三图并发各组最慢完成时间：Qwen29.945秒、4.0为31.226秒、Flash25.709秒；整组九图墙钟31.262秒。这些均非手机日记端到端耗时，不能将单图平均当作三图日记总耗时。

按已核实公开单价，本轮预留/估算费用¥1.26（Qwen ¥0.30、4.0 ¥0.60、Flash ¥0.36），在用户¥1.50上限内；未核对平台实际账单及优惠抵扣。

### 逐图目视检查

以下为人工目视判断，不是自动评分或用户真机验收。已查看完整九图拼图及头像参考，并打开Qwen搅面、4.0坐姿、Flash坐姿原图检查重点细节。

| 场景 | 百炼Qwen 2.1 Turbo | Seedream 4.0 | Seedream 5.0 Flash |
| --- | --- | --- | --- |
| 侧坐、持杯、看窗外、疲惫 | 坐姿/单手杯/闭合电脑出现；身体偏正面，眼神侧移而非明确转头，疲惫表达弱 | 侧身单手持杯、双膝弯曲明显；抱膝蜷坐偏夸张，电脑打开，疲惫不明显；发带位置变化 | 侧身转头看窗外、皱眉与情绪变化较明显；普通坐姿更自然，但双手持杯且电脑打开，未严格执行单手与合盖细节 |
| 向左行走、抬头、开心 | 迈步/抬头/笑容出现；针织裙变成长至小腿的款式 | 向左迈步、抬头笑容明确；针织裙保留，水彩笔触较柔 | 向左迈步、抬头笑容明确；发型、发带、耳饰与针织裙保留，背景较完整 |
| 搅面、低头看锅、放松 | 面锅、筷子、煎蛋和持筷动作出现；人物仍看镜头，违反核心视线要求 | 持筷拨面、低头看锅、轻微笑容和煎蛋出现；接近提起面条动作 | 持筷拨面、低头看锅、轻微笑容和煎蛋出现；接近提起面条动作 |

三家均保留了深棕卷发、奶油针织服装、琥珀耳饰、酒红发带等身份线索，未出现三图相同姿势照搬；但仅凭单人三图不能证明一般人物一致性。4.0的发带位置变化、Qwen裙长变化，以及两Seedream首图的电脑开盖等缺陷均保留，不报告“全部细节通过”。

**最终部署候选选择：Seedream 5.0 Flash（doubao-seedream-5-0-flash-260915）。** 本轮对关键动作、视线与表情的遵从优于Qwen，与4.0接近；单图平均含下载比4.0少约31.9%，公开单价低40%。Flash单图平均比Qwen少约29.0%，每张贵¥0.02，优先换取核心动作/视线表达改善。质量细节并非全部胜过4.0，因此4.0保留为可人工回滚的候选，而非默认再收费重画。Qwen不作为当前主生图部署首选。

历史边界：10月19日Flash另一组三张为13.6～15.6秒，但更早一次真实任务曾出现单图173～194秒、总约200秒。结合本轮只能确认当前样本较快，不能确认全天高峰稳定、P95或真机效率已修复。本轮9张额度已用完，不再追加收费验证。

## 部署准备边界（尚未实施）

当前线上仍是Qwen。此次批准明确先提供结果与推荐，不自动切换线上。要复现对照效果，须先适配生产流程，不能只改环境变量：

1. 统一首次生成、单图重绘与日记重绘的身份参考及场景提示路径。当前scene_prompt_required分支影响comic_job、panel_retry_job、diary_router和image_gen_service；Ark没有该marker，直接切换会走旧参考流程，可能继承旧图姿态。独立头像优先级、用户明确人物参考优先规则及场景动作提示均需保留。
2. 将身份图缓存指纹和启用条件改为当前真实provider/model；现代码绑定DASHSCOPE_IMAGE_MODEL与DASHSCOPE_IDENTITY_ENABLED，不能直接给Ark加marker就认为完成。模型变化时隔离缓存，避免复用另一模型/旧场景图。
3. Ark请求需明确2048×1536、standard提示优化、无水印，以及Flash不支持字段的排除；当前生产是size=2K且未显式设置提示优化，并使用b64_json响应，本轮对照为url。尺寸/响应方式应明确验证，图像下载与落盘应单独记录耗时；不把本轮13秒下载等同于生产必然相同。
4. 本地检查首次建图、缓存命中/失效、首次生成和各重绘入口；保留现有绘图超时、原文保存、失败终态及已提交POST不自动重发规则。新增人物建图通常额外一张，按Flash单价约¥0.12/次缓存未命中，须在部署确认中写明。
5. 获准后在无活动任务时备份源码、受限配置和SQLite一致性快照，保存本机备份后部署；启动/就绪及数据库检查失败则恢复快照与原Qwen配置。保留本地无关改动，UI和1.0.4版本不变。
6. 再由用户进行真实日记验收，分别记录规划、身份缓存、各图POST、下载/存储和手机完整呈现耗时，并检查地点/物件/姿势/表情/视线与身份一致性。传给火山的是真实绘图提示及参考，必须在部署确认中说明。不能用匿名API对照替代真机验收。

本轮证据：C:/Users/Lenovo/VolingBackups/tri-model-comparison-20261020-115218，包含summary.json、plan.json、production-check.json、每图payload/result/reserved、prompt、参考图与原图。服务器对应/opt/sites/vonnie.xyz/backups/tri-model-comparison-20261020-115218。

![九图同条件对照](C:/Users/Lenovo/VolingBackups/tri-model-comparison-20261020-115218/comparison-sheet.png)

## 共享提示词本地候选（2026-10-20，未部署）

用户选择尽量使用Flash，并要求Flash与4.0共用一套提示词。候选已落地：Ark增加ARK_IDENTITY_ENABLED开关，启用后Flash与4.0均走现有同一个build_panel_prompt(scene_first=True)，包括场景、动作、视线、表情、身份及画风约束，不复制两套模板。首次生成、异步单图重试、同步日记重绘通过同一个provider marker使用独立头像，避免用旧日记场景锁住姿态。默认开关false，不擅自改变既有运行模式。

给定同一分镜和参考图片，两模型发出的完整prompt及reference字节一致；API参数只保留模型兼容所需差异（Flash省略stream与sequential_image_generation；4.0使用旧单图字段）。启用后两模型均明确2048x1536、standard优化、无水印，不发送seed。保留生产既有b64_json返回方式；这与匿名九图对照的URL返回方式有差别，因此仍需真机复核耗时与质量。

自动人物图使用当前provider/model的缓存指纹，Ark开关不再继承百炼启用状态，也不再借用DASHSCOPE_IMAGE_MODEL指纹。切换Flash/4.0会分开缓存并在未命中时重新建图；这不是保证切换模型后自动人物图字节相同。用户明确提供的同一头像按原规则优先传递。缓存失效时的额外人物图费用仍须计入部署授权（Flash标准价约¥0.12/张）。

显式IMAGE_PROVIDER=ark缺少Ark凭证会启动校验失败，避免静默选到其他厂商；启用独立头像仍要求ARQ_INLINE=true。付费POST保留attempts=1，失败不自动切另一模型；保留现有原文保存、绘图超时与任务终态。新增ark_image_post_ms及仅URL结果时的ark_image_download_ms阶段日志，不写提示原文或Key。

运行时局部改动：backend/app/core/config.py、backend/app/providers/image.py、backend/app/services/image_gen_service.py。测试增加backend/tests/test_flash_identity_flow.py，并在conftest.py屏蔽本地ARK_IDENTITY_ENABLED，全部HTTP使用MockTransport。测试先证实旧实现缺少新路径，再修改：相关suite90 passed、3项已有依赖弃用警告；新增8例涵盖两模型相同输入、两个模型的真实job和两个重绘入口、缓存模型失效、显式参考优先、禁用状态隔离及配置校验。5个修改/新增Python文件AST解析通过。代码与Python独立审查无阻断；Python审查另复跑8项新增和34项回归通过。未获得有效全包lint/typecheck通过结论（已有格式差异，ruff/mypy未安装）。

部署选项已准备在deploy/flash-shared-prompts-20261020.env，仅3个键：IMAGE_PROVIDER=ark、ARK_IMAGE_MODEL=doubao-seedream-5-0-flash-260915、ARK_IDENTITY_ENABLED=true。此文件不是完整配置，不能覆盖服务器.env；获得部署确认后只合并指定键，凭证保留服务器。4.0共用相同代码与开关，回滚可改模型为doubao-seedream-4-0-250828；若候选路径本身失败，恢复部署前3个文件与原配置。部署前仍须核对线上与本地差异、备份数据库/配置/源码、确认无活动任务并保存本地备份。

本轮没有新增云端收费请求，没有更改本地或线上.env、没有上传或发布小程序；UI与1.0.4版本不变。线上切换及真机质量尚未验证。

收尾验证：仅对本轮新增的test_flash_identity_flow.py进行Black格式整理，其Black检查通过，8项新增测试再次通过；未对含历史改动的运行时文件执行整文件格式重写。

## 已授权部署完成（2026-10-20，北京时间）

用户明确确认“部署，Flash为主”。已部署共用提示词候选，实际运行进程环境核验为IMAGE_PROVIDER=ark、ARK_IMAGE_MODEL=doubao-seedream-5-0-flash-260915、ARK_IDENTITY_ENABLED=true；4.0保留为人工回滚模型，无自动跨模型重画。systemd服务active；公网https://vonnie.xyz/health/ready返回HTTP200、status=ready、database=ok，线上SQLite integrity_check=ok；部署后核验时active_jobs=0。3个运行时文件SHA与候选manifest逐项一致，6个受保护依赖文件未改动。

部署前核对发现线上config.py比本地多HARDWARE_ENABLED及HARDWARE_AUTO_COMIC_ENABLED，实际配置候选以线上原始字节为基准，仅修改Flash配置所需四处并保留两字段，未整文件覆盖本地差异。候选3文件实际SHA及环境变更见本机switch-record/receipt.json，部署配置SHA因此与本地工作区原文件不同。

部署脚本deploy/deploy_flash_shared_20261020.py先prepare（服务不停，生成SQLite一致性快照及源码/配置备份），本机下载校验后上传ACK；apply持服务器非阻塞独占flock，校验原始及备份SHA后停服，再确认无绘图/有效语音处理任务，补充停服时SQLite快照，原子替换3个源码并只合并.env的3个模型键。以服务用户voling执行MockTransport配置及两Seedream组包检查后启动，并核对真实进程环境；失败恢复原源码/env，不覆盖原数据库。脚本及测试Black检查通过，8项部署测试通过，覆盖ACK门禁、仅3键合并、基线变更拒绝、数据库不写、离线及运行时失败回滚、锁冲突和异常释放；代码/Python独立审查通过，Linux实际双进程锁冲突检查通过。

服务器完整备份：/opt/sites/vonnie.xyz/backups/flash-shared-20261020-042508-387479（目录时间戳为UTC）。完整.env仅在服务器权限0600备份，未下载密钥。本机专用目录：C:/Users/Lenovo/VolingBackups/flash-shared-20261020-121542，ACL仅当前用户与SYSTEM；rollback含部署前源码、数据库、非敏感配置摘要和清单，switch-record含停服时数据库快照及部署回执。两份SQLite快照均已本机哈希/完整性核验，且部署前本机备份确认完成才执行切换。

本轮收费生图请求0次；没有上传小程序、修改UI、版本或系统网络。当前1.0.4客户端可直接验收新后端。仅确认部署及不计费门禁成功，真实日记姿势/表情/视线和手机端完整耗时仍待用户验收；首次自动人物图建图、缓存失效或重启后会额外生成1张，按Flash公开价约¥0.12，已在此次部署确认中说明。

## 真机反馈与自然表情候选（2026-10-20）

用户已反馈“官方角色32秒，自定义角色48秒，质量可以”。按两次任务先后对照服务器日志：任务完成约22.07秒及33.05秒；规划6.780/6.366秒，审核0.766/0.877秒，插图并发处理14.398/14.907秒，每次3张；后一次另有人物建图10.437秒、cache_hit=0。手机与任务完成时间差仍未分段，不能全部归因模型。

用户补充“无表情比较僵硬，其他都还好”。当前中性头像只用于身份，成图已要求不复制参考表情，但平静神态缺乏具体描述；这是提示词可改进点，尚不能据此确认僵硬的唯一成因。

本地最小候选只修改backend/app/services/prompt_builder.py的scene_first人类成图分支：平静或无明显情绪时眉眼、眼睑、嘴角、面部肌肉自然放松，避免呆滞凝视或紧绷；不强制微笑，明确本张动作指定的表情、视线、闭眼优先，不添加原文未表达的情绪。Flash和4.0继续共用这一份完整提示。动物及旧提示分支不增加人类表情要求；头像规则、缓存、模型、UI、版本均不改。

新增backend/tests/test_natural_expression_prompt.py共6例（先观察旧实现5失败1通过，再修改后全绿），覆盖有/无参考图、疲惫/闭眼/开心优先和动物排除；与身份、缓存、两模型组包及job回归共58 passed、3项既有依赖警告。两次独立审查无阻断，Python审查另复跑自然表情及Flash共用路径14项通过，新测试Black与有效Pylint错误检查通过。测试仅确认文案和路径，实际神态改善待出图验收。

该自然表情候选尚未部署，未新增收费出图；此条为上线后的新提示词变更，按用户AGENTS.md外部写入边界等待单独部署确认。拟只备份及更新prompt_builder.py并短暂重启；若重启，进程内头像缓存会失效，后续真实生成可能按既有规则补建一张人物图。

## 自然表情修正版已部署（2026-10-20，北京时间）

用户已明确批准“部署自然表情修正版”。仅更新backend/app/services/prompt_builder.py，部署后SHA为907cd62b884cbc9564e93a3a0ac86eaba4d513994f10730da36a1d57a8a4a117。其余8个运行时保护文件及.env哈希保持，实际进程仍为Ark/Seedream 5.0 Flash、ARK_IDENTITY_ENABLED=true。服务active，公网就绪HTTP200/status=ready/database=ok，线上SQLite完整性检查ok。此次没有上传小程序、改UI或执行收费出图。

部署复用先前独占锁、备份、本机ACK、停服后再次校验空闲/基线、离线验证、就绪/真实进程验证及失败回滚门禁。新增update_environment=False模式，.env不进入原子写入或回滚列表，后置检查环境哈希不变；单文件wrapper只把prompt_builder.py列为写入目标，其他运行时均受保护。新增成功/失败两例保证只写该prompt且.env内容及mtime不变；10项部署测试加6项表情测试共16 passed，两次独立审查无阻断，Black检查通过。实际服务器以voling用户执行两Seedream MockTransport组包及自然表情断言，无云端生图请求。

服务器备份/回执：/opt/sites/vonnie.xyz/backups/flash-shared-20261020-082010-726546（复用runner命名，时间戳UTC）。本机：C:/Users/Lenovo/VolingBackups/natural-expression-20261020-161934，含候选、审阅diff、部署回执及rollback源码/数据库/非敏感配置摘要，ACL仅当前用户与SYSTEM；完整.env留服务器0600备份，没有下载密钥。部署前本机快照SHA和SQLite完整性核验通过后才确认apply；停服时补充快照SHA与本机数据库快照相同（dc862b6a82ddf1e337ef15d8f62dbfdc0b5fa4a2bc39b768bf2756ac48f908a7）。

本次仅确认部署和不计费校验成功，自然神态的实际改善仍待当前1.0.4下一次生成验收；不把提示词断言通过视为出图效果已通过。重启后进程内头像缓存按既有规则失效，下一次自定义人物生成可能补建头像，已在本次部署批准中说明。

## 微信开发版上传完成（2026-10-20，北京时间）

用户随后要求“上传部署”。已复查服务器仍运行Flash与自然表情SHA907cd62b884cbc9564e93a3a0ac86eaba4d513994f10730da36a1d57a8a4a117，内部ready/database均正常；无需再次重启或重复部署后端。小程序node --test miniprogram/tests/*.test.mjs共60 passed。与上次1.0.4上传快照相比，录音页三文件、api.ts、transcriptLayout.js、project.config.json六项关键文件SHA均相同，本轮没有改小程序源码或UI。

通过已安装的微信官方CLI，以AppID wxc57365e385acdbb2上传开发版1.0.4，版本说明为“Flash主用、共用场景提示词及自然表情修正，保留现有界面”。CLI退出0并返回“√ upload”，平台info-output回执总包大小1,923,056字节（显示1.8MB）。上传前后144项运行时源码/配置/资源哈希核对未变。该说明描述客户端所连接的线上后端效果，不表示这些生图模型逻辑已打进小程序包。

本机证据目录：C:/Users/Lenovo/VolingBackups/wechat-1.0.4-natural-expression-20261020-163112，含平台upload-receipt.json、upload-confirmation.json、source-manifest.json及六个关键文件快照。本次仅上传开发版，没有提交审核、发布正式版或新增云端收费出图。新包手机端加载及自然表情视觉改善仍待真实生成验收。
