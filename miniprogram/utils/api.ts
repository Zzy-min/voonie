// utils/api.ts - Voonie 微信小程序 API 客户端
import { getOfficialCharacter } from "./officialCharacters";
import { COMMUNITY_ENABLED } from "./featureFlags";
import { createLocalDiaryStore } from "./localDiaryStore";
import { createLocalMediaStore } from "./localMediaStore";
import { readDiaryDraft } from "./draftStorage";
import { ApiError } from "./apiTypes";
import { decodeJwtPayload } from "./apiJwt";
import { formatDateLabel, mapDiary } from "./apiAdapter";
import { buildLocalCompanionGrowth, buildLocalWeeklyLetter } from "./weeklyLetterLocal";
import { isDiaryReadyNotifyEnabled, resolveMiniProgramState } from "./subscribe";
export { ApiError } from "./apiTypes";
export type {
  UserProfile,
  UserPreferences,
  RawComicDiary,
  DiaryPanel,
  DiaryItem,
  SharePost,
  CharacterReference,
  CharacterItem,
  PublicShareDetail,
  JobStatus,
  CompanionGrowth,
  WeeklyLetter,
} from "./apiTypes";
export { decodeJwtPayload } from "./apiJwt";
export { mapDiary, formatDateLabel } from "./apiAdapter";
import type {
  UserProfile,
  UserPreferences,
  RawComicDiary,
  DiaryItem,
  SharePost,
  CharacterReference,
  CharacterItem,
  PublicShareDetail,
  JobStatus,
  CompanionGrowth,
  WeeklyLetter,
} from "./apiTypes";
// 严格复用后端契约，支持 Token 自动刷新与错误友好映射
//
// 后端真源（见 docs/pi-briefs/2026-09-05-api-integration.md）：
//   - POST /api/v1/auth/refresh
//   - POST /api/v1/auth/login|register
//   - GET  /api/v1/auth/me
//   - POST /api/v1/entries/text
//   - POST /api/v1/entries/voice          （multipart 语音）
//   - POST /api/v1/entries/{entry_id}/comic-jobs
//   - GET  /api/v1/jobs/{job_id}
//   - GET  /api/v1/diaries  /diaries/{job_id}
//   - POST /api/v1/pet/chat
// 废弃/错误端点已移除：auth/bootstrap、entries/transcribe、
//   entries/{id}/process、artifacts/diaries、characters/dialogue。

export const DEFAULT_API_BASE = "https://vonnie.xyz"; // 生产服务器（/api/v1 前缀由各端点显式写出）
const API_BASE_KEY = "voonie_api_base"; // 本地覆盖键，方便开发者工具指向局域网后端
const VOICE_UPLOAD_TIMEOUT_MS = 90000;

const DEVICE_KEY = "voonie_device_id";
const GUEST_DEVICE_KEY = "voonie_guest_device_id";
const GUEST_DEVICE_SECRET_KEY = "voonie_guest_device_secret";
const ACCESS_TOKEN_KEY = "voonie_access_token";
const REFRESH_TOKEN_KEY = "voonie_refresh_token";
const ACTIVE_CHARACTER_KEY = "voling_active_character_id";

// ==================== 基础辅助 ====================

let cachedApiBase: string | undefined;
let cachedAccessToken: string | undefined;
let cachedDeviceId: string | undefined;

export function getApiBase(): string {
  return cachedApiBase ?? (cachedApiBase = resolveApiBase());
}

function resolveApiBase(): string {
  const override = wx.getStorageSync(API_BASE_KEY);
  // 本地 API 覆盖只允许微信开发者工具使用。真机上的开发版、体验版和
  // 正式版共享各自持久化缓存，历史局域网地址会导致请求根本到不了服务器。
  // 真机始终回到生产域名，并清理遗留覆盖值。
  let isDevTools = false;
  try {
    isDevTools = wx.getSystemInfoSync().platform === "devtools";
  } catch {
    isDevTools = false;
  }
  if (!isDevTools) {
    if (override) wx.removeStorageSync(API_BASE_KEY);
    return DEFAULT_API_BASE;
  }
  return (override && typeof override === "string" && override.trim()) || DEFAULT_API_BASE;
}

export function setApiBase(base: string): void {
  cachedApiBase = undefined;
  if (base && base.trim()) {
    wx.setStorageSync(API_BASE_KEY, base.trim());
  } else {
    wx.removeStorageSync(API_BASE_KEY);
  }
}

export function mediaUrl(value?: string | null): string {
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  return `${getApiBase()}${value.startsWith("/") ? value : `/${value}`}`;
}

const mediaDownloadCache = new Map<string, Promise<string>>();
const readRequests = new Map<string, Promise<any>>();
import { createPool } from "./asyncPool";
import { notifySessionChanged } from "./petConversation";
const mediaPool = createPool(3);
// Token rotations invalidate refresh attempts, but same-account requests may finish.
let accountRevision = 0;
let sessionRevision = 0;
let diaryCacheRevision = 0;
const diaryDetailPending = new Map<string, Promise<DiaryItem>>();
let diaryListCache: { scope: string; expires: number; data: DiaryItem[] } | null = null;
let diaryListPending: { key: string; promise: Promise<DiaryItem[]> } | null = null;
export const localDiaryStore = createLocalDiaryStore(wx);
export const localMediaStore = createLocalMediaStore(wx);
const activeMediaPaths = new Set<string>();
export function trimLocalImageCache(all = false): { removed: number; remaining: number } {
  mediaDownloadCache.clear();
  return localMediaStore.trim(getSessionScope(), all ? 0 : undefined, Array.from(activeMediaPaths));
}
const diaryListeners = new Set<(id?: string) => void>();
const diaryRefreshAt = new Map<string, number>();
const diarySyncLabels = new Map<string, string>();
export function subscribeDiaryUpdates(listener: (id?: string) => void): () => void {
  diaryListeners.add(listener); return () => diaryListeners.delete(listener);
}
function notifyDiaryUpdate(scope: string, id?: string) {
  setTimeout(() => { if (scope === getSessionScope()) diaryListeners.forEach((listener) => listener(id)); }, 0);
}
export function diarySyncLabel(): string { return diarySyncLabels.get(getSessionScope()) || ""; }
function recoverableReadError(error: any): boolean {
  if (error.code === "stale_session") return false;
  return !error.status || error.status === 408 || error.status === 429 || error.status >= 500;
}

function decodeJwtSubFromToken(token: string): string {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return "";
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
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
    const json = JSON.parse(decodeURIComponent(utf8));
    return typeof json?.sub === "string" ? json.sub.trim() : "";
  } catch {}
  return "";
}

function hasImageMagicHeader(data: any): boolean {
  if (!data || typeof data.byteLength !== "number" || data.byteLength < 8) return false;
  const bytes = new Uint8Array(data);
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isGif = bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38;
  const isWebp = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  return isPng || isJpg || isGif || isWebp;
}

export function getSessionScope(): string {
  const token = getAccessToken();
  if (!token) return "";
  const stored = wx.getStorageSync("voling_session_user") || "";
  if (stored) return stored;
  const sub = decodeJwtSubFromToken(token);
  if (sub) {
    try { wx.setStorageSync("voling_session_user", sub); } catch {}
    return sub;
  }
  return "";
}

export function invalidateDiaryCache() {
  diaryCacheRevision += 1;
  diaryDetailPending.clear();
  diaryListCache = null;
  diaryListPending = null;
  diaryRefreshAt.clear();
}

function clearRecoveryDraftsForScope(scope: string) {
  try {
    if (scope) wx.removeStorageSync(`voling_agent_recovery_drafts:${scope}`);
    if (scope) wx.removeStorageSync(`voling_agent_jobs:${scope}`);
    wx.removeStorageSync("voling_pending_agent_recovery_draft");
  } catch {}
}

function setSessionUser(id: string) {
  const previous = wx.getStorageSync("voling_session_user") || "";
  if (id !== previous) {
    wx.setStorageSync("voling_session_user", id);
    if (previous) {
      clearRecoveryDraftsForScope(previous);
      accountRevision += 1;
      sessionRevision += 1;
      invalidateDiaryCache();
      mediaDownloadCache.clear();
      notifySessionChanged();
      notifyDiaryUpdate(id);
    }
  }
}

