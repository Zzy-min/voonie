# 设备与后端协议契约 (Device Backend Contract)

## 1. 认证规范
- **Header**: `Authorization: Bearer <device_token>`
- **Token 结构**: `hw_<UUID>.<43_characters_urlsafe_secret>`
- **未绑定或吊销返回**: `HTTP 401 Unauthorized` / `HTTP 403 Forbidden`

## 2. 接口列表

### 2.1 配对与认领
- **POST `/api/v1/hardware/pairings`**:
  - 请求: `{"name": "Vonnie"}`
  - 响应: `{"device_id": "...", "device_token": "...", "pairing_code": "...", "expires_in": 600}`
- **POST `/api/v1/hardware/claim`**:
  - 请求: `{"code": "8位配对码"}`
  - 响应: 设备绑定视图

### 2.2 日记录音上传
- **POST `/api/v1/hardware/recordings`**:
  - 表单参数: `recording_id`, `captured_at`, `timezone`, `audio_file` (WAV)
  - 响应: `HTTP 202 Accepted`，返回 `recording_view`
- **GET `/api/v1/hardware/recordings/{recording_id}`**:
  - 查询处理进度：`state: "queued" | "processing" | "ready" | "failed"`

### 2.3 绘本朗读
- **POST `/api/v1/hardware/playback/latest`**: 请求最新绘本朗读任务
- **POST `/api/v1/hardware/playback/previous`**: 请求历史绘本朗读任务
- **GET `/api/v1/hardware/playback/{playback_id}/audio`**: 获取 PCM/IMA 朗读音频流

### 2.4 Vonnie 实时双向语音对话
- **POST `/api/v1/hardware/chat`**:
  - 请求格式: `multipart/form-data`
  - 字段: `audio_file` (16kHz 16-bit 单/双声道 PCM WAV，时长 0 < duration <= 30 秒)
  - 响应格式: `HTTP 200 OK`
  - 响应头:
    - `Content-Type: application/octet-stream`
    - `X-Audio-Sample-Rate: 16000`
  - 响应体: `VIMA0001` (8字节魔数) + 4-bit IMA ADPCM 音频二进制流
  - 错误码:
    - `401 invalid_device_token`: 设备未授权或已解绑
    - `403 device_not_bound`: 设备尚未被用户认领
    - `413 audio_too_large`: 音频超过 2MB
    - `415 invalid_audio`: 非标准 16kHz WAV 音频
    - `429 rate_limit_exceeded`: 触发频控
    - `503 asr_not_configured`: 语音识别服务异常
