// pages/record/index.ts
import { recorderInstance } from "../../utils/recorder";
import {
  uploadVoiceFile,
  polishTranscript,
  confirmVoiceEntry,
  createTextEntry,
  saveQuickNoteDiary,
  createComicJob,
  uploadDiaryReference,
  diaryDraftKey,
  ensureIdempotencyKey,
  localTimezone,
  nowIsoDate,
  getCurrentUser,
  getActiveCharacterId,
  findJobByKey,
  invalidateDiaryCache,
  registerLocalRecording,
  getSessionScope,
} from "../../utils/api";
import { getNavInfo } from "../../utils/nav";
import { ensurePrivacyAuthorized } from "../../utils/privacy";
import { writeTextDraft, readDiaryDraft, removeDiaryDraft, writeDiaryDraft } from "../../utils/draftStorage";
import { paragraphizeTranscript } from "../../utils/transcriptLayout";
import { createPool } from "../../utils/asyncPool";
import { normalizeReferences, paragraphAnchor } from "../../utils/referenceDraft";
import { enableHomeShareMenu, homeShareHandlers } from "../../utils/homeShare";
import { isDiaryReadyNotifyEnabled, requestDiaryReadySubscribe, resolveMiniProgramState } from "../../utils/subscribe";

const INSPIRATIONS = [
  "今天发生了一些让我高兴的事……",
  "下班路上的晚霞特别温柔……",
  "今天和朋友吃了好吃的晚餐……",
  "虽然有点累，但坚持完成了一项挑战……",
];

const { parseHandoff } = require("../../utils/agent-handoff");

const initNav = (() => {
  try {
    return getNavInfo();
  } catch {
    return { statusBarHeight: 20, navBarHeight: 44, navRightPadding: 96 };
  }
})();

const DEFAULT_STYLE_STORAGE_KEY = "voling_default_style_preset";
const RECOVERY_DRAFTS_PREFIX = "voling_agent_recovery_drafts:";
const LEGACY_RECOVERY_DRAFT_KEY = "voling_pending_agent_recovery_draft";
const RECOVERY_DRAFT_TTL_MS = 15 * 60 * 1000;
const SAFE_ENTRY_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const ALLOWED_ASPECT_RATIOS = ["4:3", "1:1", "3:4"] as const;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && ISO_TIMESTAMP_RE.test(value) && !Number.isNaN(Date.parse(value));
}

function isValidIanaTimezone(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length >= 128) return false;
  if (value === "UTC") return true;
  const segments = value.split("/");
  return segments.length >= 2 && segments.every((seg) => seg !== "." && seg !== ".." && /^[A-Za-z0-9._+-]+$/.test(seg));
}

type ScopedRecoveryDraft = {
  scope: string;
  date?: string;
  text?: string;
  imagePath?: string;
  entryId?: string;
  localId?: string;
  entryDate?: string;
  timezone?: string;
  comicIdempotencyKey?: string;
  comicRequestSnapshot?: string;
  stylePreset?: "chibi_manga" | "warm_watercolor" | "anime_cel" | "retro_comic";
  aspectRatio?: "4:3" | "1:1" | "3:4";
  uploadedReferenceId?: string;
};

function peekScopedRecoveryDraft(draftId: string): (ScopedRecoveryDraft & { rawRecord?: Record<string, any> }) | null {
  try { wx.removeStorageSync(LEGACY_RECOVERY_DRAFT_KEY); } catch {}
  const scope = getSessionScope();
  if (!scope || !draftId) return null;
  const key = `${RECOVERY_DRAFTS_PREFIX}${scope}`;
  try {
    const rawMap = wx.getStorageSync(key);
    if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return null;
    const record = (rawMap as Record<string, any>)[draftId];
    const now = Date.now();
    if (
      !record ||
      typeof record !== "object" ||
      record.ownerScope !== scope ||
      record.draftId !== draftId ||
      record.consumed === true ||
      now - Number(record.updatedAt || 0) > RECOVERY_DRAFT_TTL_MS
    ) {
      return null;
    }
    const recoveredQuery: Record<string, string> = { fromAgent: "1" };
    if (typeof record.date === "string" && record.date) recoveredQuery.date = record.date;
    if (typeof record.text === "string" && record.text.trim()) recoveredQuery.text = record.text;
    if (typeof record.imagePath === "string" && record.imagePath.trim()) recoveredQuery.imagePath = record.imagePath;
    const validated = parseHandoff({ path: "/pages/record/index", query: recoveredQuery });
    if (!validated) return null;
    const entryId = typeof record.entryId === "string" && SAFE_ENTRY_ID_RE.test(record.entryId) ? record.entryId : "";
    const localId = typeof record.localId === "string" && SAFE_ENTRY_ID_RE.test(record.localId) ? record.localId : "";
    const entryDate = isValidIsoTimestamp(record.entryDate) ? record.entryDate : "";
    const timezone = isValidIanaTimezone(record.timezone) ? record.timezone : "";
    const comicIdempotencyKey = typeof record.comicIdempotencyKey === "string" && SAFE_ENTRY_ID_RE.test(record.comicIdempotencyKey) ? record.comicIdempotencyKey : "";
    const uploadedReferenceId = typeof record.uploadedReferenceId === "string" && SAFE_ENTRY_ID_RE.test(record.uploadedReferenceId) ? record.uploadedReferenceId : "";
    const stylePreset = typeof record.stylePreset === "string" && record.stylePreset in STYLE_LABEL_MAP
      ? (record.stylePreset as "chibi_manga" | "warm_watercolor" | "anime_cel" | "retro_comic")
      : undefined;
    const aspectRatio = typeof record.aspectRatio === "string" && (ALLOWED_ASPECT_RATIOS as readonly string[]).includes(record.aspectRatio)
      ? (record.aspectRatio as "4:3" | "1:1" | "3:4")
      : undefined;
    const comicRequestSnapshot = typeof record.comicRequestSnapshot === "string" && record.comicRequestSnapshot.length <= 4000
      ? record.comicRequestSnapshot
      : "";
    return {
      scope,
      date: validated.date,
      text: validated.text,
      imagePath: validated.imagePath,
      entryId,
      localId,
      entryDate,
      timezone,
      comicIdempotencyKey,
      comicRequestSnapshot,
      stylePreset,
      aspectRatio,
      uploadedReferenceId,
      rawRecord: { ...record },
    };
  } catch {
    return null;
  }
}

function restoreScopedRecoveryRecord(draftId: string, expectedScope: string, record: Record<string, any>): void {
  if (!draftId || !expectedScope || getSessionScope() !== expectedScope) return;
  const key = `${RECOVERY_DRAFTS_PREFIX}${expectedScope}`;
  try {
    const rawMap = wx.getStorageSync(key);
    const map: Record<string, any> = rawMap && typeof rawMap === "object" && !Array.isArray(rawMap) ? { ...rawMap } : {};
    map[draftId] = { ...record, draftId, ownerScope: expectedScope, consumed: false, updatedAt: Date.now() };
    wx.setStorageSync(key, map);
  } catch {}
}

function deleteScopedRecoveryDraft(draftId: string, expectedScope: string): void {
  if (!draftId || !expectedScope || getSessionScope() !== expectedScope) return;
  const key = `${RECOVERY_DRAFTS_PREFIX}${expectedScope}`;
  try {
    const rawMap = wx.getStorageSync(key);
    if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return;
    const map: Record<string, any> = { ...rawMap };
    delete map[draftId];
    const now = Date.now();
    for (const [k, v] of Object.entries(map)) {
      if (
        !v ||
        typeof v !== "object" ||
        (v as any).consumed === true ||
        (v as any).ownerScope !== expectedScope ||
        now - Number((v as any).updatedAt || 0) > RECOVERY_DRAFT_TTL_MS
      ) {
        delete map[k];
      }
    }
    if (Object.keys(map).length > 0) wx.setStorageSync(key, map);
    else wx.removeStorageSync(key);
  } catch {}
}
const STYLE_LABEL_MAP: Record<"chibi_manga" | "warm_watercolor" | "anime_cel" | "retro_comic", string> = {
  chibi_manga: "软萌 Q 版",
  warm_watercolor: "治愈水彩",
  anime_cel: "日系手绘",
  retro_comic: "复古手帐",
};

function readDefaultStylePreset(): "chibi_manga" | "warm_watercolor" | "anime_cel" | "retro_comic" {
  try {
    const stored = wx.getStorageSync(DEFAULT_STYLE_STORAGE_KEY);
    if (typeof stored === "string" && stored in STYLE_LABEL_MAP) {
      return stored as "chibi_manga" | "warm_watercolor" | "anime_cel" | "retro_comic";
    }
  } catch {}
  return "warm_watercolor";
}