function mediaCachePath(url: string): string {
  let hash = 2166136261;
  for (let i = 0; i < url.length; i += 1) {
    hash ^= url.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const extensionMatch = url.match(/\.(png|jpe?g|webp)(?:\?|$)/i);
  const extension = extensionMatch ? extensionMatch[1].toLowerCase() : "png";
  return `${wx.env.USER_DATA_PATH}/media-${(hash >>> 0).toString(16)}.${extension}`;
}

/**
 * 微信 image 组件不能附带 Bearer token。受保护媒体必须先用
 * wx.request 携带当前会话读取二进制，再把本地文件路径交给 image。
 * 使用 request 是因为真机对 downloadFile 另有独立的合法域名白名单。
 */
export function authenticatedMediaUrl(value?: string | null, force = false): Promise<string> {
  const url = mediaUrl(value);
  if (!url || !/^https?:\/\//i.test(url)) return Promise.resolve(url);
  const scope = getSessionScope(), version = accountRevision;
  const key = `${scope}:${url}`;
  if (force) mediaDownloadCache.delete(key);
  const cached = mediaDownloadCache.get(key);
  if (cached) { localMediaStore.touch(scope, url); return cached; }
  const filePath = mediaCachePath(key);
  const current = () => scope === getSessionScope() && version === accountRevision;
  const download = (async () => {
    if (!scope) throw new ApiError(401, "unauthorized", "请先建立登录会话");
    const started = Date.now();
    try {
      if (force) throw new Error("reload");
      await new Promise<void>((resolve, reject) => wx.getFileSystemManager().access({ path: filePath, success: () => resolve(), fail: reject }));
      if (typeof wx.getImageInfo === "function") await new Promise<void>((resolve, reject) => wx.getImageInfo({ src: filePath, success: () => resolve(), fail: reject }));
      if (!current()) throw new ApiError(0, "stale_session", "账号已切换");
      if (localMediaStore.cachedPath(scope, url) === filePath && localMediaStore.has(scope, url)) {
        localMediaStore.touch(scope, url);
      } else {
        localMediaStore.register(scope, url, filePath, 0, isPinnedMedia(scope, url));
      }
      return filePath;
    } catch (error) {
      if (!current()) throw error;
    }
    // A fixed full image also works as a cover when its optional thumbnail is absent.
    const fullUrl = url.replace(/([?&])thumbnail=true(?:&|$)/, "$1").replace(/[?&]$/, "");
    if (fullUrl !== url && localMediaStore.has(scope, fullUrl)) {
      const full = localMediaStore.cachedPath(scope, fullUrl);
      if (full) return full;
    }
    let refreshed = false;
    for (let attempt = 0; attempt <= MAX_SAFE_NETWORK_RETRIES; attempt++) {
      if (!current()) throw new ApiError(0, "stale_session", "账号已切换");
      try {
        let sentRevision = sessionRevision;
        const res: any = await mediaPool(() => new Promise((resolve, reject) => {
          if (!current()) { reject(new ApiError(0, "stale_session", "账号已切换")); return; }
          sentRevision = sessionRevision;
          const token = getAccessToken();
          wx.request({ url, header: { Authorization: `Bearer ${token}` }, responseType: "arraybuffer", timeout: 25000, success: resolve, fail: reject });
        }));
        if (!current()) throw new ApiError(0, "stale_session", "账号已切换");
        if (res.statusCode === 401 && !refreshed) {
          refreshed = true;
          if (await refreshAfter401(sentRevision)) { attempt--; continue; }
        }
        if (res.statusCode < 200 || res.statusCode >= 300) throw new ApiError(res.statusCode, "media_download_failed", "插图加载失败，点按重试");
        activeMediaPaths.add(filePath);
        const fs = wx.getFileSystemManager();
        const temporary = `${filePath}.part`;
        const atomic = typeof fs.rename === "function";
        await new Promise<void>((resolve, reject) => fs.writeFile({ filePath: atomic ? temporary : filePath, data: res.data as ArrayBuffer, success: () => resolve(), fail: reject }));
        if (atomic) {
          try {
            await new Promise<void>((resolve, reject) => fs.rename({ oldPath: temporary, newPath: filePath, success: () => resolve(), fail: reject }));
          } catch {
            try { if (typeof fs.unlink === "function") await new Promise<void>((resolve) => fs.unlink({ filePath, success: () => resolve(), fail: () => resolve() })); } catch {}
            await new Promise<void>((resolve, reject) => fs.writeFile({ filePath, data: res.data as ArrayBuffer, success: () => resolve(), fail: reject }));
          }
        }
        if (typeof wx.getImageInfo === "function") {
          try {
            await new Promise<void>((resolve, reject) => wx.getImageInfo({ src: filePath, success: () => resolve(), fail: reject }));
          } catch (infoErr) {
            if (!hasImageMagicHeader(res.data)) throw infoErr;
          }
        }
        if (!current()) throw new ApiError(0, "stale_session", "账号已切换");
        localMediaStore.register(scope, url, filePath, res.data.byteLength, isPinnedMedia(scope, url));
        console.info("voling.performance", { stage: "media", ms: Date.now() - started });
        return filePath;
      } catch (error: any) {
        if (!current() || attempt === MAX_SAFE_NETWORK_RETRIES || (error.status && error.status < 500) || /domain|合法域名/i.test(error.errMsg || "")) throw error;
        await new Promise((resolve) => setTimeout(resolve, retryDelay(attempt)));
      }
    }
    throw new ApiError(0, "media_download_failed", "插图加载失败");
  })().finally(() => { activeMediaPaths.delete(filePath); });
  mediaDownloadCache.set(key, download);
  download.catch(() => { if (mediaDownloadCache.get(key) === download) mediaDownloadCache.delete(key); });
  return download;
}

export function thumbnailUrl(url?: string | null): string {
  if (!url) return "";
  return `${url}${url.includes("?") ? "&" : "?"}thumbnail=true`;
}

function diaryImageUrls(diary: DiaryItem): string[] {
  return [...(diary.reference_images || []).map((item) => item.image_url), ...(diary.panels || []).map((item) => item.image_url || "")].filter(Boolean).map((url) => mediaUrl(url));
}
function isPinnedMedia(scope: string, url: string): boolean {
  const state = localDiaryStore.snapshot(scope);
  return Object.keys(state.pins).some((id) => state.items[id] && diaryImageUrls(state.items[id]).includes(url));
}
function reconcileMediaPins(scope: string) {
  const state = localDiaryStore.snapshot(scope);
  const pinned = new Set<string>();
  for (const id of Object.keys(state.pins)) {
    if (state.items[id]) diaryImageUrls(state.items[id]).forEach((url) => pinned.add(url));
  }
  localMediaStore.reconcilePins(scope, pinned);
}
export async function saveDiaryOffline(id: string): Promise<void> {
  const scope = getSessionScope();
  const diary = await getDiaryDetail(id);
  if (!scope || scope !== getSessionScope()) throw new ApiError(0, "stale_session", "账号已切换");
  if (!localDiaryStore.save(scope, diary, false) || !localDiaryStore.pin(scope, id, true)) throw new ApiError(0, "local_storage_full", "本机保存失败，请检查空间");
  const urls = diaryImageUrls(diary);
  // Pin as downloads complete as well, so failed partial saves remain protected.
  await Promise.all(urls.map((url) => authenticatedMediaUrl(url)));
  if (scope !== getSessionScope()) throw new ApiError(0, "stale_session", "账号已切换");
  if (!localMediaStore.pin(scope, urls, true)) throw new ApiError(0, "local_storage_full", "图片已下载，但保存标记失败，请重试");
  if (!isDiaryOfflineSaved(id)) throw new ApiError(0, "local_storage_full", "本机图片保存未完成，请检查空间后重试");
}
export function unpinOfflineDiary(id: string) {
  const scope = getSessionScope(), diary = localDiaryStore.get(scope, id);
  if (!localDiaryStore.pin(scope, id, false)) throw new ApiError(0, "local_storage_full", "保存设置失败");
  if (diary) localMediaStore.pin(scope, diaryImageUrls(diary).filter((url) => !isPinnedMedia(scope, url)), false);
}
export function isDiaryOfflineSaved(id: string): boolean {
  const scope = getSessionScope(), diary = localDiaryStore.get(scope, id);
  return Boolean(diary && localDiaryStore.isPinned(scope, id) && diaryImageUrls(diary).every((url) => localMediaStore.has(scope, url)));
}
export function registerLocalRecording(path: string, localId: string, entryDate: string) {
  const scope = getSessionScope();
  if (!scope || !path.startsWith(`${wx.env.USER_DATA_PATH}/voice-`) || path.includes("/../")) return;
  try {
    const key = `voling_recordings:${scope}`, recordings = wx.getStorageSync(key) || [];
    wx.setStorageSync(key, [...recordings.filter((item: any) => item.localId !== localId), { path, localId, entryDate }]);
  } catch { /* The recording and its draft remain available even if indexing fails. */ }
}

export function getDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  let id = wx.getStorageSync(DEVICE_KEY);
  if (!id || String(id).length < 8) {
    // 后端要求 device_id 至少 8 字符
    id = "mp-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now();
    wx.setStorageSync(DEVICE_KEY, id);
  }
  cachedDeviceId = id;
  return id;
}

export function getAccessToken(): string {
  if (!cachedAccessToken) cachedAccessToken = wx.getStorageSync(ACCESS_TOKEN_KEY) || "";
  return cachedAccessToken || "";
}

export function setTokens(access: string, refresh?: string) {
  if (access) accountRevision++;
  storeTokens(access, refresh);
}

function storeTokens(access: string, refresh?: string) {
  sessionRevision++;
  if (access) {
    wx.setStorageSync(ACCESS_TOKEN_KEY, access);
    cachedAccessToken = access;
    const claims = decodeJwtPayload(access);
    if (claims?.sub) setSessionUser(claims.sub);
  }
  if (refresh) wx.setStorageSync(REFRESH_TOKEN_KEY, refresh);
}

export function clearTokens() {
  const previousScope = wx.getStorageSync("voling_session_user") || "";
  sessionRevision++;
  cachedAccessToken = undefined;
  wx.removeStorageSync(ACCESS_TOKEN_KEY);
  wx.removeStorageSync(REFRESH_TOKEN_KEY);
  wx.removeStorageSync("voling_session_user");
  clearRecoveryDraftsForScope(previousScope);
  accountRevision += 1;
  invalidateDiaryCache();
  mediaDownloadCache.clear();
  notifySessionChanged();
  notifyDiaryUpdate("");
}

export function ensureIdempotencyKey(): string {
  // 本地/幂等键，用于 entries 上传与 comic job 去重
  return "mp-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now();
}

export function diaryDraftKey(): string {
  const userId = getSessionScope();
  return userId ? `voonie_diary_draft:${userId}` : "voonie_diary_draft";
}

export function nowIsoDate(): string {
  // 带 UTC 偏移的 ISO 时间，符合后端 entry_date 校验（必须有 offset）
  return new Date().toISOString();
}

export function localTimezone(): string {
  // 后端用 IANA 时区名校验（ZoneInfo），不接受 "+08:00" 形固定偏移。
  // WeChat Android can expose a UTC Date offset even when the device is in
  // China, while Intl still reports the actual IANA zone. Prefer that source
  // so records created around local midnight are not stored on the prior day.
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const segments = zone ? zone.split("/") : [];
    const validIana = segments.length >= 2 && segments.every((segment) =>
      segment !== "." && segment !== ".." && /^[A-Za-z0-9._+-]+$/.test(segment)
    );
    if (zone && zone.length < 128 && (zone === "UTC" || validIana)) {
      return zone;
    }
  } catch (_) {}
  // getTimezoneOffset() 东八区返回 -480；取反后 mins=480（UTC+8 → Asia/Shanghai）。
  const mins = -new Date().getTimezoneOffset();
  const table: Record<string, string> = {
    "-480": "America/Los_Angeles",
    "-300": "America/New_York",
    "0": "UTC",
    "120": "Europe/Athens",
    "300": "Asia/Karachi",
    "330": "Asia/Kolkata",
    "420": "Asia/Bangkok",
    "480": "Asia/Shanghai",
    "540": "Asia/Tokyo",
    "600": "Australia/Sydney",
  };
  return table[String(mins)] || "Asia/Shanghai";
}

