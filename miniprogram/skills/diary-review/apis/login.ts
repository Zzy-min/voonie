// 自行登录只提供页面入口，明确授权后才尝试自动登录。
export {};
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const openEntry = require("./open.js");

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && y <= 2100 && check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

(module as any).exports = async function openLogin(args: Record<string, any> = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => k !== "date" && k !== "mode")) {
    return { isError: true, content: [{ type: "text", text: "参数无效；只接受用户明确给出的日期。" }] };
  }
  const date = args.date;
  if (date !== undefined && !isValidDate(date)) {
    return { isError: true, content: [{ type: "text", text: "日期无效，请使用1900至2100年范围内真实存在的YYYY-MM-DD日期。" }] };
  }

  const w = typeof wx !== "undefined" ? (wx as any) : undefined;
  const canUseOfficialAuth = Boolean(w && (typeof w.requestAgentPrivacyAuthorization === "function" || typeof w.login === "function"));
  const dateQuery = date ? `&date=${encodeURIComponent(date)}` : "";

  if (args.mode !== undefined && !["manual", "authorize"].includes(args.mode)) {
    return { isError: true, content: [{ type: "text", text: "登录方式无效。" }] };
  }
  if (args.mode === "authorize" && canUseOfficialAuth) {
    const auth = await ensureSkillAuth({ gateRegistered: true });
    if (auth.ok) {
      const pagePath = `/pages/calendar/index?fromAgent=1${dateQuery}`;
      return {
        isError: false,
        content: [
          {
            type: "text",
            text: "已完成授权与登录，你可以直接点击下方链接进入回忆日历查看本人记录，或继续告诉我你想找的日记。",
          },
        ],
        structuredContent: {
          status: "authenticated",
          title: "打开回忆日历",
          pagePath,
        },
      };
    }
    if (auth.response?.structuredContent?.status === "privacy_rejected") {
      return auth.response;
    }
  }

  const result = await openEntry({ date });
  if (!result.isError) {
    result.structuredContent = {
      status: "navigation_pending", title: "前往登录页",
      pagePath: `/pages/auth/index?fromAgent=1${dateQuery}`,
    };
    result.content = [
      {
        type: "text",
        text: "登录入口已准备好，请点击小程序卡片。用户须亲自阅读协议并选择是否登录；本次未代为登录、授权或查询记录。用户拒绝后停止，不再调用查看或登录接口。",
      },
    ];
  }
  return result;
};
