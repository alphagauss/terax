/** 窗口、弹层与紧凑内嵌关闭按钮共用反馈样式。 */
import { cn } from "@/lib/utils";

export const closeIconButtonClassName =
  "grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive";

export const dialogCloseIconButtonClassName = cn(
  closeIconButtonClassName,
  "size-6",
);

/**
 * 标签页、列表项与输入内嵌等紧凑关闭按钮共用样式。
 * 默认保持次要前景色，悬停和按下通过半透明底色与正文前景色建立明确层次。
 */
export const inlineCloseIconButtonClassName =
  "grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground transition-[opacity,color,background-color] duration-feedback hover:bg-interactive-active hover:text-foreground active:bg-foreground/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