// ==================== 认证接口 ====================

// 冷启动仅恢复已验证的登录会话，不创建匿名设备身份。
export async function ensureSession(): Promise<boolean> {
  const token = getAccessToken();
  if (token) return true;
  const refreshToken = wx.getStorageSync(REFRESH_TOKEN_KEY);
  return refreshToken ? refreshSession() : false;
}

let refreshPromise: Promise<boolean> | null = null;
let refreshRevision = -1;

export function refreshSession(): Promise<boolean> {
  if (refreshPromise && refreshRevision === sessionRevision) return refreshPromise;
  refreshRevision = sessionRevision;
  const pending = rotateTokens(sessionRevision, accountRevision).finally(() => {
    if (refreshPromise === pending) refreshPromise = null;
  });
  refreshPromise = pending;
  return pending;
}

function refreshAfter401(sentRevision: number): Promise<boolean> {
  // Delayed responses can arrive after the shared refresh already finished.
  return sentRevision !== sessionRevision ? Promise.resolve(Boolean(getAccessToken())) : refreshSession();
}

async function rotateTokens(revision: number, account: number): Promise<boolean> {
  const refreshToken = wx.getStorageSync(REFRESH_TOKEN_KEY);
  if (!refreshToken) return false;

  try {
    const res: any = await requestAttempt(
      "/api/v1/auth/refresh",
      { method: "POST", data: { refresh_token: refreshToken } },
      false // 刷新接口自身不再触发 401 刷新，避免递归
    );
    if (revision !== sessionRevision || account !== accountRevision) return false;
    if (res && res.access_token) {
      storeTokens(res.access_token, res.refresh_token);
      return true;
    }
    return false;
  } catch (error) {
    if (recoverableReadError(error)) throw error;
    if (revision === sessionRevision && account === accountRevision && error instanceof ApiError && error.status === 401) clearTokens();
    return false;
  }
}

export async function loginUser(email: string, password: string): Promise<any> {
  const res: any = await request("/api/v1/auth/login", {
    method: "POST",
    data: { email: email.trim(), password },
  });
  setTokens(res.access_token, res.refresh_token);
  return res;
}

export async function loginWithWeChatCode(code: string): Promise<any> {
  // 微信官方登录：后端用 code 换 openid 并签发 JWT（session_key 不下发）
  const previousUserId = getApp<any>()?.globalData?.currentUser?.id as string | undefined;
  const res: any = await request("/api/v1/auth/wechat", {
    method: "POST",
    data: { code },
  });
  setTokens(res.access_token, res.refresh_token);
  if (previousUserId && res.user_id && previousUserId !== res.user_id) {
    const oldKey = `voonie_diary_draft:${previousUserId}`;
    const targetKey = `voonie_diary_draft:${res.user_id}`;
    const previousDraft = wx.getStorageSync(oldKey);
    if (previousDraft && (previousDraft.text || previousDraft.audioPath)) {
      const targetDraft = wx.getStorageSync(targetKey);
      if (!targetDraft || (!targetDraft.text && !targetDraft.audioPath)) {
        wx.setStorageSync(targetKey, previousDraft);
      } else {
        wx.setStorageSync(`voonie_pending_guest_draft:${res.user_id}`, previousDraft);
      }
    }
  }
  return res;
}

export async function startGuestSession(): Promise<UserProfile> {
  if (getAccessToken()) {
    const existing = await getCurrentUser();
    if (existing) {
      if (!existing.wechat_bound && existing.guest_generations_remaining === 0) {
        throw new ApiError(403, "wechat_login_required_after_trial", "游客体验已用完，请使用微信登录");
      }
      return existing;
    }
  }
  let deviceId = wx.getStorageSync(GUEST_DEVICE_KEY) as string;
  if (!deviceId) {
    deviceId = `mp-guest-${Math.random().toString(36).slice(2, 12)}-${Date.now()}`;
    wx.setStorageSync(GUEST_DEVICE_KEY, deviceId);
  }
  const deviceSecret = wx.getStorageSync(GUEST_DEVICE_SECRET_KEY) as string;
  const result: any = await request("/api/v1/auth/device", {
    method: "POST",
    data: { device_id: deviceId, device_secret: deviceSecret || undefined, app_version: "1.0.6" },
  });
  if (result.device_secret) wx.setStorageSync(GUEST_DEVICE_SECRET_KEY, result.device_secret);
  setTokens(result.access_token, result.refresh_token);
  const user = await getCurrentUser();
  if (!user) throw new ApiError(401, "guest_session_failed", "游客体验暂不可用，请稍后重试");
  return user;
}

export interface IdentityStatus {
  email_bound: boolean;
  email_masked?: string | null;
  wechat_bound: boolean;
  phone_bound: boolean;
  phone_masked?: string | null;
}

