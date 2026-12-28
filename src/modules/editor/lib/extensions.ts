/**
 * 本文件定义所有 CodeMirror 视图共享的扩展和可动态重配的编辑器外观。
 *
 * 字号、行高、字体家族与应用缩放必须通过 CodeMirror 事务更新，避免外部 CSS 变化绕过其虚拟化测量缓存。
 */

import { resolveFontFamily } from "@/lib/fonts";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { EDITOR_LINE_HEIGHT_DEFAULT } from "@/modules/settings/store";
import { indentUnit } from "@codemirror/language";
import { lintGutter } from "@codemirror/lint";
import { search } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  ViewPlugin,
} from "@codemirror/view";
import { chromeTheme } from "./chromeTheme";
import { createEditorFindPanel } from "./find/editorFindPanel";
import { indentGuides } from "./indentGuides";

// Compartments allow runtime reconfiguration without rebuilding state.
export const languageCompartment = new Compartment();
export const READONLY_EXTENSIONS: Extension[] = [
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
];
/** 让只读 Diff 保留可聚焦的静态光标，并在聚焦时对齐普通编辑器的当前行与行号高亮。 */
export const FOCUSABLE_READONLY_EXTENSIONS: Extension[] = [
  ...READONLY_EXTENSIONS,
  EditorView.contentAttributes.of({ tabindex: "0" }),
  drawSelection({ cursorBlinkRate: 0 }),
  highlightActiveLine(),
  highlightActiveLineGutter(),
  EditorView.theme({
    "&:not(.cm-focused) .cm-activeLine": {
      backgroundColor: "transparent",
      boxShadow: "none",
    },
    "&:not(.cm-focused) .cm-activeLineGutter": {
      backgroundColor: "transparent",
      boxShadow: "none",
      color: "inherit",
    },
  }),
];
export const readOnlyCompartment = new Compartment();
export const wrapCompartment = new Compartment();
export const vimCompartment = new Compartment();
export const lspCompartment = new Compartment();
export const indentCompartment = new Compartment();
const editorFontMetricsCompartment = new Compartment();

type EditorFontMetrics = {
  fontSize: number;
  lineHeight: number;
  fontFamily: string;
};

const editorFontMetricsExtensions = new Map<string, Extension>();

/** 计算 CodeMirror 在抵消应用 CSS zoom 后应使用的字号。 */
export function effectiveEditorFontSize(
  editorFontSize: number,
  zoomLevel: number,
): number {
  return editorFontSize * zoomLevel;
}

function editorFontMetricsKey(metrics: EditorFontMetrics): string {
  return `${metrics.fontSize}\0${metrics.lineHeight}\0${metrics.fontFamily}`;
}

function editorFontMetricsExtension(metrics: EditorFontMetrics): Extension {
  const key = editorFontMetricsKey(metrics);
  const cached = editorFontMetricsExtensions.get(key);
  if (cached) return cached;
  const extension = EditorView.theme({
    ".cm-scroller": {
      fontSize: `${metrics.fontSize}px`,
      lineHeight: String(metrics.lineHeight),
      fontFamily: metrics.fontFamily,
    },
  });
  editorFontMetricsExtensions.set(key, extension);
  return extension;
}

function readCurrentEditorFontMetrics(): EditorFontMetrics {
  const { editorFontSize, zoomLevel, editorLineHeight, editorFontFamily } =
    usePreferencesStore.getState();
  return {
    fontSize: effectiveEditorFontSize(editorFontSize, zoomLevel),
    lineHeight: editorLineHeight,
    fontFamily: resolveFontFamily(editorFontFamily),
  };
}

/**
 * 通过 CodeMirror 配置事务更新排版指标并请求重新测量。
 *
 * 排版变化会由 CodeMirror 自己维护滚动锚点。这里不能预读布局或主动滚动，
 * 因为视图首次挂载时可能仍位于隐藏容器，错误的零尺寸测量会污染虚拟视口。
 */
export function reconfigureEditorFontMetrics(
  view: EditorView,
  editorFontSize: number,
  zoomLevel: number,
  editorLineHeight = EDITOR_LINE_HEIGHT_DEFAULT,
  editorFontFamily = "",
): void {
  reconfigureResolvedEditorFontMetrics(view, {
    fontSize: effectiveEditorFontSize(editorFontSize, zoomLevel),
    lineHeight: editorLineHeight,
    fontFamily: resolveFontFamily(editorFontFamily),
  });
}

/** 仅重配已经合成应用缩放的排版指标，避免同步器重复读取偏好。 */
function reconfigureResolvedEditorFontMetrics(
  view: EditorView,
  metrics: EditorFontMetrics,
): void {
  view.dispatch({
    effects: editorFontMetricsCompartment.reconfigure(
      editorFontMetricsExtension(metrics),
    ),
  });
  view.requestMeasure();
}

/**
 * 创建与初始排版指标绑定的偏好同步扩展。
 *
 * 初始值用于消除视图创建后的无效重配，同时仍能覆盖扩展构建与插件挂载之间发生的偏好水合。
 */
