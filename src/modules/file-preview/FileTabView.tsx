/**
 * 本文件为 Workbench 的 `editor` 文件标签页提供统一分流入口。
 *
 * 二进制媒体与富文档在此直接分流到独立预览组件，不加载 CodeMirror 也不触发文本同步；
 * 双模式文本文件默认进源码态并提供右上角预览切换；其余文件直接进入 `EditorView`。
 */

import { EditorView, type EditorPaneHandle } from "@/modules/editor";
import type { EditorTab } from "@/modules/workbench/types";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { DualModeFileView } from "./DualModeFileView";
import { resolveFilePreviewRoute } from "./formatRegistry";

const NativeMediaPreview = lazy(() =>
  import("./NativeMediaPreview").then((module) => ({
    default: module.NativeMediaPreview,
  })),
);

const FileViewerPreview = lazy(() =>
  import("./FileViewerPreview").then((module) => ({
    default: module.FileViewerPreview,
  })),
);

type Props = {
  tab: EditorTab;
  visible: boolean;
  focused: boolean;
  registerHandle: (id: number, handle: EditorPaneHandle | null) => void;
  onDirtyChange: (id: number, dirty: boolean) => void;
  onCloseTab: (id: number) => void;
};

/** 统一文件标签页渲染分发器。 */
export function FileTabView({
  tab,
  visible,
  focused,
  registerHandle,
  onDirtyChange,
  onCloseTab,
}: Props) {
  const { t } = useTranslation("common");
  const route = resolveFilePreviewRoute(tab.path);

  if (!route) {
    return (
      <EditorView
        tab={tab}
        visible={visible}
        focused={focused}
        registerHandle={registerHandle}
        onDirtyChange={onDirtyChange}
        onCloseTab={onCloseTab}
      />
    );
  }

  if (route.kind === "dual-mode") {
    return (
      <DualModeFileView
        tab={tab}
        renderer={route.renderer}
        visible={visible}
        focused={focused}
        registerHandle={registerHandle}
        onDirtyChange={onDirtyChange}
        onCloseTab={onCloseTab}
      />
    );
  }

  return (
    <Suspense
      fallback={
        <div className="grid h-full place-items-center rounded-md bg-background text-xs text-muted-foreground">
          {t("loading")}
        </div>
      }
    >
      {route.kind === "native-media" ? (
        <NativeMediaPreview
          path={tab.path}
          media={route.media}
          visible={visible}
        />
      ) : (
        <FileViewerPreview path={tab.path} visible={visible} />
      )}
    </Suspense>
  );
}
