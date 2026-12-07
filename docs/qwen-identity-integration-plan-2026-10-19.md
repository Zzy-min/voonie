# 百炼独立人物参考接入计划（本地候选，2026-10-19）

需求：人物一致、场景动作按原文改变、UI和1.0.4不变；生产保持Seedream4.0，当前不进行新增付费调用/部署。

资源：新增identity_portrait_cache.py；ImageGenService实例持有缓存；comic_job按provider启用独立人物图；config新增默认关闭开关；entries记录角色id/version；me数据删除时清空当前服务用户缓存。无数据库迁移。

数据流：规划审核 -> 若显式用户参考则保留语义；否则仅百炼且开关启用时，根据人物外貌/bible/画风生成纯背景身份图 -> 同用户同设定缓存 -> 全部分镜独立并发引用该身份图。绝不把生成后的日记场景写回身份缓存。Seedream默认流程不变。

缓存：进程内最多16份，JPEG归一化至1024边、单份最多1MB；TTL取现有临时文件TTL与1小时的较小值，不随命中续期。key覆盖owner、字符快照、seed、style、模型和算法版本及已保存角色id/version。并发建图去重；最多2个inflight；错误冷却120秒，不自动重试付费。该版本仅用于当前单进程inline服务，不支持跨worker共享。

状态：miss -> generating -> ready -> expired；error -> cooldown ->可由下一明确请求重试。取消等待者不重复创建已发出的付费请求；清理用户数据时取消其生成并移除缓存；原文保留，生成失败明确failed而非宣告成功。

验证：用户隔离、设定/画风/模型/版本失效、TTL不续期、LRU容量、并发只调用一次、取消等待者、失败不重试/冷却、用户删除、输出尺寸/格式校验；worker验证不调用旧参考查询、所有分镜共用人物设定图；Seedream已有测试回归。单次建人物图计入独立耗时，不能把缓存命中时间当冷启动总耗时。

隐私：身份图仅内存存活，不落库、不暴露media链接；不发送真实日记内容生成身份图；清除用户缓存后不再回填。默认关闭、不部署、不付费；独立代码审查后再准备具体上线候选。

## 实现与本地验证结果

已完成独立身份缓存、生成与两类重绘入口接入、保存角色id/version、删除用户/指定角色时撤销对应缓存。开关DASHSCOPE_IDENTITY_ENABLED默认关闭；当前生产未部署此候选，不切换模型。

实际inline worker在不同线程中创建不同asyncio.run循环。初版直接共享asyncio.Task、call_later在短命循环调度，以及用户撤销传播CancelledError的风险已通过审查复现并修正：现在共享concurrent.futures.Future，状态由threading.Lock保护，各调用loop独立wrap_future；TTL通过daemon Timer/weakref主动清理，不依赖jobloop；撤销转换为IdentityPortraitUnavailable受控失败，再线程安全取消底层生成；单角色删除只按character_id scope清除，不影响其他角色。不存在回写旧场景图片的路径。

本地专项15通过；相关生成、参考、条目、账户、清理、超时回归总计101通过，3项既有依赖弃用警告。py_compile及范围内diff whitespace检查通过。独立代码/Python审查复核通过。未声称全量lint通过。

候选快照：C:/Users/Lenovo/VolingBackups/qwen-identity-candidate-20261019。隔离目录 /tmp/voonie-qwen-identity-candidate-20261019。文件SHA与manifest匹配，执行前已检查core/config、ImageGenService、cache、prompt_builder、imagefactory和DashScopeImageProvider实际加载候选源码，默认媒体目录也位于临时隔离目录。providers包含__init__.py，需完整复制本地providers的.py文件，避免namespace回退线上旧版本；初次导入路径检查已拦截并修正此问题，拦截时未付费调用。

