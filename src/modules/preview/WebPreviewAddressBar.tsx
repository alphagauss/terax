/**
 * 本文件实现网页预览的地址栏和状态提示。
 * 负责地址输入、刷新、外部打开以及临时通知的交互。
 */

import { Hint } from "@/components/controls/tooltip";
import { Button } from "@/components/controls/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/menu/dropdown-menu";
import { Input } from "@/components/controls/input";
import ArrowReloadHorizontalIcon from "@hugeicons/core-free-icons/ArrowReloadHorizontalIcon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import LinkSquare02Icon from "@hugeicons/core-free-icons/LinkSquare02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

type PortPreset = {
  port: number;
  label: string;
  hint: string;
};

// Curated dev-server ports. Ordered by frontend frequency, then backend.
const PORT_PRESETS: readonly PortPreset[] = [
  { port: 5173, label: "Vite", hint: "vite, sveltekit" },
  { port: 5174, label: "Vite (alt)", hint: "second vite instance" },
  { port: 3000, label: "Next.js", hint: "next, express, rails" },
  { port: 3001, label: "Next.js (alt)", hint: "second next instance" },
  { port: 4173, label: "Vite preview", hint: "vite preview" },
  { port: 4200, label: "Angular", hint: "angular cli" },
  { port: 4321, label: "Astro", hint: "astro" },
  { port: 5500, label: "Live Server", hint: "vscode live server" },
  { port: 6006, label: "Storybook", hint: "storybook" },
  { port: 8080, label: "Webpack", hint: "webpack, vue cli" },
  { port: 8081, label: "Metro", hint: "react native metro" },
  { port: 8000, label: "Django / FastAPI", hint: "django, fastapi" },
  { port: 8888, label: "Jupyter", hint: "jupyter notebook" },
  { port: 5000, label: "Flask", hint: "flask" },
  { port: 7860, label: "Gradio", hint: "gradio" },
  { port: 11434, label: "Ollama", hint: "ollama api" },
];

export type WebPreviewAddressBarHandle = {
  focus: () => void;
};

type Props = {
  url: string;
  onSubmit: (url: string) => void;
  onReload: () => void;
};

export const WebPreviewAddressBar = forwardRef<
  WebPreviewAddressBarHandle,
  Props
>(function WebPreviewAddressBar({ url, onSubmit, onReload }, ref) {
  const { t } = useTranslation("webPreview");
  const [draft, setDraft] = useState(url);
  const inputRef = useRef<HTMLInputElement>(null);

  // Keep draft in sync when the parent updates the URL externally
  // (AI tool, detected localhost chip, etc.).
  useEffect(() => {
    setDraft(url);
  }, [url]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        el.select();
      },
    }),
    [],
  );

  const [notice, setNotice] = useState<string | null>(null);
  const [checkingPort, setCheckingPort] = useState<number | null>(null);

  const submit = () => {
    const next = normalizeUrl(draft);
    if (!next) {
      setNotice(t("addressBar.enterUrlNotice"));
      return;
    }
    setNotice(null);
    if (next !== url) onSubmit(next);
    else onReload();
  };

  const tryPort = async (port: number) => {
    setNotice(null);
    setCheckingPort(port);
    const url = `http://localhost:${port}`;
    const ok = await probeUrl(url);
    setCheckingPort(null);
    if (!ok) {
      setNotice(t("addressBar.noServerNotice", { port }));
      return;
    }
    setDraft(url);
    onSubmit(url);
  };

  return (
    <div className="shrink-0 border-b border-border/60">
      <div className="flex h-9 items-center gap-1 bg-card/40 px-1.5">
        <Hint content={t("addressBar.reloadTitle")}>
          <Button
            aria-label={t("addressBar.reloadTitle")}
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onReload}
            className="shrink-0"
          >
            <HugeiconsIcon
              icon={ArrowReloadHorizontalIcon}
              size={14}
              strokeWidth={1.75}
            />
          </Button>
        </Hint>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Hint content={t("addressBar.portsTitle")}>
              <Button
                aria-label={t("addressBar.portsTitle")}
                type="button"
                variant="ghost"
                size="sm"
                className="shrink-0 gap-1 px-1.5"
              >
                <HugeiconsIcon
                  icon={Globe02Icon}
                  size={13}
                  strokeWidth={1.75}
                />
                <span className="hidden sm:inline">
                  {t("addressBar.ports")}
                </span>
              </Button>
            </Hint>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="max-h-80 min-w-56 overflow-y-auto"
          >
            {PORT_PRESETS.map((p) => (
              <DropdownMenuItem
                key={p.port}
                onSelect={(e) => {
                  e.preventDefault();
                  void tryPort(p.port);
                }}
              >
                <span className="flex-1">{p.label}</span>
                <span className="text-xs text-muted-foreground">
                  {checkingPort === p.port
                    ? t("addressBar.checking")
                    : `:${p.port}`}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="flex min-w-0 flex-1 items-center">
          <Input
            ref={inputRef}
            value={draft}
            placeholder={t("addressBar.placeholder")}
            spellCheck={false}
            autoComplete="off"
            className="h-7 w-full bg-muted/60 px-2 placeholder:text-muted-foreground/70"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setDraft(url);
                inputRef.current?.blur();
              }
            }}
          />
        </div>
        <Hint content={t("addressBar.openInBrowserTitle")}>
          <Button
            aria-label={t("addressBar.openInBrowserTitle")}
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => {
              if (url) void openUrl(url).catch(console.error);
            }}
            className="shrink-0"
            disabled={!url}
          >
            <HugeiconsIcon
              icon={LinkSquare02Icon}
              size={14}
              strokeWidth={1.75}
            />
          </Button>
        </Hint>
      </div>
      {notice ? (
        <div className="flex items-center gap-1.5 bg-warning/8 px-3 py-1 text-[11px] text-warning">
          <span className="truncate">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="ml-auto rounded px-1 text-[10px] hover:bg-accent"
          >
            {t("addressBar.dismiss")}
          </button>
        </div>
      ) : null}
    </div>
  );
});

async function probeUrl(url: string): Promise<boolean> {
  try {
    await fetch(url, {
      method: "GET",
      mode: "no-cors",
      cache: "no-store",
      signal: AbortSignal.timeout(900),
    });
    return true;
  } catch {
    return false;
  }
}

function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^localhost(:|\/|$)/i.test(trimmed)) return `http://${trimmed}`;
  if (/^\d{1,3}(\.\d{1,3}){3}(:|\/|$)/.test(trimmed))
    return `http://${trimmed}`;
  if (/^[\w.-]+\.[a-z]{2,}/i.test(trimmed)) return `https://${trimmed}`;
  return trimmed;
}
