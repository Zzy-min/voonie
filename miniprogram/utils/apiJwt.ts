// utils/apiJwt.ts - JWT Payload 安全解码（支持 URL-safe Base64 补齐与 UTF-8）
// Optional host APIs. Keep DOM and Node globals out of the WeChat build.
declare const TextDecoder: undefined | (new (label: string) => { decode(bytes: Uint8Array): string });
declare const Buffer: undefined | { from(value: string, encoding: "base64"): Uint8Array };

function normalizeBase64(segment: string): string {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = normalized.length % 4;
  return remainder === 0 ? normalized : normalized.padEnd(normalized.length + (4 - remainder), "=");
}

function decodeUtf8Bytes(bytes: Uint8Array): string {
  if (typeof TextDecoder === "function") {
    return new TextDecoder("utf-8").decode(bytes);
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += `%${bytes[i].toString(16).padStart(2, "0")}`;
  }
  return decodeURIComponent(binary);
}

export function decodeJwtPayload(
  token: string,
  wxApi: any = typeof wx !== "undefined" ? wx : undefined,
): Record<string, any> | null {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
    const padded = normalizeBase64(parts[1]);
    let bytes: Uint8Array;
    if (wxApi && typeof wxApi.base64ToArrayBuffer === "function") {
      bytes = new Uint8Array(wxApi.base64ToArrayBuffer(padded));
    } else if (typeof Buffer !== "undefined") {
      bytes = new Uint8Array(Buffer.from(padded, "base64"));
    } else {
      return null;
    }
    const parsed = JSON.parse(decodeUtf8Bytes(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