用户新批准隔离验证4张、硬上限¥0.50。runner evaluate_qwen_cached_flow_20261019.py 预留每次¥0.10，最多4次，失败不重试；2项独立runner mock测试通过。只使用匿名人物和合成办公/小吃摊场景。结果将存服务器backups/qwen-cached-flow-20261019，不写生产配置或数据库。

## 实际新流程隔离云端结果（不切换生产）

run evaluate_qwen_cached_flow_20261019.py 已完成，实际4次生成预留¥0.40（上限¥0.50，实际账单抵扣未核验）。冷缓存身份生成/归一化9.823秒；两个场景并行含本地fit/存储14.686秒；另一次asyncio.run命中人物缓存0.000秒，单场景渲染13.354秒。首次人物+两图总约24.5秒，不含日记规划/审核、手机上传/轮询/显示，不能承诺真机24.5秒。

逐张查看人物图、冷办公/冷小吃摊、暖小吃摊：人物设定图为纯背景完整单人，两个新场景分别出现办公桌/代码屏幕/透明水杯/扶椅背和户外摊车/暖灯/蒸汽/双手外卖盒，没有沿用同一旧窗边背景；人物长卷发、奶油针织裙、耳饰、酒红发带保持。办公室仍出现禁止的盆栽，恍然表情不够明确；饭盒细节有偏差，不算所有语义约束全面通过。暖缓存生成用同一scene和seed，画面近乎一致属有意控制变量；calls.json确认新发出第4次生图，未缓存或复用整张场景图。

三张场景调用的reference_sha256相同，人物图仅生成一次，已实际验证跨两次asyncio.run的缓存命中。不是仅用脚本手工传图的旧对照。

本地结果 C:/Users/Lenovo/VolingBackups/qwen-cached-flow-20261019；服务器 /opt/sites/vonnie.xyz/backups/qwen-cached-flow-20261019。候选代码仍未写入生产app目录，生产IMAGE_PROVIDER保持auto/Seedream4.0。当前状态：可审阅的本地候选+隔离云端结果，待用户批准部署后才做真实日记/手机验收。

## 待部署候选（须用户批准，尚未执行）

部署器deploy/deploy_qwen_identity_20261019.py已准备并通过独立审查，目标9运行文件含新cache模块；线上基线SHA已只读核对。部署候选 C:/Users/Lenovo/VolingBackups/qwen-identity-deploy-candidate-20261019 含运行文件manifest和baseline，不含API Key。备份旧代码、env及SQLite后启用IMAGE_PROVIDER=dashscope和DASHSCOPE_IDENTITY_ENABLED=true；runuser校验开关/工厂、ready检查；失败恢复原代码/env和所有者权限。

已向用户展示实际办公与小吃摊输出，并明确尚有盆栽/饭盒/表情细节偏差、不包含真机完整等待，正请求是否切换线上验收。首次、缓存过期、重启或被容量淘汰可能额外生成一张身份图，单价约¥0.10；进程内缓存不承诺跨重启复用。

## 已获授权部署：2026-10-19 17:30（北京时间）

用户明确批准部署切换并验收，包含独立人物建图新增费用、最多1小时内存缓存及发送绘图提示/参考至百炼。UI和1.0.4保持不变，没有重新上传。

- 部署器通过9文件候选manifest与线上基线SHA检查，停服前后二次确认无运行中的日记/语音任务；无数据库迁移。
- 服务器备份 /opt/sites/vonnie.xyz/backups/qwen-identity-cache-20261019-093015-356951，保存旧代码、env、一致性SQLite和回执；integrity ok。
- 本地备份 C:/Users/Lenovo/VolingBackups/qwen-identity-cache-20261019-093015-356951，保存旧代码、SQLite、baseline及receipt；本地integrity ok。env和凭证仅留服务器受限备份。
- 九份部署后运行文件SHA与批准候选manifest一致。
- 服务voonie-backend.service active，PID1960988，Application startup complete。
- 从服务进程环境核实IMAGE_PROVIDER=dashscope、DASHSCOPE_IMAGE_MODEL=qwen-image-2.1-turbo、DASHSCOPE_IDENTITY_ENABLED=true。
- 公网 https://vonnie.xyz/health/ready 返回ready、database ok。
- 尚未有本次部署后的真机质量结论。已请用户新建日记，用之前相同文字/角色验收地点、动作、物件、人物一致性与完整耗时，避免读取旧任务结果。首次可能建人物图，命中缓存前后耗时应分别统计。

