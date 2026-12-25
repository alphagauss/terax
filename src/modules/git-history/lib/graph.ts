// Lane-based graph layout for a linear git log.
//
// Input: commits ordered newest-first, each with parent SHAs.
// Output: per-row layout the SVG rail can render directly.
//
// Algorithm: maintain `lanes` — an array of "expected next commits" per lane.
// For each commit top-to-bottom:
//   1. Find lanes that expect this commit (one or more — merges target the
//      leftmost; the others collapse into it).
//   2. If none, allocate the leftmost free slot.
//   3. Replace the commit's lane with its first parent, allocate lanes for
//      additional parents (reusing a lane that already expects them when
//      possible — keeps history visually consistent).
//
// 无引用的轨道按槽位稳定配色；分支和远端引用会将颜色传给其父提交。

import type { GitLogEntry } from "@/modules/ai/lib/native";

export type LaneColor = string;

export const LANE_COLORS: LaneColor[] = [
  "#60a5fa", // blue-400
  "#c084fc", // purple-400
  "#34d399", // emerald-400
  "#fbbf24", // amber-400
  "#f472b6", // pink-400
  "#22d3ee", // cyan-400
  "#fb923c", // orange-400
  "#a3e635", // lime-400
];

export function laneColor(index: number): LaneColor {
  return LANE_COLORS[index % LANE_COLORS.length];
}

export const REF_ROLE_COLORS = {
  head: "#3b82f6",
  upstream: "#8b5cf6",
  base: "#f97316",
  tag: "#f59e0b",
} as const;

function hasRole(
  commit: GitLogEntry,
  role: GitLogEntry["refs"][number]["role"],
): boolean {
  return commit.refs.some((ref) => ref.role === role);
}

/** 分支角色决定节点自身配色；仅分支语义参与轨道染色，避免标签覆盖主干分色。 */
function branchNodeColor(commit: GitLogEntry): LaneColor | undefined {
  for (const role of ["head", "upstream", "base"] as const) {
    if (hasRole(commit, role)) return REF_ROLE_COLORS[role];
  }
  return undefined;
}

export type GraphEdge =
  // straight passthrough or first-parent vertical
  | { kind: "straight"; lane: number; color: LaneColor }
  // merge: another lane joins into this commit (top → node)
  | { kind: "merge"; fromLane: number; toLane: number; color: LaneColor }
  // branch: this commit fans out a new lane (node → bottom)
  | { kind: "branch"; fromLane: number; toLane: number; color: LaneColor };

export type GraphRow = {
  sha: string;
  lane: number;
  nodeColor: LaneColor;
  laneCount: number;
  // edges drawn in the *top half* of this row (incoming from row above)
  topEdges: GraphEdge[];
  // edges drawn in the *bottom half* (outgoing to row below)
  bottomEdges: GraphEdge[];
};

export type GraphState = {
  // `lanes[i]` = SHA the next row at lane i is expected to emit (or null).
  lanes: (string | null)[];
  // `laneColors[i]` 是该轨道下一个提交继承的颜色。
  laneColors: (LaneColor | null)[];
  // `laneIsBase[i]` 标记该轨道是否属于基准主分支血统，用于在分叉汇合后切回基准色。
  laneIsBase: boolean[];
};

export const EMPTY_GRAPH_STATE: GraphState = {
  lanes: [],
  laneColors: [],
  laneIsBase: [],
};

function trimTrailing(lanes: (string | null)[]): (string | null)[] {
  let end = lanes.length;
  while (end > 0 && lanes[end - 1] === null) end--;
  return end === lanes.length ? lanes : lanes.slice(0, end);
}

function firstFreeSlot(lanes: (string | null)[]): number {
  for (let i = 0; i < lanes.length; i++) {
    if (lanes[i] === null) return i;
  }
  return lanes.length;
}

/**
 * Compute graph rows. Pass the previous tail state when appending a new page
 * so lane indices stay stable across pagination.
 */
