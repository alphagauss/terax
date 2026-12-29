/**
 * 本文件实现 CodeMirror 6 代码缩略图（Minimap）扩展。
 *
 * 采用 Canvas 按可见窗口局部绘制代码轮廓，并叠加选区、搜索匹配、Git 变更与 LSP 诊断标记；
 * 视口滑块使用独立合成层随主视图滚动比例跟随，支持点击跳转、拖拽连续滚动与滚轮透传。
 */

import { usePreferencesStore } from "@/modules/settings/preferences";
import { syntaxTree } from "@codemirror/language";
import { diagnosticCount, forEachDiagnostic } from "@codemirror/lint";
import { getChunks } from "@codemirror/merge";
import { getSearchQuery, searchPanelOpen } from "@codemirror/search";
import {
  Compartment,
  type EditorState,
  type Extension,
  type Text,
} from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { highlightTree } from "@lezer/highlight";
import {
  buildVisualProjection,
  docLineToVisualRow,
  findVisualSegmentIndex,
  type VisualProjection,
  type VisualSegment,
} from "./diffGeometry";
import { MINIMAP_HIGHLIGHTER, MINIMAP_TOKEN_VARS } from "./editorTheme";
import { getGitChangeRanges, staticGitChangeRanges } from "./gitGutter";
import type { QuickDiffRange } from "./quickDiff";

/** 缩略图默认宽度（CSS px）。 */
export const MINIMAP_WIDTH = 100;
/** 编辑器宽度低于该阈值时自动隐藏缩略图，避免分屏挤占正文。 */
export const MINIMAP_MIN_EDITOR_WIDTH = 360;
/** 缩略图每行占用的高度（CSS px，包含字符高度与行间距）。 */
export const MINIMAP_LINE_HEIGHT = 3;
/** 缩略图单行色块绘制高度（CSS px）。 */
const MINIMAP_CHAR_HEIGHT = 2;
/** 缩略图单列字符宽度（CSS px）。 */
const MINIMAP_CHAR_WIDTH = 1;
/** 缩略图代码区左侧留白（预留 Git 标记条空间）。 */
const MINIMAP_CODE_PADDING_LEFT = 7;
/** 缩略图代码色块透明度，压低视觉权重避免抢占正文视线。 */
const MINIMAP_CODE_ALPHA = 0.42;
/** 缩略图 Git 变更条透明度，与滚动条下方 .cm-changeOverview 保持一致。 */
const MINIMAP_GIT_OVERVIEW_ALPHA = 0.65;
/** 缩略图代码区右侧留白（预留诊断标记条空间）。 */
const MINIMAP_CODE_PADDING_RIGHT = 8;
/** 超长文件下视口滑块的最小可拖拽高度（CSS px）。 */
export const MINIMAP_MIN_SLIDER_HEIGHT = 24;
/** 超过该字节数后跳过语法着色，仅绘制纯色轮廓以保证大文件流畅。 */
const MAX_SYNTAX_HIGHLIGHT_BYTES = 4 * 1024 * 1024;
/** 可见窗口内最多绘制的搜索匹配数，防止极端正则阻塞绘制。 */
const MAX_SEARCH_MATCHES = 1000;
/** Minimap 最小有效高度，隐藏容器或极扁视口不渲染。 */
const MINIMAP_MIN_HEIGHT = 40;
/**
 * 限制 Canvas 物理像素单边上限，低于各平台 Chromium/WebKit/Skia 纹理上限，
 * 避免异常布局尺寸触发 kInvalidCanvasSize 导致 2D 上下文丢失并显示白屏占位。
 */
export const MAX_CANVAS_PIXEL_DIMENSION = 16384;

export const minimapCompartment = new Compartment();

export type MinimapLayoutInput = {
  lineCount: number;
  viewportHeight: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  lineHeight?: number;
  minSliderHeight?: number;
};

export type MinimapLayout = {
  totalMinimapHeight: number;
  minimapScrollTop: number;
  sliderTop: number;
  sliderHeight: number;
  maxSliderTop: number;
  maxScrollTop: number;
  scrollRatio: number;
  firstVisibleLine: number;
  lastVisibleLine: number;
};

type TokenSpan = {
  from: number;
  to: number;
  color: string;
};

type MinimapPalette = {
  foreground: string;
  selection: string;
  activeLine: string;
  searchMatch: string;
  searchCurrent: string;
  gitAdded: string;
  gitDeleted: string;
  diffAddedBg: string;
  diffDeletedBg: string;
  error: string;
  warning: string;
  tokens: Record<string, string>;
};

type DiagnosticLineLevel = "error" | "warning";

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** 判断编辑器当前尺寸是否满足显示缩略图的最小空间要求。 */
export function shouldShowMinimap(
  editorWidth: number,
  editorHeight: number,
): boolean {
  return (
    editorWidth >= MINIMAP_MIN_EDITOR_WIDTH &&
    editorHeight >= MINIMAP_MIN_HEIGHT
  );
}

/**
 * 计算缩略图纵向布局与视口滑块几何位置。
 *
 * 当文档缩略图总高超出可视区时，滑块与缩略图内容按同一滚动比例同步平移，
 * 保证滑块在逻辑上始终框住当前编辑器视口对应的代码区间。
 */
export function computeMinimapLayout(input: MinimapLayoutInput): MinimapLayout {
  const lineHeight = input.lineHeight ?? MINIMAP_LINE_HEIGHT;
  const minSliderHeight = input.minSliderHeight ?? MINIMAP_MIN_SLIDER_HEIGHT;
  const safeLines = Math.max(1, Math.floor(input.lineCount));
  const viewportHeight = Math.max(0, input.viewportHeight);
  const totalMinimapHeight = safeLines * lineHeight;
  const maxScrollTop = Math.max(0, input.scrollHeight - input.clientHeight);
  const scrollRatio =
    maxScrollTop > 0 ? clamp(input.scrollTop / maxScrollTop, 0, 1) : 0;
  const visibleRatio =
    input.scrollHeight > 0
      ? clamp(input.clientHeight / input.scrollHeight, 0, 1)
      : 1;

  const sliderHeight =
    maxScrollTop <= 0
      ? Math.min(viewportHeight, totalMinimapHeight)
      : Math.min(
          viewportHeight,
          Math.min(
            totalMinimapHeight,
            Math.max(minSliderHeight, visibleRatio * totalMinimapHeight),
          ),
        );

  const contentOverflow = Math.max(0, totalMinimapHeight - viewportHeight);
  const maxSliderTop =
    contentOverflow > 0
      ? Math.max(0, viewportHeight - sliderHeight)
      : Math.max(0, totalMinimapHeight - sliderHeight);
  const sliderTop = scrollRatio * maxSliderTop;
  const minimapScrollTop =
    contentOverflow > 0 ? scrollRatio * contentOverflow : 0;

  const firstVisibleLine = clamp(
    Math.floor(minimapScrollTop / lineHeight) + 1,
    1,
    safeLines,
  );
  const lastVisibleLine = clamp(
    Math.ceil((minimapScrollTop + viewportHeight) / lineHeight) + 1,
    firstVisibleLine,
    safeLines,
  );

  return {
    totalMinimapHeight,
    minimapScrollTop,
    sliderTop,
    sliderHeight,
    maxSliderTop,
    maxScrollTop,
    scrollRatio,
    firstVisibleLine,
    lastVisibleLine,
  };
}