export async function loginWithWeChatPhoneCode(code: string): Promise<any> {
  const res: any = await request("/api/v1/auth/wechat-phone", {
    method: "POST",
    data: { code },
  });
  setTokens(res.access_token, res.refresh_token);
  return res;
}

export async function getIdentityStatus(): Promise<IdentityStatus> {
  return await request<IdentityStatus>("/api/v1/auth/identities");
}

export async function bindWeChatIdentity(code: string): Promise<IdentityStatus> {
  return await request<IdentityStatus>("/api/v1/auth/bind-wechat", { method: "POST", data: { code } });
}

export async function bindPhoneIdentity(code: string): Promise<IdentityStatus> {
  return await request<IdentityStatus>("/api/v1/auth/bind-phone", { method: "POST", data: { code } });
}

export async function registerUser(
  email: string,
  password: string,
  nickname: string,
  confirmPassword?: string
): Promise<any> {
  const res: any = await request("/api/v1/auth/register", {
    method: "POST",
    data: {
      email: email.trim(),
      password,
      confirm_password: confirmPassword || undefined,
      nickname: nickname.trim() || "小主人",
    },
  });
  setTokens(res.access_token, res.refresh_token);
  return res;
}

export async function getCurrentUser(): Promise<UserProfile | null> {
  const revision = accountRevision;
  try {
    const user = await request<UserProfile>("/api/v1/auth/me");
    if (revision !== accountRevision) throw new ApiError(0, "stale_session", "账号已切换");
    setSessionUser(user.id);
    try { wx.setStorageSync(`voling_profile:${user.id}`, user); } catch {}
    return user;
  } catch (err) {
    // 仅确认的鉴权失效代表“未登录”；断网/超时/服务端错误必须上抛，
    // 让启动页保留现有凭证并展示可恢复的网络错误。
    if (err instanceof ApiError && err.status === 401 && revision === accountRevision) {
      clearTokens();
      return null;
    }
    throw err;
  }
}

export function getSavedUser(): UserProfile | null {
  const scope = getSessionScope();
  if (!scope) return null;
  try { const user = wx.getStorageSync(`voling_profile:${scope}`); return user?.id === scope ? user : null; } catch { return null; }
}

export async function logoutUser(): Promise<void> {
  const revision = accountRevision;
  try {
    await request("/api/v1/auth/logout", { method: "POST" });
  } catch {
    // ignore
  } finally {
    if (revision === accountRevision) clearTokens();
  }
}

export async function getPreferences(): Promise<UserPreferences> {
  return await request<UserPreferences>("/api/v1/me/preferences");
}

export async function updatePreferences(payload: Partial<Pick<UserPreferences, "nickname" | "quote" | "quote_note" | "memory_opt_in">>): Promise<UserPreferences> {
  return await request<UserPreferences>("/api/v1/me/preferences", { method: "PUT", data: payload });
}

export function getActiveCharacterId(): string {
  const stored = wx.getStorageSync(ACTIVE_CHARACTER_KEY);
  // 旧版把 Vonnie 的陪伴状态误当成主人公；自动迁移回早期女孩形象。
  if (!stored || /^official:(vonnie|spark|momo|clear|healing|night)$/.test(stored)) {
    wx.setStorageSync(ACTIVE_CHARACTER_KEY, "official:xia");
    return "official:xia";
  }
  return stored;
}

export async function deleteAccountData(): Promise<void> {
  const scope = getSessionScope();
  await request("/api/v1/me/data", { method: "DELETE" });
  if (scope !== getSessionScope()) throw new ApiError(0, "stale_session", "账号已切换");
  // Do not erase other accounts' offline copies or legacy files with unknown ownership.
  const cleared = localDiaryStore.clear(scope);
  localMediaStore.pin(scope, localMediaStore.entries(scope).map((item: any) => item.url), false);
  const mediaRemaining = localMediaStore.trim(scope, 0).remaining;
  wx.removeStorageSync(`voling_profile:${scope}`);
  wx.removeStorageSync(`voling_pet_chat:${scope}`);
  let localCleared = cleared && mediaRemaining === 0;
  const recordingKey = `voling_recordings:${scope}`, draftKey = `voonie_diary_draft:${scope}`;
  const recordings = wx.getStorageSync(recordingKey);
  const draft = readDiaryDraft(draftKey);
  const paths = new Set<string>((Array.isArray(recordings) ? recordings : []).map((item: any) => item.path));
  if (draft.audioPath) paths.add(draft.audioPath);
  for (const reference of draft.references || []) if (reference.path) paths.add(reference.path);
  const fs = wx.getFileSystemManager();
  for (const path of paths) {
    if (typeof path !== "string" || !["voice-", "reference-"].some((prefix) => path.startsWith(`${wx.env.USER_DATA_PATH}/${prefix}`)) || path.includes("/../")) continue;
    try { fs.accessSync(path); } catch { continue; }
    try { fs.unlinkSync(path); } catch { localCleared = false; }
  }
  // Remove only scoped draft metadata; unknown/shared legacy media remain untouched.
  const draftPath = `${wx.env.USER_DATA_PATH}/draft-${encodeURIComponent(draftKey).replace(/%/g, "_")}.json`;
  try { fs.accessSync(draftPath); try { fs.unlinkSync(draftPath); } catch { localCleared = false; } } catch {}
  const keys = wx.getStorageInfoSync().keys.filter((key) => key === recordingKey || key === draftKey || key.startsWith(`voonie_diary_edit_draft:${scope}:`));
  for (const key of keys) wx.removeStorageSync(key);
  clearTokens();
  if (!localCleared) throw new ApiError(0, "local_storage_full", "云端账号已注销，但部分本机文件清除失败，请清除本小程序数据");
}

export async function submitFeedback(payload: {
  category: string;
  description: string;
  contact?: string;
  device: Record<string, any>;
  diagnostics?: Record<string, any>;
  screenshot_base64?: string;
  include_related_content?: boolean;
}): Promise<{ id: string; status: string }> {
  return await request("/api/v1/feedback", { method: "POST", data: payload, timeout: 30000 });
}

export function setActiveCharacterId(characterId: string): void {
  if (characterId) wx.setStorageSync(ACTIVE_CHARACTER_KEY, characterId);
  else wx.removeStorageSync(ACTIVE_CHARACTER_KEY);
}

export async function listCharacters(): Promise<CharacterItem[]> {
  const rows = await request<CharacterItem[]>("/api/v1/characters");
  return Array.isArray(rows) ? rows : [];
}

export async function createCharacter(payload: {
  name: string;
  appearance_prompt: string;
  style_preset: CharacterItem["style_preset"];
}): Promise<CharacterItem> {
  return await request<CharacterItem>("/api/v1/characters", { method: "POST", data: payload });
}

export async function deleteCharacter(characterId: string): Promise<void> {
  await request(`/api/v1/characters/${encodeURIComponent(characterId)}`, { method: "DELETE" });
}

export async function deleteCharacterReference(characterId: string, referenceId: string): Promise<void> {
  await request(`/api/v1/characters/${encodeURIComponent(characterId)}/references/${encodeURIComponent(referenceId)}`, { method: "DELETE" });
}

export async function uploadCharacterReference(characterId: string, filePath: string, retry = true): Promise<CharacterReference> {
  const token = getAccessToken();
  const sentRevision = sessionRevision;
  const revision = accountRevision;
  return await new Promise((resolve, reject) => {
    wx.uploadFile({
      url: `${getApiBase()}/api/v1/characters/${encodeURIComponent(characterId)}/references`,
      filePath,
      name: "image_file",
      formData: { kind: "front" },
      header: { Authorization: token ? `Bearer ${token}` : "" },
      success: async (res) => {
        if (revision !== accountRevision) { reject(new ApiError(0, "stale_session", "账号已切换")); return; }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(res.data as string)); }
          catch { reject(new ApiError(res.statusCode, "parse_error", "参考图上传结果解析失败")); }
          return;
        }
        if (res.statusCode === 401 && retry) {
          try {
            const refreshed = await refreshAfter401(sentRevision);
            if (revision !== accountRevision) throw new ApiError(0, "stale_session", "账号已切换");
            if (!refreshed) throw new ApiError(401, "unauthorized", "登录会话已过期，请重新登录");
            resolve(await uploadCharacterReference(characterId, filePath, false));
          } catch (error) { reject(error); }
          return;
        }
        let message = "参考图上传失败，请重试";
        try { message = JSON.parse(res.data as string)?.error?.message || message; } catch {}
        reject(new ApiError(res.statusCode, "reference_upload_failed", message));
      },
      fail: () => reject(new ApiError(0, "network_error", "参考图上传失败，请检查网络")),
    });
  });
}

