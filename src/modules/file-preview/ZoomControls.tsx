/**
 * 本文件提供图片、SVG 与 Mermaid 预览共用的缩放控制条和可滚动缩放画布。
 *
 * 放大时按图片自然尺寸调整布局宽高并配合 `m-auto` 居中，避免 `transform: scale`
 * 在 flex 居中容器内把左上溢出区域裁切到不可滚动的负坐标。
 */

import { Button } from "@/components/controls/button";
import { Hint } from "@/components/controls/tooltip";
import FitToScreenIcon from "@hugeicons/core-free-icons/FitToScreenIcon";
import ZoomInAreaIcon from "@hugeicons/core-free-icons/ZoomInAreaIcon";
import ZoomOutAreaIcon from "@hugeicons/core-free-icons/ZoomOutAreaIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

export const PREVIEW_MIN_ZOOM = 0.25;
export const PREVIEW_MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;

type ZoomControlsProps = {
  scale: number;
  onScaleChange: (next: number) => void;
};

/** 缩放控制按钮组。 */
export function ZoomControls({ scale, onScaleChange }: ZoomControlsProps) {
  const { t } = useTranslation("filePreview");

  return (
    <>
      <Hint content={t("zoomOut")}>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={scale <= PREVIEW_MIN_ZOOM}
          aria-label={t("zoomOut")}
          onClick={() =>
            onScaleChange(
              Math.max(
                PREVIEW_MIN_ZOOM,
                Number((scale - ZOOM_STEP).toFixed(2)),
              ),
            )
          }
        >
          <HugeiconsIcon icon={ZoomOutAreaIcon} size={14} />
        </Button>
      </Hint>
      <span className="min-w-10 text-center text-[11px] tabular-nums text-muted-foreground">
        {Math.round(scale * 100)}%
      </span>
      <Hint content={t("zoomIn")}>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={scale >= PREVIEW_MAX_ZOOM}
          aria-label={t("zoomIn")}
          onClick={() =>
            onScaleChange(
              Math.min(
                PREVIEW_MAX_ZOOM,
                Number((scale + ZOOM_STEP).toFixed(2)),
              ),
            )
          }
        >
          <HugeiconsIcon icon={ZoomInAreaIcon} size={14} />
        </Button>
      </Hint>
      <Hint content={t("resetZoom")}>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={scale === 1}
          aria-label={t("resetZoom")}
          onClick={() => onScaleChange(1)}
        >
          <HugeiconsIcon icon={FitToScreenIcon} size={14} />
        </Button>
      </Hint>
    </>
  );
}

type ZoomableImageProps = {
  src: string;
  alt: string;
  scale: number;
  checkerboard?: boolean;
  bordered?: boolean;
  onError?: () => void;
};

/** 支持按自然尺寸四向滚动的居中图片元素（需放在 `flex overflow-auto` 容器内）。 */
export function ZoomableImage({
  src,
  alt,
  scale,
  checkerboard = false,
  bordered = true,
  onError,
}: ZoomableImageProps) {
  const [naturalSize, setNaturalSize] = useState<{
    src: string;
    width: number;
    height: number;
  } | null>(null);
  const measured = naturalSize?.src === src ? naturalSize : null;
  const zoomed = scale !== 1 && measured && measured.width > 0;

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onLoad={(event) => {
        const img = event.currentTarget;
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          setNaturalSize({
            src,
            width: img.naturalWidth,
            height: img.naturalHeight,
          });
        }
      }}
      onError={onError}
      className={
        bordered
          ? "m-auto shrink-0 rounded-md border border-border object-contain shadow-sm"
          : "m-auto shrink-0 object-contain"
      }
      style={{
        maxWidth: zoomed ? "none" : "100%",
        maxHeight: zoomed ? "none" : "100%",
        width: zoomed ? `${Math.round(measured.width * scale)}px` : undefined,
        height: zoomed ? `${Math.round(measured.height * scale)}px` : undefined,
        transform: scale !== 1 && !zoomed ? `scale(${scale})` : undefined,
        transformOrigin: scale !== 1 && !zoomed ? "top left" : undefined,
        backgroundImage: checkerboard
          ? "conic-gradient(var(--muted) 0.25turn, transparent 0.25turn 0.5turn, var(--muted) 0.5turn 0.75turn, transparent 0.75turn)"
          : undefined,
        backgroundSize: checkerboard ? "20px 20px" : undefined,
      }}
    />
  );
}
