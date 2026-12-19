// pages/generation/index.ts
import { getSessionScope, invalidateDiaryCache, cancelJob, diaryDraftKey, waitForJob, listDiaries, getDiaryDetail, retryJob, registerJobSubscribeNotification, JobCanceledError } from "../../utils/api";
import { getNavInfo } from "../../utils/nav";
import { readDiaryDraft, removeDiaryDraft, writeDiaryDraft } from "../../utils/draftStorage";
import { enableHomeShareMenu, homeShareHandlers } from "../../utils/homeShare";
import { DIARY_READY_SUBSCRIBE_TMPL_ID } from "../../utils/featureFlags";
import {
  isDiaryReadyNotifyEnabled,
  setDiaryReadyNotifyEnabled,
  requestDiaryReadySubscribe,
  resolveMiniProgramState,
} from "../../utils/subscribe";

const { parseHandoff } = require("../../utils/agent-handoff");

// 与记录页一致的画风预设中文名，用于进度页展示本次生成的画风与比例
const STYLE_LABEL_MAP: Record<string, string> = {
  chibi_manga: "软萌 Q 版",
  warm_watercolor: "治愈水彩",
  anime_cel: "日系手绘",
  retro_comic: "复古手帐",
};

function buildRecordRecoveryUrl(draftId: string, entryId?: string): string {
  const query: Record<string, string> = { fromAgent: "1", draftId };
  if (entryId) query.entryId = entryId;
  return parseHandoff({ path: "/pages/record/index", query })?.url || "/pages/record/index?fromAgent=1";
}

