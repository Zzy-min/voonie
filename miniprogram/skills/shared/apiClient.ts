// skills/shared/apiClient.ts — 独立分包轻量 API 客户端（与主包共享存储键与 /api/v1 契约）
export {};

const DEFAULT_API_BASE = "https://vonnie.xyz";
const API_BASE_KEY = "voonie_api_base";
const ACCESS_TOKEN_KEY = "voonie_access_token";
const REFRESH_TOKEN_KEY = "voonie_refresh_token";
const DEVICE_KEY = "voonie_device_id";
const ACTIVE_CHARACTER_KEY = "voling_active_character_id";
const DEFAULT_STYLE_KEY = "voling_default_style_preset";
const SESSION_USER_KEY = "voling_session_user";
const RECOVERY_DRAFTS_PREFIX = "voling_agent_recovery_drafts:";
const LEGACY_RECOVERY_DRAFT_KEY = "voling_pending_agent_recovery_draft";
const RECOVERY_DRAFT_TTL_MS = 15 * 60 * 1000;
const MAX_RECOVERY_DRAFTS = 10;
const DIARY_NOTIFY_PREF_KEY = "voling_diary_notify_enabled";
const DIARY_READY_SUBSCRIBE_TMPL_ID = "yiKuT3wuhrHE9XNL9-dC_c4FBmQZIQG0mp-9cgqNaRk";

const OFFICIAL_CHARACTERS = [
  { id: "official:xia", shortId: "xia", name: "小夏", avatar: "/assets/images/characters/xia.jpg", tagline: "短发、圆眼镜与黄色连帽衫", stylePreset: "warm_watercolor" },
  { id: "official:chen", shortId: "chen", name: "阿澈", avatar: "/assets/images/characters/chen.jpg", tagline: "黑色短发与鼠尾草绿开衫", stylePreset: "warm_watercolor" },
  { id: "official:nan", shortId: "nan", name: "南乔", avatar: "/assets/images/characters/nan.jpg", tagline: "深棕长发与豆沙色针织衫", stylePreset: "warm_watercolor" },
  { id: "official:mu", shortId: "mu", name: "木木", avatar: "/assets/images/characters/mu.jpg", tagline: "利落短发与浅蓝牛仔外套", stylePreset: "warm_watercolor" },
];

