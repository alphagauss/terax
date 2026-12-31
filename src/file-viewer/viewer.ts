/**
 * 本文件运行在独立的 `file-viewer/frame.html` iframe 内。
 *
 * 按扩展名动态加载对应的 `@file-viewer` 渲染器与离线 Worker：
 * 1. 使用 `File` 包装字节流，避免 PDF.js Worker 转移 ArrayBuffer 后触发数据源丢失；
 * 2. 通过 `CSSStyleSheet` 追加到 `shadowRoot.adoptedStyleSheets` 末尾接管全部壳层与
 *    渲染器的深浅配色，彻底覆盖内置偏蓝样式；
 * 3. Excel/Word/PPT/PDF 均采用「外壳跟随主题 + 纸张白底内容区」，所有格式切换主题
 *    全部原地更新 CSS，零重载、不丢滚动位置。
 */

import { mountViewer } from "@file-viewer/web";
import {
  extractFileExtension,
  type FileViewerGroupId,
  resolveFileViewerGroup,
} from "../modules/file-preview/fileViewerGroups";
import type { ViewerThemeTokens } from "../modules/file-preview/viewerTheme";

type ThemeMode = "light" | "dark";

type OpenMessage = {
  type: "terax-file-viewer-open";
  filename: string;
  buffer: ArrayBuffer;
  locale: string;
  theme: ThemeMode;
  tokens?: ViewerThemeTokens;
};

type ThemeMessage = {
  type: "terax-file-viewer-theme";
  theme: ThemeMode;
  tokens?: ViewerThemeTokens;
};

type IncomingMessage = OpenMessage | ThemeMessage;

type ViewerInstance = ReturnType<typeof mountViewer>;
type RendererPlugin = typeof import("@file-viewer/renderer-word").default;
type RendererLoader = () => Promise<RendererPlugin>;

const OVERRIDE_STYLE_ATTR = "data-terax-theme-override";

const RENDERER_LOADERS: Record<FileViewerGroupId, RendererLoader> = {
  word: async () => {
    const [wordMod, rtfMod] = await Promise.all([
      import("@file-viewer/renderer-word"),
      import("@file-viewer/capability-rtf"),
    ]);
    rtfMod.enableFileViewerRtf();
    return wordMod.default;
  },
  spreadsheet: async () =>
    (await import("@file-viewer/renderer-spreadsheet")).default,
  presentation: async () => {
    const [presMod, chartsMod] = await Promise.all([
      import("@file-viewer/renderer-presentation"),
      import("@file-viewer/capability-pptx-charts"),
    ]);
    chartsMod.enableFileViewerPptxCharts();
    return presMod.default;
  },
  pdf: async () => (await import("@file-viewer/renderer-pdf")).default,
  ofd: async () => (await import("@file-viewer/renderer-ofd")).default,
  iwork: async () => (await import("@file-viewer/renderer-iwork")).default,
  archive: async () => (await import("@file-viewer/renderer-archive")).default,
  data: async () => (await import("@file-viewer/renderer-data")).default,
  epub: async () => (await import("@file-viewer/renderer-epub")).default,
  chm: async () => (await import("@file-viewer/renderer-chm")).default,
  email: async () => (await import("@file-viewer/renderer-email")).default,
  mindmap: async () => (await import("@file-viewer/renderer-mindmap")).default,
  image: async () => (await import("@file-viewer/renderer-image")).default,
};

// 宿主在读取文件时已挂载 iframe，只传入渲染分组即可提前加载对应模块。
const preloadGroup = location.hash.slice(1);
const preloadRenderer = Object.entries(RENDERER_LOADERS).find(
  ([group]) => group === preloadGroup,
)?.[1];
const preloadedRenderer = preloadRenderer?.().catch(() => undefined);

const progressiveGroups = new Set<FileViewerGroupId>([
  "word",
  "presentation",
  "spreadsheet",
  "ofd",
  "chm",
]);

