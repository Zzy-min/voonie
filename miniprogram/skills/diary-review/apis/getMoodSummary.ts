// skills/diary-review/apis/getMoodSummary.ts — L1 脱敏情绪统计聚合（按业务时区与 emotion.emotion_label_zh 统计）
import { summarizeMoods } from "../../shared/moodSummary.js";
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const { skillRequest, toLocalDateKey, extractMoodLabel } = require("../../shared/apiClient.js");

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
    if (!Array.isArray(res)) throw new Error("Invalid diary list");
    diaries = res;
  } catch {
    return { isError: true, content: [{ type: "text", text: "暂时未能获取统计，请稍后重试。" }] };
  }

  const summary = summarizeMoods(days, diaries.filter(Boolean).map(d => ({
    date: toLocalDateKey(d.entry_date || d.created_at || "", d.timezone || "Asia/Shanghai"),
    mood: extractMoodLabel(d),
  })));
  const { periodLabel, entryCount, activeDays, dominantMood, dominantPercent, moodDistribution } = summary;
  const distribution = moodDistribution.map(x => `${x.mood} ${x.count} 篇（${x.percent}%）`).join("、");
  const text = entryCount
    ? `${periodLabel}共 ${entryCount} 篇，活跃 ${activeDays} 天，主心情「${dominantMood}」占 ${dominantPercent}%。分布：${distribution}。`
    : `${periodLabel}暂无记录，活跃 0 天，暂无心情分布。`;
  return {
    isError: false,
    content: [{ type: "text", text }],
    structuredContent: summary,
    handoff: { query: `fromAgent=1&days=${days}` },
  };
};
