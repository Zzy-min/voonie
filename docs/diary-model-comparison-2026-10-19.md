# 同一篇匿名日记的双模型对照

用户要求Seedream 4.0与当前百炼Qwen用同一段日记、相同配置对比，并批准最多6张、硬上限¥1.00。本次仅隔离生成，不修改线上配置、人物设定或真实日记；复用先前匿名测试头像，不新增人物建图请求。

日记：傍晚结束工作，我侧身坐在办公桌前，双膝弯曲，一手捧着白色水杯，转头看向窗外渐暗的城市，眉头微蹙，觉得有些疲惫。走出办公楼后，我沿人行道向左迈步，抬头望向晚霞，露出开心的笑容。回家后，我站在厨房灶台前，右手拿筷子搅动锅里的面条，低头看着热气，嘴角轻轻上扬；旁边的平底锅里有一个煎蛋。

分镜固定为桌前坐姿、户外行走、厨房煮面三个场景，由脚本定义一次，不分别调用LLM规划。每个场景的完整提示词字节及参考图JPEG字节两家一致，记录SHA；同一匿名女性、服装、配饰、画风、精确2048×1536、单张输出、无水印。参考仅传一张相同头像，直接构建native请求以排除生产中不同提示构建和图片预处理的干扰。

不能完全相同的参数：百炼qwen-image-2.1-turbo保留prompt_extend=true、direct、enable_thinking=true；Seedream doubao-seedream-4-0-250828设置optimize_prompt_options.mode=standard，没有百炼同名思考开关。Seedream当前官方接口文档未列seed，两边统一省略seed，不能声称随机过程相同。服务端内部增强仍可能不同，属于模型服务整体比较，不是内部推理配置完全相同的实验。

预算按官方标准输出单价估计：Qwen每张¥0.10，Seedream4.0每张¥0.20，3+3张预计¥0.90；实际账单/优惠抵扣另计。调用前计划及逐次预留落盘fsync；每请求单图，无自动付费重试，无模型fallback。六请求同一开始窗口并行，每模型最多3并发；180秒单请求上限。输出失败也不追加生成。日志仅匿名提示、参考、usage/request_id/耗时，不保存鉴权头或Key。

计时分别记录POST至响应（含服务端排队/生成与网络）、结果下载、请求总时长，以及全组六请求墙钟时间。不包括日记规划、身份图生成、手机上传或轮询；单次每场景一个样本，不作为模型总体稳定性/速度排名。结果不裁切原图，核实实际输出尺寸，再逐张检查：地点与物件、坐/走/搅面动作、看窗外/看天空/看锅视线、疲惫/开心/放松表情、人物一致性。请求成功不自动等于质量通过。

本地4项离线测试已通过，覆盖两家共同输入相等、6请求90分、预算不足零请求、超时不重试、同目录防重复运行、凭证不写结果。脚本为deploy/compare_diary_models_20261019.py；部署到临时目录仅执行测试，不替换生产app。结果及实测审阅待补。

来源：[火山接口参数](https://docs.volcengine.com/docs/ark/image-generation-api?lang=zh)、[火山模型价格](https://docs.volcengine.com/docs/ark/model-pricing?lang=zh)、[百炼模型价格与信息](https://help.aliyun.com/en/model-studio/qwen-image-2-1-turbo)、[百炼接口参数](https://help.aliyun.com/en/model-studio/qwen-image-generation-and-editing-api-reference)。

## 实际结果：六张均生成，尺寸及共同输入核对通过

服务器与本地结果目录分别为 /opt/sites/vonnie.xyz/backups/diary-model-comparison-20261019-215336 和 C:/Users/Lenovo/VolingBackups/diary-model-comparison-20261019-215336。本地comparison-results.json为合并结果，comparison-sheet.png为原图等比例并排图；原图、匿名日记、每场景完整prompt、两个供应商payload、request_id、usage和原始失败记录均保留。所有输出文件SHA核对通过，六张实际均2048×1536，每对prompt/reference哈希一致。Qwen返回rewrite_status=success，Seedream返回模型版本为doubao-seedream-4-0-250828。

| 场景 | 百炼POST响应/含下载总耗时 | Seedream POST响应/含下载总耗时 |
| --- | --- | --- |
| 坐姿持杯看窗外 | 28.472 / 29.520秒 | 25.046 / 26.111秒 |
| 行走抬头看晚霞 | 28.814 / 29.619秒 | 26.581 / 26.830秒 |
| 厨房搅面低头看锅 | 32.533 / 33.403秒 | 31.212 / 31.719秒 |

网络过程限制：首批6个调用同时开始，Qwen三张成功，Seedream三项均在约10秒报ConnectTimeout，无POST响应/post_s/request_id。已核对服务器无代理环境，错误发生于HTTP发送前；随后免费urllib和httpx无鉴权GET均0.2秒左右返回401，接口恢复可连。只补发三个未提交槽位，没有重画Qwen或重复已接受生成。独立审查恢复代码，限定ConnectTimeout且无响应证据，拒绝ReadTimeout；排他一次性标记、原prompt/reference/model/size校验，3次POST各一次，无继续重试。三个免费GET预检后补齐Seedream，最慢31.719秒。故两家的成功样本来自不同时间窗口，不能称严格同时测速或推出稳定速度排名；上表不计首次未发送连接失败及中间诊断等待。

最终生成输出Qwen3张、Seedream3张，按官方标准价估计¥0.90；没有新增身份图或其他模型输出，未核验实际账单抵扣。原90分预留仍覆盖六输出；ConnectTimeout原记录不删除。补发记录connection-recovery-once.json和connection-recovery-summary.json，本地8项离线测试通过，含禁止ReadTimeout补发、只能3个POST、排他标记防重复。

逐图目视检查（不以请求成功代替质量通过）：

| 场景 | 百炼 | Seedream 4.0 |
| --- | --- | --- |
| 坐姿持杯看窗外 | 坐姿、持白杯和看窗外出现；未画出明确办公桌/电脑，腿部姿势不充分展示，疲惫表情较弱 | 坐姿、白杯、侧面看窗外和桌/电脑出现；坐姿偏蜷缩，电脑画成打开而非合上，疲惫表情也不明显 |
| 行走抬头看晚霞 | 迈步、向左、抬头看天和笑容出现；将要求的奶油针织裙变成上衣加长裤，服装一致性失败 | 迈步、向左、抬头看天、笑容、针织裙均出现 |
| 厨房搅面低头看锅 | 筷子搅面、低头目光、微笑、面锅与煎蛋均出现 | 筷子搅面、低头、微笑、面锅与煎蛋均出现 |

两边都没有重复之前所有图正面看镜头的失效模式。Qwen人物偏写实与暖色，Seedream更偏水彩绘本；这是观感描述，不是客观质量评分。此组Seedream的裙装一致性更稳，Qwen明显失误集中在行走场景服装；两家坐姿场景都有细节遗漏。此小样本支持本次具体差异，不证明模型总体优劣，也不证明思考开关是独立因果（没有关闭开关的同时对照）。

完成后再次比对生产env、两家provider及prompt_builder SHA均不变，公网ready/database ok。本次没有切换线上模型、修改真实日记或小程序UI。

![双模型对照图](C:/Users/Lenovo/VolingBackups/diary-model-comparison-20261019-215336/comparison-sheet.png)
