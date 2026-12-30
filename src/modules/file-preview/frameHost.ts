/**
 * 本文件管理 `@file-viewer` 隔离 iframe 的并发解析限流、超时熔断与生命周期销毁。
 *
 * 全窗口最多同时执行两个文档解析任务，避免多标签同时加载重型 Office/PDF 时耗尽内存；
 * 预览关闭、中止或切换时直接移除 iframe，确保所属 Worker 与解析缓存立即释放。
 */

import type { ViewerThemeTokens } from "./viewerTheme";

const MAX_CONCURRENT_PARSES = 2;
const PARSE_TIMEOUT_MS = 120_000;
const FRAME_URL = "/file-viewer/frame.html";

let activeParses = 0;
const waitingQueue = new Set<() => void>();

async function acquireParseSlot(signal: AbortSignal): Promise<() => void> {
  while (activeParses >= MAX_CONCURRENT_PARSES) {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        waitingQueue.delete(onReady);
        signal.removeEventListener("abort", onAbort);
      };
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        cleanup();
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      waitingQueue.add(onReady);
      if (signal.aborted) onAbort();
    });
  }
  if (signal.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  activeParses += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeParses -= 1;
    for (const resume of [...waitingQueue]) {
      resume();
    }
  };
}

export type MountedFileViewerFrame = {
  /** 原地同步更新隔离 iframe 内的明暗主题与 Terax 配色令牌，不触发重新解析。 */
  setTheme: (theme: "light" | "dark", tokens: ViewerThemeTokens) => void;
  /** 销毁 iframe 并释放底层 Worker 与内存。 */
  dispose: () => void;
};

type MountOptions = {
  container: HTMLElement;
  filename: string;
  buffer: ArrayBuffer;
  locale: string;
  theme: "light" | "dark";
  tokens: ViewerThemeTokens;
  signal: AbortSignal;
};

/**
 * 挂载隔离预览 iframe 并等待文档渲染完成。
 *
 * 内部复制一份 ArrayBuffer 转移给 iframe，不会分离调用方持有的原始缓冲区。
 */
export async function mountFileViewerFrame({
  container,
  filename,
  buffer,
  locale,
  theme,
  tokens,
  signal,
}: MountOptions): Promise<MountedFileViewerFrame> {
  const release = await acquireParseSlot(signal);
  try {
    if (signal.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    const frame = await new Promise<HTMLIFrameElement>((resolve, reject) => {
      const iframe = document.createElement("iframe");
      iframe.title = `File preview - ${filename}`;
      iframe.src = FRAME_URL;
      iframe.className = "block h-full w-full border-0 bg-background";
      // 搜索栏使用 form submit 触发检索，必须开放 allow-forms。
      iframe.setAttribute(
        "sandbox",
        "allow-scripts allow-same-origin allow-forms allow-downloads allow-modals",
      );

      let settled = false;
      let postedOpen = false;

      const sendOpen = () => {
        if (postedOpen || signal.aborted) return;
        const targetWindow = iframe.contentWindow;
        if (!targetWindow) return;
        postedOpen = true;
        const copy = buffer.slice(0);
        targetWindow.postMessage(
          {
            type: "terax-file-viewer-open",
            filename,
            buffer: copy,
            locale,
            theme,
            tokens,
          },
          location.origin,
          [copy],
        );
      };

      const cleanupListeners = () => {
        clearTimeout(timeoutId);
        window.removeEventListener("message", onMessage);
        signal.removeEventListener("abort", onAbort);
      };

      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        iframe.remove();
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      const onAbort = () => {
        fail(signal.reason ?? new DOMException("Aborted", "AbortError"));
      };

      const onMessage = (event: MessageEvent) => {
        if (
          event.source !== iframe.contentWindow ||
          event.origin !== location.origin
        ) {
          return;
        }
        const data = event.data;
        if (!data || typeof data !== "object") return;
        if (data.type === "terax-file-viewer-ready") {
          sendOpen();
          return;
        }
        if (data.type === "terax-file-viewer-error") {
          fail(new Error(String(data.message || "Preview failed")));
          return;
        }
        if (data.type === "terax-file-viewer-loaded") {
          if (settled) return;
          settled = true;
          cleanupListeners();
          resolve(iframe);
        }
      };

      const timeoutId = setTimeout(
        () => fail(new Error("Preview timed out")),
        PARSE_TIMEOUT_MS,
      );

      window.addEventListener("message", onMessage);
      signal.addEventListener("abort", onAbort, { once: true });
      iframe.addEventListener("load", sendOpen, { once: true });

      container.replaceChildren(iframe);
      if (signal.aborted) onAbort();
    });

    const handle: MountedFileViewerFrame = {
      setTheme: (nextTheme, nextTokens) => {
        frame.contentWindow?.postMessage(
          {
            type: "terax-file-viewer-theme",
            theme: nextTheme,
            tokens: nextTokens,
          },
          location.origin,
        );
      },
      dispose: () => {
        frame.remove();
      },
    };

    if (signal.aborted) {
      handle.dispose();
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    signal.addEventListener("abort", () => handle.dispose(), { once: true });
    return handle;
  } finally {
    release();
  }
}