// ==================== 日记与录音接口 ====================

export interface TranscriptPolishResult {
  original_text: string;
  text: string;
  mode: "basic" | "ai" | "fallback";
  requires_confirmation: boolean;
  changes: Array<{ start: number; end: number; before: string; after: string }>;
  warnings: string[];
}

export function polishTranscript(entryId: string, text: string): Promise<TranscriptPolishResult> {
  return request(`/api/v1/entries/${encodeURIComponent(entryId)}/polish`, {
    method: "POST", data: { text }, timeout: 18000,
  });
}

export function confirmVoiceEntry(entryId: string, text: string): Promise<any> {
  return request(`/api/v1/entries/${encodeURIComponent(entryId)}/confirm`, { method: "POST", data: { text, status: "confirmed" } });
}

// POST /api/v1/entries/voice（multipart）→ EntryResponse
export async function uploadVoiceFile(
  tempFilePath: string,
  localId = ensureIdempotencyKey(),
  metadata: { entryDate: string; timezone: string } = {
    entryDate: nowIsoDate(),
    timezone: localTimezone(),
  },
  retry = true,
  networkAttempt = 0
): Promise<{ transcript: string; entry_id: string }> {
  const apiBase = getApiBase();
  const token = getAccessToken();
  const sentRevision = sessionRevision;
  const revision = accountRevision;
  const started = Date.now();
  let sentMs: number | null = null;
  let serverTiming = "";

  return new Promise((resolve, reject) => {
    let settled = false;
    let uploadTask: WechatMiniprogram.UploadTask;
    const finishResolve = (value: { transcript: string; entry_id: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      resolve(value);
    };
    const finishReject = (error: ApiError | unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      reject(error);
    };
    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      uploadTask.abort();
      finishReject(new ApiError(0, "network_timeout", "语音上传超时，请稍后重试"));
    }, VOICE_UPLOAD_TIMEOUT_MS);

    uploadTask = wx.uploadFile({
      url: `${apiBase}/api/v1/entries/voice`,
      filePath: tempFilePath,
      name: "audio_file",
      formData: {
        local_id: localId,
        entry_date: metadata.entryDate,
        timezone: metadata.timezone,
      },
      header: {
        Authorization: token ? `Bearer ${token}` : "",
        "Idempotency-Key": localId,
      },
      success: async (res) => {
        if (settled) return;
        if (revision !== accountRevision) {
          finishReject(new ApiError(0, "stale_session", "账号已切换"));
          return;
        }
        // Numeric transport diagnostics only: never log audio, text, tokens or IDs.
        const timing = { totalMs: Date.now() - started, sentMs,
          status: res.statusCode, attempt: networkAttempt,
          serverTiming };
        console.info("voling.voice.performance", timing);
        try { wx.setStorageSync("voling_voice_last_timing", timing); } catch (_) {}
        // The upload request has received its terminal HTTP response. Any 401
        // refresh/retry below owns a fresh timeout, so the original timer must
        // not race and reject while that retry is still active.
        clearTimeout(timeoutTimer);
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const data = JSON.parse(res.data as string);
            finishResolve({ transcript: (data && data.redacted_text) || "", entry_id: (data && data.id) || "" });
          } catch (e) {
            finishReject(new ApiError(res.statusCode, "parse_error", "语音上传结果解析失败"));
          }
        } else if (res.statusCode === 401 && retry) {
          let refreshed: boolean;
          try { refreshed = await refreshAfter401(sentRevision); } catch (error) { finishReject(error); return; }
          if (revision !== accountRevision) {
            finishReject(new ApiError(0, "stale_session", "账号已切换"));
            return;
          }
          if (refreshed) {
            try {
              finishResolve(await uploadVoiceFile(tempFilePath, localId, metadata, false, networkAttempt));
            } catch (retryErr) {
              finishReject(retryErr);
            }
          } else {
            if (sentRevision === sessionRevision) clearTokens();
            finishReject(new ApiError(401, "unauthorized", "登录会话已过期，请重新登录"));
          }
        } else if (res.statusCode === 401) {
          if (sentRevision === sessionRevision) clearTokens();
          finishReject(new ApiError(401, "unauthorized", "登录会话已过期，请重新登录"));
        } else {
          let errCode = "upload_failed";
          let errMsg = "语音上传转写失败，请稍后重试";
          try {
            const parsed = JSON.parse(String(res.data || ""));
            errCode = parsed?.error?.code || parsed?.code || errCode;
            errMsg = parsed?.error?.message || parsed?.detail || parsed?.message || errMsg;
          } catch {}
          finishReject(new ApiError(res.statusCode, errCode, errMsg));
        }
      },
      fail: (err) => {
        if (settled) return;
        if (revision !== accountRevision) {
          finishReject(new ApiError(0, "stale_session", "账号已切换"));
          return;
        }
        const rawMessage = err && err.errMsg ? err.errMsg : "unknown";
        const isDomainError = /domain|合法域名|not in domain list/i.test(rawMessage);
        console.warn("Voice upload transport failed", rawMessage);
        if (!isDomainError && networkAttempt < MAX_SAFE_NETWORK_RETRIES) {
          clearTimeout(timeoutTimer);
          setTimeout(async () => {
            try {
              if (revision !== accountRevision) throw new ApiError(0, "stale_session", "账号已切换");
              finishResolve(await uploadVoiceFile(
                tempFilePath,
                localId,
                metadata,
                retry,
                networkAttempt + 1
              ));
            } catch (retryErr) {
              finishReject(retryErr);
            }
          }, retryDelay(networkAttempt));
          return;
        }
        finishReject(new ApiError(
          0,
          isDomainError ? "request_domain_not_configured" : "network_error",
          isDomainError ? "服务器域名尚未生效，请更新小程序版本后重试" : "语音上传失败，请检查网络"
        ));
      },
    });
    uploadTask.onProgressUpdate?.((progress) => {
      if (sentMs === null && progress.progress >= 100) sentMs = Date.now() - started;
    });
    uploadTask.onHeadersReceived?.((result) => {
      serverTiming = (String(result.header["Server-Timing"] || result.header["server-timing"] || "")
        .match(/\b(?:metadata|reserve|asr|review|save);dur=\d+(?:\.\d+)?/g) || []).join(", ").slice(0, 250);
    });
  });
}

// 发送时把来自 record 的 entryId / transcript 落到草稿、并创建 comic job。
// 返回匹配后端的 job_id 语义。
export async function createTextEntry(
  content: string,
  entryDate?: string,
  timezone?: string,
  localId?: string
): Promise<{ id: string; text: string }> {
  const key = localId || ensureIdempotencyKey();
  const res: any = await request("/api/v1/entries/text", {
    method: "POST",
    data: {
      local_id: key,
      text: content,
      entry_date: entryDate || nowIsoDate(),
      timezone: timezone || localTimezone(),
    },
    header: { "Idempotency-Key": key },
  });
  return { id: res.id, text: res.redacted_text || content };
}

export function saveQuickNoteDiary(params: {
  entryId: string;
  text: string;
  entryDate?: string;
  timezone?: string;
}): DiaryItem {
  const scope = getSessionScope();
  const cleanText = String(params.text || "").trim();
  const firstLine = (cleanText.split(/\r?\n/)[0] || cleanText).trim();
  const title = firstLine ? (firstLine.length > 18 ? `${firstLine.slice(0, 18)}…` : firstLine) : "轻量文字记录";
  const createdIso = params.entryDate || nowIsoDate();
  const tz = params.timezone || localTimezone();
  const id = params.entryId.startsWith("note-") ? params.entryId : `note-${params.entryId}`;
  const item: DiaryItem = {
    id,
    entry_id: params.entryId,
    title,
    summary: cleanText.replace(/\s+/g, " ").trim().slice(0, 80),
    mood: "平静",
    full_content: cleanText,
    created_at: createdIso,
    entry_date: createdIso,
    timezone: tz,
    date_label: formatDateLabel(createdIso),
    panels: [],
    tags: ["仅存文字"],
    edit_version: 0,
  };
  if (scope) {
    localDiaryStore.save(scope, item);
  }
  invalidateDiaryCache();
  if (scope) {
    notifyDiaryUpdate(scope, item.id);
  }
  return item;
}

function readBase64(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
    filePath, encoding: "base64",
    success: (result) => resolve(result.data as string),
    fail: reject,
  }));
}

