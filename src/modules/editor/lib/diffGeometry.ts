/**
 * 本文件实现 Diff 视图与编辑器的确定性视觉行几何映射。
 *
 * 为滚动条变更概览（Overview Ruler）与代码缩略图（Minimap）提供不依赖虚拟视口 DOM 延迟测量的
 * 视觉行坐标系，统一处理左右分栏对齐占位、统一内联删除块部件以及折叠行区间。
 */

import { type Chunk, getChunks, getOriginalDoc } from "@codemirror/merge";
import { type EditorState, RangeSet, type Text } from "@codemirror/state";
import { type DecorationSet, EditorView } from "@codemirror/view";
import type { QuickDiffKind, QuickDiffRange } from "./quickDiff";

export type OverviewMarker = {
  kind: "added" | "deleted";
  /** 归一化纵向起点百分比 [0, 100]。 */
  top: number;
  /** 归一化纵向高度百分比 [0, 100]。 */
  height: number;
};

export type FoldedLineSpan = {
  /** 被替代或隐藏的起始文档行号（1-based，含）。 */
  fromLine: number;
  /** 被替代或隐藏的结束文档行号（1-based，含）。 */
  toLine: number;
  /** 块级折叠条占 1 个视觉行；行内跨行代码折叠的隐藏尾部占 0 个视觉行。 */
  visualLines: 0 | 1;
};

export type VisualSegment =
  | {
      kind: "doc";
      docFrom: number;
      docTo: number;
      count: number;
      visualStart: number;
      diffKind: QuickDiffKind | null;
    }
  | {
      kind: "deleted";
      /** 对应主文档的插入锚定行；docTo = docFrom - 1 保持全表区间单调以支持二分查找。 */
      docFrom: number;
      docTo: number;
      origFromLine: number;
      count: number;
      visualStart: number;
    }
  | {
      kind: "collapsed";
      docFrom: number;
      docTo: number;
      count: 1;
      visualStart: number;
    };

export type VisualProjection = {
  totalRows: number;
  segments: readonly VisualSegment[];
  originalDoc: Text | null;
};

type RawMarker = {
  kind: "added" | "deleted";
  startRow: number;
  rowCount: number;
};

type DeletionBlock = {
  anchorLine: number;
  origFromLine: number;
  count: number;
};

function pushRawMarker(
  list: RawMarker[],
  kind: "added" | "deleted",
  startRow: number,
  rowCount: number,
): void {
  if (rowCount <= 0) return;
  for (let i = list.length - 1; i >= 0; i--) {
    const prev = list[i];
    if (prev.kind !== kind) continue;
    if (prev.startRow + prev.rowCount === startRow) {
      prev.rowCount += rowCount;
      return;
    }
    break;
  }
  list.push({ kind, startRow, rowCount });
}

function pushKindMarkers(
  raw: RawMarker[],
  kind: QuickDiffKind,
  startRow: number,
  count: number,
): void {
  if (kind === "deleted" || kind === "modified") {
    pushRawMarker(raw, "deleted", startRow, count);
  }
  if (kind === "added" || kind === "modified") {
    pushRawMarker(raw, "added", startRow, count);
  }
}

function normalizeMarkers(
  raw: readonly RawMarker[],
  totalRows: number,
): OverviewMarker[] {
  if (raw.length === 0) return [];
  const safeTotal = Math.max(1, totalRows);
  return raw.map((item) => ({
    kind: item.kind,
    top: (item.startRow / safeTotal) * 100,
    height: Math.max(0, (item.rowCount / safeTotal) * 100),
  }));
}

/**
 * 利用 RangeSet 块树的 maxPoint 剪枝快速提取当前状态中的跨行/块级折叠区间。
 * 无折叠文档可在根节点直接剪枝返回空数组，不遍历普通高亮装饰。
 */
