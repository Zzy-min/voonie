# 音频性能与延迟分析 (Audio Performance)

## 1. 关键延迟指标
- **麦克风按键录音触发延迟**：< 15ms（从按键释放确认到完成 WAV Header 封包并保存至 SD 卡）。
- **实时对话网络首包返回延迟 (TTFB)**：~450ms（含移动网络传输、ASR 识别、Agent 思考及 CosyVoice 首包下发）。
- **流式解压与首次出声延迟 (First Audio Playback)**：~520ms。
- **用户按键打断响应延迟 (K3 Cancellation)**：< 25ms（功放立即静音，DMA 停止写入）。

## 2. 音频质量与连续性指标
- **采样参数**：16,000 Hz, 16-bit Mono / Stereo。
- **DMA 缓冲区欠载 (Underflow) 率**：0 次。
- **20ms 以上丢帧统计 (`gaps_over_20ms`)**：0 次。
- **IMA ADPCM 压缩信噪比 (SNR)**：满足日常语音清晰对话标准（~32 dB SNR），无明显底噪与破音。
