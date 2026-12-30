/**
 * 网页预览 URL 安全边界与本地回环地址判断。
 * 拒绝非 HTTP(S) 协议、带凭据 URL、内部保留主机以及与应用同源的地址。
 */

const RESERVED_HOSTS = new Set([
  "asset.localhost",
  "tauri.localhost",
  "ipc.localhost",
  "terax-pty.localhost",
]);

const IPV4_LOOPBACK = /^127(?:\.\d{1,3}){3}$/;

/** 校验预览 iframe 是否允许加载该 URL。 */
export function isAllowedPreviewUrl(
  rawUrl: string,
  appOrigin = typeof location === "undefined" ? "" : location.origin,
): boolean {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password &&
      !RESERVED_HOSTS.has(host) &&
      url.origin !== appOrigin
    );
  } catch {
    return false;
  }
}

/** 判断允许加载的预览 URL 是否指向本机开发服务器。 */
export function isLocalPreviewUrl(
  rawUrl: string,
  appOrigin = typeof location === "undefined" ? "" : location.origin,
): boolean {
  if (!isAllowedPreviewUrl(rawUrl, appOrigin)) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, "");
    return (
      host === "localhost" ||
      host === "0.0.0.0" ||
      host === "[::1]" ||
      host === "::1" ||
      IPV4_LOOPBACK.test(host) ||
      host.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}