回滚：先确认无活动任务，停止服务，恢复备份代码及env并恢复原所有者权限；新增cache helper可移入回滚目录保留，恢复服务并核验ready。不得删除真实日记或把部署成功写成真机质量通过。

## 第一次上线真机：34秒，场景通过但动作/表情未通过

用户反馈34秒，场景符合但人物姿势、表情缺少变化。对应部署后任务09:33:18 UTC创建、09:33:50.752177完成，数据库done；日志planning6644ms、review767ms、identity_portrait9653ms(cache_hit=0)、rendering14865ms(3张)、job_total31963ms。手机端和服务端口径不同。

只读对照分镜和输出：分镜明确第一张坐在桌前、侧头看窗外，第二张走出楼门并抬头看云，第三张捧饭闭眼。实际前两张仍是接近正面站立展示人物；第三张手部、低头闭眼有所变化。不将场景改善或34秒写成动作/表情质量通过。

输入还有混合设定：当前appearance_prompt同时含外貌以及柔和眼神、慵懒优雅气质、窗边侧逆光、自然光等表情/环境/风格约束。此类混合设定可能持续影响动态场景，但具体影响未通过独立对照隔离，不称为已证明唯一根因。没有修改用户保存的人物设定。

本地修正候选（未部署）：identity_spec schema2，人体参考改为头顶至锁骨头像，不生成全身站姿；scene_first明确参考不锁定表情、视线、身体动作、镜头。27项相关测试通过，独立审查通过。

用户新批准最多3张、预计0.30元、硬上限0.50元的匿名动作验证。evaluate_qwen_pose_20261019.py继承受审预算器并限制3调用，失败停止不重试，2项模拟测试通过；候选在/tmp独立namespace加载路径与SHA检查通过，未改生产配置。原全身参考版仍在生产，schema2尚未上线。

动作验证结果：头像参考+明确坐姿+明确行走共3张均生成。逐图查看：第一场景真实坐在椅上、腿弯曲、持杯、身体侧向，嘴角明显微笑；但仍看镜头，没有执行看窗外的要求。第二场景出现明显迈步、前后分开的腿、随步伐移动的手臂，笑容较头像明显；视线向天空的程度不充分。身份和服饰基本保持，人物动作与表情有改善，但视线严格要求未通过。不能称完全调好或等同真实角色验收。

本轮不再追加付费、不自动上线头像方案。服务器输出backups/qwen-pose-check-20261019，本地VolingBackups/qwen-pose-check-20261019，含head-reference/pose-1/pose-2/calls/summary。实际账单未核验，按单价估计0.30元。后续如继续，需要先让用户审阅结果与剩余缺陷，而非再次宣称匿名两图通过即可上线。

## 后续本地候选：分离角色外貌与动态条件（schema 3，未部署）

需求：用户要求继续针对百炼调整，使本次分镜的地点、姿势、视线、表情不再受角色中固定场景/神态词干扰。保留用户保存的原始人物描述、UI、1.0.4版本，以及默认Seedream提示路径。

代码：新增services/identity_prompt.py，本地规则投影同时用于identity_portrait_cache.identity_spec和prompt_builder的scene_first分支。输入为原始appearance与明确非默认的bible外貌字段；输出分为外貌、固定属性、画面质感。先分句，剔除明确已知的地点/光线/姿态/表情修饰，把写实/水彩等完整风格片段放到质感区。新场景与动作仍排在提示最前，画面质感明确不得覆盖当前地点、光线、动作与表情。两个入口共同使用同一投影，不改角色快照或数据库。

