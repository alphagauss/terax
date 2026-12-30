/**
 * 本文件渲染 Agent 与 Channel 状态入口、未读通知和活动会话列表。
 * 终端 Agent 通过唯一标签 ID 激活，内置 Agent 使用独立入口。
 */

import { Hint } from "@/components/controls/tooltip";
import { ChannelStatusRows } from "@/modules/channels/components/ChannelStatusRows";
import { useChannelsView } from "@/modules/channels/client";
import { Button } from "@/components/controls/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/controls/popover";
import i18n from "@/i18n";
import { cn } from "@/lib/utils";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import Loading03Icon from "@hugeicons/core-free-icons/Loading03Icon";
import Notification01Icon from "@hugeicons/core-free-icons/Notification01Icon";
import Notification03Icon from "@hugeicons/core-free-icons/Notification03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { reportError } from "@/lib/errors";
import { AgentIcon } from "@/modules/agents/lib/agentIcon";
import { displayAgent } from "@/modules/agents/lib/format";
import type {
  AgentNotification,
  AgentStatus,
} from "@/modules/agents/lib/types";
import { useAgentStore } from "@/modules/agents/store/agentStore";

type Props = {
  onActivate: (tabId: number) => void;
  onActivateLocal: (sessionId?: string) => void;
};

function relativeTime(ts: number): string {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return i18n.t("agents:time.justNow");
  const m = Math.floor(s / 60);
  if (m < 60) return i18n.t("agents:time.minutesAgo", { count: m });
  const h = Math.floor(m / 60);
  if (h < 24) return i18n.t("agents:time.hoursAgo", { count: h });
  return i18n.t("agents:time.daysAgo", { count: Math.floor(h / 24) });
}

function StatusRow({
  agent,
  status,
  onClick,
}: {
  agent: string;
  status: AgentStatus;
  onClick: () => void;
}) {
  const { t } = useTranslation("agents");
  const waiting = status === "waiting";
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-accent"
    >
      <AgentIcon
        agent={agent}
        size={16}
        className="shrink-0 text-muted-foreground"
      />
      <span className="flex-1 truncate text-sm text-foreground">
        {displayAgent(agent)}
      </span>
      <span
        className={cn(
          "flex items-center gap-1.5 text-xs",
          waiting ? "font-medium text-primary" : "text-muted-foreground",
        )}
      >
        {waiting ? <span className="size-1.5 rounded-full bg-primary" /> : null}
        {waiting ? t("status.waiting") : t("status.working")}
      </span>
    </button>
  );
}

const HOOK_AGENTS = ["claude", "codex", "gemini"] as const;

function HookAgentRow({
  id,
  label,
  ready,
  installing,
  disabled,
  onToggle,
}: {
  id: string;
  label: string;
  ready: boolean;
  installing: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation("agents");
  return (
    <div className="flex items-center gap-1.5 px-1 py-1">
      <AgentIcon
        agent={id}
        size={14}
        className="shrink-0 text-muted-foreground"
      />
      <span className="flex-1 truncate text-[12px] text-muted-foreground">
        {label}
      </span>
      {ready ? (
        <span className="flex w-14 shrink-0 items-center justify-center gap-1 text-[11px] font-medium text-primary">
          <HugeiconsIcon
            icon={CheckmarkCircle02Icon}
            size={13}
            strokeWidth={1.75}
          />
          {t("hook.enabled")}
        </span>
      ) : null}
      <Hint content={t("hook.hint")}>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onToggle}
          disabled={disabled}
          aria-label={`${label}: ${t(ready ? "hook.disable" : "hook.enable")}`}
          className="w-14"
        >
          {installing ? (
            <HugeiconsIcon
              icon={Loading03Icon}
              size={12}
              strokeWidth={1.75}
              className="animate-spin"
            />
          ) : null}
          {installing
            ? t(ready ? "hook.disabling" : "hook.enabling")
            : t(ready ? "hook.disable" : "hook.enable")}
        </Button>
      </Hint>
    </div>
  );
}

