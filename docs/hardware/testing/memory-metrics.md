# 内存与资源使用指标 (Memory Metrics)

## 1. 固件内存开销（PlatformIO 编译统计）
- **RAM 占用**：41,632 字节（占 SRAM 327,680 字节的 12.7%）
- **Flash 固件大小**：3,032,561 字节（占 3MB Factory App 分区的 96.4%）

## 2. 运行时任务栈水位 (High Watermark)
- `app_main`：配置 8192 字节，剩余最小栈空间约 4200 字节。
- `network_task`：配置 8192 字节，剩余最小栈空间约 3100 字节（TLS 握手时达到峰值）。
- `led_task`：配置 2048 字节，剩余最小栈空间约 1200 字节。

## 3. 内存诊断遥测规范 (`vonnie_dump_diagnostics`)
日志输出格式：
```
I (xxxx) DIAG: DIAGNOSTICS uptime_ms=60000 heap_free=286120 min_heap=272440 internal=286120 psram=8388608 wifi=1 bound=1
```
可通过 USB JTAG 串口向设备发送 `"DIAG"` 字符随时触发手动打印。
