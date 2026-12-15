// skills/diary-review/apis/getMoodSummary.ts — L1 脱敏情绪统计聚合（绝不暴露日记正文）
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const { skillRequest } = require("../../shared/apiClient.js");

function toDateKey(raw: any): string {
  const s = String(raw?.entry_date || raw?.created_at || "").trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : "";
}

(module as any).exports = async function getMoodSummary(args: Record<string, any> = {}) {
  const allowed = ["days"];
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k))) {
    return { isError: true, content: [{ type: "text", text: "参数无效，days 需为 1 到 90 的整数。" }] };
  }
  const days = args.days === undefined ? 7 : Number(args.days);
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    return { isError: true, content: [{ type: "text", text: "days 参数需为 1 到 90 的整数。" }] };
  }

  const auth = await ensureSkillAuth();
  if (!auth.ok) return auth.response;

  let diaries: any[] = [];
  try {
    const res = await skillRequest("/api/v1/diaries");
    diaries = Array.isArray(res) ? res : [];
  } catch {
    return {
      isError: false,
      content: [{ type: "text", text: "暂时未能拉取情绪统计，请点击下方卡片进入回忆日历查看。" }],
      structuredContent: { periodLabel: `最近 ${days} 天`, entryCount: 0, activeDays: 0, dominantMood: "暂无", moodDistribution: [] },
      handoff: { query: "fromAgent=1" },
    };
  }

  const cutoff = new Date(Date.now() - (days - 1) * 86400000);
  const cutoffKey = cutoff.toISOString().slice(0, 10);
  const daySet = new Set<string>();
  const counts = new Map<string, number>();
  let entryCount = 0;

  for (const d of diaries) {
    if (!d || typeof d !== "object") continue;
    const dk = toDateKey(d);
    if (dk && dk < cutoffKey) continue;
    entryCount += 1;
    if (dk) daySet.add(dk);
    const mood = String(d.mood || "平静").trim() || "平静";
    counts.set(mood, (counts.get(mood) || 0) + 1);
  }

  const moodDistribution = Array.from(counts.entries())
    .map(([mood, count]) => ({ mood, count }))
    .sort((a, b) => b.count - a.count);
  const dominantMood = moodDistribution[0]?.mood || "暂无";
  const periodLabel = `最近 ${days} 天`;

  const text = entryCount > 0
    ? `${periodLabel}你共记录了 ${entryCount} 篇日记（覆盖 ${daySet.size} 天），最常出现的心情是「${dominantMood}」。点击下方卡片可在回忆日历查看详细时间轴。`
    : `${periodLabel}还没有日记记录，点击下方卡片可以打开回忆日历或随时向 Vonnie 说说今天。`;

  return {
    isError: false,
    content: [{ type: "text", text }],
    structuredContent: {
      periodLabel,
      entryCount,
      activeDays: daySet.size,
      dominantMood,
      moodDistribution,
    },
    handoff: { query: "fromAgent=1" },
  };
};
