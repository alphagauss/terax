/**
 * 本文件提取并传递 Terax 当前主题的语义配色令牌给隔离预览 iframe。
 *
 * 通过计算样式实时读取 CSS 变量，默认回退值严格对齐 Terax 深浅现代主题的纯中性灰阶，
 * 消除 `@file-viewer` 内置的深蓝灰/浅蓝灰观感。
 */

export type ViewerThemeTokens = {
  background: string;
  surface: string;
  toolbarBg: string;
  groupBg: string;
  border: string;
  foreground: string;
  mutedForeground: string;
  hoverBg: string;
  accent: string;
  accentSoft: string;
  inputBg: string;
  fontSans: string;
  scrollbarThumb: string;
  scrollbarThumbHover: string;
};

const LIGHT_FALLBACK: ViewerThemeTokens = {
  background: "#ffffff",
  surface: "#ffffff",
  toolbarBg: "#f8f8f8",
  groupBg: "#efefef",
  border: "#e5e5e5",
  foreground: "#3b3b3b",
  mutedForeground: "#616161",
  hoverBg: "rgba(59, 59, 59, 0.09)",
  accent: "#005fb8",
  accentSoft: "rgba(0, 95, 184, 0.12)",
  inputBg: "#ffffff",
  fontSans:
    '"Inter Variable", system-ui, "PingFang SC", "Microsoft YaHei", sans-serif',
  scrollbarThumb: "#64646499",
  scrollbarThumbHover: "#646464cc",
};

const DARK_FALLBACK: ViewerThemeTokens = {
  background: "#1f1f1f",
  surface: "#1f1f1f",
  toolbarBg: "#181818",
  groupBg: "#2b2b2b",
  border: "#2b2b2b",
  foreground: "#cccccc",
  mutedForeground: "#9d9d9d",
  hoverBg: "rgba(204, 204, 204, 0.09)",
  accent: "#0078d4",
  accentSoft: "rgba(0, 120, 212, 0.18)",
  inputBg: "#181818",
  fontSans:
    '"Inter Variable", system-ui, "PingFang SC", "Microsoft YaHei", sans-serif',
  scrollbarThumb: "#79797999",
  scrollbarThumbHover: "#646464cc",
};

function pickCssVar(
  style: CSSStyleDeclaration,
  names: readonly string[],
  fallback: string,
): string {
  for (const name of names) {
    const value = style.getPropertyValue(name).trim();
    if (value) return value;
  }
  return fallback;
}

/** 从宿主窗口根元素读取当前已应用的 Terax 主题配色。 */
export function readTeraxViewerThemeTokens(
  mode: "light" | "dark",
): ViewerThemeTokens {
  const fallback = mode === "dark" ? DARK_FALLBACK : LIGHT_FALLBACK;
  if (typeof window === "undefined" || typeof document === "undefined") {
    return fallback;
  }
  const style = window.getComputedStyle(document.documentElement);
  const background = pickCssVar(style, ["--background"], fallback.background);
  const card = pickCssVar(style, ["--card", "--sidebar"], fallback.toolbarBg);
  const secondary = pickCssVar(
    style,
    ["--secondary", "--muted"],
    fallback.groupBg,
  );
  const border = pickCssVar(style, ["--border"], fallback.border);
  const foreground = pickCssVar(style, ["--foreground"], fallback.foreground);
  const mutedForeground = pickCssVar(
    style,
    ["--muted-foreground"],
    fallback.mutedForeground,
  );
  const hoverBg = pickCssVar(
    style,
    ["--interactive-hover", "--accent"],
    fallback.hoverBg,
  );
  const accent = pickCssVar(style, ["--primary", "--ring"], fallback.accent);
  const inputBg = pickCssVar(
    style,
    ["--background", "--card"],
    fallback.inputBg,
  );
  const fontSans = pickCssVar(style, ["--font-sans"], fallback.fontSans);
  const scrollbarThumb = pickCssVar(
    style,
    ["--scrollbar-thumb"],
    fallback.scrollbarThumb,
  );
  const scrollbarThumbHover = pickCssVar(
    style,
    ["--scrollbar-thumb-hover"],
    fallback.scrollbarThumbHover,
  );

  return {
    background,
    // 浅色主题下文档画布采用中性极浅灰（--card），让白底 A4/PDF/PPT 页面与画布形成自然层次。
    surface: mode === "light" ? card : background,
    toolbarBg: card,
    groupBg: secondary,
    border,
    foreground,
    mutedForeground,
    hoverBg,
    accent,
    accentSoft: fallback.accentSoft,
    inputBg,
    fontSans,
    scrollbarThumb,
    scrollbarThumbHover,
  };
}
