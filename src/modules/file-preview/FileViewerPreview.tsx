/**
 * 本文件封装基于隔离 iframe 的 `@file-viewer` 富文档预览面板。
 *
 * 1. 通过统一的 `useCancellableTask` + `TabTaskOverlay` 提供加载提示与超时中止能力；
 * 2. 主题切换（明暗/主题切换/自定义主题）仅原地同步 CSS 令牌，不触发整页重载；
 * 3. 超出 50 MB 默认上限但在 200 MB 硬上限内时提供「仍要打开」按钮，由可中止任务兜底。
 */

import { Button } from "@/components/controls/button";
import {
  TabTaskOverlay,
  type TabTaskOverlayTone,
} from "@/components/controls/TabTaskOverlay";
import { Hint } from "@/components/controls/tooltip";
import { reportError } from "@/lib/errors";
import { useCancellableTask } from "@/lib/useCancellableTask";
import { openSystemFile } from "@/modules/file-actions/actions";
import { subscribeActiveFile } from "@/modules/filesystem";
import { useTheme } from "@/modules/theme/ThemeProvider";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import ArrowReloadHorizontalIcon from "@hugeicons/core-free-icons/ArrowReloadHorizontalIcon";
import LinkSquare02Icon from "@hugeicons/core-free-icons/LinkSquare02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  loadPreviewBinary,
  PREVIEW_BINARY_DEFAULT_BYTES,
  PREVIEW_BINARY_FORCE_BYTES,
  type PreviewBinaryLoadResult,
} from "./binaryLoader";
import {
  extractFileExtension,
  type FileViewerGroupId,
  resolveFileViewerGroup,
} from "./fileViewerGroups";
import { type MountedFileViewerFrame, mountFileViewerFrame } from "./frameHost";
import { readTeraxViewerThemeTokens } from "./viewerTheme";

const LOADING_OVERLAY_DELAY_MS = 250;

const GROUP_OVERLAY_TONE: Record<FileViewerGroupId, TabTaskOverlayTone> = {
  word: "info",
  spreadsheet: "success",
  presentation: "warning",
  pdf: "destructive",
  ofd: "info",
  iwork: "primary",
  archive: "warning",
  data: "primary",
  epub: "info",
  chm: "info",
  email: "info",
  mindmap: "warning",
  image: "primary",
};

type Status =
  | { kind: "loading"; showOverlay: boolean }
  | { kind: "ready" }
  | { kind: "cancelled" }
  | { kind: "toolarge"; size: number; limit: number; canForce: boolean }
  | { kind: "error"; message: string };

