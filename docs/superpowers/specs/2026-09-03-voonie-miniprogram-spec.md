# Voonie 微信小程序架构设计规范 (Mini Program UI & Architecture Spec)

## 一、 产品核心定位与交互哲学
- **定位**：一本住着一只小狗的私人治愈系数字手帐。
- **核心体验流**：
  $$\text{日常语音倾诉} \longrightarrow \text{小狗共情倾听} \longrightarrow \text{ASR精准转录} \longrightarrow \text{AI整理真实日记} \longrightarrow \text{提取关键场景绘制微绘本} \longrightarrow \text{珍藏手帐时光轴} \longrightarrow \text{小狗带着回忆陪伴聊天}$$
- **视觉风格**：温暖、治愈、微绘本、低饱和、轻复古、纸张手帐感。坚决杜绝 AI SaaS、科技蓝、强阴影 Card Wall。

---

## 二、 架构审计与复用策略

### 1. 业务与服务端架构（100% 保留复用）
- **后端服务**：现存 Python FastAPI (`backend/app/main.py`)，遵循 `/api/v1/*` 契约。
- **数据库隔离**：SQLAlchemy 2.0 Async + SQLite/PostgreSQL，所有数据表均绑定 `user_id`，严格服务端隔离。
- **AI 流水线**：
  - ASR：Faster-Whisper / OpenAI Whisper
  - LLM：GPT-4o-mini / DeepSeek-Chat（四格分镜拆解、情绪评分、CBT 宠物共情对话）
  - Image：Volcengine Seedream / DALL-E 3
  - RAG：`memory_service.py` 向量/关键词多模态情境检索

### 2. 端侧架构选型：Taro + React 18/19 + TypeScript
- **工程目录**：`miniprogram/`（与 `backend`、`web-v2` 平级，互不干扰）
- **代码复用**：
  - 直接复用 `web-v2/lib/api.ts` 的接口类型定义、错误体系 (`ApiError`)、数据验证模型。
  - API 网络层将 `fetch` 适配为 `Taro.request` / `wx.request`，将 `localStorage` 适配为 `Taro.setStorageSync`。
  - 录音使用原生 `wx.getRecorderManager()`，文件上传使用 `wx.uploadFile`。

---

## 三、 Design Tokens (色彩、排版与规范)

```css
:root {
  /* 背景色系 */
  --bg-primary: #FAF7F0;       /* 柔和暖米白底色 */
  --bg-secondary: #F5EFE6;     /* 温暖居室壁纸底色 */
  --bg-surface: #FFFFFF;       /* 纸张白 */
  --bg-surface-soft: #F6F0E6;  /* 浅杏色辅助容器 */
  --bg-book-paper: #FCFAF6;    /* 手帐内页厚宣纸质感 */

  /* 品牌与点缀色 */
  --primary: #D9845B;          /* 暖焦糖色 / 日落橙 */
  --primary-pressed: #B86234;  /* 按钮按压加深色 */
  --primary-soft: #FDF3EB;     /* 浅色胶囊背景 */
  --accent-fur: #E4A968;       /* 小狗毛色金黄 */
  --accent-scarf: #C26741;     /* 小狗暖棕红小领巾 */
  --accent-heart: #E07A5F;     /* 情绪小红心 */
  --accent-green: #819875;     /* 治愈草木绿 */

  /* 文字色系 */
  --text-primary: #3D332A;     /* 深暖炭褐（非纯黑，柔和自然） */
  --text-secondary: #7A6F64;   /* 中度暖灰 */
  --text-muted: #ABA094;       /* 浅咖辅助字 */

  /* 边框与阴影 */
  --border-soft: #E8DFD3;      /* 纤细米咖线 */
  --shadow-soft: 0 4px 16px rgba(118, 93, 70, 0.06);
  --shadow-book: 0 8px 24px rgba(61, 51, 42, 0.08);

  /* 圆角与间距 */
  --radius-sm: 8px;
  --radius-md: 16px;
  --radius-lg: 24px;
  --radius-pill: 9999px;
}
```

