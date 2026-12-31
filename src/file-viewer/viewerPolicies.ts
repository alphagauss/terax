/**
 * 本文件封装 `@file-viewer` 隔离预览器的就绪接管与初始缩放策略。
 *
 * 1. 将渐进式渲染器与异步自启动渲染器（Archive / EPUB / XMind）的首次加载统一收口到
 *    `renderStatus`，避免在 Terax 宿主遮罩撤出后继续闪现渲染器内置加载提示；
 * 2. 为不同格式声明初始视图与适配策略（如 Excel 固定 100%、PDF 宽屏上限 100% 且窄屏按宽适配）。
 */

import type { FileViewerGroupId } from "../modules/file-preview/fileViewerGroups";

export type ViewerRenderStatus = {
  isCurrent: () => boolean;
  deferReady: () => void;
  ready: () => void;
};

export type ViewerHandlerContext = {
  onProgressiveRender?: () => void;
  renderStatus?: ViewerRenderStatus;
  signal?: AbortSignal;
};

type InternalViewerHandler = (
  buffer: ArrayBuffer,
  target: HTMLElement,
  type: unknown,
  context?: ViewerHandlerContext,
) => unknown;

export type ViewerRendererLike = {
  readonly handlers?: ReadonlyArray<{
    readonly rendererId: string;
    readonly handler: (
      buffer: ArrayBuffer,
      target: never,
      type: never,
      context?: never,
    ) => unknown;
  }>;
};

export type InitialViewerViewOptions = {
  initialViewState?: { scale: number };
  fit?: {
    mode: "width" | "scale-down";
    maxScale?: number;
    resize: "until-interaction";
  };
};

const PROGRESSIVE_GROUPS = new Set<FileViewerGroupId>([
  "word",
  "presentation",
  "spreadsheet",
  "ofd",
  "chm",
]);

const DEFERRED_DOM_GROUPS = new Set<FileViewerGroupId>([
  "archive",
  "epub",
  "mindmap",
]);

/** 按格式分组与扩展名解析初始缩放/适配配置。 */
export function resolveInitialViewerViewOptions(
  group: FileViewerGroupId,
  extension: string,
): InitialViewerViewOptions {
  if (group === "spreadsheet") {
    return { initialViewState: { scale: 1 } };
  }
  if (group === "pdf") {
    return {
      fit: {
        mode: "width",
        maxScale: 1,
        resize: "until-interaction",
      },
    };
  }
  if (group === "iwork" && (extension === "key" || extension === "pages")) {
    return {
      fit: {
        mode: "scale-down",
        resize: "until-interaction",
      },
    };
  }
  return {};
}

/**
 * 判断异步自启动渲染器（Archive / EPUB / XMind）是否仍停留在首次内置加载态。
 *
 * 当目录/内容就绪、弹出密码框（Archive 会主动隐藏 `.archive-state`）或进入错误态时返回 false。
 */
export function isDeferredInitialLoading(
  target: HTMLElement,
  group: FileViewerGroupId,
): boolean {
  if (group === "archive") {
    const state = target.querySelector<HTMLElement>(".archive-state");
    return Boolean(state && !state.classList.contains("archive-hidden"));
  }
  if (group === "epub") {
    const state = target.querySelector<HTMLElement>(".epub-state");
    return Boolean(
      state && !state.hidden && !state.classList.contains("error"),
    );
  }
  if (group === "mindmap") {
    const state = target.querySelector<HTMLElement>(".xmind-state");
    return Boolean(
      state && !state.hidden && !state.classList.contains("error"),
    );
  }
  return false;
}

function attachDisposeCleanup<T>(result: T, cleanup: () => void): T {
  if (!result || typeof result !== "object") return result;
  const record = result as Record<string, unknown>;
  const wrapped: Record<string, unknown> = { ...record };
  if (typeof record.unmount === "function") {
    const originalUnmount = record.unmount.bind(result) as () => unknown;
    wrapped.unmount = () => {
      cleanup();
      return originalUnmount();
    };
  }
  if (typeof record.destroy === "function") {
    const originalDestroy = record.destroy.bind(result) as () => unknown;
    wrapped.destroy = () => {
      cleanup();
      return originalDestroy();
    };
  }
  return wrapped as T;
}

/**
 * 统一包装渲染器处理器，将渐进首屏回调与异步自启动加载态接到 `renderStatus`。
 */
export function withReadableStatus<TRenderer extends ViewerRendererLike>(
  renderer: TRenderer,
  group: FileViewerGroupId,
): TRenderer {
  const isProgressive = PROGRESSIVE_GROUPS.has(group);
  const isDeferredDom = DEFERRED_DOM_GROUPS.has(group);
  if (!isProgressive && !isDeferredDom) return renderer;

  return {
    ...renderer,
    handlers: renderer.handlers?.map(({ rendererId, handler }) => {
      const invoke = handler as unknown as InternalViewerHandler;
      return {
        rendererId,
        async handler(
          buffer: ArrayBuffer,
          target: HTMLElement,
          type: unknown,
          context?: ViewerHandlerContext,
        ) {
          const status = context?.renderStatus;
          if (!status) {
            return invoke(buffer, target, type, context);
          }

          if (isDeferredDom) {
            // 异步自启动渲染器在 handler 返回后仍在后台解析，先延迟就绪以保持 Terax 遮罩可见。
            status.deferReady();
            const result = await invoke(buffer, target, type, context);
            if (!status.isCurrent()) return result;

            if (!isDeferredInitialLoading(target, group)) {
              status.ready();
              return result;
            }

            let observer: MutationObserver | undefined;
            const stopObserving = () => {
              observer?.disconnect();
              observer = undefined;
              context?.signal?.removeEventListener("abort", stopObserving);
            };
            const checkReady = () => {
              if (!status.isCurrent()) {
                stopObserving();
                return;
              }
              if (!isDeferredInitialLoading(target, group)) {
                stopObserving();
                status.ready();
              }
            };

            observer = new MutationObserver(checkReady);
            observer.observe(target, {
              attributes: true,
              attributeFilter: ["class", "hidden"],
              childList: true,
              subtree: true,
            });
            context?.signal?.addEventListener("abort", stopObserving, {
              once: true,
            });

            return attachDisposeCleanup(result, stopObserving);
          }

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
            return await invoke(buffer, target, type, {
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
      };
    }),
  } as TRenderer;
}
