# 并发模型与任务交互分析 (Concurrency Analysis)

## 1. 任务体系与核心分配

| 任务名称 | 优先级 | 栈大小 | 亲和核心 | 职责 | 关键同步对象 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `app_main` | 5 | 8192 B | Core 0 | 按键轮询、模式切换、录音控制、LED命令分发 | `storage_lock`, `audio_session` |
| `network_task` | 4 | 8192 B | Core 0 | Wi-Fi 事件管理、云端轮询、录音上报、流式播放接收 | `storage_lock`, `http_client`, `atomic_chat_active` |
| `led_task` | 1 | 2048 B | Core 0 | WS2812/RGB 呼吸与闪烁状态驱动 | 无竞争 |
| `esp_timer` | 22 | 内核托管 | Core 0 | 微秒级硬件定时器 | 信号量中断保护 |

## 2. 共享资源与锁矩阵

| 共享资源 | 保护机制 | 最大持有时间 | 超时策略 | 潜在死锁防范 |
| :--- | :--- | :--- | :--- | :--- |
| **FATFS (/sdcard)** | `vonnie_storage_lock()` (Mutex) | < 50ms（单块读写） | `portMAX_DELAY`（带互斥防范） | 禁止在持有 storage_lock 时调用网络阻塞 I/O 或等待按键 |
| **I2S TX / Codec 输出** | `output_lock` (Mutex) + 原子状态变量 | < 5ms | 非阻塞或快速超时 | 禁止在持有锁时调用长等待 DMA 写入 |
| **播放流生成代次** | `atomic_int playback_generation` | 无锁原子操作 | 立即 | 通过版本号失效废弃过期分片 |
| **实时对话中断标志** | `atomic_bool chat_cancelled` | 无锁原子操作 | 立即 | 在网络传输与音频流循环中每轮判断 |

## 3. 规避死锁的四条法则
1. **层次化锁顺序**：永远按照 `audio_session -> storage_lock -> driver_lock` 的单向顺序获取锁，严格禁止反向获取。
2. **零耗时临界区**：临界区内绝不进行网络握手、DNS 解析、文件全盘扫描或长延时操作。
3. **取消先于销毁**：用户打断操作（K3 / 双击 K2）通过原子标志位通知后台任务，后台任务主动退出并由所有者任务清理资源，禁止强杀 FreeRTOS 任务。
4. **资源双重归还保护**：所有堆内存分配与文件句柄均采用 RAII 风格配对保护，防止异常路径跳出导致泄漏。
