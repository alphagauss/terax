/**
 * 本文件实现 Markdown 文档目录及其虚拟化标题列表。
 * 目录使用独立绘制边界，避免滚动时的高亮过渡使整张 WebView 重新栅格化。
 */

import { Hint } from "@/components/controls/tooltip";
import { cn } from "@/lib/utils";
import type { MarkdownOutlineItem } from "@/modules/markdown/lib/outline";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

const OUTLINE_ROW_HEIGHT = 30;

type Props = {
  items: readonly MarkdownOutlineItem[];
  activeId: string | null;
  onSelect: (item: MarkdownOutlineItem) => void;
};

/**
 * Markdown 文档目录。
 *
 * 负责虚拟化标题行、跟随当前阅读位置并处理标题跳转，不持有正文滚动状态。
 */
export function MarkdownOutlinePanel({ items, activeId, onSelect }: Props) {
  const { t } = useTranslation("markdown");
  const navRef = useRef<HTMLElement>(null);
  const baseLevel = useMemo(
    () => items.reduce((lowest, item) => Math.min(lowest, item.level), 6),
    [items],
  );
  const itemIndexById = useMemo(
    () => new Map(items.map((item, index) => [item.id, index])),
    [items],
  );
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => navRef.current,
    estimateSize: () => OUTLINE_ROW_HEIGHT,
    overscan: 8,
    paddingStart: 8,
    paddingEnd: 8,
    getItemKey: (index) => items[index]?.id ?? index,
  });

  useEffect(() => {
    if (!activeId) return;
    const index = itemIndexById.get(activeId);
    if (index !== undefined) {
      virtualizer.scrollToIndex(index, { align: "auto" });
    }
  }, [activeId, itemIndexById, virtualizer]);

  return (
    <div
      data-markdown-outline
      className="flex h-full min-h-0 flex-col contain-paint bg-sidebar"
    >
      <div className="flex h-12 shrink-0 items-center border-b border-border/60 px-3">
        <span className="truncate text-[13px] font-semibold text-sidebar-foreground">
          {t("outline.title")}
        </span>
      </div>
      <nav
        ref={navRef}
        aria-label={t("outline.navLabel")}
        className="app-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]"
      >
        <div
          style={{
            height: virtualizer.getTotalSize(),
            position: "relative",
            width: "100%",
          }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const item = items[virtualRow.index];
            if (!item) return null;
            const depth = item.level - baseLevel;
            const active = activeId === item.id;
            return (
              <div
                key={virtualRow.key}
                style={{
                  position: "absolute",
                  // 避免 WebView 恢复显示时漏绘 transform 定位的虚拟行。
                  top: virtualRow.start,
                  left: 0,
                  width: "100%",
                  height: virtualRow.size,
                }}
              >
                <Hint content={item.title}>
                  <button
                    aria-label={item.title}
                    type="button"
                    aria-current={active ? "location" : undefined}
                    data-active={active || undefined}
                    data-top-level={depth === 0 || undefined}
                    onClick={() => onSelect(item)}
                    className={cn(
                      "markdown-outline-item relative mx-2 h-[28px] w-[calc(100%-1rem)] truncate rounded-md pr-2.5 text-left text-[13px] leading-[28px] transition-colors",
                      "hover:bg-interactive-hover",
                      active
                        ? "font-semibold before:absolute before:inset-y-1.5 before:left-0 before:w-[2.5px] before:rounded-full before:bg-primary"
                        : depth === 0
                          ? "font-medium"
                          : "font-normal",
                    )}
                    style={{
                      paddingLeft: `${10 + depth * 12}px`,
                    }}
                  >
                    {item.title}
                  </button>
                </Hint>
              </div>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
