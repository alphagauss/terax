/**
 * 本文件实现支持「源码 / 预览」切换的文本文件视图外壳。
 *
 * 默认以源码态打开（复用完整 CodeMirror 编辑器），右上角挂载与 Markdown 相同的
 * 锁定切换开关；仅在切换到预览态时才懒加载对应预览渲染器。
 */

import { Button } from "@/components/controls/button";
import {
  type DocumentViewMode,
  DocumentViewToggle,
  type DocumentViewToggleHandle,
} from "@/components/controls/DocumentViewToggle";
import { EditorView, type EditorPaneHandle } from "@/modules/editor";
import {
  FORCE_READ_LIMIT,
  useDocument,
} from "@/modules/editor/lib/useDocument";
import type { EditorTab } from "@/modules/workbench/types";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { extractFileExtension } from "./fileViewerGroups";
import type { DualModeRendererKind } from "./formatRegistry";

const JsonPreview = lazy(() =>
  import("./JsonPreview").then((module) => ({ default: module.JsonPreview })),
);
const SvgPreview = lazy(() =>
  import("./SvgPreview").then((module) => ({ default: module.SvgPreview })),
);
const HtmlPreview = lazy(() =>
  import("./HtmlPreview").then((module) => ({ default: module.HtmlPreview })),
);
const MermaidPreview = lazy(() =>
  import("./MermaidPreview").then((module) => ({
    default: module.MermaidPreview,
  })),
);
const FileViewerPreview = lazy(() =>
  import("./FileViewerPreview").then((module) => ({
    default: module.FileViewerPreview,
  })),
);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

type RenderedPaneProps = {
  path: string;
  renderer: DualModeRendererKind;
  visible: boolean;
  onLockedEditAttempt: () => void;
};

function DualModeRenderedPane({
  path,
  renderer,
  visible,
  onLockedEditAttempt,
}: RenderedPaneProps) {
  const { t } = useTranslation("filePreview");
  const { doc, openAnyway } = useDocument({ path, active: visible });
  const filename = path.split(/[/\\]/).pop() ?? path;
  const supportsRawBytesFallback = renderer === "csv" || renderer === "rtf";

  if (doc.status === "loading") {
    return (
      <div className="flex h-full items-center justify-center bg-background text-xs text-muted-foreground">
        {t("common:loading")}
      </div>
    );
  }
  if (doc.status === "error") {
    return (
      <div className="flex h-full items-center justify-center bg-background px-6 text-center text-xs text-destructive">
        {doc.message}
      </div>
    );
  }
  // GBK/GB18030 编码的 CSV/TSV 或超大 CSV/RTF，直接交由 FileViewerPreview 读取原始字节
  // 以启用编码自动检测与 50 MB / 200 MB 分级上限控制。
  if (
    (doc.status === "binary" || doc.status === "toolarge") &&
    supportsRawBytesFallback
  ) {
    return (
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center bg-background text-xs text-muted-foreground">
            {t("common:loading")}
          </div>
        }
      >
        <FileViewerPreview
          path={path}
          visible={visible}
          showExternalOpen={false}
        />
      </Suspense>
    );
  }
  if (doc.status === "toolarge") {
    const canForce = doc.size <= FORCE_READ_LIMIT;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-background px-6 text-center">
        <div className="text-sm font-medium text-foreground">
          {t("tooLargeTitle")}
        </div>
        <div className="text-xs text-muted-foreground">
          {t("tooLargeDescription", {
            size: formatBytes(doc.size),
            limit: formatBytes(doc.limit),
          })}
        </div>
        {canForce && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-2"
            onClick={openAnyway}
          >
            {t("openAnyway")}
          </Button>
        )}
      </div>
    );
  }
  if (doc.status === "binary") {
    return (
      <div className="flex h-full items-center justify-center bg-background px-6 text-center text-xs text-muted-foreground">
        {t("cannotRenderText")}
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center bg-background text-xs text-muted-foreground">
          {t("common:loading")}
        </div>
      }
    >
      {renderer === "json" && (
        <JsonPreview
          content={doc.content}
          allowComments={extractFileExtension(path) === "jsonc"}
          onLockedEditAttempt={onLockedEditAttempt}
        />
      )}
      {renderer === "svg" && (
        <SvgPreview
          content={doc.content}
          filename={filename}
          onLockedEditAttempt={onLockedEditAttempt}
        />
      )}
      {renderer === "html" && (
        <HtmlPreview content={doc.content} filename={filename} />
      )}
      {renderer === "mermaid" && (
        <MermaidPreview
          content={doc.content}
          onLockedEditAttempt={onLockedEditAttempt}
        />
      )}
      {supportsRawBytesFallback && (
        <FileViewerPreview
          path={path}
          visible={visible}
          textContent={doc.content}
          showExternalOpen={false}
        />
      )}
    </Suspense>
  );
}

type Props = {
  tab: EditorTab;
  renderer: DualModeRendererKind;
  visible: boolean;
  focused: boolean;
  registerHandle: (id: number, handle: EditorPaneHandle | null) => void;
  onDirtyChange: (id: number, dirty: boolean) => void;
  onCloseTab: (id: number) => void;
};

/** 源码默认、可切预览的双模式文本文件视图。 */
export function DualModeFileView({
  tab,
  renderer,
  visible,
  focused,
  registerHandle,
  onDirtyChange,
  onCloseTab,
}: Props) {
  const { t } = useTranslation("filePreview");
  const [mode, setMode] = useState<DocumentViewMode>("raw");
  const [dirty, setDirty] = useState(tab.dirty);
  const toggleRef = useRef<DocumentViewToggleHandle>(null);

  useEffect(() => {
    setDirty(tab.dirty);
  }, [tab.dirty]);

  useEffect(() => {
    void tab.path;
    setMode("raw");
  }, [tab.path]);

  const handleDirtyChange = useCallback(
    (id: number, nextDirty: boolean) => {
      setDirty(nextDirty);
      onDirtyChange(id, nextDirty);
    },
    [onDirtyChange],
  );

  const handleModeChange = useCallback(
    (nextMode: DocumentViewMode) => {
      if (nextMode === mode) return;
      if (nextMode === "rendered" && dirty) return;
      setMode(nextMode);
    },
    [dirty, mode],
  );

  const handleLockedEditAttempt = useCallback(() => {
    toggleRef.current?.showLockedEditingAttempt();
  }, []);

  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden rounded-md bg-background">
      <DocumentViewToggle
        ref={toggleRef}
        mode={mode}
        onChange={handleModeChange}
        lockedLabel={t("toggle.lockedLabel")}
        editingLabel={t("toggle.editingLabel")}
        lockedTitle={t("toggle.lockedTitle")}
        editingTitle={t("toggle.editingTitle")}
        renderedDisabled={dirty}
        renderedHint={t("saveToPreview")}
      />

      {mode === "raw" ? (
        <EditorView
          tab={tab}
          visible={visible}
          focused={focused}
          registerHandle={registerHandle}
          onDirtyChange={handleDirtyChange}
          onCloseTab={onCloseTab}
        />
      ) : (
        <DualModeRenderedPane
          path={tab.path}
          renderer={renderer}
          visible={visible}
          onLockedEditAttempt={handleLockedEditAttempt}
        />
      )}
    </div>
  );
}
