// utils/telemetry.ts - 运行时实时日志、异常兜底与小程序版本更新检查
export interface RealtimeLoggerLike {
  info?: (...args: any[]) => void;
  warn?: (...args: any[]) => void;
  error?: (...args: any[]) => void;
  setFilterMsg?: (msg: string) => void;
  addFilterMsg?: (msg: string) => void;
}

function truncateText(value: unknown, maxLen = 300): string {
  const raw = value instanceof Error
    ? `${value.name}: ${value.message}`
    : typeof value === "string"
      ? value
      : (() => {
          try {
            return JSON.stringify(value);
          } catch {
            return String(value);
          }
        })();
  return raw.length > maxLen ? `${raw.slice(0, maxLen)}…` : raw;
}

export function getRealtimeLogger(wxApi: any = typeof wx !== "undefined" ? wx : undefined): RealtimeLoggerLike | null {
  try {
    if (wxApi && typeof wxApi.getRealtimeLogManager === "function") {
      return wxApi.getRealtimeLogManager() || null;
    }
  } catch {
    // 基础库不支持时静默降级到 console
  }
  return null;
}

export function logRuntimeInfo(
  tag: string,
  payload?: Record<string, unknown>,
  wxApi: any = typeof wx !== "undefined" ? wx : undefined,
): void {
  const logger = getRealtimeLogger(wxApi);
  try {
    logger?.info?.("[voling]", tag, payload || {});
  } catch {
    // ignore logger failure
  }
  console.info("[voling]", tag, payload || {});
}

export function logRuntimeWarn(
  tag: string,
  payload?: Record<string, unknown>,
  wxApi: any = typeof wx !== "undefined" ? wx : undefined,
): void {
  const logger = getRealtimeLogger(wxApi);
  try {
    logger?.warn?.("[voling]", tag, payload || {});
  } catch {
    // ignore logger failure
  }
  console.warn("[voling]", tag, payload || {});
}

export function logRuntimeError(
  tag: string,
  error: unknown,
  extra?: Record<string, unknown>,
  wxApi: any = typeof wx !== "undefined" ? wx : undefined,
): void {
  const message = truncateText(error);
  const logger = getRealtimeLogger(wxApi);
  try {
    logger?.addFilterMsg?.(tag);
    logger?.error?.("[voling]", tag, message, extra || {});
  } catch {
    // ignore logger failure
  }
  console.error("[voling]", tag, message, extra || {});
}

export function setupUpdateManager(wxApi: any = typeof wx !== "undefined" ? wx : undefined): void {
  if (!wxApi || typeof wxApi.getUpdateManager !== "function") return;
  try {
    const updateManager = wxApi.getUpdateManager();
    if (!updateManager) return;
    updateManager.onCheckForUpdate?.((res: { hasUpdate?: boolean }) => {
      if (res?.hasUpdate) {
        logRuntimeInfo("update.available", { hasUpdate: true }, wxApi);
      }
    });
    updateManager.onUpdateReady?.(() => {
      wxApi.showModal?.({
        title: "发现新版本",
        content: "新版本已准备就绪，重启小程序即可体验最新优化。",
        confirmText: "立即重启",
        cancelText: "稍后",
        success: (res: { confirm?: boolean }) => {
          if (res?.confirm) {
            updateManager.applyUpdate?.();
          }
        },
      });
    });
    updateManager.onUpdateFailed?.(() => {
      logRuntimeWarn("update.failed", {}, wxApi);
    });
  } catch (err) {
    logRuntimeWarn("update.setup_failed", { error: truncateText(err) }, wxApi);
  }
}