export function collectFoldedLineSpans(state: EditorState): FoldedLineSpan[] {
  if (typeof state.facet !== "function" || state.doc.length === 0) return [];
  const staticSets = state
    .facet(EditorView.decorations)
    .filter((source): source is DecorationSet => typeof source !== "function");
  if (staticSets.length === 0) return [];

  const spans: FoldedLineSpan[] = [];
  const { doc } = state;
  RangeSet.spans(
    staticSets,
    0,
    doc.length,
    {
      span() {},
      point(from, to, deco) {
        if (to <= from) return;
        const startLine = doc.lineAt(from).number;
        const endLine = doc.lineAt(to).number;
        const isBlock = Boolean(deco.spec?.block);
        if (!isBlock && endLine <= startLine) return;

        let fromLine = isBlock ? startLine : startLine + 1;
        const prev = spans[spans.length - 1];
        if (prev && fromLine <= prev.toLine) {
          fromLine = prev.toLine + 1;
        }
        if (fromLine <= endLine) {
          spans.push({
            fromLine,
            toLine: endLine,
            visualLines: isBlock ? 1 : 0,
          });
        }
      },
    },
    1,
  );
  return spans;
}

/**
 * 计算左右分栏 Diff 视图的对齐视觉行概览标记。
 *
 * 每个未改动区间在两侧占相同行数，每个变更块占 max(countA, countB) 个对齐视觉行；
 * 左轨按实际删除行数绘制，右轨按实际新增行数绘制，不依赖 Spacer 异步测量结果。
 */
export function buildSplitOverviewMarkers(
  docA: Text,
  docB: Text,
  chunks: readonly Chunk[],
): OverviewMarker[] {
  if (chunks.length === 0) return [];

  const raw: RawMarker[] = [];
  let lineA = 1;
  let lineB = 1;
  let visualRow = 0;

  for (const chunk of chunks) {
    let hasA = docA.length > 0 && chunk.fromA < chunk.toA;
    let hasB = docB.length > 0 && chunk.fromB < chunk.toB;
    if (!hasA && !hasB) continue;

    let startA = hasA
      ? docA.lineAt(chunk.fromA).number
      : docA.lineAt(Math.min(chunk.fromA, docA.length)).number;
    const endA = hasA ? docA.lineAt(chunk.endA).number : startA - 1;

    let startB = hasB
      ? docB.lineAt(chunk.fromB).number
      : docB.lineAt(Math.min(chunk.fromB, docB.length)).number;
    const endB = hasB ? docB.lineAt(chunk.endB).number : startB - 1;

    // 无尾随换行符的文件在末尾增删整行时，Chunk 会将未改动的原末行一并包裹；
    // 剥离该公共首行，避免将末尾纯删除区域误画上新增绿轨（或纯新增区域误画上删除红轨）。
    if (hasA && hasB && chunk.changes.length > 0) {
      const firstLineALen = docA.line(startA).length;
      const firstLineBLen = docB.line(startB).length;
      const firstChange = chunk.changes[0];
      if (
        firstLineALen === firstLineBLen &&
        firstChange.fromA >= firstLineALen &&
        firstChange.fromB >= firstLineBLen &&
        (endA > startA || endB > startB)
      ) {
        startA += 1;
        startB += 1;
        hasA = startA <= endA;
        hasB = startB <= endB;
      }
    }

    const unchanged = hasB
      ? Math.max(0, startB - lineB)
      : Math.max(0, startA - lineA);
    visualRow += unchanged;

    const countA = hasA ? endA - startA + 1 : 0;
    const countB = hasB ? endB - startB + 1 : 0;
    pushRawMarker(raw, "deleted", visualRow, countA);
    pushRawMarker(raw, "added", visualRow, countB);

    visualRow += Math.max(countA, countB);
    lineA = hasA ? endA + 1 : lineA + unchanged;
    lineB = hasB ? endB + 1 : lineB + unchanged;
  }

  const tailA = Math.max(0, docA.lines - lineA + 1);
  const tailB = Math.max(0, docB.lines - lineB + 1);
  const totalRows = Math.max(1, visualRow + Math.min(tailA, tailB));
  return normalizeMarkers(raw, totalRows);
}

