// custom-tab-bar/index.ts
const TAB_ROUTES = [
  "pages/index/index",
  "pages/diary-home/index",
  "pages/pet/index",
  "pages/profile/index",
];

function detectIsIOS(): boolean {
  try {
    const device = typeof (wx as any).getDeviceInfo === "function"
      ? (wx as any).getDeviceInfo()
      : (typeof wx.getSystemInfoSync === "function" ? wx.getSystemInfoSync() : {});
    return String(device?.platform || "").toLowerCase() === "ios";
  } catch {
    return false;
  }
}

function detectSafeAreaBottom(): number {
  try {
    const sys = typeof (wx as any).getWindowInfo === "function"
      ? (wx as any).getWindowInfo()
      : (typeof wx.getSystemInfoSync === "function" ? wx.getSystemInfoSync() : {});
    if (sys && sys.screenHeight && sys.safeArea && typeof sys.safeArea.bottom === "number") {
      return Math.max(0, Math.round(sys.screenHeight - sys.safeArea.bottom));
    }
    return 0;
  } catch {
    return 0;
  }
}

function resolveTabIndex(): number {
  try {
    const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
    const current = pages && pages.length ? pages[pages.length - 1] : null;
    const route = current && current.route ? String(current.route).replace(/^\/+/, "") : "";
    const matched = route ? TAB_ROUTES.indexOf(route) : -1;
    if (matched >= 0) return matched;
  } catch {}
  try {
    const app = typeof getApp === "function" ? getApp<{ globalData?: { activeTab?: number } }>() : undefined;
    const idx = app?.globalData?.activeTab;
    return typeof idx === "number" && idx >= 0 ? idx : 0;
  } catch {
    return 0;
  }
}

Component({
  data: {
    selected: -1,
    hidden: false,
    isIOS: detectIsIOS(),
    bottomInset: detectSafeAreaBottom(),
  },

  attached() {
    const t = resolveTabIndex();
    const isIOS = detectIsIOS();
    const bottomInset = detectSafeAreaBottom();
    const patch: Record<string, any> = {};
    if (this.data.selected !== t) patch.selected = t;
    if (this.data.isIOS !== isIOS) patch.isIOS = isIOS;
    if (this.data.bottomInset !== bottomInset) patch.bottomInset = bottomInset;
    if (Object.keys(patch).length > 0) this.setData(patch);
  },

  methods: {
    switchTab(e: WechatMiniprogram.BaseEvent) {
      const { index, path } = e.currentTarget.dataset;
      const idx = Number(index);
      if (idx === this.data.selected) return;
      const app = getApp();
      if (app && app.globalData) {
        app.globalData.activeTab = idx;
      }
      // Do not mutate the leaving page's tab bar state; target page's onShow sets its own active tab.
      wx.switchTab({
        url: path,
      });
    },

    /**
     * 各 Tab 页面在 onShow 时显式同步选中状态
     * 验收标准（P0）：
     * 索引映射：0=首页, 1=日记, 2=萌宠聊天, 3=我的。
     * 状态双向写回 this.data.selected 与 app.globalData.activeTab。
     */
    setSelected(index: number | string) {
      const idx = Number(index);
      const app = getApp();
      if (app && app.globalData) {
        app.globalData.activeTab = idx;
      }
      if (this.data.selected !== idx) {
        this.setData({ selected: idx });
      }
    },

    setHidden(hidden: boolean) {
      const next = Boolean(hidden);
      if (this.data.hidden !== next) {
        this.setData({ hidden: next });
      }
    },
  },
});