对本次实际混合描述：保留年轻女生、精致五官、微卷长发、简约修身长裙、无过度暴露；角色外貌不再带柔和眼神、慵懒优雅气质、窗边侧逆光、自然光。新动作文字仍完整传入。人物缓存schema升为3，原始快照仍参与指纹，旧头像/全身人物图不能以相同key命中。

失败与边界：这是受控规则，不是通用自然语言解析；未知片段保留，复杂混合句仍可能遗漏动态约束或丢失同片段的后置属性。已覆盖中英文前置姿态、常见窗边修饰、wearing/穿着后服装、动物、否定外貌条件、running shoes/standing collar、happy-face markings/微笑纹身等已发现误删。全部为动态条件的描述可投影为空，不回退拼入被剔除的raw；人类/动物约束与显式固定属性仍由调用入口提供，不凭空推断新外貌。当前范围没有修改缓存并发/撤销/TTL逻辑、provider或worker。

隐私与费用：规则运行在本地构建提示阶段，不增加模型请求，不将真实日记发送给新厂商。本轮未调用云端、未产生新增生图测试费用、未部署或上传小程序。线上仍是之前的全身参考schema1流程；本地schema2头像候选和此schema3投影均不代表线上质量已改善。

验证覆盖：实际混合描述两个入口一致、bible过滤、原始对象不变、Seedream保留raw、动物不继承人类默认属性、abstract不恢复原场景/动作/forbidden、schema失效，以及既有缓存、worker、重绘、超时和provider回归。独立审查发现的前置姿态主体丢失与永久纹身/花纹误删已修正并补回归。最终测试与复核结果见后续记录。

下一步验收必须先隔离对照：固定模型/参考/seed，逐张检查同一人物的坐姿、行走、视线和表情。任何追加付费及线上部署另行按具体范围确认；通过本地测试只说明提示构建行为正确，不证明模型能执行全部动作，不承诺耗时或出图质量已经达标。未来候选清单必须包含新增identity_prompt.py，不复用旧九文件部署器直接上线。

最终本地结果：12个相关测试文件117 passed（14.31秒，3条既有依赖弃用警告）；py_compile通过，已跟踪变更的diff whitespace检查通过。代码与Python两项独立审查已复核本轮发现的误删修正，无剩余阻断项；最后服饰保护变更由Python审查另行复核，定向39 passed。不是全量后端/小程序验收，也未运行通用NLP评测。没有新增云端生图、生产部署或费用。

## 最新独立复核：已部署，但真实动作/表情质量仍失败

用户表示其他Agent继续执行部署与测试，真机仍失败，并明确失败表现为人物姿势、表情或视线不符合文字。本轮停止重复部署和收费调用，仅核对线上、既有日志与图片；没有更改生产环境。

部署回执位于服务器backups/qwen-projection-20261019-104348-816426/receipt.json，status=deployed、ready=true、environment_unchanged=true。当前三个运行文件SHA分别为prompt_builder 77d93ff91a40e127e755823e10f155b6985c3297a973addc8424cab8d7d5dfc9、identity_portrait_cache 1d296c3e45ac66219a7ea4828f95bcb3f3f7f4a29ea60a143aa0255041c5ea9b、identity_prompt ba202321140976bf35f63d3f34baf65f0853138cdfc89a6e201a65ebffe59f04，与本地批准候选一致。服务PID1972939，自北京时间18:43:49启动；进程环境为dashscope、qwen-image-2.1-turbo、identity enabled。前述schema3“未部署”描述为历史状态，由此覆盖。

