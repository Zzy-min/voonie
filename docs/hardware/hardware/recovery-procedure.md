# 紧急回滚与灾难恢复指南 (Recovery Procedure)

## 1. 安全底线与绝对禁令
在对硬件进行任何诊断、烧录或恢复时，必须遵守以下铁律：
1. **严禁执行 `erase_flash`**。全片擦除会抹除 0x9000 的 NVS 配对状态以及 0xF000 的 PHY 射频校准数据。
2. **严禁格式化 SD 卡**。用户历史录音数据与离线音频资源均位于 SD 卡。
3. **只写入指定分区**：烧录只允许写入 `0x10000` 偏移处（`factory` 固件分区）。

## 2. 灾难回滚操作（一键回退到已知安全基线）
若设备升级后出现任何不可恢复的异常，使用已验证的备份固件执行回滚：

```powershell
# 1. 确认备份文件哈希
Get-FileHash -Algorithm SHA256 "C:\Users\Lenovo\VolingBackups\known-issues-20261023\rollback-current-app-3MB.bin"
# 预期哈希: 6847cff53a414499500610b7b0a4c211d9d7de040e6797783a18622c0c2058fc

# 2. 烧录回滚固件到 0x10000 分区 (以 COM7 为例)
& "C:\Users\Lenovo\.codex\tools\voonie-hardware-venv\Scripts\python.exe" -m esptool --chip esp32s3 -p COM7 -b 460800 write_flash 0x10000 "C:\Users\Lenovo\VolingBackups\known-issues-20261023\rollback-current-app-3MB.bin"

# 3. 校验写入完整性
& "C:\Users\Lenovo\.codex\tools\voonie-hardware-venv\Scripts\python.exe" -m esptool --chip esp32s3 -p COM7 verify_flash 0x10000 "C:\Users\Lenovo\VolingBackups\known-issues-20261023\rollback-current-app-3MB.bin"
```

## 3. 全片 16MB 镜像恢复方案（终极救砖）
若设备分区表损坏或引导异常，使用完整 16MB 镜像覆盖全片：
```powershell
& "C:\Users\Lenovo\.codex\tools\voonie-hardware-venv\Scripts\python.exe" -m esptool --chip esp32s3 -p COM7 -b 921600 write_flash 0x0 "C:\Users\Lenovo\VolingBackups\known-issues-20261023\before-full-16MB.bin"
```