export async function createComicJob(
  entryId: string,
  idempotencyKey = ensureIdempotencyKey(),
  characterId = getActiveCharacterId(),
  reference?: { filePath?: string; type: "subject" | "style" | "scene" | "tone" | "combined"; id?: string; ids?: string[] },
  generation?: {
    stylePreset?: "chibi_manga" | "warm_watercolor" | "anime_cel" | "retro_comic";
    aspectRatio?: "1:1" | "4:3" | "3:4";
    notifyOnComplete?: boolean;
    miniprogramState?: "developer" | "trial" | "formal";
  }
): Promise<{ job_id: string; status: string }> {
  const revision = accountRevision;
  const official = characterId.startsWith("official:")
    ? getOfficialCharacter(characterId)
    : undefined;
  const characterData = official
    ? {
        character: {
          character_name: official.name,
          appearance_prompt: official.appearancePrompt,
          style_preset: official.stylePreset,
        },
        ref_image_b64: reference?.filePath ? undefined : await readBase64(official.avatar.replace(/^\//, "")).catch(() => undefined),
      }
    : (characterId ? { character_id: characterId } : undefined);
  let referenceData: Record<string, string> = {};
  if (reference?.filePath) {
    const info = wx.getFileSystemManager().statSync(reference.filePath) as any;
    if (Number(info?.size || 0) > 5 * 1024 * 1024) {
      throw new ApiError(413, "reference_image_too_large", "参考图不能超过 5MB");
    }
    const labels = { subject: "主体", style: "画风", scene: "场景", tone: "色调", combined: "综合" };
    referenceData = {
      ref_image_b64: await readBase64(reference.filePath),
      custom_style: `参考图用途：${labels[reference.type]}参考。保持日记事实与段落语义，不照搬图片中的文字。`,
    };
  }
  if (revision !== accountRevision) throw new ApiError(0, "stale_session", "账号已切换");
  if (reference?.id) referenceData.reference_id = reference.id;
  const data = Object.assign({}, characterData || {}, referenceData, {
    style_preset_override: generation?.stylePreset,
    aspect_ratio: generation?.aspectRatio || "4:3",
    reference_ids: reference?.ids,
    notify_on_complete: generation?.notifyOnComplete ?? isDiaryReadyNotifyEnabled(),
    miniprogram_state: generation?.miniprogramState ?? resolveMiniProgramState(),
  });
  try {
    return await request<{ job_id: string; status: string }>(
    `/api/v1/entries/${entryId}/comic-jobs`,
    {
      method: "POST",
      data,
      header: { "Idempotency-Key": idempotencyKey },
    }
  );
  } catch (error: any) {
    if (revision !== accountRevision || (error.status && error.status < 500)) throw error;
    const recovered = await findJobByKey(idempotencyKey).catch(() => null);
    if (recovered) return { job_id: recovered.job_id, status: recovered.status };
    throw error;
  }
}

export async function findJobByKey(key: string): Promise<JobStatus | null> {
  try { return await request<JobStatus>(`/api/v1/jobs/by-key/${encodeURIComponent(key)}`); }
  catch (error: any) { if (error.status === 404) return null; throw error; }
}

export async function getJobStatus(jobId: string): Promise<JobStatus> {
  return await request<JobStatus>(`/api/v1/jobs/${jobId}`);
}

export async function retryJob(
  jobId: string,
  options?: { notifyOnComplete?: boolean; miniprogramState?: "developer" | "trial" | "formal" }
): Promise<{ job_id: string }> {
  return await request<{ job_id: string }>(`/api/v1/jobs/${jobId}/retry`, {
    method: "POST",
    data: {
      notify_on_complete: options?.notifyOnComplete ?? isDiaryReadyNotifyEnabled(),
      miniprogram_state: options?.miniprogramState ?? resolveMiniProgramState(),
    },
  });
}

export async function uploadDiaryReference(
  entryId: string,
  filePath: string,
  options: { type: "subject" | "style" | "scene" | "tone" | "combined"; includeInContent: boolean; paragraphAnchor?: string; onProgress?: (percent: number) => void },
  retry = true
): Promise<{ id: string; image_url: string }> {
  const token = getAccessToken();
  const sentRevision = sessionRevision;
  const revision = accountRevision;
  return await new Promise((resolve, reject) => {
    const task = wx.uploadFile({
      url: `${getApiBase()}/api/v1/entries/${encodeURIComponent(entryId)}/references`,
      filePath,
      name: "image_file",
      formData: {
        reference_type: options.type,
        include_in_content: options.includeInContent ? "true" : "false",
        paragraph_anchor: options.paragraphAnchor || "",
      },
      header: { Authorization: token ? `Bearer ${token}` : "" },
      success: async (res) => {
        if (revision !== accountRevision) { reject(new ApiError(0, "stale_session", "账号已切换")); return; }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(res.data as string)); }
          catch { reject(new ApiError(res.statusCode, "parse_error", "参考图上传结果解析失败")); }
          return;
        }
        if (res.statusCode === 401 && retry) {
          try {
            if (await refreshAfter401(sentRevision)) {
              if (revision !== accountRevision) throw new ApiError(0, "stale_session", "账号已切换");
              resolve(await uploadDiaryReference(entryId, filePath, options, false));
              return;
            }
          } catch (error) { reject(error); return; }
        }
        let message = "参考图上传失败，请重试";
        try { message = JSON.parse(res.data as string)?.error?.message || message; } catch {}
        reject(new ApiError(res.statusCode, "diary_reference_upload_failed", message));
      },
      fail: () => reject(new ApiError(0, "network_error", "参考图上传失败，请检查网络")),
    });
    if (task.onProgressUpdate && options.onProgress) task.onProgressUpdate((event) => options.onProgress!(event.progress));
  });
}

export interface JobSubscribeResponse {
  job_id: string;
  subscribed: boolean;
  delivered: boolean;
  reason?: string | null;
}

export async function registerJobSubscribeNotification(
  jobId: string,
  templateId: string,
  miniprogramState: "developer" | "trial" | "formal" = "formal"
): Promise<JobSubscribeResponse> {
  return await request<JobSubscribeResponse>(`/api/v1/jobs/${encodeURIComponent(jobId)}/subscribe`, {
    method: "POST",
    data: {
      template_id: templateId,
      miniprogram_state: miniprogramState,
    },
  });
}

export async function cancelJob(jobId: string): Promise<JobStatus> {
  return await request<JobStatus>(`/api/v1/jobs/${jobId}/cancel`, { method: "POST" });
}

export async function waitForJob(
  jobId: string,
  onProgress?: (status: JobStatus) => void,
  shouldContinue?: () => boolean
): Promise<JobStatus> {
  const deadline = Date.now() + 180000;
  let consecutiveNetworkErrors = 0;
  const maxConsecutiveNetworkErrors = 5;
  const revision = accountRevision;
  let previous: JobStatus | undefined;
  let interval = 1500;

  while (Date.now() < deadline) {
    if (revision !== accountRevision) throw new ApiError(0, "stale_session", "账号已切换");
    // 页面销毁后应静默停止轮询（由调用方通过 shouldContinue 提供终止信号）
    if (shouldContinue && !shouldContinue()) throw new JobCanceledError();

    let status: JobStatus;
    try {
      status = await getJobStatus(jobId);
      consecutiveNetworkErrors = 0;
    } catch (err) {
      // 请求过程中页面可能已被销毁：若已取消则直接静默退出，不抛网络错误
      if (shouldContinue && !shouldContinue()) throw new JobCanceledError();
      const retryable = !(err instanceof ApiError) || err.status === 0 || err.status === 429 || err.status >= 500;
      if (!retryable || revision !== accountRevision) throw err;
      consecutiveNetworkErrors++;
      if (consecutiveNetworkErrors < maxConsecutiveNetworkErrors && Date.now() < deadline) {
        const remainingMs = deadline - Date.now();
        await new Promise((r) => setTimeout(r, Math.min(2000, remainingMs)));
        continue;
      }
      throw err;
    }
    if (shouldContinue && !shouldContinue()) throw new JobCanceledError();

    const changed = !previous || previous.status !== status.status ||
      previous.stage !== status.stage || previous.progress !== status.progress;
    if (changed) onProgress?.(status);
    previous = status;

    if (status.status === "done") return status;
    if (status.status === "failed" || status.status === "cancelled") {
      throw new ApiError(500, "job_failed", status.error || "图文日记生成失败，请稍后重试");
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs > 0) {
      await new Promise((r) => setTimeout(r, Math.min(interval, remainingMs)));
      interval = Math.min(4000, interval + 500);
    }
  }
  throw new ApiError(408, "timeout", "日记生成耗时较长，已在后台为您继续生成，可稍后到书架查看");
}

