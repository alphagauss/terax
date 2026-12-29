/**
 * 本文件实现编辑器中的 Git Quick Diff 行号槽与滚动概览。
 * 编辑器键入时增量更新基线 chunks，Git diff 页面直接复用 MergeView 已计算的 chunks。
 */

import {
  buildRangeOverviewMarkers,
  buildStateOverviewMarkers,
  collectFoldedLineSpans,
  type OverviewMarker,
} from "@/modules/editor/lib/diffGeometry";
import {
  buildQuickDiff,
  type QuickDiffRange,
  type QuickDiffSnapshot,
  rangesFromChunks,
  updateQuickDiff,
} from "@/modules/editor/lib/quickDiff";
import { getChunks, getOriginalDoc } from "@codemirror/merge";
import {
  type EditorState,
  type Extension,
  Facet,
  StateEffect,
  StateField,
  Text,
} from "@codemirror/state";
import {
  EditorView,
  GutterMarker,
  gutter,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";

export const setQuickDiffBaseline = StateEffect.define<string | null>();

/** 标记纯新增或纯删除整文件的只读差异类型，供概览与缩略图复用。 */
export const wholeFileDiffKind = Facet.define<
  "added" | "deleted",
  "added" | "deleted" | null
>({
  combine: (values) => (values.length > 0 ? values[values.length - 1] : null),
});

/** 为大文件补丁预览等非 MergeView 只读视图提供静态变更行区间。 */
export const staticGitChangeRanges = Facet.define<
  readonly QuickDiffRange[],
  readonly QuickDiffRange[] | null
>({
  combine: (values) => (values.length > 0 ? values[values.length - 1] : null),
});

/** 读取当前编辑器状态的 Git 变更行区间，兼容实时 Quick Diff、补丁预览、内联 MergeView 与整文件增删。 */
export function getGitChangeRanges(
  state: EditorState,
): readonly QuickDiffRange[] {
  const snapshot = state.field(quickDiffField, false);
  if (snapshot) return snapshot.ranges;

  const staticRanges = state.facet(staticGitChangeRanges);
  if (staticRanges) return staticRanges;

  const wholeKind = state.facet(wholeFileDiffKind);
  if (wholeKind) {
    return [{ kind: wholeKind, fromLine: 1, toLine: state.doc.lines }];
  }

  const merge = getChunks(state);
  if (merge?.side === "b") {
    return rangesFromChunks(getOriginalDoc(state), state.doc, merge.chunks);
  }
  return [];
}

const quickDiffField = StateField.define<QuickDiffSnapshot | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setQuickDiffBaseline)) {
        if (effect.value === null) return null;
        return buildQuickDiff(
          Text.of(effect.value.split(/\r\n?|\n/)),
          transaction.newDoc,
        );
      }
    }
    return value && transaction.docChanged
      ? updateQuickDiff(value, transaction.newDoc, transaction.changes)
      : value;
  },
});

class ChangeMarker extends GutterMarker {
  constructor(private readonly kind: QuickDiffRange["kind"]) {
    super();
  }

  /** 将 Git 标记绘制到独立子层，避免与活动行 gutter 样式争用背景和阴影。 */
  toDOM(): HTMLElement {
    const marker = document.createElement("span");
    marker.className = `cm-changeMarker cm-change-${this.kind}`;
    return marker;
  }
}

const markers = {
  added: new ChangeMarker("added"),
  modified: new ChangeMarker("modified"),
  deleted: new ChangeMarker("deleted"),
};

const renderedOverviewKeys = new WeakMap<HTMLDivElement, string>();

/** 判断元素是否存在需要滚动条承载的纵向溢出。 */
export function hasVerticalScroll(element: HTMLElement): boolean {
  return element.scrollHeight > element.clientHeight;
}

/** 将归一化概览标记渲染到滚动条底部的 rail，内容未变时跳过 DOM 重建。 */
export function renderOverviewMarkers(
  rail: HTMLDivElement,
  markers: readonly OverviewMarker[],
  scrollElement: HTMLElement,
): void {
  if (markers.length === 0) {
    rail.hidden = true;
    if (renderedOverviewKeys.get(rail) !== "") {
      rail.replaceChildren();
      renderedOverviewKeys.set(rail, "");
    }
    return;
  }

  if (!hasVerticalScroll(scrollElement)) {
    rail.hidden = true;
    return;
  }

  rail.hidden = false;
  const nextKey = markers
    .map((m) => `${m.kind}:${m.top.toFixed(4)}:${m.height.toFixed(4)}`)
    .join("|");
  if (renderedOverviewKeys.get(rail) === nextKey) return;

  rail.replaceChildren();
  for (const item of markers) {
    const marker = document.createElement("span");
    marker.className = `cm-changeOverview-${item.kind}`;
    marker.style.top = `${item.top}%`;
    marker.style.height = `${item.height}%`;
    rail.append(marker);
  }
  renderedOverviewKeys.set(rail, nextKey);
}

