// pages/generation/subscribe.ts - Re-export shared subscribe helpers from main package
export {
  DIARY_NOTIFY_PREF_KEY,
  isDiaryReadyNotifyEnabled,
  setDiaryReadyNotifyEnabled,
  resolveMiniProgramState,
  requestDiaryReadySubscribe,
} from "../../utils/subscribe";
export type { MiniProgramState, SubscribeResult } from "../../utils/subscribe";