Page({
  ...homeShareHandlers,
  data: {
    statusBarHeight: initNav.statusBarHeight,
    navBarHeight: initNav.navBarHeight,
    navRightPadding: initNav.navRightPadding,
    isRecording: false,
    isPaused: false,
    isStarting: false,
    durationText: "00:00",
    currentInspiration: INSPIRATIONS[0],
    inspirationIdx: 0,
    tempAudioPath: "",
    draftLocalId: "",
    isUploading: false,
    uploadFailed: false,
    draftText: "",
    rawTranscript: "",
    proposedText: "",
    polishStatus: "idle",
    polishMessage: "",
    polishChanges: [] as Array<{ before: string; after: string }>,
    showOriginal: false,
    transcribedEntryId: "",
    textSubmitting: false,
    quickSaving: false,
    draftStorageFailed: false,
    trialLimitReached: false,
    references: [] as Array<{ key: string; path: string; id: string; entryId: string; type: "subject" | "style" | "scene" | "tone" | "combined"; typeLabel: string; includeInContent: boolean; progress: number; status: string; missing: boolean }>,
    choosingReference: false,
    stylePreset: "warm_watercolor" as "chibi_manga" | "warm_watercolor" | "anime_cel" | "retro_comic",
    styleLabel: "治愈水彩",
    aspectRatio: "4:3" as "1:1" | "4:3" | "3:4",
    targetEntryDate: "",
    targetEntryTime: "",
    showAgentDraftNotice: false,
    waveAmps: [18, 30, 22, 40, 26, 34, 20],
  },

  waveTimer: 0 as any,
  discardNextStop: false,
  pageActive: false,
  deferUpload: false,
  pendingDraftPrompted: false,
  missingReferencePrompted: false,
  polishRequestId: 0,
  editRevision: 0,
  proposalRevision: -1,
  proposalKey: "",
  proposalSource: "",
  draftOwnerKey: "",
  initialLoadHandled: false,
  trialRefreshTimer: null as ReturnType<typeof setTimeout> | null,
  fromAgentEntry: false,
  stashedLocalDraft: null as null | {
    ownerKey: string;
    savedDraft: Record<string, any>;
    text: string;
    rawTranscript: string;
    targetEntryDate: string;
    targetEntryTime: string;
    stylePreset: "chibi_manga" | "warm_watercolor" | "anime_cel" | "retro_comic";
    styleLabel: string;
    aspectRatio: "1:1" | "4:3" | "3:4";
    references: any[];
    agentDraftId: string;
    agentScope: string;
    agentRecoveryRecord: Record<string, any> | null;
  },

  agentDraftQuery: null as any,
  onLoad(query: Record<string, string | undefined> = {}) {
    this.fromAgentEntry = query?.fromAgent === "1";
    this.agentDraftQuery = parseHandoff({path: "/pages/record/index", query});
    enableHomeShareMenu();
    this.pageActive = true;
    const nav = getNavInfo();
    const targetEntryDate = wx.getStorageSync("voling_record_date") || "";
    wx.removeStorageSync("voling_record_date");
    const defaultStyle = readDefaultStylePreset();
    const cachedUser = getApp<any>()?.globalData?.currentUser;
    const navPatch: Record<string, any> = {
      targetEntryDate,
      stylePreset: defaultStyle,
      styleLabel: STYLE_LABEL_MAP[defaultStyle],
      trialLimitReached: Boolean(cachedUser && !cachedUser.wechat_bound && cachedUser.guest_generations_remaining === 0),
    };
    if (this.data.statusBarHeight !== nav.statusBarHeight) navPatch.statusBarHeight = nav.statusBarHeight;
    if (this.data.navBarHeight !== nav.navBarHeight) navPatch.navBarHeight = nav.navBarHeight;
    if (this.data.navRightPadding !== nav.navRightPadding) navPatch.navRightPadding = nav.navRightPadding;
    this.setData(navPatch);

    this.setupRecorder();
    this.restoreAudioDraft();
    this.initialLoadHandled = true;
  },

  onHide() {
    if (this.trialRefreshTimer !== null) {
      clearTimeout(this.trialRefreshTimer);
      this.trialRefreshTimer = null;
    }
    this.flushTextDraft();
    if (this.data.isStarting) {
      recorderInstance.stop();
      this.setData({ isStarting: false });
    }
    if (this.data.isRecording && !this.data.isPaused) {
      recorderInstance.pause();
    }
  },

  onShow() {
    this.pageActive = true;
    if (this.initialLoadHandled && this.draftOwnerKey === diaryDraftKey()) {
      this.initialLoadHandled = false;
    } else {
      this.restoreAudioDraft();
    }
    if (this.trialRefreshTimer !== null) clearTimeout(this.trialRefreshTimer);
    this.trialRefreshTimer = setTimeout(() => {
      this.trialRefreshTimer = null;
      if (this.pageActive) this.refreshTrialState();
    }, 200);
    this.offerPendingGuestDraft();
    this.consumeAgentHandoff();
  },

  onReady() { this.consumeAgentHandoff(); },

  consumeAgentHandoff() {
    const state = getApp<any>().globalData.agentHandoffState;
    const id = typeof this.getPageId === "function" ? this.getPageId() : undefined;
    const rawTarget = state?.take(id, "pages/record/index") || this.agentDraftQuery;
    this.agentDraftQuery = null;
    if (!rawTarget) return;
    let target = rawTarget;
    const recovered = rawTarget.draftId ? peekScopedRecoveryDraft(rawTarget.draftId) : null;
    if (rawTarget.draftId && !recovered) return;
    if (recovered) {
      target = {
        ...rawTarget,
        date: recovered.date || rawTarget.date,
        text: recovered.text !== undefined ? recovered.text : rawTarget.text,
        imagePath: recovered.imagePath || rawTarget.imagePath,
      };
    }
    const owner = diaryDraftKey();
    if (this.draftOwnerKey && this.draftOwnerKey !== owner) this.restoreAudioDraft();
    if (this.data.isRecording || this.data.isUploading || this.data.textSubmitting) return;
    const apply = () => {
      if (owner !== diaryDraftKey() || this.data.isRecording || this.data.isUploading || this.data.textSubmitting) return;
      if (recovered && recovered.scope !== getSessionScope()) return;
      if (target.date || target.text !== undefined) this.setData({ targetEntryDate: target.date || "", targetEntryTime: target.time || "" });
      if (recovered?.stylePreset) {
        this.setData({ stylePreset: recovered.stylePreset, styleLabel: STYLE_LABEL_MAP[recovered.stylePreset] });
      }
      if (recovered?.aspectRatio) {
        this.setData({ aspectRatio: recovered.aspectRatio });
      }
      let persisted = true;
      if (target.text !== undefined) {
        this.onDraftTextInput({detail:{value:target.text}} as WechatMiniprogram.Input);
        // 新原文不能复用上一条记录的 entryId、时间或生成幂等键。
        this.setData({ transcribedEntryId: "", rawTranscript: "" });
        persisted = this.flushTextDraft(false, {});
        if (persisted && recovered && (recovered.entryId || recovered.localId || recovered.entryDate || recovered.timezone || recovered.comicIdempotencyKey || recovered.comicRequestSnapshot || recovered.stylePreset || recovered.aspectRatio)) {
          const existingDraft = readDiaryDraft(owner);
          const trimmedText = String(target.text).trim();
          persisted = writeDiaryDraft(owner, Object.assign({}, existingDraft, {
            text: target.text,
            ...(recovered.entryId ? { entryId: recovered.entryId, entryText: trimmedText } : {}),
            ...(recovered.localId ? { localId: recovered.localId, pendingText: trimmedText } : {}),
            ...(recovered.entryDate ? { entryDate: recovered.entryDate } : {}),
            ...(recovered.timezone ? { timezone: recovered.timezone } : {}),
            ...(recovered.comicIdempotencyKey ? { comicIdempotencyKey: recovered.comicIdempotencyKey } : {}),
            ...(recovered.comicRequestSnapshot ? { comicRequestSnapshot: recovered.comicRequestSnapshot } : {}),
            ...(recovered.stylePreset ? { stylePreset: recovered.stylePreset } : {}),
            ...(recovered.aspectRatio ? { aspectRatio: recovered.aspectRatio } : {}),
            status: "text-draft",
            updatedAt: Date.now(),
          }));
          if (!persisted && !this.data.draftStorageFailed) {
            this.setData({ draftStorageFailed: true });
            wx.showToast({ title: "草稿保存失败，请勿退出并检查存储空间", icon: "none" });
          } else if (persisted && this.data.draftStorageFailed) {
            this.setData({ draftStorageFailed: false });
          }
        }
      }
      if (target.imagePath && this.data.references.length < 3 && !this.data.references.some((item: any) => item.path === target.imagePath)) {
        const refKey = ensureIdempotencyKey();
        const preUploaded = Boolean(recovered?.uploadedReferenceId && recovered?.entryId);
        this.persistReference(target.imagePath, refKey).then((savedPath) => {
          if (owner !== diaryDraftKey() || !this.pageActive || this.data.references.length >= 3) return;
          const next = this.data.references.concat([{
            key: refKey,
            path: savedPath,
            id: preUploaded ? (recovered?.uploadedReferenceId || "") : "",
            entryId: preUploaded ? (recovered?.entryId || "") : "",
            type: "combined" as const,
            typeLabel: "综合参考",
            includeInContent: true,
            progress: preUploaded ? 100 : 0,
            status: preUploaded ? "uploaded" : "ready",
            missing: false,
          }]);
          this.saveReferences(next);
        }).catch(() => {});
      }
      if (persisted && rawTarget.draftId && recovered) {
        deleteScopedRecoveryDraft(rawTarget.draftId, recovered.scope);
      }
    };
    const hadExistingDraft = Boolean(this.data.draftText || this.data.tempAudioPath || this.data.references.length);
    if (target.text !== undefined && hadExistingDraft) {
      this.stashedLocalDraft = {
        ownerKey: owner,
        savedDraft: readDiaryDraft(owner),
        text: this.data.draftText,
        rawTranscript: this.data.rawTranscript,
        targetEntryDate: this.data.targetEntryDate,
        targetEntryTime: this.data.targetEntryTime,
        stylePreset: this.data.stylePreset,
        styleLabel: this.data.styleLabel,
        aspectRatio: this.data.aspectRatio,
        references: [...this.data.references],
        agentDraftId: rawTarget.draftId || "",
        agentScope: recovered?.scope || "",
        agentRecoveryRecord: recovered?.rawRecord ? { ...recovered.rawRecord } : null,
      };
      apply();
      this.setData({ showAgentDraftNotice: true });
    } else {
      apply();
    }
  },

  onRestoreStashedDraft() {
    const stashed = this.stashedLocalDraft;
    this.stashedLocalDraft = null;
    this.setData({ showAgentDraftNotice: false });
    if (!stashed) return;
    if (stashed.ownerKey !== diaryDraftKey() || (this.draftOwnerKey && this.draftOwnerKey !== stashed.ownerKey)) {
      this.restoreAudioDraft();
      return;
    }
    if (stashed.agentDraftId && stashed.agentScope && stashed.agentRecoveryRecord) {
      restoreScopedRecoveryRecord(stashed.agentDraftId, stashed.agentScope, stashed.agentRecoveryRecord);
    }
    this.setData({
      targetEntryDate: stashed.targetEntryDate,
      targetEntryTime: stashed.targetEntryTime,
      stylePreset: stashed.stylePreset,
      styleLabel: stashed.styleLabel,
      aspectRatio: stashed.aspectRatio,
      references: stashed.references,
      rawTranscript: stashed.rawTranscript,
    });
    this.onDraftTextInput({ detail: { value: stashed.text } } as WechatMiniprogram.Input);
    this.setData({ transcribedEntryId: stashed.savedDraft.entryId || "" });
    this.flushTextDraft(false, stashed.savedDraft);
    this.saveReferences(stashed.references);
    wx.showToast({ title: "已恢复原草稿", icon: "success" });
  },

  onDismissAgentDraftNotice() {
    this.stashedLocalDraft = null;
    this.setData({ showAgentDraftNotice: false });
  },

  offerPendingGuestDraft() {
    if (this.fromAgentEntry) return;
    const userId = getApp<any>()?.globalData?.currentUser?.id;
    if (!userId || this.pendingDraftPrompted) return;
    const pendingKey = `voonie_pending_guest_draft:${userId}`;
    const pending = wx.getStorageSync(pendingKey);
    if (!pending) return;
    this.pendingDraftPrompted = true;
    wx.showModal({
      title: "恢复游客草稿",
      content: "当前账号也有未完成草稿。是否改为继续编辑游客草稿？原账号草稿会保留在本机。",
      confirmText: "恢复游客草稿",
      cancelText: "保留当前草稿",
      confirmColor: "#E8A74C",
      success: (result) => {
        if (!result.confirm) return;
        const currentKey = diaryDraftKey();
        const currentDraft = wx.getStorageSync(currentKey);
        if (currentDraft) wx.setStorageSync(`voonie_saved_account_draft:${userId}`, currentDraft);
        wx.setStorageSync(currentKey, pending);
        wx.removeStorageSync(pendingKey);
        this.restoreAudioDraft();
      },
    });
  },

  async refreshTrialState() {
    try {
      const user = await getCurrentUser();
      this.setData({ trialLimitReached: Boolean(user && !user.wechat_bound && user.guest_generations_remaining === 0) });
    } catch (_) {
      // The server checks the limit again when a generation job is submitted.
    }
  },

  onUnload() {
    this.stashedLocalDraft = null;
    if (this.trialRefreshTimer !== null) {
      clearTimeout(this.trialRefreshTimer);
      this.trialRefreshTimer = null;
    }
    this.flushTextDraft();
    this.pageActive = false;
    this.polishRequestId++;
    this.stopWave();
    if (this.data.isRecording || this.data.isStarting) {
      this.deferUpload = true;
      recorderInstance.stop();
    }
  },

  setupRecorder() {
    recorderInstance.setCallbacks({
      onStart: () => {
        if (!this.pageActive) {
          this.discardNextStop = true;
          recorderInstance.stop();
          return;
        }
        this.setData({ isRecording: true, isPaused: false, isStarting: false });
        this.startWave();
      },
      onPause: () => {
        if (!this.pageActive) return;
        this.setData({ isPaused: true });
        this.stopWave();
      },
      onResume: () => {
        if (!this.pageActive) return;
        this.setData({ isPaused: false });
        this.startWave();
      },
      onStop: (res) => {
        const shouldDiscard = this.discardNextStop;
        this.discardNextStop = false;
        this.stopWave();
        if (shouldDiscard) {
          if (this.pageActive) {
            this.setData({ isRecording: false, isPaused: false, isStarting: false, tempAudioPath: "", durationText: "00:00" });
          }
          return;
        }
        const localId = this.data.draftLocalId || ensureIdempotencyKey();
        const deferUpload = this.deferUpload;
        this.deferUpload = false;
        if (!deferUpload && typeof res?.duration === "number" && res.duration > 0 && res.duration < 1500) {
          try { wx.getFileSystemManager().unlinkSync(res.tempFilePath); } catch {}
          if (this.pageActive) {
            this.setData({ isRecording: false, isPaused: false, isStarting: false, tempAudioPath: "", draftLocalId: "", durationText: "00:00", uploadFailed: false });
          }
          wx.showToast({ title: "录音时长过短，已自动取消", icon: "none" });
          return;
        }
        this.persistAudioDraft(res.tempFilePath, localId, res.duration).then((savedPath) => {
          if (!this.pageActive) return;
          this.setData({
            isRecording: false,
            isPaused: false,
            isStarting: false,
            tempAudioPath: savedPath,
            draftLocalId: localId,
            uploadFailed: deferUpload,
          });
          if (deferUpload) return;
          this.handleRecordFinished(savedPath, localId);
        }).catch((error) => {
          console.error("Save audio draft failed:", error);
          if (!this.pageActive) return;
          this.setData({ isRecording: false, isPaused: false, isStarting: false, uploadFailed: true });
          wx.showToast({ title: "录音保存失败，请重新录制", icon: "none" });
        });
      },
      onError: (err) => {
        console.error("Record error:", err);
        this.discardNextStop = false;
        this.stopWave();
        if (!this.pageActive) return;
        wx.showToast({
          title: "录音发生中断，请稍后重试",
          icon: "none",
        });
        this.setData({ isRecording: false, isPaused: false, isStarting: false });
      },
      onFrameRecord: (res) => {
        if (!this.pageActive) return;
        // 收到真实音频帧 → 以 PCM 音量驱动波形（不再纯随机）
        this.applyVolume(res.frameBuffer);
      },
    });
  },

  // 从 frameBuffer（PCM Int16，16KHz mono）粗算 RMS 音量并映射到柱高
  applyVolume(frameBuffer: ArrayBuffer) {
    if (!this.data.isRecording || this.data.isPaused) return;
    const now = Date.now();
    this.lastRealFrameAt = now;
    // P3-4: 节流——至少 110ms 才 setData 一次，降低 ~30 帧/秒的渲染压力
    if (now - (this._lastWaveSetDataAt || 0) < 110) return;
    this._lastWaveSetDataAt = now;
    let sum = 0;
    const samples = new Int16Array(frameBuffer);
    const len = samples.length;
    if (!len) return;
    for (let i = 0; i < len; i++) {
      sum += samples[i] * samples[i];
    }
    const rms = Math.sqrt(sum / len);
    const pct = Math.min(1, rms / 16000); // 16bit 满量程下轻微噪声即数百，动态压缩到柱高
    const amp = 8 + Math.round(pct * 62);
    const jitter = Math.round((Math.random() - 0.5) * 8);
    const next = this.data.waveAmps.map(() =>
      Math.max(6, Math.min(70, amp + jitter))
    );
    this.setData({ waveAmps: next });
  },

  async startRecording() {
    this.flushTextDraft();
    if (!this.pageActive || this.data.isRecording || this.data.isStarting) return;
    this.polishRequestId++;
    this.discardNextStop = false;
    this.setData({
      polishStatus: "idle",
      proposedText: "",
      polishChanges: [],
      polishMessage: "",
      isStarting: true,
      uploadFailed: false,
      draftLocalId: ensureIdempotencyKey(),
    });
    try {
      await recorderInstance.start();
    } catch (err: any) {
      if (!this.pageActive) return;
      this.setData({ isStarting: false });
      if (err.message === "permission_denied") {
        wx.showModal({
          title: "需要麦克风权限",
          content: "Voonie 需要使用您的麦克风来记录温馨语音，请在设置中开启麦克风权限。",
          confirmText: "去开启",
          confirmColor: "#D9845B",
          success: (res) => {
            if (res.confirm) {
              wx.openSetting();
            } else {
              wx.navigateBack();
            }
          },
        });
      } else {
        wx.showToast({ title: "暂时无法开始录音，请重试", icon: "none" });
      }
    }
  },

  // AAC 不提供 PCM 帧时仅显示稳定的“正在录音”活动节奏，不宣称代表真实音量。
  lastRealFrameAt: 0 as any,
  _lastWaveSetDataAt: 0 as any,
  startWave() {
    this.stopWave();
    this.lastRealFrameAt = Date.now();
    this.waveTimer = setInterval(() => {
      if (!this.pageActive || !this.data.isRecording || this.data.isPaused) return;
      // 若没有真实帧，使用固定循环活动指示，避免随机动画被误解为声音强弱。
      if (Date.now() - this.lastRealFrameAt > 400) {
        const patterns = [[18, 30, 22, 40, 26, 34, 20], [26, 18, 34, 24, 42, 22, 30], [20, 38, 24, 30, 18, 40, 26]];
        const next = patterns[Math.floor(Date.now() / 480) % patterns.length];
        this.setData({ waveAmps: next });
      }
    }, 480);
    this.startTimerDisplay();
  },

  displayTimer: 0 as any,
  stopWave() {
    clearInterval(this.displayTimer);
    this.displayTimer = 0;
    if (this.waveTimer) {
      clearInterval(this.waveTimer);
      this.waveTimer = 0;
    }
    this.lastRealFrameAt = 0;
  },

  startTimerDisplay() {
    this.displayTimer = setInterval(() => {
      if (!this.pageActive || !this.data.isRecording) {
        this.stopWave();
        return;
      }
      this.setData({
        durationText: recorderInstance.getFormatDuration(),
      });
    }, 1000);
  },

  onSwitchInspiration() {
    const nextIdx = (this.data.inspirationIdx + 1) % INSPIRATIONS.length;
    this.setData({
      inspirationIdx: nextIdx,
      currentInspiration: INSPIRATIONS[nextIdx],
    });
  },

  onDraftTextInput(e: WechatMiniprogram.Input) {
    this.editRevision++;
    const draftText = e.detail.value;
    this.setData({ draftText, proposedText: "", polishChanges: [] });
    if (!this.draftOwnerKey) this.draftOwnerKey = diaryDraftKey();
    if (this.draftTimer !== null) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => this.flushTextDraft(true), 500);
  },

  draftTimer: null as ReturnType<typeof setTimeout> | null,
  flushTextDraft(background = false, base?: Record<string, any>): boolean {
    if (this.draftTimer === null) return true;
    clearTimeout(this.draftTimer);
    this.draftTimer = null;
    const key = this.draftOwnerKey;
    if (key !== diaryDraftKey()) return false;
    const draft = {
      ...(base ?? readDiaryDraft(key)), text: this.data.draftText,
      ...(this.data.targetEntryDate ? this.getEntryMetadata() : {}),
      targetEntryTime: this.data.targetEntryTime,
      references: this.data.references,
      polishProposal: null, status: "text-draft", updatedAt: Date.now(),
    };
    const saved = background ? writeTextDraft(key, draft, () => key === diaryDraftKey()) : writeDiaryDraft(key, draft);
    if (!saved && !this.data.draftStorageFailed) {
      this.setData({ draftStorageFailed: true });
      wx.showToast({ title: "草稿保存失败，请勿退出并检查存储空间", icon: "none" });
    } else if (saved && this.data.draftStorageFailed) {
      this.setData({ draftStorageFailed: false });
    }
    return Boolean(saved);
  },

  async onPolishTranscript(duringUpload = false) {
    this.flushTextDraft();
    if (this.data.polishStatus === "running" || this.data.isRecording || (this.data.isUploading && !duringUpload) || this.data.textSubmitting) return;
    const key = diaryDraftKey(), source = this.data.draftText;
    if (this.draftOwnerKey && this.draftOwnerKey !== key) { this.restoreAudioDraft(); return; }
    const draft = readDiaryDraft(key), entryId = draft.entryId || this.data.transcribedEntryId;
    if (!source.trim() || !entryId) return;
    const requestId = ++this.polishRequestId, revision = this.editRevision;
    this.setData({ polishStatus: "running", polishMessage: "正在校对，仍可继续编辑…", proposedText: "", polishChanges: [] });
    const currentRequest = () => this.pageActive && key === diaryDraftKey() && requestId === this.polishRequestId
      && readDiaryDraft(key).entryId === entryId && readDiaryDraft(key).localId === draft.localId;
    try {
      const result = await polishTranscript(entryId, source);
      if (!currentRequest()) return;
      if (revision !== this.editRevision || source !== this.data.draftText) {
        this.setData({ polishStatus: "idle", polishMessage: "你已修改文字，保留你的编辑；可重新整理。" });
        return;
      }
      if (result.original_text !== source) throw new Error("校对内容已变化，请重试");
      if (result.mode === "fallback") throw new Error(result.warnings[0] || "整理未完成，原文已保留");
      result.text = paragraphizeTranscript(result.text);
      const latest = readDiaryDraft(key);
      const saved = writeDiaryDraft(key, { ...latest, polishProposal: result, updatedAt: Date.now() });
      if (!saved) throw new Error("整理结果保存失败，原文已保留，请检查存储空间");
      this.proposalRevision = revision; this.proposalKey = key; this.proposalSource = source;
      this.setData({ polishStatus: "done", polishChanges: result.changes,
        proposedText: result.text !== source ? result.text : "",
        polishMessage: result.mode === "basic" ? "已完成基础格式整理；语义纠错尚未启用。" : "已生成校对建议，请核对后应用。" });
      if (result.text !== source) this.onAcceptPolish(duringUpload);
    } catch (error: any) {
      if (currentRequest()) this.setData({ polishStatus: "failed", polishMessage: error?.message || "整理失败，原文已保留，可重试。" });
    } finally {
      if (this.pageActive && requestId === this.polishRequestId && this.data.polishStatus === "running") {
        this.setData({ polishStatus: "idle" });
      }
    }
  },

  onAcceptPolish(duringUpload = false) {
    if (!this.data.proposedText || this.data.textSubmitting || this.data.isRecording || (this.data.isUploading && !duringUpload)
      || this.proposalKey !== diaryDraftKey() || this.proposalRevision !== this.editRevision
      || this.proposalSource !== this.data.draftText) return;
    const draft = readDiaryDraft(this.proposalKey), text = this.data.proposedText;
    if (draft.text !== this.proposalSource) return;
    if (!writeDiaryDraft(this.proposalKey, { ...draft, text, polishProposal: null,
      polishHistory: { original: this.proposalSource, text, changes: this.data.polishChanges },
      status: "text-draft", updatedAt: Date.now() })) {
      this.setData({ polishStatus: "failed", polishMessage: "保存失败，未应用建议；请检查存储空间。" }); return;
    }
    this.editRevision++;
    this.setData({ draftText: text, proposedText: "", polishMessage: draft.polishProposal?.mode === "basic"
      ? "基础格式已保存；语义纠错尚未启用，可继续编辑。" : "整理结果已保存，可继续编辑或查看原文。" });
  },

  onToggleOriginal() { this.setData({ showOriginal: !this.data.showOriginal }); },

  onRestoreTranscript() {
    if (this.draftOwnerKey && this.draftOwnerKey !== diaryDraftKey()) { this.restoreAudioDraft(); return; }
    if (!this.data.rawTranscript || this.data.isUploading || this.data.isRecording || this.data.textSubmitting) return;
    // Restoration is a user edit and invalidates any outstanding cleanup result.
    this.onDraftTextInput({ detail: { value: this.data.rawTranscript } } as WechatMiniprogram.Input);
    this.setData({ polishMessage: "已恢复识别原文。" });
  },

  async onSaveQuickNote() {
    if (this.draftOwnerKey && this.draftOwnerKey !== diaryDraftKey()) { this.restoreAudioDraft(); return; }
    this.flushTextDraft();
    if (this.data.quickSaving || this.data.textSubmitting || this.data.isUploading || this.data.isRecording) return;
    const text = (this.data.draftText || "").trim();
    if (text.length < 2) {
      wx.showToast({ title: "先写几句话再保存吧", icon: "none" });
      return;
    }
    this.setData({ quickSaving: true });
    try {
      const app = getApp<any>();
      if (!app?.globalData?.currentUser && typeof app?.initSession === "function") {
        try { await app.initSession(); } catch {}
      }
      const scopeKey = diaryDraftKey();
      const savedDraft = readDiaryDraft(scopeKey);
      const metadata = this.getEntryMetadata();
      const reusableVoice = Boolean(savedDraft.rawTranscript && savedDraft.entryId && !savedDraft.jobId);
      const localId = reusableVoice
        ? savedDraft.localId
        : (savedDraft.localId || ensureIdempotencyKey());
      let entryId = savedDraft.entryId || localId;
      if (reusableVoice) {
        const confirmed = await confirmVoiceEntry(savedDraft.entryId, text);
        entryId = confirmed?.id || entryId;
      } else if (!savedDraft.entryId) {
        const created = await createTextEntry(text, metadata.entryDate, metadata.timezone, localId);
        entryId = created?.id || entryId;
      }
      if (scopeKey !== diaryDraftKey()) throw new Error("账号已切换，请重新打开草稿");
      const note = saveQuickNoteDiary({
        entryId,
        text,
        entryDate: metadata.entryDate,
        timezone: metadata.timezone,
      });
      removeDiaryDraft(scopeKey);
      this.setData({ draftText: "", rawTranscript: "", transcribedEntryId: "", references: [], quickSaving: false });
      wx.showToast({ title: "已保存文字日记", icon: "success" });
      setTimeout(() => {
        wx.redirectTo({
          url: `/pages/diary/index?id=${encodeURIComponent(note.id)}`,
          fail: () => wx.switchTab({ url: "/pages/diary-home/index" }),
        });
      }, 350);
    } catch (err: any) {
      this.setData({ quickSaving: false });
      wx.showToast({ title: err?.message || "保存失败，请重试", icon: "none" });
    }
  },

  async onSubmitText() {
    this.flushTextDraft();
    if (this.draftOwnerKey && this.draftOwnerKey !== diaryDraftKey()) { this.restoreAudioDraft(); return; }
    if (this.data.textSubmitting || this.data.isUploading || this.data.choosingReference) return;
    const text = (this.data.draftText || "").trim();
    if (text.length < 2 || this.data.textSubmitting || this.data.isUploading) {
      wx.showToast({ title: text ? "再多写一点吧" : "先说或写下今天发生的事", icon: "none" });
      return;
    }
    this.setData({ textSubmitting: true });
    this.polishRequestId++;
    this.setData({ polishStatus: "idle", proposedText: "", polishChanges: [] });
    const notifyEnabled = isDiaryReadyNotifyEnabled();
    const miniprogramState = resolveMiniProgramState();
    // Must be called synchronously inside tap handler before any await so WeChat accepts the gesture.
    const subscribePromise = notifyEnabled
      ? requestDiaryReadySubscribe().catch(() => ({ requested: false, accepted: false, status: "error" }))
      : Promise.resolve({ requested: false, accepted: false, status: "disabled" });
    try {
      const original = readDiaryDraft(diaryDraftKey());
      const currentSnapshot = JSON.stringify({ text, ids: this.data.references.map((ref) => ref.id), style: this.data.stylePreset, aspect: this.data.aspectRatio, character: getActiveCharacterId() });
      if (original.comicIdempotencyKey && original.comicRequestSnapshot === currentSnapshot) {
        const recovered = await findJobByKey(original.comicIdempotencyKey);
        if (recovered && ["queued", "running", "done"].includes(recovered.status)) {
          const subRes = await subscribePromise;
          wx.navigateTo({ url: `/pages/generation/index?jobId=${recovered.job_id}&entryId=${original.entryId}${subRes.accepted ? "&autoSubscribed=1" : ""}` });
          this.setData({ textSubmitting: false }); return;
        }
      }
      if (!await this.canGenerateDiary()) { this.setData({ textSubmitting: false }); return; }
      const savedDraft = readDiaryDraft(diaryDraftKey());
      const scopeKey = diaryDraftKey();
      const knownText = savedDraft.confirmedText || savedDraft.entryText || (savedDraft.entryId ? savedDraft.text : "");
      const reusableVoice = savedDraft.rawTranscript && savedDraft.entryId && !savedDraft.jobId;
      const localId = reusableVoice ? savedDraft.localId : savedDraft.localId && (text === knownText || text === savedDraft.pendingText) ? savedDraft.localId : ensureIdempotencyKey();
      if (!writeDiaryDraft(scopeKey, { ...savedDraft, localId, pendingText: text })) throw new Error("草稿保存失败，请检查存储空间");
      let entryId = text === knownText ? (savedDraft.entryId || this.data.transcribedEntryId) : "";
      if (reusableVoice) {
        await confirmVoiceEntry(savedDraft.entryId, text);
        entryId = savedDraft.entryId;
      }
      if (!entryId) {
        const metadata = this.getEntryMetadata();
        const entry = await createTextEntry(text, metadata.entryDate, metadata.timezone, localId);
        entryId = entry.id;
      }
      if (scopeKey !== diaryDraftKey()) throw new Error("账号已切换，请重新打开草稿");
      const references = this.data.references.map((item) => ({ ...item }));
      const persist = () => {
        if (scopeKey !== diaryDraftKey()) return;
        this.setData({ references });
        const draft = readDiaryDraft(scopeKey);
        if (!writeDiaryDraft(scopeKey, { ...draft, entryId, text, confirmedText: text, localId, references, status: "text-draft", updatedAt: Date.now() })) {
          throw new Error("草稿保存失败，请检查存储空间后重试");
        }
      };
      persist();
      const pool = createPool(2);
      const results = await Promise.all(references.map((item, index) => pool(async () => {
        if (item.id && item.entryId === entryId) return;
        item.status = "uploading"; item.progress = 0; persist();
        try {
          if (item.missing || !item.path) throw new Error("参考图已失效，请更换后重试");
          const uploaded = await uploadDiaryReference(entryId, item.path, {
            type: item.type, includeInContent: item.includeInContent,
            paragraphAnchor: paragraphAnchor(text, index, references.length),
            onProgress: (percent) => { item.progress = percent; if (scopeKey === diaryDraftKey()) this.setData({ references }); },
          });
          item.id = uploaded.id; item.entryId = entryId; item.status = "uploaded"; item.progress = 100;
          persist(); return null;
        } catch (error: any) {
          item.status = "failed"; persist(); return error;
        }
      })));
      if (results.some(Boolean)) throw new Error("有参考图未上传成功，点按该图重试，已上传图片会保留");
      if (scopeKey !== diaryDraftKey()) throw new Error("账号已切换");
      const ids = references.map((item) => item.id);
      const characterId = getActiveCharacterId();
      const pendingDraft = readDiaryDraft(scopeKey);
      const jobKey = pendingDraft.comicIdempotencyKey && pendingDraft.comicRequestSnapshot === JSON.stringify({ text, ids, style: this.data.stylePreset, aspect: this.data.aspectRatio, character: characterId })
        ? pendingDraft.comicIdempotencyKey : `${ensureIdempotencyKey()}-comic`;
      const snapshot = JSON.stringify({ text, ids, style: this.data.stylePreset, aspect: this.data.aspectRatio, character: characterId });
      if (!writeDiaryDraft(scopeKey, { ...pendingDraft, comicIdempotencyKey: jobKey, comicRequestSnapshot: snapshot, stylePreset: this.data.stylePreset, aspectRatio: this.data.aspectRatio })) throw new Error("草稿保存失败，请重试");
      // Replaying this exact key recovers a queued job after an ambiguous network timeout.
      const job = await createComicJob(entryId, jobKey, characterId, ids.length ? { ids, type: "combined" } : undefined, {
        stylePreset: this.data.stylePreset,
        aspectRatio: this.data.aspectRatio,
        notifyOnComplete: notifyEnabled,
        miniprogramState,
      });
      if (scopeKey !== diaryDraftKey()) throw new Error("账号已切换");
      const currentDraft = readDiaryDraft(scopeKey);
      writeDiaryDraft(scopeKey, { ...currentDraft, entryId, text, confirmedText: text, localId, jobId: job.job_id, references, status: "generating", updatedAt: Date.now() });
      const subRes = await subscribePromise;
      this.setData({ textSubmitting: false });
      wx.navigateTo({ url: `/pages/generation/index?jobId=${job.job_id}&entryId=${entryId}${subRes.accepted ? "&autoSubscribed=1" : ""}` });
    } catch (err: any) {
      this.setData({ textSubmitting: false });
      if (err?.code === "wechat_login_required_after_trial") {
        this.showTrialLimit();
        return;
      }
      wx.showToast({ title: err?.message || "整理失败，请重试", icon: "none" });
    }
  },

  showTrialLimit() {
    wx.showModal({
      title: "登录后继续创作",
      content: "两篇游客日记已生成。登录微信后可以继续生成，当前草稿会保留。",
      confirmText: "去登录",
      cancelText: "稍后再说",
      confirmColor: "#E8A74C",
      success: (result) => {
        if (result.confirm) wx.navigateTo({ url: "/pages/auth/index?trial=done" });
      },
    });
  },

  async canGenerateDiary(): Promise<boolean> {
    try {
      await getApp<any>().initSession();
      const user = await getCurrentUser();
      if (!user) {
        wx.showToast({ title: "暂时无法连接，请稍后重试", icon: "none" });
        return false;
      }
      const legacyDraft = wx.getStorageSync("voonie_diary_draft");
      const scopedDraftKey = `voonie_diary_draft:${user.id}`;
      if (legacyDraft && !wx.getStorageSync(scopedDraftKey)) wx.setStorageSync(scopedDraftKey, legacyDraft);
      if (!user.wechat_bound && user.guest_generations_remaining === 0) {
        this.setData({ trialLimitReached: true });
        this.showTrialLimit();
        return false;
      }
      this.setData({ trialLimitReached: false });
      return true;
    } catch (err: any) {
      wx.showToast({ title: err?.message || "暂时无法检查生成额度", icon: "none" });
      return false;
    }
  },

  onVoiceTouchStart() {
    if (this.data.trialLimitReached) {
      this.showTrialLimit();
      return;
    }
    if (this.data.isUploading || this.data.textSubmitting || this.data.isRecording || this.data.isStarting) return;
    this.startRecording();
  },

  onVoiceTouchEnd() {
    if (this.data.isStarting) {
      recorderInstance.stop();
      this.setData({ isStarting: false });
      return;
    }
    if (!this.data.isRecording) return;
    if (recorderInstance.getDuration() < 1) {
      this.discardNextStop = true;
      recorderInstance.stop();
      wx.showToast({ title: "按住久一点再说", icon: "none" });
      return;
    }
    recorderInstance.stop();
  },

  onTogglePause() {
    if (!this.data.isRecording) return;
    if (this.data.isPaused) {
      recorderInstance.resume();
    } else {
      recorderInstance.pause();
    }
  },

  onResetRecord() {
    wx.showModal({
      title: "重新录制",
      content: "确定要重新开始说吗？当前的录音内容将不会保留。",
      confirmColor: "#D9845B",
        success: (res) => {
          if (res.confirm) {
            if (this.data.isRecording || this.data.isStarting) {
              this.discardNextStop = true;
              recorderInstance.stop();
              if (this.data.isStarting) this.setData({ isStarting: false });
            } else {
              this.startRecording();
            }
          }
        },
      });
  },

  async onPrimaryRecordTap() {
    if (this.data.isUploading || this.data.textSubmitting || this.data.isRecording || this.data.isStarting) return;
    if (this.data.trialLimitReached) {
      this.showTrialLimit();
      return;
    }
    const cachedUser = getApp<any>()?.globalData?.currentUser;
    if (cachedUser) {
      if (!cachedUser.wechat_bound && cachedUser.guest_generations_remaining === 0) {
        this.setData({ trialLimitReached: true });
        this.showTrialLimit();
        return;
      }
      this.startRecording();
      return;
    }
    this.setData({ isStarting: true });
    const allowed = await this.canGenerateDiary();
    if (!this.pageActive) return;
    this.setData({ isStarting: false });
    if (!allowed) return;
    if (!this.data.isRecording) {
      this.startRecording();
    }
  },

  onFinishRecord() {
    if (!this.data.isRecording || this.data.isUploading) return;
    if (recorderInstance.getDuration() < 2) {
      this.discardNextStop = true;
      recorderInstance.stop();
      wx.showToast({
        title: "录音时长过短，已自动取消",
        icon: "none",
      });
      return;
    }
    recorderInstance.stop();
  },

  discardAudioRecording(ownerKey: string, filePath: string, localId: string, reasonToast: string) {
    if (filePath) {
      try { wx.getFileSystemManager().unlinkSync(filePath); } catch {}
    }
    const draft = readDiaryDraft(ownerKey);
    if (draft && (draft.localId === localId || (filePath && draft.audioPath === filePath))) {
      const hasText = Boolean(String(draft.text || "").trim());
      const hasRefs = Array.isArray(draft.references) && draft.references.length > 0;
      if (!hasText && !hasRefs) {
        removeDiaryDraft(ownerKey);
      } else {
        writeDiaryDraft(ownerKey, Object.assign({}, draft, {
          audioPath: "",
          localId: "",
          status: "text-draft",
          updatedAt: Date.now(),
        }));
      }
    }
    if (this.pageActive && ownerKey === diaryDraftKey()) {
      this.setData({
        isRecording: false,
        isPaused: false,
        isStarting: false,
        isUploading: false,
        uploadFailed: false,
        tempAudioPath: "",
        draftLocalId: "",
        durationText: "00:00",
      });
    }
    wx.showToast({ title: reasonToast, icon: "none" });
  },

  async handleRecordFinished(filePath: string, localId: string, isRetry = false) {
    this.flushTextDraft();
    if (this.data.isUploading) return;
    // The upload endpoint authenticates this request; its 401 handler refreshes
    // expired credentials. Do not serialize two profile reads before uploading.
    this.setData({ isUploading: true, uploadFailed: false });
    const ownerKey = diaryDraftKey();

    try {
      const savedDraft = readDiaryDraft(ownerKey);
      const uploadMetadata = {
        entryDate: savedDraft.entryDate || nowIsoDate(),
        timezone: savedDraft.timezone || localTimezone(),
      };
      // Older retained drafts did not store these fields. Persist the chosen
      // fallback before uploading so every later retry keeps the same source
      // fingerprint even if this attempt times out.
      if (!writeDiaryDraft(ownerKey, Object.assign({}, savedDraft, {
        audioPath: filePath,
        localId,
        entryDate: uploadMetadata.entryDate,
        timezone: uploadMetadata.timezone,
      }))) throw new Error("草稿保存失败，请检查存储空间");
      // 1. 上传音频并转写（POST /entries/voice）
      const transcribeRes = await uploadVoiceFile(filePath, localId, uploadMetadata);
      const entryId = transcribeRes.entry_id;
      const transcript = String(transcribeRes.transcript || "").trim();
      if (!transcript) {
        this.discardAudioRecording(ownerKey, filePath, localId, "未识别到有效文字，已自动取消");
        return;
      }
      const displayText = paragraphizeTranscript(transcript);

      const completedDraft = readDiaryDraft(ownerKey);
      if (completedDraft.localId !== localId) return;
      if (!writeDiaryDraft(ownerKey, Object.assign({}, completedDraft, {
        entryId,
        entryText: transcript,
        text: displayText,
        rawTranscript: transcript,
        polishProposal: null,
        polishHistory: null,
        confirmedText: transcript,
        audioPath: filePath,
        localId,
        entryDate: uploadMetadata.entryDate,
        timezone: uploadMetadata.timezone,
        status: "transcribed",
        updatedAt: Date.now(),
      }))) throw new Error("识别文字保存失败，录音仍保留，请检查存储空间");
      if (!this.pageActive || ownerKey !== diaryDraftKey()) return;
      this.setData({
        draftText: displayText,
        isUploading: false,
        rawTranscript: transcript,
        proposedText: "",
        polishStatus: "idle",
        polishMessage: "",
        polishChanges: [],
        transcribedEntryId: entryId,
        uploadFailed: false,
      });
      // Formatting is local and immediate; semantic cleanup cannot block the editor.
      void this.onPolishTranscript();
      wx.showToast({ title: "已分段显示，可以继续编辑", icon: "none" });
    } catch (err: any) {
      if (!this.pageActive || ownerKey !== diaryDraftKey()) return;
      const errText = `${err?.code || ""} ${err?.message || ""}`;
      const isNetworkError =
        err?.code === "network_error" ||
        err?.code === "network_timeout" ||
        err?.code === "request_domain_not_configured";
      const isUnrecognizableOrTooShort =
        err?.status === 400 ||
        err?.status === 422 ||
        err?.status === 409 ||
        /empty|no_speech|unintelligible|too_short|short|duration|transcript|file not found|no such file|asr|transcribe|未识别|无法识别|太短|时长过短/i.test(errText);
      if (isUnrecognizableOrTooShort || (isRetry && !isNetworkError)) {
        this.discardAudioRecording(
          ownerKey,
          filePath,
          localId,
          isRetry ? "重新听写未识别到有效文字，已自动取消录音" : "未识别到有效文字，已自动取消",
        );
        return;
      }
      this.setData({ isUploading: false, uploadFailed: true });
      const draft = readDiaryDraft(ownerKey);
      if (draft.localId !== localId) return;
      writeDiaryDraft(ownerKey, Object.assign({}, draft, {
        audioPath: filePath,
        localId,
        status: "upload_failed",
        updatedAt: Date.now(),
      }));
      wx.showModal({
        title: "录音处理提示",
        content: err && err.code === "network_timeout"
          ? "上传等待时间较长，录音已保存在本机。请稍后点击“重新上传”。"
          : err && err.code === "network_error"
            ? "当前网络不可用，录音已保存在本机。恢复网络后可点击“重新上传”。"
            : "上传遇到一点小阻碍，录音已保存在本机，请稍后重试。",
        confirmText: "知道了",
        confirmColor: "#D9845B",
        showCancel: false,
      });
    }
  },

  onRetryUpload() {
    if (this.data.isUploading) return;
    const ownerKey = diaryDraftKey();
    const draft = readDiaryDraft(ownerKey);
    const filePath = this.data.tempAudioPath || (draft && draft.audioPath);
    const localId = this.data.draftLocalId || (draft && draft.localId);
    if (!filePath || !localId) {
      this.discardAudioRecording(ownerKey, filePath || "", localId || "", "原录音已失效，已自动清理");
      return;
    }
    try {
      const fs = wx.getFileSystemManager?.();
      if (fs && typeof fs.accessSync === "function") {
        fs.accessSync(filePath);
      }
    } catch {
      this.discardAudioRecording(ownerKey, filePath, localId, "录音文件已失效，已自动取消");
      return;
    }
    return this.handleRecordFinished(filePath, localId, true);
  },

  onDiscardFailedAudio() {
    if (this.data.isUploading) return;
    const ownerKey = diaryDraftKey();
    const draft = readDiaryDraft(ownerKey);
    const filePath = this.data.tempAudioPath || (draft && draft.audioPath) || "";
    const localId = this.data.draftLocalId || (draft && draft.localId) || "";
    this.discardAudioRecording(ownerKey, filePath, localId, "已取消并删除该段录音");
  },

  restoreAudioDraft() {
    this.flushTextDraft();
    const ownerKey = diaryDraftKey();
    if (this.draftOwnerKey !== ownerKey) {
      const previousOwner = this.draftOwnerKey;
      this.stashedLocalDraft = null;
      this.polishRequestId++; this.editRevision++;
      this.proposalKey = ""; this.proposalSource = "";
      this.draftOwnerKey = ownerKey;
      this.setData({ showAgentDraftNotice: false, draftText: "", rawTranscript: "", proposedText: "", polishChanges: [],
        polishStatus: "idle", polishMessage: "", showOriginal: false, transcribedEntryId: "",
        draftLocalId: "", tempAudioPath: "", uploadFailed: false, isUploading: false,
        textSubmitting: false, references: [], targetEntryTime: previousOwner ? "" : this.data.targetEntryTime, targetEntryDate: previousOwner ? "" : this.data.targetEntryDate });
    }
    const draft = readDiaryDraft(ownerKey);
    const references = normalizeReferences(draft || {});
    references.forEach((item: { path: string; missing: boolean }) => {
      try { wx.getFileSystemManager().accessSync(item.path); } catch { item.missing = true; }
    });
    this.setData({ references });
    if (references.some((item: { missing: boolean }) => item.missing) && !this.missingReferencePrompted) {
      this.missingReferencePrompted = true;
      wx.showToast({ title: "部分参考图已失效，请更换；文字仍保留", icon: "none" });
    }
    if (draft && ["text-draft", "transcribed", "generating"].includes(draft.status) && draft.text) {
      const preset = (draft.stylePreset && draft.stylePreset in STYLE_LABEL_MAP
        ? draft.stylePreset
        : readDefaultStylePreset()) as keyof typeof STYLE_LABEL_MAP;
      this.setData({
        ...(draft.targetEntryTime && !this.data.targetEntryDate && isValidIsoTimestamp(draft.entryDate)
          && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(draft.targetEntryTime)
          ? { targetEntryDate: draft.entryDate.slice(0, 10), targetEntryTime: draft.targetEntryTime } : {}),
        draftText: draft.text,
        rawTranscript: draft.rawTranscript || "",
        showOriginal: false,
        transcribedEntryId: draft.status === "transcribed" ? (draft.entryId || "") : "",
        references,
        stylePreset: preset,
        styleLabel: STYLE_LABEL_MAP[preset],
        aspectRatio: draft.aspectRatio || "4:3",
      });
      if (this.data.polishStatus !== "running") {
        const proposal = draft.polishProposal;
        const valid = proposal && proposal.original_text === draft.text;
        this.proposalKey = diaryDraftKey(); this.proposalRevision = this.editRevision; this.proposalSource = draft.text;
        this.setData({ proposedText: valid && proposal.text !== draft.text ? proposal.text : "",
          polishChanges: valid ? proposal.changes : (draft.polishHistory?.changes || []),
          polishStatus: valid ? "done" : "idle", polishMessage: valid ? "校对建议已保留，请核对后应用。" : "" });
        if (valid && proposal.text !== draft.text) this.onAcceptPolish();
      }
      return;
    }
    const defaultStyle = readDefaultStylePreset();
    if (this.data.stylePreset !== defaultStyle || this.data.styleLabel !== STYLE_LABEL_MAP[defaultStyle]) {
      this.setData({ stylePreset: defaultStyle, styleLabel: STYLE_LABEL_MAP[defaultStyle] });
    }
    if (!draft || !draft.audioPath || !draft.localId || draft.status === "generating") return;
    this.setData({ tempAudioPath: draft.audioPath, draftLocalId: draft.localId, uploadFailed: true });
  },

  persistAudioDraft(tempFilePath: string, localId: string, durationMs: number): Promise<string> {
    const ownerDraftKey = diaryDraftKey();
    const safeId = localId.replace(/[^a-zA-Z0-9_-]/g, "");
    const { entryDate, timezone } = this.getEntryMetadata();
    const fs = wx.getFileSystemManager();
    return new Promise((resolve, reject) => {
      fs.readFile({
        filePath: tempFilePath,
        position: 0,
        length: 16,
        success: (headerRes) => {
          const header = new Uint8Array(headerRes.data as ArrayBuffer);
          const isMp4 = header.length >= 8 && header[4] === 0x66 && header[5] === 0x74 && header[6] === 0x79 && header[7] === 0x70;
          const savedPath = `${wx.env.USER_DATA_PATH}/voice-${safeId}.${isMp4 ? "m4a" : "aac"}`;
          fs.saveFile({
            tempFilePath,
            filePath: savedPath,
            success: () => {
              if (ownerDraftKey !== diaryDraftKey()) { reject(new Error("账号已切换，录音未写入当前账号")); return; }
              registerLocalRecording(savedPath, localId, entryDate);
              const current = readDiaryDraft(diaryDraftKey());
              writeDiaryDraft(diaryDraftKey(), Object.assign({}, current, {
                audioPath: savedPath,
                localId,
                entryDate,
                timezone,
                durationMs,
                status: "recorded",
                updatedAt: Date.now(),
              }));
              resolve(savedPath);
            },
            fail: reject,
          });
        },
        fail: () => {
          const savedPath = `${wx.env.USER_DATA_PATH}/voice-${safeId}.aac`;
          fs.saveFile({
            tempFilePath,
            filePath: savedPath,
            success: () => {
              if (ownerDraftKey !== diaryDraftKey()) { reject(new Error("账号已切换，录音未写入当前账号")); return; }
              registerLocalRecording(savedPath, localId, entryDate);
              const current = readDiaryDraft(diaryDraftKey());
              writeDiaryDraft(diaryDraftKey(), Object.assign({}, current, {
                audioPath: savedPath,
                localId,
                entryDate,
                timezone,
                durationMs,
                status: "recorded",
                updatedAt: Date.now(),
              }));
              resolve(savedPath);
            },
            fail: reject,
          });
        },
      });
    });
  },

  saveReferences(references: Array<any>) {
    this.setData({ references });
    const key = diaryDraftKey(), draft = readDiaryDraft(key);
    if (!writeDiaryDraft(key, { ...draft, references, status: "text-draft", updatedAt: Date.now() })) {
      this.setData({ draftStorageFailed: true });
      wx.showToast({ title: "图片草稿保存失败，请检查存储空间", icon: "none" });
    }
  },

  async onChooseReference(e?: WechatMiniprogram.BaseEvent) {
    if (this.data.textSubmitting || this.data.choosingReference) return;
    const key = e?.currentTarget?.dataset?.key;
    const index = key ? this.data.references.findIndex((item) => item.key === key) : -1;
    const count = index >= 0 ? 1 : 3 - this.data.references.length;
    if (count <= 0) return;
    const scope = diaryDraftKey();
    this.setData({ choosingReference: true });
    if (!(await ensurePrivacyAuthorized())) {
      this.setData({ choosingReference: false });
      wx.showToast({ title: "需要同意隐私保护指引后才能选择图片", icon: "none" });
      return;
    }
    wx.chooseMedia({
      count, mediaType: ["image"], sourceType: ["album", "camera"], sizeType: ["compressed"],
      success: async (res) => {
        try {
          const prepared: typeof this.data.references = [];
          for (const file of res.tempFiles.slice(0, count)) {
            const refKey = ensureIdempotencyKey();
            const path = await this.persistReference(file.tempFilePath, refKey);
            prepared.push({ key: refKey, path, id: "", entryId: "", type: "combined" as const, typeLabel: "综合参考", includeInContent: true, progress: 0, status: "ready", missing: false });
          }
          if (scope !== diaryDraftKey() || !this.pageActive) return;
          const next = this.data.references.slice();
          if (index >= 0) next.splice(index, 1, prepared[0]); else next.push(...prepared);
          this.saveReferences(next);
        } catch (error: any) { wx.showToast({ title: error.message || "图片保存失败，请重试", icon: "none" }); }
        finally { this.setData({ choosingReference: false }); }
      },
      fail: () => this.setData({ choosingReference: false }),
    });
  },

  async persistReference(path: string, key: string): Promise<string> {
    const infoImage = await new Promise<{ width: number; height: number }>((resolve, reject) => wx.getImageInfo({ src: path, success: resolve, fail: reject }));
    const scale = Math.min(1, 1920 / Math.max(infoImage.width, infoImage.height));
    const compressed = await new Promise<string>((resolve, reject) => wx.compressImage({ src: path, quality: 80, compressedWidth: Math.round(infoImage.width * scale), compressedHeight: Math.round(infoImage.height * scale), success: (result) => resolve(result.tempFilePath), fail: reject }));
    const fs = wx.getFileSystemManager();
    const info = fs.statSync(compressed) as any;
    if (Number(info.size ?? info.stats?.size ?? 0) > 5 * 1024 * 1024) throw new Error("参考图压缩后仍超过 5MB，请选择较小图片");
    const target = `${wx.env.USER_DATA_PATH}/reference-${key}.jpg`;
    await new Promise<void>((resolve, reject) => fs.saveFile({ tempFilePath: compressed, filePath: target, success: () => resolve(), fail: reject }));
    return target;
  },

  onPreviewReference(e: WechatMiniprogram.BaseEvent) {
    const item = this.data.references.find((item) => item.key === e.currentTarget.dataset.key);
    if (item && !item.missing) wx.previewImage({ current: item.path, urls: this.data.references.filter((ref) => !ref.missing).map((ref) => ref.path) });
  },

  onChooseReferenceType(e: WechatMiniprogram.BaseEvent) {
    if (this.data.textSubmitting) return;
    const types = ["subject", "style", "scene", "tone", "combined"] as const;
    const labels = ["主体参考", "画风参考", "场景参考", "色调参考", "综合参考"];
    wx.showActionSheet({ itemList: labels, success: ({ tapIndex }) => {
      this.saveReferences(this.data.references.map((item) => item.key === e.currentTarget.dataset.key ? { ...item, type: types[tapIndex], typeLabel: labels[tapIndex], id: "", entryId: "", status: "ready", progress: 0 } : item));
    } });
  },

  onRetryReference(e: WechatMiniprogram.BaseEvent) {
    const item = this.data.references.find((item) => item.key === e.currentTarget.dataset.key);
    if (item?.missing) this.onChooseReference(e);
    else this.onSubmitText();
  },

  onChooseStyle() {
    const values = ["chibi_manga", "warm_watercolor", "anime_cel", "retro_comic"] as const;
    const labels = ["软萌 Q 版", "治愈水彩", "日系手绘", "复古手帐"];
    wx.showActionSheet({
      itemList: labels,
      success: ({ tapIndex }) => {
        const chosen = values[tapIndex];
        this.setData({ stylePreset: chosen, styleLabel: labels[tapIndex] });
        try { wx.setStorageSync(DEFAULT_STYLE_STORAGE_KEY, chosen); } catch {}
      },
    });
  },

  onChooseAspectRatio() {
    const values = ["4:3", "1:1", "3:4"] as const;
    const labels = ["横向 4:3（推荐）", "方形 1:1", "竖向 3:4"];
    wx.showActionSheet({
      itemList: labels,
      success: ({ tapIndex }) => this.setData({ aspectRatio: values[tapIndex] }),
    });
  },

  onReferenceContentChange(e: WechatMiniprogram.SwitchChange) {
    if (this.data.textSubmitting) return;
    this.saveReferences(this.data.references.map((item) => item.key === e.currentTarget.dataset.key ? { ...item, includeInContent: Boolean(e.detail.value), id: "", entryId: "", status: "ready", progress: 0 } : item));
  },

  onRemoveReference(e: WechatMiniprogram.BaseEvent) {
    if (this.data.textSubmitting) return;
    this.saveReferences(this.data.references.filter((item) => item.key !== e.currentTarget.dataset.key));
  },

  getEntryMetadata(): { entryDate: string; timezone: string } {
    const selectedDate = this.data.targetEntryDate;
    if (typeof selectedDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      return { entryDate: `${selectedDate}T${this.data.targetEntryTime || "12:00"}:00+08:00`, timezone: "Asia/Shanghai" };
    }
    const savedDraft = readDiaryDraft(diaryDraftKey());
    if (
      savedDraft.localId &&
      isValidIsoTimestamp(savedDraft.entryDate) &&
      isValidIanaTimezone(savedDraft.timezone) &&
      (this.data.draftText || "").trim() === String(savedDraft.pendingText || "").trim()
    ) {
      return { entryDate: savedDraft.entryDate, timezone: savedDraft.timezone };
    }
    return { entryDate: nowIsoDate(), timezone: localTimezone() };
  },

  onBack() {
    if (this.data.isRecording || this.data.isStarting) {
      wx.showModal({
        title: "退出录音？",
        content: "退出后会结束录音并保存在本机，下次可继续上传。确定返回吗？",
        confirmColor: "#D9845B",
        success: (res) => {
          if (res.confirm) {
            if (this.data.isRecording || this.data.isStarting) {
              this.deferUpload = true;
              recorderInstance.stop();
            }
            wx.navigateBack();
          }
        },
      });
    } else {
      wx.navigateBack();
    }
  },
});
