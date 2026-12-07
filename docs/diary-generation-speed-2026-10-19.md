# 图文日记生成调度优化（2026-10-19）

状态：用户确认后已于 2026-10-19 08:50（北京时间）部署，健康及服务端 mock 冒烟通过，真实设备提速尚未验证。

## 需求与证据

用户希望继续缩短生成日记等待时间，保持现有 UI 与 1.0.4 版本。
本轮通过线上终端只读查询得到最近 8 个成功任务总耗时（秒）：
53.3、59.4、64.0、58.9、60.5、70.0、45.9、87.3。
其中近期 53.3、59.4、64.0、60.5 秒任务均有角色参考且生成两张图。
这些是总时长，不能据此推断模型内部各阶段耗时。

原流程即使已有角色参考，也先等待首图完成，再生成其余图。
本轮移除这一不必要依赖；无角色参考时仍以首图锁定身份。

## 文件与数据流

- `backend/app/services/panel_rendering.py`：有参考时全部图并发；无参考时首图完成后并发其余图。单次调度最多四个请求，与原流程后续插图的并发上限一致。
- `backend/app/workers/comic_job.py`：接入调度器，按原顺序持久化插图，新增数字阶段计时。
- `backend/app/services/image_gen_service.py`：PNG 缩放和编码在线程中处理；每个服务实例用锁串行编码，尺寸、留白、无裁切及 PNG 参数保持不变。
- `backend/tests/test_panel_rendering.py`：事件屏障验证调度依赖、顺序、并发上限和回收，避免依赖真实网络速度。

数据流：分镜规划 → 内容检查 → 角色参考筛选 → 有界插图生成 → 原有持久化。
没有增加图片数量、改变模型、修改鉴权或关闭审核。
原 inline worker 已有独立线程事件循环，本次编码移出该循环主要让同一任务内其他图片请求能继续推进；不把原代码描述成必然阻塞 HTTP 主事件循环。

## 失败、取消和隐私

调度器遇到生成失败、进度拒绝或外层取消时，取消并等待子协程结束，回收本轮已产生的图片，不处理输入参考或既有日记。
本地编码线程无法被强制中止，会在取消后完成当前计算；文件保存留在协程中，取消后不会在线程里写出迟到的文件。
云服务是否继续处理已发出的请求由供应商决定，本地取消不能保证免除该请求费用。

日志仅含排队、规划、检查、单图、总绘图、任务总耗时及插图数量；不增加正文、音频、图片或密钥日志。
本轮测试使用 mock provider，无新增云端付费请求。

## 验证

从项目父目录运行：

```powershell
python -m pytest voonie/backend/tests/test_panel_rendering.py voonie/backend/tests/test_jobs.py voonie/backend/tests/test_reference_images.py voonie/backend/tests/test_job_recovery.py voonie/backend/tests/test_providers.py voonie/backend/tests/test_entries.py -q
```

结果：62 passed，3 项依赖弃用警告。
包含真实外层 `task.cancel()`、部分完成后失败回收、进度拒绝、线程编码期间取消不保存迟到输出；已有尺寸、参考图片、任务恢复及输入流程检查通过。
三个运行时文件 `py_compile` 通过；已修改运行时文件 `git diff --check` 通过。
代码审查未发现阻断问题。尚无真实数据库 `update_job=False` 与文件删除组合的新增集成测试；调度器层已覆盖进度拒绝和回收。

## 上线与回滚边界

用户已明确允许本次图文调度的服务器部署；以下备份和校验步骤已执行。
部署包仅含上述三个运行时文件和 SHA256 清单，不含环境配置、数据库、用户媒体。
包是本地候选快照；部署前必须与线上当前三个文件逐项核对，保留线上已有的其他改动，不能以 Git HEAD 代替线上基线。

部署时先确认无录音处理及排队/运行任务，再备份线上文件、配置和一致性 SQLite 快照并检查完整性；记录基线 SHA256。若出现新任务，停止切换。
切换后检查编译、服务状态、ready、文件校验及真实设备生成。新增 helper 原先不存在时应记录该状态；回滚还原旧文件并将新增 helper 移到备份目录保留，不直接删除。
健康检查失败立即恢复旧文件并重启，保留配置、用户数据和当前数据库；不以旧数据库覆盖新写入。