function editorFontMetricsSync(initialMetrics: EditorFontMetrics): Extension {
  return ViewPlugin.fromClass(
    class EditorFontMetricsSync {
      private frame: number | null = null;
      private pendingMetrics = initialMetrics;
      private appliedKey = editorFontMetricsKey(initialMetrics);
      private readonly ownerWindow: Window;
      private readonly unsubscribe: () => void;

      constructor(private readonly view: EditorView) {
        this.ownerWindow = view.dom.ownerDocument.defaultView ?? window;
        this.pendingMetrics = readCurrentEditorFontMetrics();
        this.unsubscribe = usePreferencesStore.subscribe((state) => {
          const nextMetrics: EditorFontMetrics = {
            fontSize: effectiveEditorFontSize(
              state.editorFontSize,
              state.zoomLevel,
            ),
            lineHeight: state.editorLineHeight,
            fontFamily: resolveFontFamily(state.editorFontFamily),
          };
          this.pendingMetrics = nextMetrics;
          if (editorFontMetricsKey(nextMetrics) === this.appliedKey) return;
          this.schedule();
        });
        if (editorFontMetricsKey(this.pendingMetrics) !== this.appliedKey) {
          this.schedule();
        }
      }

      private schedule(): void {
        if (this.frame !== null) return;
        this.frame = this.ownerWindow.requestAnimationFrame(() => {
          this.frame = null;
          const nextMetrics = this.pendingMetrics;
          const nextKey = editorFontMetricsKey(nextMetrics);
          if (nextKey === this.appliedKey) return;
          reconfigureResolvedEditorFontMetrics(this.view, nextMetrics);
          this.appliedKey = nextKey;
        });
      }

      destroy(): void {
        if (this.frame !== null) {
          this.ownerWindow.cancelAnimationFrame(this.frame);
        }
        this.unsubscribe();
      }
    },
  );
}

export function indentExtension(unit: string): Extension {
  return [
    indentUnit.of(unit),
    EditorState.tabSize.of(unit === "\t" ? 4 : unit.length),
    indentGuides(),
  ];
}

export const DEFAULT_INDENT: Extension = indentExtension("  ");

/** 更新现有 CodeMirror 视图的自动换行状态。 */
export function reconfigureWordWrap(view: EditorView, enabled: boolean): void {
  view.dispatch({
    effects: wrapCompartment.reconfigure(
      enabled ? EditorView.lineWrapping : [],
    ),
  });
}

// Only what basicSetup doesn't already cover, to avoid duplicate extensions.
// basicSetup gives us line numbers, fold gutter, history, indentOnInput,
// bracketMatching, closeBrackets, autocompletion, highlightActiveLine,
// highlightSelectionMatches and the search keymap.
// Singleton: per-pane instances would inject duplicate style modules.
const SHARED_EXTENSIONS: readonly Extension[] = Object.freeze([
  search({ top: true, createPanel: createEditorFindPanel }),
  lintGutter(),
  chromeTheme(),
  EditorView.theme({
    "&, &.cm-editor, &.cm-editor.cm-focused": {
      outline: "none",
      padding: "0px",
    },
    ".cm-searchMatch": {
      backgroundColor: "var(--search-match-background)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "var(--search-current-match-background)",
    },
    ".cm-gutters": {
      borderRight: "none",
    },
    ".cm-gutter-lint": {
      width: "0px",
    },
    ".cm-gutter": { backgroundColor: "transparent" },
    ".cm-lineNumbers .cm-gutterElement": {
      opacity: "1",
      padding: "0 6px 0 10px",
    },
    ".cm-foldGutter": { width: "12px" },
    ".cm-foldGutter .cm-gutterElement": {
      opacity: "0.75",
    },
    ".cm-lineNumbers .cm-activeLineGutter": {
      opacity: "1",
      userSelect: "none",
    },
    // Vim normal-mode block cursor: translucent foreground, no rose hue.
    ".cm-fat-cursor": {
      background:
        "color-mix(in srgb, var(--foreground) 35%, transparent) !important",
      outline:
        "1px solid color-mix(in srgb, var(--foreground) 55%, transparent) !important",
      color: "var(--foreground) !important",
      borderRadius: "2px",
    },
    "&:not(.cm-focused) .cm-fat-cursor": {
      background: "transparent !important",
      outline:
        "1px solid color-mix(in srgb, var(--foreground) 35%, transparent) !important",
    },
    ".cm-panels": {
      backgroundColor: "transparent",
      border: "none",
    },
    ".cm-panel.terax-find-panel-host": {
      position: "absolute",
      zIndex: "30",
      top: "0",
      right: "0",
      left: "0",
      display: "flex",
      justifyContent: "flex-end",
      padding: "3px 24px 0 8px",
      backgroundColor: "transparent",
      border: "none",
      pointerEvents: "none",
    },
    ".cm-panel.terax-find-panel-host .terax-find-widget": {
      pointerEvents: "auto",
    },
  }),
]);

export function buildSharedExtensions(): readonly Extension[] {
  const initialMetrics = readCurrentEditorFontMetrics();
  return [
    ...SHARED_EXTENSIONS,
    editorFontMetricsCompartment.of(editorFontMetricsExtension(initialMetrics)),
    editorFontMetricsSync(initialMetrics),
  ];
}
