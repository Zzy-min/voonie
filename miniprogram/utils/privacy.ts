// utils/privacy.ts - 微信小程序官方隐私保护授权拦截与弹窗协调
export interface PrivacyPresenter {
  show: (referrer?: string) => void;
  hide: () => void;
}

type WeChatPrivacyResolve = (res: { buttonId?: string; event: "agree" | "disagree" | "exposureAuthorization" }) => void;

let listenerBound = false;
let activePresenter: PrivacyPresenter | null = null;
let currentReferrer = "";
let pendingPlatformResolves: WeChatPrivacyResolve[] = [];
let pendingWaiters: Array<(agreed: boolean) => void> = [];

export function registerPrivacyPresenter(presenter: PrivacyPresenter | null): void {
  activePresenter = presenter;
  if (activePresenter && pendingPlatformResolves.length > 0) {
    activePresenter.show(currentReferrer);
  }
}

export function unregisterPrivacyPresenter(presenter: PrivacyPresenter): void {
  if (activePresenter === presenter) {
    activePresenter = null;
    if (pendingPlatformResolves.length > 0 || pendingWaiters.length > 0) {
      resolvePrivacyDecision(false);
    }
  }
}

export function initPrivacyListener(wxApi: any = typeof wx !== "undefined" ? wx : undefined): void {
  if (listenerBound || !wxApi || typeof wxApi.onNeedPrivacyAuthorization !== "function") return;
  listenerBound = true;
  wxApi.onNeedPrivacyAuthorization((resolve: WeChatPrivacyResolve, eventInfo?: { referrer?: string }) => {
    currentReferrer = eventInfo?.referrer || "";
    pendingPlatformResolves.push(resolve);
    if (activePresenter) {
      activePresenter.show(currentReferrer);
    } else {
      // 无挂载弹窗时不可无限挂起系统回调，回退拒绝并由业务侧提示用户
      resolvePrivacyDecision(false);
    }
  });
}

export function resolvePrivacyDecision(agreed: boolean, buttonId?: string): void {
  const resolves = pendingPlatformResolves;
  pendingPlatformResolves = [];
  const waiters = pendingWaiters;
  pendingWaiters = [];

  for (const resolve of resolves) {
    try {
      if (agreed) {
        resolve({ buttonId, event: "agree" });
      } else {
        resolve({ event: "disagree" });
      }
    } catch {
      // ignore already-settled callback
    }
  }
  activePresenter?.hide();
  for (const done of waiters) {
    done(agreed);
  }
}

export function ensurePrivacyAuthorized(wxApi: any = typeof wx !== "undefined" ? wx : undefined): Promise<boolean> {
  if (!wxApi) return Promise.resolve(true);
  initPrivacyListener(wxApi);

  const runRequire = (): Promise<boolean> => {
    if (typeof wxApi.requirePrivacyAuthorize !== "function") {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        const index = pendingWaiters.indexOf(finish);
        if (index >= 0) pendingWaiters.splice(index, 1);
        resolve(ok);
      };
      pendingWaiters.push(finish);
      try {
        wxApi.requirePrivacyAuthorize({
          success: () => finish(true),
          fail: () => finish(false),
        });
      } catch {
        finish(true);
      }
    });
  };

  if (typeof wxApi.getPrivacySetting === "function") {
    return new Promise((resolve) => {
      try {
        wxApi.getPrivacySetting({
          success: (res: { needAuthorization?: boolean }) => {
            if (!res?.needAuthorization) {
              resolve(true);
              return;
            }
            runRequire().then(resolve);
          },
          fail: () => {
            runRequire().then(resolve);
          },
        });
      } catch {
        resolve(true);
      }
    });
  }

  return runRequire();
}

export function resetPrivacyStateForTest(): void {
  listenerBound = false;
  activePresenter = null;
  currentReferrer = "";
  pendingPlatformResolves = [];
  pendingWaiters = [];
}
