# 增量修改清单与系统交付摘要 (Changes Summary)

## 1. 固件工程变更 (`known-issues/firmware`)
- **`src/main.c`**：
  - 移除了按键 I2C 读取失败直接 `return;` 导致任务永久死亡的致命 Bug，改为错误告警与有限延时重试。
  - 增加 K2 双击事件检测，在日记模式与实时对话模式间无缝切换。
  - 增加对 `/sdcard/CHAT_IN.WAV` 的实时对话录音分发。
  - 接入 K3 对话打断与周期性内存诊断遥测打印。
- **`src/vonnie_audio.h` / `src/vonnie_audio.c`**：
  - 实现了全局存储互斥锁 `vonnie_storage_lock()` / `vonnie_storage_unlock()`，解决 FATFS 跨任务并发踩踏。
  - 优化了 DMA 写入与 DAC 启停时序，规避关机/打断直流爆音与优先级反转。
- **`src/vonnie_network.h` / `src/vonnie_network.c`**：
  - 增加了 `vonnie_chat_audio()` 实时语音对话流协议客户端。
  - 支持了 `chat_cancelled` 标志位打断与流式 IMA ADPCM 音频接收边解边放。
  - 增加了 `vonnie_dump_diagnostics()` 遥测日志上报。
- **`src/mode_policy.h`**（新增）：定义日记与对话双模式的状态迁移规则。
- **`src/audio_session.h`**（新增）：定义 10 种音频状态与 6 级优先级的音频会话仲裁机制。

## 2. 后端服务变更 (`backend-stage` & `voonie/backend`)
- **`app/api/routers/hardware.py`**：
  - 新增 `@router.post("/chat")` 实时语音对话端点。
  - 校验设备授权与绑定状态，验证 16kHz WAV 音频格式。
  - 调用 `asr_service` 进行语音识别，对接现有 `pet_agent`（严格守护 Vonnie 情感伴侣边界）。
  - 调用 `DashScopeSpeech` 或模拟合成 TTS 语音，转码为 4:1 IMA ADPCM 二进制流下发。
- **`app/services/hardware.py` / `hardware_speech.py`**：
  - 保持 IMA 编码器与固件对齐。
- **`tests/test_hardware_chat.py`**（新增）：
  - 覆盖未授权、未绑定、音频异常、正常对话流、越界伴侣拒绝、设备吊销等 6 项测试用例。
