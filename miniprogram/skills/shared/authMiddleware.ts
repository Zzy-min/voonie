// skills/shared/authMiddleware.ts — 统一鉴权与半屏隐私授权中间件
export {};
const { getAccessToken, setTokens, skillRequest } = require("./apiClient.js");

function authPendingResponse(message: string, handoffQuery = "fromAgent=1") {
  return {
    isError: false,
    content: [{ type: "text", text: message }],
    structuredContent: { status: "auth_required" },
    handoff: { query: handoffQuery },
  };
}

function privacyRejectedResponse() {
  return {
    isError: false,
    content: [
      {
        type: "text",
        text: "你已选择暂不授权登录或隐私协议，我不会强行读取或写入你的私人记录。需要时可以随时打开登录页查看。",
      },
    ],
    structuredContent: { status: "privacy_rejected" },
  };
}

async function ensureSkillAuth(options: { optional?: boolean } = {}): Promise<{ ok: boolean; authenticated: boolean; response?: any }> {
  const existing = getAccessToken();
  if (existing) {
    return { ok: true, authenticated: true };
  }
  if (options.optional) {
    return { ok: true, authenticated: false };
  }

  const w = typeof wx !== "undefined" ? (wx as any) : undefined;
  if (!w) {
    return { ok: false, authenticated: false, response: authPendingResponse("请点击下方小程序卡片进入登录页完成授权。") };
  }

  if (typeof w.requestAgentPrivacyAuthorization === "function") {
    try {
      const privacy = await new Promise<any>((resolve) => {
        w.requestAgentPrivacyAuthorization({
          privacyAgreements: [
            { name: "用户服务协议", path: "pages/legal/index?type=terms" },
            { name: "隐私政策", path: "pages/legal/index?type=privacy" },
          ],
          success: resolve,
          fail: () => resolve({ authorized: false }),
        });
      });
      if (!privacy || !privacy.authorized) {
        return { ok: false, authenticated: false, response: privacyRejectedResponse() };
      }
    } catch {
      return { ok: false, authenticated: false, response: privacyRejectedResponse() };
    }
  }

  if (typeof w.login !== "function") {
    return { ok: false, authenticated: false, response: authPendingResponse("当前暂未登录，请点击下方小程序卡片前往登录。") };
  }

  try {
    const loginRes = await new Promise<any>((resolve, reject) => {
      w.login({ success: resolve, fail: reject });
    });
    const code = loginRes?.code;
    if (!code) {
      return { ok: false, authenticated: false, response: authPendingResponse("暂未获取到微信登录凭证，请点击下方小程序卡片登录。") };
    }
    const authRes = await skillRequest("/api/v1/auth/wechat", {
      method: "POST",
      data: { code },
    });
    if (authRes?.access_token) {
      setTokens(authRes.access_token, authRes.refresh_token, authRes?.user?.id);
      return { ok: true, authenticated: true };
    }
  } catch {}

  return {
    ok: false,
    authenticated: false,
    response: authPendingResponse("尚未完成登录授权，请点击下方小程序卡片进入登录页。"),
  };
}

function createAuthMiddleware(options: { optional?: boolean; skipApis?: string[] } = {}) {
  const skip = new Set(options.skipApis || []);
  return async (ctx: { name?: string }, next: () => Promise<any>) => {
    if (ctx?.name && skip.has(ctx.name)) {
      return await next();
    }
    const auth = await ensureSkillAuth({ optional: options.optional });
    if (!auth.ok) {
      return auth.response;
    }
    return await next();
  };
}

(module as any).exports = {
  ensureSkillAuth,
  createAuthMiddleware,
};
