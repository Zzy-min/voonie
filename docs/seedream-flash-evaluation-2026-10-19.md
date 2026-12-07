# Seedream 5.0 Flash 试换（2026-10-19）

状态：13:46 试切 Flash 后真实任务耗时 200.4 秒，已于 13:51 回滚到 4.0；13:55 部署绘图 90 秒时限及图片 POST 禁自动重试保护。生成速度问题尚未解决。

用户允许按前述方案试换：匿名场景最多 6 张，总费用不超过 5 元，不改变小程序 UI。官方标准价格 4.0 为 0.20 元/输出图、Flash 为 0.12 元/输出图，输入参考图免费；原计划各 3 张，预计 0.96 元。实际账号优惠及最终计费以账单为准。

## 本地改动与验证

- `backend/app/providers/image.py`：5.0 Flash/Pro 单图模型不发送不支持的 sequential_image_generation 和 stream 参数；4.0、4.5、5.0 Lite 保留旧请求行为。维持 2K、Base64 和参考图逻辑。
- `backend/tests/test_seedream_flash.py`：覆盖五种模型的请求参数和参考图传递。
- `deploy/evaluate_seedream_flash_20261019.py`：服务端读取现有密钥，使用匿名固定场景，不读取真实日记。每次付费请求前预留预算、最多 6 请求、无自动重试，输出目录存在即拒绝重跑；首轮任一模型失败则不进入后续轮次。
- Seedream/provider/reference 测试 30 passed；扩展 jobs、identity_reference、panel_rendering 后 73 passed，3 项依赖弃用警告。py_compile、已修改 provider 的 git diff 检查通过。
- Python 与 code-reviewer 审查通过，线上配置和运行代码未切换。

## 首轮调用与证据（开通前）

服务端结果目录：`/opt/sites/vonnie.xyz/backups/seedream-flash-eval-OcZNGm/results`。
只发出 2 个无重试请求：

| 模型 | 结果 | 耗时 | 输出 |
| --- | --- | ---: | --- |
| 5.0 Flash 260915 | HTTP 404 / ModelNotOpen | 1.054 秒 | 无 |
| 4.0 250828 | HTTP 200 | 12.805 秒 | 1 张匿名基准图，2304×1728 |

4.0 请求到响应头 12.362 秒，响应体接收 0.425 秒；这是无参考合成场景，不能与真实日记参考生图的 58–67 秒直接比较。
已停止后续调用，没有 Flash 图可作质量或速度结论。
预算账本预留 0.32 元（含失败请求的保守预留），实际成功输出只有 1 张 4.0，按标准价格预计 0.20 元；未读取账号最终账单。

本地证据及候选代码：`C:/Users/Lenovo/VolingBackups/seedream-flash-evaluation-20261019`。

## 当时的阻碍与继续方式

官方错误码将 ModelNotOpen 定义为当前账号未开通对应模型。需要在同一火山账号、北京地域的方舟控制台“开通管理”中开通 Seedream 5.0 Flash（`doubao-seedream-5-0-flash-260915`）；仅现有推理 API Key 不能代替控制台开通权限。
不要自动开通所有模型或新增套餐。若开通页要求接受服务条款，由用户本人完成。
开通后沿用本次总预算及已消耗的请求数量继续对照，复用本轮匿名参考图，不从头重复已完成的基准。先检查图像质量/一致性与真实请求时延，再备份并切换配置及适配文件；健康失败恢复旧配置与旧代码，不覆盖用户数据库。

## 开通后的续测及上线结果

用户自行完成登录、协议确认与开通；浏览器页面已核实 `Doubao-Seedream-5.0-flash 已开通`。证据截图：`C:/Users/Lenovo/VolingBackups/seedream-flash-activated-20261019.png`。

续测采用 `--resume`，严格校验已有 2 请求/32 分预算与指定中断结果，以一次性标记阻止重复执行；复用原 old-0 匿名角色图，再发出四个无重试的图生图请求：

| 场景 | Seedream 4.0 | Seedream 5.0 Flash |
| --- | ---: | ---: |
| 公园行走，同一参考图 | 46.223 秒 | 40.656 秒 |
| 公园长椅读书，同一参考图 | 59.230 秒 | 44.179 秒 |
| 两轮均值 | 52.727 秒 | 42.418 秒 |

