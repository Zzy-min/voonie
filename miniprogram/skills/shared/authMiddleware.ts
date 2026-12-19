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

function isProfileRegistered(profile: any): boolean {
  return Boolean(
    profile &&
      (profile.wechat_bound ||
        profile.email_bound ||
        profile.phone_bound ||
        profile.email ||
        profile.phone),
  );
}

async function checkCurrentRegistered(w: any): Promise<boolean> {
  if (w && typeof w.getStorageSync === "function") {
    try {
      const scope = String(w.getStorageSync("voling_session_user") || "").trim();
      const profile = scope ? w.getStorageSync(`voling_profile:${scope}`) : null;
      if (profile && typeof profile === "object" && isProfileRegistered(profile)) {
        return true;
      }
    } catch {}
  }
  try {
    const identities = await skillRequest("/api/v1/auth/identities");
    return isProfileRegistered(identities);
  } catch {
    return false;
  }
}

async function requestOfficialPrivacy(w: any): Promise<boolean> {
  if (!w || typeof w.requestAgentPrivacyAuthorization !== "function") return true;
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
    return Boolean(privacy && privacy.authorized);
  } catch {
    return false;
  }
}

async function trySilentWeChatLogin(w: any): Promise<boolean> {
  if (!w || typeof w.login !== "function") return false;
  try {
    const loginRes = await new Promise<any>((resolve, reject) => {
      w.login({ success: resolve, fail: reject });
    });
    const code = loginRes?.code;
    if (!code) return false;
    const authRes = await skillRequest("/api/v1/auth/wechat", {
      method: "POST",
      data: { code },
    });
    if (authRes?.access_token) {
      setTokens(authRes.access_token, authRes.refresh_token, authRes?.user?.id, authRes?.user);
      return true;
    }
  } catch {}
  return false;
}

async function ensureSkillAuth(
  options: { optional?: boolean; requireRegistered?: boolean; gateRegistered?: boolean } = {},
): Promise<{ ok: boolean; authenticated: boolean; response?: any }> {
  const w = typeof wx !== "undefined" ? (wx as any) : undefined;
  const existing = getAccessToken();
  if (existing) {
    if (options.gateRegistered) {
      if (await checkCurrentRegistered(w)) {
        return { ok: true, authenticated: true };
      }
      if (!w) {
        return { ok: false, authenticated: false, response: authPendingResponse("请点击下方小程序卡片进入登录页完成授权。") };
      }
      if (!(await requestOfficialPrivacy(w))) {
        return { ok: false, authenticated: false, response: privacyRejectedResponse() };
      }
      if (await trySilentWeChatLogin(w)) {
        return { ok: true, authenticated: true };
      }
      return {
        ok: false,
        authenticated: false,
        response: authPendingResponse("尚未完成微信登录授权，请点击下方小程序卡片进入登录页。"),
      };
    }
    if (options.requireRegistered && w && typeof w.getStorageSync === "function") {
      try {
        const scope = String(w.getStorageSync("voling_session_user") || "").trim();
        const profile = scope ? w.getStorageSync(`voling_profile:${scope}`) : null;
        if (profile && !isProfileRegistered(profile)) {
          await trySilentWeChatLogin(w);
        }
      } catch {}
    }
    return { ok: true, authenticated: true };
  }
  if (options.optional) {
    return { ok: true, authenticated: false };
  }

  if (!w) {
    return { ok: false, authenticated: false, response: authPendingResponse("请点击下方小程序卡片进入登录页完成授权。") };
  }

  if (!(await requestOfficialPrivacy(w))) {
    return { ok: false, authenticated: false, response: privacyRejectedResponse() };
  }

  if (typeof w.login !== "function") {
    return { ok: false, authenticated: false, response: authPendingResponse("当前暂未登录，请点击下方小程序卡片前往登录。") };
  }

  if (await trySilentWeChatLogin(w)) {
    return { ok: true, authenticated: true };
  }

  return {
    ok: false,
    authenticated: false,
    response: authPendingResponse("尚未完成登录授权，请点击下方小程序卡片进入登录页。"),
  };
}

function createAuthMiddleware(options: { optional?: boolean; skipApis?: string[]; requireRegistered?: boolean } = {}) {
  const skip = new Set(options.skipApis || []);
  return async (ctx: { name?: string }, next: () => Promise<any>) => {
    if (ctx?.name && skip.has(ctx.name)) {
      return await next();
    }
    const auth = await ensureSkillAuth({ optional: options.optional, requireRegistered: options.requireRegistered });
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