function buildSegmentsFromParts(
  totalDocLines: number,
  deletions: readonly DeletionBlock[],
  lineDiffs: readonly QuickDiffRange[],
  folds: readonly FoldedLineSpan[],
  originalDoc: Text | null,
): VisualProjection {
  const safeDocLines = Math.max(1, totalDocLines);
  const segments: VisualSegment[] = [];
  let delIdx = 0;
  let diffIdx = 0;
  let foldIdx = 0;
  let docLine = 1;
  let visualRow = 1;

  while (docLine <= safeDocLines) {
    while (
      delIdx < deletions.length &&
      deletions[delIdx].anchorLine <= docLine
    ) {
      const del = deletions[delIdx++];
      segments.push({
        kind: "deleted",
        docFrom: del.anchorLine,
        docTo: del.anchorLine - 1,
        origFromLine: del.origFromLine,
        count: del.count,
        visualStart: visualRow,
      });
      visualRow += del.count;
    }

    while (foldIdx < folds.length && folds[foldIdx].toLine < docLine) {
      foldIdx++;
    }
    if (foldIdx < folds.length && folds[foldIdx].fromLine <= docLine) {
      const fold = folds[foldIdx++];
      if (fold.visualLines === 1) {
        segments.push({
          kind: "collapsed",
          docFrom: docLine,
          docTo: fold.toLine,
          count: 1,
          visualStart: visualRow,
        });
        visualRow += 1;
      }
      docLine = fold.toLine + 1;
      continue;
    }

    while (diffIdx < lineDiffs.length && lineDiffs[diffIdx].toLine < docLine) {
      diffIdx++;
    }
    const currentDiff = diffIdx < lineDiffs.length ? lineDiffs[diffIdx] : null;

    let limit = safeDocLines;
    if (delIdx < deletions.length && deletions[delIdx].anchorLine > docLine) {
      limit = Math.min(limit, deletions[delIdx].anchorLine - 1);
    }
    if (foldIdx < folds.length && folds[foldIdx].fromLine > docLine) {
      limit = Math.min(limit, folds[foldIdx].fromLine - 1);
    }

    let diffKind: QuickDiffKind | null = null;
    if (currentDiff) {
      if (currentDiff.fromLine > docLine) {
        limit = Math.min(limit, currentDiff.fromLine - 1);
      } else {
        limit = Math.min(limit, currentDiff.toLine);
        diffKind = currentDiff.kind;
      }
    }

    const count = Math.max(1, limit - docLine + 1);
    segments.push({
      kind: "doc",
      docFrom: docLine,
      docTo: docLine + count - 1,
      count,
      visualStart: visualRow,
      diffKind,
    });
    visualRow += count;
    docLine += count;
  }

  while (delIdx < deletions.length) {
    const del = deletions[delIdx++];
    segments.push({
      kind: "deleted",
      docFrom: safeDocLines + 1,
      docTo: safeDocLines,
      origFromLine: del.origFromLine,
      count: del.count,
      visualStart: visualRow,
    });
    visualRow += del.count;
  }

  return {
    totalRows: Math.max(1, visualRow - 1),
    segments,
    originalDoc,
  };
}

function extractUnifiedMergeParts(state: EditorState): {
  originalDoc: Text;
  deletions: DeletionBlock[];
  addedRanges: QuickDiffRange[];
} | null {
  if (typeof state.field !== "function") return null;
  const merge = getChunks(state);
  if (merge?.side !== "b") return null;

  const originalDoc = getOriginalDoc(state);
  const { doc } = state;
  const deletions: DeletionBlock[] = [];
  const addedRanges: QuickDiffRange[] = [];

  for (const chunk of merge.chunks) {
    if (originalDoc.length > 0 && chunk.fromA < chunk.toA) {
      const origFromLine = originalDoc.lineAt(chunk.fromA).number;
      const origToLine = originalDoc.lineAt(chunk.endA).number;
      const anchorLine =
        doc.length > 0
          ? doc.lineAt(Math.min(chunk.fromB, doc.length)).number
          : 1;
      deletions.push({
        anchorLine,
        origFromLine,
        count: origToLine - origFromLine + 1,
      });
    }
    if (doc.length > 0 && chunk.fromB < chunk.toB) {
      const fromLine = doc.lineAt(chunk.fromB).number;
      const toLine = doc.lineAt(chunk.endB).number;
      const prev = addedRanges[addedRanges.length - 1];
      if (prev && prev.toLine + 1 >= fromLine) {
        prev.toLine = Math.max(prev.toLine, toLine);
      } else {
        addedRanges.push({ kind: "added", fromLine, toLine });
      }
    }
  }

  return { originalDoc, deletions, addedRanges };
}

/**
 * 构建当前编辑器状态的视觉分段投影。
 *
 * 当视图既不包含统一 Diff 删除块也不包含折叠区间时返回 null，调用方可走零分配线性快速路径。
 */
