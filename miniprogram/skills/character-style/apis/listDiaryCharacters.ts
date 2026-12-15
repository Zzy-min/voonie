// skills/character-style/apis/listDiaryCharacters.ts — L0/L1 角色与画风列表（含头像与当前默认画风）
export {};
const {
  OFFICIAL_CHARACTERS,
  STYLE_PRESETS,
  getAccessToken,
  getActiveCharacterId,
  getDefaultStylePreset,
  skillRequest,
} = require("../../shared/apiClient.js");

(module as any).exports = async function listDiaryCharacters(args: Record<string, any> = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length > 0) {
    return { isError: true, content: [{ type: "text", text: "参数无效；无需传入参数即可查看角色与画风列表。" }] };
  }

  const activeId = getActiveCharacterId();
  const activeStylePreset = getDefaultStylePreset();
  const characters: Array<{ id: string; name: string; avatar: string; tagline: string; isOfficial: boolean; active: boolean }> = OFFICIAL_CHARACTERS.map((item: any) => ({
    id: item.id,
    name: item.name,
    avatar: item.avatar || "",
    tagline: item.tagline,
    isOfficial: true,
    active: activeId === item.id,
  }));

  if (getAccessToken()) {
    try {
      const custom = await skillRequest("/api/v1/characters");
      if (Array.isArray(custom)) {
        for (const c of custom) {
          if (!c || !c.id) continue;
          const id = String(c.id);
          characters.push({
            id,
            name: String(c.name || "自定义角色"),
            avatar: String(c.avatar_url || ""),
            tagline: String(c.description || "我的自定义角色"),
            isOfficial: false,
            active: activeId === id,
          });
        }
      }
    } catch {}
  }

  const activeName = characters.find((c) => c.active)?.name || "小夏";
  const activeStyleLabel = STYLE_PRESETS.find((s: any) => s.id === activeStylePreset)?.label || "治愈水彩";
  const namesText = characters.map((c) => `${c.name}${c.active ? "（当前默认）" : ""}`).join("、");
  const stylesText = STYLE_PRESETS.map((s: any) => s.label).join("、");

  return {
    isError: false,
    content: [
      {
        type: "text",
        text: `可选日记主角包括：${namesText}；支持画风：${stylesText}（当前默认画风「${activeStyleLabel}」）。当前默认主角为「${activeName}」，你可以直接让我切换主角或画风，或点击卡片进入角色集管理。`,
      },
    ],
    structuredContent: {
      activeCharacterId: activeId,
      activeStylePreset,
      characters,
      styles: STYLE_PRESETS,
      pagePath: "/pages/characters/index?fromAgent=1",
    },
    handoff: { query: "fromAgent=1" },
  };
};
