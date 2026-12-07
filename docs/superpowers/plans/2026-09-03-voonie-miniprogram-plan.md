# Voonie 微信小程序 UI 重构与开发实施计划

基于提供的 10 页高保真设计参考图（`media_1788445639772.jpg`）及现有 `voonie` 项目（FastAPI 后端、SQLAlchemy 用户隔离数据库、AI Agent 与 RAG 记忆检索系统），制定本实施计划。

---

## 核心设计原则与技术选型

1. **核心定位**：一本住着一只小狗的私人治愈系数字手帐。
2. **迁移原则**：**业务与核心数据 100% 复用，端侧 View 层针对手机触控与小程序原生规范全面重构**。
3. **技术选型**：**Taro (React 18 + TypeScript) + Tailwind CSS**
   - 独立目录：`voonie/miniprogram`，与原有 `web-v2` 和 `backend` 平级。
   - 最大化复用 `web-v2/lib/api.ts` 的接口类型定义、错误捕获模型与状态机，网络层适配为 `Taro.request` / `Taro.uploadFile`。
   - 保证原有 Web 端不受任何破坏。

---

## User Review Required

- **独立工程目录**：小程序代码将初始化在 `voonie/miniprogram` 目录下，与 `web-v2` 平级，不破坏已有 Web 版本。
- **分享广场私密性保证**：参考图第 9 页包含“分享广场”，根据日记高度私密性原则，日记默认状态**必须为私密（Private）**，仅当用户在“发布日记”页主动勾选公开并确认时方可公开，杜绝用户隐私意外泄露。
- **真机与开发环境**：小程序编译输出为微信小程序原生工程（`miniprogram/dist`），可直接在微信开发者工具中导入预览，并可在配置合法域名后进行真机扫码体验。

---

## Proposed Changes

### Phase 1: 基础设施与 Design Tokens
- 在 `miniprogram/src/styles/tokens.scss` 建立 Design Tokens：
  - 背景色：`#FAF7F0`（暖米白）、`#F5EFE6`（居室壁纸）、`#FCFAF6`（手帐宣纸）
  - 品牌色：`#D9845B`（暖焦糖橙）、`#B86234`（按压深橙）
  - 小狗特征色：`#E4A968`（毛发金黄）、`#C26741`（领巾暖红）
  - 文字色：`#3D332A`（深暖灰褐）、`#7A6F64`（暖灰）
- 适配网络与安全存储层 `miniprogram/src/services/api.ts`：
  - 接入现有 FastAPI `/api/v1/*` 路由。
  - 支持 Token 轮换、401 自动刷新与设备会话保持。

---

### Phase 2: 页面开发与视觉高保真还原

#### 1. 登录 / 注册页 (`pages/auth/index`)
- 顶部 Voonie Logo 搭配手抱日记本的乖巧小狗。
- 邮箱/密码表单切换，支持“记住我”与当前数据库真实账号体系。

#### 2. 互动首页 (`pages/index/index`)
- 温暖居室场景插画，小狗端坐在圆形地毯上轻晃尾巴。
- 气泡问候：“今天过得怎么样？”；核心胶囊按钮：“🎙️ 说说今天发生的事”。
- 底部 TabBar（首页、日记、录音凸起大主键、绘本、我的）。

#### 3. AI 小狗快捷陪伴聊天 (`components/PetChatDrawer`)
- 顶部探出小狗半身像，半屏 BottomSheet 抽屉。
- 陪伴式气泡对话，支持快捷推荐词与服务端 RAG 历史记忆问答。

#### 4. 语音记录台 (`pages/record/index`)
- “我在听…… 慢慢说，Voonie 一直在这里”。
- 侧耳倾听态小狗（`listening`），动态声波曲线与时间码。
- 原生 `wx.getRecorderManager()` 录音，切后台自动暂存 Draft。

#### 5. AI 整理过程 (`pages/generation/index`)
- 步骤化故事清单（转录 $\rightarrow$ 理解 $\rightarrow$ 分析情绪 $\rightarrow$ 整理日记 $\rightarrow$ 绘制微绘本）。
- 伏案握笔写字的小狗手绘动画，轮询真实 Job 状态。

#### 6. 翻页手帐式图文日记 (`pages/diary/index`)
- 活页装订环扣质感、纸张肌理、心情书签。
- 日记完整正文与生动画作交错纵向排版，底部悬浮工具栏。

#### 7. 回忆日历与时光轴 (`pages/calendar/index`)
- 5月月历视图，带日记的日期标有红心/爪印标记。
- 当日记忆小卡片（心情标签、时间、微绘本缩略图）。

#### 8. 个人主页 (`pages/profile/index`)
- 陪伴天数、日记数、绘本数统计。
- 功能清单与坐在一摞书上的陪伴小狗。

#### 9. 发布与分享日记 (`pages/share/index`)
- 用户自主选择可见范围，一键生成带小程序码的手帐长图分享卡片。

---

## Verification Plan

### 1. 编译与类型检查
- `npm run build:weapp` 编译无报错。
- `npm run typecheck` TypeScript 静态检查全通过。

### 2. 微信开发者工具验证
- 页面路由切换流畅，TabBar 状态正确。
- 录音模拟、音频上传、日记生成链路正常。
- 键盘弹起与安全区（Safe Area）适配检查。

### 3. API 联调与多用户隔离验证
- 注册新用户与登录旧用户，确认日记和检索内容完全隔离。
- 验证原有 Web 网站正常运行不受影响。
