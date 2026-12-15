// skills/pet-companion/apis/chatWithVonnie.ts — 小微内直连 Vonnie 情绪陪伴（透传原话）
export {};
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const { skillRequest } = require("../../shared/apiClient.js");

(module as any).exports = async function chatWithVonnie(args: Record<string, any> = {}, context: Record<string, any> = {}) {
  const allowed = ["message", "petName"];
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k))) {
    return { isError: true, content: [{ type: "text", text: "参数无效；请直接输入想对 Vonnie 说的话。" }] };
  }
  const message = typeof args.message === "string" && args.message.trim()
    ? args.message.trim()
    : (typeof context?.query === "string" ? context.query.trim() : "");
  const petName = typeof args.petName === "string" && args.petName.trim() ? args.petName.trim().slice(0, 32) : "Vonnie";
  if (!message || message.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message)) {
    return { isError: true, content: [{ type: "text", text: "想对 Vonnie 说的话不能为空，且不超过 1000 字。" }] };
  }

  const auth = await ensureSkillAuth();
  if (!auth.ok) return auth.response;

  try {
    const res = await skillRequest("/api/v1/pet/chat", {
      method: "POST",
      timeout: 75000,
      data: { message, pet_name: petName },
    });
    const reply = String(res?.reply || "").trim() || "我在这儿陪着你呢，想继续聊聊或者写成日记都可以点下面进来。";
    const petAction = String(res?.pet_action || "warm_listen");
    return {
      isError: false,
      content: [{ type: "text", text: reply }],
      structuredContent: {
        reply,
        petAction,
        pagePath: "/pages/pet/index?fromAgent=1",
      },
      handoff: { query: "fromAgent=1" },
    };
  } catch {
    return {
      isError: false,
      content: [{ type: "text", text: "Vonnie 刚刚没连上网，点击下方卡片可以直接进入萌宠聊天页继续聊。" }],
      structuredContent: { status: "navigation_pending", pagePath: "/pages/pet/index?fromAgent=1" },
      handoff: { query: "fromAgent=1" },
    };
  }
};
