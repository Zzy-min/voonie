// skills/diary-review/apis/searchDiaryEntries.ts — L1 日记元数据检索（严禁通过正文派生标题泄露私人内容）
export {};
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const { skillRequest, toLocalDateKey, extractMoodLabel, extractSafeDiaryTitle } = require("../../shared/apiClient.js");

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && y <= 2100 && check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

function extractPublicCoverUrl(diary: any): string {
  const candidate = String(diary?.cover_url || diary?.panels?.[0]?.image_url || "").trim();
  if (!/^https:\/\//i.test(candidate) || /\/(api\/v1|media)\//i.test(candidate)) {
    return "";
  }
  return candidate;
}

function invalid(text = "检索参数无效，请提供有效的关键词、情绪标签或 YYYY-MM-DD 日期范围。") {
  return { isError: true, content: [{ type: "text", text }] };
}

(module as any).exports = async function searchDiaryEntries(args: Record<string, any> = {}) {
  const allowed = ["keyword", "mood", "dateFrom", "dateTo"];
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k))) {
    return invalid();
  }
  const keyword = args.keyword !== undefined ? String(args.keyword).trim() : "";
  const mood = args.mood !== undefined ? String(args.mood).trim() : "";
  const dateFrom = args.dateFrom;
  const dateTo = args.dateTo;

  if (keyword.length > 80 || /[\u0000-\u001f]/.test(keyword)) return invalid();
  if (mood.length > 24 || /[\u0000-\u001f]/.test(mood)) return invalid();
  if (dateFrom !== undefined && !isValidDate(dateFrom)) return invalid();
  if (dateTo !== undefined && !isValidDate(dateTo)) return invalid();

  const auth = await ensureSkillAuth();
  if (!auth.ok) return auth.response;

  const handoffParams = ["fromAgent=1"];
  if (mood) handoffParams.push(`mood=${encodeURIComponent(mood)}`);
  if (keyword) handoffParams.push(`keyword=${encodeURIComponent(keyword)}`);
  const handoffQuery = handoffParams.join("&");

  let diaries: any[] = [];
  try {
    const res = await skillRequest("/api/v1/diaries");
    diaries = Array.isArray(res) ? res : [];
  } catch {
    return {
      isError: false,
      content: [{ type: "text", text: "暂时未能获取日记列表，请点击下方小程序卡片进入书架查看。" }],
      structuredContent: { total: 0, items: [] },
      handoff: { query: handoffQuery },
    };
  }

  const kwLower = keyword.toLowerCase();
  const filtered = diaries.filter((d) => {
    if (!d || typeof d !== "object") return false;
    const tz = String(d.timezone || "Asia/Shanghai");
    const dateKey = toLocalDateKey(d.entry_date || d.created_at || "", tz);
    if (dateFrom && (!dateKey || dateKey < dateFrom)) return false;
    if (dateTo && (!dateKey || dateKey > dateTo)) return false;

    const itemMood = extractMoodLabel(d);
    if (mood && itemMood !== mood) return false;

    if (kwLower) {
      const safeTitleInfo = extractSafeDiaryTitle(d, dateKey);
      const safeTitle = safeTitleInfo.isDerivedFromProse ? "" : safeTitleInfo.title.toLowerCase();
      const tags = Array.isArray(d.tags) ? d.tags.join(" ").toLowerCase() : "";
      if (!safeTitle.includes(kwLower) && !itemMood.toLowerCase().includes(kwLower) && !tags.includes(kwLower)) {
        return false;
      }
    }
    return true;
  });

  const items = filtered.slice(0, 15).map((d) => {
    const id = String(d.job_id || d.task_id || d.id || "");
    const tz = String(d.timezone || "Asia/Shanghai");
    const dateKey = toLocalDateKey(d.entry_date || d.created_at || "", tz);
    const dateLabel = String(d.date_label || dateKey || "近期记录");
    const safeTitleInfo = extractSafeDiaryTitle(d, dateKey);
    return {
      diaryId: id,
      title: safeTitleInfo.title,
      dateLabel,
      mood: extractMoodLabel(d),
      coverUrl: extractPublicCoverUrl(d),
      pagePath: `/pages/diary/index?id=${encodeURIComponent(id)}&fromAgent=1`,
    };
  });

  const text = items.length > 0
    ? `为你找到 ${filtered.length} 条匹配的日记元数据（点击蓝链或下方卡片可在小程序内阅读正文）。`
    : "暂未检索到匹配的日记标题或心情标签，可以点击下方卡片进入书架按日期浏览。";

  return {
    isError: false,
    content: [{ type: "text", text }],
    structuredContent: { total: filtered.length, items },
    handoff: { query: handoffQuery },
  };
};