function NotificationRow({
  n,
  onClick,
}: {
  n: AgentNotification;
  onClick: () => void;
}) {
  const { t } = useTranslation("agents");
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-accent"
    >
      <span className="flex w-4 shrink-0 items-center justify-center">
        {n.kind === "finished" ? (
          <HugeiconsIcon
            icon={CheckmarkCircle02Icon}
            size={15}
            strokeWidth={1.75}
            className="text-success"
          />
        ) : (
          <span
            className={cn(
              "size-1.5 rounded-full",
              n.kind === "error" ? "bg-destructive" : "bg-primary",
            )}
          />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">
        {displayAgent(n.agent)}{" "}
        <span className="text-muted-foreground">{t(`notif.${n.kind}`)}</span>
      </span>
      <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
        {relativeTime(n.at)}
      </span>
    </button>
  );
}

/** 展示 Agent 与 Channel 状态，并把用户导航到对应标签或固定 AI 会话。 */
export function NotificationBell({ onActivate, onActivateLocal }: Props) {
  const { t } = useTranslation("agents");
  const [open, setOpen] = useState(false);
  const [hooks, setHooks] = useState<Record<string, boolean>>({});
  const [installing, setInstalling] = useState<string | null>(null);
  const hookRevision = useRef(0);
  const hookPending = useRef(false);
  const channels = useChannelsView((state) => state.snapshots);
  const sessions = useAgentStore((s) => s.sessions);
  const localAgent = useAgentStore((s) => s.localAgent);
  const notifications = useAgentStore((s) => s.notifications);
  const dismissNotification = useAgentStore((s) => s.dismissNotification);
  const markAllRead = useAgentStore((s) => s.markAllRead);
  const clearNotifications = useAgentStore((s) => s.clearNotifications);

  const active = useMemo(() => Object.values(sessions), [sessions]);
  const localNotifications = notifications.filter(
    (notification) => notification.source === "local",
  );
  const terminalNotifications = notifications.filter(
    (notification) => notification.source === "terminal",
  );
  const activeCount = active.length + (localAgent ? 1 : 0);
  const waitingCount =
    active.filter((s) => s.status === "waiting").length +
    (localAgent?.status === "waiting" ? 1 : 0);
  // attention maps to an active waiting session, so only completed events add
  // to the badge to avoid double-counting.
  const unreadDone = notifications.filter(
    (n) => !n.read && n.kind !== "attention",
  ).length;
  const badge =
    waitingCount +
    unreadDone +
    channels.filter(
      (channel) => channel.issue || channel.status === "login-required",
    ).length;

  const refreshHooks = () => {
    if (hookPending.current) return;
    const revision = ++hookRevision.current;
    for (const id of HOOK_AGENTS) {
      invoke<boolean>("agent_hooks_status", { agent: id })
        .then((ok) => {
          if (hookRevision.current === revision) {
            setHooks((h) => ({ ...h, [id]: ok }));
          }
        })
        .catch(() => {});
    }
  };

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      markAllRead();
      refreshHooks();
    }
  };

  const toggleHooks = async (id: string) => {
    if (hookPending.current) return;
    hookPending.current = true;
    ++hookRevision.current;
    const enabled = hooks[id] === true;
    setInstalling(id);
    try {
      await invoke(enabled ? "agent_disable_hooks" : "agent_enable_hooks", {
        agent: id,
      });
      setHooks((h) => ({ ...h, [id]: !enabled }));
    } catch (error) {
      reportError(t("hook.updateFailed"), { error });
    } finally {
      hookPending.current = false;
      setInstalling(null);
      refreshHooks();
    }
  };

  const activate = (tabId: number) => {
    onActivate(tabId);
    setOpen(false);
  };

  const activateLocal = (sessionId?: string) => {
    onActivateLocal(sessionId);
    setOpen(false);
  };

  const activateNotification = (n: AgentNotification) => {
    dismissNotification(n.id);
    if (n.source === "local") activateLocal(n.sessionId);
    else activate(n.tabId);
  };

  const empty =
    activeCount === 0 && notifications.length === 0 && channels.length === 0;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Hint content={t("bell.title")}>
          <Button
            aria-label={t("bell.title")}
            variant="ghost"
            size="icon-sm"
            className="relative shrink-0"
          >
            <HugeiconsIcon
              icon={Notification01Icon}
              size={16}
              strokeWidth={1.75}
            />
            {badge > 0 ? (
              <span className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-0.5 text-[9px] font-semibold leading-none text-primary-foreground">
                {badge > 9 ? "9+" : badge}
              </span>
            ) : null}
          </Button>
        </Hint>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="w-76 overflow-hidden gap-0.5 p-0"
      >
        <div className="flex h-9 items-center gap-2 px-2.5 pt-0.5">
          <span className="flex gap-1 text-[13px] text-foreground">
            {t("bell.heading")}
          </span>
          <div className="ml-auto flex items-center gap-2">
            {activeCount > 0 ? (
              <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                {t("bell.active", { count: activeCount })}
              </span>
            ) : null}
            {notifications.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={clearNotifications}
              >
                {t("bell.clear")}
              </Button>
            ) : null}
          </div>
        </div>

        {empty ? (
          <div className="border-t border-border/60 px-3 py-5 text-center text-xs leading-relaxed text-muted-foreground">
            {t("bell.emptyLine1")}
            <br />
            {t("bell.emptyLine2")}
          </div>
        ) : (
          <div className="max-h-80 overflow-y-auto border-t border-border/60 p-1">
            {localNotifications.map((notification) => (
              <NotificationRow
                key={notification.id}
                n={notification}
                onClick={() => activateNotification(notification)}
              />
            ))}
            <ChannelStatusRows onActivate={() => setOpen(false)} />
            {localAgent ? (
              <StatusRow
                agent={localAgent.agent}
                status={localAgent.status}
                onClick={activateLocal}
              />
            ) : null}
            {active.map((s) => (
              <StatusRow
                key={s.tabId}
                agent={s.agent}
                status={s.status}
                onClick={() => activate(s.tabId)}
              />
            ))}
            {activeCount > 0 && terminalNotifications.length > 0 ? (
              <div className="mx-1.5 my-0.5 h-px bg-border/50" />
            ) : null}
            {terminalNotifications.map((notification) => (
              <NotificationRow
                key={notification.id}
                n={notification}
                onClick={() => activateNotification(notification)}
              />
            ))}
          </div>
        )}

        <div className="border-t border-border/60 p-1">
          <div className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            <HugeiconsIcon
              icon={Notification03Icon}
              size={11}
              strokeWidth={2}
            />
            {t("bell.alerts")}
          </div>
          {HOOK_AGENTS.map((id) => (
            <HookAgentRow
              key={id}
              id={id}
              label={displayAgent(id)}
              ready={hooks[id] === true}
              installing={installing === id}
              disabled={installing !== null || hooks[id] === undefined}
              onToggle={() => void toggleHooks(id)}
            />
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