Page({
  ...homeShareHandlers,
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    navRightPadding: 96,
    jobId: "",
    entryId: "",
    fromAgent: false,
    completed: false,
    step: 1,
    percent: 0,
    failed: false,
    errorMsg: "",
    draftText: "",
    hasVoiceInput: false,
    jobPreview: "",
    jobFormat: "",
    jobStage: "正在查询任务",
    canceling: false,
    subscribed: false,
    subscribing: false,
  },

  onLoad(options: Record<string, string | undefined>) {
    enableHomeShareMenu();
    const nav = getNavInfo();
    const fromAgent = options.fromAgent === "1";
    const draft = fromAgent ? { text: "" } : readDiaryDraft(diaryDraftKey());
    // 据草稿区分语音转文字与纯文字生成，并展示本次画风与比例（卡片进入时由 readJobPreview 展示）
    const hasVoiceInput = !fromAgent && Boolean(draft.audioPath || draft.rawTranscript);
    const jobFormat = fromAgent ? "" : [draft.aspectRatio, STYLE_LABEL_MAP[draft.stylePreset] || ""].filter(Boolean).join(" · ");
    this.setData({
      statusBarHeight: nav.statusBarHeight,
      navBarHeight: nav.navBarHeight,
      navRightPadding: nav.navRightPadding,
      jobId: options.jobId || "",
      entryId: options.entryId || "",
      fromAgent,
      completed: false,
      draftText: draft.text || "",
      hasVoiceInput,
      jobFormat,
      subscribed: options.autoSubscribed === "1",
    });

    if (fromAgent) this.readJobPreview();
    if (!this.data.jobId) {
      if (options.draftId) {
        wx.redirectTo({ url: buildRecordRecoveryUrl(options.draftId, options.entryId) });
        return;
      }
      // 无 jobId（异常直达页面）时也不伪造成功，展示可重试错误态
      this.showFailure("缺少生成任务，请重新录制或稍后重试");
      return;
    }
    this.startJobPolling();
  },

  readJobPreview() {
    const scope = getSessionScope();
    let info;
    try {
      const jobs = scope && wx.getStorageSync(`voling_agent_jobs:${scope}`);
      if (Array.isArray(jobs)) info = jobs.find(x => x?.jobId === this.data.jobId && x.expires > Date.now());
    } catch { /* 无本地摘要时只展示已知的任务状态。 */ }
    this.setData({ jobPreview: info?.preview || "", jobFormat: [info?.ratio, info?.style].filter(Boolean).join(" · ") });
  },

  onShow() {
    if (this.data.fromAgent) this.readJobPreview();
    this.consumeAgentHandoff();
  },

  onReady() {
    this.consumeAgentHandoff();
  },

  consumeAgentHandoff() {
    const state = getApp<any>()?.globalData?.agentHandoffState;
    const id = typeof this.getPageId === "function" ? this.getPageId() : undefined;
    const target = state?.take(id, "pages/generation/index");
    if (target?.jobId && (target.jobId !== this.data.jobId || !this.data.fromAgent)) {
      this.setData({ jobId: target.jobId, entryId: target.entryId || "", fromAgent: true,
        draftText: "", completed: false, failed: false, errorMsg: "", percent: 0,
        subscribed: false, jobStage: "正在查询任务" });
      this.readJobPreview();
      this.startJobPolling();
      return;
    }
    if (target && !target.jobId && target.draftId) {
      this._pollGen++;
      wx.redirectTo({ url: buildRecordRecoveryUrl(target.draftId, target.entryId) });
    }
  },

  // 页面被销毁（navigateBack / reLaunch / redirectTo 离开）时置位：终止后台轮询，禁止再 setData / redirectTo。
  onUnload() {
    this._destroyed = true;
    this._pollGen++; // 令所有在途轮询代数失效，静默退出
  },

  _destroyed: false as boolean,
  // 单调递增“轮询代数”：新轮 startJobPolling 自增并用局部 gen 捕获；
  // 旧轮若发现 this._pollGen 已变化（被新轮取代或页面销毁）即停止，从而天然防双轮询。
  _pollGen: 0 as number,

  async startJobPolling() {
    const jobId = this.data.jobId;
    // 本轮代数：每次开启新轮都 +1。重试时会 `++_pollGen`，旧轮的 shouldContinue 因代数不匹配而返回 false，静默退出。
    const gen = ++this._pollGen;
    try {
      // 真实轮询 Job 状态（stage: planning -> rendering -> finalizing -> done）
      await waitForJob(
        jobId,
        (status) => {
          // 页面已销毁，或本轮已被更新的轮次取代 → 不再更新视图
          if (!this._destroyed && this._pollGen === gen) {
            const map: Record<string, number> = {
              planning: 3,
              rendering: 4,
              finalizing: 4,
            };
            const step = map[status.stage] || ((status.status === "running" || status.status === "queued") ? 2 : 3);
            const percent = Math.round((status.progress || 0) * 100);
            const stages: Record<string, string> = { planning: "编排绘本", rendering: "绘制插图", finalizing: "合成绘本" };
            const jobStage = status.status === "queued" ? "正在排队" : stages[status.stage] || "处理中";
            this.setData({ step, percent, jobStage });
          }
        },
        // 页面销毁或本轮已被其它轮取代（代数不匹配）时终止轮询，避免双轮询后台重复请求
        () => !this._destroyed && this._pollGen === gen
      );

      // 完成后：仅当仍是当前代且页面存活才推进（不留于已过期的旧轮）
      if (this._destroyed || this._pollGen !== gen) return;
      this.setData({ step: 5, percent: 100, failed: false, completed: true });
      if (!this.data.fromAgent) findAndDeleteDraft(this);

      if (!this.data.fromAgent) {
        setTimeout(() => {
          if (this._destroyed || this._pollGen !== gen) return; // 延期间页面可能已销毁/被取代：禁止再跳转
          this.navigateToDiaryDetail();
        }, 600);
      }
    } catch (err: any) {
      if (this._destroyed || this._pollGen !== gen || (err && err instanceof JobCanceledError)) {
        return; // 页面已销毁 / 本轮已被取代 / 主动取消：静默退出，不 toast「失败」
      }
      console.warn("Job waiting failed:", err);
      this.showFailure(err && err.message ? err.message : "日记生成失败，请稍后重试。");
    }
  },

  showFailure(msg: string) {
    // 失败时保留草稿，用户可继续重试，不把一次网络/生成失败变成内容丢失。
    this.setData({ failed: true, errorMsg: msg, step: 2, percent: 0 });
  },

  async onRetry() {
    if (!this.data.failed || !this.data.jobId) return;
    const notifyEnabled = isDiaryReadyNotifyEnabled();
    const miniprogramState = resolveMiniProgramState();
    const subscribePromise = notifyEnabled
      ? requestDiaryReadySubscribe().catch(() => ({ requested: false, accepted: false, status: "error" }))
      : Promise.resolve({ requested: false, accepted: false, status: "disabled" });
    this.setData({ failed: false, errorMsg: "", jobStage: "正在重新提交" });
    try {
      await retryJob(this.data.jobId, { notifyOnComplete: notifyEnabled, miniprogramState });
      const subRes = await subscribePromise;
      if (subRes.accepted) this.setData({ subscribed: true });
      this.startJobPolling();
    } catch (err: any) {
      this.showFailure(err && err.message ? err.message : "重试失败，请稍后再试");
    }
  },

  async navigateToDiaryDetail() {
    // 优先跳转「本次任务」对应的日记：日记 id == job_id（/diaries/{job_id}）
    const jobId = this.data.jobId;
    if (jobId) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await getDiaryDetail(jobId);
          wx.redirectTo({ url: `/pages/diary/index?id=${encodeURIComponent(jobId)}` });
          return;
        } catch (e) {
          if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 500));
          else console.warn("本轮日记尚未就绪:", e);
        }
      }
      if (this.data.fromAgent) {
        wx.redirectTo({ url: `/pages/diary/index?id=${encodeURIComponent(jobId)}` });
        return;
      }
    }
    try {
      const diaries = await listDiaries(true);
      const target = diaries && diaries.length > 0 ? diaries[0] : null;
      const diaryId = target ? target.id : (this.data.entryId || this.data.jobId);
      wx.redirectTo({
        url: `/pages/diary/index?id=${diaryId}`,
      });
    } catch {
      wx.redirectTo({
        url: `/pages/diary/index?id=${this.data.entryId || this.data.jobId || "latest"}`,
      });
    }
  },

  onOpenCompletedDiary() {
    this.navigateToDiaryDetail();
  },

  onSkip() {
    if (this.data.fromAgent) { this.onBack(); return; }
    if (this.data.failed) return;
    this.navigateToDiaryDetail();
  },

  onBack() {
    wx.reLaunch({ url: "/pages/index/index" });
  },

  async onRequestSubscribe() {
    if (this.data.subscribed) {
      wx.showToast({ title: "已开启提醒，完成后将发微信通知", icon: "none" });
      return;
    }
    if (this.data.subscribing || !this.data.jobId) return;

    const res = await requestDiaryReadySubscribe();
    if (!res.accepted) {
      if (res.status === "unconfigured") {
        wx.showToast({ title: "暂未开通消息模板，请保持页面等待", icon: "none" });
      } else {
        wx.showToast({ title: "未开启提醒，可继续在页面等待", icon: "none" });
      }
      return;
    }

    this.setData({ subscribing: true });
    try {
      const resp = await registerJobSubscribeNotification(
        this.data.jobId,
        DIARY_READY_SUBSCRIBE_TMPL_ID,
        resolveMiniProgramState()
      );
      if (resp && resp.subscribed) {
        setDiaryReadyNotifyEnabled(true);
        this.setData({ subscribed: true, subscribing: false });
        wx.showToast({
          title: resp.delivered ? "绘本已生成，已发送完成提醒" : "已开启提醒，完成后将发微信通知",
          icon: "success",
        });
      } else if (resp?.reason === "wechat_binding_required") {
        this.setData({ subscribing: false });
        wx.showToast({ title: "请先绑定微信登录，才能接收微信通知", icon: "none" });
      } else if (resp?.reason === "wechat_not_configured") {
        this.setData({ subscribing: false });
        wx.showToast({ title: "服务端暂未配置通知，请保持页面等待", icon: "none" });
      } else {
        this.setData({ subscribing: false });
        wx.showToast({ title: "提醒暂未生效，请保持页面等待", icon: "none" });
      }
    } catch (err: any) {
      this.setData({ subscribing: false });
      if (err && err.status === 404) {
        wx.showToast({ title: "服务端通知接口尚未更新，请保持页面等待", icon: "none" });
      } else {
        wx.showToast({ title: "提醒登记失败，请保持页面等待或重试", icon: "none" });
      }
    }
  },

  async onEditDraft() {
    if (this.data.canceling) return;
    this.setData({ canceling: true });
    try {
      if (this.data.jobId) await cancelJob(this.data.jobId);
      const draft = readDiaryDraft(diaryDraftKey());
      writeDiaryDraft(diaryDraftKey(), Object.assign({}, draft, {
        text: this.data.draftText || draft.text || "",
        status: "text-draft",
        jobId: "",
        updatedAt: Date.now(),
      }));
      this._pollGen++;
      wx.navigateBack({ fail: () => wx.redirectTo({ url: "/pages/record/index" }) });
    } catch (error: any) {
      this.setData({ canceling: false });
      wx.showToast({ title: error?.message || "暂时无法返回编辑", icon: "none" });
    }
  },
});

// 仅在生成完成后清理本地草稿；失败态必须保留，以便恢复。
function findAndDeleteDraft(page: any) {
  invalidateDiaryCache();
  try {
    removeDiaryDraft(diaryDraftKey());
  } catch (e) {
    /* ignore */
  }
  void page;
}
