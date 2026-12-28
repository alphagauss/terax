/**
 * 本文件验证统一与分栏 diff 的纯增删整行标记逻辑，以及主题切换时删除块语法高亮同步。
 * 确保纯新增/纯删除块整行着色、配对修改行保留两级层次，且切深浅模式后删除块不残留旧主题高亮色。
 */

// @vitest-environment happy-dom

import {
  darkModernVariant,
  lightModernVariant,
} from "@/modules/theme/themes/modern";
import { javascript } from "@codemirror/lang-javascript";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  scrollSplitDiffToFirstChange,
  scrollUnifiedDiffToFirstChange,
  SPLIT_DIFF_THEME,
  UNIFIED_DIFF_THEME,
} from "./diffTheme";
import { createEditorThemeExtension } from "./editorTheme";

let cleanup: (() => void) | null = null;

afterEach(() => {
  cleanup?.();
  cleanup = null;
});

const SEP_1 = ["const alpha = 1;", "const beta = 2;", "const gamma = 3;"].join(
  "\n",
);

const SEP_2 = [
  "function helperOne() { return 1; }",
  "function helperTwo() { return 2; }",
  "function helperThree() { return 3; }",
].join("\n");

describe("diffTheme whole-line markers", () => {
  it("marks pure added lines and pure deleted chunks in unified diff without marking modified pairs", async () => {
    const parent = document.body.appendChild(document.createElement("div"));
    const view = new EditorView({
      state: EditorState.create({
        doc: `changed new\n${SEP_1}\npure added\n${SEP_2}\nend`,
        extensions: [
          unifiedMergeView({
            original: `changed old\n${SEP_1}\n${SEP_2}\npure removed\nend`,
            mergeControls: false,
            highlightChanges: true,
            gutter: false,
          }),
          UNIFIED_DIFF_THEME,
        ],
      }),
      parent,
    });
    cleanup = () => {
      view.destroy();
      parent.remove();
    };

    const wholeAdded = [
      ...parent.querySelectorAll<HTMLElement>(
        ".cm-changedLine.cm-diffWholeLine",
      ),
    ].map((line) => line.textContent);
    expect(wholeAdded).toEqual(["pure added"]);

    const partialAdded = [
      ...parent.querySelectorAll<HTMLElement>(
        ".cm-changedLine:not(.cm-diffWholeLine)",
      ),
    ].map((line) => line.textContent);
    expect(partialAdded).toEqual(["changed new"]);

    await vi.waitFor(() => {
      const deletedChunks = [
        ...parent.querySelectorAll<HTMLElement>(".cm-deletedChunk"),
      ].filter((chunk) => chunk.textContent && chunk.textContent.length > 0);
      expect(
        deletedChunks.map((chunk) => ({
          text: chunk.textContent,
          wholeLine: chunk.classList.contains("cm-diffWholeLine"),
        })),
      ).toEqual([
        { text: "changed old", wholeLine: false },
        { text: "pure removed", wholeLine: true },
      ]);
    });
  });

  it("marks pure removed and pure added lines on their respective sides in split diff", () => {
    const parent = document.body.appendChild(document.createElement("div"));
    const merge = new MergeView({
      a: {
        doc: `changed old\n${SEP_1}\npure removed\n${SEP_2}\nend`,
        extensions: [SPLIT_DIFF_THEME],
      },
      b: {
        doc: `changed new\n${SEP_1}\n${SEP_2}\npure added\nend`,
        extensions: [SPLIT_DIFF_THEME],
      },
      parent,
      gutter: false,
      highlightChanges: true,
    });
    cleanup = () => {
      merge.destroy();
      parent.remove();
    };

    expect(
      [
        ...merge.a.dom.querySelectorAll<HTMLElement>(
          ".cm-changedLine.cm-diffWholeLine",
        ),
      ].map((line) => line.textContent),
    ).toEqual(["pure removed"]);
    expect(
      [
        ...merge.a.dom.querySelectorAll<HTMLElement>(
          ".cm-changedLine:not(.cm-diffWholeLine)",
        ),
      ].map((line) => line.textContent),
    ).toEqual(["changed old"]);

    expect(
      [
        ...merge.b.dom.querySelectorAll<HTMLElement>(
          ".cm-changedLine.cm-diffWholeLine",
        ),
      ].map((line) => line.textContent),
    ).toEqual(["pure added"]);
    expect(
      [
        ...merge.b.dom.querySelectorAll<HTMLElement>(
          ".cm-changedLine:not(.cm-diffWholeLine)",
        ),
      ].map((line) => line.textContent),
    ).toEqual(["changed new"]);
  });

  it("updates cached deleted chunk syntax colors when switching from dark to light theme", () => {
    const parent = document.body.appendChild(document.createElement("div"));
    const themeCompartment = new Compartment();
    const view = new EditorView({
      state: EditorState.create({
        doc: 'const label = "after";',
        extensions: [
          javascript(),
          themeCompartment.of(
            createEditorThemeExtension(darkModernVariant.editor, "dark"),
          ),
          unifiedMergeView({
            original: 'const label = "before";',
            mergeControls: false,
            highlightChanges: true,
            gutter: false,
            syntaxHighlightDeletions: true,
          }),
          UNIFIED_DIFF_THEME,
        ],
      }),
      parent,
    });
    cleanup = () => {
      view.destroy();
      parent.remove();
    };

    const deletedKeywordBefore = [
      ...parent.querySelectorAll<HTMLElement>(".cm-deletedChunk span"),
    ].find((span) => span.textContent === "const");
    expect(deletedKeywordBefore?.className).toBeTruthy();

    view.dispatch({
      effects: themeCompartment.reconfigure(
        createEditorThemeExtension(lightModernVariant.editor, "light"),
      ),
    });

    const addedKeywordAfter = [
      ...parent.querySelectorAll<HTMLElement>(".cm-changedLine span"),
    ].find((span) => span.textContent === "const");
    const deletedKeywordAfter = [
      ...parent.querySelectorAll<HTMLElement>(".cm-deletedChunk span"),
    ].find((span) => span.textContent === "const");

    // 切到浅色主题后，已缓存删除块与正文行共享同一套语法高亮类，并通过 .cm-editor 变量切换为浅色配色。
    expect(deletedKeywordAfter?.className).toBe(addedKeywordAfter?.className);
    expect(
      getComputedStyle(view.dom).getPropertyValue("--cm-tok-keyword").trim(),
    ).toBe(lightModernVariant.editor.keyword);
    expect(
      getComputedStyle(view.dom).getPropertyValue("--cm-tok-variable").trim(),
    ).toBe(lightModernVariant.editor.variable);
  });

  it("centers the first change on initial open for both unified and split diffs", async () => {
    const prefix = Array.from(
      { length: 40 },
      (_, index) => `const line${index} = ${index};`,
    ).join("\n");
    const original = `${prefix}\nconst target = "old";\n${prefix}`;
    const modified = `${prefix}\nconst target = "new";\n${prefix}`;

    const unifiedParent = document.body.appendChild(
      document.createElement("div"),
    );
    const unifiedView = new EditorView({
      state: EditorState.create({
        doc: modified,
        extensions: [
          unifiedMergeView({
            original,
            mergeControls: false,
            highlightChanges: true,
            gutter: false,
          }),
          UNIFIED_DIFF_THEME,
        ],
      }),
      parent: unifiedParent,
    });
    const dispatchSpy = vi.spyOn(unifiedView, "dispatch");
    const cancelUnified = scrollUnifiedDiffToFirstChange(unifiedView);

    const splitParent = document.body.appendChild(
      document.createElement("div"),
    );
    const merge = new MergeView({
      a: { doc: original, extensions: [SPLIT_DIFF_THEME] },
      b: { doc: modified, extensions: [SPLIT_DIFF_THEME] },
      parent: splitParent,
      gutter: false,
      highlightChanges: true,
    });
    Object.defineProperties(merge.dom, {
      scrollHeight: { value: 1600, configurable: true },
      clientHeight: { value: 400, configurable: true },
    });
    vi.spyOn(merge.b, "lineBlockAt").mockReturnValue({
      from: 0,
      to: 0,
      top: 800,
      height: 20,
      bottom: 820,
      type: 0,
      widget: null,
      widgetLineBreaks: 0,
      length: 0,
    });
    const cancelSplit = scrollSplitDiffToFirstChange(merge);

    cleanup = () => {
      cancelUnified();
      cancelSplit();
      unifiedView.destroy();
      merge.destroy();
      unifiedParent.remove();
      splitParent.remove();
    };

    await vi.waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      const spec = dispatchSpy.mock.calls[0]?.[0];
      expect(
        Array.isArray(spec) ? false : Boolean(spec && "effects" in spec),
      ).toBe(true);
      expect(merge.dom.scrollTop).toBe(610);
    });
  });
});