上线验收：同样两张插图，记录结束录音到文字、点击生成到完整日记的时间，结合阶段日志区分规划/检查/绘图/排队。没有参考的日记仍有首图等待，不承诺所有任务减半。
本轮只有后端变化，预计无需重新上传小程序；仍需线上基线核对确认。

## 部署回执

SSH 已恢复，部署前下载并逐项比对线上两个旧文件，diff 仅包含本轮优化；新增 helper 原先不存在。未发现独立 ARQ worker，配置为 inline 执行。
部署脚本 `deploy/deploy_diary_speed_20261019.py` 经 Python 审查、编译检查后执行；停止后再次检查无任务，备份完成后切换，未改配置、模型、小程序或数据库内容。

- 服务器回滚目录：`/opt/sites/vonnie.xyz/backups/diary-speed-20261019-005002-963953`，含两个旧文件、配置、一致性数据库和回执。
- 本地回滚目录：`C:/Users/Lenovo/VolingBackups/diary-speed-20261019-005002-963953`，含两个旧文件、数据库及回执；配置仅在服务器备份保留。
- 服务器及本地 SQLite 备份 `integrity_check=ok`，备份大小 8,552,448 字节。
- 三个部署文件 SHA256 与候选 manifest 一致。
- `voonie-backend.service=active`，新 PID 1883589，`NRestarts=0`；日志显示 Application startup complete。
- 公网 `https://vonnie.xyz/health/ready` 返回 ready、database ok。
- 使用线上 venv、服务用户 voling 运行部署后的调度器 mock 冒烟：两张图同时启动，按原顺序返回；不调用云端、不产生图片文件。

本地完整部署回执另存 `C:/Users/Lenovo/VolingBackups/diary-speed-deploy-receipt-20261019.json`。部署成功不等于真机提速验证；下一步由手机微信使用当前 1.0.4 生成两张插图日记，对照新增阶段日志。

## 10:19 任务约一分钟：真实瓶颈及第二轮候选

用户反馈上午任务仍约一分钟。只读查询已部署阶段日志，任务开始 10:19:22，完成 10:20:24：

| 阶段 | 耗时 |
| --- | ---: |
| 排队 | 0.588 秒 |
| 分镜规划 | 5.223 秒 |
| 内容检查 | 0.788 秒 |
| 首图 | 11.566 秒 |
| 第二张图 | 43.851 秒 |
| 绘图总计 | 55.427 秒 |
| 任务总计（不含排队） | 61.475 秒 |

只读核对请求元数据：两张插图、自定义人类角色、已有 bible，没有角色参考；对应保存角色也没有任何上传参考。
因此第一轮“已有参考才全部并行”的前提未满足，本次仍需要首图锚定。43.851 秒尚不能完全归因于模型推理；现有单图计时包含请求、传输、重试及本地处理。

第二轮优化（用户确认后已于 13:18 部署）：

- 新增 `backend/app/services/identity_reference.py`，在当前请求无上传引用、多张图时，查询同一用户最近 20 篇成功、未过期日记；角色快照（含物种、外貌、bible、画风）、seed、custom_style 必须完全匹配。
- 只复用没有任何上传引用来源、首图未重绘、首图记录与文件路径一致的既有插图。图片必须仍在私有媒体目录内、5MB 以内、有 PNG/JPEG 标记；不延长保留期、不复制文件、不建立全局或跨用户缓存。
- 非人类角色不复用；缺图、过期、设置变化等均回退原来的首图锚定。已有明确参考始终优先。
- `image_gen_service.py` 新增模型 provider 调用（含内部网络重试和传输）、prompt 尝试次数、本地 fit（含锁等待）的数字计时，不记录内容或凭证。
- 代码审查发现“重绘首图后原快照可能过时”，已加入 Panel.retry_count=0 与 image_key 匹配条件，避免复用更改过人物/画风的首图。

