/**
 * 本文件定义统一与分栏 diff 视图的色块主题与纯增删整行标记。
 * 配色读取主题变量以对齐 VS Code Modern，纯新增/纯删除行整行叠加两层背景避免文字与空白断层。
 */

import { getChunks, type MergeView } from "@codemirror/merge";
import type { Extension, Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";

const ADDED_LINE = "var(--diff-inserted-line-background)";
const REMOVED_LINE = "var(--diff-removed-line-background)";
const ADDED_TEXT = "var(--diff-inserted-text-background)";
const REMOVED_TEXT = "var(--diff-removed-text-background)";
const DIAGONAL_FILL = "var(--diff-diagonal-fill)";

const wholeLineDeco = Decoration.line({ class: "cm-diffWholeLine" });

function wholeLineStyle(lineBg: string, textBg: string) {
  return {
    backgroundColor: `${lineBg} !important`,
    backgroundImage: `linear-gradient(${textBg}, ${textBg}) !important`,
  };
}

function buildWholeLineDecorations(view: EditorView): DecorationSet {
  const merge = getChunks(view.state);
  if (!merge) return Decoration.none;
  const { chunks, side } = merge;
  const { doc } = view.state;
  const ranges: Range<Decoration>[] = [];
  for (const chunk of chunks) {
    const isPure =
      side === "a" ? chunk.fromB === chunk.toB : chunk.fromA === chunk.toA;
    if (!isPure) continue;
    const from = side === "a" ? chunk.fromA : chunk.fromB;
    const to = side === "a" ? chunk.toA : chunk.toB;
    if (from >= to) continue;
    const firstLine = doc.lineAt(from).number;
    const lastLine = doc.lineAt(
      Math.min(doc.length, Math.max(from, to - 1)),
    ).number;
    for (let number = firstLine; number <= lastLine; number++) {
      ranges.push(wholeLineDeco.range(doc.line(number).from));
    }
  }
  return Decoration.set(ranges, true);
}

/** 为统一 diff 中不带替换内容的纯删除块同步整行标记。 */
function syncPureDeletedChunks(view: EditorView) {
  if (!view.dom.isConnected) return;
  const merge = getChunks(view.state);
  if (!merge || merge.side !== "b") return;
  const pureDeletePositions = new Set(
    merge.chunks
      .filter((chunk) => chunk.fromA < chunk.toA && chunk.fromB === chunk.toB)
      .map((chunk) => chunk.fromB),
  );
  for (const element of view.contentDOM.querySelectorAll<HTMLElement>(
    ".cm-deletedChunk",
  )) {
    try {
      element.classList.toggle(
        "cm-diffWholeLine",
        pureDeletePositions.has(view.posAtDOM(element)),
      );
    } catch {
      /* 忽略已从当前文档视图移除的删除块节点。 */
    }
  }
}

function createWholeLinePlugin(syncDeletedWidgets: boolean) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildWholeLineDecorations(view);
        if (syncDeletedWidgets) {
          // 构造阶段删除块部件尚未挂载到 contentDOM，延迟到首帧绘制后同步。
          view.requestMeasure({
            read: () => null,
            write: () => syncPureDeletedChunks(view),
          });
        }
      }

      update(update: ViewUpdate) {
        const chunksChanged =
          getChunks(update.state)?.chunks !==
          getChunks(update.startState)?.chunks;
        if (update.docChanged || chunksChanged) {
          this.decorations = buildWholeLineDecorations(update.view);
        }
        if (
          syncDeletedWidgets &&
          (update.docChanged || update.viewportChanged || chunksChanged)
        ) {
          syncPureDeletedChunks(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

const UNIFIED_CHANGE_RULES = {
  "&.cm-merge-b .cm-changedText, .cm-changedText": {
    background: `${ADDED_TEXT} !important`,
  },
  ".cm-deletedChunk .cm-deletedText, &.cm-merge-b .cm-deletedText, .cm-gitPatchRemoved .cm-deletedText":
    {
      background: `${REMOVED_TEXT} !important`,
    },
  "&.cm-merge-b .cm-changedLine, .cm-changedLine, .cm-inlineChangedLine": {
    backgroundColor: `${ADDED_LINE} !important`,
  },
  "&.cm-merge-b .cm-changedLine.cm-diffWholeLine, .cm-changedLine.cm-diffWholeLine":
    wholeLineStyle(ADDED_LINE, ADDED_TEXT),
  ".cm-gitPatchAnnotation": {
    color: "var(--muted-foreground)",
  },
  ".cm-gitPatchRemoved": {
    backgroundColor: `${REMOVED_LINE} !important`,
  },
  ".cm-gitPatchExpand": {
    color: "var(--muted-foreground)",
    backgroundColor: "var(--muted)",
    lineHeight: "inherit",
    minWidth: "3ch",
    padding: "0 0.5ch",
    borderRadius: "3px",
    cursor: "pointer",
  },
  ".cm-gitPatchExpand:hover, .cm-gitPatchExpand:focus-visible": {
    color: "var(--foreground)",
    backgroundColor: "var(--interactive-hover)",
  },
  ".cm-deletedChunk": {
    backgroundColor: `${REMOVED_LINE} !important`,
    paddingTop: "1px",
    paddingBottom: "1px",
  },
  ".cm-deletedChunk.cm-diffWholeLine, .cm-gitPatchRemoved.cm-diffWholeLine":
    wholeLineStyle(REMOVED_LINE, REMOVED_TEXT),
  // 纯新增/纯删除行已在整行叠加两层背景，抑制行内词块重复着色以免文字与行尾出现色差。
  "&.cm-merge-b .cm-diffWholeLine .cm-changedText, .cm-diffWholeLine .cm-changedText, .cm-deletedChunk.cm-diffWholeLine .cm-deletedText, .cm-gitPatchRemoved.cm-diffWholeLine .cm-deletedText":
    {
      background: "transparent !important",
    },
  // 纯新增也会生成空删除占位块，清除内边距以免产生额外空白。
  ".cm-deletedChunk:empty": {
    paddingTop: "0",
    paddingBottom: "0",
  },
};

const SPLIT_CHANGE_RULES = {
  "&.cm-merge-a .cm-changedText": {
    background: `${REMOVED_TEXT} !important`,
  },
  "&.cm-merge-a .cm-changedLine": {
    backgroundColor: `${REMOVED_LINE} !important`,
  },
  "&.cm-merge-a .cm-changedLine.cm-diffWholeLine": wholeLineStyle(
    REMOVED_LINE,
    REMOVED_TEXT,
  ),
  "&.cm-merge-b .cm-changedText": {
    background: `${ADDED_TEXT} !important`,
  },
  "&.cm-merge-b .cm-changedLine": {
    backgroundColor: `${ADDED_LINE} !important`,
  },
  "&.cm-merge-b .cm-changedLine.cm-diffWholeLine": wholeLineStyle(
    ADDED_LINE,
    ADDED_TEXT,
  ),
  "&.cm-merge-a .cm-diffWholeLine .cm-changedText, &.cm-merge-b .cm-diffWholeLine .cm-changedText":
    {
      background: "transparent !important",
    },
  ".cm-mergeSpacer": {
    backgroundImage: `linear-gradient(-45deg, ${DIAGONAL_FILL} 12.5%, transparent 12.5%, transparent 50%, ${DIAGONAL_FILL} 50%, ${DIAGONAL_FILL} 62.5%, transparent 62.5%, transparent 100%)`,
    backgroundSize: "8px 8px",
  },
};

export const UNIFIED_DIFF_THEME: Extension = [
  EditorView.theme(UNIFIED_CHANGE_RULES),
  createWholeLinePlugin(true),
];
export const SPLIT_DIFF_THEME: Extension = [
  EditorView.theme(SPLIT_CHANGE_RULES),
  createWholeLinePlugin(false),
];

/** 将统一 diff 视图首次定位到首个改动处并上下居中，返回取消函数。 */
export function scrollUnifiedDiffToFirstChange(view: EditorView): () => void {
  const win = view.dom.ownerDocument.defaultView ?? window;
  let frame = 0;
  frame = win.requestAnimationFrame(() => {
    frame = 0;
    if (!view.dom.isConnected) return;
    const firstChunk = getChunks(view.state)?.chunks[0];
    if (!firstChunk) return;
    const pos = Math.min(firstChunk.fromB, view.state.doc.length);
    view.dispatch({
      effects: EditorView.scrollIntoView(pos, { y: "center" }),
    });
  });
  return () => {
    if (frame) win.cancelAnimationFrame(frame);
  };
}

/** 将分栏 diff 视图在首次占位测量后定位到首个改动处并上下居中，返回取消函数。 */
export function scrollSplitDiffToFirstChange(view: MergeView): () => void {
  const win = view.dom.ownerDocument.defaultView ?? window;
  let cancelled = false;
  let frame = 0;
  frame = win.requestAnimationFrame(() => {
    frame = 0;
    if (cancelled || !view.dom.isConnected) return;
    const firstChunk = view.chunks[0];
    if (!firstChunk) return;
    const useModified = firstChunk.fromB < firstChunk.toB;
    const side = useModified ? view.b : view.a;
    const rawPos = useModified ? firstChunk.fromB : firstChunk.fromA;
    const pos = Math.min(rawPos, side.state.doc.length);
    side.requestMeasure({
      read: () => {
        if (cancelled || !view.dom.isConnected) return null;
        const scroller = view.dom;
        const maxScroll = Math.max(
          0,
          scroller.scrollHeight - scroller.clientHeight,
        );
        if (maxScroll <= 0 || scroller.clientHeight <= 0) return null;
        const block = side.lineBlockAt(pos);
        const targetTop =
          block.top + block.height / 2 - scroller.clientHeight / 2;
        return Math.max(0, Math.min(maxScroll, targetTop));
      },
      write: (scrollTop) => {
        if (scrollTop !== null && !cancelled && view.dom.isConnected) {
          view.dom.scrollTop = scrollTop;
        }
      },
    });
  });
  return () => {
    cancelled = true;
    if (frame) win.cancelAnimationFrame(frame);
  };
}