/** 将渲染器的首批内容回调接到统一的文档就绪状态。 */
function withReadableStatus(
  renderer: RendererPlugin,
  group: FileViewerGroupId,
): RendererPlugin {
  if (!progressiveGroups.has(group)) return renderer;
  return {
    ...renderer,
    handlers: renderer.handlers?.map(({ rendererId, handler }) => ({
      rendererId,
      async handler(buffer, target, type, context) {
        if (!context?.renderStatus)
          return handler(buffer, target, type, context);
        const status = context.renderStatus;
        let observer: MutationObserver | undefined;
        const notifyReadable = () => {
          if (!status.isCurrent()) return;
          if (
            group === "word" &&
            !target.querySelector("section.docx > article")
          ) {
            // Word 渲染器也会把部分旧格式转换为 DOCX，并在插入页面前报告排版进度。
            if (!observer) {
              observer = new MutationObserver(notifyReadable);
              observer.observe(target, { childList: true, subtree: true });
            }
            return;
          }
          observer?.disconnect();
          status.ready();
        };
        try {
          return await handler(buffer, target, type, {
            ...context,
            onProgressiveRender: () => {
              context.onProgressiveRender?.();
              notifyReadable();
            },
          });
        } finally {
          observer?.disconnect();
        }
      },
    })),
  };
}

let viewer: ViewerInstance | null = null;
let currentTheme: ThemeMode = "dark";
let currentTokens: ViewerThemeTokens | undefined;
let shadowOverrideSheet: CSSStyleSheet | null = null;

function resolveAsset(relativePath: string): string {
  return new URL(relativePath, location.href).href;
}

