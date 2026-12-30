/**
 * 本文件实现 `.mmd` / `.mermaid` 图表文件的只读渲染预览。
 *
 * 复用项目已安装的 `@streamdown/mermaid`，仅在切换到预览态时按需加载，
 * 不进入主窗口启动链路，并随 Terax 明暗主题重新渲染。
 */

import { Spinner } from "@/components/ui/spinner";
import { useTheme } from "@/modules/theme/ThemeProvider";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ZoomableImage, ZoomControls } from "./ZoomControls";

type Props = {
  content: string;
  onLockedEditAttempt?: () => void;
};

type RenderState =
  | { kind: "loading" }
  | { kind: "ready"; svgUrl: string }
  | { kind: "error"; message: string };

/** Mermaid 图表安全渲染面板。 */
export function MermaidPreview({ content, onLockedEditAttempt }: Props) {
  const { t } = useTranslation("filePreview");
  const { resolvedMode } = useTheme();
  const diagramId = `terax-mermaid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [scale, setScale] = useState(1);
  const [state, setState] = useState<RenderState>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setState({ kind: "loading" });

    const renderDiagram = async () => {
      const { mermaid } = await import("@streamdown/mermaid");
      if (cancelled) return;
      const instance = mermaid.getMermaid({
        theme: resolvedMode === "dark" ? "dark" : "default",
        securityLevel: "strict",
        startOnLoad: false,
      });
      const { svg } = await instance.render(diagramId, content);
      if (cancelled) return;
      objectUrl = URL.createObjectURL(
        new Blob([svg], { type: "image/svg+xml;charset=utf-8" }),
      );
      setState({ kind: "ready", svgUrl: objectUrl });
    };

    void renderDiagram().catch((error) => {
      if (cancelled) return;
      setState({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [content, diagramId, resolvedMode]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex items-center gap-1 border-b border-border bg-card/60 px-4 py-2 pr-24">
        <ZoomControls scale={scale} onScaleChange={setScale} />
      </div>

      {/* biome-ignore lint/a11y/useKeyWithClickEvents: 只读预览区点击仅用于触发锁定开关扫光提醒 */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 非可操作控件，仅响应只读区误点反馈 */}
      <div
        className="app-scrollbar flex min-h-0 flex-1 overflow-auto p-6"
        onClick={(event) => {
          if (event.button !== 0 || event.detail !== 1) return;
          onLockedEditAttempt?.();
        }}
      >
        {state.kind === "loading" && (
          <div className="m-auto flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner className="size-4" aria-label={t("loading")} />
            <span>{t("loading")}</span>
          </div>
        )}
        {state.kind === "error" && (
          <div className="m-auto max-w-lg text-center">
            <p className="text-sm font-medium text-foreground">
              {t("mermaid.invalidTitle")}
            </p>
            <p className="mt-1 break-words font-mono text-xs text-destructive">
              {state.message}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("switchToSourceHint")}
            </p>
          </div>
        )}
        {state.kind === "ready" && (
          <ZoomableImage
            src={state.svgUrl}
            alt="Mermaid diagram"
            scale={scale}
            bordered={false}
          />
        )}
      </div>
    </div>
  );
}
