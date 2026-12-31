/**
 * 本文件提供标签页级耗时操作的统一加载与中止遮罩。
 *
 * 仅覆盖当前标签页容器，不阻断窗口其他标签、侧栏或关闭标签操作；
 * 采用左侧格式徽章 + 阶段文案 + 右侧加载指示的紧凑桌面卡片布局，
 * 超过阈值后在卡片底栏呈现「中止」按钮，供文件预览与 JSON 树构建等场景复用。
 */

import { Button } from "@/components/controls/button";
import { POPOVER_SURFACE_CLASS } from "@/components/controls/surface";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

export type TabTaskOverlayTone =
  | "primary"
  | "info"
  | "success"
  | "warning"
  | "destructive";

const TONE_STYLES: Record<
  TabTaskOverlayTone,
  { badge: string; kicker: string; spinner: string }
> = {
  primary: {
    badge: "border-primary/20 bg-primary/12 text-primary",
    kicker: "text-primary",
    spinner: "text-primary",
  },
  info: {
    badge: "border-info/20 bg-info/12 text-info",
    kicker: "text-info",
    spinner: "text-info",
  },
  success: {
    badge: "border-success/20 bg-success/12 text-success",
    kicker: "text-success",
    spinner: "text-success",
  },
  warning: {
    badge: "border-warning/20 bg-warning/12 text-warning",
    kicker: "text-warning",
    spinner: "text-warning",
  },
  destructive: {
    badge: "border-destructive/20 bg-destructive/12 text-destructive",
    kicker: "text-destructive",
    spinner: "text-destructive",
  },
};

type Props = {
  visible: boolean;
  label: string;
  progress?: string | null;
  /** 可选格式徽章（如 XLSX、PDF、JSON），用于强化文件或任务类型识别。 */
  badge?: string | null;
  /** 可选顶部类型说明（如 Excel 表格、PDF 文档）。 */
  kicker?: string | null;
  /** 语义色调，自动映射到当前主题 token。 */
  tone?: TabTaskOverlayTone;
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
  badge,
  kicker,
  tone = "primary",
  canCancel,
  onCancel,
  cancelLabel,
  className,
}: Props) {
  const { t } = useTranslation("filePreview");
  if (!visible) return null;

  const toneStyle = TONE_STYLES[tone];
  const normalizedBadge = badge?.trim();

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "absolute inset-0 z-15 flex items-center justify-center bg-background/80 p-6 backdrop-blur-[2px]",
        className,
      )}
    >
      <div
        className={cn(
          "w-full max-w-[380px] overflow-hidden",
          POPOVER_SURFACE_CLASS,
        )}
      >
        <div className="flex items-center gap-3.5 px-4 py-3.5">
          {normalizedBadge && (
            <div
              aria-hidden="true"
              className={cn(
                "flex size-11 shrink-0 items-center justify-center rounded-lg border font-mono font-bold tracking-tight select-none",
                normalizedBadge.length > 4 ? "text-[10px]" : "text-xs",
                toneStyle.badge,
              )}
            >
              {normalizedBadge}
            </div>
          )}

          <div className="min-w-0 flex-1 text-left">
            {kicker && (
              <p
                className={cn(
                  "truncate text-[11px] font-semibold uppercase leading-4 tracking-wide",
                  toneStyle.kicker,
                )}
              >
                {kicker}
              </p>
            )}
            <p
              className={cn(
                "truncate text-[13px] font-semibold leading-5 text-foreground",
                kicker && "mt-0.5",
              )}
            >
              {label}
            </p>
            {progress && (
              <p className="mt-0.5 truncate text-xs leading-4 tabular-nums text-muted-foreground">
                {progress}
              </p>
            )}
          </div>

          <Spinner
            role="presentation"
            aria-hidden="true"
            aria-label={undefined}
            className={cn("size-5 shrink-0", toneStyle.spinner)}
          />
        </div>

        {canCancel && (
          <div className="flex items-center justify-end border-t border-border/60 bg-muted/30 px-4 py-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onCancel}
            >
              {cancelLabel ?? t("cancelOperation")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
