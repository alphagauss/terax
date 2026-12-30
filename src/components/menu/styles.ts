/**
 * 本文件定义项目级菜单的紧凑密度样式。
 * 业务菜单默认复用这些样式，特殊复杂菜单可通过 className 覆盖。
 */

import { POPOVER_SURFACE_CLASS } from "@/components/controls/surface";

export const MENU_CONTENT_CLASS = `${POPOVER_SURFACE_CLASS} min-w-44 p-1`;
export const MENU_ITEM_CLASS = "gap-2 rounded-md px-2 py-1.5 text-[13px]";
export const MENU_SELECT_ITEM_CLASS =
  "gap-2 rounded-md py-1.5 pr-7 pl-2 text-[13px]";
