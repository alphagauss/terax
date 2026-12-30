/**
 * 本文件实现本地、WSL 与 SSH 工作区的原生图片与音视频预览。
 *
 * 复用 `usePreviewAssetUrl` 零拷贝加载大媒体资源，不再经过 CodeMirror 与文本同步模型。
 */

import { Button } from "@/components/controls/button";
import { Hint } from "@/components/controls/tooltip";
import { reportError } from "@/lib/errors";
import { usePreviewAssetUrl } from "@/modules/editor/lib/usePreviewAssetUrl";
import { openSystemFile } from "@/modules/file-actions/actions";
import { subscribeActiveFile } from "@/modules/filesystem";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import LinkSquare02Icon from "@hugeicons/core-free-icons/LinkSquare02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NativeMediaKind } from "./formatRegistry";
import { ZoomableImage, ZoomControls } from "./ZoomControls";

type Props = {
  path: string;
  media: NativeMediaKind;
  visible: boolean;
};

/** 原生图片、视频与音频预览面板。 */
export function NativeMediaPreview({ path, media, visible }: Props) {
  const { t } = useTranslation("filePreview");
  const workspace = useWorkspaceEnvStore((state) => state.env);
  // 保持订阅直到标签关闭，避免 SSH 媒体在切换标签时反复重新下载。
  const asset = usePreviewAssetUrl(path, workspace, true);
  const [scale, setScale] = useState(1);
  const [revision, setRevision] = useState(0);
  const filename = path.split(/[/\\]/).pop() ?? path;
  const canOpenExternally = workspace.kind === "local";

  useEffect(() => {
    if (!visible || workspace.kind === "ssh") return;
    return subscribeActiveFile(workspace, path, () => {
      setRevision((count) => count + 1);
    });
  }, [path, visible, workspace]);

  const mediaUrl =
    asset.url && revision > 0 && workspace.kind !== "ssh"
      ? `${asset.url}${asset.url.includes("?") ? "&" : "?"}v=${revision}`
      : asset.url;

  const handleOpenExternal = () => {
    void openSystemFile(path).catch((error) => {
      reportError(t("openExternalFailed"), { error });
    });
  };

  if (asset.error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 rounded-md bg-background px-6 text-center">
        <p className="max-w-md break-words text-xs text-destructive">
          {asset.error}
        </p>
        {canOpenExternally && (
          <Button size="sm" variant="outline" onClick={handleOpenExternal}>
            <HugeiconsIcon icon={LinkSquare02Icon} size={14} />
            {t("openInDefaultApp")}
          </Button>
        )}
      </div>
    );
  }

  if (!mediaUrl) {
    return (
      <div className="flex h-full items-center justify-center rounded-md bg-background text-xs text-muted-foreground">
        {t("common:loading")}
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-md bg-background">
      <div className="pointer-events-none absolute top-3 right-4 z-10 flex items-center gap-1">
        {media === "image" && (
          <div className="pointer-events-auto flex items-center gap-0.5 rounded-md border border-border bg-secondary/90 p-0.5 shadow-sm backdrop-blur-xs">
            <ZoomControls scale={scale} onScaleChange={setScale} />
          </div>
        )}
        {canOpenExternally && (
          <Hint content={t("openInDefaultApp")}>
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              className="pointer-events-auto bg-secondary/90 shadow-sm backdrop-blur-xs"
              aria-label={t("openInDefaultApp")}
              onClick={handleOpenExternal}
            >
              <HugeiconsIcon icon={LinkSquare02Icon} size={14} />
            </Button>
          </Hint>
        )}
      </div>

      <div className="app-scrollbar flex min-h-0 flex-1 overflow-auto p-6">
        {media === "image" && (
          <ZoomableImage
            src={mediaUrl}
            alt={filename}
            scale={scale}
            checkerboard
          />
        )}
        {media === "video" && (
          // biome-ignore lint/a11y/useMediaCaption: 本地媒体预览打开任意工作区文件，无固定字幕轨
          <video
            controls
            preload="metadata"
            className="m-auto max-h-full max-w-full rounded-md"
            src={mediaUrl}
          />
        )}
        {media === "audio" && (
          // biome-ignore lint/a11y/useMediaCaption: 本地媒体预览打开任意工作区文件，无固定字幕轨
          <audio
            controls
            preload="metadata"
            className="m-auto w-full max-w-md"
            src={mediaUrl}
          />
        )}
      </div>
    </div>
  );
}