function buildThemeCss(theme: ThemeMode, tokens?: ViewerThemeTokens): string {
  if (!tokens) return "";
  const isDark = theme === "dark";
  const paperShadow = isDark
    ? "0 4px 16px rgba(0, 0, 0, 0.48), 0 14px 36px rgba(0, 0, 0, 0.36)"
    : "0 1px 3px rgba(0, 0, 0, 0.06), 0 8px 24px rgba(0, 0, 0, 0.09)";
  const paperOutline = isDark
    ? "1px solid rgba(255, 255, 255, 0.08)"
    : "1px solid rgba(0, 0, 0, 0.05)";
  const vars = [
    `color-scheme: ${theme}`,
    `--file-viewer-bg: ${tokens.background}`,
    `--file-viewer-content-bg: ${tokens.surface}`,
    `--file-viewer-render-surface-background: ${tokens.surface}`,
    `--file-viewer-text: ${tokens.foreground}`,
    `--file-viewer-muted: ${tokens.mutedForeground}`,
    `--file-viewer-border: ${tokens.border}`,
    `--file-viewer-toolbar-bg: ${tokens.toolbarBg}`,
    `--file-viewer-toolbar-border: ${tokens.border}`,
    `--file-viewer-toolbar-shadow: none`,
    `--file-viewer-group-bg: ${tokens.groupBg}`,
    `--file-viewer-group-border: ${tokens.border}`,
    `--file-viewer-button-color: ${tokens.foreground}`,
    `--file-viewer-button-hover-bg: ${tokens.hoverBg}`,
    `--file-viewer-button-hover-color: ${tokens.foreground}`,
    `--file-viewer-button-disabled-color: ${tokens.mutedForeground}`,
    `--file-viewer-input-bg: ${tokens.inputBg}`,
    `--file-viewer-input-color: ${tokens.foreground}`,
    `--file-viewer-focus-ring: ${tokens.accent}`,
    `--file-viewer-font: ${tokens.fontSans}`,
  ].join(";\n  ");

  return `
:root,
:host,
:host([theme='dark']),
:host([theme='light']),
.file-viewer-web-shell,
.file-viewer-web-shell[data-viewer-theme='dark'],
.file-viewer-web-shell[data-viewer-theme='light'],
.file-viewer-web-shell[data-viewer-theme='system'] {
  ${vars};
}

html, body {
  background: ${tokens.background};
  color: ${tokens.foreground};
  font-family: ${tokens.fontSans};
}

.file-viewer-web-shell,
.file-viewer-web-content {
  background: ${tokens.background} !important;
  color: ${tokens.foreground} !important;
}

.file-viewer-web-toolbar {
  background: ${tokens.toolbarBg} !important;
  border-bottom: 1px solid ${tokens.border} !important;
  box-shadow: none !important;
  backdrop-filter: none !important;
}

.file-viewer-web-toolbar-group {
  background: ${tokens.groupBg} !important;
  border-color: ${tokens.border} !important;
  border-radius: 6px !important;
}

.file-viewer-web-search input {
  background: ${tokens.inputBg} !important;
  color: ${tokens.foreground} !important;
}

.file-viewer-web-search input::placeholder {
  color: ${tokens.mutedForeground} !important;
}

mark.flyfish-search-match {
  background: #fde047 !important;
  color: #111111 !important;
  border-radius: 2px;
  padding: 0 1px;
}

mark.flyfish-search-match--active {
  background: #f59e0b !important;
  color: #111111 !important;
  outline: 2px solid ${tokens.accent};
  outline-offset: 0;
}

.file-viewer-web-icon-button,
.file-viewer-web-button {
  color: ${tokens.foreground} !important;
  border-radius: 5px !important;
}

.file-viewer-web-icon-button:hover:not(:disabled),
.file-viewer-web-button:hover:not(:disabled) {
  background: ${tokens.hoverBg} !important;
  color: ${tokens.foreground} !important;
}

/* PDF 渲染器中性主题覆盖（消除内置 #101820 / #111827 / #edf2f7 蓝灰底色） */
.pdf-shell,
.pdf-wrapper,
[data-viewer-theme='dark'] .pdf-shell,
[data-viewer-theme='dark'] .pdf-wrapper,
[data-viewer-theme='light'] .pdf-shell,
[data-viewer-theme='light'] .pdf-wrapper {
  background: ${tokens.background} !important;
  color: ${tokens.foreground} !important;
}

.pdf-toolbar,
.pdf-nav-pane,
.pdf-nav-head,
.pdf-nav-tabs,
[data-viewer-theme='dark'] .pdf-toolbar,
[data-viewer-theme='dark'] .pdf-nav-pane,
[data-viewer-theme='dark'] .pdf-nav-head,
[data-viewer-theme='dark'] .pdf-nav-tabs {
  background: ${tokens.toolbarBg} !important;
  border-color: ${tokens.border} !important;
  color: ${tokens.foreground} !important;
  box-shadow: none !important;
}

.pdf-toolbar-group,
.pdf-page-button,
.pdf-outline-empty,
.pdf-state,
[data-viewer-theme='dark'] .pdf-toolbar-group,
[data-viewer-theme='dark'] .pdf-page-button,
[data-viewer-theme='dark'] .pdf-outline-empty,
[data-viewer-theme='dark'] .pdf-state {
  background: ${tokens.groupBg} !important;
  border-color: ${tokens.border} !important;
  color: ${tokens.foreground} !important;
}

.pdf-icon-button:hover:not(:disabled),
.pdf-scale-button:hover:not(:disabled),
.pdf-page-button:hover {
  background: ${tokens.hoverBg} !important;
  color: ${tokens.foreground} !important;
}

/* Excel 外壳与 Sheet 标签栏跟随 Terax 主题；表格数据区保持白底纸张以还原原文档配色 */
.excel-wrapper,
.excel-wrapper[data-spreadsheet-theme='dark'] {
  background: ${tokens.background} !important;
  color: ${tokens.foreground} !important;
}

.excel-wrapper .table-wrapper,
.excel-wrapper[data-spreadsheet-theme='dark'] .table-wrapper {
  background: #ffffff !important;
}

.excel-wrapper .toolbar,
.excel-wrapper[data-spreadsheet-theme='dark'] .toolbar,
.excel-wrapper .excel-comments-panel,
.excel-wrapper[data-spreadsheet-theme='dark'] .excel-comments-panel,
.excel-wrapper .excel-comment-popover,
.excel-wrapper[data-spreadsheet-theme='dark'] .excel-comment-popover {
  background: ${tokens.toolbarBg} !important;
  border-color: ${tokens.border} !important;
  color: ${tokens.foreground} !important;
}

.excel-wrapper .sheet-tab,
.excel-wrapper[data-spreadsheet-theme='dark'] .sheet-tab {
  color: ${tokens.mutedForeground} !important;
}

.excel-wrapper .sheet-tab:hover,
.excel-wrapper[data-spreadsheet-theme='dark'] .sheet-tab:hover {
  background: ${tokens.hoverBg} !important;
  color: ${tokens.foreground} !important;
}

.excel-wrapper .sheet-tab.active,
.excel-wrapper[data-spreadsheet-theme='dark'] .sheet-tab.active {
  border-color: ${tokens.accent} !important;
  background: ${tokens.accentSoft} !important;
  color: ${tokens.foreground} !important;
}

.excel-wrapper .summary,
.excel-wrapper[data-spreadsheet-theme='dark'] .summary,
.excel-wrapper .sheet-loading-summary,
.excel-wrapper[data-spreadsheet-theme='dark'] .sheet-loading-summary {
  color: ${tokens.mutedForeground} !important;
}

/* 彻底清除壳层与各渲染器内置的深蓝/浅蓝加载遮罩底色 */
.file-viewer-web-source-status,
.excel-wrapper .loading,
.excel-wrapper[data-spreadsheet-theme='dark'] .loading {
  background: ${tokens.background} !important;
  color: ${tokens.foreground} !important;
  backdrop-filter: none !important;
}

.excel-wrapper .loading-card,
.excel-wrapper[data-spreadsheet-theme='dark'] .loading-card,
.excel-wrapper .sheet-loading,
.ppt-binary-loading {
  background: ${tokens.toolbarBg} !important;
  border-color: ${tokens.border} !important;
  color: ${tokens.foreground} !important;
  box-shadow: none !important;
}

.excel-wrapper .loading-copy strong,
.excel-wrapper[data-spreadsheet-theme='dark'] .loading-copy strong {
  color: ${tokens.foreground} !important;
}

.excel-wrapper .loading-copy p,
.excel-wrapper[data-spreadsheet-theme='dark'] .loading-copy p {
  color: ${tokens.mutedForeground} !important;
}

/* Word / PPT / EPUB / Archive / Email / Mindmap / OFD 等外围画布底色统一 */
.docx-fit-viewer,
.docx-fit-viewer .docx-wrapper,
.docx-wrapper,
.msdoc-stage,
.odf-viewer,
.flyfish-rtf-viewer,
.pptx-viewer-shell,
.ppt-binary-shell,
.epub-shell,
.archive-shell,
.email-shell,
.ofd-shell,
.mindmap-shell {
  background: ${tokens.surface} !important;
  color: ${tokens.foreground} !important;
}

.docx-fit-viewer .docx-wrapper {
  display: flex !important;
  flex-direction: column !important;
  align-items: center !important;
}

.pptx-loading,
[data-viewer-theme='dark'] .pptx-loading,
.pptx-slideshow-button,
[data-viewer-theme='dark'] .pptx-slideshow-button {
  background: ${tokens.toolbarBg} !important;
  border-color: ${tokens.border} !important;
  color: ${tokens.foreground} !important;
  box-shadow: none !important;
}

.pptx-error,
[data-viewer-theme='dark'] .pptx-error,
.ppt-binary-error,
[data-viewer-theme='dark'] .ppt-binary-error {
  background: ${tokens.toolbarBg} !important;
  border-color: ${tokens.border} !important;
  color: ${tokens.foreground} !important;
  box-shadow: none !important;
}

.pptx-error p,
[data-viewer-theme='dark'] .pptx-error p,
.ppt-binary-error p,
.ppt-binary-error small,
[data-viewer-theme='dark'] .ppt-binary-error p,
[data-viewer-theme='dark'] .ppt-binary-error small {
  color: ${tokens.mutedForeground} !important;
}

/* 统一 Word / DOC / ODT / RTF 纸张本身保持白底原色，不随深浅主题反色 */
.docx-fit-viewer .docx-page-frame > section.docx,
.docx-fit-viewer .docx-flow-frame > section.docx {
  background-color: var(--file-viewer-docx-page-background, #ffffff) !important;
  color-scheme: light !important;
  box-shadow: ${paperShadow} !important;
  outline: ${paperOutline} !important;
  outline-offset: -1px !important;
}

[data-viewer-theme='dark'] .msdoc-page > .msdoc-root,
[data-viewer-theme='dark'] .odf-page,
[data-viewer-theme='dark'] .flyfish-rtf-paper {
  background: #ffffff !important;
  color: #1f1f1f !important;
  color-scheme: light !important;
  border-color: ${tokens.border} !important;
}

[data-viewer-theme='dark'] .msdoc-page > .msdoc-root span[style*='color:#000000'] {
  color: #000000 !important;
}

/* 深浅主题下统一为 DOC / ODT / RTF / PDF 纸张边缘提供柔和渐变阴影 */
.msdoc-page > .msdoc-root,
.odf-page,
.flyfish-rtf-paper,
.pdfViewer .page {
  box-shadow: ${paperShadow} !important;
  outline: ${paperOutline} !important;
  outline-offset: -1px !important;
}

::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

::-webkit-scrollbar-track {
  background: transparent;
}

::-webkit-scrollbar-thumb {
  background: ${tokens.scrollbarThumb};
  border-radius: 999px;
}

::-webkit-scrollbar-thumb:hover {
  background: ${tokens.scrollbarThumbHover};
}
`;
}

