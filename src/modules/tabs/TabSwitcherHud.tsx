/**
 * 本文件渲染键盘标签切换浮层。
 * 标签名称和辅助信息必须在明暗主题下保持清晰可读。
 */

import {
  LIST_SELECTION_CLASS,
  MODAL_SURFACE_CLASS,
} from "@/components/controls/surface";
import { cn } from "@/lib/utils";
import type { Tab } from "@/modules/workbench";
import { useMemo } from "react";
import { labelFor } from "./lib/tabLabel";
import type { TabSwitcherState } from "./lib/useTabSwitcher";
import { TabIcon } from "./TabBar";

function subtitleFor(tab: Tab): string | null {
  if (tab.kind === "terminal")
    return tab.cwd
      ? tab.cwd.split(/[\\/]/).filter(Boolean).slice(-2).join("/") || tab.cwd
      : null;
  if (tab.kind === "editor" || tab.kind === "markdown")
    return tab.path.split(/[\\/]/).filter(Boolean).slice(-2, -1)[0] ?? null;
  return null;
}

/**
 * 渲染键盘标签切换浮层。
 *
 * 保持当前候选项清晰可辨，并展示工作页名称及必要的路径辅助信息。
 */
export function TabSwitcherHud({
  tabs,
  state,
}: {
  tabs: Tab[];
  state: TabSwitcherState;
}) {
  const byId = useMemo(() => new Map(tabs.map((t) => [t.id, t])), [tabs]);
  const rows = state.order
    .map((id) => byId.get(id))
    .filter((t): t is Tab => t !== undefined);
  const selectedId = state.order[state.index];

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center"
    >
      <div
        className={cn(
          MODAL_SURFACE_CLASS,
          "flex max-h-[60vh] w-72 flex-col gap-0.5 overflow-y-auto bg-popover/95 p-1.5 backdrop-blur-md",
        )}
      >
        {rows.map((t) => {
          const subtitle = subtitleFor(t);
          return (
            <div
              key={t.id}
              className={cn(
                "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs",
                t.id === selectedId
                  ? `${LIST_SELECTION_CLASS} text-foreground`
                  : "text-muted-foreground",
              )}
            >
              <TabIcon tab={t} />
              <span className="min-w-0 flex-1 truncate">{labelFor(t)}</span>
              {subtitle && (
                <span className="shrink-0 truncate text-[10px] text-muted-foreground">
                  {subtitle}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
