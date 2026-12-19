// skills/diary-review/apis/openDiaryDetail.ts — 直达单篇日记详情页（零正文泄露）
export {};
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const { skillRequest, toLocalDateKey, extractMoodLabel, extractSafeDiaryTitle } = require("../../shared/apiClient.js");

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && y <= 2100 && check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

(module as any).exports = async function openDiaryDetail(args: Record<string, any> = {}) {
  const allowed = ["diaryId", "date"];
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k))) {
    return { isError: true, content: [{ type: "text", text: "参数无效；请提供有效的 diaryId 或 YYYY-MM-DD 日期。" }] };
  }
  const diaryId = args.diaryId !== undefined ? String(args.diaryId).trim() : "";
  const date = args.date;
  if (!diaryId && date === undefined) {
    return { isError: true, content: [{ type: "text", text: "请至少提供 diaryId 或 date（YYYY-MM-DD）之一，以便打开对应日记详情页。" }] };
  }
  if (diaryId && (diaryId === "latest" || !SAFE_ID_RE.test(diaryId))) {
    return { isError: true, content: [{ type: "text", text: "diaryId 格式无效。" }] };
  }
  if (date !== undefined && !isValidDate(date)) {
    return { isError: true, content: [{ type: "text", text: "日期无效，请使用 YYYY-MM-DD 格式。" }] };
  }

  const auth = await ensureSkillAuth();
  if (!auth.ok) return auth.response;

  if (diaryId) {
    const pagePath = `/pages/diary/index?id=${encodeURIComponent(diaryId)}&fromAgent=1`;
    return {
      isError: false,
      content: [{ type: "text", text: "日记详情页入口已准备好，请点击蓝链或下方小程序卡片进入小程序内阅读完整日记正文与绘本。" }],
      structuredContent: {
        status: "ok",
        diaryId,
        title: "打开日记详情",
        pagePath,
      },
      handoff: { query: `id=${encodeURIComponent(diaryId)}&fromAgent=1` },
    };
  }

  try {
    const res = await skillRequest("/api/v1/diaries");
    if (!Array.isArray(res)) throw new Error("Invalid diary list");
    const matches = res.filter((d) => {
      if (!d || typeof d !== "object") return false;
      const tz = String(d.timezone || "Asia/Shanghai");
      return toLocalDateKey(d.entry_date || d.created_at || "", tz) === date;
    });
    if (matches.length !== 1) {
      const multiple = matches.length > 1;
      return {
        isError: false,
        content: [{ type: "text", text: multiple ? `${date} 有 ${matches.length} 篇日记，请在当天列表选择要阅读的一篇。` : `${date} 暂未找到已保存的日记记录。` }],
        structuredContent: {
          status: multiple ? "multiple" : "not_found", date, title: "查看当天记录",
          pagePath: `/pages/calendar/index?date=${date}&fromAgent=1`,
        },
        handoff: { query: `date=${date}&fromAgent=1` },
      };
    }
    const matched = matches[0];
    const id = String(matched.job_id || matched.task_id || matched.id || "");
    if (!SAFE_ID_RE.test(id) || id === "latest") throw new Error("Invalid diary ID");
    const tz = String(matched.timezone || "Asia/Shanghai");
    const dateKey = toLocalDateKey(matched.entry_date || matched.created_at || "", tz);
    const safeTitleInfo = extractSafeDiaryTitle(matched, dateKey);
    const mood = extractMoodLabel(matched);
    const pagePath = `/pages/diary/index?id=${encodeURIComponent(id)}&fromAgent=1`;
    return {
      isError: false,
      content: [{ type: "text", text: `已为你准备好「${safeTitleInfo.title}」的详情入口，请点击蓝链或下方卡片进入小程序内查看完整正文与绘本。` }],
      structuredContent: {
        status: "ok",
        diaryId: id,
        title: safeTitleInfo.title,
        dateLabel: String(matched.date_label || dateKey || date),
        mood,
        pagePath,
      },
      handoff: { query: `id=${encodeURIComponent(id)}&fromAgent=1` },
    };
  } catch {
    return {
      isError: false,
      content: [{ type: "text", text: "暂时未能定位该日日记，请稍后重试或进入书架查看。" }],
      structuredContent: { status: "error" },
    };
  }
};