export function layoutGraph(
  commits: readonly GitLogEntry[],
  previous: GraphState = EMPTY_GRAPH_STATE,
): { rows: GraphRow[]; state: GraphState } {
  const lanes: (string | null)[] = previous.lanes.slice();
  const laneColors: (LaneColor | null)[] = previous.laneColors.slice();
  const laneIsBase: boolean[] = previous.laneIsBase.slice();
  const rows: GraphRow[] = [];

  while (laneColors.length < lanes.length) laneColors.push(null);
  while (laneIsBase.length < lanes.length) laneIsBase.push(false);
  const colorAt = (lane: number): LaneColor =>
    laneColors[lane] ?? laneColor(lane);

  for (const commit of commits) {
    // Lanes currently expecting this commit.
    const claiming: number[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] === commit.sha) claiming.push(i);
    }

    let lane: number;
    if (claiming.length > 0) {
      lane = claiming[0];
    } else {
      lane = firstFreeSlot(lanes);
      if (lane === lanes.length) {
        lanes.push(null);
        laneColors.push(null);
        laneIsBase.push(false);
      }
    }

    const lanesBefore = lanes.slice();
    const colorsBefore = laneColors.slice();
    const baseBefore = laneIsBase.slice();
    const inheritedColor = colorsBefore[lane] ?? laneColor(lane);
    const hasBaseRef = hasRole(commit, "base");
    const claimedBase = claiming.some((idx) => baseBefore[idx]);
    const isBaseLineage = hasBaseRef || claimedBase;
    const explicitColor = branchNodeColor(commit);
    // 分叉后的基准轨道汇入共同祖先时，共同祖先及以下切换为基准色；若节点本身是 HEAD，节点保留蓝色而向下沿用基准色。
    const nodeColor =
      explicitColor ?? (isBaseLineage ? REF_ROLE_COLORS.base : inheritedColor);
    const outgoingColor = isBaseLineage ? REF_ROLE_COLORS.base : nodeColor;
    const topEdges: GraphEdge[] = [];

    // Passthrough lanes (top half): every lane that had a value and is not
    // collapsing into this commit just continues straight down to mid.
    for (let i = 0; i < lanesBefore.length; i++) {
      const v = lanesBefore[i];
      if (v === null) continue;
      if (v === commit.sha && i !== lane) {
        // This lane is merging into the commit at `lane`.
        topEdges.push({
          kind: "merge",
          fromLane: i,
          toLane: lane,
          color: colorsBefore[i] ?? laneColor(i),
        });
      } else if (i === lane && v === commit.sha) {
        // Vertical into node, same lane.
        topEdges.push({ kind: "straight", lane: i, color: inheritedColor });
      } else {
        // Unrelated lane passing through.
        topEdges.push({
          kind: "straight",
          lane: i,
          color: colorsBefore[i] ?? laneColor(i),
        });
      }
    }

    // Special case: no claiming lane — this is a fresh tip. Reserve our lane
    // visually (no incoming top edge for this lane).

    // Collapse all claiming lanes (they're consumed by this row).
    for (const idx of claiming) {
      lanes[idx] = null;
      laneColors[idx] = null;
      laneIsBase[idx] = false;
    }
    if (claiming.length === 0) {
      // Reserve the freshly allocated lane temporarily.
      lanes[lane] = null;
      laneColors[lane] = null;
      laneIsBase[lane] = false;
    }

    // Place parents.
    const parents = commit.parents;
    const bottomEdges: GraphEdge[] = [];
    if (parents.length > 0) {
      // First parent stays in commit's lane.
      lanes[lane] = parents[0];
      laneColors[lane] = outgoingColor;
      laneIsBase[lane] = isBaseLineage;

      // Additional parents → reuse existing lane or allocate new.
      for (let p = 1; p < parents.length; p++) {
        const parentSha = parents[p];
        let parentLane = lanes.indexOf(parentSha);
        if (parentLane === -1) {
          parentLane = firstFreeSlot(lanes);
          if (parentLane === lanes.length) {
            lanes.push(null);
            laneColors.push(null);
            laneIsBase.push(false);
          }
          lanes[parentLane] = parentSha;
          laneColors[parentLane] = laneColor(parentLane);
          laneIsBase[parentLane] = false;
        }
        if (parentLane !== lane) {
          bottomEdges.push({
            kind: "branch",
            fromLane: lane,
            toLane: parentLane,
            color: laneColors[parentLane] ?? laneColor(parentLane),
          });
        }
      }
    }

    // Outgoing passthroughs: every active lane in the after-state draws to
    // bottom from its position. Skip the branch lanes we already recorded.
    const branchTargets = new Set(
      bottomEdges
        .filter(
          (e): e is Extract<GraphEdge, { kind: "branch" }> =>
            e.kind === "branch",
        )
        .map((e) => e.toLane),
    );
    for (let i = 0; i < lanes.length; i++) {
      const v = lanes[i];
      if (v === null) continue;
      if (branchTargets.has(i)) continue;
      // First parent extension on commit's own lane, or unrelated passthrough.
      bottomEdges.push({ kind: "straight", lane: i, color: colorAt(i) });
    }

    const trimmed = trimTrailing(lanes);
    if (trimmed.length !== lanes.length) {
      lanes.length = trimmed.length;
      laneColors.length = trimmed.length;
      laneIsBase.length = trimmed.length;
    }

    const widestLane = Math.max(lanesBefore.length, lanes.length, lane + 1);

    rows.push({
      sha: commit.sha,
      lane,
      nodeColor,
      laneCount: widestLane,
      topEdges,
      bottomEdges,
    });
  }

  return {
    rows,
    state: {
      lanes: lanes.slice(),
      laneColors: laneColors.slice(),
      laneIsBase: laneIsBase.slice(),
    },
  };
}
