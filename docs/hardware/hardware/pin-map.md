# 开发板引脚映射表 (Pin Map)

## 1. 音频 I2S 总线映射
| 信号名称 | ESP32-S3 GPIO | 功能说明 | 连接芯片 |
| :--- | :--- | :--- | :--- |
| **I2S_MCLK** | GPIO 0 | 主时钟 (Master Clock) | ES7210 / ES8311 |
| **I2S_BCLK** | GPIO 1 | 位时钟 (Bit Clock) | ES7210 / ES8311 |
| **I2S_WS / LRCK** | GPIO 2 | 声道选择/字时钟 (Word Select) | ES7210 / ES8311 |
| **I2S_DOUT** | GPIO 3 | 音频输出数据 (Data Out) | ES8311 DAC |
| **I2S_DIN** | GPIO 4 | 音频输入数据 (Data In) | ES7210 ADC |
| **PA_ENABLE** | GPIO 46 | 扬声器功放使能 (高电平开启) | 音频功放芯片 |

## 2. I2C 控制总线映射
| 信号名称 | ESP32-S3 GPIO | 功能说明 | 连接芯片 |
| :--- | :--- | :--- | :--- |
| **I2C_SCL** | GPIO 5 | I2C 时钟总线 | ES7210, ES8311, PCA9554 |
| **I2C_SDA** | GPIO 6 | I2C 数据总线 | ES7210, ES8311, PCA9554 |

## 3. SDMMC 存储接口映射
| 信号名称 | ESP32-S3 GPIO | 功能说明 |
| :--- | :--- | :--- |
| **SD_CLK** | GPIO 14 | SDMMC 时钟线 |
| **SD_CMD** | GPIO 15 | SDMMC 命令线 |
| **SD_D0** | GPIO 2 / GPIO 13 | SDMMC 数据线 (1-line 模式) |

## 4. 按键与指示灯映射
| 名称 | 接口引脚 / 扩展定义 | 功能说明 |
| :--- | :--- | :--- |
| **K1** | PCA9554 / Pin 0 | 音量减小 (Volume Down) |
| **K2** | PCA9554 / Pin 1 | 长按录音；双击切换日记/对话模式 |
| **K3** | PCA9554 / Pin 2 | 短按朗读/取消；即时打断语音 |
| **RGB LED** | GPIO 38 | WS2812B 数据线 (灯效驱动) |
