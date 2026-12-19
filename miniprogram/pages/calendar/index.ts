// pages/calendar/index.ts - 回忆日历（日记子页）
// Q&A-FIX(P1)：真实年月网格 + hasDiary/当日卡片全部来自 listDiaries 聚合，禁止硬编码日期。
// 顶部返回回到手帐根页；点日期进该日对应日记。
import { authenticatedMediaUrl, thumbnailUrl, getAccessToken, getSavedUser, listDiaries, DiaryItem, getSessionScope, subscribeDiaryUpdates } from "../../utils/api";
import type { IAppOption } from "../../app";

import { summarizeMoods } from "../../utils/moodSummary";

interface CalendarDay {
  id: string;
  day: number;
  lunar: string;
  isCurrentMonth: boolean;
  isSelected: boolean;
  hasDiary: boolean;
  cover?: string;
}

interface DayMemory {
  id: string;
  title: string;
  mood: string;
  time: string;
  image_url: string;
  summary: string;
  imageCount: number;
}

// 本地日历 YYYY-MM-DD
function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

import { getNavInfo } from "../../utils/nav";
import { enableHomeShareMenu, homeShareHandlers } from "../../utils/homeShare";

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

Page({
  ...homeShareHandlers,
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    navRightPadding: 96,
    year: 2026,
    month: 9,
    monthOptions: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
    selectedDate: 5,
    todayKey: "",
    summaryDays: 0,
    moodStats: null as ReturnType<typeof summarizeMoods> | null,
    calendarDays: [] as CalendarDay[],
    currentMonthDiaries: 0 as number,
    dayMemories: [] as DayMemory[],
    coverPlaceholder: "/assets/images/voonie/vonnie-writing-desk-hd.jpg",
    loading: true,
    failed: false,
    scrollTop: 0,
  },

  // 后端按业务 entry_date 聚合：key -> DiaryItem[]
  diariesByDate: {} as Record<string, DiaryItem[]>,
  allDiaries: [] as DiaryItem[],
  _initedOnce: false as boolean,
  fetchRevision: 0,
  renderRevision: 0,
  thumbRevision: 0,
  thumbTimer: null as ReturnType<typeof setTimeout> | null,
  diariesScope: getSessionScope(),
  stateTimer: null as ReturnType<typeof setTimeout> | null,
  pendingState: null as Record<string, number> | null,
  currentScrollTop: null as number | null,
  stopUpdates: null as null | (() => void),
  stateKey: "voling_calendar_state",

  agentEntry: false,
  authRedirecting: false,

  onLoad(query: { days?: string; date?: string; fromAgent?: string } = {}) {
    this.agentEntry = query.fromAgent === "1";
    this.stopUpdates = subscribeDiaryUpdates(() => this.fetchDiaries());
    enableHomeShareMenu();
    const nav = getNavInfo();
    const now = new Date();
    const saved = wx.getStorageSync(this.stateKey) || {};
    this.setData({
      statusBarHeight: nav.statusBarHeight,
      navBarHeight: nav.navBarHeight,
      navRightPadding: nav.navRightPadding,
      year: Number(saved.year) || now.getFullYear(),
      month: Number(saved.month) || now.getMonth() + 1,
      selectedDate: Number(saved.selectedDate) || now.getDate(),
      scrollTop: Number(saved.scrollTop) || 0,
      todayKey: toDateKey(now),
    });
    if (this.agentEntry && !query.date && /^(?:[1-9]|[1-8]\d|90)$/.test(query.days || "")) {
      this.setData({ summaryDays: Number(query.days), scrollTop: 0 });
    }
    const requested = query.date;
    if (typeof requested === "string" && /^\d{4}-\d{2}-\d{2}$/.test(requested)) {
      const [year, month, selectedDate] = requested.split("-").map(Number);
      const check = new Date(year, month - 1, selectedDate);
      if (year >= 1900 && year <= 2100 && check.getFullYear() === year && check.getMonth() === month - 1 && check.getDate() === selectedDate) {
        this.setData({ year, month, selectedDate, scrollTop: 0 });
      }
    }
    this.consumeAgentHandoff();
    this.generateCalendar();
    this.fetchDiaries();
  },

  consumeAgentHandoff() {
    const state = getApp<IAppOption>().globalData.agentHandoffState;
    // Prefer the platform pageId, matching the official demo's takeAgentHandoff.
    let pageId: string | number | undefined;
    try {
      pageId = typeof this.getPageId === "function" ? this.getPageId() : undefined;
    } catch (e) {
      pageId = undefined;
    }
    const target = state && state.take(pageId, "pages/calendar/index");
    if (!target) return;
    this.agentEntry = this.agentEntry || !!target.fromAgent;
    const allowed = !this.agentEntry || this.ensureAgentHistoryAccount();
    this.setData({ summaryDays: target.days || 0, scrollTop: 0, moodStats: null });
    if (target.days && allowed && this.diariesScope === getSessionScope()) this.updateMoodStats();
    if (target.date) {
      const [year, month, selectedDate] = target.date.split("-").map(Number);
      const calendarState = this.generateCalendar({ year, month, selectedDate }, false);
      if (allowed) this.renderTodayMemories({ ...calendarState, loading: this.data.loading });
    }
    if (state) state.stage = "calendar_date_applied";
  },

  onReady() {
    this.consumeAgentHandoff();
  },

  updateMoodStats() {
    const days = this.data.summaryDays;
    if (!days) return;
    const rows = this.allDiaries.filter(Boolean).map(d => ({
      date: this.diaryDateKey(d), mood: String(d.mood || "").trim() || "平静",
    }));
    this.setData({ moodStats: summarizeMoods(days, rows) });
  },

  showCalendar() {
    if (!this.data.summaryDays) return;
    this.setData({ summaryDays: 0, moodStats: null });
    this.generateCalendar();
    this.renderTodayMemories();
  },

  ensureAgentHistoryAccount() {
    if (!this.agentEntry) return true;
    if (getAccessToken()) return true;
    // Unauthenticated session: render empty calendar without hijacking to auth.
    this.fetchRevision += 1;
    this.renderRevision += 1;
    this.allDiaries = [];
    this.diariesByDate = {};
    this.setData({ moodStats: null, dayMemories: [], loading: false, failed: false });
    return false;
  },

  onShow() {
    this.consumeAgentHandoff();
    // 回忆日历属于日记模块的子页，不占用根 Tab。
    // 首次 onLoad 已请求数据，后续回到页面时刷新。
    if (this._initedOnce) {
      this.fetchDiaries();
    }
    this._initedOnce = true;
  },

  // 拉取用户日记并按本地日期聚合（禁止硬编码日期标记）
  async fetchDiaries() {
    if (!this.ensureAgentHistoryAccount()) return;
    const scope = getSessionScope(), revision = ++this.fetchRevision;
    if (scope !== this.diariesScope || !getAccessToken()) {
      this.renderRevision += 1;
      this.diariesScope = scope;
      this.allDiaries = [];
      this.diariesByDate = {};
      this.generateCalendar();
      this.setData({ moodStats: null, dayMemories: [], failed: false });
    }
    if (!getAccessToken()) {
      this.setData({ loading: false, failed: false });
      return;
    }
    this.setData({ loading: true, failed: false });
    try {
      const list = await listDiaries(this.agentEntry);
      if (scope !== getSessionScope() || revision !== this.fetchRevision) return;
      this.allDiaries = Array.isArray(list) ? list : [];
      const map: Record<string, DiaryItem[]> = {};
      for (const d of this.allDiaries) {
        if (!d) continue;
        const key = this.diaryDateKey(d);
        if (!key) continue;
        if (!map[key]) map[key] = [];
        map[key].push(d);
      }
      this.diariesByDate = map;
      this.updateMoodStats();
      if (this.data.summaryDays) {
        this.setData({ loading: false, dayMemories: [] });
        return;
      }
      this.generateCalendar();
      this.renderTodayMemories();
    } catch (e) {
      if (scope !== getSessionScope() || revision !== this.fetchRevision) return;
      console.warn("Fetch diaries error:", e);
      this.renderRevision += 1;
      this.setData({ loading: false, failed: true, moodStats: null, dayMemories: [] });
    }
  },
  onHide() { this.renderRevision += 1; if (this.thumbTimer !== null) { clearTimeout(this.thumbTimer); this.thumbTimer = null; } this.flushState(); },
  onUnload() { this.fetchRevision += 1; this.renderRevision += 1; this.thumbRevision += 1; if (this.thumbTimer !== null) { clearTimeout(this.thumbTimer); this.thumbTimer = null; } this.stopUpdates?.(); this.flushState(); },

  // 优先使用用户记录时提交的业务日期和时区；旧数据才回退 created_at。
  diaryDateKey(d: DiaryItem): string {
    const iso = d.entry_date || d.created_at || "";
    if (!iso) return "";
    const dateOnly = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateOnly) return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
    const t = new Date(iso);
    if (Number.isNaN(t.getTime())) return "";
    const tz = d.timezone || "Asia/Shanghai";
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(t);
      const year = parts.find((part) => part.type === "year")?.value;
      const month = parts.find((part) => part.type === "month")?.value;
      const day = parts.find((part) => part.type === "day")?.value;
      if (year && month && day) return `${year}-${month}-${day}`;
    } catch (_) {}
    if (tz !== "Asia/Shanghai") return "";
    const shanghai = new Date(t.getTime() + 8 * 60 * 60 * 1000);
    return `${shanghai.getUTCFullYear()}-${pad(shanghai.getUTCMonth() + 1)}-${pad(shanghai.getUTCDate())}`;
  },

  // 依据当前 year/month 生成完整月历网格（含上月/下月占位）
  generateCalendar(patch: { year?: number; month?: number; selectedDate?: number } = {}, publish = true) {
    const { year, month, selectedDate } = { ...this.data, ...patch };
    const first = new Date(year, month - 1, 1);
    const startWeekday = first.getDay(); // 0-6
    const daysInMonth = new Date(year, month, 0).getDate();

    const cells: CalendarDay[] = [];

    // 上月占位
    const prevDaysInMonth = new Date(year, month - 1, 0).getDate();
    for (let i = startWeekday - 1; i >= 0; i--) {
      const day = prevDaysInMonth - i;
      cells.push({
        id: `prev-${year}-${day}`,
        day,
        lunar: "",
        isCurrentMonth: false,
        isSelected: false,
        hasDiary: false,
      });
    }

    // 当月
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${year}-${pad(month)}-${pad(d)}`;
      const diaries = this.diariesByDate[key] || [];
      cells.push({
        id: `cur-${key}`,
        day: d,
        lunar: "",
        isCurrentMonth: true,
        isSelected: d === selectedDate,
        hasDiary: diaries.length > 0,
        cover: "",
      });
    }

    // 下月补齐 7 列（至多 6 行）
    let nextDay = 1;
    while (cells.length % 7 !== 0) {
      cells.push({
        id: `next-${year}-${month}-${nextDay}`,
        day: nextDay,
        lunar: "",
        isCurrentMonth: false,
        isSelected: false,
        hasDiary: false,
      });
      nextDay++;
    }

    const monthPrefix = `${year}-${pad(month)}-`;
    const currentMonthDiaries = Object.keys(this.diariesByDate).filter((key) => key.startsWith(monthPrefix)).length;
    const view = { ...patch, calendarDays: cells, loading: false, currentMonthDiaries };
    if (publish) {
      this.setData(view, () => {
        if (this.thumbTimer !== null) clearTimeout(this.thumbTimer);
        this.thumbTimer = setTimeout(() => {
          this.thumbTimer = null;
          this.loadCalendarThumbnails(cells, year, month);
        }, 0);
      });
    }
    return view;
  },

  loadCalendarThumbnails(cells: CalendarDay[], year: number, month: number) {
    if (typeof thumbnailUrl !== "function" || !getAccessToken()) return;
    const scope = getSessionScope();
    const rev = ++this.thumbRevision;
    cells.forEach(async (cell, idx) => {
      if (!cell.isCurrentMonth || !cell.hasDiary) return;
      const key = `${year}-${pad(month)}-${pad(cell.day)}`;
      const diaries = this.diariesByDate[key] || [];
      const diaryWithPanel = diaries.find((d) => d?.panels?.[0]?.image_url);
      const source = diaryWithPanel?.panels?.[0]?.image_url;
      if (!source) return;
      try {
        const thumb = await authenticatedMediaUrl(thumbnailUrl(source));
        if (
          !thumb
          || rev !== this.thumbRevision
          || scope !== getSessionScope()
          || !getAccessToken()
          || this.data.year !== year
          || this.data.month !== month
          || this.data.calendarDays[idx]?.id !== cell.id
        ) {
          return;
        }
        this.setData({ [`calendarDays[${idx}].cover`]: thumb });
      } catch {
        // Keep date number visible when thumbnail fails.
      }
    });
  },

  // 渲染当前选中日期对应的回忆卡
  renderTodayMemories(patch: { year?: number; month?: number; selectedDate?: number; calendarDays?: CalendarDay[]; loading?: boolean; currentMonthDiaries?: number } = {}) {
    const scope = getSessionScope(), revision = ++this.renderRevision;
    if (scope !== this.diariesScope || !getAccessToken()) {
      this.diariesScope = scope;
      this.allDiaries = [];
      this.diariesByDate = {};
      const calendar = this.generateCalendar(patch, false);
      this.setData({ ...calendar, moodStats: null, dayMemories: [], failed: false });
      return;
    }
    const { year, month, selectedDate } = { ...this.data, ...patch };
    const key = `${year}-${pad(month)}-${pad(selectedDate)}`;
    const diaries = [...(this.diariesByDate[key] || [])].sort((a, b) =>
      new Date(b.entry_date || b.created_at || 0).getTime() - new Date(a.entry_date || a.created_at || 0).getTime()
    );

    const placeholder = this.data.coverPlaceholder;
    const mem: DayMemory[] = diaries.map((d) => ({
      id: d.id,
      title: d.title || "未命名手帐",
      mood: d.mood || "平静",
      time: this.formatTime(d.entry_date || d.created_at),
      image_url: placeholder,
      summary: (d.full_content || d.summary || "").replace(/\s+/g, " ").slice(0, 68),
      imageCount: Array.isArray(d.panels) ? d.panels.filter((panel) => panel.image_url).length : 0,
    }));

    this.setData({
      ...patch,
      dayMemories: mem,
      failed: false,
    }, () => {
      // 原生视图确认日期与文字已一起更新后，才执行可能同步读缓存的媒体逻辑。
      if (revision !== this.renderRevision || scope !== getSessionScope() || !getAccessToken()) return;
      diaries.forEach(async (diary, index) => {
        const source = diary.panels?.[0]?.image_url;
        if (!source) return;
        try {
          const url = await authenticatedMediaUrl(source);
          const selected = `${this.data.year}-${pad(this.data.month)}-${pad(this.data.selectedDate)}`;
          if (!url || scope !== getSessionScope() || !getAccessToken()
            || revision !== this.renderRevision || key !== selected
            || this.data.dayMemories[index]?.id !== diary.id) return;
          this.setData({ [`dayMemories[${index}].image_url`]: url });
        } catch (_) {
          // 单张图片失败保留本地占位，不影响当天文字或其它封面。
        }
      });
    });
  },

  onCoverError(e: WechatMiniprogram.BaseEvent) {
    if (this.diariesScope !== getSessionScope() || !getAccessToken()) return;
    const { id, source } = e.currentTarget.dataset;
    const index = this.data.dayMemories.findIndex((item) => item.id === id && item.image_url === source);
    // Ignore events from a card/source that was replaced during date selection.
    if (index < 0 || source === this.data.coverPlaceholder) return;
    this.setData({ [`dayMemories[${index}].image_url`]: this.data.coverPlaceholder });
  },

  formatTime(iso: string): string {
    if (!iso) return "";
    const t = new Date(iso);
    if (Number.isNaN(t.getTime())) return "";
    return `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  },

  onSelectDay(e: WechatMiniprogram.BaseEvent) {
    const { day, isCur } = e.currentTarget.dataset;
    if (isCur === false || isCur === "false") return; // 其它月份占位不可选
    const dayNum = Number(day);
    if (!dayNum || dayNum < 1) return;
    // 更新选中态
    const updated = this.data.calendarDays.map((d) => ({
      ...d,
      isSelected: d.isCurrentMonth && d.day === dayNum,
    }));
    // 日期只负责筛选。即使只有一篇，也先展示当天列表，不自动进入详情。
    this.renderTodayMemories({ selectedDate: dayNum, calendarDays: updated });
    this.persistState({ selectedDate: dayNum });
  },

  onPrevMonth() {
    let { year, month } = this.data;
    month -= 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
    this.switchMonth(year, month);
  },

  onNextMonth() {
    let { year, month } = this.data;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    this.switchMonth(year, month);
  },

  switchMonth(year: number, month: number) {
    // 保持选中到 1 号附近合理范围
    const daysInMonth = new Date(year, month, 0).getDate();
    const selectedDate = Math.min(this.data.selectedDate, daysInMonth);
    const cal = this.generateCalendar({ year, month, selectedDate }, false);
    this.renderTodayMemories(cal);
    if (this.thumbTimer !== null) clearTimeout(this.thumbTimer);
    this.thumbTimer = setTimeout(() => {
      this.thumbTimer = null;
      this.loadCalendarThumbnails(cal.calendarDays, year, month);
    }, 0);
    this.persistState({ year, month, selectedDate });
  },

  onPickYear() {
    const cur = this.data.year;
    const years = [cur - 2, cur - 1, cur, cur + 1].map((y, i) => `${y}年`);
    wx.showActionSheet({
      itemList: years,
      success: (res) => {
        const target = cur - 2 + res.tapIndex;
        this.switchMonth(target, this.data.month);
      },
    });
  },

  onPickMonth() {
    const list = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
    wx.showActionSheet({
      itemList: list,
      success: (res) => {
        this.switchMonth(this.data.year, res.tapIndex + 1);
      },
    });
  },

  onYearPickerChange(e: WechatMiniprogram.CustomEvent) {
    const nextYear = Number(String(e?.detail?.value || "").slice(0, 4));
    if (Number.isInteger(nextYear) && nextYear >= 1900 && nextYear <= 2100) {
      this.switchMonth(nextYear, this.data.month);
    }
  },

  onMonthPickerChange(e: WechatMiniprogram.CustomEvent) {
    const idx = Number(e?.detail?.value);
    if (Number.isInteger(idx) && idx >= 0 && idx < 12) {
      this.switchMonth(this.data.year, idx + 1);
    }
  },

  onOpenDiary(e: WechatMiniprogram.BaseEvent) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/diary/index?id=${id}` });
  },

  onRetryMemories() {
    this.fetchDiaries();
  },

  onWriteSelectedDay() {
    const { year, month, selectedDate } = this.data;
    wx.setStorageSync("voling_record_date", `${year}-${pad(month)}-${pad(selectedDate)}`);
    wx.navigateTo({ url: "/pages/record/index" });
  },

  onCalendarScroll(e: WechatMiniprogram.CustomEvent) {
    const scrollTop = Number((e.detail as any).scrollTop) || 0;
    // scroll-top 只负责首次恢复；滚动回传再 setData 会反向驱动原生滚动。
    this.currentScrollTop = scrollTop;
    this.persistState({ scrollTop });
  },

  persistState(patch: Record<string, number>) {
    this.pendingState = Object.assign({
      year: this.data.year,
      month: this.data.month,
      selectedDate: this.data.selectedDate,
      scrollTop: this.currentScrollTop ?? this.data.scrollTop,
    }, patch);
    if (this.stateTimer !== null) clearTimeout(this.stateTimer);
    this.stateTimer = setTimeout(() => this.flushState(), 250);
  },

  flushState() {
    if (this.stateTimer !== null) clearTimeout(this.stateTimer);
    this.stateTimer = null;
    const state = this.pendingState;
    this.pendingState = null;
    if (!state) return;
    try { wx.setStorageSync(this.stateKey, state); }
    catch (_) { console.warn("Calendar position could not be saved"); }
  },

  onSearchClick() {
    wx.showModal({
      title: "搜索回忆",
      editable: true,
      placeholderText: "输入标题或心情",
      success: (res) => {
        if (!res.confirm) return;
        const query = (res.content || "").trim().toLowerCase();
        if (!query) {
          this.renderTodayMemories();
          return;
        }
        const matched = this.allDiaries.filter((diary) =>
          `${diary.title || ""} ${diary.mood || ""} ${diary.full_content || ""}`.toLowerCase().includes(query)
        );
        if (!matched.length) {
          wx.showToast({ title: "没有找到相关回忆", icon: "none" });
          return;
        }
        wx.navigateTo({ url: `/pages/diary/index?id=${matched[0].id}` });
      },
    });
  },

  // 顶部返回：回到日记 Tab 根页（手帐/日记本）
  onBack() {
    wx.navigateBack({
      fail: () => {
        wx.switchTab({ url: "/pages/diary-home/index" });
      },
    });
  },

  // 引导条：回到手帐体系
  onBackToJournal() {
    wx.navigateBack({
      fail: () => {
        wx.switchTab({ url: "/pages/diary-home/index" });
      },
    });
  },

  onOpenBookshelf() {
    wx.redirectTo({ url: "/pages/bookshelf/index" });
  },
});
