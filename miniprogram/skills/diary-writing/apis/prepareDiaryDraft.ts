// skills/diary-writing/apis/prepareDiaryDraft.ts — 原文透传 + 多模态参考图预填草稿
export {};
function isValidDate(date: unknown): date is string {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = date.split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && y <= 2100 && check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

function isSafeImagePath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u206f]/.test(trimmed)) return false;
  if (trimmed.includes("..")) return false;
  return /^(wxfile:\/\/|https?:\/\/tmp\/|ttfile:\/\/)/i.test(trimmed);
}

function invalid() {
  return {
    isError: true,
    content: [{ type: "text", text: "参数无效；只接受用户明确提供的文字、真实 YYYY-MM-DD 日期、对应的 HH:mm 时间与本机临时图片路径。" }],
  };
}

(module as any).exports = async function prepareDiaryDraft(args: Record<string, any> = {}, context: Record<string, any> = {}) {
  const allowed = ["text", "date", "time", "imagePath"];
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k))) {
    return invalid();
  }

  const rawText = typeof args.text === "string" && args.text.trim()
    ? args.text
    : (typeof context?.query === "string" ? context.query : "");
  if (
    typeof rawText !== "string"
    || !rawText.trim()
    || rawText.length > 2000
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(rawText)
  ) {
    return invalid();
  }

  const date = args.date;
  if (date !== undefined && !isValidDate(date)) return invalid();

  const time = args.time;
  if (time !== undefined && (!date || typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) return invalid();
  const imagePath = args.imagePath;
  if (imagePath !== undefined && !isSafeImagePath(imagePath)) return invalid();

  const query = "fromAgent=1"
    + (date ? `&date=${date}` : "")
    + (time ? `&time=${encodeURIComponent(time)}` : "")
    + `&text=${encodeURIComponent(rawText)}`
    + (imagePath ? `&imagePath=${encodeURIComponent(String(imagePath).trim())}` : "");

  return {
    isError: false,
    content: [
      {
        type: "text",
        text: imagePath
          ? "草稿与参考图已准备好，请点击小程序卡片核对文字与图片。尚未保存或生成日记，请在页面内确认下一步。"
          : "草稿编辑入口已准备好，请点击小程序卡片核对文字。尚未生成或提交日记，不得声称保存日记成功；请由用户在页面中确认下一步。",
      },
    ],
    structuredContent: {
      status: "navigation_pending",
      hasImage: Boolean(imagePath),
    },
    handoff: { query },
  };
};
