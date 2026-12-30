/**
 * 本文件集中定义紧凑锐利桌面风格的浮层、模态表面与列表选中样式。
 * 供公共控件和业务浮层复用，避免各模块独立维护圆角、边框与阴影。
 */

/** 普通浮层表面（Popover、菜单、下拉列表、辅助面板）：8px 圆角 + 清晰边框与深色顶边微高光。 */
export const POPOVER_SURFACE_CLASS =
  "rounded-lg border border-border/80 bg-popover text-popover-foreground shadow-lg shadow-black/12 ring-0 dark:border-border dark:shadow-[0_12px_28px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.05)] dark:ring-0";

/** 模态对话框与命令面板表面：11px 圆角 + 强层级阴影。 */
export const MODAL_SURFACE_CLASS =
  "rounded-xl border border-border/80 bg-popover text-popover-foreground shadow-xl shadow-black/18 ring-0 dark:border-border dark:shadow-[0_20px_48px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.06)] dark:ring-0";

/** 全站列表与树节点统一选中态：柔和主色混底 + 细腻内描边，不覆盖行内语义文字色。 */
export const LIST_SELECTION_CLASS =
  "bg-selection ring-1 ring-inset ring-selection-border";

/** 设置页普通卡片与分组容器统一表面：纯中性微抬升底色 + 清晰边界。 */
export const SETTINGS_CARD_SURFACE_CLASS =
  "rounded-lg border border-border/80 bg-surface-elevated";

/** 设置页空态虚线占位卡片统一表面。 */
export const SETTINGS_CARD_DASHED_SURFACE_CLASS =
  "rounded-lg border border-dashed border-border/80 bg-surface-elevated/60";

/** 设置页可勾选选项卡片（如外观模式、主题卡）的通用表面与选中态。 */
export const SETTINGS_OPTION_CARD_CLASS =
  "rounded-lg border bg-surface-elevated transition-[color,background-color,border-color,box-shadow] duration-control ease-standard focus-visible:outline-none focus-visible:ring-0";
export const SETTINGS_OPTION_CARD_SELECTED_CLASS =
  "border-primary/70 bg-selection/60 ring-1 ring-inset ring-primary/30";
export const SETTINGS_OPTION_CARD_IDLE_CLASS =
  "border-border/80 hover:border-foreground/25";
