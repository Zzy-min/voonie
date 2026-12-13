# WeChat Subscribe Notification for Diary Generation

## Problem
Tapping「完成后通知我 ›」on `pages/generation/index` previously only invoked `wx.requestSubscribeMessage` locally on the MiniProgram client and displayed a toast. Neither the client nor the backend registered the consent against the active `jobId`, and the backend worker never called WeChat's `cgi-bin/message/subscribe/send` API upon job completion.

## Template Contract
- **Template ID**: `yiKuT3wuhrHE9XNL9-dC_c4FBmQZIQG0mp-9cgqNaRk` (`报告生成提醒`)
- **Target Page**: `pages/diary/index?id=<job_id>`
- **Template Data**:
  - `thing2`: `"绘本日记"` (<= 20 chars)
  - `thing1`: Formatted diary title tip (e.g. `《<title>》已生成`, truncated to <= 20 chars; fallback `"你的日记绘本已生成"`)
  - `time3`: Completion time in `Asia/Shanghai` (`YYYY年M月D日 HH:MM`, 24-hour without seconds)

## Backend Flow
1. `POST /api/v1/jobs/{job_id}/subscribe` accepts `{ template_id?: string, miniprogram_state: "developer" | "trial" | "formal" }`.
2. Verifies job ownership, `current_user.wechat_openid` (returns `{ subscribed: false, reason: "wechat_binding_required" }` for guest accounts), and server WeChat credentials (`WECHAT_APP_ID` / `WECHAT_APP_SECRET`).
3. If the job is `queued` or `running`, atomically stores `request_json["subscribe_notification"] = { template_id, miniprogram_state, sent: false }`.
4. When `execute_comic_job` transitions the job to `done`, it marks `sent = True` in `request_json` before commit, and dispatches `send_diary_ready_notification(...)` best-effort **after** `await session.commit()` (outside any DB transaction/lock).
5. If the job is already `done` when `POST /subscribe` arrives (late tap), the endpoint marks `sent = True` before calling WeChat and delivers immediately (idempotent: repeat calls return `reason: "already_delivered"`).

## MiniProgram Flow
1. `onRequestSubscribe` calls `wx.requestSubscribeMessage` immediately on user tap (preserving the user-gesture requirement).
2. On acceptance, resolves `miniprogram_state` from `wx.getAccountInfoSync().miniProgram.envVersion` (`develop -> developer`, `trial -> trial`, else `formal`) and calls `POST /api/v1/jobs/{job_id}/subscribe`.
3. Updates UI state (`已开启完成提醒 ✓`) or surfaces explicit guidance if WeChat login binding is missing or the server endpoint is not yet deployed.
