// utils/nav.ts - 微信小程序展示层状态栏、导航条与胶囊安全区适配
export interface NavInfo {
  statusBarHeight: number;
  navBarHeight: number;
  navRightPadding: number;
  safeAreaBottom: number;
}

export type NavMetrics = NavInfo;

let cached: NavInfo | undefined;
let listening = false;
export function getNavInfo(): NavInfo {
  try {
    if (cached) return { ...cached };
    if (!listening && typeof wx.onWindowResize === "function") {
      wx.onWindowResize(() => { cached = undefined; });
      listening = true;
    }
    const sys = typeof (wx as any).getWindowInfo === "function"
      ? (wx as any).getWindowInfo()
      : wx.getSystemInfoSync();
    const rawStatusBarHeight = sys.statusBarHeight || 20;
    const safeAreaBottom = (sys.screenHeight && sys.safeArea && typeof sys.safeArea.bottom === "number")
      ? Math.max(0, Math.round(sys.screenHeight - sys.safeArea.bottom))
      : 0;
    let statusBarHeight = rawStatusBarHeight;
    let navBarHeight = 44;
    let navRightPadding = 96;

    const hasMenuApi = typeof wx.getMenuButtonBoundingClientRect === "function";
    const menu = hasMenuApi ? wx.getMenuButtonBoundingClientRect() : null;
    const hasValidMenu = Boolean(menu && menu.top > 0 && menu.height > 0 && menu.left > 0);

    if (hasValidMenu && menu) {
      const rawGap = menu.top - rawStatusBarHeight;
      if (rawGap >= 4) {
        statusBarHeight = rawStatusBarHeight;
        // 导航条高度 = (胶囊顶部 - 状态栏高度) * 2 + 胶囊高度
        navBarHeight = Math.max(32, Math.min(88, Math.round(rawGap * 2 + menu.height)));
      } else {
        // 灵动岛机型（iPhone 14/15/16 Pro 等）menu.top 可能小于或紧贴 statusBarHeight，
        // 以胶囊垂直中线对齐为基准反推 padding-top 与 navBarHeight
        const padV = Math.min(4, Math.max(0, Math.round(menu.top)));
        statusBarHeight = Math.max(0, Math.round(menu.top - padV));
        navBarHeight = Math.max(32, Math.min(88, Math.round(padV * 2 + menu.height)));
      }
      // 额外预留 16px，兼容开发版带小扳手/翻译图标的加宽胶囊
      if (sys.windowWidth && menu.left < sys.windowWidth) {
        navRightPadding = Math.ceil(sys.windowWidth - menu.left + 16);
      }
    }

    const result: NavInfo = {
      statusBarHeight,
      navBarHeight,
      navRightPadding,
      safeAreaBottom,
    };
    if (!hasMenuApi || hasValidMenu) {
      cached = result;
    }
    return { ...result };
  } catch (e) {
    return {
      statusBarHeight: 20,
      navBarHeight: 44,
      navRightPadding: 96,
      safeAreaBottom: 0,
    };
  }
}

export const getSafeNavMetrics = getNavInfo;
