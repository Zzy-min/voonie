// skills/diary-generation/apis/triggerDiaryGeneration.ts — 发起日记绘本异步生成并拉起订阅消息授权
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const {
  DIARY_READY_SUBSCRIBE_TMPL_ID,
  OFFICIAL_CHARACTERS,
  getActiveCharacterId,
  isDiaryReadyNotifyEnabled,
  resolveMiniProgramState,
  skillRequest,
  skillUploadFile,
} = require("../../shared/apiClient.js");

const ALLOWED_STYLES = ["warm_watercolor", "chibi_manga", "anime_cel", "retro_comic"];
const ALLOWED_RATIOS = ["4:3", "1:1", "3:4"];

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && y <= 2100 && check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

function isSafeImagePath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u206f]/.test(trimmed)) return false;
  if (trimmed.includes("..")) return false;
  return /^(wxfile:\/\/|https?:\/\/tmp\/|ttfile:\/\/)/i.test(trimmed);
}

function makeKey(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

(module as any).exports = async function triggerDiaryGeneration(args: Record<string, any> = {}, context: Record<string, any> = {}) {
  const allowed = ["text", "date", "stylePreset", "aspectRatio", "imagePath", "confirmed"];
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k))) {
    return { isError: true, content: [{ type: "text", text: "生成参数无效，请提供日记正文与有效的画风/比例。" }] };
  }

  const rawText = typeof args.text === "string" && args.text.trim()
    ? args.text.trim()
    : (typeof context?.query === "string" ? context.query.trim() : "");
  if (!rawText || rawText.length < 2 || rawText.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(rawText)) {
    return { isError: true, content: [{ type: "text", text: "日记内容需为 2 到 2000 字的有效文本。" }] };
  }
  if (args.date !== undefined && !isValidDate(args.date)) {
    return { isError: true, content: [{ type: "text", text: "日期格式需为有效的 YYYY-MM-DD。" }] };
  }
  if (args.stylePreset !== undefined && !ALLOWED_STYLES.includes(String(args.stylePreset))) {
    return { isError: true, content: [{ type: "text", text: "不支持的画风，请从治愈水彩、软萌 Q 版、日系手绘、复古手帐中选择。" }] };
  }
  if (args.aspectRatio !== undefined && !ALLOWED_RATIOS.includes(String(args.aspectRatio))) {
    return { isError: true, content: [{ type: "text", text: "图片比例仅支持 4:3、1:1 或 3:4。" }] };
  }
  if (args.imagePath !== undefined && !isSafeImagePath(args.imagePath)) {
    return { isError: true, content: [{ type: "text", text: "参考图路径无效。" }] };
  }

  const auth = await ensureSkillAuth();
  if (!auth.ok) return auth.response;

  const entryKey = makeKey("skill_entry");
  const entryDate = args.date || new Date().toISOString().slice(0, 10);
  let entry: any;
  try {
    entry = await skillRequest("/api/v1/entries/text", {
      method: "POST",
      header: { "Idempotency-Key": entryKey },
      data: {
        local_id: entryKey,
        text: rawText,
        entry_date: entryDate,
        timezone: "Asia/Shanghai",
      },
    });
  } catch {
    return {
      isError: false,
      content: [{ type: "text", text: "暂时未能提交日记条目，点击下方卡片可进入写日记页手动保存或重试。" }],
      structuredContent: { status: "navigation_pending" },
      handoff: { query: `fromAgent=1&text=${encodeURIComponent(rawText)}` },
    };
  }
  const entryId = String(entry?.id || "");
  if (!entryId) {
    return { isError: true, content: [{ type: "text", text: "创建日记条目失败，请稍后重试或进入写日记页面提交。" }] };
  }

  let referenceIds: string[] | undefined;
  if (args.imagePath) {
    try {
      const refRes = await skillUploadFile(
        `/api/v1/entries/${encodeURIComponent(entryId)}/references`,
        String(args.imagePath).trim(),
        "file",
        { ref_type: "combined", include_in_content: "true" },
      );
      if (refRes?.id) referenceIds = [String(refRes.id)];
    } catch {}
  }

  const activeCharId = getActiveCharacterId();
  const official = OFFICIAL_CHARACTERS.find((c: any) => c.id === activeCharId);
  const miniprogramState = resolveMiniProgramState();
  const notifyEnabled = isDiaryReadyNotifyEnabled();

  const jobPayload: Record<string, any> = {
    aspect_ratio: args.aspectRatio || "4:3",
    notify_on_complete: notifyEnabled,
    miniprogram_state: miniprogramState,
  };
  if (args.stylePreset) jobPayload.style_preset_override = args.stylePreset;
  if (referenceIds) jobPayload.reference_ids = referenceIds;
  if (official) {
    jobPayload.character = {
      character_name: official.name,
      style_preset: args.stylePreset || official.stylePreset,
    };
  } else if (activeCharId) {
    jobPayload.character_id = activeCharId;
  }

  const jobKey = makeKey("skill_job");
  let job: any;
  try {
    job = await skillRequest(`/api/v1/entries/${encodeURIComponent(entryId)}/comic-jobs`, {
      method: "POST",
      header: { "Idempotency-Key": jobKey },
      data: jobPayload,
    });
  } catch {
    return {
      isError: false,
      content: [{ type: "text", text: "文字已保存，但绘本生成任务提交暂时失败，请点击下方卡片进入写日记页重试。" }],
      structuredContent: { status: "navigation_pending", entryId },
      handoff: { query: `fromAgent=1&entryId=${encodeURIComponent(entryId)}` },
    };
  }
  const jobId = String(job?.job_id || "");

  let subscribeAccepted = false;
  const w = typeof wx !== "undefined" ? (wx as any) : undefined;
  if (jobId && notifyEnabled && DIARY_READY_SUBSCRIBE_TMPL_ID && w && typeof w.requestSubscribeMessage === "function") {
    try {
      const subRes = await new Promise<Record<string, string>>((resolve) => {
        w.requestSubscribeMessage({
          tmplIds: [DIARY_READY_SUBSCRIBE_TMPL_ID],
          success: (res: any) => resolve(res || {}),
          fail: () => resolve({}),
        });
      });
      if (subRes[DIARY_READY_SUBSCRIBE_TMPL_ID] === "accept") {
        subscribeAccepted = true;
        await skillRequest(`/api/v1/jobs/${encodeURIComponent(jobId)}/subscribe`, {
          method: "POST",
          data: {
            template_id: DIARY_READY_SUBSCRIBE_TMPL_ID,
            miniprogram_state: miniprogramState,
          },
        }).catch(() => {});
      }
    } catch {}
  }

  const pagePath = `/pages/generation/index?jobId=${encodeURIComponent(jobId)}&entryId=${encodeURIComponent(entryId)}&fromAgent=1`;
  return {
    isError: false,
    content: [
      {
        type: "text",
        text: `已为你提交绘本生成任务（任务状态：${job?.status || "queued"}）。${subscribeAccepted ? "已开启完成订阅通知，" : ""}你可以稍后问我“绘本画好了吗”，或点击下方卡片进入生成进度页。`,
      },
    ],
    structuredContent: {
      jobId,
      entryId,
      status: String(job?.status || "queued"),
      subscribeAccepted,
      pagePath,
    },
    handoff: {
      query: `jobId=${encodeURIComponent(jobId)}&entryId=${encodeURIComponent(entryId)}&fromAgent=1`,
    },
  };
};