const STYLE_PRESETS = [
  { id: "warm_watercolor", label: "治愈水彩", aliases: ["治愈水彩"] },
  { id: "chibi_manga", label: "软萌 Q 版", aliases: ["软萌 Q 版", "经典手绘"] },
  { id: "anime_cel", label: "日系手绘", aliases: ["日系手绘", "暖光插画"] },
  { id: "retro_comic", label: "复古手帐", aliases: ["复古手帐"] },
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

function decodeJwtSub(token: string): string {
  try {
    const parts = String(token || "").split(".");
    if (parts.length < 2) return "";
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "===".slice((b64.length + 3) % 4);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bits = 0;
    let bitCount = 0;
    const bytes: number[] = [];
    for (let i = 0; i < padded.length; i++) {
      const ch = padded[i];
      if (ch === "=") break;
      const idx = alphabet.indexOf(ch);
      if (idx < 0) return "";
      bits = (bits << 6) | idx;
      bitCount += 6;
      if (bitCount >= 8) {
        bitCount -= 8;
        bytes.push((bits >>> bitCount) & 0xff);
      }
    }
    let utf8 = "";
    for (let i = 0; i < bytes.length; i++) {
      utf8 += `%${bytes[i].toString(16).padStart(2, "0")}`;
    }
    const payload = JSON.parse(decodeURIComponent(utf8));
    return typeof payload?.sub === "string" ? payload.sub.trim() : "";
  } catch {
    return "";
  }
}

function getSessionUserScope(): string {
  const token = getAccessToken();
  if (!token) return "";
  const w = getWx();
  if (!w) return "";
  try {
    const stored = String(w.getStorageSync?.(SESSION_USER_KEY) || "").trim();
    if (stored) return stored;
    const sub = decodeJwtSub(token);
    if (sub) {
      w.setStorageSync?.(SESSION_USER_KEY, sub);
      return sub;
    }
  } catch {}
  return "";
}

function setTokens(accessToken: string, refreshToken?: string, userId?: string, userProfile?: Record<string, any>): void {
  const w = getWx();
  if (!w || typeof w.setStorageSync !== "function") return;
  const nextUser = (userId && String(userId).trim()) || decodeJwtSub(accessToken);
  if (nextUser) {
    try {
      const prevUser = String(w.getStorageSync?.(SESSION_USER_KEY) || "").trim();
      if (prevUser && prevUser !== nextUser) {
        w.removeStorageSync?.(`${RECOVERY_DRAFTS_PREFIX}${prevUser}`);
        w.removeStorageSync?.(`voling_agent_jobs:${prevUser}`);
        w.removeStorageSync?.(LEGACY_RECOVERY_DRAFT_KEY);
      }
      w.setStorageSync(SESSION_USER_KEY, nextUser);
      if (userProfile && typeof userProfile === "object") {
        w.setStorageSync(`voling_profile:${nextUser}`, userProfile);
      }
    } catch {}
  }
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

function getDefaultStylePreset(): string {
  try {
    const val = String(getWx()?.getStorageSync?.(DEFAULT_STYLE_KEY) || "warm_watercolor");
    return STYLE_PRESETS.some((s) => s.id === val) ? val : "warm_watercolor";
  } catch {
    return "warm_watercolor";
  }
}

function setDefaultStylePreset(style: string): void {
  try {
    getWx()?.setStorageSync?.(DEFAULT_STYLE_KEY, style);
  } catch {}
}

function saveRecoveryDraft(draft: {
  text: string;
  date?: string;
  imagePath?: string;
  entryId?: string;
  localId?: string;
  entryDate?: string;
  timezone?: string;
  comicIdempotencyKey?: string;
  comicRequestSnapshot?: string;
  stylePreset?: string;
  aspectRatio?: string;
  uploadedReferenceId?: string;
  expectedScope?: string;
}): string {
  const scope = getSessionUserScope();
  if (!scope) return "";
  if (draft.expectedScope && scope !== draft.expectedScope) return "";
  const w = getWx();
  if (!w || typeof w.setStorageSync !== "function") return "";
  try {
    const key = `${RECOVERY_DRAFTS_PREFIX}${scope}`;
    const rawMap = w.getStorageSync?.(key);
    const map: Record<string, any> = rawMap && typeof rawMap === "object" && !Array.isArray(rawMap) ? { ...rawMap } : {};
    const now = Date.now();
    for (const [k, v] of Object.entries(map)) {
      if (
        !v ||
        typeof v !== "object" ||
        (v as any).consumed === true ||
        (v as any).ownerScope !== scope ||
        now - Number((v as any).updatedAt || 0) > RECOVERY_DRAFT_TTL_MS
      ) {
        delete map[k];
      }
    }
    const entries = Object.entries(map);
    if (entries.length >= MAX_RECOVERY_DRAFTS) {
      entries.sort((a, b) => Number((a[1] as any)?.updatedAt || 0) - Number((b[1] as any)?.updatedAt || 0));
      while (entries.length >= MAX_RECOVERY_DRAFTS) {
        const oldest = entries.shift();
        if (oldest) delete map[oldest[0]];
      }
    }
    const draftId = `dr_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    map[draftId] = {
      draftId,
      ownerScope: scope,
      text: draft.text,
      date: draft.date || "",
      imagePath: draft.imagePath || "",
      entryId: draft.entryId || "",
      localId: draft.localId || "",
      entryDate: draft.entryDate || "",
      timezone: draft.timezone || "",
      comicIdempotencyKey: draft.comicIdempotencyKey || "",
      comicRequestSnapshot: draft.comicRequestSnapshot || "",
      stylePreset: draft.stylePreset || "",
      aspectRatio: draft.aspectRatio || "",
      uploadedReferenceId: draft.uploadedReferenceId || "",
      updatedAt: now,
      consumed: false,
    };
    w.setStorageSync(key, map);
    w.removeStorageSync?.(LEGACY_RECOVERY_DRAFT_KEY);
    return draftId;
  } catch {
    return "";
  }
}

function toLocalDateKey(iso: string, timeZone = "Asia/Shanghai"): string {
  const s = String(iso || "").trim();
  if (!s) return "";
  const dateOnly = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
  const t = new Date(s);
  if (Number.isNaN(t.getTime())) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(t);
    const year = parts.find((p) => p.type === "year")?.value;
    const month = parts.find((p) => p.type === "month")?.value;
    const day = parts.find((p) => p.type === "day")?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {}
  const shanghai = new Date(t.getTime() + 8 * 60 * 60 * 1000);
  const y = shanghai.getUTCFullYear();
  const m = String(shanghai.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shanghai.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function extractMoodLabel(diary: any): string {
  const label = diary?.emotion?.emotion_label_zh || diary?.mood || "平静";
  return String(label).trim() || "平静";
}

function extractSafeDiaryTitle(diary: any, dateKey: string): { title: string; isDerivedFromProse: boolean } {
  const id = String(diary?.job_id || diary?.task_id || diary?.id || "");
  const panels = Array.isArray(diary?.panels) ? diary.panels : [];
  const rawTitle = String(diary?.title || "").trim();
  const rawProse = String(diary?.raw_transcript || diary?.organized_diary || diary?.full_content || "").trim();
  const strippedTitle = rawTitle.replace(/[…\.]+$/g, "").trim();
  const matchesProsePrefix = Boolean(strippedTitle && rawProse && rawProse.startsWith(strippedTitle));
  const isQuickNote = id.startsWith("note-") || panels.length === 0;
  if (isQuickNote || matchesProsePrefix) {
    return {
      title: dateKey ? `手帐记录（${dateKey}）` : "手帐记录",
      isDerivedFromProse: true,
    };
  }
  return {
    title: rawTitle || "未命名手帐",
    isDerivedFromProse: false,
  };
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

function makeSessionChangedError(): any {
  const err: any = new Error("session_changed");
  err.code = "session_changed";
  err.statusCode = 0;
  return err;
}

async function tryRefreshToken(
  expectedScope: string,
  expectedAccessToken: string,
  expectedRefreshToken: string,
): Promise<{ ok: boolean; accessToken?: string }> {
  const matchesExpectedSession = () => {
    if (expectedScope) return Boolean(getAccessToken()) && getSessionUserScope() === expectedScope;
    if (expectedAccessToken) return getAccessToken() === expectedAccessToken;
    return false;
  };
  if (!matchesExpectedSession()) return { ok: false };
  const refreshToken = getRefreshToken();
  if (!refreshToken || (expectedRefreshToken && refreshToken !== expectedRefreshToken)) {
    return { ok: false };
  }
  try {
    const res = await rawRequest<{ access_token?: string; refresh_token?: string; user?: { id?: string } }>("/api/v1/auth/refresh", {
      method: "POST",
      data: { refresh_token: refreshToken },
    });
    if (!matchesExpectedSession()) return { ok: false };
    if (expectedRefreshToken && getRefreshToken() !== expectedRefreshToken) return { ok: false };
    if (res.statusCode >= 200 && res.statusCode < 300 && res.data?.access_token) {
      const newSub = (res.data?.user?.id && String(res.data.user.id).trim()) || decodeJwtSub(res.data.access_token);
      if (expectedScope && newSub && newSub !== expectedScope) {
        return { ok: false };
      }
      setTokens(res.data.access_token, res.data.refresh_token || refreshToken, newSub || expectedScope || undefined);
      return { ok: true, accessToken: res.data.access_token };
    }
  } catch {}
  return { ok: false };
}

async function skillRequest<T = any>(
  path: string,
  options: { method?: "GET" | "POST" | "PUT" | "DELETE"; data?: any; header?: Record<string, string>; timeout?: number; expectedScope?: string } = {},
): Promise<T> {
  const pinnedScope = options.expectedScope || getSessionUserScope();
  const pinnedToken = getAccessToken();
  const pinnedRefresh = getRefreshToken();
  const isAuthenticatedCall = Boolean(pinnedScope || pinnedToken);
  if (options.expectedScope && getSessionUserScope() !== options.expectedScope) {
    throw makeSessionChangedError();
  }
  const verifySessionMatches = (expectedToken: string) => {
    if (!isAuthenticatedCall) return true;
    if (pinnedScope) return Boolean(getAccessToken()) && getSessionUserScope() === pinnedScope;
    return getAccessToken() === expectedToken;
  };

  let activeToken = pinnedToken;
  let res = await rawRequest<T>(path, options);
  if (!verifySessionMatches(activeToken)) {
    throw makeSessionChangedError();
  }
  if (res.statusCode === 401 && isAuthenticatedCall) {
    const refreshed = await tryRefreshToken(pinnedScope, pinnedToken, pinnedRefresh);
    if (!refreshed.ok) {
      if (!verifySessionMatches(activeToken)) {
        throw makeSessionChangedError();
      }
    } else {
      activeToken = refreshed.accessToken || getAccessToken();
      if (!verifySessionMatches(activeToken)) {
        throw makeSessionChangedError();
      }
      res = await rawRequest<T>(path, options);
      if (!verifySessionMatches(activeToken)) {
        throw makeSessionChangedError();
      }
    }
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
  expectedScope = "",
): Promise<any> {
  const pinnedScope = expectedScope || getSessionUserScope();
  const pinnedToken = getAccessToken();
  if (expectedScope && getSessionUserScope() !== expectedScope) {
    return Promise.reject(makeSessionChangedError());
  }
  const verifyUploadSession = () => {
    if (pinnedScope) return Boolean(getAccessToken()) && getSessionUserScope() === pinnedScope;
    return !pinnedToken || getAccessToken() === pinnedToken;
  };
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
        if (!verifyUploadSession()) {
          reject(makeSessionChangedError());
          return;
        }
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
      fail: (err: any) => {
        if (!verifyUploadSession()) {
          reject(makeSessionChangedError());
          return;
        }
        reject(new Error(err?.errMsg || "upload_failed"));
      },
    });
  });
}

(module as any).exports = {
  DEFAULT_API_BASE,
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  ACTIVE_CHARACTER_KEY,
  DEFAULT_STYLE_KEY,
  SESSION_USER_KEY,
  RECOVERY_DRAFTS_PREFIX,
  DIARY_NOTIFY_PREF_KEY,
  DIARY_READY_SUBSCRIBE_TMPL_ID,
  OFFICIAL_CHARACTERS,
  STYLE_PRESETS,
  resolveApiBase,
  getAccessToken,
  getRefreshToken,
  getSessionUserScope,
  setTokens,
  getDeviceId,
  resolveMiniProgramState,
  isDiaryReadyNotifyEnabled,
  getActiveCharacterId,
  setActiveCharacterId,
  getDefaultStylePreset,
  setDefaultStylePreset,
  saveRecoveryDraft,
  toLocalDateKey,
  extractMoodLabel,
  extractSafeDiaryTitle,
  skillRequest,
  skillUploadFile,
};