这只能去掉符合条件任务的首图串行依赖，不能保证模型长尾消失，也不能承诺一分钟直接降到某个秒数。首次角色、找不到保留图或单图仍可能较慢。上线后应继续以真实阶段日志判断。

最终定向测试：identity_reference、panel_rendering、jobs、reference_images、providers、entries、job_recovery 共 81 passed，3 项依赖弃用警告；19 个引用条件测试单独复跑通过，三个运行时文件 py_compile 与已修改文件 diff 检查通过。
本轮候选快照：`C:/Users/Lenovo/VolingBackups/diary-identity-candidate-20261019-131549`，只含 identity_reference、image_gen_service、comic_job 三个文件及 SHA256 清单。
第二轮涉及新增的跨日记角色参考复用，用户已明确允许；服务器部署完成，真实生成耗时仍待手机验收。

### 第二轮上线验证与回滚

- 时间：2026-10-19 13:18（北京时间）；服务 PID 1918906，active，NRestarts=0。
- 部署前核对旧文件 SHA 与 08:50 部署回执一致，helper 不存在；确认 active_jobs=0、active_voice_entries=0、独立 worker=0。候选文件与工作区及 manifest 校验相同。
- 脚本 `deploy/deploy_diary_identity_20261019.py` 经编译检查和只读 Python 审查通过，停服后再次检查无任务，备份后原子更新三个文件，恢复服务并检查 ready。
- 服务器备份：`/opt/sites/vonnie.xyz/backups/diary-identity-20261019-051825-056550`，含旧代码、配置、一致性数据库及回执；数据库完整性 ok。
- 本地备份：`C:/Users/Lenovo/VolingBackups/diary-identity-20261019-051825-056550`，含旧代码、数据库及回执，本地数据库完整性 ok。配置仍仅在服务器备份保留。
- 三个文件部署后 SHA 与候选一致；公网 `/health/ready` 返回 ready、database ok。
- 使用线上代码、venv、voling 用户和只读 SQLite 连接，按上午任务的角色参数查找参考，结果 `matching_retained_reference=true`；没有新建任务、修改数据或调用付费模型。该检查证明此次角色能命中复用条件，不是生成耗时验证。
- 本地回执：`C:/Users/Lenovo/VolingBackups/diary-identity-deploy-receipt-20261019.json`。

小程序仍使用现有 1.0.4，无 UI 或模型变化、无重新上传。下一次同角色多图生成应对照 `diary_identity_reused`、provider/fit、rendering 与 total 数字日志验收，不承诺固定秒数。

## 13:29 实测：用户报告 68 秒

用户反馈 68 秒。13:29:58 至 13:31:11 的真实服务端日志：排队 249ms、规划 4733ms、检查 802ms，`diary_identity_reused=1`、`diary_identity_available=1`。
两张图片 provider 调用分别 58275ms / 67343ms，prompt_attempts 均为 1；fit 分别 745ms / 551ms。
绘图总计 67935ms，任务全程 73512ms。用户计时与服务端任务计时起止不同，不将两者混为同一指标。

结论：参考复用与并行均已生效，未带来这次真实加速。主要等待位于图片 provider 调用，而非本地图片处理或排队。该调用范围仍包含网络传输和底层 HTTP 重试，prompt_attempts=1 不能证明没有 HTTP 重试，不能把全部 67 秒归因于模型推理。
只读核实线上模型为 `doubao-seedream-4-0-250828`，北京 Ark endpoint；仍为 2K、Base64 响应，inline job concurrency=1，未改服务资源限制。

下一步应转向图片服务对照评测，不能继续把调度器调整当成已解决。官方 API 文档推荐时延敏感业务考虑 Seedream 5.0 pro fast 或 5.0 flash：
https://docs.volcengine.com/docs/ark/image-generation-api?lang=zh

这些仅为候选，尚未核实账号模型可用性、价格和实测效果。新增付费测试需要用户确认；建议匿名合成场景最多 6 张、总额上限 5 元，测试前核验官方单价和参数，超出预算或无权限则停止，不更改生产模型或新增订阅。
