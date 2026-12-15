// pages/diary-home/index.ts - 日记 Tab 根页（直达最新版回忆日历 + 我的书架双段切换）
import {
  authenticatedMediaUrl,
  diarySyncLabel,
  DiaryItem,
  getAccessToken,
  getSessionScope,
  listDiaries,
  subscribeDiaryUpdates,
  thumbnailUrl,
} from "../../utils/api";
import { getNavInfo } from "../../utils/nav";
import { enableHomeShareMenu, homeShareHandlers } from "../../utils/homeShare";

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

interface ShelfBook {
  id: string;
  title: string;
  mood: string;
  image: string;
  date: string;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const initNav = getNavInfo();

function computeDiariesFingerprint(list: DiaryItem[], syncNote: string): string {
  const rows = list.map((d) => [
    d?.id || "",
    d?.entry_date || "",
    d?.created_at || "",
    d?.updated_at || "",
    d?.title || "",
    d?.mood || "",
    d?.panels?.[0]?.image_url || "",
  ].join("|"));
  return `${list.length}::${syncNote}::${rows.join(";;")}`;
}

Page({
  ...homeShareHandlers,
  data: {
    statusBarHeight: initNav.statusBarHeight,
    navBarHeight: initNav.navBarHeight,
    navRightPadding: initNav.navRightPadding,
    activeView: "calendar" as "calendar" | "bookshelf",
    year: 2026,
    month: 12,
    monthOptions: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
    selectedDate: 14,
    todayKey: "",
    calendarDays: [] as CalendarDay[],
    currentMonthDiaries: 0,
    dayMemories: [] as DayMemory[],
    coverPlaceholder: "/assets/images/voonie/vonnie-writing-desk-hd.jpg",
    books: [] as ShelfBook[],
    emotionFilters: ["全部"] as string[],
    selectedEmotion: "全部",
    booksEmpty: true,
    loading: true,
    failed: false,
    syncNote: "",
  },

  diariesByDate: {} as Record<string, DiaryItem[]>,
  allDiaries: [] as DiaryItem[],
  diariesScope: getSessionScope(),
  fetchRevision: 0,
  renderRevision: 0,
  thumbRevision: 0,
  bookRevision: 0,
  thumbTimer: null as ReturnType<typeof setTimeout> | null,
  stopDiaryUpdates: null as null | (() => void),
  stateKey: "voling_calendar_state",
  lastDiaryFingerprint: "",
  _initedOnce: false,

  onLoad() {
    this.stopDiaryUpdates = subscribeDiaryUpdates(() => {
      this.setData({ syncNote: diarySyncLabel() });
      this.fetchDiaries();
    });
    enableHomeShareMenu();
    const nav = getNavInfo();
    const now = new Date();
    let saved: Record<string, any> = {};
    try {
      saved = wx.getStorageSync(this.stateKey) || {};
    } catch {
      saved = {};
    }
    const patch: Record<string, any> = {
      year: Number(saved.year) || now.getFullYear(),
      month: Number(saved.month) || now.getMonth() + 1,
      selectedDate: Number(saved.selectedDate) || now.getDate(),
      todayKey: toDateKey(now),
    };
    if (this.data.statusBarHeight !== nav.statusBarHeight) patch.statusBarHeight = nav.statusBarHeight;
    if (this.data.navBarHeight !== nav.navBarHeight) patch.navBarHeight = nav.navBarHeight;
    if (this.data.navRightPadding !== nav.navRightPadding) patch.navRightPadding = nav.navRightPadding;
    this.setData(patch);
    this.generateCalendar();
    this.fetchDiaries();
  },

  onShow() {
    const app = getApp();
    if (app && app.globalData) {
      app.globalData.activeTab = 1;
    }
    const tab = typeof this.getTabBar === "function" ? this.getTabBar() : null;
    if (tab && typeof tab.setSelected === "function") {
      tab.setSelected(1);
    }
    if (this._initedOnce) {
      this.fetchDiaries();
    }
    this._initedOnce = true;
  },

  onHide() {
    this.renderRevision += 1;
    this.clearThumbTimer();
  },

  onUnload() {
    this.fetchRevision += 1;
    this.renderRevision += 1;
    this.thumbRevision += 1;
    this.bookRevision += 1;
    this.clearThumbTimer();
    this.stopDiaryUpdates?.();
  },

  clearThumbTimer() {
    if (this.thumbTimer !== null) {
      clearTimeout(this.thumbTimer);
      this.thumbTimer = null;
    }
  },

  onSwitchView(e: WechatMiniprogram.BaseEvent) {
    const view = e?.currentTarget?.dataset?.view;
    if (view !== "calendar" && view !== "bookshelf") return;
    if (view === this.data.activeView) return;
    this.setData({ activeView: view });
  },

  async fetchDiaries() {
    const scope = getSessionScope();
    const revision = ++this.fetchRevision;
    if (scope !== this.diariesScope || !getAccessToken()) {
      this.renderRevision += 1;
      this.bookRevision += 1;
      this.diariesScope = scope;
      this.lastDiaryFingerprint = "";
      this.allDiaries = [];
      this.diariesByDate = {};
      this.generateCalendar();
      this.setData({
        dayMemories: [],
        books: [],
        emotionFilters: ["全部"],
        selectedEmotion: "全部",
        booksEmpty: true,
        failed: false,
      });
    }
    if (!getAccessToken()) {
      this.lastDiaryFingerprint = "";
      this.setData({ loading: false, failed: false, booksEmpty: true });
      return;
    }
    const hasExisting = scope === this.diariesScope && this.allDiaries.length > 0;
    if (!hasExisting) {
      this.setData({ loading: true, failed: false });
    }
    try {
      const list = await listDiaries();
      if (scope !== getSessionScope() || revision !== this.fetchRevision) return;
      const safeList = Array.isArray(list) ? list : [];
      const syncNote = diarySyncLabel();
      const fingerprint = computeDiariesFingerprint(safeList, syncNote);
      if (
        hasExisting
        && scope === this.diariesScope
        && fingerprint === this.lastDiaryFingerprint
        && (this.data.calendarDays || []).length > 0
        && !this.data.loading
        && !this.data.failed
      ) {
        return;
      }
      this.lastDiaryFingerprint = fingerprint;
      this.allDiaries = safeList;
      const map: Record<string, DiaryItem[]> = {};
      for (const d of this.allDiaries) {
        if (!d) continue;
        const key = this.diaryDateKey(d);
        if (!key) continue;
        if (!map[key]) map[key] = [];
        map[key].push(d);
      }
      this.diariesByDate = map;
      const emotionFilters = [
        "全部",
        ...Array.from(new Set(this.allDiaries.map((item) => item?.mood).filter(Boolean) as string[])),
      ];
      this.setData({ emotionFilters, syncNote });
      this.generateCalendar();
      this.renderTodayMemories();
      this.renderBooks();
    } catch (e) {
      if (scope !== getSessionScope() || revision !== this.fetchRevision) return;
      console.warn("Diary hub load failed:", e);
      this.lastDiaryFingerprint = "";
      this.renderRevision += 1;
      this.setData({ loading: false, failed: true, dayMemories: [], books: [], booksEmpty: true });
    }
  },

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

  generateCalendar(patch: { year?: number; month?: number; selectedDate?: number } = {}, publish = true) {
    const { year, month, selectedDate } = { ...this.data, ...patch };
    const prevCovers = new Map<string, string>();
    if (this.diariesScope === getSessionScope()) {
      for (const item of this.data.calendarDays || []) {
        if (item?.id && item.cover) prevCovers.set(item.id, item.cover);
      }
    }
    const first = new Date(year, month - 1, 1);
    const startWeekday = first.getDay();
    const daysInMonth = new Date(year, month, 0).getDate();
    const cells: CalendarDay[] = [];

    const prevDaysInMonth = new Date(year, month - 1, 0).getDate();
    for (let i = startWeekday - 1; i >= 0; i--) {
      const day = prevDaysInMonth - i;
      cells.push({
        id: `prev-${year}-${month}-${day}`,
        day,
        lunar: "",
        isCurrentMonth: false,
        isSelected: false,
        hasDiary: false,
        cover: "",
      });
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${year}-${pad(month)}-${pad(d)}`;
      const cellId = `cur-${key}`;
      const diaries = this.diariesByDate[key] || [];
      cells.push({
        id: cellId,
        day: d,
        lunar: "",
        isCurrentMonth: true,
        isSelected: d === selectedDate,
        hasDiary: diaries.length > 0,
        cover: diaries.length > 0 ? (prevCovers.get(cellId) || "") : "",
      });
    }

    let nextDay = 1;
    while (cells.length % 7 !== 0) {
      cells.push({
        id: `next-${year}-${month}-${nextDay}`,
        day: nextDay,
        lunar: "",
        isCurrentMonth: false,
        isSelected: false,
        hasDiary: false,
        cover: "",
      });
      nextDay++;
    }

    const monthPrefix = `${year}-${pad(month)}-`;
    const currentMonthDiaries = Object.keys(this.diariesByDate).filter((key) => key.startsWith(monthPrefix)).length;
    const view = { ...patch, calendarDays: cells, loading: false, currentMonthDiaries };
    if (publish) {
      this.setData(view, () => {
        this.scheduleCalendarThumbnails(cells, year, month);
      });
    }
    return view;
  },

  scheduleCalendarThumbnails(cells: CalendarDay[], year: number, month: number) {
    this.clearThumbTimer();
    this.thumbTimer = setTimeout(() => {
      this.thumbTimer = null;
      this.loadCalendarThumbnails(cells, year, month);
    }, 0);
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
          || this.data.calendarDays[idx]?.cover === thumb
        ) {
          return;
        }
        this.setData({ [`calendarDays[${idx}].cover`]: thumb });
      } catch {
        // Keep date number visible when thumbnail fails.
      }
    });
  },

  renderTodayMemories(patch: {
    year?: number;
    month?: number;
    selectedDate?: number;
    calendarDays?: CalendarDay[];
    loading?: boolean;
    currentMonthDiaries?: number;
  } = {}) {
    const scope = getSessionScope();
    const revision = ++this.renderRevision;
    if (scope !== this.diariesScope || !getAccessToken()) {
      this.diariesScope = scope;
      this.allDiaries = [];
      this.diariesByDate = {};
      const cal = this.generateCalendar(patch, false);
      this.setData({ ...cal, dayMemories: [], failed: false });
      return;
    }
    const { year, month, selectedDate } = { ...this.data, ...patch };
    const key = `${year}-${pad(month)}-${pad(selectedDate)}`;
    const diaries = [...(this.diariesByDate[key] || [])].sort((a, b) =>
      new Date(b.entry_date || b.created_at || 0).getTime() - new Date(a.entry_date || a.created_at || 0).getTime()
    );
    const placeholder = this.data.coverPlaceholder;
    const prevImages = new Map<string, string>();
    if (scope === this.diariesScope) {
      for (const item of this.data.dayMemories || []) {
        if (item?.id && item.image_url && item.image_url !== placeholder) {
          prevImages.set(item.id, item.image_url);
        }
      }
    }
    const mem: DayMemory[] = diaries.map((d) => ({
      id: d.id,
      title: d.title || "未命名手帐",
      mood: d.mood || "平静",
      time: this.formatTime(d.created_at),
      image_url: prevImages.get(d.id) || placeholder,
      summary: (d.full_content || d.summary || "").replace(/\s+/g, " ").slice(0, 68),
      imageCount: Array.isArray(d.panels) ? d.panels.filter((panel) => panel.image_url).length : 0,
    }));

    this.setData({ ...patch, dayMemories: mem, failed: false }, () => {
      if (revision !== this.renderRevision || scope !== getSessionScope() || !getAccessToken()) return;
      diaries.forEach(async (diary, index) => {
        const source = diary.panels?.[0]?.image_url;
        if (!source) return;
        try {
          const url = await authenticatedMediaUrl(source);
          const selected = `${this.data.year}-${pad(this.data.month)}-${pad(this.data.selectedDate)}`;
          if (
            !url
            || scope !== getSessionScope()
            || !getAccessToken()
            || revision !== this.renderRevision
            || key !== selected
            || this.data.dayMemories[index]?.id !== diary.id
            || this.data.dayMemories[index]?.image_url === url
          ) {
            return;
          }
          this.setData({ [`dayMemories[${index}].image_url`]: url });
        } catch {
          // Keep placeholder visible on cover load error.
        }
      });
    });
  },

  renderBooks() {
    const scope = getSessionScope();
    const rev = ++this.bookRevision;
    const selectedEmotion = this.data.selectedEmotion || "全部";
    const filtered = this.allDiaries.filter((item) =>
      selectedEmotion === "全部" || item.mood === selectedEmotion || item.secondary_mood === selectedEmotion
    );
    const prevBookImages = new Map<string, string>();
    if (scope === this.diariesScope) {
      for (const item of this.data.books || []) {
        if (item?.id && item.image) prevBookImages.set(item.id, item.image);
      }
    }
    const books: ShelfBook[] = filtered.slice(0, 30).map((d) => ({
      id: d.id,
      title: d.title || "未命名手帐",
      mood: d.mood || "开心",
      image: prevBookImages.get(d.id) || "",
      date: d.date_label || (d.created_at || "").slice(0, 10),
    }));
    this.setData({ books, booksEmpty: books.length === 0 });
    if (!getAccessToken() || typeof thumbnailUrl !== "function") return;
    filtered.slice(0, 30).forEach(async (diary, index) => {
      const src = diary.panels?.[0]?.image_url;
      if (!src) return;
      try {
        const image = await authenticatedMediaUrl(thumbnailUrl(src));
        if (
          rev === this.bookRevision
          && scope === getSessionScope()
          && this.data.books[index]?.id === diary.id
          && this.data.books[index]?.image !== image
        ) {
          this.setData({ [`books[${index}].image`]: image });
        }
      } catch {
        // Keep book title and date visible.
      }
    });
  },

  onSelectEmotion(e: WechatMiniprogram.BaseEvent) {
    const emotion = String(e?.currentTarget?.dataset?.emotion || "全部");
    this.setData({ selectedEmotion: emotion });
    this.renderBooks();
  },

  onCoverError(e: WechatMiniprogram.BaseEvent) {
    if (this.diariesScope !== getSessionScope() || !getAccessToken()) return;
    const { id, source } = e.currentTarget.dataset;
    const index = this.data.dayMemories.findIndex((item) => item.id === id && item.image_url === source);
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
    if (isCur === false || isCur === "false") return;
    const dayNum = Number(day);
    if (!dayNum || dayNum < 1) return;
    const updated = this.data.calendarDays.map((d) => ({
      ...d,
      isSelected: d.isCurrentMonth && d.day === dayNum,
    }));
    this.renderTodayMemories({ selectedDate: dayNum, calendarDays: updated });
    this.persistCalendarState(this.data.year, this.data.month, dayNum);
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
    const daysInMonth = new Date(year, month, 0).getDate();
    const selectedDate = Math.min(this.data.selectedDate, daysInMonth);
    const cal = this.generateCalendar({ year, month, selectedDate }, false);
    this.renderTodayMemories(cal);
    this.scheduleCalendarThumbnails(cal.calendarDays, year, month);
    this.persistCalendarState(year, month, selectedDate);
  },

  persistCalendarState(year: number, month: number, selectedDate: number) {
    try {
      wx.setStorageSync(this.stateKey, { year, month, selectedDate });
    } catch {
      // ignore storage quota errors
    }
  },

  onPickYear() {
    const cur = this.data.year;
    const years = [cur - 2, cur - 1, cur, cur + 1].map((y) => `${y}年`);
    wx.showActionSheet({
      itemList: years,
      success: (res) => {
        this.switchMonth(cur - 2 + res.tapIndex, this.data.month);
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

  onSearchClick() {
    wx.showModal({
      title: "搜索回忆",
      editable: true,
      placeholderText: "输入标题或心情",
      success: (res) => {
        if (!res.confirm) return;
        const query = (res.content || "").trim().toLowerCase();
        if (!query) return;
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

  onOpenDiary(e: WechatMiniprogram.BaseEvent) {
    const id = e?.currentTarget?.dataset?.id;
    if (!id) return;
    wx.navigateTo({ url: `/pages/diary/index?id=${id}` });
  },

  onOpenBook(e: WechatMiniprogram.BaseEvent) {
    const id = e?.currentTarget?.dataset?.id;
    if (!id) return;
    wx.navigateTo({ url: `/pages/diary/index?id=${id}` });
  },

  onWriteSelectedDay() {
    const { year, month, selectedDate } = this.data;
    try {
      wx.setStorageSync("voling_record_date", `${year}-${pad(month)}-${pad(selectedDate)}`);
    } catch {
      // ignore
    }
    wx.navigateTo({ url: "/pages/record/index" });
  },

  onOpenRecord() {
    wx.navigateTo({ url: "/pages/record/index" });
  },

  onRetry() {
    this.setData({ loading: true, failed: false });
    this.fetchDiaries();
  },
});