/** 根据拖拽滑块时的指针纵坐标反算编辑器目标 scrollTop。 */
export function scrollTopForSliderDrag(
  layout: MinimapLayout,
  pointerY: number,
  grabOffsetY: number,
): number {
  if (layout.maxScrollTop <= 0 || layout.maxSliderTop <= 0) return 0;
  const targetSliderTop = clamp(pointerY - grabOffsetY, 0, layout.maxSliderTop);
  return (targetSliderTop / layout.maxSliderTop) * layout.maxScrollTop;
}

/** 根据点击缩略图轨道时的指针纵坐标反算编辑器目标 scrollTop，使目标行居中显示。 */
export function scrollTopForTrackClick(
  layout: MinimapLayout,
  pointerY: number,
): number {
  const trackRange = layout.totalMinimapHeight - layout.sliderHeight;
  if (layout.maxScrollTop <= 0 || trackRange <= 0) return 0;
  const docY = layout.minimapScrollTop + pointerY;
  const ratio = clamp((docY - layout.sliderHeight / 2) / trackRange, 0, 1);
  return ratio * layout.maxScrollTop;
}

/** 计算给定行内字符偏移展开 Tab 后的列号，超出列上限时提前截断。 */
function columnAtOffset(
  text: string,
  offset: number,
  tabSize: number,
  maxColumns: number,
): number {
  const limit = Math.min(offset, text.length);
  let col = 0;
  for (let i = 0; i < limit && col < maxColumns; i++) {
    if (text.charCodeAt(i) === 9) {
      const step = tabSize - (col % tabSize);
      col += step;
    } else {
      col += 1;
    }
  }
  return Math.min(col, maxColumns);
}

function readCssColor(
  style: CSSStyleDeclaration,
  name: string,
  fallback: string,
): string {
  const value = style.getPropertyValue(name).trim();
  return value || fallback;
}

function isTransparentCssColor(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    !normalized ||
    normalized === "transparent" ||
    normalized === "rgba(0, 0, 0, 0)"
  );
}

function readMinimapPalette(view: EditorView): MinimapPalette {
  const style = getComputedStyle(view.dom);
  const dark = view.state.facet(EditorView.darkTheme);
  const foreground = style.color || (dark ? "#d4d4d4" : "#333333");
  const tokens: Record<string, string> = {};
  for (const name of MINIMAP_TOKEN_VARS) {
    const value = style.getPropertyValue(name).trim();
    if (value) tokens[name] = value;
  }
  return {
    foreground,
    selection: readCssColor(
      style,
      "--cm-selection-background",
      dark ? "rgba(59, 130, 246, 0.35)" : "rgba(59, 130, 246, 0.25)",
    ),
    activeLine: readCssColor(
      style,
      "--cm-active-line-background",
      dark ? "rgba(255, 255, 255, 0.06)" : "rgba(0, 0, 0, 0.05)",
    ),
    searchMatch: readCssColor(
      style,
      "--search-match-background",
      "rgba(234, 179, 8, 0.45)",
    ),
    searchCurrent: readCssColor(
      style,
      "--search-current-match-background",
      "rgba(249, 115, 22, 0.7)",
    ),
    gitAdded: readCssColor(style, "--editor-git-added", "#2ea043"),
    gitDeleted: readCssColor(style, "--editor-git-deleted", "#f85149"),
    diffAddedBg: readCssColor(
      style,
      "--diff-inserted-line-background",
      "rgba(34, 197, 94, 0.16)",
    ),
    diffDeletedBg: readCssColor(
      style,
      "--diff-removed-line-background",
      "rgba(239, 68, 68, 0.16)",
    ),
    error: readCssColor(style, "--destructive", "#ef4444"),
    warning: dark ? "#fbbf24" : "#b45309",
    tokens,
  };
}

/** 从 tagHighlighter 返回的单个或空格分隔变量名中解析最具体的有效颜色。 */
function resolveTokenColor(
  tokenClass: string,
  tokens: Readonly<Record<string, string>>,
): string | null {
  if (!tokenClass.includes(" ")) {
    return tokens[tokenClass] ?? null;
  }
  const parts = tokenClass.split(" ");
  for (let i = parts.length - 1; i >= 0; i--) {
    const color = tokens[parts[i]];
    if (color) return color;
  }
  return null;
}

/** 收集可见文本区间内的语法高亮片段，供按行双指针绘制。 */
function collectVisibleTokens(
  state: EditorState,
  from: number,
  to: number,
  palette: MinimapPalette,
): TokenSpan[] {
  if (state.doc.length > MAX_SYNTAX_HIGHLIGHT_BYTES) return [];
  const tree = syntaxTree(state);
  if (tree.length === 0) return [];
  const spans: TokenSpan[] = [];
  highlightTree(
    tree,
    MINIMAP_HIGHLIGHTER,
    (spanFrom, spanTo, tokenClass) => {
      const color = resolveTokenColor(tokenClass, palette.tokens);
      if (color) spans.push({ from: spanFrom, to: spanTo, color });
    },
    from,
    to,
  );
  return spans;
}

/** 收集可见行区间内的错误与警告诊断，同行存在多级别时错误优先。 */
function collectVisibleDiagnostics(
  state: EditorState,
  firstLine: number,
  lastLine: number,
): Map<number, DiagnosticLineLevel> {
  const levels = new Map<number, DiagnosticLineLevel>();
  if (diagnosticCount(state) === 0) return levels;
  const { doc } = state;
  forEachDiagnostic(state, (diagnostic, from, to) => {
    if (diagnostic.severity !== "error" && diagnostic.severity !== "warning") {
      return;
    }
    const startLine = doc.lineAt(clamp(from, 0, doc.length)).number;
    const endPos = to > from ? to - 1 : from;
    const endLine = doc.lineAt(clamp(endPos, 0, doc.length)).number;
    if (endLine < firstLine || startLine > lastLine) return;
    const clampedStart = Math.max(firstLine, startLine);
    const clampedEnd = Math.min(lastLine, endLine);
    for (let line = clampedStart; line <= clampedEnd; line++) {
      if (levels.get(line) !== "error") {
        levels.set(line, diagnostic.severity);
      }
    }
  });
  return levels;
}

/** 收集可见文档区间内的搜索匹配，仅在查找面板打开且查询有效时扫描。 */
function collectVisibleSearchMatches(
  state: EditorState,
  from: number,
  to: number,
): { from: number; to: number }[] {
  if (!searchPanelOpen(state)) return [];
  const query = getSearchQuery(state);
  if (!query.valid || !query.search) return [];
  const matches: { from: number; to: number }[] = [];
  const cursor = query.getCursor(state, from, to);
  while (matches.length < MAX_SEARCH_MATCHES) {
    const next = cursor.next();
    if (next.done) break;
    if (next.value.to > next.value.from) {
      matches.push({ from: next.value.from, to: next.value.to });
    }
  }
  return matches;
}

