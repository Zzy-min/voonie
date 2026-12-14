// utils/nav.ts - 微信小程序展示层状态栏、导航条与胶囊安全区适配
export interface NavInfo {
  statusBarHeight: number;
  navBarHeight: number;
  navRightPadding: number;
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
    const statusBarHeight = sys.statusBarHeight || 20;
    let navBarHeight = 44;
    let navRightPadding = 96;

    const menu = typeof wx.getMenuButtonBoundingClientRect === "function"
      ? wx.getMenuButtonBoundingClientRect()
      : null;

    if (menu && menu.top && menu.height && menu.left) {
      const gapTop = Math.max(4, menu.top - statusBarHeight);
      // 导航条高度 = (胶囊顶部 - 状态栏高度) * 2 + 胶囊高度
      navBarHeight = Math.max(32, Math.min(88, Math.round(gapTop * 2 + menu.height)));
      // 额外预留 16px，兼容开发版带小扳手/翻译图标的加宽胶囊
      if (sys.windowWidth && menu.left < sys.windowWidth) {
        navRightPadding = Math.ceil(sys.windowWidth - menu.left + 16);
      }
    }

    cached = {
      statusBarHeight,
      navBarHeight,
      navRightPadding,
    };
    return { ...cached };
  } catch (e) {
    return {
      statusBarHeight: 20,
      navBarHeight: 44,
      navRightPadding: 96,
    };
  }
}

export const getSafeNavMetrics = getNavInfo;
