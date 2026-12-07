# 存储架构与文件系统审查 (Storage Review)

## 1. SD 卡与 FATFS 配置
- **总线模式**：SDMMC 1-line 模式（引脚：CLK=GPIO 14, CMD=GPIO 15, D0=GPIO 2）。
- **文件系统**：FAT32，格式化分配单元 4096 字节。
- **挂载点**：`/sdcard`。

## 2. 目录规范与文件命名
- **本地日记录音**：`/sdcard/REC_<timestamp>.WAV`
- **本地日记元数据清单**：`/sdcard/REC_<timestamp>.JSON`
- **实时对话临时缓存**：`/sdcard/CHAT_IN.WAV`
- **本地音频提示音**：`/sdcard/PROMPTS/`（预置就绪提示音、配对提示音、错误提示音）

## 3. 存储线程安全与互斥方案
- **问题**：FatFS 本身在处理跨任务多目录遍历与写文件时存在共享上下文竞争。
- **解决方案**：引入 `vonnie_storage_lock()` / `vonnie_storage_unlock()` 全局互斥锁。
- **操作规则**：
  1. 录音文件创建、数据块追加、写入完成关闭操作，均在锁保护下执行。
  2. 网络线程轮询清单目录与状态更新写回，必须先获取存储锁。
  3. 严禁持锁进行网络网络传输或任何形式的长延时等待。
