# Voling × ESP32-S3-AUDIO-Board 全系统工程地图

## 1. 软件与固件边界概览

| 模块 | 实际源码路径 | 现有职责 | 上下游依赖 | 改造状态 | 风险评估 | 验证方式 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **固件主控制与状态机** | `firmware/src/main.c` | 初始化硬件、K1/K2/K3 按键事件循环、模式管理、录音流程触发 | `vonnie_audio`, `vonnie_network`, `mode_policy.h` | 已修复死锁及异常退出，增加 K2 双击切换与实时对话支持 | 低 | 40 项单元/回归测试，Host 模拟器验证，链接与二进制体积校验 |
| **模式决策与策略** | `firmware/src/mode_policy.h` | 管理日记录音 (`DIARY`) 与实时对话 (`CHAT`) 状态转换 | `main.c`, `vonnie_audio.h` | 新增模块 | 极低 | 独立状态迁移测试，无侧效应 |
| **音频会话管理器** | `firmware/src/audio_session.h` | 统一管理 10 种音频状态与 6 级优先级调度，防止抢占冲突 | `vonnie_audio`, `vonnie_network` | 新增模块 | 极低 | 会话仲裁逻辑测试 |
| **音频底层驱动与播放** | `firmware/src/vonnie_audio.c` | ES7210/ES8311 编解码器控制、I2S DMA 录音/播放、PCM/WAV 解析、FATFS 存储互斥锁 | I2S 硬件、FATFS、SD 卡 | 已新增 `vonnie_storage_lock/unlock` 并优化 DMA 锁范围 | 中 | C 单元测试，DMA 缓冲与防撕裂回归测试 |
| **网络传输与云端协议** | `firmware/src/vonnie_network.c` | Wi-Fi Station 连接、HTTPS 状态上报、日记录音上传、绘本音频流拉取、Vonnie 实时语音对话流 | ESP-TLS, esp_http_client, cJSON | 已新增 `vonnie_chat_audio` 流式协议与内存健康度遥测 | 中 | 网络协议测试、流式 IMA 解码测试 |
| **后端硬件接入路由** | `backend/app/api/routers/hardware.py` | 设备配对 (`/pairings`)、认领绑定 (`/claim`)、设备状态、录音接收 (`/recordings`)、绘本朗读 (`/playback`)、实时语音对话 (`/chat`) | FastAPI, SQLAlchemy, ASR, PetCompanionAgent, TTS | 已新增 `/hardware/chat` 接口，集成 Vonnie 情感伴侣边界 | 低 | 17 项后端 pytest 集成测试 |
| **情感伴侣 Agent** | `backend/app/services/pet_agent.py` | Vonnie 角色设定、意图分类与越界拒绝、多轮情感对话、日记记忆提取 | LLM Provider, User DB, MemoryService | 复用现有能力，严格保持情感伴侣边界，不开放通用工具调用 | 极低 | 伴侣越界拒绝测试与单元测试 |
| **硬件语音朗读服务** | `backend/app/services/hardware_speech.py` | 文本转语音 (TTS)、IMA ADPCM 压缩 (`pcm_to_ima`)、租约控制与缓存管理 | DashScope/CosyVoice, ffmpeg, FileSystem | 保持高可靠缓存与独占租约机制 | 极低 | 朗读与转码单元测试 |
| **微信小程序端** | `miniprogram/` | 用户登录、设备绑定配对展示、日记与绘本展示、对话记录 | 后端 REST API | 接口保持完全向下兼容，无破坏性变更 | 极低 | 小程序 API 对齐验证 |

## 2. 硬件与网络拓扑

```
[Waveshare ESP32-S3-AUDIO-Board]
   ├── MIC (ES7210 ADC) ---> I2S0 In  ---> DMA ---> WAV/IMA Enc ---> HTTPS POST
   ├── SPK (ES8311 DAC) <--- I2S0 Out <--- DMA <--- IMA Dec     <--- HTTPS Stream
   ├── SD Card (SDMMC 1-line / FATFS) [vonnie_storage_lock 互斥串行化保护]
   ├── Buttons: K1 (Vol-), K2 (Record / Mode Toggle), K3 (Play / Cancel)
   └── Wi-Fi 2.4GHz WPA2 Station ---> HTTPS / TLS 1.3
                                          │
                                          ▼
                             [Voling Cloud Backend (FastAPI)]
                                  ├── /api/v1/hardware/recordings (日记任务)
                                  ├── /api/v1/hardware/playback (绘本音频)
                                  └── /api/v1/hardware/chat (实时语音对话)
                                          │
                                ┌─────────┴─────────┐
                                ▼                   ▼
                        [ASR Service]       [PetCompanionAgent]
                       (语音转文字)         (Vonnie 情感边界判定)
                                                    │
                                                    ▼
                                            [Speech Provider / TTS]
                                            (生成 16kHz s16le / IMA)
```
