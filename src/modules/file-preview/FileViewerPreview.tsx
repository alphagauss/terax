/**
 * 本文件封装基于隔离 iframe 的 `@file-viewer` 富文档预览面板。
 *
 * 支持直接从工作区读取二进制文件，也支持接收双模式文本视图传入的 UTF-8 内容
 * （如 CSV/TSV/RTF）；标签隐藏或卸载时立即销毁 iframe 释放 Worker 与内存。
 */

import { Button } from "@/components/controls/button";
import { Hint } from "@/components/controls/tooltip";
import { Spinner } from "@/components/ui/spinner";
import { reportError } from "@/lib/errors";
import { openSystemFile } from "@/modules/file-actions/actions";
import { subscribeActiveFile } from "@/modules/filesystem";
import { useTheme } from "@/modules/theme/ThemeProvider";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import ArrowReloadHorizontalIcon from "@hugeicons/core-free-icons/ArrowReloadHorizontalIcon";
import LinkSquare02Icon from "@hugeicons/core-free-icons/LinkSquare02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { loadPreviewBinary } from "./binaryLoader";
import { type MountedFileViewerFrame, mountFileViewerFrame } from "./frameHost";

type Status =
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "toolarge"; size: number; limit: number }
  | { kind: "error"; message: string };

type Props = {
  path: string;
  visible: boolean;
  /** 可选文本正文覆盖；提供时直接编码为 UTF-8 预览，不再触发磁盘读取。 */
  textContent?: string;
  /** 是否显示右上角「用系统默认应用打开」按钮（双模式中为避免与锁定开关重叠应关闭）。 */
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
  const { resolvedMode } = useTheme();
  const workspace = useWorkspaceEnvStore((state) => state.env);
  const hostRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<MountedFileViewerFrame | null>(null);
  const themeRef = useRef(resolvedMode);
  themeRef.current = resolvedMode;
  const localeRef = useRef(i18n.language);
  localeRef.current = i18n.language;

  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);

  const filename = path.split(/[/\\]/).pop() ?? path;
  const canOpenExternally = showExternalOpen && workspace.kind === "local";

  const handleOpenExternal = () => {
    void openSystemFile(path).catch((error) => {
      reportError(t("openExternalFailed"), { error });
    });
  };

  // 工作区文件在外部被修改时（如 AI 工具重写文档），刷新当前二进制预览。
  useEffect(() => {
    if (!visible || textContent !== undefined) return;
    return subscribeActiveFile(workspace, path, () => {
      setReloadToken((count) => count + 1);
    });
  }, [path, textContent, visible, workspace]);

  // 主题变化时平滑同步到已挂载的隔离 iframe，无需重新解析文档。
  useEffect(() => {
    frameRef.current?.setTheme(resolvedMode);
  }, [resolvedMode]);

  useEffect(() => {
    void reloadToken;
    if (!visible) {
      frameRef.current?.dispose();
      frameRef.current = null;
      return;
    }

    const container = hostRef.current;
    if (!container) return;

    const controller = new AbortController();
    setStatus({ kind: "loading" });

    const run = async () => {
      let buffer: ArrayBuffer;
      if (textContent !== undefined) {
        const encoded = new TextEncoder().encode(textContent);
        buffer = encoded.buffer.slice(
          encoded.byteOffset,
          encoded.byteOffset + encoded.byteLength,
        );
      } else {
        const loaded = await loadPreviewBinary(
          path,
          workspace,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (loaded.kind === "toolarge") {
          setStatus({
            kind: "toolarge",
            size: loaded.size,
            limit: loaded.limit,
          });
          return;
        }
        if (loaded.kind === "error") {
          setStatus({ kind: "error", message: loaded.message });
          return;
        }
        buffer = loaded.buffer;
      }

      if (controller.signal.aborted) return;

      const mounted = await mountFileViewerFrame({
        container,
        filename,
        buffer,
        locale: localeRef.current || "en",
        theme: themeRef.current,
        signal: controller.signal,
      });

      if (controller.signal.aborted) {
        mounted.dispose();
        return;
      }
      frameRef.current = mounted;
      setStatus({ kind: "ready" });
    };

    void run().catch((error) => {
      if (controller.signal.aborted) return;
      setStatus({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    });

    return () => {
      controller.abort();
      frameRef.current?.dispose();
      frameRef.current = null;
    };
  }, [filename, path, reloadToken, textContent, visible, workspace]);

  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden rounded-md bg-background">
      {canOpenExternally && status.kind === "ready" && (
        <div className="pointer-events-none absolute right-3 bottom-3 z-10">
          <Hint content={t("openInDefaultApp")}>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="pointer-events-auto bg-secondary/90 shadow-sm backdrop-blur-xs"
              onClick={handleOpenExternal}
            >
              <HugeiconsIcon icon={LinkSquare02Icon} size={13} />
              {t("openInDefaultApp")}
            </Button>
          </Hint>
        </div>
      )}

      {visible && status.kind === "loading" && (
        <div
          role="status"
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-background text-xs text-muted-foreground"
        >
          <Spinner className="size-4" aria-label={t("loading")} />
          <span>{t("loading")}</span>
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
          {canOpenExternally && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={handleOpenExternal}
            >
              <HugeiconsIcon icon={LinkSquare02Icon} size={14} />
              {t("openInDefaultApp")}
            </Button>
          )}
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

      <div ref={hostRef} className="h-full min-h-0 w-full" />
    </div>
  );
}