这两轮匿名 2K 图生图请求，Flash 平均缩短约 19.6%。响应体下载均小于 0.4 秒，主要时长在请求到响应头阶段（仍包含上传、供应商排队与推理等，不能进一步独断归因）。样本只有两对，不能当作 P95 或保证实际日记耗时。
视觉检查对照图：`C:/Users/Lenovo/VolingBackups/seedream-flash-evaluation-20261019/comparison.png`。发型、眼镜、蓝外套、黄背包和水彩风格基本延续，没有发现明显多余人物或头部裁切；细节姿态存在模型差异，不声称画面完全一致。

累计总请求 6 次（包含开通前 Flash 404），成功输出 5 张：4.0 三张、Flash 两张。账本保守预留 0.96 元；按成功输出的标准单价估算 0.84 元，实际免费额度/优惠/账单未查。不再追加付费测试。

### 部署与回滚

- 部署脚本：`deploy/deploy_seedream_flash_20261019.py`，使用已审查通用脚本的 idle/control/wait_ready。执行前 Python 审查通过，候选和原 provider 均有固定 SHA guard。
- 停服后再次确认无处理中任务，备份旧 provider、`.env` 和一致性 SQLite，并核对基线未变。仅改 provider 参数兼容逻辑与 `.env` 唯一 ARK_IMAGE_MODEL 赋值；未改其他配置、UI、插图数量或 2K 分辨率。
- 当前模型：`doubao-seedream-5-0-flash-260915`，原模型：`doubao-seedream-4-0-250828`。
- provider SHA256：`b452f118b4dc54e81b729320ed9259f42996a25ad3ce4211f92583862c2d87cd`。
- 服务器回滚目录：`/opt/sites/vonnie.xyz/backups/seedream-flash-20261019-054558-441920`，含旧代码、配置、一致性数据库及回执，数据库 integrity_check=ok。
- 本地回滚目录：`C:/Users/Lenovo/VolingBackups/seedream-flash-20261019-054558-441920`，含旧代码、数据库、回执，数据库 integrity_check=ok；配置备份仅留服务器。
- 本地部署回执：`C:/Users/Lenovo/VolingBackups/seedream-flash-deploy-receipt-20261019.json`。
- 服务 active，PID 1924467，NRestarts=0；运行进程环境已核实模型为 Flash；公网 `/health/ready` 返回 ready、database ok。
- 使用服务用户、线上 venv/代码做 MockTransport 冒烟，确认 Flash、2K、参考图及正确参数；无新增付费请求。

线上切换成功不等于手机验收完成。下一步在现有 1.0.4 上按相同角色、相同两张插图重新生成，记录点击生成到完整显示的实际耗时，并对照 provider/fit/rendering/total 阶段日志；当前结果仍约 40 秒，不宣称等待问题已彻底解决。

## 真机长尾失败与回滚（13:47—13:55）

用户在停止前端等待前报告“140秒仍未完成”。只读查到该任务 13:47:50 启动，13:51:11 完成，总 200.409 秒。
规划 5.373 秒、检查 0.793 秒，角色复用命中；两个 Flash provider 调用分别 173.439/193.756 秒，本地 fit 0.484/0.437 秒，绘图合计 194.199 秒。
此任务最终 done，原 entry confirmed 且文字仍在，结果保存两张插图。没有删除、重试或改写这篇日记。
本次日志仍不能证明是否发生过底层 HTTP 重试；prompt_attempts=1 只代表没有因提示词拒绝重写重试。此前“两轮均值快20%”只是小样本，不足以证明真实场景稳定加速，应以这次真机长尾为反证，停止 Flash 试用。

13:51 先备份代码、配置与 SQLite 一致性快照，再回滚模型和 provider 至 4.0。回滚前任务已经自然完成，服务重启未中断此任务。
回滚前快照：`/opt/sites/vonnie.xyz/backups/flash-rollback-20261019-055130-099822`。

### 已上线的超时与重试保护

- `comic_job.py`：整个绘图阶段（首图与后续图）统一 `asyncio.timeout(90)`，超时经过 helper 取消和回收本次输出，然后标为 failed，错误说明日记原文已保留。
- `image.py`：Ark 图片生成 POST 指定 attempts=1，传输超时、429、5xx 不会自动重复提交付费生成；下载 GET 的既有处理保持不变。
- 90 秒仅是绘图阶段的时限，总等待另含规划、审核与清理。它是失败边界，不是速度改善；取消本地等待也不能保证供应商停止已接收的生成或免除计费。
- 新测试覆盖真实 job 超时变 failed、provider 协程回收、原 entry 文字保留，以及超时/429/500 均只提交一次。受影响 suite 78 passed，3 项依赖弃用警告；Python/code-reviewer 审查通过。
- 部署脚本 `deploy/deploy_image_deadline_20261019.py` 在无任务后备份并切换两个指定运行时文件，env 仅备份不改。服务器备份：`/opt/sites/vonnie.xyz/backups/image-deadline-20261019-055551-583415`；数据库 integrity_check=ok。
- 本地备份目录：`C:/Users/Lenovo/VolingBackups/image-deadline-20261019-055551-583415`。本地回执 `C:/Users/Lenovo/VolingBackups/image-deadline-receipt-20261019.json`。
- 线上代码与 venv 模拟检查确认当前模型4.0、90秒常量、POST不自动重发；未新增付费请求。公网 ready、database ok。最新真实任务仍 done、两张图已保存。