function drawDiffRangeBackgrounds(
  ctx: CanvasRenderingContext2D,
  ranges: readonly QuickDiffRange[],
  layout: MinimapLayout,
  width: number,
  palette: MinimapPalette,
  isInlineDiff: boolean,
): void {
  if (!isInlineDiff || ranges.length === 0) return;
  for (const range of ranges) {
    if (
      range.toLine < layout.firstVisibleLine ||
      range.fromLine > layout.lastVisibleLine
    ) {
      continue;
    }
    const startLine = Math.max(layout.firstVisibleLine, range.fromLine);
    const endLine = Math.min(layout.lastVisibleLine, range.toLine);
    const y = (startLine - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
    const h = Math.max(
      MINIMAP_LINE_HEIGHT,
      (endLine - startLine + 1) * MINIMAP_LINE_HEIGHT,
    );
    ctx.fillStyle =
      range.kind === "deleted" ? palette.diffDeletedBg : palette.diffAddedBg;
    ctx.fillRect(0, y, width, h);
  }
}

function drawSelectionSpanOnRow(
  ctx: CanvasRenderingContext2D,
  lineText: string,
  selStart: number,
  selEnd: number,
  tabSize: number,
  maxColumns: number,
  visualRow: number,
  minimapScrollTop: number,
): void {
  const startCol = columnAtOffset(lineText, selStart, tabSize, maxColumns);
  const endCol =
    selEnd >= lineText.length
      ? Math.max(
          startCol + 2,
          columnAtOffset(lineText, lineText.length, tabSize, maxColumns),
        )
      : columnAtOffset(lineText, selEnd, tabSize, maxColumns);
  if (endCol <= startCol) return;
  const y = (visualRow - 1) * MINIMAP_LINE_HEIGHT - minimapScrollTop;
  const x = MINIMAP_CODE_PADDING_LEFT + startCol * MINIMAP_CHAR_WIDTH;
  const w = Math.max(2, (endCol - startCol) * MINIMAP_CHAR_WIDTH);
  ctx.fillRect(x, y, w, MINIMAP_LINE_HEIGHT);
}

function drawSelections(
  ctx: CanvasRenderingContext2D,
  state: EditorState,
  layout: MinimapLayout,
  width: number,
  maxColumns: number,
  palette: MinimapPalette,
  visibleDocSegments?: readonly Extract<VisualSegment, { kind: "doc" }>[],
  projectionSegments?: readonly VisualSegment[],
): void {
  const { doc, tabSize } = state;
  const activeDocLine = doc.lineAt(state.selection.main.head).number;
  const activeRow = projectionSegments
    ? docLineToVisualRow(projectionSegments, activeDocLine)
    : activeDocLine;
  if (
    activeRow !== null &&
    activeRow >= layout.firstVisibleLine &&
    activeRow <= layout.lastVisibleLine
  ) {
    const y = (activeRow - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
    ctx.fillStyle = palette.activeLine;
    ctx.fillRect(0, y, width, MINIMAP_LINE_HEIGHT);
  }

  for (const range of state.selection.ranges) {
    if (range.empty) continue;
    const startLine = doc.lineAt(range.from);
    const endLine = doc.lineAt(range.to);
    ctx.fillStyle = palette.selection;

    if (!visibleDocSegments) {
      if (
        endLine.number < layout.firstVisibleLine ||
        startLine.number > layout.lastVisibleLine
      ) {
        continue;
      }
      const fromLineNum = Math.max(layout.firstVisibleLine, startLine.number);
      const toLineNum = Math.min(layout.lastVisibleLine, endLine.number);
      for (let lineNum = fromLineNum; lineNum <= toLineNum; lineNum++) {
        const line = doc.line(lineNum);
        const selStart =
          lineNum === startLine.number ? range.from - line.from : 0;
        const selEnd =
          lineNum === endLine.number ? range.to - line.from : line.length;
        drawSelectionSpanOnRow(
          ctx,
          line.text,
          selStart,
          selEnd,
          tabSize,
          maxColumns,
          lineNum,
          layout.minimapScrollTop,
        );
      }
      continue;
    }

    for (const seg of visibleDocSegments) {
      if (seg.docTo < startLine.number || seg.docFrom > endLine.number) {
        continue;
      }
      const minDocInViewport =
        seg.docFrom + Math.max(0, layout.firstVisibleLine - seg.visualStart);
      const maxDocInViewport =
        seg.docFrom +
        Math.min(seg.count - 1, layout.lastVisibleLine - seg.visualStart);
      const fromLineNum = Math.max(minDocInViewport, startLine.number);
      const toLineNum = Math.min(maxDocInViewport, endLine.number);
      for (let lineNum = fromLineNum; lineNum <= toLineNum; lineNum++) {
        const line = doc.line(lineNum);
        const selStart =
          lineNum === startLine.number ? range.from - line.from : 0;
        const selEnd =
          lineNum === endLine.number ? range.to - line.from : line.length;
        drawSelectionSpanOnRow(
          ctx,
          line.text,
          selStart,
          selEnd,
          tabSize,
          maxColumns,
          seg.visualStart + (lineNum - seg.docFrom),
          layout.minimapScrollTop,
        );
      }
    }
  }
}

function drawLineTextRuns(
  ctx: CanvasRenderingContext2D,
  text: string,
  lineFrom: number,
  tabSize: number,
  y: number,
  maxColumns: number,
  tokens: readonly TokenSpan[],
  initialTokenIndex: number,
  defaultColor: string,
): number {
  if (text.length === 0) return initialTokenIndex;
  let tokenIndex = initialTokenIndex;
  while (tokenIndex < tokens.length && tokens[tokenIndex].to <= lineFrom) {
    tokenIndex++;
  }

  let col = 0;
  let cursor = tokenIndex;
  let runColor = "";
  let runStartCol = -1;
  let runEndCol = -1;

  const flushRun = () => {
    if (runStartCol < 0 || runEndCol <= runStartCol) return;
    ctx.fillStyle = runColor;
    ctx.fillRect(
      MINIMAP_CODE_PADDING_LEFT + runStartCol * MINIMAP_CHAR_WIDTH,
      y,
      (runEndCol - runStartCol) * MINIMAP_CHAR_WIDTH,
      MINIMAP_CHAR_HEIGHT,
    );
    runStartCol = -1;
    runEndCol = -1;
  };

  for (let i = 0; i < text.length && col < maxColumns; i++) {
    const code = text.charCodeAt(i);
    if (code === 9) {
      flushRun();
      col += tabSize - (col % tabSize);
      continue;
    }
    if (code === 32 || code === 160) {
      flushRun();
      col += 1;
      continue;
    }

    const pos = lineFrom + i;
    while (cursor < tokens.length && tokens[cursor].to <= pos) {
      cursor++;
    }
    const token = cursor < tokens.length ? tokens[cursor] : null;
    const color =
      token && token.from <= pos && pos < token.to ? token.color : defaultColor;

    if (runStartCol >= 0 && runColor === color && runEndCol === col) {
      runEndCol = col + 1;
    } else {
      flushRun();
      runColor = color;
      runStartCol = col;
      runEndCol = col + 1;
    }
    col += 1;
  }
  flushRun();
  return tokenIndex;
}

function drawCodeLines(
  ctx: CanvasRenderingContext2D,
  doc: Text,
  tabSize: number,
  layout: MinimapLayout,
  maxColumns: number,
  tokens: readonly TokenSpan[],
  palette: MinimapPalette,
): void {
  let tokenIndex = 0;
  ctx.save();
  ctx.globalAlpha = MINIMAP_CODE_ALPHA;

  for (
    let lineNum = layout.firstVisibleLine;
    lineNum <= layout.lastVisibleLine;
    lineNum++
  ) {
    const line = doc.line(lineNum);
    const y = (lineNum - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
    tokenIndex = drawLineTextRuns(
      ctx,
      line.text,
      line.from,
      tabSize,
      y,
      maxColumns,
      tokens,
      tokenIndex,
      palette.foreground,
    );
  }

  ctx.restore();
}

function drawSearchMatches(
  ctx: CanvasRenderingContext2D,
  state: EditorState,
  matches: readonly { from: number; to: number }[],
  layout: MinimapLayout,
  width: number,
  maxColumns: number,
  palette: MinimapPalette,
  projectionSegments?: readonly VisualSegment[],
): void {
  if (matches.length === 0) return;
  const { doc, tabSize } = state;
  const mainSel = state.selection.main;
  for (const match of matches) {
    const startLine = doc.lineAt(match.from);
    const endLine = doc.lineAt(Math.max(match.from, match.to - 1));
    const isCurrent = mainSel.from === match.from && mainSel.to === match.to;
    const fill = isCurrent ? palette.searchCurrent : palette.searchMatch;
    ctx.fillStyle = fill;

    if (!projectionSegments) {
      const fromLineNum = Math.max(layout.firstVisibleLine, startLine.number);
      const toLineNum = Math.min(layout.lastVisibleLine, endLine.number);
      for (let lineNum = fromLineNum; lineNum <= toLineNum; lineNum++) {
        const line = doc.line(lineNum);
        const startOff =
          lineNum === startLine.number ? match.from - line.from : 0;
        const endOff =
          lineNum === endLine.number ? match.to - line.from : line.length;
        const startCol = columnAtOffset(
          line.text,
          startOff,
          tabSize,
          maxColumns,
        );
        const endCol = columnAtOffset(line.text, endOff, tabSize, maxColumns);
        const y = (lineNum - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
        const x = MINIMAP_CODE_PADDING_LEFT + startCol * MINIMAP_CHAR_WIDTH;
        const w = Math.max(3, (endCol - startCol) * MINIMAP_CHAR_WIDTH);
        ctx.fillRect(x, y, w, MINIMAP_LINE_HEIGHT);
        ctx.fillRect(width - 5, y, 4, MINIMAP_LINE_HEIGHT);
      }
      continue;
    }

    let lastDrawnRow = -1;
    for (let lineNum = startLine.number; lineNum <= endLine.number; lineNum++) {
      const visualRow = docLineToVisualRow(projectionSegments, lineNum);
      if (
        visualRow === null ||
        visualRow === lastDrawnRow ||
        visualRow < layout.firstVisibleLine ||
        visualRow > layout.lastVisibleLine
      ) {
        continue;
      }
      lastDrawnRow = visualRow;
      const line = doc.line(lineNum);
      const startOff =
        lineNum === startLine.number ? match.from - line.from : 0;
      const endOff =
        lineNum === endLine.number ? match.to - line.from : line.length;
      const startCol = columnAtOffset(line.text, startOff, tabSize, maxColumns);
      const endCol = columnAtOffset(line.text, endOff, tabSize, maxColumns);
      const y = (visualRow - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
      const x = MINIMAP_CODE_PADDING_LEFT + startCol * MINIMAP_CHAR_WIDTH;
      const w = Math.max(3, (endCol - startCol) * MINIMAP_CHAR_WIDTH);
      ctx.fillRect(x, y, w, MINIMAP_LINE_HEIGHT);
      ctx.fillRect(width - 5, y, 4, MINIMAP_LINE_HEIGHT);
    }
  }
}

function drawGitRanges(
  ctx: CanvasRenderingContext2D,
  ranges: readonly QuickDiffRange[],
  layout: MinimapLayout,
  palette: MinimapPalette,
): void {
  if (ranges.length === 0) return;
  ctx.save();
  ctx.globalAlpha = MINIMAP_GIT_OVERVIEW_ALPHA;
  for (const range of ranges) {
    if (
      range.toLine < layout.firstVisibleLine ||
      range.fromLine > layout.lastVisibleLine
    ) {
      continue;
    }
    const startLine = Math.max(layout.firstVisibleLine, range.fromLine);
    const endLine = Math.min(layout.lastVisibleLine, range.toLine);
    const y = (startLine - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
    const h = Math.max(
      MINIMAP_CHAR_HEIGHT,
      (endLine - startLine + 1) * MINIMAP_LINE_HEIGHT,
    );
    // 与滚动条下方 .cm-changeOverview 对齐：左半列绘制删除色，右半列绘制新增色，修改同时绘制双色。
    if (range.kind === "deleted" || range.kind === "modified") {
      ctx.fillStyle = palette.gitDeleted;
      ctx.fillRect(1, y, 2, h);
    }
    if (range.kind === "added" || range.kind === "modified") {
      ctx.fillStyle = palette.gitAdded;
      ctx.fillRect(3, y, 2, h);
    }
  }
  ctx.restore();
}

function drawDiagnostics(
  ctx: CanvasRenderingContext2D,
  diagnostics: ReadonlyMap<number, DiagnosticLineLevel>,
  layout: MinimapLayout,
  width: number,
  palette: MinimapPalette,
  projectionSegments?: readonly VisualSegment[],
): void {
  if (diagnostics.size === 0) return;
  const rows:
    | Map<number, DiagnosticLineLevel>
    | ReadonlyMap<number, DiagnosticLineLevel> = projectionSegments
    ? (() => {
        const mapped = new Map<number, DiagnosticLineLevel>();
        for (const [docLine, level] of diagnostics) {
          const row = docLineToVisualRow(projectionSegments, docLine);
          if (
            row === null ||
            row < layout.firstVisibleLine ||
            row > layout.lastVisibleLine
          ) {
            continue;
          }
          if (mapped.get(row) !== "error") {
            mapped.set(row, level);
          }
        }
        return mapped;
      })()
    : diagnostics;

  for (const [visualRow, level] of rows) {
    const y = (visualRow - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
    const color = level === "error" ? palette.error : palette.warning;
    ctx.save();
    ctx.globalAlpha = level === "error" ? 0.24 : 0.18;
    ctx.fillStyle = color;
    ctx.fillRect(0, y, width, MINIMAP_LINE_HEIGHT);
    ctx.globalAlpha = 0.95;
    ctx.fillRect(width - 5, y, 4, MINIMAP_LINE_HEIGHT);
    ctx.restore();
  }
}

function drawProjectedMinimap(
  ctx: CanvasRenderingContext2D,
  state: EditorState,
  projection: VisualProjection,
  layout: MinimapLayout,
  width: number,
  maxColumns: number,
  palette: MinimapPalette,
  isInlineDiff: boolean,
): void {
  const { doc, tabSize } = state;
  const { segments, originalDoc } = projection;
  const firstRow = layout.firstVisibleLine;
  const lastRow = layout.lastVisibleLine;
  const startIdx = findVisualSegmentIndex(segments, firstRow);

  const visibleSegments: VisualSegment[] = [];
  const visibleDocSegments: Extract<VisualSegment, { kind: "doc" }>[] = [];
  const visibleDocSlices: {
    seg: Extract<VisualSegment, { kind: "doc" }>;
    r0: number;
    r1: number;
    docStart: number;
    docEnd: number;
  }[] = [];
  let diagMinLine = Number.POSITIVE_INFINITY;
  let diagMaxLine = 0;

  for (let i = startIdx; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.visualStart > lastRow) break;
    visibleSegments.push(seg);
    if (seg.kind === "doc") {
      visibleDocSegments.push(seg);
      const r0 = Math.max(firstRow, seg.visualStart);
      const r1 = Math.min(lastRow, seg.visualStart + seg.count - 1);
      const docStart = seg.docFrom + (r0 - seg.visualStart);
      const docEnd = seg.docFrom + (r1 - seg.visualStart);
      visibleDocSlices.push({ seg, r0, r1, docStart, docEnd });
      if (docStart < diagMinLine) diagMinLine = docStart;
      if (docEnd > diagMaxLine) diagMaxLine = docEnd;
    } else if (seg.kind === "collapsed") {
      if (seg.docFrom < diagMinLine) diagMinLine = seg.docFrom;
      if (seg.docTo > diagMaxLine) diagMaxLine = seg.docTo;
    }
  }

  if (isInlineDiff) {
    for (const seg of visibleSegments) {
      if (
        seg.kind !== "deleted" &&
        !(seg.kind === "doc" && seg.diffKind !== null)
      ) {
        continue;
      }
      const r0 = Math.max(firstRow, seg.visualStart);
      const r1 = Math.min(lastRow, seg.visualStart + seg.count - 1);
      const y = (r0 - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
      const h = Math.max(
        MINIMAP_LINE_HEIGHT,
        (r1 - r0 + 1) * MINIMAP_LINE_HEIGHT,
      );
      ctx.fillStyle =
        seg.kind === "deleted" || seg.diffKind === "deleted"
          ? palette.diffDeletedBg
          : palette.diffAddedBg;
      ctx.fillRect(0, y, width, h);
    }
  }

  drawSelections(
    ctx,
    state,
    layout,
    width,
    maxColumns,
    palette,
    visibleDocSegments,
    segments,
  );

  // 仅针对未被折叠的真实可见代码片段收集语法高亮与搜索匹配，跳过可能跨上万行的折叠块。
  let sliceIdx = 0;
  ctx.save();
  for (const seg of visibleSegments) {
    if (seg.kind === "doc") {
      const slice = visibleDocSlices[sliceIdx++];
      const tokens = collectVisibleTokens(
        state,
        doc.line(slice.docStart).from,
        doc.line(slice.docEnd).to,
        palette,
      );
      let tokenIndex = 0;
      ctx.globalAlpha = MINIMAP_CODE_ALPHA;
      for (let row = slice.r0; row <= slice.r1; row++) {
        const docLine = seg.docFrom + (row - seg.visualStart);
        const line = doc.line(docLine);
        const y = (row - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
        tokenIndex = drawLineTextRuns(
          ctx,
          line.text,
          line.from,
          tabSize,
          y,
          maxColumns,
          tokens,
          tokenIndex,
          palette.foreground,
        );
      }
    } else if (
      seg.kind === "deleted" &&
      originalDoc &&
      originalDoc.length > 0
    ) {
      const r0 = Math.max(firstRow, seg.visualStart);
      const r1 = Math.min(lastRow, seg.visualStart + seg.count - 1);
      ctx.globalAlpha = MINIMAP_CODE_ALPHA * 0.85;
      for (let row = r0; row <= r1; row++) {
        const origLineNum = Math.min(
          originalDoc.lines,
          seg.origFromLine + (row - seg.visualStart),
        );
        const origLine = originalDoc.line(origLineNum);
        const y = (row - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
        drawLineTextRuns(
          ctx,
          origLine.text,
          origLine.from,
          tabSize,
          y,
          maxColumns,
          [],
          0,
          palette.foreground,
        );
      }
    } else if (seg.kind === "collapsed") {
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = palette.foreground;
      const y =
        (seg.visualStart - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
      for (let dash = 0; dash < 3; dash++) {
        ctx.fillRect(MINIMAP_CODE_PADDING_LEFT + dash * 8, y, 5, 1);
      }
    }
  }
  ctx.restore();

  if (visibleDocSlices.length > 0 && searchPanelOpen(state)) {
    for (const slice of visibleDocSlices) {
      const searchMatches = collectVisibleSearchMatches(
        state,
        doc.line(slice.docStart).from,
        doc.line(slice.docEnd).to,
      );
      drawSearchMatches(
        ctx,
        state,
        searchMatches,
        layout,
        width,
        maxColumns,
        palette,
        segments,
      );
    }
  }

  ctx.save();
  ctx.globalAlpha = MINIMAP_GIT_OVERVIEW_ALPHA;
  for (const seg of visibleSegments) {
    if (
      seg.kind !== "deleted" &&
      !(seg.kind === "doc" && seg.diffKind !== null)
    ) {
      continue;
    }
    const r0 = Math.max(firstRow, seg.visualStart);
    const r1 = Math.min(lastRow, seg.visualStart + seg.count - 1);
    const y = (r0 - 1) * MINIMAP_LINE_HEIGHT - layout.minimapScrollTop;
    const h = Math.max(
      MINIMAP_CHAR_HEIGHT,
      (r1 - r0 + 1) * MINIMAP_LINE_HEIGHT,
    );
    const kind = seg.kind === "deleted" ? "deleted" : seg.diffKind;
    if (kind === "deleted" || kind === "modified") {
      ctx.fillStyle = palette.gitDeleted;
      ctx.fillRect(1, y, 2, h);
    }
    if (kind === "added" || kind === "modified") {
      ctx.fillStyle = palette.gitAdded;
      ctx.fillRect(3, y, 2, h);
    }
  }
  ctx.restore();

  if (diagMinLine <= diagMaxLine) {
    const diagnostics = collectVisibleDiagnostics(
      state,
      diagMinLine,
      diagMaxLine,
    );
    drawDiagnostics(ctx, diagnostics, layout, width, palette, segments);
  }
}

/** CodeMirror 6 Minimap 视图插件。 */
class MinimapPlugin {
  private readonly container: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly slider: HTMLDivElement;
  private readonly ownerWindow: Window;
  private readonly resizeObserver: ResizeObserver | null;
  private readonly themeObserver: MutationObserver | null;

  private palette: MinimapPalette | null = null;
  private cachedProjection: VisualProjection | null | undefined = undefined;
  private lastRenderedScrollTop = -1;
  private lastCanvasWidth = 0;
  private lastCanvasHeight = 0;
  private lastDpr = 0;
  private lastTopOffset = -1;
  private lastScrollbarWidth = -1;
  private lastViewportHeight = -1;
  private visible = false;
  private canvasDirty = true;
  private contextLost = false;
  private scheduled = false;
  private frameId: number | null = null;
  private dragging = false;
  private dragPointerId: number | null = null;
  private dragGrabOffsetY = 0;
  private destroyed = false;

  constructor(private readonly view: EditorView) {
    this.ownerWindow = view.dom.ownerDocument.defaultView ?? window;
    this.container = view.dom.ownerDocument.createElement("div");
    this.container.className = "cm-minimap";
    this.container.setAttribute("aria-hidden", "true");
    this.container.hidden = true;

    this.canvas = view.dom.ownerDocument.createElement("canvas");
    this.canvas.className = "cm-minimap-canvas";

    this.slider = view.dom.ownerDocument.createElement("div");
    this.slider.className = "cm-minimap-slider";

    this.container.append(this.canvas, this.slider);
    view.dom.append(this.container);

    view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
    this.container.addEventListener("pointerdown", this.onPointerDown);
    this.container.addEventListener("wheel", this.onWheel, { passive: false });
    this.canvas.addEventListener("contextlost", this.onContextLost);
    this.canvas.addEventListener("contextrestored", this.onContextRestored);

    this.resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            this.canvasDirty = true;
            this.scheduleRender();
          })
        : null;
    this.resizeObserver?.observe(view.dom);
    this.resizeObserver?.observe(view.scrollDOM);

    this.themeObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            this.palette = null;
            this.canvasDirty = true;
            this.scheduleRender();
          })
        : null;
    this.themeObserver?.observe(view.dom, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    const root = view.dom.ownerDocument.documentElement;
    if (root) {
      this.themeObserver?.observe(root, {
        attributes: true,
        attributeFilter: ["class", "style", "data-theme"],
      });
    }

    // EditorView 构造阶段尚未执行 mountStyles 与 updateAttrs，此时 DOM 尚无 .cm-editor 样式与高度约束；
    // 延后到首帧样式就绪后再测量与绘制，避免按整篇未裁剪文档高度分配超大 Canvas。
    if (this.isHostReady()) {
      this.renderNow();
    } else {
      this.scheduleRender();
    }
  }

  update(update: ViewUpdate): void {
    const hasEffect = update.transactions.some(
      (transaction) => transaction.effects.length > 0,
    );
    const reconfigured = update.transactions.some(
      (transaction) => transaction.reconfigured,
    );
    const themeModeChanged =
      update.state.facet(EditorView.darkTheme) !==
      update.startState.facet(EditorView.darkTheme);
    const searchChanged =
      searchPanelOpen(update.state) !== searchPanelOpen(update.startState) ||
      getSearchQuery(update.state) !== getSearchQuery(update.startState);
    const diagnosticsChanged =
      diagnosticCount(update.state) !== diagnosticCount(update.startState);
    const chunksChanged =
      getChunks(update.state)?.chunks !== getChunks(update.startState)?.chunks;

    if (reconfigured || themeModeChanged) {
      this.palette = null;
    }
    if (update.docChanged || hasEffect || reconfigured || chunksChanged) {
      this.cachedProjection = undefined;
    }

    if (
      update.docChanged ||
      update.selectionSet ||
      update.geometryChanged ||
      hasEffect ||
      searchChanged ||
      diagnosticsChanged ||
      chunksChanged
    ) {
      this.canvasDirty = true;
      this.scheduleRender();
    } else if (update.viewportChanged) {
      this.scheduleRender();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.stopDragging();
    if (this.frameId !== null) {
      this.ownerWindow.cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
    this.scheduled = false;
    this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
    this.container.removeEventListener("pointerdown", this.onPointerDown);
    this.container.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("contextlost", this.onContextLost);
    this.canvas.removeEventListener("contextrestored", this.onContextRestored);
    this.resizeObserver?.disconnect();
    this.themeObserver?.disconnect();
    this.view.dom.classList.remove("cm-has-minimap");
    this.view.dom.style.removeProperty("--cm-minimap-right");
    this.container.remove();
  }

  private readonly onScroll = (): void => {
    this.scheduleRender();
  };

  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.canvasDirty = true;
    this.setCanvasLostHidden(true);
  };

  private readonly onContextRestored = (): void => {
    this.contextLost = false;
    this.canvasDirty = true;
    this.scheduleRender();
  };

  private setCanvasLostHidden(hidden: boolean): void {
    this.canvas.classList.toggle("cm-minimap-canvas-lost", hidden);
  }

  private isHostReady(): boolean {
    return (
      this.view.dom.isConnected && this.view.dom.classList.contains("cm-editor")
    );
  }

  private syncContainerBackground(): void {
    const editorBg = getComputedStyle(this.view.dom).backgroundColor;
    if (isTransparentCssColor(editorBg)) {
      this.container.style.setProperty("--cm-minimap-bg", "var(--background)");
    } else {
      this.container.style.removeProperty("--cm-minimap-bg");
    }
  }

  private readonly onWheel = (event: WheelEvent): void => {
    const scrollDOM = this.view.scrollDOM;
    const canScrollY = scrollDOM.scrollHeight > scrollDOM.clientHeight;
    const canScrollX = scrollDOM.scrollWidth > scrollDOM.clientWidth;
    if (!canScrollY && !canScrollX) return;

    const scale =
      event.deltaMode === 1
        ? 16
        : event.deltaMode === 2
          ? scrollDOM.clientHeight
          : 1;
    if (canScrollY && event.deltaY !== 0) {
      scrollDOM.scrollTop += event.deltaY * scale;
      event.preventDefault();
    }
    if (canScrollX && event.deltaX !== 0) {
      scrollDOM.scrollLeft += event.deltaX * scale;
      event.preventDefault();
    }
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || !this.visible) return;
    event.preventDefault();
    const layout = this.measureLayout();
    if (!layout || layout.maxScrollTop <= 0) return;

    const rect = this.container.getBoundingClientRect();
    const pointerY = event.clientY - rect.top;
    const hitSlider =
      pointerY >= layout.sliderTop &&
      pointerY <= layout.sliderTop + layout.sliderHeight;

    if (hitSlider) {
      this.dragGrabOffsetY = pointerY - layout.sliderTop;
    } else {
      const targetScrollTop = scrollTopForTrackClick(layout, pointerY);
      this.view.scrollDOM.scrollTop = targetScrollTop;
      const updated = this.renderNow();
      // 点轨道跳转后滑块中心已对齐光标，保持居中偏移即可无缝继续拖拽。
      this.dragGrabOffsetY = (updated ?? layout).sliderHeight / 2;
    }

    this.dragging = true;
    this.dragPointerId = event.pointerId;
    this.container.classList.add("cm-minimap-dragging");
    try {
      this.container.setPointerCapture?.(event.pointerId);
    } catch {
      /* 忽略合成事件下未注册 pointerId 的捕获异常。 */
    }
    this.ownerWindow.addEventListener("pointermove", this.onPointerMove);
    this.ownerWindow.addEventListener("pointerup", this.onPointerUp);
    this.ownerWindow.addEventListener("pointercancel", this.onPointerUp);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.dragging) return;
    if (this.dragPointerId !== null && event.pointerId !== this.dragPointerId) {
      return;
    }
    const layout = this.measureLayout();
    if (!layout) return;
    const rect = this.container.getBoundingClientRect();
    const pointerY = event.clientY - rect.top;
    this.view.scrollDOM.scrollTop = scrollTopForSliderDrag(
      layout,
      pointerY,
      this.dragGrabOffsetY,
    );
    this.renderNow();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (this.dragPointerId !== null && event.pointerId !== this.dragPointerId) {
      return;
    }
    this.stopDragging();
  };

  private stopDragging(): void {
    if (!this.dragging) return;
    this.dragging = false;
    if (this.dragPointerId !== null) {
      try {
        this.container.releasePointerCapture?.(this.dragPointerId);
      } catch {
        /* 忽略已释放的 pointerId。 */
      }
      this.dragPointerId = null;
    }
    this.container.classList.remove("cm-minimap-dragging");
    this.ownerWindow.removeEventListener("pointermove", this.onPointerMove);
    this.ownerWindow.removeEventListener("pointerup", this.onPointerUp);
    this.ownerWindow.removeEventListener("pointercancel", this.onPointerUp);
  }

  private scheduleRender(): void {
    if (this.destroyed || this.scheduled) return;
    this.scheduled = true;
    const id = this.ownerWindow.requestAnimationFrame(() => {
      this.scheduled = false;
      this.frameId = null;
      if (!this.destroyed) this.renderNow();
    });
    if (this.scheduled) this.frameId = id;
  }

  private measureDimensions(): {
    editorWidth: number;
    topOffset: number;
    scrollbarWidth: number;
    viewportHeight: number;
  } {
    const domRect = this.view.dom.getBoundingClientRect();
    const editorWidth = domRect.width || this.view.dom.clientWidth;
    const editorHeight = domRect.height || this.view.dom.clientHeight;
    const scrollDOM = this.view.scrollDOM;
    const topOffset = Math.max(0, scrollDOM.offsetTop);
    const scrollbarWidth = Math.max(
      0,
      scrollDOM.offsetWidth - scrollDOM.clientWidth,
    );
    const horizontalScrollbarHeight = Math.max(
      0,
      scrollDOM.offsetHeight - scrollDOM.clientHeight,
    );
    const dpr = Math.min(this.ownerWindow.devicePixelRatio || 1, 2);
    const maxViewportHeight = Math.floor(MAX_CANVAS_PIXEL_DIMENSION / dpr);
    const rawViewportHeight =
      scrollDOM.clientHeight ||
      Math.max(0, editorHeight - topOffset - horizontalScrollbarHeight);
    const viewportHeight = Math.min(rawViewportHeight, maxViewportHeight);
    return {
      editorWidth,
      topOffset,
      scrollbarWidth,
      viewportHeight,
    };
  }

  private getProjection(): VisualProjection | null {
    if (this.cachedProjection === undefined) {
      this.cachedProjection = buildVisualProjection(this.view.state, () =>
        getGitChangeRanges(this.view.state),
      );
    }
    return this.cachedProjection;
  }

  private computeCurrentLayout(viewportHeight: number): MinimapLayout {
    const scrollDOM = this.view.scrollDOM;
    const projection = this.getProjection();
    return computeMinimapLayout({
      lineCount: projection ? projection.totalRows : this.view.state.doc.lines,
      viewportHeight,
      scrollTop: scrollDOM.scrollTop,
      scrollHeight: scrollDOM.scrollHeight || this.view.contentHeight,
      clientHeight: scrollDOM.clientHeight || viewportHeight,
    });
  }

  private measureLayout(): MinimapLayout | null {
    const dims = this.measureDimensions();
    if (!shouldShowMinimap(dims.editorWidth, dims.viewportHeight)) return null;
    return this.computeCurrentLayout(dims.viewportHeight);
  }

  private mutateOwnHostDom(fn: () => void): void {
    try {
      fn();
    } finally {
      // 丢弃插件自身写入宿主属性产生的记录，避免反向触发 themeObserver 引发多余重绘。
      this.themeObserver?.takeRecords();
    }
  }

  private setVisible(nextVisible: boolean): void {
    if (this.visible === nextVisible) return;
    this.visible = nextVisible;
    this.container.hidden = !nextVisible;
    this.mutateOwnHostDom(() => {
      this.view.dom.classList.toggle("cm-has-minimap", nextVisible);
      if (!nextVisible) {
        this.view.dom.style.removeProperty("--cm-minimap-right");
      }
    });
    if (!nextVisible) {
      this.stopDragging();
      this.lastScrollbarWidth = -1;
    } else {
      this.canvasDirty = true;
    }
  }

  private renderNow(): MinimapLayout | null {
    if (!this.isHostReady()) {
      this.setVisible(false);
      return null;
    }

    const dims = this.measureDimensions();
    const canShow = shouldShowMinimap(dims.editorWidth, dims.viewportHeight);
    this.setVisible(canShow);
    if (!canShow) return null;

    if (this.lastTopOffset !== dims.topOffset) {
      this.container.style.top = `${dims.topOffset}px`;
      this.lastTopOffset = dims.topOffset;
    }
    if (this.lastScrollbarWidth !== dims.scrollbarWidth) {
      this.container.style.right = `${dims.scrollbarWidth}px`;
      this.mutateOwnHostDom(() => {
        this.view.dom.style.setProperty(
          "--cm-minimap-right",
          `${dims.scrollbarWidth}px`,
        );
      });
      this.lastScrollbarWidth = dims.scrollbarWidth;
    }
    if (this.lastViewportHeight !== dims.viewportHeight) {
      this.container.style.height = `${dims.viewportHeight}px`;
      this.lastViewportHeight = dims.viewportHeight;
      this.canvasDirty = true;
    }
    this.container.classList.toggle(
      "cm-minimap-shadow",
      this.view.scrollDOM.scrollLeft > 0,
    );
    if (!this.palette) {
      this.syncContainerBackground();
    }

    const layout = this.computeCurrentLayout(dims.viewportHeight);
    this.slider.style.height = `${layout.sliderHeight}px`;
    this.slider.style.transform = `translate3d(0, ${layout.sliderTop}px, 0)`;

    const scrollOffsetChanged =
      Math.abs(layout.minimapScrollTop - this.lastRenderedScrollTop) >= 0.5;
    if (!this.canvasDirty && !scrollOffsetChanged) return layout;

    const drawn = this.drawCanvas(layout, MINIMAP_WIDTH, dims.viewportHeight);
    if (drawn) {
      this.lastRenderedScrollTop = layout.minimapScrollTop;
      this.canvasDirty = false;
    }
    return layout;
  }

  private drawCanvas(
    layout: MinimapLayout,
    width: number,
    height: number,
  ): boolean {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) {
      this.setCanvasLostHidden(true);
      return false;
    }

    const dpr = Math.min(this.ownerWindow.devicePixelRatio || 1, 2);
    const pixelWidth = Math.min(
      MAX_CANVAS_PIXEL_DIMENSION,
      Math.max(1, Math.round(width * dpr)),
    );
    const pixelHeight = Math.min(
      MAX_CANVAS_PIXEL_DIMENSION,
      Math.max(1, Math.round(height * dpr)),
    );
    if (
      this.lastCanvasWidth !== pixelWidth ||
      this.lastCanvasHeight !== pixelHeight ||
      this.lastDpr !== dpr
    ) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
      this.lastCanvasWidth = pixelWidth;
      this.lastCanvasHeight = pixelHeight;
      this.lastDpr = dpr;
    }

    if (this.contextLost || ctx.isContextLost?.()) {
      // 上下文失效期间隐藏 Canvas，避免浏览器露出默认白屏与哭脸占位，保留脏标记等待 contextrestored 重绘。
      this.setCanvasLostHidden(true);
      return false;
    }

    this.setCanvasLostHidden(false);
    const scaleX = width > 0 ? pixelWidth / width : dpr;
    const scaleY = height > 0 ? pixelHeight / height : dpr;
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const palette = this.palette ?? readMinimapPalette(this.view);
    this.palette = palette;

    const { state } = this.view;
    const maxColumns = Math.max(
      1,
      Math.floor(
        (width - MINIMAP_CODE_PADDING_LEFT - MINIMAP_CODE_PADDING_RIGHT) /
          MINIMAP_CHAR_WIDTH,
      ),
    );
    const isInlineDiff =
      getChunks(state)?.side === "b" ||
      state.facet(staticGitChangeRanges) !== null;
    const projection = this.getProjection();

    if (projection) {
      drawProjectedMinimap(
        ctx,
        state,
        projection,
        layout,
        width,
        maxColumns,
        palette,
        isInlineDiff,
      );
      return true;
    }

    const { doc, tabSize } = state;
    const visibleFrom = doc.line(layout.firstVisibleLine).from;
    const visibleTo = doc.line(layout.lastVisibleLine).to;
    const gitRanges = getGitChangeRanges(state);
    drawDiffRangeBackgrounds(
      ctx,
      gitRanges,
      layout,
      width,
      palette,
      isInlineDiff,
    );
    drawSelections(ctx, state, layout, width, maxColumns, palette);

    const tokens = collectVisibleTokens(state, visibleFrom, visibleTo, palette);
    drawCodeLines(ctx, doc, tabSize, layout, maxColumns, tokens, palette);

    const searchMatches = collectVisibleSearchMatches(
      state,
      visibleFrom,
      visibleTo,
    );
    drawSearchMatches(
      ctx,
      state,
      searchMatches,
      layout,
      width,
      maxColumns,
      palette,
    );
    drawGitRanges(ctx, gitRanges, layout, palette);

    const diagnostics = collectVisibleDiagnostics(
      state,
      layout.firstVisibleLine,
      layout.lastVisibleLine,
    );
    drawDiagnostics(ctx, diagnostics, layout, width, palette);
    return true;
  }
}

const minimapTheme = EditorView.theme({
  "&.cm-has-minimap": {
    "--cm-minimap-width": `${MINIMAP_WIDTH}px`,
  },
  "&.cm-has-minimap .cm-content": {
    paddingRight: "calc(var(--cm-minimap-width) + 12px)",
  },
  "&.cm-has-minimap .cm-panel.terax-find-panel-host": {
    paddingRight:
      "calc(var(--cm-minimap-width) + var(--cm-minimap-right, var(--scrollbar-size, 10px)) + 14px)",
  },
  ".cm-minimap": {
    position: "absolute",
    top: "0",
    right: "var(--scrollbar-size, 10px)",
    zIndex: "10",
    width: `${MINIMAP_WIDTH}px`,
    overflow: "hidden",
    backgroundColor: "var(--cm-minimap-bg, inherit)",
    borderLeft: "1px solid color-mix(in srgb, var(--border) 35%, transparent)",
    userSelect: "none",
    cursor: "default",
    touchAction: "none",
  },
  ".cm-minimap.cm-minimap-shadow": {
    boxShadow: "-6px 0 8px -6px color-mix(in srgb, black 38%, transparent)",
  },
  ".cm-minimap-canvas": {
    display: "block",
    width: "100%",
    height: "100%",
    pointerEvents: "none",
  },
  ".cm-minimap-canvas.cm-minimap-canvas-lost": {
    visibility: "hidden",
  },
  ".cm-minimap-slider": {
    position: "absolute",
    top: "0",
    left: "0",
    right: "0",
    backgroundColor: "color-mix(in srgb, var(--foreground) 12%, transparent)",
    opacity: "0.45",
    transition: "opacity 120ms ease, background-color 120ms ease",
    pointerEvents: "none",
    willChange: "transform",
  },
  ".cm-minimap:hover .cm-minimap-slider": {
    backgroundColor: "color-mix(in srgb, var(--foreground) 18%, transparent)",
    opacity: "1",
  },
  ".cm-minimap.cm-minimap-dragging .cm-minimap-slider": {
    backgroundColor: "color-mix(in srgb, var(--foreground) 26%, transparent)",
    opacity: "1",
  },
});

const minimapPlugin = ViewPlugin.fromClass(MinimapPlugin);

/** 返回独立的 Minimap 扩展，不包含偏好自动同步。 */
export function minimapExtension(): Extension {
  return [minimapPlugin, minimapTheme];
}

/** 动态切换现有 CodeMirror 视图的缩略图扩展。 */
export function reconfigureMinimap(view: EditorView, enabled: boolean): void {
  view.dispatch({
    effects: minimapCompartment.reconfigure(enabled ? minimapExtension() : []),
  });
}

function readEditorMinimapEnabled(): boolean {
  const state = usePreferencesStore.getState?.();
  return state?.editorMinimap ?? true;
}

/** 订阅全局编辑器缩略图偏好，在切换开关时热更新所有活动视图。 */
function editorMinimapSync(initialEnabled: boolean): Extension {
  return ViewPlugin.fromClass(
    class EditorMinimapSync {
      private scheduled = false;
      private frame: number | null = null;
      private pendingEnabled = initialEnabled;
      private appliedEnabled = initialEnabled;
      private readonly ownerWindow: Window;
      private readonly unsubscribe: (() => void) | null;

      constructor(private readonly view: EditorView) {
        this.ownerWindow = view.dom.ownerDocument.defaultView ?? window;
        this.pendingEnabled = readEditorMinimapEnabled();
        this.unsubscribe =
          typeof usePreferencesStore.subscribe === "function"
            ? usePreferencesStore.subscribe((state) => {
                const nextEnabled = state?.editorMinimap ?? true;
                this.pendingEnabled = nextEnabled;
                if (nextEnabled === this.appliedEnabled) return;
                this.schedule();
              })
            : null;
        if (this.pendingEnabled !== this.appliedEnabled) {
          this.schedule();
        }
      }

      private schedule(): void {
        if (this.scheduled) return;
        this.scheduled = true;
        const id = this.ownerWindow.requestAnimationFrame(() => {
          this.scheduled = false;
          this.frame = null;
          const nextEnabled = this.pendingEnabled;
          if (nextEnabled === this.appliedEnabled) return;
          reconfigureMinimap(this.view, nextEnabled);
          this.appliedEnabled = nextEnabled;
        });
        if (this.scheduled) this.frame = id;
      }

      destroy(): void {
        if (this.frame !== null) {
          this.ownerWindow.cancelAnimationFrame(this.frame);
          this.frame = null;
        }
        this.scheduled = false;
        this.unsubscribe?.();
      }
    },
  );
}

/** 构建与用户偏好保持同步的编辑器缩略图扩展。 */
export function editorMinimap(): Extension {
  const initialEnabled = readEditorMinimapEnabled();
  return [
    minimapCompartment.of(initialEnabled ? minimapExtension() : []),
    editorMinimapSync(initialEnabled),
  ];
}
