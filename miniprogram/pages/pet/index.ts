import { petSession } from "../../utils/petSession";
import { normalizeChatInput, submittedChatText } from "../../utils/chatInput";
import { scrollChatToLatest, cancelChatScroll } from "../../utils/chatScroll";
// pages/pet/index.ts - 萌宠独立页（案例屏 3：快捷聊天）
// 聊天、写日记（录音）、写下愿望
import { getCompanionGrowth, getPetStatus, getSessionScope, getWeeklyLetter, WeeklyLetter } from "../../utils/api";
import { getNavInfo } from "../../utils/nav";
import { enableHomeShareMenu, homeShareHandlers } from "../../utils/homeShare";

const { parseHandoff } = require("../../utils/agent-handoff");

interface ChatMsg {
  id: string;
  role: "user" | "pet";
  content: string;
}

const initNav = getNavInfo();

Page({
  ...homeShareHandlers,
  keyboardHeightListener: null as null | ((res: { height: number }) => void),

  data: {
    statusBarHeight: initNav.statusBarHeight,
    navBarHeight: initNav.navBarHeight,
    navRightPadding: initNav.navRightPadding,
    inputValue: "",
    inputCursor: 0,
    messages: [] as ChatMsg[],
    loading: false,
    letterLoading: false,
    petName: "Vonnie",
    greeting: "今天过得怎么样？慢慢说，我在听。",
    petStatus: "ready",
    petStatusLabel: "在这儿陪你",
    companionStage: "初遇小狗",
    unlockedItem: "",
    scrollTop: 0,
    dateLabel: "",
    keyboardHeight: 0,
    composerStyle: "",
    viewportStyle: "",
    scrollEndId: "",
    bottomAnchorId: "chat-bottom-0",
    weeklyLetterBanner: null as WeeklyLetter | null,
    weeklyLetterDays: 7,
    weeklyLetterLoading: false,
  },

  unsubscribeChat: null as null | (() => void),
  _scrolledOnce: false,
  pendingWeeklyLetterDays: 0,
  weeklyLetterRequest: 0,

  onLoad(options: Record<string, string | undefined> = {}) {
    enableHomeShareMenu();
    const handoff = parseHandoff({ path: "/pages/pet/index", query: options });
    if (handoff?.showWeeklyLetter) {
      this.pendingWeeklyLetterDays = handoff.days || 7;
    }
    const nav = getNavInfo();
    const now = new Date();
    const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
    const patch: Record<string, any> = {
      dateLabel: `${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()]}`,
      messages: [],
    };
    if (this.data.statusBarHeight !== nav.statusBarHeight) patch.statusBarHeight = nav.statusBarHeight;
    if (this.data.navBarHeight !== nav.navBarHeight) patch.navBarHeight = nav.navBarHeight;
    if (this.data.navRightPadding !== nav.navRightPadding) patch.navRightPadding = nav.navRightPadding;
    this.setData(patch);
    this.keyboardHeightListener = (res: { height: number }) => {
      this.applyKeyboardHeight(res && res.height);
    };
    if (typeof wx.onKeyboardHeightChange === "function") {
      wx.onKeyboardHeightChange(this.keyboardHeightListener);
    }
    this.unsubscribeChat = petSession.subscribe((state: any) => this.setData({ ...state }, () => this.scrollToLatest()));
  },

  onShow() {
    petSession.sync();
    if (!this._scrolledOnce) {
      this._scrolledOnce = true;
      this.scrollToLatest();
    }
    const app = getApp();
    if (app && app.globalData) {
      app.globalData.activeTab = 2;
    }
    const tab = typeof this.getTabBar === "function" ? this.getTabBar() : null;
    if (tab && typeof tab.setSelected === "function") {
      tab.setSelected(2);
    }
    if (tab && typeof tab.setHidden === "function") {
      tab.setHidden(false);
    }
    this.loadPetStatus();
    this.loadCompanionGrowth();
    this.consumeAgentHandoff();
  },

  onReady() {
    this.consumeAgentHandoff();
  },

  consumeAgentHandoff() {
    const state = getApp<any>()?.globalData?.agentHandoffState;
    const id = typeof this.getPageId === "function" ? this.getPageId() : undefined;
    const target = state?.take(id, "pages/pet/index");
    const days = target?.showWeeklyLetter ? (target.days || 7) : this.pendingWeeklyLetterDays;
    this.pendingWeeklyLetterDays = 0;
    if (days > 0) {
      this.loadWeeklyLetterBanner(days);
    }
  },

  async loadWeeklyLetterBanner(days = 7) {
    const safeDays = Math.min(30, Math.max(1, Number(days) || 7));
    const request = ++this.weeklyLetterRequest;
    const initialScope = getSessionScope();
    this.setData({ weeklyLetterBanner: null, weeklyLetterLoading: true, weeklyLetterDays: safeDays });
    const app = getApp<any>();
    if (!app.globalData.currentUser) {
      try { await app.initSession(); } catch {}
    }
    try {
      const owner = getSessionScope();
      if (!owner || (initialScope && initialScope !== owner) || request !== this.weeklyLetterRequest) return;
      const letter = await getWeeklyLetter(safeDays);
      if (request !== this.weeklyLetterRequest || owner !== getSessionScope()) return;
      if (letter) {
        this.setData({ weeklyLetterBanner: letter });
        if (letter.companion_growth) {
          const items = letter.companion_growth.unlocked_items || [];
          this.setData({
            companionStage: letter.companion_growth.stage || this.data.companionStage,
            unlockedItem: items.length ? items[items.length - 1] : this.data.unlockedItem,
          });
        }
      }
    } catch {
    } finally {
      if (request === this.weeklyLetterRequest) this.setData({ weeklyLetterLoading: false });
    }
  },

  onDismissWeeklyLetter() {
    this.weeklyLetterRequest++;
    this.setData({ weeklyLetterBanner: null, weeklyLetterLoading: false });
  },

  onHide() {
    this.onDismissWeeklyLetter();
    cancelChatScroll(this);
    this.restoreTabBar();
  },

  onUnload() {
    this.weeklyLetterRequest++;
    cancelChatScroll(this);
    this.unsubscribeChat?.();
    this.restoreTabBar();
    if (this.keyboardHeightListener && typeof wx.offKeyboardHeightChange === "function") {
      wx.offKeyboardHeightChange(this.keyboardHeightListener);
    }
    this.keyboardHeightListener = null;
  },

  restoreTabBar() {
    const tab = typeof this.getTabBar === "function" ? this.getTabBar() : null;
    if (tab && typeof tab.setHidden === "function") tab.setHidden(false);
    if (this.data.keyboardHeight) this.setData({ keyboardHeight: 0, composerStyle: "", viewportStyle: "" });
  },

  onKeyboardHeightChange(e: any) {
    this.applyKeyboardHeight(e.detail && e.detail.height);
  },

  applyKeyboardHeight(rawHeight: number) {
    const height = Math.max(0, Number(rawHeight) || 0);
    const tab = typeof this.getTabBar === "function" ? this.getTabBar() : null;
    if (tab && typeof tab.setHidden === "function") tab.setHidden(height > 0);
    this.setData({
      keyboardHeight: height,
      composerStyle: height > 0 ? `bottom:${height}px;` : "",
      viewportStyle: height > 0 ? `height:calc(100vh - ${height}px);padding-bottom:0;` : "",
    }, () => this.scrollToLatest());
  },

  scrollToLatest() {
    scrollChatToLatest(this, wx.nextTick);
  },

  onInputBlur(e?: { detail?: { cursor?: number } }) {
    const cursor = e?.detail?.cursor;
    if (typeof cursor === "number" && cursor >= 0) this.setData({ inputCursor: cursor });
    // 部分 Android 输入法收起时不回传高度 0；失焦后强制清理旧位移。
    setTimeout(() => {
      const tab = typeof this.getTabBar === "function" ? this.getTabBar() : null;
      if (tab && typeof tab.setHidden === "function") tab.setHidden(false);
      this.applyKeyboardHeight(0);
    }, 160);
  },

  // 展示层：把技术态文案柔化为陪伴语气（不改业务语义）
  softStatusLabel(raw: string): string {
    const s = (raw || "").trim();
    if (!s) return "";
    const key = s.toLowerCase();
    const map: Record<string, string> = {
      ready: "在这儿陪你",
      idle: "在这儿陪你",
      online: "在这儿陪你",
      ok: "在这儿陪你",
      available: "在这儿陪你",
      busy: "正在想你说的话",
      thinking: "正在想你说的话",
      typing: "正在想你说的话",
      offline: "稍稍打个盹",
    };
    if (map[key]) return map[key];
    // 已是中文则原样展示
    if (/[一-鿿]/.test(s)) return s;
    return "在这儿陪你";
  },

  // 消费 /pet/status：更新问候与状态文案（失败不阻断聊天）
  async loadPetStatus() {
    try {
      const res = await getPetStatus(this.data.petName || "Vonnie");
      const status = res.status || "";
      const nextLabel = this.softStatusLabel(status);
      const nextGreeting = res.greeting || this.data.greeting;
      const patch: Record<string, any> = {};
      if (this.data.petStatus !== status) patch.petStatus = status;
      if (this.data.petStatusLabel !== nextLabel) patch.petStatusLabel = nextLabel;
      if (this.data.greeting !== nextGreeting) patch.greeting = nextGreeting;
      if (Object.keys(patch).length > 0) this.setData(patch);
    } catch (e) {
      console.warn("Load pet status failed:", e);
    }
  },

  onInput(e: WechatMiniprogram.Input) {
    const draft = normalizeChatInput(e.detail.value, e.detail.cursor);
    this.setData(draft);
    return draft.inputValue;
  },

  onInputFocus() {
    this.scrollToLatest();
  },

  // 快捷 chip：「陪陪我」真正发消息给小狗
  onSelectTag(e: WechatMiniprogram.BaseEvent) {
    const text = e.currentTarget.dataset.text;
    this.sendMessage(text);
  },

  // 「写日记」芯片 → 录音倾诉
  onChipWriteDiary() {
    wx.navigateTo({ url: "/pages/record/index" });
  },

  // 「我有点想说」与日记记录使用同一条真实录音链路。
  onChipWish() {
    wx.navigateTo({ url: "/pages/record/index" });
  },

  // 书架入口
  onOpenBookshelf() {
    wx.navigateTo({ url: "/pages/bookshelf/index" });
  },

  async onSend(e?: any) {
    const draftAtSubmit = this.data.inputValue;
    const text = submittedChatText(e, this.data.inputValue);
    if (!text || this.data.loading) return;
    const app = getApp<any>();
    if (!app.globalData.currentUser) await app.initSession();
    if (!app.globalData.currentUser) {
      wx.showToast({ title: "暂时无法连接，请稍后重试", icon: "none" });
      return;
    }
    if (this.data.loading) return;
    if (this.data.inputValue === draftAtSubmit) this.setData({ inputValue: "", inputCursor: 0 });
    await this.sendMessage(text);
  },

  async sendMessage(text: string) {
    try { await petSession.send(text, { pet_name: this.data.petName }); }
    catch (error: any) { wx.showToast({ title: error.message || "发送失败", icon: "none" }); }
  },

  onRetryMessage(e: WechatMiniprogram.BaseEvent) {
    petSession.send("", { pet_name: this.data.petName }, e.currentTarget.dataset.id).catch((error: any) => wx.showToast({ title: error.message, icon: "none" }));
  },

  async loadCompanionGrowth() {
    const growth = await getCompanionGrowth();
    if (!growth) return;
    const latestItem = growth.unlocked_items?.length ? growth.unlocked_items[growth.unlocked_items.length - 1] : "";
    const nextStage = growth.stage || "初遇小狗";
    const patch: Record<string, any> = {};
    if (this.data.companionStage !== nextStage) patch.companionStage = nextStage;
    if (this.data.unlockedItem !== latestItem) patch.unlockedItem = latestItem;
    if (Object.keys(patch).length > 0) this.setData(patch);
  },

  async onOpenWeeklyLetter() {
    if (this.data.loading || this.data.letterLoading) return;
    const app = getApp<any>();
    if (!app.globalData.currentUser) {
      try { await app.initSession(); } catch {}
    }
    this.setData({ letterLoading: true });
    this.scrollToLatest();
    let letter: Awaited<ReturnType<typeof getWeeklyLetter>> = null;
    try {
      letter = await getWeeklyLetter(7);
    } finally {
      this.setData({ letterLoading: false });
    }
    if (!letter) {
      wx.showToast({ title: "暂时没取到本周来信", icon: "none" });
      return;
    }
    const content = `${letter.title}\n${letter.letter_body}\n${letter.closing_note}`;
    petSession.appendLocalExchange("看看本周来信", {
      content,
      kind: "weekly_letter",
      letter,
    });
    if (letter.companion_growth) {
      const items = letter.companion_growth.unlocked_items || [];
      this.setData({
        companionStage: letter.companion_growth.stage || this.data.companionStage,
        unlockedItem: items.length ? items[items.length - 1] : this.data.unlockedItem,
      });
    }
    this.scrollToLatest();
  },

  onClearChat() {
    wx.showModal({ title: "清空聊天记录", content: "将清空本机当前账号的萌宠聊天记录。日记不受影响。", success: (res) => { if (res.confirm) petSession.clear(); } });
  },

});
