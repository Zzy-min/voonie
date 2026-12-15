// skills/shared/apiClient.ts — 独立分包轻量 API 客户端（与主包共享存储键与 /api/v1 契约）
export {};

const DEFAULT_API_BASE = "https://vonnie.xyz";
const API_BASE_KEY = "voonie_api_base";
const ACCESS_TOKEN_KEY = "voonie_access_token";
const REFRESH_TOKEN_KEY = "voonie_refresh_token";
const DEVICE_KEY = "voonie_device_id";
const ACTIVE_CHARACTER_KEY = "voling_active_character_id";
const DIARY_NOTIFY_PREF_KEY = "voling_diary_notify_enabled";
const DIARY_READY_SUBSCRIBE_TMPL_ID = "yiKuT3wuhrHE9XNL9-dC_c4FBmQZIQG0mp-9cgqNaRk";

const OFFICIAL_CHARACTERS = [
  { id: "official:xia", shortId: "xia", name: "小夏", tagline: "短发、圆眼镜与黄色连帽衫", stylePreset: "warm_watercolor" },
  { id: "official:chen", shortId: "chen", name: "阿澈", tagline: "黑色短发与鼠尾草绿开衫", stylePreset: "warm_watercolor" },
  { id: "official:nan", shortId: "nan", name: "南乔", tagline: "深棕长发与豆沙色针织衫", stylePreset: "warm_watercolor" },
  { id: "official:mu", shortId: "mu", name: "木木", tagline: "利落短发与浅蓝牛仔外套", stylePreset: "warm_watercolor" },
];

const STYLE_PRESETS = [
  { id: "warm_watercolor", label: "治愈水彩" },
  { id: "chibi_manga", label: "软萌 Q 版" },
  { id: "anime_cel", label: "日系手绘" },
  { id: "retro_comic", label: "复古手帐" },
];

function getWx(): any {
  return typeof wx !== "undefined" ? wx : undefined;
}

function resolveApiBase(): string {
  const w = getWx();
  if (!w) return DEFAULT_API_BASE;
  let isDevTools = false;
  try {
    const info = typeof w.getDeviceInfo === "function" ? w.getDeviceInfo() : w.getSystemInfoSync?.();
    isDevTools = info?.platform === "devtools";
  } catch {
    isDevTools = false;
  }
  if (!isDevTools) return DEFAULT_API_BASE;
  try {
    const override = w.getStorageSync?.(API_BASE_KEY);
    if (override && typeof override === "string" && override.trim()) return override.trim();
  } catch {}
  return DEFAULT_API_BASE;
}

function getAccessToken(): string {
  try {
    return String(getWx()?.getStorageSync?.(ACCESS_TOKEN_KEY) || "");
  } catch {
    return "";
  }
}

function getRefreshToken(): string {
  try {
    return String(getWx()?.getStorageSync?.(REFRESH_TOKEN_KEY) || "");
  } catch {
    return "";
  }
}

function setTokens(accessToken: string, refreshToken?: string): void {
  const w = getWx();
  if (!w || typeof w.setStorageSync !== "function") return;
  if (accessToken) w.setStorageSync(ACCESS_TOKEN_KEY, accessToken);
  if (refreshToken) w.setStorageSync(REFRESH_TOKEN_KEY, refreshToken);
}

