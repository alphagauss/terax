/**
 * 本文件构建命令面板中的静态命令和运行时动作。
 * 视图命令通过统一侧边栏控制器执行，不依赖容器当前所在位置。
 */

import i18n from "@/i18n";
import type { ActivityBarPosition, ActivityBarSize } from "@/modules/sidebar";
import type { Tab } from "@/modules/workbench";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import DashboardSquare01Icon from "@hugeicons/core-free-icons/DashboardSquare01Icon";
import FileEditIcon from "@hugeicons/core-free-icons/FileEditIcon";
import FileSearchIcon from "@hugeicons/core-free-icons/FileSearchIcon";
import FolderOpenIcon from "@hugeicons/core-free-icons/FolderOpenIcon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import IncognitoIcon from "@hugeicons/core-free-icons/IncognitoIcon";
import KeyboardIcon from "@hugeicons/core-free-icons/KeyboardIcon";
import LayoutTwoColumnIcon from "@hugeicons/core-free-icons/LayoutTwoColumnIcon";
import LayoutTwoRowIcon from "@hugeicons/core-free-icons/LayoutTwoRowIcon";
import PaintBoardIcon from "@hugeicons/core-free-icons/PaintBoardIcon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import Settings01Icon from "@hugeicons/core-free-icons/Settings01Icon";
import SidebarLeftIcon from "@hugeicons/core-free-icons/SidebarLeftIcon";
import SourceCodeIcon from "@hugeicons/core-free-icons/SourceCodeIcon";
import SparklesIcon from "@hugeicons/core-free-icons/SparklesIcon";
import TerminalIcon from "@hugeicons/core-free-icons/TerminalIcon";
import ViewIcon from "@hugeicons/core-free-icons/ViewIcon";
import type { PaletteItem } from "./types";

const t = (key: string, opts?: Record<string, unknown>) =>
  i18n.t(`commandPalette:${key}`, opts ?? {}) as string;

export const COMMAND_GROUPS = [
  "General",
  "Spaces",
  "Tabs",
  "Workbench",
  "Git",
  "Search",
  "View",
  "AI",
] as const;

export type CommandPaletteActionContext = {
  tabs: Tab[];
  activeId: number;
  canFind: boolean;
  explorerRoot: string | null;
  home: string | null;
  openNewWindow: () => void;
  workspaceWindowMode: "single" | "multiple";
  openNewTab: () => void;
  openNewBlock: () => void;
  openNewPrivate: () => void;
  openNewEditor: () => void;
  openNewWebPreview: () => void;
  toggleSourceControl: () => void;
  closeActiveTab: () => void;
  splitGroupRight: () => void;
  splitGroupDown: () => void;
  focusSearch: () => void;
  openWorkspaceSearch: () => void;
  focusExplorerSearch: () => void;
  toggleSidebar: () => void;
  toggleHiddenFiles: () => void;
  setActivityBarPosition: (position: ActivityBarPosition) => void;
  setActivityBarSize: (size: ActivityBarSize) => void;
  toggleAi: () => void;
  askAiSelection: () => void;
  openSettings: () => void;
  openKeyboardShortcuts: () => void;
  spaces: { id: string; name: string }[];
  activeSpaceId: string | null;
  openSpacesOverview: () => void;
  openSpaceFolder: () => void;
  switchSpace: (id: string) => void;
};

const noop = () => {};

