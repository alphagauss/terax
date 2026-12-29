/**
 * 本文件验证 Diff 视图的确定性视觉行几何映射不变量：
 * 分栏非对称增删与末尾换行边界、统一内联视口外删除块比例，以及折叠区间展开前后的映射一致性。
 */

// @vitest-environment happy-dom

import {
  Chunk,
  uncollapseUnchanged,
  unifiedMergeView,
} from "@codemirror/merge";
import { EditorState, Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  buildSplitOverviewMarkers,
  buildStateOverviewMarkers,
  buildVisualProjection,
  docLineToVisualRow,
} from "./diffGeometry";
import { GIT_DIFF_CONFIG } from "./gitDiffConfig";
import { getGitChangeRanges } from "./gitGutter";

function docOf(content: string): Text {
  return Text.of(content.split("\n"));
}

describe("buildSplitOverviewMarkers", () => {
  it("keeps asymmetric replacement lanes exact without swallowing following unchanged lines", () => {
    const linesA = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`);
    const linesB = [...linesA];
    // 将第 21..60 行（40 行）替换为 5 行新代码，对齐后总视觉行仍为 100 行。
    linesB.splice(20, 40, "new 1", "new 2", "new 3", "new 4", "new 5");

    const docA = docOf(linesA.join("\n"));
    const docB = docOf(linesB.join("\n"));
    const chunks = Chunk.build(docA, docB, GIT_DIFF_CONFIG);
    const markers = buildSplitOverviewMarkers(docA, docB, chunks);

    expect(markers).toEqual([
      { kind: "deleted", top: 20, height: 40 },
      { kind: "added", top: 20, height: 5 },
    ]);
  });

  it("strips unchanged trailing anchor line on end-of-file pure deletion and pure addition", () => {
    const full = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join(
      "\n",
    );
    const half = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join(
      "\n",
    );
    const docFull = docOf(full);
    const docHalf = docOf(half);

    const deletionMarkers = buildSplitOverviewMarkers(
      docFull,
      docHalf,
      Chunk.build(docFull, docHalf, GIT_DIFF_CONFIG),
    );
    expect(deletionMarkers).toEqual([{ kind: "deleted", top: 50, height: 50 }]);

    const additionMarkers = buildSplitOverviewMarkers(
      docHalf,
      docFull,
      Chunk.build(docHalf, docFull, GIT_DIFF_CONFIG),
    );
    expect(additionMarkers).toEqual([{ kind: "added", top: 50, height: 50 }]);
  });
});

describe("unified and collapsed visual projection", () => {
  it("computes exact off-viewport deletion proportions and separates replacement lanes vertically", () => {
    const baseLines = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`);
    const modLines = [...baseLines];
    // 在第 201 行处纯删除 30 行，在第 400 行处将 10 行替换为 2 行。
    modLines.splice(200, 30);
    modLines.splice(370, 10, "rep 1", "rep 2");

    const state = EditorState.create({
      doc: modLines.join("\n"),
      extensions: [
        unifiedMergeView({
          original: baseLines.join("\n"),
          diffConfig: GIT_DIFF_CONFIG,
          mergeControls: false,
          gutter: false,
        }),
      ],
    });

    // 500 行原文档：删 30 行（仍显示 30 行删除部件）+ 删 10 行换 2 行（10 行删除部件 + 2 行新代码）= 502 个视觉行。
    const projection = buildVisualProjection(state, () =>
      getGitChangeRanges(state),
    );
    expect(projection?.totalRows).toBe(502);

    const markers = buildStateOverviewMarkers(state, () =>
      getGitChangeRanges(state),
    );
    expect(markers).toHaveLength(3);
    expect(markers[0]).toMatchObject({ kind: "deleted" });
    expect(markers[0]?.top).toBeCloseTo((200 / 502) * 100, 4);
    expect(markers[0]?.height).toBeCloseTo((30 / 502) * 100, 4);

    // 替换块在统一视图中上方为 10 行纯红删除块，下方紧接 2 行纯绿新增块，不重叠也不污染后续未改动行。
    expect(markers[1]?.kind).toBe("deleted");
    expect(markers[1]?.top).toBeCloseTo((400 / 502) * 100, 4);
    expect(markers[1]?.height).toBeCloseTo((10 / 502) * 100, 4);
    expect(markers[2]?.kind).toBe("added");
    expect(markers[2]?.top).toBeCloseTo((410 / 502) * 100, 4);
    expect(markers[2]?.height).toBeCloseTo((2 / 502) * 100, 4);
  });

  it("compresses collapsed unchanged blocks to single visual rows and expands on uncollapse", () => {
    const baseLines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`);
    const modLines = [...baseLines];
    modLines[49] = "updated line 50";

    let state = EditorState.create({
      doc: modLines.join("\n"),
      extensions: [
        unifiedMergeView({
          original: baseLines.join("\n"),
          diffConfig: GIT_DIFF_CONFIG,
          mergeControls: false,
          gutter: false,
          collapseUnchanged: { margin: 3, minSize: 6 },
        }),
      ],
    });

    // 折叠态：1..46 折叠为第 1 行，47..49 为 3 行上下文，旧 50 为 1 行删除，新 50 为 1 行新增，51..53 为 3 行上下文，54..100 折叠为 1 行 -> 共 10 个视觉行。
    const collapsedProj = buildVisualProjection(state, () =>
      getGitChangeRanges(state),
    );
    if (!collapsedProj) throw new Error("expected collapsed projection");
    expect(collapsedProj.totalRows).toBe(10);
    expect(docLineToVisualRow(collapsedProj.segments, 10)).toBe(1);
    expect(docLineToVisualRow(collapsedProj.segments, 50)).toBe(6);
    expect(docLineToVisualRow(collapsedProj.segments, 90)).toBe(10);

    // 展开首段折叠块（位置 0）后，前 46 行恢复展开，总视觉行变为 10 - 1 + 46 = 55 行。
    state = state.update({ effects: uncollapseUnchanged.of(0) }).state;
    const expandedProj = buildVisualProjection(state, () =>
      getGitChangeRanges(state),
    );
    if (!expandedProj) throw new Error("expected expanded projection");
    expect(expandedProj.totalRows).toBe(55);
    expect(docLineToVisualRow(expandedProj.segments, 50)).toBe(51);
  });
});
