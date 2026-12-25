import { describe, expect, it } from "vitest";
import type { GitLogEntry } from "@/modules/ai/lib/native";
import { LANE_COLORS, REF_ROLE_COLORS, laneColor, layoutGraph } from "./graph";

function commit(sha: string, parents: string[]): GitLogEntry {
  return { sha, parents, refs: [] } as unknown as GitLogEntry;
}

describe("laneColor", () => {
  it("cycles through the palette by lane index", () => {
    expect(laneColor(0)).toBe(LANE_COLORS[0]);
    expect(laneColor(1)).toBe(LANE_COLORS[1]);
    expect(laneColor(LANE_COLORS.length)).toBe(LANE_COLORS[0]);
  });
});

describe("layoutGraph", () => {
  it("returns nothing for an empty log", () => {
    const { rows, state } = layoutGraph([]);
    expect(rows).toEqual([]);
    expect(state.lanes).toEqual([]);
  });

  it("keeps a linear history in a single lane", () => {
    const { rows } = layoutGraph([
      commit("c", ["b"]),
      commit("b", ["a"]),
      commit("a", []),
    ]);
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(rows.every((r) => r.laneCount === 1)).toBe(true);
  });

  it("colors each node by its lane", () => {
    const { rows } = layoutGraph([
      commit("E", ["D"]),
      commit("D", ["C", "B"]),
      commit("C", ["A"]),
      commit("B", ["A"]),
      commit("A", []),
    ]);
    for (const row of rows) {
      expect(row.nodeColor).toBe(laneColor(row.lane));
    }
  });

  it("inherits an upstream reference color through its ancestor lane", () => {
    const upstream = REF_ROLE_COLORS.upstream;
    const { rows } = layoutGraph([
      {
        ...commit("C", ["B"]),
        refs: [{ label: "origin/main", kind: "remote", role: "upstream" }],
      },
      commit("B", ["A"]),
      commit("A", []),
    ]);

    expect(rows.map((row) => row.nodeColor)).toEqual([
      upstream,
      upstream,
      upstream,
    ]);
    expect(rows[0]?.bottomEdges).toContainEqual({
      kind: "straight",
      lane: 0,
      color: upstream,
    });
  });

  it("uses the head color when a commit has head and upstream refs", () => {
    const { rows } = layoutGraph([
      {
        ...commit("C", ["B"]),
        refs: [
          { label: "main", kind: "local", role: "head" },
          { label: "origin/main", kind: "remote", role: "upstream" },
        ],
      },
      commit("B", []),
    ]);

    expect(rows.map((row) => row.nodeColor)).toEqual([
      REF_ROLE_COLORS.head,
      REF_ROLE_COLORS.head,
    ]);
  });

  it("switches to base color at the base commit and its ancestors in linear history", () => {
    const { rows } = layoutGraph([
      {
        ...commit("D", ["C"]),
        refs: [{ label: "upgrade/dsh-0.3", kind: "local", role: "head" }],
      },
      commit("C", ["B"]),
      {
        ...commit("B", ["A"]),
        refs: [{ label: "origin/main", kind: "remote", role: "base" }],
      },
      commit("A", []),
    ]);

    expect(rows.map((row) => row.nodeColor)).toEqual([
      REF_ROLE_COLORS.head,
      REF_ROLE_COLORS.head,
      REF_ROLE_COLORS.base,
      REF_ROLE_COLORS.base,
    ]);
    expect(rows[2]?.topEdges).toContainEqual({
      kind: "straight",
      lane: 0,
      color: REF_ROLE_COLORS.head,
    });
    expect(rows[2]?.bottomEdges).toContainEqual({
      kind: "straight",
      lane: 0,
      color: REF_ROLE_COLORS.base,
    });
  });

  it("switches the merge-base and ancestors to base color when head and base diverge", () => {
    const log: GitLogEntry[] = [
      {
        ...commit("F", ["M"]),
        refs: [{ label: "upgrade/dsh-0.3", kind: "local", role: "head" }],
      },
      {
        ...commit("B", ["M"]),
        refs: [{ label: "origin/main", kind: "remote", role: "base" }],
      },
      commit("M", ["A"]),
      commit("A", []),
    ];

    const whole = layoutGraph(log).rows;
    expect(whole.map((row) => row.nodeColor)).toEqual([
      REF_ROLE_COLORS.head,
      REF_ROLE_COLORS.base,
      REF_ROLE_COLORS.base,
      REF_ROLE_COLORS.base,
    ]);

    // 跨分页拼接仍保留基准主分支血统与汇合变色。
    const page1 = layoutGraph(log.slice(0, 2));
    const page2 = layoutGraph(log.slice(2), page1.state);
    expect([...page1.rows, ...page2.rows].map((row) => row.nodeColor)).toEqual(
      whole.map((row) => row.nodeColor),
    );
  });

  it("keeps head node blue while coloring ancestors with base when head and base share a commit", () => {
    const { rows } = layoutGraph([
      {
        ...commit("B", ["A"]),
        refs: [
          { label: "feat", kind: "local", role: "head" },
          { label: "origin/main", kind: "remote", role: "base" },
        ],
      },
      commit("A", []),
    ]);

    expect(rows.map((row) => row.nodeColor)).toEqual([
      REF_ROLE_COLORS.head,
      REF_ROLE_COLORS.base,
    ]);
    expect(rows[0]?.bottomEdges).toContainEqual({
      kind: "straight",
      lane: 0,
      color: REF_ROLE_COLORS.base,
    });
  });

  it("does not let tags override the active branch or base lane color", () => {
    const { rows } = layoutGraph([
      {
        ...commit("C", ["B"]),
        refs: [{ label: "origin/main", kind: "remote", role: "base" }],
      },
      {
        ...commit("B", ["A"]),
        refs: [{ label: "v1.0.0", kind: "tag", role: "tag" }],
      },
      commit("A", []),
    ]);

    expect(rows.map((row) => row.nodeColor)).toEqual([
      REF_ROLE_COLORS.base,
      REF_ROLE_COLORS.base,
      REF_ROLE_COLORS.base,
    ]);
  });

  it("keeps a merge's secondary-parent edge aligned with its target lane", () => {
    const { rows } = layoutGraph([
      {
        ...commit("D", ["C", "B"]),
        refs: [{ label: "origin/main", kind: "remote", role: "upstream" }],
      },
      commit("C", ["A"]),
      commit("B", ["A"]),
      commit("A", []),
    ]);

    expect(rows[0]?.bottomEdges).toContainEqual({
      kind: "branch",
      fromLane: 0,
      toLane: 1,
      color: laneColor(1),
    });
  });

  it("assigns a second lane to a diverging branch", () => {
    const { rows } = layoutGraph([
      commit("E", ["D"]),
      commit("D", ["C", "B"]),
      commit("C", ["A"]),
      commit("B", ["A"]),
      commit("A", []),
    ]);
    expect(rows.map((r) => `${r.sha}:${r.lane}`)).toEqual([
      "E:0",
      "D:0",
      "C:0",
      "B:1",
      "A:0",
    ]);
    expect(rows.map((r) => r.laneCount)).toEqual([1, 2, 2, 2, 2]);
  });

  it("emits a branch edge when a merge commit fans out a parent", () => {
    const { rows } = layoutGraph([
      commit("D", ["C", "B"]),
      commit("C", ["A"]),
      commit("B", ["A"]),
      commit("A", []),
    ]);
    const mergeRow = rows.find((r) => r.sha === "D");
    expect(mergeRow?.bottomEdges).toContainEqual(
      expect.objectContaining({ kind: "branch", fromLane: 0, toLane: 1 }),
    );
  });

  it("emits a merge edge when two lanes collapse into one commit", () => {
    const { rows } = layoutGraph([
      commit("D", ["C", "B"]),
      commit("C", ["A"]),
      commit("B", ["A"]),
      commit("A", []),
    ]);
    const rootRow = rows.find((r) => r.sha === "A");
    expect(rootRow?.topEdges).toContainEqual(
      expect.objectContaining({ kind: "merge", toLane: 0 }),
    );
  });

  it("keeps lane indices stable across pagination", () => {
    const log = [
      commit("E", ["D"]),
      commit("D", ["C", "B"]),
      commit("C", ["A"]),
      commit("B", ["A"]),
      commit("A", []),
    ];
    const whole = layoutGraph(log).rows.map((r) => `${r.sha}:${r.lane}`);

    for (let split = 1; split < log.length; split++) {
      const page1 = layoutGraph(log.slice(0, split));
      const page2 = layoutGraph(log.slice(split), page1.state);
      const paged = [...page1.rows, ...page2.rows].map(
        (r) => `${r.sha}:${r.lane}`,
      );
      expect(paged).toEqual(whole);
    }
  });
});