function upsertHeadStyle(css: string): void {
  let style = document.head.querySelector<HTMLStyleElement>(
    `style[${OVERRIDE_STYLE_ATTR}]`,
  );
  if (!style) {
    style = document.createElement("style");
    style.setAttribute(OVERRIDE_STYLE_ATTR, "true");
    document.head.appendChild(style);
  }
  style.textContent = css;
}

function upsertShadowOverride(shadow: ShadowRoot, css: string): void {
  // 按 Shadow DOM 规范，adoptedStyleSheets 优先级高于 <style> 元素；
  // 必须将覆盖样式表追加到 adoptedStyleSheets 末尾，才能压过 @file-viewer 内置样式。
  if ("adoptedStyleSheets" in shadow && typeof CSSStyleSheet === "function") {
    if (!shadowOverrideSheet) {
      shadowOverrideSheet = new CSSStyleSheet();
    }
    shadowOverrideSheet.replaceSync(css);
    const others = shadow.adoptedStyleSheets.filter(
      (sheet) => sheet !== shadowOverrideSheet,
    );
    shadow.adoptedStyleSheets = [...others, shadowOverrideSheet];
    return;
  }

  let style = shadow.querySelector<HTMLStyleElement>(
    `style[${OVERRIDE_STYLE_ATTR}]`,
  );
  if (!style) {
    style = document.createElement("style");
    style.setAttribute(OVERRIDE_STYLE_ATTR, "true");
    shadow.appendChild(style);
  } else if (shadow.lastChild !== style) {
    shadow.appendChild(style);
  }
  style.textContent = css;
}

