/**
 * 本文件实现侧边栏可折叠、可调整尺寸的分区组。
 * 分区标题和辅助说明在紧凑布局下保持可读。
 */

import { useViewScopeKey, useViewState } from "@/modules/view-state";
import { Button } from "@/components/controls/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/controls/resizable";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/controls/tooltip";
import { cn } from "@/lib/utils";
import {
  normalizeSidebarSectionLayout,
  SIDEBAR_SECTION_HEADER_HEIGHT,
  type SidebarSectionLayout,
} from "@/modules/sidebar/sectionLayout";
import { useSectionLayoutAnimation } from "@/modules/sidebar/useSectionLayoutAnimation";
import {
  getWorkspaceValue,
  setWorkspaceValue,
} from "@/modules/workspace-process";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { Fragment, type ReactNode, useCallback, useRef, useState } from "react";
import type {
  Layout,
  LayoutChangedMeta,
  PanelImperativeHandle,
} from "react-resizable-panels";

export type SidebarSectionRenderState = {
  expanded: boolean;
  /** 展开或退出过渡期间保留展示；关闭完成后由宿主释放展示树。 */
  present: boolean;
  toggle: () => void;
};

export type SidebarSectionDefinition = {
  id: string;
  title: ReactNode;
  /** 不可折叠分区可保留宿主工具栏，容器统一约束标题高度。 */
  fixedHeader?: ReactNode;
  badge?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode | ((state: SidebarSectionRenderState) => ReactNode);
  defaultSize: number;
  minSize: number;
  defaultCollapsed?: boolean;
  preservePixelSize?: boolean;
  render: (state: SidebarSectionRenderState) => ReactNode;
};

type Props = {
  id: string;
  sections: readonly SidebarSectionDefinition[];
  className?: string;
};

function storageKey(id: string): string {
  return `sidebar:sections:${id}`;
}

/** 渲染可折叠和可调整尺寸的侧边栏分区组。 */
export function SidebarSectionGroup(props: Props) {
  const scope = useViewScopeKey();
  return <ScopedSectionGroup key={scope} {...props} />;
}

