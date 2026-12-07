# 编译、测试与烧录指南 (Build and Flash)

## 1. 固件编译命令
```powershell
$env:PLATFORMIO_CORE_DIR = "C:\Users\Lenovo\.codex\tools\voonie-platformio"
& "C:\Users\Lenovo\.codex\tools\voonie-hardware-venv\Scripts\pio.exe" run -d "C:\Users\Lenovo\.codex\hardware\voonie\20261023\known-issues\firmware"
```
产物位置：
`C:\Users\Lenovo\.codex\hardware\voonie\20261023\known-issues\firmware\.pio\build\audio_board\firmware.bin`

## 2. 固件单元与回归测试
```powershell
& "C:\Users\Lenovo\.codex\tools\voonie-hardware-venv\Scripts\pytest.exe" -v "C:\Users\Lenovo\.codex\hardware\voonie\20261023\known-issues\tests"
```

## 3. 后端服务与实时语音对话测试
```powershell
$env:PYTHONPATH="C:\Users\Lenovo\.codex\hardware\voonie\20261019\story-history\backend-stage;C:\Users\Lenovo\.codex\hardware\voonie\20261019\story-history\backend-stage\voonie\backend"
& "C:\Users\Lenovo\.codex\tools\voonie-hardware-venv\Scripts\pytest.exe" -v "C:\Users\Lenovo\.codex\hardware\voonie\20261019\story-history\backend-stage\voonie\backend\tests\test_hardware.py" "C:\Users\Lenovo\.codex\hardware\voonie\20261019\story-history\backend-stage\voonie\backend\tests\test_hardware_chat.py"
```

## 4. 固件安全烧录（仅当硬件物理连接时执行，以 COM7 为例）
> **注意**：烧录前必须再次确认目标端口与分区，绝对禁止全片擦除。
```powershell
& "C:\Users\Lenovo\.codex\tools\voonie-hardware-venv\Scripts\python.exe" -m esptool --chip esp32s3 -p COM7 -b 460800 write_flash 0x10000 "C:\Users\Lenovo\.codex\hardware\voonie\20261023\known-issues\firmware\.pio\build\audio_board\firmware.bin"
```
烧录后验证校验和：
```powershell
& "C:\Users\Lenovo\.codex\tools\voonie-hardware-venv\Scripts\python.exe" -m esptool --chip esp32s3 -p COM7 verify_flash 0x10000 "C:\Users\Lenovo\.codex\hardware\voonie\20261023\known-issues\firmware\.pio\build\audio_board\firmware.bin"
```
