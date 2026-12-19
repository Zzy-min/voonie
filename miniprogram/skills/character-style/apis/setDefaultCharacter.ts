// skills/character-style/apis/setDefaultCharacter.ts — 切换默认日记主角（统一执行鉴权后写入 voling_active_character_id）
export {};
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const {
  OFFICIAL_CHARACTERS,
  getAccessToken,
  setActiveCharacterId,
  skillRequest,
} = require("../../shared/apiClient.js");

(module as any).exports = async function setDefaultCharacter(args: Record<string, any> = {}) {
  const allowed = ["characterId", "confirmed"];
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k))) {
    return { isError: true, content: [{ type: "text", text: "参数无效；请指定要切换的角色 ID 或官方角色名称。" }] };
  }
  const raw = typeof args.characterId === "string" ? args.characterId.trim() : "";
  if (!raw || raw.length > 80 || /[\u0000-\u001f]/.test(raw)) {
    return { isError: true, content: [{ type: "text", text: "角色标识无效。" }] };
  }

  if (args.confirmed !== true) {
    return { isError: true, content: [{ type: "text", text: "请先向用户说明本次切换目标并取得明确确认，尚未修改默认设置。" }] };
  }
  const auth = await ensureSkillAuth();
  if (!auth.ok) return auth.response;

  const official = OFFICIAL_CHARACTERS.find(
    (c: any) => c.id === raw || c.shortId === raw || c.name === raw,
  );
  if (official) {
    setActiveCharacterId(official.id);
    return {
      isError: false,
      content: [{ type: "text", text: `已将默认日记主角切换为「${official.name}」（${official.tagline}），后续生成绘本将沿用该形象。` }],
      structuredContent: {
        status: "updated",
        activeCharacterId: official.id,
        name: official.name,
        avatar: official.avatar || "",
        pagePath: "/pages/characters/index?fromAgent=1",
      },
      handoff: { query: "fromAgent=1" },
    };
  }

  if (getAccessToken()) {
    try {
      const list = await skillRequest("/api/v1/characters");
      if (Array.isArray(list)) {
        const matched = list.find((c: any) => String(c?.id || "") === raw || String(c?.name || "") === raw);
        if (matched && matched.id) {
          const normalized = String(matched.id);
          setActiveCharacterId(normalized);
          return {
            isError: false,
            content: [{ type: "text", text: `已将默认日记主角切换为「${matched.name || "自定义角色"}」。` }],
            structuredContent: {
              status: "updated",
              activeCharacterId: normalized,
              name: String(matched.name || "自定义角色"),
              avatar: String(matched.avatar_url || ""),
              pagePath: "/pages/characters/index?fromAgent=1",
            },
            handoff: { query: "fromAgent=1" },
          };
        }
      }
    } catch {}
  }

  return {
    isError: true,
    content: [{ type: "text", text: "未找到该角色，请先查看可用角色列表或进入角色集页面确认。" }],
  };
};
