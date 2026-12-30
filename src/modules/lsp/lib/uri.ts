export function pathToFileUri(path: string): string {
  // 仅非 POSIX 绝对路径（如 Windows 盘符路径）转换反斜杠，避免破坏 POSIX 文件名中的反斜杠。
  let p = path.startsWith("/") ? path : path.replace(/\\/g, "/");
  if (!p.startsWith("/")) p = `/${p}`;
  return `file://${p
    .split("/")
    .map((seg) =>
      encodeURIComponent(seg).replace(/%3A/g, ":").replace(/%2B/g, "+"),
    )
    .join("/")}`;
}

export function fileUriToPath(uri: string): string | null {
  if (!/^file:\//i.test(uri)) return null;
  let p: string;
  try {
    // URL 自动识别 localhost 为本地并保留已转义的 # 与 ? 字符。
    const file = new URL(uri);
    if (file.hostname) return null;
    p = decodeURIComponent(file.pathname);
  } catch {
    return null;
  }
  // Windows drive-letter URIs carry a leading slash: file:///C:/dir
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
  // 规范化 Windows 盘符为大写，确保同一文件不会因 c:/ 与 C:/ 打开重复标签。
  if (/^[a-z]:\//.test(p)) p = `${p[0].toUpperCase()}${p.slice(1)}`;
  return p;
}