type Props = {
  path: string;
  visible: boolean;
  /** 可选文本正文覆盖；提供时直接编码为 UTF-8 预览，不再触发磁盘读取。 */
  textContent?: string;
  /** 是否显示「用默认应用打开」按钮（双模式中为避免与锁定开关视觉冲突可关闭）。 */
  showExternalOpen?: boolean;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 隔离 iframe 富文档预览组件。 */
export function FileViewerPreview({
  path,
  visible,
  textContent,
  showExternalOpen = true,
}: Props) {
  const { t, i18n } = useTranslation("filePreview");
  const { resolvedMode, themeId, customThemes } = useTheme();
  const workspace = useWorkspaceEnvStore((state) => state.env);
  const task = useCancellableTask();
  const taskRef = useRef(task);
  taskRef.current = task;

  const hostRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<MountedFileViewerFrame | null>(null);
  const watchReadyRef = useRef<Promise<void> | null>(null);
  const themeRef = useRef(resolvedMode);
  themeRef.current = resolvedMode;
  const localeRef = useRef(i18n.language);
  localeRef.current = i18n.language;

  const filename = path.split(/[/\\]/).pop() ?? path;
  const extension = extractFileExtension(filename);
  const viewerGroup = resolveFileViewerGroup(filename);
  const isSpreadsheet = viewerGroup === "spreadsheet";
  const overlayBadge =
    extension && extension.length <= 5
      ? extension.toUpperCase()
      : (viewerGroup?.toUpperCase().slice(0, 5) ?? "FILE");
  const overlayKicker = t(
    viewerGroup ? `groups.${viewerGroup}` : "groups.fallback",
  );
  const overlayTone: TabTaskOverlayTone = viewerGroup
    ? GROUP_OVERLAY_TONE[viewerGroup]
    : "primary";
  const [status, setStatus] = useState<Status>({
    kind: "loading",
    showOverlay: false,
  });
  const [reloadToken, setReloadToken] = useState(0);
  const [forcedPath, setForcedPath] = useState<string | null>(null);

  const canOpenExternally = showExternalOpen && workspace.kind === "local";

  useEffect(() => {
    void path;
    setForcedPath(null);
  }, [path]);

  const handleOpenExternal = () => {
    void openSystemFile(path).catch((error) => {
      reportError(t("openExternalFailed"), { error });
    });
  };

  // 首次读取等监听建立，覆盖注册前的修改，同时避免注册回调取消正在进行的读取。
  useEffect(() => {
    if (!visible || textContent !== undefined) return;
    let finishRegistration!: () => void;
    watchReadyRef.current = new Promise<void>((resolve) => {
      finishRegistration = resolve;
    });
    let ready = false;
    const unsubscribe = subscribeActiveFile(
      workspace,
      path,
      () => {
        if (ready) setReloadToken((count) => count + 1);
      },
      () => {
        ready = true;
        finishRegistration();
      },
    );
    return () => {
      unsubscribe();
      watchReadyRef.current = null;
      finishRegistration();
    };
  }, [path, textContent, visible, workspace]);

  // 任何主题切换（明暗/内置/自定义主题）均等待根 CSS 变量落盘后原地同步，不触发整页重载。
  useEffect(() => {
    void themeId;
    void customThemes;
    const frameId = requestAnimationFrame(() => {
      frameRef.current?.setTheme(
        resolvedMode,
        readTeraxViewerThemeTokens(resolvedMode),
      );
    });
    return () => cancelAnimationFrame(frameId);
  }, [customThemes, resolvedMode, themeId]);

  const maxBytes =
    forcedPath === path
      ? PREVIEW_BINARY_FORCE_BYTES
      : PREVIEW_BINARY_DEFAULT_BYTES;

  useEffect(() => {
    void reloadToken;
    if (!visible) return;

    const container = hostRef.current;
    if (!container) return;
    const watchReady = watchReadyRef.current;

    let disposed = false;
    setStatus({ kind: "loading", showOverlay: false });
    const overlayTimer = window.setTimeout(() => {
      setStatus((current) =>
        current.kind === "loading"
          ? { ...current, showOverlay: true }
          : current,
      );
    }, LOADING_OVERLAY_DELAY_MS);

    const showFrame = (mounted: MountedFileViewerFrame) => {
      if (disposed || frameRef.current === mounted) return;
      clearTimeout(overlayTimer);
      frameRef.current = mounted;
      mounted.setTheme(
        themeRef.current,
        readTeraxViewerThemeTokens(themeRef.current),
      );
      setStatus({ kind: "ready" });
    };

    void taskRef.current
      .run(
        ({ signal, reportProgress }) =>
          mountFileViewerFrame({
            container,
            filename,
            loadSource: async () => {
              let source: PreviewBinaryLoadResult;
              if (textContent === undefined) {
                await watchReady;
                signal.throwIfAborted();
                reportProgress(t("readingFile"));
                source = await loadPreviewBinary(
                  path,
                  workspace,
                  signal,
                  maxBytes,
                );
              } else {
                const buffer = new TextEncoder().encode(textContent).buffer;
                source = { kind: "ok", buffer, size: buffer.byteLength };
              }
              if (source.kind === "ok") {
                reportProgress(
                  isSpreadsheet
                    ? t("parsingSpreadsheet")
                    : t("renderingDocument", {
                        size: formatBytes(source.size),
                      }),
                );
              }
              return source;
            },
            locale: localeRef.current || "en",
            theme: themeRef.current,
            tokens: readTeraxViewerThemeTokens(themeRef.current),
            signal,
            onReadable: showFrame,
          }),
        { label: t("loading"), cancelDelayMs: 1200 },
      )
      .then((result) => {
        if (disposed) {
          if (result.status === "completed" && result.value.kind === "ready") {
            result.value.mounted.dispose();
          }
          return;
        }
        if (result.status === "cancelled") {
          frameRef.current?.dispose();
          frameRef.current = null;
          setStatus({ kind: "cancelled" });
          return;
        }
        if (result.value.kind === "toolarge") {
          const { size, limit, canForce } = result.value;
          setStatus({ kind: "toolarge", size, limit, canForce });
          return;
        }
        if (result.value.kind === "error") {
          setStatus({ kind: "error", message: result.value.message });
          return;
        }
        showFrame(result.value.mounted);
      })
      .catch((error) => {
        if (disposed) return;
        frameRef.current?.dispose();
        frameRef.current = null;
        setStatus({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => clearTimeout(overlayTimer));

    return () => {
      disposed = true;
      clearTimeout(overlayTimer);
      taskRef.current.cancel();
      frameRef.current?.dispose();
      frameRef.current = null;
    };
  }, [
    filename,
    isSpreadsheet,
    maxBytes,
    path,
    reloadToken,
    t,
    textContent,
    visible,
    workspace,
  ]);

  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden rounded-md bg-background">
      {canOpenExternally && status.kind === "ready" && (
        <div className="pointer-events-none absolute right-3 bottom-3 z-10">
          <Hint content={t("openInDefaultApp")}>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="pointer-events-auto bg-popover/90 shadow-sm backdrop-blur-xs"
              onClick={handleOpenExternal}
            >
              <HugeiconsIcon icon={LinkSquare02Icon} size={13} />
              {t("openInDefaultApp")}
            </Button>
          </Hint>
        </div>
      )}

      <TabTaskOverlay
        visible={visible && status.kind === "loading" && status.showOverlay}
        badge={overlayBadge}
        kicker={overlayKicker}
        tone={overlayTone}
        label={task.progress || t("loading")}
        progress={filename}
        canCancel={task.canCancel}
        onCancel={task.cancel}
        className="bg-background backdrop-blur-none"
      />

      {status.kind === "cancelled" && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background px-6 text-center">
          <p className="text-xs text-muted-foreground">
            {t("previewCancelled")}
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setReloadToken((count) => count + 1)}
            >
              <HugeiconsIcon icon={ArrowReloadHorizontalIcon} size={14} />
              {t("retry")}
            </Button>
            {canOpenExternally && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleOpenExternal}
              >
                <HugeiconsIcon icon={LinkSquare02Icon} size={14} />
                {t("openInDefaultApp")}
              </Button>
            )}
          </div>
        </div>
      )}

      {status.kind === "toolarge" && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-background px-6 text-center">
          <div className="text-sm font-medium text-foreground">
            {t("tooLargeTitle")}
          </div>
          <div className="text-xs text-muted-foreground">
            {t("tooLargeDescription", {
              size: formatBytes(status.size),
              limit: formatBytes(status.limit),
            })}
          </div>
          <div className="mt-2 flex items-center gap-2">
            {status.canForce && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setForcedPath(path)}
              >
                {t("openAnyway")}
              </Button>
            )}
            {canOpenExternally && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleOpenExternal}
              >
                <HugeiconsIcon icon={LinkSquare02Icon} size={14} />
                {t("openInDefaultApp")}
              </Button>
            )}
          </div>
        </div>
      )}

      {status.kind === "error" && (
        <div
          role="alert"
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background px-6 text-center"
        >
          <p className="max-w-md break-words text-xs text-destructive">
            {t("previewFailed", { message: status.message })}
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setReloadToken((count) => count + 1)}
            >
              <HugeiconsIcon icon={ArrowReloadHorizontalIcon} size={14} />
              {t("retry")}
            </Button>
            {canOpenExternally && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleOpenExternal}
              >
                <HugeiconsIcon icon={LinkSquare02Icon} size={14} />
                {t("openInDefaultApp")}
              </Button>
            )}
          </div>
        </div>
      )}

      <div
        ref={hostRef}
        className={
          status.kind === "ready"
            ? "h-full min-h-0 w-full"
            : "pointer-events-none h-full min-h-0 w-full opacity-0"
        }
      />
    </div>
  );
}
