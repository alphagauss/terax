/**
 * 本文件提供标签页级耗时操作的统一加载与中止遮罩。
 *
 * 仅覆盖当前标签页容器，不阻断窗口其他标签、侧栏或关闭标签操作；
 * 超过阈值后呈现「中止」按钮，供 JSON 展开、大文件解析等场景复用。
 */

import { POPOVER_SURFACE_CLASS } from "@/components/controls/surface";
import { Button } from "@/components/controls/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

type Props = {
  visible: boolean;
  label: string;
  progress?: string | null;
  canCancel: boolean;
  onCancel: () => void;
  cancelLabel?: string;
  className?: string;
};

/** 标签页内通用的异步长任务进度与中止层。 */
export function TabTaskOverlay({
  visible,
  label,
  progress,
  canCancel,
  onCancel,
  cancelLabel,
  className,
}: Props) {
  const { t } = useTranslation("filePreview");
  if (!visible) return null;

  return (
    <div
      role="status"
      className={cn(
        "absolute inset-0 z-15 flex items-center justify-center bg-background/80 p-6 backdrop-blur-[2px]",
        className,
      )}
    >
      <div
        className={`flex max-w-sm flex-col items-center gap-2.5 ${POPOVER_SURFACE_CLASS} px-5 py-4 text-center`}
      >
        <div className="flex items-center gap-2 text-xs font-medium text-foreground">
          <Spinner className="size-4" aria-label={label} />
          <span>{label}</span>
        </div>
        {progress && (
          <p className="text-[11px] tabular-nums text-muted-foreground">
            {progress}
          </p>
        )}
        {canCancel && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="mt-0.5"
            onClick={onCancel}
          >
            {cancelLabel ?? t("cancelOperation")}
          </Button>
        )}
      </div>
    </div>
  );
}
