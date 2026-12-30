import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Trans, useTranslation } from "react-i18next";
import { isAllowedPreviewUrl, isLocalPreviewUrl } from "./lib/previewUrl";
import {
  WebPreviewAddressBar,
  type WebPreviewAddressBarHandle,
} from "./WebPreviewAddressBar";

export type WebPreviewPaneHandle = {
  reload: () => void;
  focusAddressBar: () => void;
  getUrl: () => string;
};

type Props = {
  url: string;
  visible: boolean;
  onUrlChange: (url: string) => void;
};

// Tear the iframe down after this much invisibility — a background dev
// server page can hold hundreds of MB inside the WebView.
export const WEB_PREVIEW_SUSPEND_AFTER_MS = 5 * 60 * 1000;

/** 创建预览不可见后的延迟挂起任务，并返回取消函数。 */
export function scheduleWebPreviewSuspension(
  onSuspend: () => void,
): () => void {
  const timer = setTimeout(onSuspend, WEB_PREVIEW_SUSPEND_AFTER_MS);
  return () => clearTimeout(timer);
}

/** 网页预览面板，隐藏足够长时间后卸载 iframe 以释放 WebView 内存。 */
export const WebPreviewPane = forwardRef<WebPreviewPaneHandle, Props>(
  function WebPreviewPane({ url, visible, onUrlChange }, ref) {
    const { t } = useTranslation("webPreview");
    // `nonce` is part of the iframe `key`. Bumping it remounts the iframe,
    // which is the only reliable cross-origin reload (calling
    // contentWindow.location.reload() throws on cross-origin frames).
    const [nonce, setNonce] = useState(0);
    const [loaded, setLoaded] = useState(visible);
    const addressRef = useRef<WebPreviewAddressBarHandle>(null);

    useEffect(() => {
      if (visible) {
        setLoaded(true);
        return;
      }
      return scheduleWebPreviewSuspension(() => setLoaded(false));
    }, [visible]);

    useImperativeHandle(
      ref,
      () => ({
        reload: () => {
          setLoaded(true);
          setNonce((n) => n + 1);
        },
        focusAddressBar: () => addressRef.current?.focus(),
        getUrl: () => url,
      }),
      [url],
    );

    const allowed = url ? isAllowedPreviewUrl(url) : true;
    const showXfoHint = url && allowed ? !isLocalPreviewUrl(url) : false;

    return (
      <div
        className="flex h-full w-full flex-col overflow-hidden rounded-md border border-border/60 bg-background"
        style={{
          visibility: visible ? "visible" : "hidden",
          pointerEvents: visible ? "auto" : "none",
        }}
      >
        <WebPreviewAddressBar
          ref={addressRef}
          url={url}
          onSubmit={onUrlChange}
          onReload={() => setNonce((n) => n + 1)}
        />
        {showXfoHint ? (
          <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border/60 bg-warning/8 px-3 text-[11px] text-warning">
            <HugeiconsIcon
              icon={Alert02Icon}
              size={12}
              strokeWidth={1.75}
              className="shrink-0"
            />
            <span className="truncate">{t("xfoHint")}</span>
          </div>
        ) : null}
        <div
          className={
            url && allowed
              ? "relative min-h-0 flex-1 bg-white"
              : "relative min-h-0 flex-1 bg-background"
          }
        >
          {url && !allowed ? (
            <div className="flex h-full w-full items-center justify-center p-6 text-center">
              <p className="text-xs text-destructive">{t("blockedUrl")}</p>
            </div>
          ) : url ? (
            loaded ? (
              <iframe
                key={`${url}#${nonce}`}
                src={url}
                title={t("iframeTitle")}
                className="h-full w-full border-0"
                // sandbox grants the bare minimum for a dev preview: scripts,
                // same-origin (cookies/storage for the previewed app), forms,
                // popups for "open in new tab". Critically OMITS
                // `allow-top-navigation*` — without it the iframe cannot
                // navigate the parent Tauri webview to an attacker origin,
                // which would otherwise expose `window.__TAURI__` IPC.
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
                referrerPolicy="no-referrer"
                allow="clipboard-read; clipboard-write; fullscreen"
              />
            ) : (
              <SuspendedState
                onReload={() => {
                  setLoaded(true);
                  setNonce((n) => n + 1);
                }}
              />
            )
          ) : (
            <EmptyState />
          )}
        </div>
      </div>
    );
  },
);

function SuspendedState({ onReload }: { onReload: () => void }) {
  const { t } = useTranslation("webPreview");
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="flex size-10 items-center justify-center rounded-lg border border-border/80 bg-surface-elevated text-muted-foreground">
        <HugeiconsIcon icon={Globe02Icon} size={18} strokeWidth={1.5} />
      </div>
      <div className="space-y-1">
        <p className="text-[12.5px] font-medium text-foreground">
          {t("suspended.title")}
        </p>
        <p className="max-w-xs text-[11px] leading-relaxed text-muted-foreground">
          {t("suspended.description")}
        </p>
      </div>
      <button
        type="button"
        onClick={onReload}
        className="rounded-md border border-border/80 bg-surface-elevated px-3 py-1 text-[11px] hover:bg-interactive-hover"
      >
        {t("suspended.reload")}
      </button>
    </div>
  );
}

function EmptyState() {
  const { t } = useTranslation("webPreview");
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="flex size-12 items-center justify-center rounded-lg border border-border/80 bg-surface-elevated text-muted-foreground">
        <HugeiconsIcon icon={Globe02Icon} size={20} strokeWidth={1.5} />
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-foreground">
          {t("empty.title")}
        </p>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
          <Trans
            t={t}
            i18nKey="empty.description"
            components={{
              ports: (
                <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px]" />
              ),
            }}
          />
        </p>
      </div>
    </div>
  );
}

/**
 * 本文件渲染开发服务器网页预览及其空闲挂起状态。
 * 负责 iframe 生命周期和恢复入口，不管理开发服务器进程。
 */
