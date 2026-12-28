/**
 * 本文件将主题文件内嵌的编辑器调色板转换为 CodeMirror 扩展。
 * 语法高亮复用同一份 CSS 变量驱动的 HighlightStyle，确保切主题时已缓存的 diff 删除块同步变色。
 */

import type { EditorPalette, ThemeMode } from "@/modules/theme/types";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { createTheme } from "@uiw/codemirror-themes";

function mixForeground(palette: EditorPalette, percent: number): string {
  return `color-mix(in srgb, ${palette.foreground} ${percent}%, ${palette.background})`;
}

const SHARED_HIGHLIGHT_STYLE = HighlightStyle.define([
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: "var(--cm-tok-comment)",
    fontStyle: "var(--cm-tok-comment-style)",
  },
  {
    tag: [t.keyword, t.modifier, t.operatorKeyword, t.self],
    color: "var(--cm-tok-keyword)",
    fontWeight: "var(--cm-tok-keyword-weight)",
  },
  {
    tag: [t.controlKeyword, t.moduleKeyword],
    color: "var(--cm-tok-control-keyword)",
    fontWeight: "var(--cm-tok-keyword-weight)",
  },
  {
    tag: [t.string, t.special(t.string), t.regexp, t.character],
    color: "var(--cm-tok-string)",
  },
  { tag: [t.number], color: "var(--cm-tok-number)" },
  {
    tag: [t.bool, t.null, t.atom, t.constant(t.name)],
    color: "var(--cm-tok-constant)",
  },
  {
    tag: [
      t.function(t.variableName),
      t.function(t.propertyName),
      t.labelName,
      t.macroName,
    ],
    color: "var(--cm-tok-function)",
  },
  {
    tag: [
      t.definition(t.variableName),
      t.variableName,
      t.local(t.variableName),
    ],
    color: "var(--cm-tok-variable)",
  },
  {
    tag: [t.propertyName, t.special(t.propertyName)],
    color: "var(--cm-tok-property)",
  },
  {
    tag: [t.typeName, t.className, t.namespace, t.changed, t.annotation],
    color: "var(--cm-tok-type)",
  },
  {
    tag: [
      t.operator,
      t.arithmeticOperator,
      t.logicOperator,
      t.bitwiseOperator,
      t.compareOperator,
      t.definitionOperator,
      t.derefOperator,
    ],
    color: "var(--cm-tok-operator)",
  },
  { tag: [t.tagName], color: "var(--cm-tok-tag)" },
  { tag: [t.angleBracket], color: "var(--cm-tok-tag-bracket)" },
  { tag: [t.attributeName], color: "var(--cm-tok-attribute)" },
  { tag: [t.attributeValue], color: "var(--cm-tok-attribute-value)" },
  { tag: [t.heading], color: "var(--cm-tok-heading)", fontWeight: "bold" },
  {
    tag: [t.link, t.url],
    color: "var(--cm-tok-link)",
    textDecoration: "underline",
  },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.strong], fontWeight: "bold" },
  {
    tag: [t.strikethrough],
    textDecoration: "line-through",
    color: "var(--cm-tok-strikethrough)",
  },
  { tag: [t.monospace], color: "var(--cm-tok-string)" },
  { tag: [t.quote], color: "var(--cm-tok-quote)" },
  { tag: [t.contentSeparator], color: "var(--cm-tok-separator)" },
  { tag: [t.invalid], color: "var(--cm-tok-invalid)" },
  { tag: [t.meta], color: "var(--cm-tok-comment)" },
  // Markdown 语法标记（#、**、-、`、> 等）使用前景色混色，避免套用注释色导致发绿或深色对比度过低。
  { tag: [t.processingInstruction], color: "var(--cm-tok-processing)" },
]);

const SHARED_SYNTAX_HIGHLIGHTING = syntaxHighlighting(SHARED_HIGHLIGHT_STYLE);

/** 使用指定明暗模式构建 CodeMirror 主题扩展。 */
export function createEditorThemeExtension(
  palette: EditorPalette,
  mode: ThemeMode,
): Extension {
  const tokenVars = EditorView.theme(
    {
      "&": {
        "--cm-tok-comment": palette.comment,
        "--cm-tok-comment-style":
          palette.commentItalic === false ? "normal" : "italic",
        "--cm-tok-keyword": palette.keyword,
        "--cm-tok-keyword-weight": palette.boldKeyword ? "bold" : "normal",
        "--cm-tok-control-keyword": palette.controlKeyword ?? palette.keyword,
        "--cm-tok-string": palette.string,
        "--cm-tok-number": palette.number,
        "--cm-tok-constant": palette.constant ?? palette.number,
        "--cm-tok-function": palette.function,
        "--cm-tok-variable": palette.variable,
        "--cm-tok-property": palette.property,
        "--cm-tok-type": palette.type,
        "--cm-tok-operator": palette.operator,
        "--cm-tok-tag": palette.tag,
        "--cm-tok-tag-bracket": palette.tagBracket ?? palette.tag,
        "--cm-tok-attribute": palette.attribute,
        "--cm-tok-attribute-value": palette.attributeValue ?? palette.string,
        "--cm-tok-heading": palette.heading,
        "--cm-tok-link": palette.link,
        "--cm-tok-invalid": palette.invalid,
        "--cm-tok-strikethrough": mixForeground(palette, 64),
        "--cm-tok-quote": mixForeground(palette, 76),
        "--cm-tok-separator": mixForeground(palette, 55),
        "--cm-tok-processing": mixForeground(palette, 66),
      },
      ...(palette.lineHighlightBorder
        ? {
            ".cm-activeLine, .cm-activeLineGutter": {
              boxShadow: `inset 0 2px 0 0 ${palette.lineHighlightBorder}, inset 0 -2px 0 0 ${palette.lineHighlightBorder}`,
            },
          }
        : {}),
    },
    { dark: mode === "dark" },
  );

  return [
    createTheme({
      theme: mode,
      settings: {
        background: palette.background,
        foreground: palette.foreground,
        caret: palette.caret,
        selection: palette.selection,
        selectionMatch:
          palette.selectionMatch ??
          `color-mix(in srgb, ${palette.selection} 45%, transparent)`,
        lineHighlight: palette.lineHighlight,
        gutterBackground: palette.background,
        gutterForeground: palette.gutterForeground,
        gutterActiveForeground:
          palette.activeGutterForeground ?? palette.foreground,
        gutterBorder: "transparent",
      },
      styles: [],
    }),
    tokenVars,
    SHARED_SYNTAX_HIGHLIGHTING,
  ];
}
