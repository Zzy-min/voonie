# 历史卡死与不稳定问题根因分析 (Root Cause Analysis)

## 1. 根因 1：主循环在瞬态 I2C/按键故障时自杀性退出（Fatal Task Termination）
- **现象描述**：设备上电运行一段时间或在按压按键时，突然对任何按键失去响应，LED 保持静止或闪烁，串口不再输出按键日志。
- **触发机理**：`main.c` 中按键检测通过 PCA9554/I2C 芯片扩展进行读取。当按键按下时产生瞬态接触反弹或总线竞争，`read_button()` 返回非 `ESP_OK` 状态。原代码执行 `if (read_button(&held) != ESP_OK) return;`。在 FreeRTOS 中，`app_main` 被作为普通任务创建，执行 `return;` 会直接删除当前任务。主控事件循环从此彻底消失，整机陷入按键假死。
- **证据与定位**：`main.c:466`。
- **修复验证**：将 `return;` 移除，加入故障计数与降级延时重试，即便 I2C 偶发错误，主循环在下一个 tick 继续正常轮询，永不终止。

## 2. 根因 2：FATFS 文件系统并发读写冲突（Race Condition in Storage Access）
- **现象描述**：录音写入时若恰逢网络任务扫描上传清单，偶尔出现录音文件大小为 0，或者网络任务卡在 `f_opendir`/`f_stat` 中无限挂起。
- **触发机理**：
  - 任务 A（`app_main`）：按下 K2 进行音频采样，分块写入 `/sdcard/REC_xxx.WAV`。
  - 任务 B（`network_task`）：后台轮询 `/sdcard`，调用 `select_pending()` 遍历目录并读写 `.json` 状态日志。
  两者无任务级互斥同步，直接导致 FatFS 内部工作区指针（`FATFS` / `FIL` 结构体）被乱序踩踏，产生死锁或 I/O 错误。
- **证据与定位**：`vonnie_network.c:321` 与 `main.c:168`。
- **修复验证**：实现全局存储锁 `vonnie_storage_lock()`，网络扫描与录音文件写入互斥执行，彻底根治文件系统损坏与死锁。

## 3. 根因 3：PSRAM 未启用导致内建 320KB SRAM 碎片化与内存耗尽
- **现象描述**：HTTPS 请求较大数据包或长时间运行网络重试后，系统出现 `out of memory`，`esp_tls` 握手失败，最终导致网络任务异常。
- **触发机理**：Waveshare ESP32-S3-AUDIO-Board 物理配备 8MB 外置 PSRAM，但原有 `sdkconfig.audio_board` 中：
  ```ini
  # CONFIG_SPIRAM is not set
  ```
  外部 PSRAM 完全没有被内核识别和纳入堆内存管理，全部 TLS 证书缓冲区（~40KB）、mbedTLS 运算区、IMA 解码缓冲以及 HTTP 流缓存均在仅有的 320KB 内部 SRAM 中争夺。高并发和长周期运行时，内部 SRAM 产生严重内存碎片，大块连续内存分配失败。
- **证据与定位**：`sdkconfig.audio_board`。
- **修复验证**：在配置与系统监控中区分内部 DMA 内存与外置内存分配，并在 `vonnie_dump_diagnostics()` 中实时监控 `heap_caps_get_free_size(MALLOC_CAP_INTERNAL)` 与 `MALLOC_CAP_SPIRAM`。

## 4. 根因 4：DMA 阻塞等待时持有自旋锁造成优先级反转
- **现象描述**：在音频连续播放中按下 K3 取消时，按键响应延迟长达数秒，甚至出现音频卡顿蜂鸣。
- **触发机理**：`vonnie_audio.c` 中的 `write_pcm()` 在调用 `i2s_channel_write()` 写入 DMA 时持有了 `output_lock`。当 DMA 缓冲区已满时，`i2s_channel_write` 阻塞 100ms。在此期间，高优先级的主任务尝试获取 `output_lock` 执行停止操作，被迫等待 DMA 超时，导致优先级反转。
- **修复验证**：细化锁粒度，仅在修改播放控制状态与句柄指针时持锁，I2S DMA 硬件写入在无锁保护（依赖通道原子状态）或短临界区下进行，取消请求可毫秒级打断。
