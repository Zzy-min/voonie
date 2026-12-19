# Voling 隔离压测执行手册 (P2-3)

阶梯式隔离压测套件。**只允许打 `run_isolated.py` 启动的隔离实例**（临时数据库 +
Mock 上游 + 零真实计费），严禁把 `BASE_URL` 指向生产环境。

## 一、组件

| 文件 | 作用 |
|---|---|
| `backend/load/k6_voling.js` | k6 压测脚本，场景 A（阶梯稳态）/ 场景 B（尖峰涌入） |
| `backend/load/run_isolated.py` | 隔离实例启动器 + k6 执行器 + 指标/内存采样 |
| `backend/app/providers/mocking.py` | Mock 上游人工延迟（`VOLING_MOCK_ASR_DELAY` / `VOLING_MOCK_IMAGE_DELAY`） |
| `backend/app/api/routers/metrics.py` | 内部指标接口 `GET /internal/metrics`（`VOLING_METRICS_TOKEN` 鉴权，未配置时返回 404） |

隔离实例的安全边界（启动器强制执行）：

- 临时目录中的一次性 SQLite 库与媒体目录，测试结束自动删除（`--keep` 保留）
- 所有付费 Provider 密钥清空，ASR/LLM/生图/嵌入全部走 Mock，**不可能产生真实计费**
- 计算通道（`VOLING_COMPUTE`）与 Worker socket 关闭，仅监听 `127.0.0.1`
- 限流配额调高（`COMIC_HOURLY_LIMIT` 等），并发形状对齐生产（语音 3、漫画 2）

## 二、快速开始

```bash
# 冒烟（约 2 分钟）：阶梯场景，10 VU 级别
python backend/load/run_isolated.py --scenario staged --scale 0.02 \
    --stage-duration 10s --sleep 1 --voice-pct 5 --comic-pct 2 --poll-pct 5 \
    --users 10 --mock-asr-delay 1-2 --mock-image-delay 2-4 \
    --k6 /path/to/k6.exe --output smoke_staged.json

# 尖峰场景：50 VU 脉冲 + 40% 语音占比，验证 503 Retry-After 背压
python backend/load/run_isolated.py --scenario spike --scale 0.05 \
    --sleep 0.5 --voice-pct 40 --users 50 --k6 /path/to/k6.exe --output smoke_spike.json

# 全量阶梯（500 VU，约 10 分钟起步，VU 冷启动较慢需耐心）
python backend/load/run_isolated.py --scenario staged --scale 1 --k6 /path/to/k6.exe

# 全量尖峰（1000 VU 脉冲）
python backend/load/run_isolated.py --scenario spike --scale 1 --k6 /path/to/k6.exe

# 两个场景连跑 / 仅启动实例手动调试
python backend/load/run_isolated.py --scenario both --scale 0.1 --k6 /path/to/k6.exe
python backend/load/run_isolated.py --scenario none --serve 600 --keep --log-level info
```

`k6` 可通过 `--k6` 或环境变量 `K6_BIN` 指定路径。Windows 上首次运行 VU 冷启动
较慢（Defender 实时扫描），属正常现象，看 `--output` 的汇总文件即可。

## 三、容量模型（scale=1）

| 指标 | 目标值 | 脚本实现 |
|---|---|---|
| 同时在线 VU | 500 | 阶梯 100→200→300→500 |
| 普通读请求 | ~200 RPS | 500 VU × 約 2.5s 思考时间，读占比 ~97% |
| 语音提交 | ~100/分钟 | `K6_VOICE_PCT=1`（默认） |
| 漫画创建 | ~20/分钟 | `K6_COMIC_PCT=0.2`（默认） |
| 状态轮询 | 混合 | `K6_POLL_PCT=2`（默认） |
| 瞬间涌入 | 1000 VU | 场景 B 脉冲 10s 爬升 + 30s 保持 |

语音提交按 `K6_VOICE_SYNC_PCT`（默认 50）混合两条路径：同步短语音（无
`Prefer` 头，ASR 完成后返回 201，全程占用语音门控名额）与异步长语音
（`Prefer: respond-async`，成功预留名额后返回 202）。setup 阶段为前最多 10 个用户各
预建 1 个漫画任务作为轮询种子（`setupData` 会按 VU 深拷贝，测试期间新建的
任务仅创建者可见；种子列表保证所有 VU 从首轮就能轮询，完成任务结果中的
媒体文件会顺带触发缩略图读取）。

## 四、达标验收标准表