---

## 四、 页面清单与核心规范

1. **`pages/auth/index` (登录/注册)**
   - Voonie 暖色手绘 Logo + 抱着日记本的乖巧小狗。
   - 邮箱/密码切换，支持当前系统账号体系，预留微信快捷登录入口。
   - 完备表单状态校验（Focus、Error、Loading、Disabled）。

2. **`pages/index/index` (互动首页)**
   - 顶部：日期、通知铃铛、设置。
   - 主体：温馨居室插画背景，小狗坐在圆形地毯上轻晃尾巴，身旁放着日记本与毛线球。
   - 动态问候气泡：“今天过得怎么样？”（点击可与小狗互动）。
   - 核心 CTA 药丸按钮：`🎙️ 说说今天发生的事`。
   - 底部 5 项专属 TabBar（首页、日记、录音大圆形按钮、绘本、我的）。

3. **`components/PetChatDrawer` (AI 小狗快捷陪伴聊天)**
   - 顶部趴着半个身子的小狗头像。
   - 半屏可拖拽/可展开 BottomSheet 抽屉。
   - 陪伴式流式气泡对话（短句、温暖、带有语气词）。
   - 快捷气泡（“陪我聊聊”、“日记一下”、“我也想放松”）。
   - 历史检索调用服务端 RAG，回答带着记忆（如“上周你说过想去吃火锅……”）。

4. **`pages/record/index` (语音记录台)**
   - 极简安静氛围，页面顶部“我在听…… 慢慢说，Voonie 一直在这里”。
   - 小狗切换为 `listening` 状态（侧耳倾听）。
   - 动态声波可视化与计时器 `00:32`。
   - 暂停、结束了（中间大主键）、重新录制。
   - 本地 Draft 机制，麦克风权限拒绝时温和提示并支持文字输入降级。

5. **`pages/generation/index` (AI 整理过程)**
   - 拒绝单调 Spinner，采用故事化清单（整理文字 $\rightarrow$ 整理今天的事 $\rightarrow$ 分析情绪 $\rightarrow$ 生成日记 $\rightarrow$ 绘制插画）。
   - 真实对应服务端 Job 状态，无虚假百分比。
   - 伏案写字的小狗手绘动画。

6. **`pages/diary/index` (翻页手帐式图文日记)**
   - 书脊环扣与米黄宣纸质感，右侧心情标签书签。
   - 完整日记正文与 AI 微绘本插图交错纵向排版，绝不为生图而压缩删减用户文字。
   - 底部工具栏：上一页/下一页、编辑、切换微色、分享。

7. **`pages/calendar/index` (回忆日历与时光轴)**
   - 月历视图，带日记的日期标有红心/爪印。
   - 下方呈现当天记忆卡片（含心情胶囊、时间、微绘本缩略图）。

8. **`pages/profile/index` (个人主页)**
   - 用户头像、昵称、“Voonie 陪伴你 X 天”。
   - 数据概览：日记数、绘本数、语音天数。
   - 功能列表：我的日记、我的绘本、时光时光、收藏、隐私与安全等。

9. **`pages/share/index` (发布与分享日记)**
   - 默认私密（Private），必须由用户主动勾选公开范围。
   - 支持生成带微信小程序码的连环画朋友圈卡片。

---

## 五、 小狗统一状态机设计
小狗视觉必须保证为同一只（头身比例 1:1.2、金黄卷毛、棕红小领巾、圆鼻黑豆眼）：
- `idle`: 首页呼吸轻晃、眨眼
- `listening`: 录音时侧耳认真倾听
- `thinking`: AI 思考/整理时握笔托腮
- `talking`: 聊天气泡吐出时轻晃小爪
- `happy`: 生成成功/保存成功时开朗笑脸摇尾巴
- `sleepy`: 长时间无操作时趴着打瞌睡
