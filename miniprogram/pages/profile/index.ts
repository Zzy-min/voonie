// pages/profile/index.ts
import { diaryDraftKey, getAccessToken, getActiveCharacterId, getCurrentUser, getPreferences, logoutUser, listDiaries, setActiveCharacterId, updatePreferences, getSessionScope, getSavedUser } from "../../utils/api";
import { OFFICIAL_CHARACTERS } from "../../utils/officialCharacters";
const CHARACTER_PREVIEW_LIST = OFFICIAL_CHARACTERS.map((item) => ({
  id: `official:${item.id}`,
  name: item.name,
  avatar: item.avatar,
  tag: item.tagline,
}));
import { getNavInfo } from "../../utils/nav";
import { COMMUNITY_ENABLED } from "../../utils/featureFlags";
import { enableHomeShareMenu, homeShareHandlers } from "../../utils/homeShare";
import {
  isDiaryReadyNotifyEnabled,
  setDiaryReadyNotifyEnabled,
  requestDiaryReadySubscribe,
} from "../../utils/subscribe";

const initNav = getNavInfo();

Page({
  ...homeShareHandlers,
  data: {
    statusBarHeight: initNav.statusBarHeight,
    navBarHeight: initNav.navBarHeight,
    navRightPadding: initNav.navRightPadding,
    nickname: "小主人",
    companionDays: 0,
    diaryCount: 0,
    comicCount: 0,
    voiceDays: 0,
    memoryOptIn: true,
    diaryNotifyEnabled: true,
    activeCharacterId: "official:xia",
    characterPreviewList: CHARACTER_PREVIEW_LIST,
    loggedIn: false,
  },

  onLoad() {
    enableHomeShareMenu();
    const nav = getNavInfo();
    const patch: Record<string, any> = {
      diaryNotifyEnabled: isDiaryReadyNotifyEnabled(),
      activeCharacterId: (typeof getActiveCharacterId === "function" ? getActiveCharacterId() : "") || "official:xia",
    };
    if (this.data.statusBarHeight !== nav.statusBarHeight) patch.statusBarHeight = nav.statusBarHeight;
    if (this.data.navBarHeight !== nav.navBarHeight) patch.navBarHeight = nav.navBarHeight;
    if (this.data.navRightPadding !== nav.navRightPadding) patch.navRightPadding = nav.navRightPadding;
    this.setData(patch);
    this.loadUserData();
  },

  onShow() {
    const app = getApp();
    if (app && app.globalData) {
      app.globalData.activeTab = 3;
    }
    const tab = typeof this.getTabBar === "function" ? this.getTabBar() : null;
    if (tab && typeof tab.setSelected === "function") {
      tab.setSelected(3);
    }
    const nextNotify = isDiaryReadyNotifyEnabled();
    const nextCharId = (typeof getActiveCharacterId === "function" ? getActiveCharacterId() : "") || "official:xia";
    const patch: Record<string, any> = {};
    if (this.data.diaryNotifyEnabled !== nextNotify) patch.diaryNotifyEnabled = nextNotify;
    if (this.data.activeCharacterId !== nextCharId) patch.activeCharacterId = nextCharId;
    if (Object.keys(patch).length > 0) this.setData(patch);
    this.loadUserData();
  },

  userDataPending: null as { scope: string; promise: Promise<void> } | null,

  loadUserData(): Promise<void> {
    const scope = getSessionScope();
    if (this.userDataPending?.scope === scope) return this.userDataPending.promise;
    const promise = this.refreshUserData().finally(() => {
      if (this.userDataPending?.promise === promise) this.userDataPending = null;
    });
    this.userDataPending = { scope, promise };
    return promise;
  },

  async refreshUserData() {
    const scope = getSessionScope();
    const loggedIn = Boolean(getAccessToken());
    if (this.data.loggedIn !== loggedIn) this.setData({ loggedIn });
    const saved = getSavedUser();
    if (saved) {
      const nextNick = saved.nickname || "小主人";
      const nextDays = saved.companion_days || 0;
      const savedPatch: Record<string, any> = {};
      if (this.data.nickname !== nextNick) savedPatch.nickname = nextNick;
      if (this.data.companionDays !== nextDays) savedPatch.companionDays = nextDays;
      if (Object.keys(savedPatch).length > 0) this.setData(savedPatch);
    }
    if (!loggedIn) {
      const guestPatch: Record<string, any> = {};
      if (this.data.nickname !== "游客") guestPatch.nickname = "游客";
      if (this.data.companionDays !== 0) guestPatch.companionDays = 0;
      if (this.data.diaryCount !== 0) guestPatch.diaryCount = 0;
      if (this.data.comicCount !== 0) guestPatch.comicCount = 0;
      if (this.data.voiceDays !== 0) guestPatch.voiceDays = 0;
      if (Object.keys(guestPatch).length > 0) this.setData(guestPatch);
      return;
    }
    await Promise.all([
    (async () => { try {
      const user = await getCurrentUser();
      if (scope !== getSessionScope()) return;
      if (user) {
        // 用后端 companion_days（真实同伴天数）；缺省回退到 created_at 本地计算，绝不写死 28
        let companion = user.companion_days;
        if (!companion && user.created_at) {
          const t = new Date(user.created_at);
          if (!Number.isNaN(t.getTime())) {
            const delta = (Date.now() - t.getTime()) / 86400000;
            companion = Math.max(1, Math.floor(delta) + 1);
          }
        }
        const nextNick = user.nickname || "小主人";
        const nextDays = companion || 0;
        const userPatch: Record<string, any> = {};
        if (this.data.nickname !== nextNick) userPatch.nickname = nextNick;
        if (this.data.companionDays !== nextDays) userPatch.companionDays = nextDays;
        if (Object.keys(userPatch).length > 0) this.setData(userPatch);
      }
    } catch (e) {
      console.warn("Load user profile failed:", e);
    } })(),

    (async () => { try {
      const diaries = await listDiaries();
      if (scope !== getSessionScope()) return;
      const safeDiaries = Array.isArray(diaries) ? diaries : [];
      const dateSet = new Set<string>();
      let comic = 0;
      for (const d of safeDiaries) {
        if (!d) continue;
        if (d.panels && Array.isArray(d.panels) && d.panels.length > 0) comic++;
        const dateKey = this.diaryDateKey(d.entry_date || d.created_at || "", d.timezone || "Asia/Shanghai");
        if (dateKey) dateSet.add(dateKey);
      }
      const statsPatch: Record<string, number> = {};
      if (this.data.diaryCount !== safeDiaries.length) statsPatch.diaryCount = safeDiaries.length;
      if (this.data.comicCount !== comic) statsPatch.comicCount = comic;
      if (this.data.voiceDays !== dateSet.size) statsPatch.voiceDays = dateSet.size;
      if (Object.keys(statsPatch).length > 0) this.setData(statsPatch);
    } catch (e) {
      console.warn("Load diary statistics failed:", e);
    } })(),

    (async () => { try {
      const preferences = await getPreferences();
      if (scope !== getSessionScope()) return;
      if (this.data.memoryOptIn !== preferences.memory_opt_in) {
        this.setData({ memoryOptIn: preferences.memory_opt_in });
      }
    } catch (e) {
      console.warn("Load memory preference failed:", e);
    } })(),
    ]);
  },

  diaryDateKey(iso: string, timezone: string): string {
    if (!iso) return "";
    const dateOnly = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateOnly) return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
    const value = new Date(iso);
    if (Number.isNaN(value.getTime())) return "";
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(value);
      const values: Record<string, string> = {};
      for (const part of parts) values[part.type] = part.value;
      return values.year && values.month && values.day
        ? `${values.year}-${values.month}-${values.day}`
        : "";
    } catch {
      // Some WeChat JS runtimes expose Intl but not formatToParts. Keep the
      // business date deterministic for the app's default Shanghai timezone.
      if (timezone !== "Asia/Shanghai") return "";
      const fallback = new Date(value.getTime() + 8 * 60 * 60 * 1000);
      const year = fallback.getUTCFullYear();
      const month = fallback.getUTCMonth() + 1;
      const day = fallback.getUTCDate();
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  },

  onEditProfile() {
    wx.showModal({
      title: "修改昵称",
      editable: true,
      placeholderText: "1～12 个字符",
      content: this.data.nickname,
      success: async (res) => {
        if (!res.confirm) return;
        const nickname = (res.content || "").trim();
        if (!nickname || nickname.length > 12) {
          wx.showToast({ title: "昵称需为 1～12 个字符", icon: "none" });
          return;
        }
        try {
          const saved = await updatePreferences({ nickname });
          this.setData({ nickname: saved.nickname });
          wx.showToast({ title: "已保存", icon: "success" });
        } catch { wx.showToast({ title: "保存失败，请重试", icon: "none" }); }
      },
    });
  },

  onOpenSettings() {
    const enabled = this.data.memoryOptIn;
    wx.showActionSheet({
      itemList: [enabled ? "关闭 AI 记忆" : "开启 AI 记忆"],
      success: () => {
        const apply = async () => {
          try {
            const saved = await updatePreferences({ memory_opt_in: !enabled });
            this.setData({ memoryOptIn: saved.memory_opt_in });
            wx.showToast({ title: saved.memory_opt_in ? "已开启" : "已关闭并清除记忆", icon: "none" });
          } catch { wx.showToast({ title: "设置失败，请重试", icon: "none" }); }
        };
        if (!enabled) { apply(); return; }
        wx.showModal({
          title: "关闭 AI 记忆？",
          content: "关闭后会清除已提取的记忆和陪伴对话，私人日记仍保留。",
          confirmText: "关闭并清除",
          confirmColor: "#C4513A",
          success: (res) => { if (res.confirm) apply(); },
        });
      },
    });
  },

  onNavDiaries() {
    wx.switchTab({ url: "/pages/diary-home/index" });
  },

  onNavComics() {
    wx.navigateTo({ url: "/pages/bookshelf/index" });
  },

  onNavCalendar() {
    wx.navigateTo({ url: "/pages/calendar/index" });
  },

  onNavSquare() {
    if (!COMMUNITY_ENABLED) return;
    wx.removeStorageSync("voling_square_mine_only");
    wx.switchTab({ url: "/pages/square/index" });
  },

  onNavMyShares() {
    if (!COMMUNITY_ENABLED) return;
    wx.setStorageSync("voling_square_mine_only", true);
    wx.switchTab({ url: "/pages/square/index" });
  },

  onNavCharacters() {
    wx.navigateTo({ url: "/pages/characters/index" });
  },

  onQuickSelectCharacter(e: WechatMiniprogram.BaseEvent) {
    const id = String(e?.currentTarget?.dataset?.id || "");
    if (!id) return;
    if (typeof setActiveCharacterId === "function") setActiveCharacterId(id);
    this.setData({ activeCharacterId: id });
    const found = CHARACTER_PREVIEW_LIST.find((item) => item.id === id);
    wx.showToast({
      title: found ? `已切换主角为 ${found.name}` : "已切换主角",
      icon: "none",
    });
  },

  async onToggleDiaryNotify(e: WechatMiniprogram.SwitchChange) {
    const enabled = Boolean(e?.detail?.value);
    setDiaryReadyNotifyEnabled(enabled);
    this.setData({ diaryNotifyEnabled: enabled });
    if (!enabled) {
      wx.showToast({ title: "已关闭生成完成通知", icon: "none" });
      return;
    }
    const res = await requestDiaryReadySubscribe();
    wx.showToast({
      title: res.accepted ? "已全局开启生成完成通知" : "已开启，下次生成时请在弹窗点允许",
      icon: res.accepted ? "success" : "none",
    });
  },

  onNavAccountSecurity() {
    wx.navigateTo({ url: "/pages/account-security/index" });
  },

  onNavPrivacy() {
    wx.navigateTo({ url: "/pages/legal/index?type=privacy" });
  },

  onNavTerms() {
    wx.navigateTo({ url: "/pages/legal/index?type=terms" });
  },

  onLogout() {
    if (!this.data.loggedIn) {
      wx.navigateTo({ url: "/pages/auth/index" });
      return;
    }
    wx.showModal({
      title: "退出账号",
      content: "确定要退出当前账号吗？",
      confirmColor: "#C26741",
      success: async (res) => {
        if (res.confirm) {
          const app = getApp();
          const currentUserId = app && app.globalData && app.globalData.currentUser
            ? app.globalData.currentUser.id
            : "";
          const accountDraftKey = diaryDraftKey();
          await logoutUser();
          wx.removeStorageSync(accountDraftKey);
          wx.removeStorageSync("voonie_diary_draft");
          if (currentUserId) {
            const editDraftPrefix = `voonie_diary_edit_draft:${currentUserId}:`;
            const storageInfo = wx.getStorageInfoSync();
            for (const key of storageInfo.keys || []) {
              if (key.indexOf(editDraftPrefix) === 0) wx.removeStorageSync(key);
            }
          }
          if (app && app.globalData) {
            app.globalData.currentUser = null;
            app.globalData.token = null;
            app.globalData.hasDraft = false;
          }
          wx.showToast({ title: "已退出", icon: "success" });
          setTimeout(() => {
            // 重置整个页面栈，防止退出后通过返回手势看到账号缓存页面。
            wx.reLaunch({ url: "/pages/index/index" });
          }, 500);
        }
      },
    });
  },
});
