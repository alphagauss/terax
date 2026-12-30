/**
 * 本文件提供项目级 Command 面板包装组件。
 * 将基础注册表组件的超大圆角收敛为紧凑锐利桌面规格，统一搜索框与候选项密度。
 */

import {
  Command as BaseCommand,
  CommandDialog as BaseCommandDialog,
  CommandGroup as BaseCommandGroup,
  CommandInput as BaseCommandInput,
  CommandItem as BaseCommandItem,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";
import type { ComponentProps } from "react";
import { MODAL_SURFACE_CLASS } from "./surface";

export {
  CommandEmpty,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";

/** 渲染紧凑桌面圆角的命令容器。 */
export function Command({
  className,
  ...props
}: ComponentProps<typeof BaseCommand>) {
  return <BaseCommand {...props} className={cn("rounded-xl p-1", className)} />;
}

/** 渲染紧凑桌面圆角与层级边框的命令模态弹窗。 */
export function CommandDialog({
  className,
  ...props
}: ComponentProps<typeof BaseCommandDialog>) {
  return (
    <BaseCommandDialog
      {...props}
      className={cn(
        MODAL_SURFACE_CLASS,
        "rounded-xl! p-0 duration-surface ease-standard",
        className,
      )}
    />
  );
}

/** 渲染命令面板搜索输入框。 */
export function CommandInput({
  className,
  ...props
}: ComponentProps<typeof BaseCommandInput>) {
  return (
    <BaseCommandInput {...props} className={cn("text-[13px]", className)} />
  );
}

/** 渲染紧凑密度的命令分组。 */
export function CommandGroup({
  className,
  ...props
}: ComponentProps<typeof BaseCommandGroup>) {
  return (
    <BaseCommandGroup
      {...props}
      className={cn(
        "p-1 **:[[cmdk-group-heading]]:px-2.5 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-[11px]",
        className,
      )}
    />
  );
}

/** 渲染紧凑圆角与统一选中态的命令候选项。 */
export function CommandItem({
  className,
  ...props
}: ComponentProps<typeof BaseCommandItem>) {
  return (
    <BaseCommandItem
      {...props}
      className={cn(
        "rounded-md px-2.5 py-1.5 text-[13px] in-data-[slot=dialog-content]:rounded-md data-selected:bg-selection data-selected:text-foreground",
        className,
      )}
    />
  );
}
