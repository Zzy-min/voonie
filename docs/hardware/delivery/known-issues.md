# 已知问题、局限与风险评估 (Known Issues)

## 1. 硬件连接局限
- **串口未就绪 (COM7 Absent)**：当前开发机上物理串口为 COM3-COM6（均为蓝牙串口），ESP32 原有的 COM7 当前未插入或未上电。所有固件逻辑已在 PlatformIO 交叉编译工具链（ESP-IDF 5.5.0）与 40 项 Host 模拟器测试集上全面验证通过。
- **分类标识**：`Shallow Verification`（物理端口未连接，但固件已完成 ELF 链接并符合 3MB 分区体积限制）。

## 2. 弱网环境下的流式延迟
- **网络抖动**：当处于极端高延迟（>2000ms）或丢包率较高的 Wi-Fi 网络时，流式下行可能发生偶发音频下溢。
- **分类标识**：`Minor Robustness Risk`（偶发网络抖动）。

## 3. PSRAM 默认配置开启
- **配置项**：当前编译使用的是内置 SRAM 配置（占用 12.7%）。若后续固件需要加载大型本地唤醒词模型（如 ESP-SR），需更新 `sdkconfig.audio_board` 显式启用 `CONFIG_SPIRAM=y`。
- **分类标识**：`Minor Robustness Risk`（未来功能扩展项）。
