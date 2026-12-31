/**
 * 本文件管理 `@file-viewer` 隔离 iframe 的并发解析限流、超时熔断与生命周期销毁。
 *
 * 全窗口最多同时执行两个文档解析任务，避免多标签同时加载重型 Office/PDF 时耗尽内存；
 * 预览关闭、中止或切换时直接移除 iframe，确保所属 Worker 与解析缓存立即释放。
 */

import type { PreviewBinaryLoadResult } from "./binaryLoader";
import { resolveFileViewerGroup } from "./fileViewerGroups";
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
  loadSource: () => Promise<PreviewBinaryLoadResult>;
  locale: string;
  theme: "light" | "dark";
  tokens: ViewerThemeTokens;
  signal: AbortSignal;
  onReadable: (mounted: MountedFileViewerFrame) => void;
};

type SourceFailure = Exclude<PreviewBinaryLoadResult, { kind: "ok" }>;
type MountResult =
  | { kind: "ready"; mounted: MountedFileViewerFrame }
  | SourceFailure;

/**
 * 并行初始化隔离预览和读取文档，完成后将原始缓冲区的所有权转给 iframe。
 */
export async function mountFileViewerFrame({
  container,
  filename,
  loadSource,
  locale,
  theme,
  tokens,
  signal,
  onReadable,
}: MountOptions): Promise<MountResult> {
  signal.throwIfAborted();
  const iframe = document.createElement("iframe");
  iframe.title = `File preview - ${filename}`;
  const group = resolveFileViewerGroup(filename);
  iframe.src = group ? `${FRAME_URL}#${group}` : FRAME_URL;
  iframe.className = "block h-full w-full border-0 bg-background";
  // 搜索栏使用 form submit 触发检索，必须开放 allow-forms。
  iframe.setAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-forms allow-downloads allow-modals",
  );

  const dispose = () => {
    signal.removeEventListener("abort", dispose);
    iframe.remove();
  };
  const mounted: MountedFileViewerFrame = {
    setTheme: (nextTheme, nextTokens) => {
      iframe.contentWindow?.postMessage(
        {
          type: "terax-file-viewer-theme",
          theme: nextTheme,
          tokens: nextTokens,
        },
        location.origin,
      );
    },
    dispose,
  };

  return new Promise<MountResult>((resolve, reject) => {
    let settled = false;
    let frameReady = false;
    let readable = false;
    let buffer: ArrayBuffer | undefined;
    let releaseSlot: (() => void) | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      settled = true;
      buffer = undefined;
      clearTimeout(timeoutId);
      window.removeEventListener("message", onMessage);
      signal.removeEventListener("abort", onAbort);
      releaseSlot?.();
    };
    const fail = (error: unknown) => {
      if (settled) return;
      cleanup();
      dispose();
      reject(error);
    };
    const onAbort = () => fail(signal.reason);
    const startTimeout = () => {
      timeoutId = setTimeout(
        () => fail(new Error("Preview timed out")),
        PARSE_TIMEOUT_MS,
      );
    };

    const sendOpen = async () => {
      if (settled || !frameReady || !buffer) return;
      const source = buffer;
      buffer = undefined;
      clearTimeout(timeoutId);
      // 等待文件或 iframe 时不占用解析名额。
      const release = await acquireParseSlot(signal);
      if (settled) {
        release();
        return;
      }
      releaseSlot = release;
      startTimeout();
      iframe.contentWindow?.postMessage(
        {
          type: "terax-file-viewer-open",
          filename,
          buffer: source,
          locale,
          theme,
          tokens,
        },
        location.origin,
        [source],
      );
    };

    const onMessage = (event: MessageEvent) => {
      if (
        event.source !== iframe.contentWindow ||
        event.origin !== location.origin
      )
        return;
      const data = event.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "terax-file-viewer-ready") {
        frameReady = true;
        void sendOpen().catch(fail);
      } else if (data.type === "terax-file-viewer-error") {
        fail(new Error(String(data.message || "Preview failed")));
      } else if (
        data.type === "terax-file-viewer-readable" &&
        releaseSlot &&
        !readable
      ) {
        readable = true;
        try {
          onReadable(mounted);
        } catch (error) {
          fail(error);
        }
      } else if (data.type === "terax-file-viewer-loaded" && releaseSlot) {
        cleanup();
        signal.addEventListener("abort", dispose, { once: true });
        resolve({ kind: "ready", mounted });
      }
    };

    window.addEventListener("message", onMessage);
    signal.addEventListener("abort", onAbort, { once: true });
    container.replaceChildren(iframe);

    void loadSource()
      .then(async (source) => {
        if (settled) return;
        if (source.kind !== "ok") {
          cleanup();
          dispose();
          resolve(source);
          return;
        }
        buffer = source.buffer;
        if (!frameReady) startTimeout();
        await sendOpen();
      })
      .catch(fail);
  });
}