function ScopedSectionGroup({ id, sections, className }: Props) {
  const [savedLayout, saveLayout] = useViewState(`sections:${id}`, () =>
    normalizeSidebarSectionLayout(
      getWorkspaceValue<unknown>(storageKey(id)),
      sections.map((section) => ({
        id: section.id,
        defaultSize: section.defaultSize,
        minSize: section.minSize,
        defaultCollapsed: section.defaultCollapsed,
      })),
    ),
  );
  const [initialLayout] = useState(savedLayout);
  const panelRefs = useRef(new Map<string, PanelImperativeHandle>());
  const sizesRef = useRef(
    new Map(
      Object.entries(initialLayout.sections).map(([sectionId, item]) => [
        sectionId,
        item.size,
      ]),
    ),
  );
  const collapsedRef = useRef(
    new Set(
      Object.entries(initialLayout.sections)
        .filter(([, item]) => item.collapsed)
        .map(([sectionId]) => sectionId),
    ),
  );
  const [collapsedSections, setCollapsedSections] = useState(
    () => new Set(collapsedRef.current),
  );
  const groupElementRef = useRef<HTMLDivElement>(null);
  const { capture: captureLayout, animating } =
    useSectionLayoutAnimation(groupElementRef);
  const retainedSections = useRef(new Set<string>());

  const persistLayout = useCallback(() => {
    const next: SidebarSectionLayout = { version: 1, sections: {} };
    for (const section of sections) {
      next.sections[section.id] = {
        size: sizesRef.current.get(section.id) ?? section.defaultSize,
        collapsed: collapsedRef.current.has(section.id),
      };
    }
    saveLayout(next);
    void setWorkspaceValue(storageKey(id), next);
  }, [id, sections]);

  const replaceCollapsedSections = useCallback((next: Set<string>) => {
    collapsedRef.current = next;
    setCollapsedSections((current) =>
      current.size === next.size &&
      [...current].every((sectionId) => next.has(sectionId))
        ? current
        : next,
    );
  }, []);

  const handleLayoutChanged = useCallback(() => {
    const nextCollapsed = new Set<string>();
    for (const section of sections) {
      const panel = panelRefs.current.get(section.id);
      if (!panel) continue;
      if (panel.isCollapsed()) nextCollapsed.add(section.id);
      else sizesRef.current.set(section.id, panel.getSize().inPixels);
    }
    replaceCollapsedSections(nextCollapsed);
    persistLayout();
  }, [persistLayout, replaceCollapsedSections, sections]);

  const handleUserLayoutChanged = useCallback(
    (_layout: Layout, meta: LayoutChangedMeta) => {
      if (meta.isUserInteraction) handleLayoutChanged();
    },
    [handleLayoutChanged],
  );

  const toggleSection = useCallback(
    (section: SidebarSectionDefinition) => {
      const panel = panelRefs.current.get(section.id);
      if (!panel) return;
      retainedSections.current = new Set(
        sections
          .filter(
            (item) =>
              !collapsedRef.current.has(item.id) ||
              (animating && retainedSections.current.has(item.id)),
          )
          .map((item) => item.id),
      );
      captureLayout();
      const wasCollapsed = collapsedRef.current.has(section.id);
      if (!wasCollapsed) {
        sizesRef.current.set(section.id, panel.getSize().inPixels);
      }
      const nextCollapsed = new Set(collapsedRef.current);
      if (wasCollapsed) nextCollapsed.delete(section.id);
      else nextCollapsed.add(section.id);
      replaceCollapsedSections(nextCollapsed);
      persistLayout();

      if (wasCollapsed) {
        panel.resize(
          `${sizesRef.current.get(section.id) ?? section.defaultSize}px`,
        );
      } else panel.collapse();
    },
    [
      animating,
      sections,
      captureLayout,
      persistLayout,
      replaceCollapsedSections,
    ],
  );

  return (
    <ResizablePanelGroup
      id={`sidebar-sections-${id}`}
      elementRef={groupElementRef}
      orientation="vertical"
      className={cn("min-h-0 flex-1 overflow-hidden", className)}
      onLayoutChanged={handleUserLayoutChanged}
    >
      {sections.map((section, index) => {
        const collapsed = collapsedSections.has(section.id);
        const state: SidebarSectionRenderState = {
          expanded: !collapsed,
          present:
            !collapsed ||
            (animating && retainedSections.current.has(section.id)),
          toggle: () => toggleSection(section),
        };
        const saved = initialLayout.sections[section.id];
        return (
          <Fragment key={section.id}>
            {index > 0 ? <ResizableHandle /> : null}
            <ResizablePanel
              id={`${id}-${section.id}`}
              panelRef={(handle) => {
                if (handle) panelRefs.current.set(section.id, handle);
                else panelRefs.current.delete(section.id);
              }}
              defaultSize={
                saved?.collapsed
                  ? `${SIDEBAR_SECTION_HEADER_HEIGHT}px`
                  : `${saved?.size ?? section.defaultSize}px`
              }
              minSize={`${section.minSize}px`}
              collapsible={!section.fixedHeader}
              collapsedSize={`${SIDEBAR_SECTION_HEADER_HEIGHT}px`}
              groupResizeBehavior={
                section.preservePixelSize
                  ? "preserve-pixel-size"
                  : "preserve-relative-size"
              }
              className="pointer-events-none min-h-0"
              style={{ overflow: "visible" }}
            >
              <div
                data-section-viewport
                className="pointer-events-none h-full overflow-hidden"
              >
                <div className="pointer-events-auto flex h-full min-h-0 flex-col bg-sidebar">
                  {section.fixedHeader ? (
                    <div
                      className="shrink-0"
                      style={{ height: SIDEBAR_SECTION_HEADER_HEIGHT }}
                    >
                      {section.fixedHeader}
                    </div>
                  ) : (
                    <SidebarSectionHeader
                      title={section.title}
                      badge={section.badge}
                      description={section.description}
                      expanded={!collapsed}
                      onToggle={state.toggle}
                      actions={
                        typeof section.actions === "function"
                          ? section.actions(state)
                          : section.actions
                      }
                    />
                  )}
                  <div
                    aria-hidden={collapsed}
                    inert={collapsed}
                    className={cn(
                      "min-h-0 flex-1 overflow-hidden",
                      collapsed && "pointer-events-none",
                    )}
                  >
                    {section.render(state)}
                  </div>
                </div>
              </div>
            </ResizablePanel>
          </Fragment>
        );
      })}
    </ResizablePanelGroup>
  );
}

function SidebarSectionHeader({
  title,
  badge,
  description,
  expanded,
  onToggle,
  actions,
}: {
  title: ReactNode;
  badge?: ReactNode;
  description?: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  actions?: ReactNode;
}) {
  return (
    <div
      style={{ height: SIDEBAR_SECTION_HEADER_HEIGHT }}
      className="group flex shrink-0 items-center border-b border-layout-divider bg-sidebar px-1.5"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded px-0.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-primary/45"
      >
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={12}
          strokeWidth={2.1}
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-pane ease-standard motion-reduce:transition-none",
            expanded ? "rotate-0" : "-rotate-90",
          )}
        />
        <span className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground transition-colors duration-feedback group-hover:text-foreground">
          {title}
        </span>
        {badge !== undefined ? (
          <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-muted/85 px-1.5 text-[10px] font-semibold tabular-nums text-muted-foreground">
            {badge}
          </span>
        ) : null}
        {description ? (
          <span className="min-w-0 truncate text-[11px] font-normal normal-case tracking-normal text-muted-foreground">
            {description}
          </span>
        ) : null}
      </button>
      {actions ? (
        <div
          className={cn(
            "ml-1 flex shrink-0 items-center gap-0.5 transition-opacity duration-feedback motion-reduce:transition-none",
            expanded
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
          )}
        >
          {actions}
        </div>
      ) : null}
    </div>
  );
}

/** 渲染分区标题栏的紧凑操作，按钮尺寸与键盘焦点沿用公共控件。 */
export function SidebarSectionAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className="cursor-pointer disabled:cursor-not-allowed"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}
