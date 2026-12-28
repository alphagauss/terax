/** 按 Space 解析目录跟随：Default 固定跟随活跃工作页，其他 Space 固定绑定项目根。 */
import {
  DEFAULT_SPACE_ID,
  type Tab,
  type TerminalTab,
  type WorkbenchState,
} from "@/modules/workbench/types";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { useCallback, useEffect, useMemo, useRef } from "react";

type Result = {
  explorerRoot: string | null;
  inheritedCwdForNewTab: () => string | undefined;
  cwdForNewTabInSpace: (spaceId: string) => string | undefined;
};

export function resolveExplorerRoot(
  activeTab: Tab | undefined,
  tabs: Tab[],
  lastTerminalCwd: string | null,
  home: string | null,
): string | null {
  if (activeTab?.kind === "terminal" && activeTab.cwd) return activeTab.cwd;
  if (
    (activeTab?.kind === "editor" || activeTab?.kind === "markdown") &&
    activeTab.explorerRoot
  ) {
    return activeTab.explorerRoot;
  }
  if (lastTerminalCwd) return lastTerminalCwd;
  const anyTerm = tabs.find((t) => t.kind === "terminal" && t.cwd);
  if (anyTerm?.kind === "terminal" && anyTerm.cwd) return anyTerm.cwd;
  return home;
}

export function useWorkspaceCwd(
  workbench: WorkbenchState,
  activeSpaceId: string | null,
  home: string | null,
): Result {
  const spaces = useSpaces((state) => state.spaces);
  const lastTerminalCwds = useRef(new Map<string, string>());
  const contexts = useMemo(() => {
    const tabsBySpace = new Map<string, Tab[]>();
    for (const tab of Object.values(workbench.tabs)) {
      const tabs = tabsBySpace.get(tab.spaceId) ?? [];
      tabs.push(tab);
      tabsBySpace.set(tab.spaceId, tabs);
    }
    return new Map(
      spaces.map((space) => {
        const layout = workbench.spaces[space.id];
        const tabId = layout?.groups[layout.activeGroupId]?.activeTabId;
        const activeTab = tabId != null ? workbench.tabs[tabId] : undefined;
        const tabs = tabsBySpace.get(space.id) ?? [];
        const last = lastTerminalCwds.current.get(space.id) ?? null;
        const root =
          space.id !== DEFAULT_SPACE_ID
            ? space.root
            : tabs.length
              ? resolveExplorerRoot(activeTab, tabs, last, home)
              : null;
        const newTabCwd =
          activeTab?.kind === "terminal" && activeTab.cwd
            ? activeTab.cwd
            : ((tabs.length ? last : null) ??
              tabs.find(
                (tab): tab is TerminalTab =>
                  tab.kind === "terminal" && Boolean(tab.cwd),
              )?.cwd ??
              space.root ??
              home ??
              undefined);
        return [
          space.id,
          { activeTab, root, newTabCwd, empty: !tabs.length },
        ] as const;
      }),
    );
  }, [spaces, workbench, home]);

  useEffect(() => {
    for (const id of lastTerminalCwds.current.keys()) {
      if (!contexts.has(id)) lastTerminalCwds.current.delete(id);
    }
    for (const space of spaces) {
      const context = contexts.get(space.id);
      if (!context) continue;
      if (context.empty) lastTerminalCwds.current.delete(space.id);
      if (context.activeTab?.kind === "terminal" && context.activeTab.cwd) {
        lastTerminalCwds.current.set(space.id, context.activeTab.cwd);
      }
    }
  }, [contexts, spaces]);

  const cwdForNewTabInSpace = useCallback(
    (id: string) => contexts.get(id)?.newTabCwd,
    [contexts],
  );
  const inheritedCwdForNewTab = useCallback(
    () =>
      activeSpaceId ? cwdForNewTabInSpace(activeSpaceId) : (home ?? undefined),
    [activeSpaceId, cwdForNewTabInSpace, home],
  );
  return {
    explorerRoot: activeSpaceId
      ? (contexts.get(activeSpaceId)?.root ?? null)
      : null,
    inheritedCwdForNewTab,
    cwdForNewTabInSpace,
  };
}
