// skills/pet-companion/apis/getWeeklyLetterOverview.ts — 本周来信摘要（脱敏指标 + 直达萌宠页蓝链）
export {};
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const { skillRequest } = require("../../shared/apiClient.js");

(module as any).exports = async function getWeeklyLetterOverview(args: Record<string, any> = {}) {
  const allowed = ["days"];
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k))) {
    return { isError: true, content: [{ type: "text", text: "参数无效；days 需为 1 到 30 的整数。" }] };
  }
  const days = args.days === undefined ? 7 : Number(args.days);
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    return { isError: true, content: [{ type: "text", text: "days 需为 1 到 30 的整数。" }] };
  }

  const auth = await ensureSkillAuth();
  if (!auth.ok) return auth.response;

  try {
    const letter = await skillRequest(`/api/v1/pet/weekly-letter?days=${encodeURIComponent(String(days))}`);
    const title = String(letter?.title || "Vonnie 的本周来信");
    const entryCount = Number(letter?.entry_count || 0);
    const activeDays = Number(letter?.active_days || 0);
    const dominantMood = String(letter?.dominant_mood || "平静");
    const closingNote = String(letter?.closing_note || "完整来信已在萌宠页为你整理好，点击进入查看。");

    return {
      isError: false,
      content: [
        {
          type: "text",
          text: `${title}：最近 ${days} 天共记录 ${entryCount} 篇（陪伴 ${activeDays} 天，主心情「${dominantMood}」）。${closingNote} 点击下方卡片可在萌宠页查看完整来信。`,
        },
      ],
      structuredContent: {
        title,
        entryCount,
        activeDays,
        dominantMood,
        closingNote,
        pagePath: `/pages/pet/index?fromAgent=1&showWeeklyLetter=1&days=${encodeURIComponent(String(days))}`,
      },
      handoff: { query: `fromAgent=1&showWeeklyLetter=1&days=${encodeURIComponent(String(days))}` },
    };
  } catch {
    return {
      isError: false,
      content: [{ type: "text", text: "暂时没拉取到本周来信摘要，点击下方卡片进入 Vonnie 萌宠页可直接生成并阅读本周来信。" }],
      structuredContent: { status: "navigation_pending", pagePath: `/pages/pet/index?fromAgent=1&showWeeklyLetter=1&days=${encodeURIComponent(String(days))}` },
      handoff: { query: `fromAgent=1&showWeeklyLetter=1&days=${encodeURIComponent(String(days))}` },
    };
  }
};
