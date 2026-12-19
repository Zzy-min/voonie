// pages/bookshelf/index.ts - 书架 / 绘本架（案例屏：书架入口，分享广场为子入口）
import { getSessionScope, thumbnailUrl, authenticatedMediaUrl, getAccessToken, listDiaries, DiaryItem } from "../../utils/api";
import { getNavInfo } from "../../utils/nav";
import { COMMUNITY_ENABLED } from "../../utils/featureFlags";
import { enableHomeShareMenu, homeShareHandlers } from "../../utils/homeShare";
import { subscribeDiaryUpdates, diarySyncLabel } from "../../utils/api";

const { parseHandoff } = require("../../utils/agent-handoff");
const DEFAULT_EMOTION_FILTERS = ["全部", "开心", "平静", "温柔", "充实", "思考", "疲惫", "难过"];

Page({
  ...homeShareHandlers,
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    navRightPadding: 96,
    books: [] as Array<{
      id: string;
      title: string;
      mood: string;
      image: string;
      date: string;
    }>,
    empty: false,
    failed: false,
    loading: true,
    emotionMode: true,
    emotionFilters: DEFAULT_EMOTION_FILTERS,
    selectedEmotion: "全部",
    activeKeyword: "",
    syncNote: "",
  },

  allDiaries: [] as DiaryItem[],
  displayedDiaries: [] as DiaryItem[],
  visibleCount: 0,
  searchQuery: "",

  agentEntry: false,
  authRedirecting: false,

  onLoad(options: Record<string, string | undefined>) {
    this.agentEntry = options.fromAgent === "1";
    const handoff = parseHandoff({ path: "/pages/bookshelf/index", query: options });
    if (handoff?.mood) this.setData({ selectedEmotion: handoff.mood });
    if (handoff?.keyword) {
      this.searchQuery = handoff.keyword.toLowerCase();
      this.setData({ activeKeyword: handoff.keyword });
    }
    this.stopDiaryUpdates = subscribeDiaryUpdates(() => { this.setData({ syncNote: diarySyncLabel() }); this.loadBookshelf(); });
    enableHomeShareMenu();
    const nav = getNavInfo();
    this.setData({
      statusBarHeight: nav.statusBarHeight,
      navBarHeight: nav.navBarHeight,
      navRightPadding: nav.navRightPadding,
      emotionMode: true,
    });
  },

  onShow() {
    this.consumeAgentHandoff();
    this.loadBookshelf();
  },

  onReady() {
    this.consumeAgentHandoff();
  },

  consumeAgentHandoff() {
    const state = getApp<any>()?.globalData?.agentHandoffState;
    const id = typeof this.getPageId === "function" ? this.getPageId() : undefined;
    const target = state?.take(id, "pages/bookshelf/index");
    if (!target) return;
    this.agentEntry = this.agentEntry || !!target.fromAgent;
    const patch: Record<string, any> = {};
    if (target.mood) patch.selectedEmotion = target.mood;
    if (target.keyword) {
      this.searchQuery = target.keyword.toLowerCase();
      patch.activeKeyword = target.keyword;
    }
    if (Object.keys(patch).length) {
      this.setData(patch, () => this.loadBookshelf());
    }
  },

  onBack() {
    wx.navigateBack({
      delta: 1,
      fail: () => wx.switchTab({ url: "/pages/diary-home/index" }),
    });
  },

  async loadBookshelf() {
    const scope = getSessionScope();
    if (this.bookScope && this.bookScope !== scope) {
      this.allDiaries = [];
      this.displayedDiaries = [];
      this.searchQuery = "";
      this.setData({ books: [], selectedEmotion: "全部", activeKeyword: "" });
    }
    this.bookScope = scope;
    const loadVersion = ++this.bookRevision;
    if (!getAccessToken()) {
      this.allDiaries = [];
      this.displayedDiaries = [];
      this.setData({ books: [], emotionFilters: DEFAULT_EMOTION_FILTERS, empty: true, failed: false, loading: false });
      return;
    }
    this.setData({ loading: true, failed: false });
    try {
      const list = await listDiaries();
      if (scope !== getSessionScope() || loadVersion !== this.bookRevision) return;
      const safeList = Array.isArray(list) ? list : [];
      this.allDiaries = safeList;
      this.displayedDiaries = safeList.filter((item) => (this.data.selectedEmotion === "全部" || item.mood === this.data.selectedEmotion || item.secondary_mood === this.data.selectedEmotion)
        && (!this.searchQuery || `${item.title || ""} ${item.mood || ""}`.toLowerCase().includes(this.searchQuery)));
      const emotionFilters = Array.from(new Set([...DEFAULT_EMOTION_FILTERS, ...safeList.map((item) => item.mood).filter(Boolean)]));
      this.visibleCount = Math.min(Math.max(20, this.visibleCount), this.displayedDiaries.length);
      this.setData({ emotionFilters, syncNote: diarySyncLabel() });
      await this.renderBooks(this.displayedDiaries.slice(0, this.visibleCount));
    } catch (e) {
      if (scope !== getSessionScope() || loadVersion !== this.bookRevision) return;
      console.warn("Load bookshelf failed:", e);
      // 不再伪造数据：展示空态 + 可重试
      this.setData({ books: [], empty: true, failed: true, loading: false });
    }
  },

  bookScope: "",
  bookRevision: 0,
  stopDiaryUpdates: null as null | (() => void),
  onUnload() { this.bookRevision += 1; this.stopDiaryUpdates?.(); },
  async renderBooks(diaries: DiaryItem[], offset = 0) {
    const version = offset ? this.bookRevision : ++this.bookRevision, scope = getSessionScope();
    const books = diaries.map((d) => ({ id: d.id, title: d.title || "未命名手帐", mood: d.mood || "开心", image: "", date: d.date_label || (d.created_at || "").slice(0, 10) }));
    if (offset) {
      const patch: Record<string, typeof books[number]> = {};
      books.forEach((book, i) => { patch[`books[${offset + i}]`] = book; });
      this.setData(patch);
    } else {
      this.setData({ books, empty: books.length === 0, failed: false, loading: false });
    }
    diaries.forEach(async (diary, index) => {
      if (!diary.panels?.[0]?.image_url) return;
      try {
        const image = await authenticatedMediaUrl(thumbnailUrl(diary.panels[0].image_url));
        if (version === this.bookRevision && scope === getSessionScope()) this.setData({ [`books[${offset + index}].image`]: image });
      } catch { /* Keep the title and date visible. */ }
    });
  },

  async onLoadMore() {
    if (this.data.loading || this.visibleCount >= this.displayedDiaries.length || (this.bookScope && this.bookScope !== getSessionScope())) return;
    const offset = this.visibleCount;
    this.visibleCount = Math.min(this.visibleCount + 20, this.displayedDiaries.length);
    await this.renderBooks(this.displayedDiaries.slice(offset, this.visibleCount), offset);
  },

  onRetry() {
    this.setData({ failed: false });
    this.loadBookshelf();
  },

  async onSelectEmotion(e: WechatMiniprogram.BaseEvent) {
    const emotion = String(e.currentTarget.dataset.emotion || "全部");
    this.searchQuery = "";
    const matches = emotion === "全部"
      ? this.allDiaries
      : this.allDiaries.filter((item) => item.mood === emotion || item.secondary_mood === emotion);
    this.displayedDiaries = matches;
    this.visibleCount = Math.min(20, matches.length);
    this.setData({ selectedEmotion: emotion });
    await this.renderBooks(matches.slice(0, this.visibleCount));
  },

  onOpenBook(e: WechatMiniprogram.BaseEvent) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/diary/index?id=${id}` });
  },

  // 分享广场（子入口）
  onOpenSquare() {
    if (!COMMUNITY_ENABLED) return;
    wx.switchTab({ url: "/pages/square/index" });
  },

  // 回忆日历（子入口，双段切换）
  onOpenCalendar() {
    wx.redirectTo({ url: "/pages/calendar/index" });
  },

  onSearch() {
    wx.showModal({
      title: "搜索书架",
      editable: true,
      placeholderText: "输入标题或心情",
      success: async (res) => {
        if (!res.confirm) return;
        const query = (res.content || "").trim().toLowerCase();
        this.searchQuery = query;
        this.setData({ selectedEmotion: "全部" });
        const matches = query ? this.allDiaries.filter((d) => `${d.title} ${d.mood}`.toLowerCase().includes(query)) : this.allDiaries;
        this.displayedDiaries = matches;
        this.visibleCount = Math.min(20, matches.length);
        await this.renderBooks(matches.slice(0, this.visibleCount));
      },
    });
  },
});