export function buildVisualProjection(
  state: EditorState,
  getFallbackRanges: () => readonly QuickDiffRange[],
): VisualProjection | null {
  const folds = collectFoldedLineSpans(state);
  const unified = extractUnifiedMergeParts(state);

  if (unified) {
    if (unified.deletions.length === 0 && folds.length === 0) return null;
    return buildSegmentsFromParts(
      state.doc.lines,
      unified.deletions,
      unified.addedRanges,
      folds,
      unified.originalDoc,
    );
  }

  if (folds.length === 0) return null;
  return buildSegmentsFromParts(
    state.doc.lines,
    [],
    getFallbackRanges(),
    folds,
    null,
  );
}

/** 按给定文档总行数与一维行变更区间直接生成概览标记（支持可选折叠区间）。 */
export function buildRangeOverviewMarkers(
  totalDocLines: number,
  ranges: readonly QuickDiffRange[],
  folds: readonly FoldedLineSpan[] = [],
): OverviewMarker[] {
  if (ranges.length === 0) return [];
  const safeLines = Math.max(1, totalDocLines);

  if (folds.length === 0) {
    const raw: RawMarker[] = [];
    for (const range of ranges) {
      const from = Math.max(1, Math.min(range.fromLine, safeLines));
      const to = Math.max(from, Math.min(range.toLine, safeLines));
      pushKindMarkers(raw, range.kind, from - 1, to - from + 1);
    }
    return normalizeMarkers(raw, safeLines);
  }

  return markersFromProjection(
    buildSegmentsFromParts(safeLines, [], ranges, folds, null),
  );
}

function markersFromProjection(projection: VisualProjection): OverviewMarker[] {
  const raw: RawMarker[] = [];
  for (const seg of projection.segments) {
    const startRow = seg.visualStart - 1;
    if (seg.kind === "deleted") {
      pushRawMarker(raw, "deleted", startRow, seg.count);
    } else if (seg.kind === "doc" && seg.diffKind !== null) {
      pushKindMarkers(raw, seg.diffKind, startRow, seg.count);
    }
  }
  return normalizeMarkers(raw, projection.totalRows);
}

/** 从当前单编辑器状态生成概览标记，自动融合统一 Diff 删除块、折叠区间与常规行区间。 */
export function buildStateOverviewMarkers(
  state: EditorState,
  getFallbackRanges: () => readonly QuickDiffRange[],
): OverviewMarker[] {
  const folds = collectFoldedLineSpans(state);
  const unified = extractUnifiedMergeParts(state);

  if (unified) {
    if (unified.deletions.length === 0 && folds.length === 0) {
      return buildRangeOverviewMarkers(state.doc.lines, unified.addedRanges);
    }
    return markersFromProjection(
      buildSegmentsFromParts(
        state.doc.lines,
        unified.deletions,
        unified.addedRanges,
        folds,
        unified.originalDoc,
      ),
    );
  }

  return buildRangeOverviewMarkers(state.doc.lines, getFallbackRanges(), folds);
}

/** 二分查找第一个结束视觉行 >= visualRow 的分段下标。 */
export function findVisualSegmentIndex(
  segments: readonly VisualSegment[],
  visualRow: number,
): number {
  let lo = 0;
  let hi = segments.length - 1;
  let ans = segments.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segments[mid];
    if (seg.visualStart + seg.count - 1 >= visualRow) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

/** 将主文档 1-based 行号映射为投影后的 1-based 视觉行号。 */
export function docLineToVisualRow(
  segments: readonly VisualSegment[],
  docLine: number,
): number | null {
  if (segments.length === 0) return null;
  let lo = 0;
  let hi = segments.length - 1;
  let idx = segments.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].docTo >= docLine) {
      idx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  if (idx < segments.length) {
    const seg = segments[idx];
    if (docLine >= seg.docFrom) {
      if (seg.kind === "doc") {
        return seg.visualStart + (docLine - seg.docFrom);
      }
      if (seg.kind === "collapsed") {
        return seg.visualStart;
      }
    }
  }

  // 落入行内跨行代码折叠隐藏的尾部行时，回退归属到折叠起始行的视觉行。
  for (let i = Math.min(idx - 1, segments.length - 1); i >= 0; i--) {
    const prev = segments[i];
    if (prev.kind !== "deleted") {
      return prev.visualStart + prev.count - 1;
    }
  }
  return 1;
}
