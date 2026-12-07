# Voling 三项提升真机验收

## 萌宠聊天页键盘遮挡修复（2026-10-02 12:56）

- 原因：仅提高固定输入栏的位置，消息列表视口高度没有随键盘缩小，数值滚动不能避免末尾消息被盖住。
- 修改：键盘打开时按实际高度缩小页面；布局更新后重置末尾锚点并在 nextTick 滚动；共享会话更新也使用同一锚点。键盘关闭及页面离开恢复原布局。
- 验证：8 项键盘及会话测试通过，完整小程序 TypeScript 检查通过，代码审阅无阻塞问题，官方预览打包成功。
- vivo V2458A 无线调试验证长回复末尾上移可见、收起恢复、重复弹出；截图 `pet-keyboard-raised.png`、`pet-keyboard-restored.png`、`pet-keyboard-reopened.png`。未删除历史或额外调用聊天 API。
- 修复已上传开发版 1.0.1：CLI `√ upload`、退出码 0，包大小 1,890,712 bytes；回执 `../outputs/three-improvements/wechat-upload-1.0.1-pet-keyboard-20261002.json`。未提交审核或正式发布。

## 2026-10-02 修复与开发版上传复验

以下记录补充并更新下方初次验收的状态，原始发现保留用于追溯。

- 已修复首页日期归类：服务端 UTC 时间按设备时区换算后归类，跨日测试通过。vivo V2458A 无线调试截图 `device-overlay-close-verified.png` 确认测试日记显示在“今天的记录”。
- 已在首页挂载聊天抽屉，点击 Vonnie 或提示文字可进入。截图 `device-overlay-open-verified.png` 与 `device-overlay-pet-context-verified.png` 确认抽屉和聊天页读取同一份已有记录。
- 复验发现底部导航遮挡抽屉输入框，已修复为打开时隐藏导航、关闭及页面离开时恢复。`device-overlay-keyboard.png` 确认键盘弹出时输入框可见；`device-overlay-close-verified.png` 确认关闭后导航恢复，随后成功切换到萌宠页。
- 20 项相关本地测试通过；追加导航显隐验证后，3 项日期及首页测试再次通过。完整小程序 TypeScript 检查及最终本地构建成功。模拟器自动化脚本受请求模拟设置影响未完成，未计为通过；上述界面结论来自实际手机截图。
- 使用当前 `miniprogram` 源码上传开发版 **1.0.1**，AppID `wxc57365e385acdbb2`。微信开发者工具 CLI 返回 `√ upload`，进程退出码 0，上传包大小 **1,890,374 bytes**。回执：`../outputs/three-improvements/wechat-upload-1.0.1-three-improvements-20261002.json`。
- 本轮仅修复前端并上传开发版，后端沿用此前已部署的新实现。未提交审核或正式发布。下方尚未覆盖的失败场景及完整速度对比仍未覆盖，不据此宣称全部验收通过。

## 结论

2026-10-02 在 vivo V2458A 真机的微信预览构建完成一次三图日记生成及4轮真实聊天。三图选取、逐图用途与正文开关、段落配图、真实中间进度、多轮信息纠正及切页/关闭重开后的会话保留通过。发现首页日期归类问题；抽屉及完整性能对比未完成真机验证，因此本次不是全部验收通过。

## 构建与部署

- 测试使用当前源码经微信开发者工具 CLI preview 打包的预览版本，包大小 1,887,303 bytes。预览凭据与二维码：`../outputs/three-improvements/device-preview-20261002.json`、`device-preview-20261002.png`。
- 用户明确授权部署现有服务器并消耗少量 API 额度。部署13个后端文件，服务器 SHA-256 与本地逐项一致，内网及公网健康检查成功，服务 active/running、NRestarts=0。
- 服务端源码及数据库备份：`/opt/sites/vonnie.xyz/backups/three-improvements-20261002-015304`。无依赖替换、数据库迁移或 .env 修改。部署凭据：`../outputs/three-improvements/backend-deploy-receipt-20261002.txt`。
- 版本号未变更；本次未上传新开发版本、提交审核或正式发布。

## 真机结果

|检查|实际结果|证据文件（outputs/three-improvements）|
|---|---|---|
|同时选择3张图片|显示3/3，选择成功|device-step-three.png|
|逐图用途|依次主体、画风、综合参考|device-step-types.png；device-generation-metadata.json|
|正文开关|true / false / true；两张参考图分布在两个段落中，画风参考未插入正文|device-step-submit.png；device-result-now.png；device-result-bottom.png|
|真实生成|done，3张参考图、2幅生成插图，排队至完成84.59秒|device-generation-metadata.json|
|异步进度|捕获55%、绘制中，随后正常跳转详情|device-step-progress.png|
|图片呈现|参考图和生成插图纵向自然排列，所见原图比例未被强制裁切；生成图狗狗为动物，未出现人鱼等融合|device-result-now.png；device-result-bottom.png|
|多轮上下文|告知名字 Mango，切到首页再返回，询问名字能正确回答|device-pet-context-reply.png|
|纠正信息|改为 Peach 后接受纠正，再问名字回答 Peach|device-pet-correction-reply.png；device-pet-final-reply.png|
|关闭后重开|通过微信最近小程序重新打开，已有聊天保留；这是热重开，不是进程被回收后的冷启动|device-preview-reopened.png|

使用项目已有非私人图片和合成文字，没有修改用户原日记或删除历史聊天。手机输入法改变了部分英文标点；记录并核对的是实际进入输入框及提交的合成文本。没有额外图片内容审核调用。

## 发现的问题

1. **首页“今天的记录”错误为空**：北京时间10月2日02:05的新日记出现在“最近回忆”，详情也标为10月2日。服务端该测试条目的 entry_date 为 UTC `2026-10-01 18:05:24.814000`，timezone 为 Asia/Shanghai。首页 `pages/index/index.ts` 的 dateKey 直接截取 entry_date 的日期部分，再与手机本地日期比较。结合截图和源码，时区处理是直接原因。此轮验收未修改业务代码。
2. **聊天抽屉缺少真机入口**：已检索页面 WXML，当前页面未挂载 pet-chat-drawer；组件与共享会话逻辑存在，但无法从用户界面完成抽屉交互验收。切换首页/聊天页的会话保留已验证，不能作为抽屉通过的证据。

## 未覆盖项与速度边界

- 未在真机制造上传部分失败、断网、失效草稿、请求超时或账号切换；这些仍需定向真机验收，本地对应测试结果保留。
- 未进行清空历史、关闭日记记忆或冷启动测试，避免影响现有账号状态。
- 此次只有一篇真实三图任务、4次聊天调用；84.59秒是这一次服务器任务耗时，不含前置上传，不代表普遍速度或提速幅度。
- 未取得同设备同网络的修改前后首屏和全部媒体对比；不报告实际提速百分比。模拟慢图下文字先展示的本地证据在原实施报告中单独列出。
- 当前使用图片中有低分辨率和透明背景素材，放大后的像素化/底色不能用于证明生成图清晰度退化；本次图片质量结论仅覆盖所见生成画面和主体形态。
