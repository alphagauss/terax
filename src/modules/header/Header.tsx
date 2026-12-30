/**
 * 本文件渲染主窗口标题栏、全局入口和窗口控制区域。
 * Agent 通知导航直接使用 Workbench 标签 ID。
 */

import { Button } from "@/components/controls/button";
import { Hint } from "@/components/controls/tooltip";
import { ErrorHistoryButton } from "@/components/errors/ErrorHistoryButton";
import { WindowControls } from "@/components/WindowControls";
import { IS_MAC, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { WINDOW_DRAG_REGION } from "@/lib/windowChrome";
import { NotificationBell } from "@/modules/agents";
import { useRemoteStore } from "@/modules/remote";
import { useTheme } from "@/modules/theme";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import CommandIcon from "@hugeicons/core-free-icons/CommandIcon";
import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
import Settings01Icon from "@hugeicons/core-free-icons/Settings01Icon";
import SidebarLeftIcon from "@hugeicons/core-free-icons/SidebarLeftIcon";
import SidebarRightIcon from "@hugeicons/core-free-icons/SidebarRightIcon";
import Sun03Icon from "@hugeicons/core-free-icons/Sun03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

type Props = {
  onToggleSidebar: () => void;
  onOpenCommandPalette: () => void;
  onActivateAgent: (tabId: number) => void;
  onActivateLocalAgent: (sessionId?: string) => void;
  onOpenSettings: () => void;
  onToggleSecondarySidebar?: () => void;
  secondarySidebarOpen?: boolean;
  spaceSwitcher: ReactNode;
};

function WindowEnvironmentLabel() {
  const { t } = useTranslation("statusbar");
  const env = useWorkspaceEnvStore((state) => state.env);
  const profileName = useRemoteStore((state) =>
    env.kind === "ssh"
      ? state.profiles.find((profile) => profile.id === env.profileId)?.name
      : undefined,
  );

  return (
    <span
      {...WINDOW_DRAG_REGION}
      className={
        env.kind === "local"
          ? "inline-flex h-5 min-w-0 items-center gap-1 rounded-sm bg-interactive-hover px-1.5 text-[11px] font-medium text-muted-foreground"
          : env.kind === "ssh"
            ? "inline-flex h-5 min-w-0 items-center gap-1 rounded-sm border border-primary/25 bg-primary/12 px-1.5 text-[11px] font-medium text-info"
            : "inline-flex h-5 min-w-0 items-center gap-1 rounded-sm border border-success/25 bg-success/12 px-1.5 text-[11px] font-medium text-success"
      }
    >
      {env.kind === "local" ? (
        t("workspace.local")
      ) : (
        <>
          <span {...WINDOW_DRAG_REGION} className="shrink-0 font-semibold">
            {env.kind === "ssh" ? "SSH" : "WSL"}
          </span>
          <span {...WINDOW_DRAG_REGION} className="truncate">
            {env.kind === "ssh" ? (profileName ?? env.profileId) : env.distro}
          </span>
        </>
      )}
    </span>
  );
}

/** 渲染应用标题栏并连接全局导航与窗口操作。 */
export function Header({
  onToggleSidebar,
  onOpenCommandPalette,
  onActivateAgent,
  onActivateLocalAgent,
  onOpenSettings,
  onToggleSecondarySidebar,
  secondarySidebarOpen = false,
  spaceSwitcher,
}: Props) {
  const { t } = useTranslation("header");
  const { resolvedMode, setMode } = useTheme();
  const settingsButton = (
    <Hint content={t("settings")}>
      <Button
        aria-label={t("settings")}
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
        onClick={onOpenSettings}
      >
        <HugeiconsIcon icon={Settings01Icon} size={15} strokeWidth={1.75} />
      </Button>
    </Hint>
  );

  const secondarySidebarButton = onToggleSecondarySidebar ? (
    <Hint content={t("toggleSecondarySidebar")}>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
        onClick={onToggleSecondarySidebar}
        aria-label={t("toggleSecondarySidebar")}
        aria-pressed={secondarySidebarOpen}
      >
        <HugeiconsIcon icon={SidebarRightIcon} size={15} strokeWidth={1.75} />
      </Button>
    </Hint>
  ) : null;

  const themeButton = (
    <Hint content={t("toggleTheme")}>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
        onClick={() => setMode(resolvedMode === "dark" ? "light" : "dark")}
        aria-label={t("toggleTheme")}
      >
        <HugeiconsIcon
          icon={resolvedMode === "dark" ? Sun03Icon : Moon02Icon}
          size={15}
          strokeWidth={1.75}
        />
      </Button>
    </Hint>
  );

  return (
    <div
      {...WINDOW_DRAG_REGION}
      className={`flex h-8 shrink-0 items-center gap-2 border-b border-layout-divider bg-sidebar select-none dark:bg-card ${
        IS_MAC ? "pr-2 pl-20" : "pr-0 pl-2"
      }`}
    >
      <div className="flex shrink-0 items-center gap-0.5">
        <Hint content={t("toggleSidebar")}>
          <Button
            aria-label={t("toggleSidebar")}
            onClick={onToggleSidebar}
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
          >
            <HugeiconsIcon
              icon={SidebarLeftIcon}
              size={18}
              strokeWidth={1.75}
            />
          </Button>
        </Hint>

        <Hint content={t("commandPalette")}>
          <Button
            aria-label={t("commandPalette")}
            size="icon-sm"
            variant="ghost"
            onClick={onOpenCommandPalette}
            className="shrink-0 gap-1.5 px-1.5"
          >
            <HugeiconsIcon icon={CommandIcon} size={14} strokeWidth={1.75} />
          </Button>
        </Hint>

        <NotificationBell
          onActivate={onActivateAgent}
          onActivateLocal={onActivateLocalAgent}
        />
      </div>

      {!IS_MAC && <span className="mx-1 h-full w-px shrink-0 bg-border/70" />}

      {IS_MAC && <span className="mr-1 h-full w-px shrink-0 bg-border/70" />}

      <div
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch"
        {...WINDOW_DRAG_REGION}
      >
        {spaceSwitcher}
        <WindowEnvironmentLabel />
        <div {...WINDOW_DRAG_REGION} className="h-full min-w-2 flex-1" />
      </div>

      <ErrorHistoryButton />
      {settingsButton}
      {themeButton}
      {secondarySidebarButton}

      {USE_CUSTOM_WINDOW_CONTROLS && (
        <>
          <span className="ml-1 h-5 w-px shrink-0 bg-border/60" />
          <WindowControls />
        </>
      )}
    </div>
  );
}
