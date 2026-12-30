/**
 * 本文件实现 `.svg` 文本文件的安全只读预览。
 *
 * 通过 Blob URL 挂载到 `<img>` 渲染，从根源阻断 SVG 内嵌脚本执行，
 * 并提供透明棋盘格底与四向可滚动缩放控制。
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ZoomableImage, ZoomControls } from "./ZoomControls";

type Props = {
  content: string;
  filename: string;
  onLockedEditAttempt?: () => void;
};

/** SVG 安全静态预览面板。 */
export function SvgPreview({ content, filename, onLockedEditAttempt }: Props) {
  const { t } = useTranslation("filePreview");
  const [scale, setScale] = useState(1);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [renderFailed, setRenderFailed] = useState(false);

  useEffect(() => {
    setRenderFailed(false);
    const url = URL.createObjectURL(
      new Blob([content], { type: "image/svg+xml;charset=utf-8" }),
    );
    setBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [content]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex items-center gap-1 border-b border-border bg-card/60 px-4 py-2 pr-24">
        <ZoomControls scale={scale} onScaleChange={setScale} />
      </div>

      {/* biome-ignore lint/a11y/useKeyWithClickEvents: 只读预览区点击仅用于触发锁定开关扫光提醒 */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 非可操作控件，仅响应只读区误点反馈 */}
      <div
        className="app-scrollbar flex min-h-0 flex-1 overflow-auto p-6"
        onClick={(event) => {
          if (event.button !== 0 || event.detail !== 1) return;
          onLockedEditAttempt?.();
        }}
      >
        {renderFailed ? (
          <div className="m-auto text-center text-xs text-destructive">
            <p>{t("svg.invalid")}</p>
            <p className="mt-1 text-muted-foreground">
              {t("switchToSourceHint")}
            </p>
          </div>
        ) : (
          blobUrl && (
            <ZoomableImage
              src={blobUrl}
              alt={filename}
              scale={scale}
              checkerboard
              onError={() => setRenderFailed(true)}
            />
          )
        )}
      </div>
    </div>
  );
}
