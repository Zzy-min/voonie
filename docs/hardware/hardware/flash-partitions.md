# Flash 分区结构规范与校验 (Flash Partitions)

## 1. 物理容量与分区划分
- **Flash 物理总容量**：16MB (16,777,216 字节 / 0x1000000)
- **分区表偏移**：`0x8000` (大小 0xC00)

| 分区名称 | 类型 | 子类型 | 起始偏移 (Offset) | 分区大小 (Size) | 保护级别 |
| :--- | :---: | :---: | :--- | :--- | :---: |
| **nvs** | data | nvs | `0x9000` | `0x6000` (24 KB) | 严格保护（禁止擦除，存放 Wi-Fi 与配对 Token） |
| **phy_init** | data | phy | `0xf000` | `0x1000` (4 KB) | 严格保护（禁止擦除，存放射频校准数据） |
| **factory** | app | factory | `0x10000` | `0x300000` (3 MB = 3,145,728 B) | 可安全增量烧录固件应用 |

## 2. 基线固件与备份哈希
- **全片备份 (16MB)**：
  - 路径：`C:\Users\Lenovo\VolingBackups\known-issues-20261023\before-full-16MB.bin`
  - 大小：16,777,216 字节
  - SHA256：`649839856dde0311d76417abdd4b7ad7a325698ea8f018ee37c24de89891f1d7`
- **历史应用固件 (3MB)**：
  - 路径：`C:\Users\Lenovo\VolingBackups\known-issues-20261023\rollback-current-app-3MB.bin`
  - 大小：3,029,392 字节
  - SHA256：`6847cff53a414499500610b7b0a4c211d9d7de040e6797783a18622c0c2058fc`
- **当前增量编译固件**：
  - 路径：`firmware/.pio/build/audio_board/firmware.bin`
  - 大小：3,032,561 字节（严格受控于 3MB Factory 分区范围内，占比 96.4%）
