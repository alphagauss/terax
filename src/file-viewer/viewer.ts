/**
 * 本文件运行在独立的 `file-viewer/frame.html` iframe 内。
 *
 * 按扩展名动态加载对应的 `@file-viewer` 渲染器与离线 Worker，
 * 并通过 postMessage 与 Terax 主窗口同步文件内容和明暗主题。
 */

import {
  extractFileExtension,
  type FileViewerGroupId,
  resolveFileViewerGroup,
} from "../modules/file-preview/fileViewerGroups";
import { mountViewer } from "@file-viewer/web";

type ThemeMode = "light" | "dark" | "system";

type OpenMessage = {
  type: "terax-file-viewer-open";
  filename: string;
  buffer: ArrayBuffer;
  locale: string;
  theme: ThemeMode;
};

type ThemeMessage = {
  type: "terax-file-viewer-theme";
  theme: ThemeMode;
};

type IncomingMessage = OpenMessage | ThemeMessage;

type ViewerInstance = ReturnType<typeof mountViewer>;
type RendererLoader = () => Promise<unknown>;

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

let viewer: ViewerInstance | null = null;

function resolveAsset(relativePath: string): string {
  return new URL(relativePath, location.href).href;
}

function disposeViewer(): void {
  if (!viewer) return;
  try {
    viewer.destroy();
  } catch {
    // 卸载阶段忽略渲染器内部清理异常，避免阻塞页面销毁。
  }
  viewer = null;
}

window.addEventListener("pagehide", disposeViewer, { once: true });

async function openDocument(message: OpenMessage): Promise<void> {
  const { filename, buffer, locale, theme } = message;
  try {
    const group = resolveFileViewerGroup(filename);
    if (!group) {
      const ext = extractFileExtension(filename) || filename;
      throw new Error(`Unsupported file format: ${ext}`);
    }

    const renderer = await RENDERER_LOADERS[group]();
    const container = document.getElementById("viewer");
    if (!container) {
      throw new Error("Viewer mount container missing");
    }

    disposeViewer();
    viewer = mountViewer(container);
    await viewer.load({
      buffer,
      filename,
      options: {
        rendererMode: "replace",
        autoRenderers: false,
        renderers: [renderer as never],
        theme,
        locale: locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US",
        styleIsolation: "shadow",
        toolbar: { print: false, exportHtml: false },
        docx: {
          worker: true,
          workerUrl: resolveAsset("./vendor/docx/docx.worker.js"),
          workerJsZipUrl: resolveAsset("./vendor/docx/jszip.min.js"),
          workerTimeout: 45_000,
          progressive: true,
          renderPageBatchSize: 4,
          renderYieldEveryMs: 12,
          externalResourcePolicy: "block",
          externalLinkPolicy: "block",
        },
        presentation: {
          workerUrl: resolveAsset("./vendor/pptx/pptx.worker.js"),
          pptVirtualize: true,
          pptCache: false,
        },
        pdf: {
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

    parent.postMessage({ type: "terax-file-viewer-loaded" }, location.origin);
  } catch (error) {
    disposeViewer();
    const messageText = error instanceof Error ? error.message : String(error);
    parent.postMessage(
      { type: "terax-file-viewer-error", message: messageText },
      location.origin,
    );
  }
}

window.addEventListener("message", (event: MessageEvent<IncomingMessage>) => {
  if (event.source !== parent || event.origin !== location.origin) return;
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "terax-file-viewer-theme") {
    if (viewer && data.theme) {
      void viewer.update({ options: { theme: data.theme } });
    }
    return;
  }

  if (data.type === "terax-file-viewer-open") {
    void openDocument(data);
  }
});

parent.postMessage({ type: "terax-file-viewer-ready" }, location.origin);