function applyThemeInPlace(theme: ThemeMode, tokens?: ViewerThemeTokens): void {
  currentTheme = theme;
  if (tokens) currentTokens = tokens;

  const isDark = theme === "dark";
  document.documentElement.classList.toggle("dark", isDark);
  document.documentElement.dataset.viewerTheme = theme;
  document.documentElement.style.colorScheme = theme;

  const css = buildThemeCss(theme, currentTokens);
  if (css) {
    upsertHeadStyle(css);
  }

  const host = document.getElementById("viewer");
  if (!host) return;
  host.setAttribute("theme", theme);
  host.classList.toggle("dark", isDark);

  const shadow = host.shadowRoot;
  if (!shadow) return;
  if (css) {
    upsertShadowOverride(shadow, css);
  }

  for (const el of shadow.querySelectorAll<HTMLElement>(
    ".file-viewer-web-shell, [data-viewer-theme]",
  )) {
    el.dataset.viewerTheme = theme;
    el.classList.toggle("dark", isDark);
  }
  for (const el of shadow.querySelectorAll<HTMLElement>(
    "[data-spreadsheet-theme]",
  )) {
    el.dataset.spreadsheetTheme = theme;
    el.classList.toggle("dark", isDark);
  }
  // Word 纸张内容区始终保持白底原色，不随外壳切入暗色反色模式。
  for (const el of shadow.querySelectorAll<HTMLElement>(".docx-fit-viewer")) {
    el.dataset.docxDarkMode = "false";
  }
  // 防止响应式页框在样式尚未就绪时捕获透明背景，导致纸张透出深浅画布底色。
  for (const el of shadow.querySelectorAll<HTMLElement>(
    "[data-docx-responsive-frame='true']",
  )) {
    const captured = el.style
      .getPropertyValue("--file-viewer-docx-page-background")
      .trim()
      .toLowerCase();
    if (
      captured === "transparent" ||
      captured === "rgba(0, 0, 0, 0)" ||
      captured === "rgba(0,0,0,0)"
    ) {
      el.style.removeProperty("--file-viewer-docx-page-background");
    }
  }
  for (const el of shadow.querySelectorAll<HTMLElement>("[data-epub-theme]")) {
    el.dataset.epubTheme = theme;
  }
}

function disposeViewer(): void {
  if (!viewer) return;
  try {
    viewer.destroy();
  } catch {
    // 卸载阶段忽略渲染器内部清理异常，避免阻塞页面销毁。
  }
  viewer = null;
  shadowOverrideSheet = null;
}

window.addEventListener("pagehide", disposeViewer, { once: true });