/** 专用取消错误：表示轮询已随页面销毁而终止，调用方应静默吞掉，不提示失败。 */
export class JobCanceledError extends Error {
  constructor() {
    super("job_polling_cancelled");
    this.name = "JobCanceledError";
  }
}

// /api/v1/diaries → 真实 list[ComicGenerationResponse]，mapDiary 统一为 DiaryItem
export async function listDiaries(force = false): Promise<DiaryItem[]> {
  const scope = getSessionScope();
  if (!scope) throw new ApiError(401, "unauthorized", "请先建立登录会话");
  if (!force && diaryListCache?.scope === scope && diaryListCache.expires > Date.now()) return [...diaryListCache.data];
  const local = localDiaryStore.list(scope) as DiaryItem[] | null;
  if (!force && local !== null) {
    if (Date.now() - (diaryRefreshAt.get(`${scope}:list`) || 0) >= 30000) {
      diarySyncLabels.set(scope, "已显示本机副本，正在同步");
      refreshDiaries(scope).catch(() => { /* A local copy remains usable. */ });
    }
    return local;
  }
  try { return await refreshDiaries(scope); }
  catch (error) {
    if (scope === getSessionScope() && local !== null && recoverableReadError(error)) return local;
    throw error;
  }
}

function refreshDiaries(scope: string): Promise<DiaryItem[]> {
  const version = diaryCacheRevision;
  const key = `${scope}:${version}`;
  if (diaryListPending?.key === key) return diaryListPending.promise;
  diaryRefreshAt.set(`${scope}:list`, Date.now());
  const promise = fetchDiaryList().then((data) => {
    if (scope !== getSessionScope() || version !== diaryCacheRevision) throw new ApiError(0, "stale_session", "页面数据已更新，请重试");
    const saved = localDiaryStore.saveList(scope, data);
    const merged = (localDiaryStore.list(scope) as DiaryItem[] | null) || data;
    diaryListCache = { scope, expires: Date.now() + 30000, data: merged };
    if (saved) reconcileMediaPins(scope);
    diarySyncLabels.set(scope, saved ? "" : "已同步，本机保存失败；请检查可用空间");
    notifyDiaryUpdate(scope);
    return merged;
  }).catch((error) => {
    if (scope === getSessionScope() && version === diaryCacheRevision) {
      diarySyncLabels.set(scope, recoverableReadError(error) ? "当前显示本机副本，联网后同步" : "同步未完成，请检查登录状态");
      notifyDiaryUpdate(scope);
    }
    throw error;
  }).finally(() => { if (diaryListPending?.promise === promise) diaryListPending = null; });
  diaryListPending = { key, promise };
  return promise;
}

async function fetchDiaryList(): Promise<DiaryItem[]> {
  const raw = await request<RawComicDiary[]>("/api/v1/diaries");
  function validated(rows: RawComicDiary[]) {
    const items = rows.map(mapDiary);
    if (items.some(item => typeof item.id !== "string" || !item.id.trim())) {
      throw new ApiError(0, "invalid_diary_list", "日记列表不完整，请稍后重试");
    }
    return items;
  }
  if (Array.isArray(raw)) {
    return validated(raw);
  }
  if (raw && typeof raw === "object") {
    const candidate = (raw as any).diaries || (raw as any).items || (raw as any).data;
    if (Array.isArray(candidate)) {
      return validated(candidate);
    }
  }
  throw new ApiError(0, "invalid_diary_list", "日记列表格式异常，请稍后重试");
}

export async function getDiaryDetail(id: string, force = false): Promise<DiaryItem> {
  const scope = getSessionScope();
  if (!scope) throw new ApiError(401, "unauthorized", "请先建立登录会话");
  const local = localDiaryStore.get(scope, id) as DiaryItem | null;
  if (id.startsWith("note-") && local) {
    if (!force) return local;
    try {
      return await refreshDiaryDetail(id);
    } catch (error) {
      if (scope === getSessionScope() && recoverableReadError(error)) return local;
      throw error;
    }
  }
  if (!force && local) {
    if (Date.now() - (diaryRefreshAt.get(`${scope}:${id}`) || 0) >= 30000) {
      diarySyncLabels.set(scope, "已显示本机副本，正在同步");
      refreshDiaryDetail(id).catch(() => {});
    }
    return local;
  }
  try { return await refreshDiaryDetail(id); }
  catch (error) {
    if (local && scope === getSessionScope() && recoverableReadError(error)) return local;
    throw error;
  }
}

function refreshDiaryDetail(id: string): Promise<DiaryItem> {
  const scope = getSessionScope(), version = diaryCacheRevision;
  const key = `${scope}:${version}:${id}`;
  const pending = diaryDetailPending.get(key);
  if (pending) return pending;
  diaryRefreshAt.set(`${scope}:${id}`, Date.now());
  const promise = request<RawComicDiary>(`/api/v1/diaries/${encodeURIComponent(id)}`).then((raw) => {
    if (scope !== getSessionScope() || version !== diaryCacheRevision) throw new ApiError(0, "stale_session", "页面数据已更新");
    const diary = mapDiary(raw);
    const previous = localDiaryStore.get(scope, id);
    const saved = localDiaryStore.save(scope, diary, false);
    diarySyncLabels.set(scope, saved ? "" : "已同步，本机保存失败；请检查可用空间");
    if (JSON.stringify(previous) !== JSON.stringify(diary)) notifyDiaryUpdate(scope, id);
    return diary;
  }).catch((error) => {
    if (scope === getSessionScope() && version === diaryCacheRevision) {
      if (error.status === 404) {
        invalidateDiaryCache();
        localDiaryStore.remove(scope, id);
        reconcileMediaPins(scope);
      }
      diarySyncLabels.set(scope, recoverableReadError(error) ? "当前显示本机副本，联网后同步" : "同步未完成，请检查登录状态");
      notifyDiaryUpdate(scope, id);
    }
    throw error;
  }).finally(() => { if (diaryDetailPending.get(key) === promise) diaryDetailPending.delete(key); });
  diaryDetailPending.set(key, promise);
  return promise;
}

export async function updateDiary(
  id: string,
  payload: { title: string; content: string; expected_version: number }
): Promise<DiaryItem> {
  const scope = getSessionScope();
  const raw = await request<RawComicDiary>(`/api/v1/diaries/${id}`, { method: "PUT", data: payload });
  if (scope !== getSessionScope()) throw new ApiError(0, "stale_session", "账号已切换");
  invalidateDiaryCache();
  const diary = mapDiary(raw);
  localDiaryStore.save(scope, diary); notifyDiaryUpdate(scope, id);
  return diary;
}

export async function deleteDiary(id: string): Promise<void> {
  const scope = getSessionScope();
  try {
    await request(`/api/v1/diaries/${id}`, { method: "DELETE" });
  } catch (err: any) {
    if (!(id.startsWith("note-") && err?.status === 404)) throw err;
  }
  if (scope !== getSessionScope()) throw new ApiError(0, "stale_session", "账号已切换");
  invalidateDiaryCache();
  const removed = localDiaryStore.remove(scope, id);
  if (removed) reconcileMediaPins(scope);
  notifyDiaryUpdate(scope);
  if (!removed) throw new ApiError(0, "local_storage_full", "云端日记已删除，但本机副本清除失败，请检查本机空间");
}

export async function publishShare(payload: {
  artifact_id: string; caption: string; tags?: string[]; show_location?: boolean;
  hide_date?: boolean; is_public?: boolean;
}): Promise<SharePost> {
  assertCommunityEnabled();
  return await request<SharePost>("/api/v1/shares", { method: "POST", data: payload });
}

function assertCommunityEnabled(): void {
  if (!COMMUNITY_ENABLED) throw new Error("公开社区功能暂未开放");
}

export async function listShares(order: "recommend" | "latest" = "recommend"): Promise<SharePost[]> {
  assertCommunityEnabled();
  return await request<SharePost[]>(`/api/v1/shares?order=${order}`);
}

export async function getPublicShareDetail(postId: string): Promise<PublicShareDetail> {
  assertCommunityEnabled();
  return await request<PublicShareDetail>(`/api/v1/shares/${postId}`);
}

export async function toggleShareReaction(postId: string, kind: "like" | "collect"):
Promise<{ active: boolean; count: number }> {
  assertCommunityEnabled();
  return await request(`/api/v1/shares/${postId}/reactions/${kind}`, { method: "PUT" });
}