export function createCommandItems(
  ctx: CommandPaletteActionContext,
): PaletteItem[] {
  const activeTab = ctx.tabs.find((tab) => tab.id === ctx.activeId);
  const onlyOneTab =
    !activeTab ||
    ctx.tabs.filter((tab) => tab.spaceId === activeTab.spaceId).length < 2;
  const noWorkspaceRoot = !ctx.explorerRoot && !ctx.home;
  const splitDisabled =
    !activeTab || activeTab.kind === "ai-diff"
      ? t("disabled.cannotCopyView")
      : undefined;
  const closeDisabled = onlyOneTab ? "Last tab" : undefined;
  const windowItems: PaletteItem[] =
    ctx.workspaceWindowMode === "multiple"
      ? [
          {
            id: "window.new",
            title: "New Window",
            group: "General",
            keywords: ["window", "workspace", "new"],
            icon: DashboardSquare01Icon,
            shortcutId: "window.new",
            run: ctx.openNewWindow,
          },
        ]
      : [];

  return [
    ...windowItems,
    {
      id: "settings.open",
      title: "Open settings",
      group: "General",
      keywords: ["preferences", "config"],
      icon: Settings01Icon,
      shortcutId: "settings.open",
      run: ctx.openSettings,
    },
    {
      id: "theme.pick",
      title: t("cmd.theme.pick"),
      group: "General",
      keywords: ["theme", "appearance", "color", "dark", "light"],
      icon: PaintBoardIcon,
      run: noop,
    },
    {
      id: "shortcuts.open",
      title: t("cmd.shortcuts.open"),
      group: "General",
      keywords: ["keys", "keybindings", "settings"],
      icon: KeyboardIcon,
      run: ctx.openKeyboardShortcuts,
    },
    {
      id: "spaces.overview",
      title: "Spaces: Overview",
      group: "Spaces",
      keywords: [
        "spaces",
        "sessions",
        "overview",
        "organize",
        "manage",
        "move",
      ],
      icon: DashboardSquare01Icon,
      run: ctx.openSpacesOverview,
    },
    {
      id: "spaces.openFolder",
      title: t("cmd.spaces.openFolder"),
      group: "Spaces",
      keywords: [
        "space",
        "folder",
        "project",
        "directory",
        "open",
        "workspace",
      ],
      icon: FolderOpenIcon,
      shortcutId: "folder.open",
      run: ctx.openSpaceFolder,
    },
    ...ctx.spaces.map((sp) => ({
      id: `spaces.switch.${sp.id}`,
      title: `Switch to ${sp.name}`,
      group: "Spaces" as const,
      keywords: ["space", "switch", "session", sp.name],
      icon: DashboardSquare01Icon,
      disabledReason: sp.id === ctx.activeSpaceId ? "Current space" : undefined,
      run: () => ctx.switchSpace(sp.id),
    })),
    {
      id: "tab.new",
      title: "New terminal",
      group: "Tabs",
      keywords: ["shell", "terminal", "new tab"],
      icon: TerminalIcon,
      shortcutId: "tab.new",
      run: ctx.openNewTab,
    },
    {
      id: "tab.newBlock",
      title: t("cmd.tab.newBlock"),
      group: "Tabs",
      keywords: ["blocks", "warp", "command blocks", "terminal"],
      icon: DashboardSquare01Icon,
      run: ctx.openNewBlock,
    },
    {
      id: "tab.newPrivate",
      title: t("cmd.tab.newPrivate"),
      group: "Tabs",
      keywords: ["privacy", "private", "incognito", "hidden from ai"],
      icon: IncognitoIcon,
      shortcutId: "tab.newPrivate",
      run: ctx.openNewPrivate,
    },
    {
      id: "tab.newEditor",
      title: t("cmd.tab.newEditor"),
      group: "Tabs",
      keywords: ["file", "editor", "create"],
      icon: FileEditIcon,
      shortcutId: "tab.newEditor",
      disabledReason: noWorkspaceRoot
        ? t("disabled.noWorkspaceRoot")
        : undefined,
      run: ctx.openNewEditor,
    },
    {
      id: "tab.newWebPreview",
      title: t("cmd.tab.newWebPreview"),
      group: "Tabs",
      keywords: ["browser", "web", "localhost", "preview"],
      icon: Globe02Icon,
      shortcutId: "tab.newWebPreview",
      run: ctx.openNewWebPreview,
    },
    {
      id: "tab.close",
      title: t("cmd.tab.close"),
      group: "Tabs",
      keywords: ["close", "remove", "pane"],
      icon: Cancel01Icon,
      shortcutId: "tab.close",
      disabledReason: closeDisabled,
      run: ctx.closeActiveTab,
    },
    {
      id: "workbench.splitRight",
      title: t("cmd.workbench.splitRight"),
      group: "Workbench",
      keywords: ["terminal", "pane", "split", "right", "column"],
      icon: LayoutTwoColumnIcon,
      shortcutId: "workbench.splitRight",
      disabledReason: splitDisabled,
      run: ctx.splitGroupRight,
    },
    {
      id: "workbench.splitDown",
      title: t("cmd.workbench.splitDown"),
      group: "Workbench",
      keywords: ["terminal", "pane", "split", "down", "row"],
      icon: LayoutTwoRowIcon,
      shortcutId: "workbench.splitDown",
      disabledReason: splitDisabled,
      run: ctx.splitGroupDown,
    },
    {
      id: "git.source",
      title: t("cmd.git.source"),
      group: "Git",
      keywords: ["git", "source control", "changes", "staging", "diff"],
      icon: SourceCodeIcon,
      shortcutId: "view.sourceControl",
      run: ctx.toggleSourceControl,
    },
    {
      id: "search.content",
      title: t("cmd.search.content"),
      group: "Search",
      keywords: ["grep", "ripgrep", "text", "contents", "search in files"],
      icon: FileSearchIcon,
      shortcutId: "workspaceSearch.focus",
      run: ctx.openWorkspaceSearch,
    },
    {
      id: "history.open",
      title: t("cmd.history.open"),
      group: "Search",
      keywords: ["history", "shell", "rerun", "previous commands"],
      icon: TerminalIcon,
      trailing: ">",
      run: noop,
    },
    {
      id: "search.focus",
      title: t("cmd.search.focus"),
      group: "Search",
      keywords: ["find", "terminal", "editor", "current"],
      icon: Search01Icon,
      shortcutId: "search.focus",
      disabledReason: ctx.canFind ? undefined : t("disabled.noSearchableView"),
      run: ctx.focusSearch,
    },
    {
      id: "explorer.search",
      title: t("cmd.explorer.search"),
      group: "Search",
      keywords: ["explorer", "workspace", "file", "open"],
      icon: Search01Icon,
      shortcutId: "explorer.search",
      disabledReason: ctx.explorerRoot
        ? undefined
        : t("disabled.noWorkspaceRoot"),
      run: ctx.focusExplorerSearch,
    },
    {
      id: "sidebar.toggle",
      title: t("cmd.sidebar.toggle"),
      group: "View",
      keywords: ["sidebar", "files", "explorer"],
      icon: SidebarLeftIcon,
      shortcutId: "sidebar.toggle",
      run: ctx.toggleSidebar,
    },
    {
      id: "explorer.toggleHidden",
      title: t("cmd.explorer.toggleHidden"),
      group: "View",
      keywords: ["dotfiles", "hidden", "explorer", "gitignore", "env"],
      icon: ViewIcon,
      shortcutId: "explorer.toggleHidden",
      run: ctx.toggleHiddenFiles,
    },
    ...(["default", "top", "bottom", "hidden"] as const).map((position) => ({
      id: `activityBar.position.${position}`,
      title: t(`cmd.activityBar.position.${position}`),
      group: "View" as const,
      keywords: ["activity bar", "sidebar", "position", position],
      icon: SidebarLeftIcon,
      run: () => ctx.setActivityBarPosition(position),
    })),
    ...(["default", "compact"] as const).map((size) => ({
      id: `activityBar.size.${size}`,
      title: t(`cmd.activityBar.size.${size}`),
      group: "View" as const,
      keywords: ["activity bar", "sidebar", "size", size],
      icon: SidebarLeftIcon,
      run: () => ctx.setActivityBarSize(size),
    })),
    {
      id: "ai.toggle",
      title: t("cmd.ai.toggle"),
      group: "AI",
      keywords: ["assistant", "chat", "agent"],
      icon: SparklesIcon,
      shortcutId: "ai.toggle",
      run: ctx.toggleAi,
    },
    {
      id: "ai.askSelection",
      title: t("cmd.ai.askSelection"),
      group: "AI",
      keywords: ["selection", "explain", "assistant", "chat"],
      icon: SparklesIcon,
      shortcutId: "ai.askSelection",
      run: ctx.askAiSelection,
    },
  ];
}
