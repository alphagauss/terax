/**
 * 本文件将主题文件内嵌的编辑器调色板转换为 CodeMirror 扩展。
 * 语法高亮复用同一份 CSS 变量驱动的 HighlightStyle，确保切主题时已缓存的 diff 删除块同步变色。
 */

import type { EditorPalette, ThemeMode } from "@/modules/theme/types";
import {
  HighlightStyle,
  syntaxHighlighting,
  type TagStyle,
} from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  type Highlighter,
  type Tag,
  tagHighlighter,
  tags as t,
} from "@lezer/highlight";
import { createTheme } from "@uiw/codemirror-themes";

function mixForeground(palette: EditorPalette, percent: number): string {
  return `color-mix(in srgb, ${palette.foreground} ${percent}%, ${palette.background})`;
}

type TokenColorRule = {
  tag: readonly Tag[];
  tokenVar: string;
  extra?: Omit<TagStyle, "tag" | "color">;
};

/** 语法标签到主题 CSS 变量的单一数据源，同时驱动正文高亮与缩略图着色。 */
const TOKEN_COLOR_RULES: readonly TokenColorRule[] = [
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    tokenVar: "--cm-tok-comment",
    extra: { fontStyle: "var(--cm-tok-comment-style)" },
  },
  {
    tag: [t.keyword, t.modifier, t.operatorKeyword, t.self],
    tokenVar: "--cm-tok-keyword",
    extra: { fontWeight: "var(--cm-tok-keyword-weight)" },
  },
  {
    tag: [t.controlKeyword, t.moduleKeyword],
    tokenVar: "--cm-tok-control-keyword",
    extra: { fontWeight: "var(--cm-tok-keyword-weight)" },
  },
  {
    tag: [t.string, t.special(t.string), t.regexp, t.character],
    tokenVar: "--cm-tok-string",
  },
  { tag: [t.number], tokenVar: "--cm-tok-number" },
  {
    tag: [t.bool, t.null, t.atom, t.constant(t.name)],
    tokenVar: "--cm-tok-constant",
  },
  {
    tag: [
      t.function(t.variableName),
      t.function(t.propertyName),
      t.labelName,
      t.macroName,
    ],
    tokenVar: "--cm-tok-function",
  },
  {
    tag: [
      t.definition(t.variableName),
      t.variableName,
      t.local(t.variableName),
    ],
    tokenVar: "--cm-tok-variable",
  },
  {
    tag: [t.propertyName, t.special(t.propertyName)],
    tokenVar: "--cm-tok-property",
  },
  {
    tag: [t.typeName, t.className, t.namespace, t.changed, t.annotation],
    tokenVar: "--cm-tok-type",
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
    tokenVar: "--cm-tok-operator",
  },
  { tag: [t.tagName], tokenVar: "--cm-tok-tag" },
  { tag: [t.angleBracket], tokenVar: "--cm-tok-tag-bracket" },
  { tag: [t.attributeName], tokenVar: "--cm-tok-attribute" },
  { tag: [t.attributeValue], tokenVar: "--cm-tok-attribute-value" },
  {
    tag: [t.heading],
    tokenVar: "--cm-tok-heading",
    extra: { fontWeight: "bold" },
  },
  {
    tag: [t.link, t.url],
    tokenVar: "--cm-tok-link",
    extra: { textDecoration: "underline" },
  },
  {
    tag: [t.strikethrough],
    tokenVar: "--cm-tok-strikethrough",
    extra: { textDecoration: "line-through" },
  },
  { tag: [t.monospace], tokenVar: "--cm-tok-string" },
  { tag: [t.quote], tokenVar: "--cm-tok-quote" },
  { tag: [t.contentSeparator], tokenVar: "--cm-tok-separator" },
  { tag: [t.invalid], tokenVar: "--cm-tok-invalid" },
  { tag: [t.meta], tokenVar: "--cm-tok-comment" },
  // Markdown 语法标记（#、**、-、`、> 等）使用前景色混色，避免套用注释色导致发绿或深色对比度过低。
  { tag: [t.processingInstruction], tokenVar: "--cm-tok-processing" },
];

const SHARED_HIGHLIGHT_STYLE = HighlightStyle.define([
  ...TOKEN_COLOR_RULES.map((rule) => ({
    tag: rule.tag,
    color: `var(${rule.tokenVar})`,
    ...rule.extra,
  })),
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.strong], fontWeight: "bold" },
]);

/** 供缩略图直接复用的主题语法 CSS 变量列表。 */
export const MINIMAP_TOKEN_VARS: readonly string[] = Array.from(
  new Set(TOKEN_COLOR_RULES.map((rule) => rule.tokenVar)),
);

/** 供缩略图按 Lezer 语法树解析变量名的高亮器。 */
export const MINIMAP_HIGHLIGHTER: Highlighter = tagHighlighter(
  TOKEN_COLOR_RULES.map((rule) => ({
    tag: rule.tag,
    class: rule.tokenVar,
  })),
);

const SHARED_SYNTAX_HIGHLIGHTING = syntaxHighlighting(SHARED_HIGHLIGHT_STYLE);

/** 使用指定明暗模式构建 CodeMirror 主题扩展。 */
export function createEditorThemeExtension(
  palette: EditorPalette,
  mode: ThemeMode,
): Extension {
  const tokenVars = EditorView.theme(
    {
      "&": {
        "--cm-selection-background": palette.selection,
        "--cm-active-line-background": palette.lineHighlight,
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
