/**
 * 本文件提供项目级 Popover 包装组件。
 * 统一采用紧凑桌面圆角、边框与动效，保留基础组件的定位与键盘无障碍行为。
 */

import { PopoverContent as BaseContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { ComponentProps } from "react";
import { POPOVER_SURFACE_CLASS } from "./surface";

export {
  Popover,
  PopoverAnchor,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";

/** 渲染采用紧凑锐利桌面表面规范的浮层容器。 */
export function PopoverContent({
  className,
  ...props
}: ComponentProps<typeof BaseContent>) {
  return (
    <BaseContent
      {...props}
      className={cn(
        POPOVER_SURFACE_CLASS,
        "gap-2 p-3 text-xs duration-control ease-standard",
        className,
      )}
    />
  );
}
