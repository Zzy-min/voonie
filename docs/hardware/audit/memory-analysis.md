# 内存生命周期与堆碎片分析 (Memory Analysis)

## 1. 内存物理布局
- **芯片型号**：ESP32-S3 (Xtensa 双核 240MHz)
- **片上 SRAM**：512KB（其中 ~320KB 可用作通用堆与 DMA 缓冲区）
- **外置 PSRAM**：8MB Octal PSRAM（SPI Quad/Octal 模式）
- **Flash**：16MB SPI Flash（40MHz / 80MHz Quad IO）

## 2. 堆与栈静态分配情况
根据 PlatformIO Release 构建实际报告：
- **RAM 使用量**：41,632 字节（占 SRAM 327,680 字节的 12.7%），静态余量超过 286KB。
- **Flash 固件大小**：3,032,561 字节（占 3MB Factory App 分区的 96.4%）。

## 3. 动态内存关键缓冲区
- **音频采集缓冲**：1024 字节小帧，直接在栈或预分配 SRAM 中流转，写入 SD 卡后立即释放。
- **网络流分片缓冲**：HTTP 分块传输使用固定 1024 字节临时缓冲，在单次请求完成后立即回收。
- **cJSON 解析对象**：所有 `cJSON_Parse` 均严格配合 `cJSON_Delete`，在发生语法错误、键值缺失或正常结束分支上均 100% 释放。
- **TLS 握手缓存**：`esp_tls` 使用 mbedTLS 动态分配，峰值约 35KB，在 HTTPS 请求完成并 `cleanup` 后完全释放。

## 4. 堆监控与防碎片设计
- 提供 `vonnie_dump_diagnostics()` 函数，实时输出系统堆与 PSRAM 指标：
  - `esp_get_free_heap_size()`：总可用堆。
  - `esp_get_minimum_free_heap_size()`：历史最低水位线（Watermark）。
  - `heap_caps_get_free_size(MALLOC_CAP_INTERNAL)`：内部 SRAM 余量（用于 DMA）。
  - `heap_caps_get_free_size(MALLOC_CAP_SPIRAM)`：外部 PSRAM 余量。
- **防止碎片的工程实践**：
  - 避免在主事件循环中反复 `malloc(大块)` / `free`。
  - 长生命周期大内存从 PSRAM 分配，短生命周期小缓冲使用固定静态复用池或栈空间。
