/**
 * 本文件实现零标签 Space 的基础启动页。
 * 页面只复用现有新建标签动作，不保存状态，也不作为 Workbench 标签存在。
 */

import { Kbd } from "@/components/ui/kbd";
import { cn, pathBasename } from "@/lib/utils";
import { useShortcutLabel } from "@/modules/shortcuts";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { DEFAULT_SPACE_ID } from "@/modules/workbench/types";
import ComputerTerminal02Icon from "@hugeicons/core-free-icons/ComputerTerminal02Icon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import IncognitoIcon from "@hugeicons/core-free-icons/IncognitoIcon";
import PencilEdit02Icon from "@hugeicons/core-free-icons/PencilEdit02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useTranslation } from "react-i18next";

type Props = {
  onNewTerminal: () => void;
  onNewBlock: () => void;
  onNewPrivate: () => void;
  onNewEditor: () => void;
  onNewWebPreview: () => void;
};

/**
 * Workbench 基础启动页。
 *
 * Space 没有标签时提供与标签栏新建菜单一致的入口，点击后由上层创建真实标签。
 */
export function EmptyWorkbench({
  onNewTerminal,
  onNewBlock,
  onNewPrivate,
  onNewEditor,
  onNewWebPreview,
}: Props) {
  const { t } = useTranslation("tabs");
  const newTerminalShortcut = useShortcutLabel("tab.new");
  const newBlockShortcut = useShortcutLabel("tab.newBlock");
  const newPrivateShortcut = useShortcutLabel("tab.newPrivate");
  const newEditorShortcut = useShortcutLabel("tab.newEditor");
  const newWebPreviewShortcut = useShortcutLabel("tab.newWebPreview");
  const spaceRoot = useSpaces((state) =>
    state.activeId !== DEFAULT_SPACE_ID
      ? state.spaces.find((space) => space.id === state.activeId)?.root
      : null,
  );
  const actions = [
    {
      label: t("terminal"),
      icon: ComputerTerminal02Icon,
      shortcut: newTerminalShortcut,
      tone: "bg-primary/12 text-primary",
      action: onNewTerminal,
    },
    {
      label: t("blocks"),
      icon: ComputerTerminal02Icon,
      shortcut: newBlockShortcut,
      tone: "bg-info/12 text-info",
      action: onNewBlock,
    },
    {
      label: t("editor"),
      icon: PencilEdit02Icon,
      shortcut: newEditorShortcut,
      tone: "bg-chart-4/12 text-chart-4",
      action: onNewEditor,
    },
    {
      label: t("webPreview"),
      icon: Globe02Icon,
      shortcut: newWebPreviewShortcut,
      tone: "bg-success/12 text-success",
      action: onNewWebPreview,
    },
    {
      label: t("privacy"),
      icon: IncognitoIcon,
      shortcut: newPrivateShortcut,
      tone: "bg-warning/12 text-warning",
      action: onNewPrivate,
    },
  ] as const;

  return (
    <div className="absolute inset-0 flex items-center justify-center bg-background px-8 py-12">
      <section className="w-full max-w-lg">
        <div className="mb-5 flex flex-col gap-1">
          <h1 className="break-words text-base font-semibold tracking-tight text-foreground">
            {spaceRoot
              ? t("startFromDirectory", { name: pathBasename(spaceRoot) })
              : t("start")}
          </h1>
          {spaceRoot ? (
            <p className="truncate font-mono text-xs text-muted-foreground">
              {spaceRoot}
            </p>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {actions.map(({ label, icon, shortcut, tone, action }) => (
            <button
              key={label}
              type="button"
              onClick={action}
              className="group flex items-center gap-2.5 rounded-lg border border-border/75 bg-surface-elevated/70 px-3 py-2.5 text-left transition-[background-color,border-color] duration-control ease-standard hover:border-border hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <span
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-md",
                  tone,
                )}
              >
                <HugeiconsIcon icon={icon} size={15} strokeWidth={1.85} />
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
                {label}
              </span>
              {shortcut ? (
                <Kbd className="h-5 shrink-0 bg-muted/80 text-[10px] text-muted-foreground">
                  {shortcut}
                </Kbd>
              ) : null}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
