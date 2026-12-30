/**
 * 本文件将公共文档锁定开关包装为 Markdown 专用入口。
 *
 * 视觉样式、定位与扫光反馈由公共 `DocumentViewToggle` 持有，本文件只绑定 Markdown 翻译文案。
 */

import {
  DocumentViewToggle,
  type DocumentViewMode,
  type DocumentViewToggleHandle,
} from "@/components/controls/DocumentViewToggle";
import { forwardRef } from "react";
import { useTranslation } from "react-i18next";

type Props = {
  mode: DocumentViewMode;
  onChange: (mode: DocumentViewMode) => void;
  renderedDisabled?: boolean;
  renderedHint?: string;
};

/** Markdown 锁定开关暴露的注意力反馈。 */
export type MarkdownViewToggleHandle = DocumentViewToggleHandle;

/** Markdown 渲染与源码模式开关。 */
export const MarkdownViewToggle = forwardRef<MarkdownViewToggleHandle, Props>(
  function MarkdownViewToggle(
    { mode, onChange, renderedDisabled, renderedHint },
    ref,
  ) {
    const { t } = useTranslation("markdown");
    return (
      <DocumentViewToggle
        ref={ref}
        mode={mode}
        onChange={onChange}
        lockedLabel={t("toggle.lockedLabel")}
        editingLabel={t("toggle.editingLabel")}
        lockedTitle={t("toggle.lockedTitle")}
        editingTitle={t("toggle.editingTitle")}
        renderedDisabled={renderedDisabled}
        renderedHint={renderedHint}
      />
    );
  },
);
