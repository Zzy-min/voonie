# 网络通信与流式传输审查 (Network Review)

## 1. 协议栈设计
- **传输层**：Wi-Fi Station 模式，ESP-IDF `esp_wifi`，WPA2-PSK 加密。
- **安全层**：TLS 1.3 / 1.2，通过 `esp-tls` / mbedTLS 进行客户端鉴权与会话加密。
- **应用层**：RESTful HTTPS + 分块流式传输（Chunked Transfer Encoding）。

## 2. 身份认证与安全模型
- **硬件令牌**：设备配对成功后生成 `hw_<UUID>.<43_char_secret>`。
- **单向认证**：请求头携带 `Authorization: Bearer <device_token>`。
- **防越权**：设备只能访问绑定账号下的日记与朗读任务，解绑后令牌立即吊销，返回 401。
- **配对码防爆破**：配对码有效期 10 分钟，并针对 IP 与设备 ID 实施细粒度频控（Rate Limiting）。

## 3. 实时语音对话流（Real-time Chat Protocol）
- **请求**：`POST /api/v1/hardware/chat`
  - 请求头：`Content-Type: multipart/form-data`
  - 负载：`audio_file` 字段包含 16kHz WAV 语音片段
- **响应**：`200 OK`
  - `Content-Type: application/octet-stream`
  - `X-Audio-Sample-Rate: 16000`
  - 数据流：前 8 字节为 `VIMA0001` 魔数，后随 4-bit IMA ADPCM 音频包。
- **打断响应机制**：
  若在语音接收播放过程中用户按下 K3，固件将原子变量 `chat_cancelled` 设为 `true`，立即关闭 HTTP 套接字并停止 I2S 输出，实现毫秒级即时打断。
