/**
 * 本文件实现提交图谱与提交详情浮窗共用的 Git 引用标签。
 * 图标由本地/远端/标签类别决定，颜色由当前分支、upstream、基准主分支和标签角色决定。
 */

import { cn } from "@/lib/utils";
import type { GitLogRef } from "@/modules/ai/lib/native";
import CloudIcon from "@hugeicons/core-free-icons/CloudIcon";
import GitBranchIcon from "@hugeicons/core-free-icons/GitBranchIcon";
import Tag01Icon from "@hugeicons/core-free-icons/Tag01Icon";
import { HugeiconsIcon } from "@hugeicons/react";

const ROLE_CLASS = {
  head: "border-blue-500 bg-blue-500 text-white dark:text-black",
  upstream: "border-violet-500 bg-violet-500 text-white dark:text-black",
  base: "border-orange-500 bg-orange-500 text-white dark:text-black",
  tag: "border-amber-600 bg-amber-600 text-white dark:text-black",
} as const;

/**
 * 渲染单个 Git 引用胶囊。
 * `iconOnly` 用于行内折叠同提交的 upstream，`full` 用于浮窗底部完整展示不截断的名称。
 */
export function GitRefBadge({
  gitRef,
  iconOnly = false,
  full = false,
  className,
}: {
  gitRef: GitLogRef;
  iconOnly?: boolean;
  full?: boolean;
  className?: string;
}) {
  const icon =
    gitRef.kind === "remote"
      ? CloudIcon
      : gitRef.kind === "tag"
        ? Tag01Icon
        : GitBranchIcon;
  const iconClassName = gitRef.kind === "tag" ? undefined : "scale-[1.2]";

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded border px-1.5 text-[11px] font-medium",
        full
          ? "min-h-5 max-w-full py-0.5 leading-tight"
          : "h-5 max-w-28 truncate",
        ROLE_CLASS[gitRef.role],
        className,
      )}
    >
      <HugeiconsIcon
        icon={icon}
        size={13}
        strokeWidth={1.8}
        className={cn("shrink-0", iconClassName)}
      />
      {iconOnly ? (
        <span className="sr-only">{gitRef.label}</span>
      ) : (
        <span className={full ? "break-all" : "truncate"}>{gitRef.label}</span>
      )}
    </span>
  );
}