| 验收项 | 阶梯场景 (A) | 尖峰场景 (B) | 数据来源 |
|---|---|---|---|
| 意外失败率（排除明确背压） | < 1% | < 5% | k6 `unexpected_failure_rate` |
| 优雅背压（503 + 正整数 Retry-After + 已知繁忙码） | 允许少量 | 预期大量出现，计数 > 0 | k6 `graceful_busy_503` |
| 服务端错误率（含非背压 503） | < 2% warning / < 10% critical | 同左 | `/internal/metrics` 的 `http.server_error_ratio` |
| 背压比率（明确背压占比） | < 30% warning / < 60% critical | 超限即告警，证明背压生效 | `/internal/metrics` 的 `http.busy_503_ratio` |
| 读请求延迟 P95 | < 1500 ms | < 5000 ms | k6 `read_duration_ms` |
| 读请求延迟 P99 | < 3000 ms | 观察记录 | k6 `read_duration_ms` |
| 语音提交延迟 P95（混合同步和异步，仅异步目标为 500 ms） | < 500 ms | < 500 ms | k6 `voice_submit_duration_ms` |
| 同步语音路径覆盖 | 按 `K6_VOICE_SYNC_PCT`（默认 50%）混合 201 同步路径 | 同左 | k6 检查点 + 服务端日志 |
| 轮询与缩略图覆盖 | setup 预置最多 10 个种子任务，所有 VU 从首轮即可轮询；完成任务结果触发缩略图读取 | 同左 | k6 迭代混比 + 服务端日志 |
| 中断迭代 | 0 | 0 | k6 execution 段 |
| 语音处理占用峰值 | ≤ 9（容量上限） | ≤ 9，且不超限 | `/internal/metrics` 采样 |
| 漫画队列占用峰值 | ≤ 14（2+12） | ≤ 14，满载时新任务被拒绝 | `/internal/metrics` 采样 |
| 服务进程峰值内存 | < 800 MB（软限制） | < 1100 MB（硬限制），不 OOM | 启动器 `server_peak_memory_bytes` |
| 尖峰后 P95 恢复 | — | 排空后恢复到稳态水平 | 对比场景 A/B 的 p95 |

说明：k6 内置的 `http_req_failed` 会把 503 也计入失败，因此判定以自定义指标
`unexpected_failure_rate` / `graceful_busy_503` 为准。

## 五、冒烟验证记录（2026-12-19，本机 Windows）

| 场景 |规模 | 结果 |
|---|---|---|
| staged | 10 VU，4 段 ×10s | 退出码 0；336 请求 0 失败；读 p95=12.5ms；意外失败率 0% |
| spike | 50 VU 脉冲，40% 语音 | 退出码 0；4927 迭代 / 5027 请求；**优雅背压 1914 次**（全部带 Retry-After）；意外失败率 0.02%（1/4927）；读 p95=25.5ms；语音占用峰值 9/9、漫画队列峰值 11/14；峰值内存 142 MB；0 中断迭代 |

结论：背压（503 + Retry-After）、队列有界、内存保护在尖峰下均按设计生效，
读请求不受 AI 任务排队影响（p95 保持数十毫秒）。全量 500/1000 VU 压测仍需
在更安静的机器或 Linux 上执行，本机 VU 冷启动较慢。

### 业务结果验收

已受理的语音必须返回同一条目的非空草稿。收到 202 后每秒轮询，最长约 60 秒。
任何失败都会让 voice_result_failed 阈值不通过。仅 asr_busy、decode_busy、
comic_busy、image_busy 和 provider_busy 配合 503 和正整数 Retry-After 计入背压。
隔离脚本在 k6 结束后最多等待 180 秒，汇总 SQLite 中语音和漫画任务终态到 drain。
存在未完成或失败记录时退出码非零。轮询改变了请求构成，不能与仅统计提交的旧结果直接比较。

## 六、告警联动

压测期间可同时观察 `deploy/optimization-20261018/check_server.py` 的告警
判定逻辑（本地模拟接收端验证见 `backend/tests/test_voling_alert.py`）。
生产部署时将 `VOLING_METRICS_URL` 指向主机直连地址
`http://172.17.0.1:18390/internal/metrics`（默认值，**不要**经公网 Caddy ——
Caddy 只转发 `/health*` `/api/*` `/media/*`，其余路径落入前端 SPA 返回 HTML）、
配置 `VOLING_METRICS_TOKEN` 与 `VOLING_ALERT_WEBHOOK` 即可获得队列积压、
真崩溃比率（不含优雅 503）、背压比率、熔断状态的分钟级告警。
告警投递失败不会推进静默状态（下一轮自动重试）。

`net_baseline.py` 的 ssh 模式必须显式指定 `VOLING_NET_SSH_ALIAS`，且**不能**
使用 voling-compute 中继别名 —— 该密钥是 forced-command（node.py relay），
会拦截 `true`/`cat > /dev/null` 等远端命令；请使用独立的诊断密钥。