function getDeviceId(): string {
  const w = getWx();
  if (!w) return "skill-device";
  try {
    let id = String(w.getStorageSync?.(DEVICE_KEY) || "");
    if (!id) {
      id = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      w.setStorageSync?.(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return "skill-device";
  }
}

function resolveMiniProgramState(): "developer" | "trial" | "formal" {
  try {
    const envVersion = getWx()?.getAccountInfoSync?.()?.miniProgram?.envVersion;
    if (envVersion === "develop") return "developer";
    if (envVersion === "trial") return "trial";
    if (envVersion === "release") return "formal";
  } catch {}
  return "formal";
}

function isDiaryReadyNotifyEnabled(): boolean {
  try {
    return getWx()?.getStorageSync?.(DIARY_NOTIFY_PREF_KEY) !== false;
  } catch {
    return true;
  }
}

function getActiveCharacterId(): string {
  try {
    return String(getWx()?.getStorageSync?.(ACTIVE_CHARACTER_KEY) || "official:xia");
  } catch {
    return "official:xia";
  }
}

function setActiveCharacterId(id: string): void {
  try {
    getWx()?.setStorageSync?.(ACTIVE_CHARACTER_KEY, id);
  } catch {}
}

function rawRequest<T = any>(
  path: string,
  options: { method?: "GET" | "POST" | "PUT" | "DELETE"; data?: any; header?: Record<string, string>; timeout?: number } = {},
): Promise<{ statusCode: number; data: T }> {
  const w = getWx();
  if (!w || typeof w.request !== "function") {
    return Promise.reject(new Error("wx.request unavailable"));
  }
  const url = `${resolveApiBase()}${path}`;
  const token = getAccessToken();
  const headers: Record<string, string> = Object.assign(
    {
      "Content-Type": "application/json",
      "X-Device-Id": getDeviceId(),
    },
    options.header || {},
  );
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return new Promise((resolve, reject) => {
    w.request({
      url,
      method: options.method || "GET",
      data: options.data,
      header: headers,
      timeout: options.timeout ?? 25000,
      success: (res: any) => resolve({ statusCode: Number(res?.statusCode || 0), data: res?.data as T }),
      fail: (err: any) => reject(new Error(err?.errMsg || "network_error")),
    });
  });
}

async function tryRefreshToken(): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;
  try {
    const res = await rawRequest<{ access_token?: string; refresh_token?: string }>("/api/v1/auth/refresh", {
      method: "POST",
      data: { refresh_token: refreshToken },
    });
    if (res.statusCode >= 200 && res.statusCode < 300 && res.data?.access_token) {
      setTokens(res.data.access_token, res.data.refresh_token || refreshToken);
      return true;
    }
  } catch {}
  return false;
}

async function skillRequest<T = any>(
  path: string,
  options: { method?: "GET" | "POST" | "PUT" | "DELETE"; data?: any; header?: Record<string, string>; timeout?: number } = {},
): Promise<T> {
  let res = await rawRequest<T>(path, options);
  if (res.statusCode === 401 && await tryRefreshToken()) {
    res = await rawRequest<T>(path, options);
  }
  if (res.statusCode >= 200 && res.statusCode < 300) {
    return res.data;
  }
  const body: any = res.data || {};
  const err: any = new Error(body.detail || body.message || `HTTP_${res.statusCode}`);
  err.statusCode = res.statusCode;
  throw err;
}

function skillUploadFile(
  path: string,
  filePath: string,
  name = "file",
  formData: Record<string, string> = {},
): Promise<any> {
  const w = getWx();
  if (!w || typeof w.uploadFile !== "function") {
    return Promise.reject(new Error("wx.uploadFile unavailable"));
  }
  const url = `${resolveApiBase()}${path}`;
  const header: Record<string, string> = { "X-Device-Id": getDeviceId() };
  const token = getAccessToken();
  if (token) header["Authorization"] = `Bearer ${token}`;
  return new Promise((resolve, reject) => {
    w.uploadFile({
      url,
      filePath,
      name,
      formData,
      header,
      success: (res: any) => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(typeof res.data === "string" ? JSON.parse(res.data) : res.data);
          } catch {
            resolve(res.data);
          }
        } else {
          reject(new Error(`UPLOAD_HTTP_${res.statusCode}`));
        }
      },
      fail: (err: any) => reject(new Error(err?.errMsg || "upload_failed")),
    });
  });
}

(module as any).exports = {
  DEFAULT_API_BASE,
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  ACTIVE_CHARACTER_KEY,
  DIARY_NOTIFY_PREF_KEY,
  DIARY_READY_SUBSCRIBE_TMPL_ID,
  OFFICIAL_CHARACTERS,
  STYLE_PRESETS,
  resolveApiBase,
  getAccessToken,
  getRefreshToken,
  setTokens,
  getDeviceId,
  resolveMiniProgramState,
  isDiaryReadyNotifyEnabled,
  getActiveCharacterId,
  setActiveCharacterId,
  skillRequest,
  skillUploadFile,
};