async function openDocument(message: OpenMessage): Promise<void> {
  const { filename, buffer, locale, theme, tokens } = message;
  let readable = false;
  let loadCompleted = false;
  let completionSent = false;
  const notifyReadable = () => {
    if (!readable) {
      readable = true;
      parent.postMessage(
        { type: "terax-file-viewer-readable" },
        location.origin,
      );
    }
    if (loadCompleted && !completionSent) {
      completionSent = true;
      parent.postMessage({ type: "terax-file-viewer-loaded" }, location.origin);
    }
  };
  const reportFailure = (error: unknown) => {
    disposeViewer();
    const messageText = error instanceof Error ? error.message : String(error);
    parent.postMessage(
      { type: "terax-file-viewer-error", message: messageText },
      location.origin,
    );
  };
  try {
    applyThemeInPlace(theme, tokens);

    const group = resolveFileViewerGroup(filename);
    if (!group) {
      const ext = extractFileExtension(filename) || filename;
      throw new Error(`Unsupported file format: ${ext}`);
    }

    const renderer =
      (group === preloadGroup ? await preloadedRenderer : undefined) ??
      (await RENDERER_LOADERS[group]());
    const container = document.getElementById("viewer");
    if (!container) {
      throw new Error("Viewer mount container missing");
    }

    disposeViewer();
    viewer = mountViewer(container);
    // mountViewer 已创建 shadowRoot，立即注入 Terax 主题覆盖，杜绝加载期间闪现默认蓝底。
    applyThemeInPlace(currentTheme, currentTokens);

    // 用 File 包装字节流，确保任何内部重读都能获得未分离的新 ArrayBuffer。
    const sourceFile = new File([buffer], filename);
    await viewer.load({
      file: sourceFile,
      filename,
      options: {
        rendererMode: "replace",
        autoRenderers: false,
        renderers: [withReadableStatus(renderer, group)],
        onRenderStatus: (status) => {
          if (status.scope !== "document") return;
          if (
            status.state === "ready" &&
            (status.readiness === "renderer" || loadCompleted)
          ) {
            notifyReadable();
          }
          if (status.state === "error" && loadCompleted && !completionSent) {
            reportFailure(status.error);
          }
        },
        theme,
        locale: locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US",
        styleIsolation: "shadow",
        toolbar: { print: false, exportHtml: false, theme: false },
        docx: {
          darkMode: false,
          visualPagination: true,
          worker: true,
          workerUrl: resolveAsset("./vendor/docx/docx.worker.js"),
          workerJsZipUrl: resolveAsset("./vendor/docx/jszip.min.js"),
          workerTimeout: 90_000,
          progressive: true,
          renderPageBatchSize: 4,
          renderYieldEveryMs: 12,
          externalResourcePolicy: "block",
          externalLinkPolicy: "block",
        },
        presentation: {
          workerUrl: resolveAsset("./vendor/pptx/pptx.worker.js"),
          pptWorkerUrl: resolveAsset("./vendor/ppt/pptjs.worker.js"),
          pptVirtualize: true,
          pptCache: false,
        },
        pdf: {
          darkMode: false,
          workerUrl: resolveAsset("./vendor/pdf/pdf.worker.mjs"),
          cMapUrl: resolveAsset("./vendor/pdf/cmaps/"),
          standardFontDataUrl: resolveAsset("./vendor/pdf/standard_fonts/"),
          wasmUrl: resolveAsset("./vendor/pdf/wasm/"),
          cjkFontFallback: false,
        },
        spreadsheet: {
          worker: "auto",
          workerUrl: resolveAsset("./vendor/xlsx/sheet.worker.js"),
          textEncoding: "auto",
        },
        archive: {
          workerUrl: resolveAsset("./vendor/libarchive/worker-bundle.js"),
          wasmUrl: resolveAsset("./vendor/libarchive/libarchive.wasm"),
        },
        chm: {
          workerUrl: resolveAsset("./vendor/chm/chm.worker.js"),
          wasmModuleUrl: resolveAsset("./vendor/chm/chm_wasm.js"),
          wasmUrl: resolveAsset("./vendor/chm/chm_wasm_bg.wasm"),
        },
        iwork: {
          useWorker: true,
          workerUrl: resolveAsset("./vendor/iwork/iwork.worker.js"),
        },
      },
    });

    const state = viewer.getState();
    if (state.error) {
      throw state.error;
    }

    // 渲染器完成挂载后再次将覆盖样式表推到 adoptedStyleSheets 末尾，确保优先级最高。
    applyThemeInPlace(currentTheme, currentTokens);
    loadCompleted = true;
    if (state.renderStatus?.state !== "loading") notifyReadable();
  } catch (error) {
    reportFailure(error);
  }
}

window.addEventListener("message", (event: MessageEvent<IncomingMessage>) => {
  if (event.source !== parent || event.origin !== location.origin) return;
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "terax-file-viewer-theme") {
    applyThemeInPlace(data.theme, data.tokens);
    return;
  }

  if (data.type === "terax-file-viewer-open") {
    void openDocument(data);
  }
});

parent.postMessage({ type: "terax-file-viewer-ready" }, location.origin);