已批准的3张匿名测试已有结果，文件在本地VolingBackups/qwen-projection-check-20261019-1855：calls.json计3次（估算预留0.30元，实际账单未核验），头像11.113秒、坐姿14.869秒、行走13.878秒。重新查看图片：坐姿与迈步出现，但两图均看镜头，未执行看窗外/看天空。这批额度已使用，不得再次当作未用额度调用。summary.ok=true仅代表流程执行成功，不是语义质量通过。

最新真机任务4808fffe-90a4-451d-94f8-12bf1476f20f，于北京时间20:44:12创建、20:44:45.928452完成（数据库done，约34秒）。该任务没有显式参考照片；身份建图cache_hit=0、10402ms，规划5728ms、审核884ms，三图渲染15933ms。实际prompt_snapshot为新scene_first提示，旧“柔和眼神/慵懒优雅气质”等已从外貌段移除，新场景和动作确实传入。不是未部署或读旧任务可以解释的失败。

逐图核对：第一张要求桌前微前倾、手刚从电脑收回、放空倦意，实际构图以正面人物展示为主，手部与动作不清晰；第二张要求微仰头、闭眼或半闭眼、沉静，实际正面睁眼看镜头；第三张搅面动作和锅/煎蛋出现，但要求低头看锅、放松浅笑，实际仍看镜头，表情近似前两张。场景变化不等于动作和表情通过。图片与提示证据保存在本地VolingBackups/qwen-device-failure-20261019-211816，无新增对外上传。

结论：此“头像身份参考+当前Qwen turbo+当前画风”的组合未达到本项目验收标准；已证实提示构建修正不足以解决该真实用例，不宣称证明了模型内部机制或所有Qwen模型都不支持动作。实际提示仍混入cozy luminous lighting与“full head, face”等画风/取景要求，这是另一个待隔离因素，未通过对照证明是主因。panels表provider/model/seed列为空，当前模型依据进程配置及执行源码核实，非逐条数据库模型记录。

停止把单元测试、请求成功或匿名场景出现当作质量通过。若继续，应先对同一匿名人物与明确动作做模型/参考方式的控制变量对照，再决定生产策略；不再直接堆提示词并让用户反复真机兜底。当前没有回滚或新增模型切换，线上仍为上述百炼方案。

## 用户明确要求：开启提示词增强与思考，已部署

2026-10-19北京时间21:39:31，新服务PID1996672启动。按用户“打开提示词增强和思考模式”的明确指令，百炼provider请求中的prompt_extend与enable_thinking均由false改为true，只部署backend/app/providers/dashscope_image.py一个运行文件；模型仍为当前百炼配置，不改提示构建、参考流程、UI或版本号。

本地14项相关测试通过（3条既有依赖弃用警告），py_compile和范围内whitespace检查通过；代码与Python独立审查无阻断。部署前校验旧provider SHA ec246a45d1c0cbfe528f1f7eb279da121f09b37207e5ca4f7f81d124b0dabe7c，并确认候选与旧文件仅这两布尔值不同。停服前后二次检查无活动日记/语音任务，备份代码、受限env及一致性SQLite，integrity ok。环境文件哈希不变。

服务器备份backups/qwen-thinking-20261019-133930-974140，部署回执deployed/ready。部署前以实际配置工厂加载provider，通过httpx.MockTransport截获请求，确认两个参数为true，无真实外部HTTP请求。部署后再次核对实际加载源码路径与SHA d18565ea968c95952401f0bf502dcab2d87755b4db523ac5402a535ce5dd4f01，两个开关均true，公网ready/database ok。

本轮没有发起收费生图。开启后可能增加等待时间，但是否改善人物动作、视线和表情尚未实测；不把开关成功当作质量问题已修复。后续新生成使用此配置，现有30秒身份生成上限及90秒provider总上限保持原值，不自动重试付费请求。

本地回滚备份C:/Users/Lenovo/VolingBackups/qwen-thinking-20261019-133930-974140已落地，含旧provider、SQLite、metadata、baseline和receipt；本地SQLite integrity ok。凭证及env仅保留服务器受限备份，不下载。