/** 绘制 Git 变更概览，并在编辑器无需纵向滚动时隐藏整个 rail。 */
export function renderGitChangeOverview(
  view: EditorView,
  rail: HTMLDivElement,
  ranges: readonly QuickDiffRange[],
  scrollElement: HTMLElement = view.scrollDOM,
): void {
  const markers = buildRangeOverviewMarkers(
    view.state.doc.lines,
    ranges,
    collectFoldedLineSpans(view.state),
  );
  renderOverviewMarkers(rail, markers, scrollElement);
}

class ChangeOverview {
  private readonly rail: HTMLDivElement;
  private readonly resizeObserver: ResizeObserver | null;
  private cachedMarkers: readonly OverviewMarker[] | null = null;

  constructor(private readonly view: EditorView) {
    this.rail = document.createElement("div");
    this.rail.className = "cm-changeOverview";
    this.rail.setAttribute("aria-hidden", "true");
    view.dom.append(this.rail);
    this.resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => this.render(false))
        : null;
    this.resizeObserver?.observe(view.scrollDOM);
    this.resizeObserver?.observe(view.contentDOM);
    this.render(true);
  }

  update(update: ViewUpdate) {
    const currentField = update.state.field(quickDiffField, false);
    const previousField = update.startState.field(quickDiffField, false);
    const currentChunks = getChunks(update.state)?.chunks;
    const previousChunks = getChunks(update.startState)?.chunks;
    const staticChanged =
      update.state.facet(staticGitChangeRanges) !==
        update.startState.facet(staticGitChangeRanges) ||
      update.state.facet(wholeFileDiffKind) !==
        update.startState.facet(wholeFileDiffKind);
    const hasEffectOrReconfig = update.transactions.some(
      (tr) => tr.effects.length > 0 || tr.reconfigured,
    );
    const markersDirty =
      update.docChanged ||
      currentField !== previousField ||
      currentChunks !== previousChunks ||
      staticChanged ||
      hasEffectOrReconfig;

    if (markersDirty || update.geometryChanged) {
      this.render(markersDirty);
    }
  }

  destroy() {
    this.resizeObserver?.disconnect();
    this.rail.remove();
  }

  private render(recompute: boolean) {
    if (recompute || this.cachedMarkers === null) {
      this.cachedMarkers = buildStateOverviewMarkers(this.view.state, () =>
        getGitChangeRanges(this.view.state),
      );
    }
    renderOverviewMarkers(this.rail, this.cachedMarkers, this.view.scrollDOM);
  }
}

const changeGutter = gutter({
  class: "cm-changeGutter",
  lineMarker(view, line) {
    const lineNumber = view.state.doc.lineAt(line.from).number;
    const range = view.state
      .field(quickDiffField, false)
      ?.ranges.find(
        (candidate) =>
          lineNumber >= candidate.fromLine && lineNumber <= candidate.toLine,
      );
    return range ? markers[range.kind] : null;
  },
  lineMarkerChange: (update) =>
    update.state.field(quickDiffField) !==
    update.startState.field(quickDiffField),
});

const changeGutterTheme = EditorView.baseTheme({
  ".cm-changeGutter": { width: "3px", padding: "0" },
  ".cm-changeGutter .cm-gutterElement": {
    width: "3px",
    padding: "0",
    position: "relative",
  },
  ".cm-changeMarker": {
    display: "block",
    width: "100%",
    height: "100%",
  },
  ".cm-change-added": {
    backgroundColor: "var(--editor-git-added)",
  },
  ".cm-change-modified": {
    backgroundColor: "var(--editor-git-modified)",
  },
  ".cm-change-deleted": {
    boxShadow: "inset 0 -2px 0 0 var(--editor-git-deleted)",
  },
});

const changeOverviewPlugin = ViewPlugin.fromClass(ChangeOverview);

export const gitChangeOverview: Extension = changeOverviewPlugin;

export const gitChangeGutter: Extension = [
  quickDiffField,
  changeGutter,
  changeGutterTheme,
  changeOverviewPlugin,
];
