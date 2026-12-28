/**
 * 纯新增或纯删除整文件时保留干净的代码正文，仅在右侧滚动条绘制整文件变更概览。
 * 与 VS Code 一致，不对整页正文覆盖红绿背景色。
 */

import type { Extension } from "@codemirror/state";
import { ViewPlugin } from "@codemirror/view";
import { renderGitChangeOverview, wholeFileDiffKind } from "./gitGutter";

function wholeFileDiffOverview(kind: "added" | "deleted"): Extension {
  return [
    wholeFileDiffKind.of(kind),
    ViewPlugin.define((view) => {
      const rail = document.createElement("div");
      rail.className = "cm-changeOverview";
      rail.setAttribute("aria-hidden", "true");
      view.dom.append(rail);
      const render = () =>
        renderGitChangeOverview(view, rail, [
          { kind, fromLine: 1, toLine: view.state.doc.lines },
        ]);
      render();
      return {
        update(update) {
          if (update.docChanged || update.geometryChanged) render();
        },
        destroy() {
          rail.remove();
        },
      };
    }),
  ];
}

export const addedFileDiff: Extension = wholeFileDiffOverview("added");
export const deletedFileDiff: Extension = wholeFileDiffOverview("deleted");