后续应先研究真正降低云端参考生图耗时的方案；不得把“部署成功”“增加超时”或匿名小样本变快报告为真机速度已修复。

## 官方依据

- 定价：https://docs.volcengine.com/docs/ark/model-pricing?lang=en&redirect=1
- 参数：https://docs.volcengine.com/docs/ark/image-generation-api?lang=en
- 模型列表：https://docs.volcengine.com/docs/ark/seedream-4-0-5-0?lang=en
- ModelNotOpen：https://docs.volcengine.com/docs/ark/error-codes?lang=zh&redirect=1
- 开通管理说明：https://console.volcengine.com/ark/region%3Acn-beijing/docs/activation-management

## 23:19 新一轮隔离实测：本轮恢复到十几秒，未切换生产

用户要求确认当前是否恢复并实测，另批准最多3张、预计¥0.36、硬上限¥0.50。此轮仅调用doubao-seedream-5-0-flash-260915三次，复用稍早双模型对照的同一篇匿名日记、三个分镜完整prompt及同一头像JPEG字节；精确2048×1536，单图、无水印、标准提示优化、两边先前均不指定seed。Flash不支持的stream/sequential_image_generation字段不发送。没有重新生成Qwen或Seedream4.0图片，也没有修改真实日记、生产模型或环境。

新探测脚本deploy/probe_seedream_flash_20261019.py，通过4项离线测试及代码/Python独立审查：预算先校验、最多3POST、免费预检失败零付费调用、独占目录防重复、生成超时不重试、Key不落盘、下载不带授权。服务端执行前已逐项核对源prompt/reference SHA与前一对照一致，执行后production env、两家provider与prompt_builder SHA不变。

| 场景 | POST响应耗时 | 结果下载 | 含下载总耗时 |
| --- | ---: | ---: | ---: |
| 坐姿持杯看窗外 | 13.507秒 | 1.042秒 | 14.564秒 |
| 行走抬头看晚霞 | 13.075秒 | 0.539秒 | 13.636秒 |
| 厨房低头搅面 | 15.266秒 | 0.359秒 | 15.638秒 |

三请求全部HTTP200，返回模型版本均为doubao-seedream-5-0-flash-260915，三张输出实际均2048×1536；单图总耗时平均14.613秒，三图并发整组墙钟15.975秒。usage每次generated_images=1，共3张，按标准单价估算¥0.36，未核实际账单抵扣。无额外人物图和收费重试。

逐图查看：三张分别出现坐姿/持杯/侧看窗外且眉头微蹙，迈步/抬头看天/开心笑容，筷子搅面/低头/轻微笑容与面锅及煎蛋；三张针织裙、发色发型、酒红发带与琥珀耳饰保持。第一张为双手持杯而不是严格单手，坐姿偏蜷缩；不把每一项细节写成完全通过。该组未再出现所有画面正面看镜头的问题。此次没有手机端日记全流程验收。

服务器结果backups/flash-recheck-20261019-231921，本地C:/Users/Lenovo/VolingBackups/flash-recheck-20261019-231921，含原图、budget、payload、prompt、request_id、usage、计时、SHA与production-check。源代码SHA501333c9f887463f9970c62ec80aec2b94ea7f7761fdeaa15ea64c2cd8a25a9b；本地输出原图SHA及共同输入哈希核对通过，拼图已渲染检查。

结论范围：本轮没有复现之前173～194秒长尾，当前这组三张均在13.6～15.6秒完成，说明此时此场景调用表现已明显恢复；无法据此确认供应商全局高峰结束、此前长尾一定由高峰导致、或全天稳定性已恢复。前一Qwen与Seedream4.0对照在不同时间窗口执行，不据此推出总体速度排名。当前生产仍保留已开启增强与思考的百炼配置，不自动切到Flash。

![本轮Flash输出](C:/Users/Lenovo/VolingBackups/flash-recheck-20261019-231921/flash-recheck-sheet.png)
