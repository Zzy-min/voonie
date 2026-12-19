// skills/character-style/apis/setDefaultStyle.ts — 独立切换默认绘本画风
export {};
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const { STYLE_PRESETS, setDefaultStylePreset } = require("../../shared/apiClient.js");

(module as any).exports = async function setDefaultStyle(args: Record<string, any> = {}) {
  const allowed = ["stylePreset", "confirmed"];
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k))) {
    return { isError: true, content: [{ type: "text", text: "参数无效；请指定画风预设。" }] };
  }
  const raw = typeof args.stylePreset === "string" ? args.stylePreset.trim() : "";
  const matched = STYLE_PRESETS.find(
    (s: any) => s.id === raw || s.label === raw || (Array.isArray(s.aliases) && s.aliases.includes(raw)),
  );
  if (!matched) {
    return {
      isError: true,
      content: [{ type: "text", text: "不支持该画风；仅支持治愈水彩（warm_watercolor）、软萌 Q 版（chibi_manga）、日系手绘（anime_cel）、复古手帐（retro_comic）。" }],
    };
  }

  if (args.confirmed !== true) {
    return { isError: true, content: [{ type: "text", text: "请先向用户说明本次切换目标并取得明确确认，尚未修改默认设置。" }] };
  }
  const auth = await ensureSkillAuth();
  if (!auth.ok) return auth.response;

  setDefaultStylePreset(matched.id);
  return {
    isError: false,
    content: [{ type: "text", text: `已将默认绘本画风切换为「${matched.label}」，后续生成绘本将优先使用该画风。` }],
    structuredContent: {
      status: "updated",
      activeStylePreset: matched.id,
      label: matched.label,
      pagePath: "/pages/characters/index?fromAgent=1",
    },
    handoff: { query: "fromAgent=1" },
  };
};
