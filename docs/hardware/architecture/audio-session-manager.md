# 统一音频会话管理器 (Audio Session Manager)

## 1. 会话状态与优先级层级 (`audio_session.h`)

系统定义了 10 种音频状态，并严格划分为 6 级优先级：

| 优先级 | 等级枚举 | 对应状态 | 抢占规则 |
| :---: | :--- | :--- | :--- |
| **P5 (最高)** | `AUDIO_PRIO_SYSTEM_ALERT` | `SESSION_STATE_PROMPT` | 硬件告警、错误提示音，强制打断其他低级会话 |
| **P4** | `AUDIO_PRIO_USER_RECORDING` | `SESSION_STATE_RECORDING_DIARY`, `SESSION_STATE_RECORDING_CHAT` | 用户主动按下录音按键，立即静音并暂停任何后台播放 |
| **P3** | `AUDIO_PRIO_REALTIME_CHAT` | `SESSION_STATE_CHAT_STREAMING` | Vonnie 实时陪伴语音回复播放 |
| **P2** | `AUDIO_PRIO_STORY_PLAYBACK` | `SESSION_STATE_STORY_PLAYING` | 绘本故事音频长音频播放 |
| **P1** | `AUDIO_PRIO_BACKGROUND` | `SESSION_STATE_IDLE_ACTIVE` | 背景缓存准备或空闲保持 |
| **P0 (最低)** | `AUDIO_PRIO_IDLE` | `SESSION_STATE_IDLE` | 待机，硬件 Codec 处于低功耗模式 |

## 2. 会话生命周期与冲突仲裁
1. **请求准入 (`request_session`)**：
   - 当请求优先级高于当前会话时，低优先级会话收到 `SESSION_EVENT_INTERRUPT` 信号，释放 DAC/DMA 并退至就绪态。
   - 当请求优先级低于或等于当前会话时，新请求被拒绝或排队，杜绝两个任务同时向 I2S DMA 写入导致破音或崩溃。
2. **退出释放 (`release_session`)**：
   - 播放或录音结束后，明确通知管理器退出当前会话，扬声器功放静音，状态机重置为 `SESSION_STATE_IDLE`。
