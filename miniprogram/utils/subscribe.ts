// utils/subscribe.ts - 绘本生成完成一次性订阅消息与全局通知偏好
import { DIARY_READY_SUBSCRIBE_TMPL_ID } from "./featureFlags";

export const DIARY_NOTIFY_PREF_KEY = "voling_diary_notify_enabled";

export type MiniProgramState = "developer" | "trial" | "formal";

export interface SubscribeResult {
  requested: boolean;
  accepted: boolean;
  status: string;
}

export function isDiaryReadyNotifyEnabled(
  wxApi: any = typeof wx !== "undefined" ? wx : undefined,
): boolean {
  try {
    return wxApi?.getStorageSync?.(DIARY_NOTIFY_PREF_KEY) !== false;
  } catch {
    return true;
  }
}

export function setDiaryReadyNotifyEnabled(
  enabled: boolean,
  wxApi: any = typeof wx !== "undefined" ? wx : undefined,
): void {
  try {
    wxApi?.setStorageSync?.(DIARY_NOTIFY_PREF_KEY, Boolean(enabled));
  } catch {
    // ignore storage errors
  }
}

export function resolveMiniProgramState(
  wxApi: any = typeof wx !== "undefined" ? wx : undefined,
): MiniProgramState {
  try {
    const envVersion = wxApi?.getAccountInfoSync?.()?.miniProgram?.envVersion;
    if (envVersion === "develop") return "developer";
    if (envVersion === "trial") return "trial";
    if (envVersion === "release") return "formal";
  } catch {
    // ignore
  }
  return "formal";
}

export function requestDiaryReadySubscribe(
  wxApi: any = typeof wx !== "undefined" ? wx : undefined,
  templateId: string = DIARY_READY_SUBSCRIBE_TMPL_ID,
): Promise<SubscribeResult> {
  if (!templateId || !wxApi || typeof wxApi.requestSubscribeMessage !== "function") {
    return Promise.resolve({
      requested: false,
      accepted: false,
      status: templateId ? "unsupported" : "unconfigured",
    });
  }

  return new Promise((resolve) => {
    try {
      wxApi.requestSubscribeMessage({
        tmplIds: [templateId],
        success: (res: Record<string, string>) => {
          const status = res?.[templateId] || "unknown";
          resolve({
            requested: true,
            accepted: status === "accept",
            status,
          });
        },
        fail: () => {
          resolve({
            requested: true,
            accepted: false,
            status: "failed",
          });
        },
      });
    } catch {
      resolve({
        requested: false,
        accepted: false,
        status: "error",
      });
    }
  });
}
