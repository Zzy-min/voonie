# 固件源码深度审查报告 (Firmware Code Review)

## 1. 核心模块审查

### 1.1 `main.c` 主任务与事件循环
- **历史缺陷**：`app_main` 中的按键读取逻辑：
  ```c
  if (read_button(&held) != ESP_OK) return;
  ```
  该逻辑存在致命缺陷：I2C 属于外部低速总线，偶尔受到供电纹波、总线噪声或按键机械抖动时可能出现单次 I2C ACK 超时（`ESP_ERR_TIMEOUT`）。在原逻辑中，一旦单次读取失败，`app_main` 函数直接 `return;`。在 FreeRTOS 中，主任务直接从 `app_main` 返回会导致任务退出并被内核删除，主线程彻底消亡，按键监听完全终止，整机表现为“彻底卡死、按任何键均无反应”，但后台 Wi-Fi 和网络任务可能仍然在跑。
- **修复方案**：将致命的 `return;` 替换为节流日志打印（1秒最多警告一次）与有限错误计数后退避重试（`vTaskDelay(pdMS_TO_TICKS(50))`），确保任务永不意外退出。

### 1.2 `vonnie_audio.c` 音频子系统
- **DMA 与 I2S 锁竞争**：
  在原代码中，`output_lock` 在调用 `i2s_channel_write` 进行 DMA 写入时被全程持有，甚至在阻塞等待 100ms 时也不释放锁。而外部按键取消播放（`vonnie_audio_stop` 或 `vonnie_cancel_playback`）也需要申请 `output_lock`。若 DMA 发生下溢或状态不一致，外部控制任务将被无限期挂起。
- **功放（PA）时序与爆音**：
  原代码在启动 DAC 前先拉高功放使能引脚（GPIO 46），导致模拟音频通道在偏置建立前产生冲击电流（直流爆音）。已调整为：Codec 软启动偏置完成后再使能 PA，停止时先静音 DAC、关闭 PA，再停止 I2S 通道。

### 1.3 `vonnie_network.c` 网络与存储并发
- **并发访问 FATFS 隐患**：
  网络任务（`network_task`）运行在独立任务中，周期性扫描 `/sdcard` 目录查找待上传录音（`select_pending`）并写回上传状态清单（`write_journal`）。而前台录音按键（K2）在主任务中直接打开 `/sdcard/REC_xxx.WAV` 执行流式写入。由于 ESP-IDF 中的 FatFS 默认未开启细粒度重入互斥（`FF_FS_REENTRANT` 在某些编译配置下未完全覆盖多目录并发），多任务同时读写 FAT 表或簇链会导致文件系统数据结构损坏，出现 `f_open` 永久阻塞或返回挂载错误。
- **修复方案**：引入全局可重入互斥锁 `vonnie_storage_lock()` / `vonnie_storage_unlock()`，将所有对 `/sdcard` 的打开、扫描、读写、删除操作进行强制串行化保护。

### 1.4 看门狗与任务优先级
- **任务调度优先级图谱**：
  - `esp_timer` 软件定时器任务（优先级 22）
  - `main` 主控制循环（优先级 5，Core 0）
  - `network_task` 网络轮询与上传传输（优先级 4，Core 0）
  - `led_task` RGB 状态呼吸（优先级 1，Core 0）
- **看门狗喂狗策略**：
  网络长连接与音频流传输过程中，在循环内部均插入 `vTaskDelay(1)` 或在慢速 I/O 阻塞点让出 CPU 时间片，确保低优先级空闲任务能够运行以喂狗（Task Watchdog Timer），杜绝看门狗复位或触发超时。