export async function updateShareVisibility(postId: string, isPublic: boolean): Promise<SharePost> {
  assertCommunityEnabled();
  return await request<SharePost>(`/api/v1/shares/${postId}`, { method: "PUT", data: { is_public: isPublic } });
}

export async function deleteShare(postId: string): Promise<void> {
  assertCommunityEnabled();
  await request(`/api/v1/shares/${postId}`, { method: "DELETE" });
}

export async function reportShare(postId: string, reason: string, detail?: string): Promise<{ submitted: boolean }> {
  assertCommunityEnabled();
  return await request(`/api/v1/shares/${postId}/reports`, { method: "POST", data: { reason, detail } });
}

// ==================== 陪伴萌宠 ====================

export interface PetChatResult {
  reply: string;
  pet_action?: string;
  referenced_memories?: string[];
}

export async function chatWithPet(
  message: string,
  opts?: { pet_name?: string; pet_type?: string; history?: Array<{ role: string; content: string }> }
): Promise<PetChatResult> {
  return await request<PetChatResult>("/api/v1/pet/chat", {
    method: "POST",
    timeout: 75000,
    data: {
      message,
      pet_name: opts?.pet_name || undefined,
      pet_type: opts?.pet_type || undefined,
      history: opts?.history || undefined,
    },
  });
}

export async function getPetStatus(petName = "Vonnie"): Promise<{ greeting: string; status: string }> {
  try {
    const res = await request<{ greeting?: string; status?: string }>(`/api/v1/pet/status?pet_name=${encodeURIComponent(petName)}`);
    return {
      greeting: (res && res.greeting) || "今天过得怎么样？慢慢说，我在听。",
      status: (res && res.status) || "ready",
    };
  } catch (err) {
    console.warn("getPetStatus fallback:", err);
    return {
      greeting: "今天过得怎么样？慢慢说，我在听。",
      status: "ready",
    };
  }
}

export async function getPetMemories(query?: string): Promise<any[]> {
  try {
    const res = await request(`/api/v1/pet/memories${query ? `?query=${encodeURIComponent(query)}` : ""}`);
    if (Array.isArray(res)) {
      return res;
    }
    if (res && typeof res === "object") {
      const candidate = (res as any).memories || (res as any).items || (res as any).data;
      if (Array.isArray(candidate)) {
        return candidate;
      }
    }
    return [];
  } catch (err) {
    console.warn("getPetMemories fallback to empty array:", err);
    return [];
  }
}

export async function getCompanionGrowth(): Promise<CompanionGrowth | null> {
  try {
    return await request<CompanionGrowth>("/api/v1/pet/companion-growth");
  } catch (err) {
    console.warn("getCompanionGrowth fallback:", err);
    try {
      const diaries = await listDiaries();
      return buildLocalCompanionGrowth(diaries);
    } catch {
      return buildLocalCompanionGrowth([]);
    }
  }
}

export async function getWeeklyLetter(days = 7): Promise<WeeklyLetter | null> {
  try {
    return await request<WeeklyLetter>(`/api/v1/pet/weekly-letter?days=${encodeURIComponent(String(days))}`);
  } catch (err) {
    console.warn("getWeeklyLetter fallback:", err);
    try {
      const diaries = await listDiaries();
      return buildLocalWeeklyLetter(diaries, days);
    } catch {
      return buildLocalWeeklyLetter([], days);
    }
  }
}

// 契约适配层已抽离至 ./apiAdapter.ts

// ==================== 统一网络请求包装 ====================

const MAX_SAFE_NETWORK_RETRIES = 2;

function isReplaySafe(method: string, headers: Record<string, string>): boolean {
  return method === "GET" || Boolean(headers["Idempotency-Key"]);
}

function retryDelay(attempt: number): number {
  return 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 180);
}

function request<T = any>(path: string, options: Parameters<typeof requestAttempt>[1] = {}): Promise<T> {
  // Only share overlapping reads. Include origin, credentials and session
  // revision; completed responses are not cached here.
  if ((options.method || "GET") !== "GET") return requestAttempt<T>(path, options);
  const key = JSON.stringify([getApiBase(), accountRevision, getAccessToken(), path, options]);
  const pending = readRequests.get(key);
  if (pending) return pending;
  const promise = requestAttempt<T>(path, options).finally(() => {
    if (readRequests.get(key) === promise) readRequests.delete(key);
  });
  readRequests.set(key, promise);
  return promise;
}

async function requestAttempt<T = any>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    data?: any;
    header?: Record<string, string>;
    timeout?: number;
  } = {},
  retry = true,
  networkRetry = true,
  networkAttempt = 0
): Promise<T> {
  const url = `${getApiBase()}${path}`;
  const revision = accountRevision;
  const started = Date.now();
  const token = getAccessToken();
  const sentRevision = sessionRevision;
  const deviceId = getDeviceId();

  const headers: Record<string, string> = Object.assign({
    "Content-Type": "application/json",
    "X-Device-Id": deviceId,
  }, options.header || {});
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const method = options.method || "GET";
  const canRetryNetwork = networkRetry && isReplaySafe(method, headers);

  return new Promise<T>((resolve, reject) => {
    wx.request({
      url,
      method,
      data: options.data,
      header: headers,
      timeout: options.timeout ?? 25000,
      success: async (res) => {
        if (revision !== accountRevision) { reject(new ApiError(0, "stale_session", "账号已切换")); return; }
        console.info("voling.performance", { stage: "request", ms: Date.now() - started, status: res.statusCode });
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data as T);
        } else if (
          canRetryNetwork &&
          networkAttempt < MAX_SAFE_NETWORK_RETRIES &&
          [502, 503, 504].includes(res.statusCode)
        ) {
          // 移动网络切换时网关可能短暂不可用。只自动重试 GET 或带
          // Idempotency-Key 的安全写入，避免发布等非幂等请求被重复提交。
          setTimeout(async () => {
            try {
              if (revision !== accountRevision) throw new ApiError(0, "stale_session", "账号已切换");
              resolve(await requestAttempt<T>(path, options, retry, true, networkAttempt + 1));
            } catch (retryErr) {
              reject(retryErr);
            }
          }, retryDelay(networkAttempt));
        } else if (res.statusCode === 401 && retry) {
          let refreshed: boolean;
          try { refreshed = await refreshAfter401(sentRevision); } catch (error) { reject(error); return; }
          if (revision !== accountRevision) { reject(new ApiError(0, "stale_session", "账号已切换")); return; }
          if (refreshed) {
            try {
              const retryRes = await requestAttempt<T>(path, options, false, networkRetry, networkAttempt);
              resolve(retryRes);
            } catch (retryErr) {
              reject(retryErr);
            }
          } else {
            if (sentRevision === sessionRevision) clearTokens();
            reject(new ApiError(401, "unauthorized", "登录会话已过期，请重新登录"));
          }
        } else {
          if (res.statusCode === 401 && sentRevision !== sessionRevision) {
            reject(new ApiError(0, "stale_session", "登录凭证已更新"));
            return;
          }
          const body: any = res.data || {};
          const backendError = body.error || {};
          const detail = body.detail || backendError.message;
          const msg =
            (typeof detail === "string" && detail) ||
            (Array.isArray(detail) && detail.map((d: any) => d.msg).join("; ")) ||
            body.message || backendError.message ||
            "请求失败，请稍后重试";
          reject(new ApiError(res.statusCode, body.code || backendError.code || "error", msg));
        }
      },
      fail: (err) => {
        if (revision !== accountRevision) { reject(new ApiError(0, "stale_session", "账号已切换")); return; }
        const rawMessage = err.errMsg || "";
        const isDomainError = /domain|合法域名|not in domain list/i.test(rawMessage);
        if (
          canRetryNetwork &&
          !isDomainError &&
          networkAttempt < MAX_SAFE_NETWORK_RETRIES
        ) {
          setTimeout(async () => {
            try {
              if (revision !== accountRevision) throw new ApiError(0, "stale_session", "账号已切换");
              resolve(await requestAttempt<T>(path, options, retry, true, networkAttempt + 1));
            } catch (retryErr) {
              reject(retryErr);
            }
          }, retryDelay(networkAttempt));
          return;
        }
        reject(new ApiError(
          0,
          isDomainError ? "request_domain_not_configured" : "network_error",
          isDomainError ? "服务器域名尚未生效，请更新小程序版本后重试" : "网络连接异常，请检查网络后重试"
        ));
      },
    });
  });
}
