// skills/diary-generation/apis/triggerDiaryGeneration.ts — 强确认护栏 + 时区偏移日期 + fail-closed 参考图上传 + 真实订阅校验
export {};
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const {
  DIARY_READY_SUBSCRIBE_TMPL_ID,
  OFFICIAL_CHARACTERS,
  STYLE_PRESETS,
  getActiveCharacterId,
  getDefaultStylePreset,
  getSessionUserScope,
  isDiaryReadyNotifyEnabled,
  resolveMiniProgramState,
  saveRecoveryDraft,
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

function buildRecoveryLinks(draftId: string, entryId = "") {
  const parts = ["fromAgent=1"];
  if (entryId) parts.push(`entryId=${encodeURIComponent(entryId)}`);
  if (draftId) parts.push(`draftId=${encodeURIComponent(draftId)}`);
  const query = parts.join("&");
  return {
    pagePath: `/pages/record/index?${query}`,
    handoff: { query },
  };
}

function sessionChangedResponse() {
  return {
    isError: false,
    content: [{ type: "text", text: "检测到登录账号已切换或退出，本次操作已安全中止，未保存跨账号草稿。" }],
    structuredContent: { status: "session_changed" },
  };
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
  const unsupported = [];
  if (args.stylePreset !== undefined && !ALLOWED_STYLES.includes(args.stylePreset)) {
    unsupported.push("画风支持治愈水彩、软萌 Q 版、日系手绘和复古手帐，建议试试治愈水彩。");
  }
  if (args.aspectRatio !== undefined && !ALLOWED_RATIOS.includes(args.aspectRatio)) {
    unsupported.push("比例支持 4:3、1:1 和 3:4，横版建议选 4:3，竖版建议选 3:4。");
  }
  if (unsupported.length) {
    return { isError: true, content: [{ type: "text", text: "暂不支持所选参数，尚未提交生成任务。" + unsupported.join("") }] };
  }
  if (args.imagePath !== undefined && !isSafeImagePath(args.imagePath)) {
    return { isError: true, content: [{ type: "text", text: "参考图路径无效。" }] };
  }

  // P0-3: 代码层强制校验 confirmed === true，绝不在未获用户明确确认时发起生成
  if (args.confirmed !== true) {
    const requestScope = getSessionUserScope();
    const draftId = saveRecoveryDraft({
      text: rawText,
      date: args.date || "",
      imagePath: args.imagePath || "",
      expectedScope: requestScope,
    });
    const links = buildRecoveryLinks(draftId);
    return {
      isError: false,
      content: [
        {
          type: "text",
          text: "生成绘本会发起生图任务，请先明确确认是否立即生成；也可以点击下方卡片先在记录页核对文字、画风与参考图。",
        },
      ],
      structuredContent: {
        status: "confirmation_required",
        pagePath: links.pagePath,
      },
      handoff: links.handoff,
    };
  }

  const auth = await ensureSkillAuth();
  if (!auth.ok) return auth.response;

  const requestScope = getSessionUserScope();
  if (!requestScope) return sessionChangedResponse();

  // P0-2: 后端 TextEntryCreate.entry_date 要求带 UTC 时区偏移的完整 ISO 时间
  const entryDateIso = args.date ? `${args.date}T12:00:00+08:00` : new Date().toISOString();
  const entryTimezone = "Asia/Shanghai";
  const entryKey = makeKey("skill_entry");
  let entry: any;
  try {
    entry = await skillRequest("/api/v1/entries/text", {
      method: "POST",
      header: { "Idempotency-Key": entryKey },
      expectedScope: requestScope,
      data: {
        local_id: entryKey,
        text: rawText,
        entry_date: entryDateIso,
        timezone: entryTimezone,
      },
    });
    if (getSessionUserScope() !== requestScope) return sessionChangedResponse();
  } catch {
    if (getSessionUserScope() !== requestScope) return sessionChangedResponse();
    const draftId = saveRecoveryDraft({
      text: rawText,
      date: args.date || "",
      imagePath: args.imagePath || "",
      localId: entryKey,
      entryDate: entryDateIso,
      timezone: entryTimezone,
      expectedScope: requestScope,
    });
    const links = buildRecoveryLinks(draftId);
    return {
      isError: false,
      content: [{ type: "text", text: "暂时未能提交日记条目，点击下方卡片可进入写日记页手动保存或重试。" }],
      structuredContent: {
        status: "navigation_pending",
        pagePath: links.pagePath,
      },
      handoff: links.handoff,
    };
  }
  const entryId = String(entry?.id || "");
  if (!entryId) {
    return { isError: true, content: [{ type: "text", text: "创建日记条目失败，请稍后重试或进入写日记页面提交。" }] };
  }

  // P1-3: 参考图字段名 image_file / reference_type，且失败时 fail-closed 终止生图
  let referenceIds: string[] | undefined;
  if (args.imagePath) {
    try {
      const refRes = await skillUploadFile(
        `/api/v1/entries/${encodeURIComponent(entryId)}/references`,
        String(args.imagePath).trim(),
        "image_file",
        { reference_type: "combined", include_in_content: "true", paragraph_anchor: "" },
        requestScope,
      );
      if (getSessionUserScope() !== requestScope) return sessionChangedResponse();
      if (!refRes || !refRes.id) {
        throw new Error("missing_reference_id");
      }
      referenceIds = [String(refRes.id)];
    } catch {
      if (getSessionUserScope() !== requestScope) return sessionChangedResponse();
      const draftId = saveRecoveryDraft({
        text: rawText,
        date: args.date || "",
        imagePath: args.imagePath || "",
        entryId,
        localId: entryKey,
        entryDate: entryDateIso,
        timezone: entryTimezone,
        expectedScope: requestScope,
      });
      const links = buildRecoveryLinks(draftId, entryId);
      return {
        isError: false,
        content: [
          {
            type: "text",
            text: "参考图上传失败，未继续提交生成任务，避免丢失你的配图。请点击下方卡片在写日记页重新上传并生成。",
          },
        ],
        structuredContent: {
          status: "reference_upload_failed",
          entryId,
          pagePath: links.pagePath,
        },
        handoff: links.handoff,
      };
    }
  }

  if (getSessionUserScope() !== requestScope) return sessionChangedResponse();

  const activeCharId = getActiveCharacterId();
  const official = OFFICIAL_CHARACTERS.find((c: any) => c.id === activeCharId);
  const chosenStyle = args.stylePreset || getDefaultStylePreset();
  const chosenAspectRatio = args.aspectRatio || "4:3";
  const miniprogramState = resolveMiniProgramState();
  const notifyEnabled = isDiaryReadyNotifyEnabled();

  const jobPayload: Record<string, any> = {
    aspect_ratio: chosenAspectRatio,
    notify_on_complete: notifyEnabled,
    miniprogram_state: miniprogramState,
  };
  if (chosenStyle) jobPayload.style_preset_override = chosenStyle;
  if (referenceIds) jobPayload.reference_ids = referenceIds;
  if (official) {
    jobPayload.character = {
      character_name: official.name,
      style_preset: chosenStyle || official.stylePreset,
    };
  } else if (activeCharId) {
    jobPayload.character_id = activeCharId;
  }

  const comicRequestSnapshot = JSON.stringify({
    text: rawText,
    ids: referenceIds || [],
    style: chosenStyle,
    aspect: chosenAspectRatio,
    character: activeCharId,
  });
  const jobKey = makeKey("skill_job");
  let job: any;
  try {
    job = await skillRequest(`/api/v1/entries/${encodeURIComponent(entryId)}/comic-jobs`, {
      method: "POST",
      header: { "Idempotency-Key": jobKey },
      expectedScope: requestScope,
      data: jobPayload,
    });
    if (getSessionUserScope() !== requestScope) return sessionChangedResponse();
  } catch (err: any) {
    if (getSessionUserScope() !== requestScope) return sessionChangedResponse();
    const isTrialQuota = err?.statusCode === 403 || /wechat_login_required_after_trial|403/i.test(String(err?.message || ""));
    const draftId = saveRecoveryDraft({
      text: rawText,
      date: args.date || "",
      imagePath: args.imagePath || "",
      entryId,
      localId: entryKey,
      entryDate: entryDateIso,
      timezone: entryTimezone,
      comicIdempotencyKey: jobKey,
      comicRequestSnapshot,
      stylePreset: chosenStyle,
      aspectRatio: chosenAspectRatio,
      uploadedReferenceId: referenceIds?.[0] || "",
      expectedScope: requestScope,
    });
    const links = buildRecoveryLinks(draftId, entryId);
    return {
      isError: false,
      content: [{
        type: "text",
        text: isTrialQuota
          ? "文字已保存，但游客体验的 2 篇绘本额度已用完，请使用微信登录后再试；可点击下方卡片进入写日记页继续。"
          : "文字已保存，但绘本生成任务提交暂时失败，请点击下方卡片进入写日记页重试。",
      }],
      structuredContent: {
        status: "navigation_pending",
        entryId,
        pagePath: links.pagePath,
      },
      handoff: links.handoff,
    };
  }
  const jobId = String(job?.job_id || "");

  // P1-5: 微信授权 accept 后仍需校验后端 /subscribe 返回 subscribed === true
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
      if (getSessionUserScope() !== requestScope) return sessionChangedResponse();
      if (subRes[DIARY_READY_SUBSCRIBE_TMPL_ID] === "accept") {
        const subApiRes = await skillRequest(`/api/v1/jobs/${encodeURIComponent(jobId)}/subscribe`, {
          method: "POST",
          expectedScope: requestScope,
          data: {
            template_id: DIARY_READY_SUBSCRIBE_TMPL_ID,
            miniprogram_state: miniprogramState,
          },
        }).catch(() => null);
        if (getSessionUserScope() !== requestScope) return sessionChangedResponse();
        subscribeAccepted = Boolean(subApiRes && subApiRes.subscribed === true);
      }
    } catch {
      subscribeAccepted = false;
    }
  }

  if (getSessionUserScope() !== requestScope) return sessionChangedResponse();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(jobId)) {
    return { isError: true, content: [{ type: "text", text: "未取得有效任务编号，请先查看书架并核对任务状态。" }] };
  }
  // 仅供当前账号的进度页展示，摘要不进入链接、工具回复或日志。
  try {
    const key = `voling_agent_jobs:${requestScope}`;
    const previous = w?.getStorageSync(key);
    const now = Date.now();
    const recent = Array.isArray(previous) ? previous.filter(x => x?.expires > now && x.jobId !== jobId).slice(0, 4) : [];
    const style = STYLE_PRESETS.find((x: any) => x.id === (chosenStyle || official?.stylePreset))?.label;
    const chars = Array.from(String(rawText).trim().replace(/\s+/g, " "));
    const preview = chars.slice(0, 20).join("") + (chars.length > 20 ? "…" : "");
    w?.setStorageSync(key, [{ jobId, preview, style: style || "", ratio: chosenAspectRatio, expires: now + 86400000 }, ...recent]);
  } catch { /* 缓存不可用时仍按任务编号轮询，不能重复提交。 */ }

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
