/**
 * 纯新增或纯删除整文件时保留干净的代码正文，仅在右侧滚动条绘制整文件变更概览。
 * 与 VS Code 一致，不对整页正文覆盖红绿背景色。
 */

import type { Extension } from "@codemirror/state";
import { gitChangeOverview, wholeFileDiffKind } from "./gitGutter";

function wholeFileDiffOverview(kind: "added" | "deleted"): Extension {
  return [wholeFileDiffKind.of(kind), gitChangeOverview];
}

export const addedFileDiff: Extension = wholeFileDiffOverview("added");
export const deletedFileDiff: Extension = wholeFileDiffOverview("deleted");
