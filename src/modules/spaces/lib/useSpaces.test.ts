import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SPACE_ID } from "@/modules/workbench/types";

const writes = vi.hoisted(() => ({
  save: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
}));
vi.mock("@/modules/workspace-process", () => ({
  setWorkspaceValue: writes.save,
  deleteWorkspaceValue: writes.remove,
}));
vi.mock("@/modules/workspace", () => ({
  currentWorkspaceEnv: () => ({ kind: "local" }),
}));
vi.mock("@/lib/platform", () => ({ IS_WINDOWS: true }));
import {
  createDefaultSpace,
  findSpaceByRoot,
  normalizeSpaceRoot,
  useSpaces,
  withDefaultSpace,
} from "./useSpaces";

beforeEach(() => {
  useSpaces.setState({
    spaces: [createDefaultSpace()],
    activeId: DEFAULT_SPACE_ID,
    hydrated: true,
  });
  vi.clearAllMocks();
});

describe("Space directory metadata", () => {
  it("binds project spaces uniquely to canonical paths and preserves custom names", () => {
    const first = useSpaces.getState().create({ root: "C:\\work\\alpha\\" });
    expect(first).toMatchObject({
      root: "c:/work/alpha",
      name: "alpha",
    });
    useSpaces.getState().rename(first.id, "My project");
    const duplicate = useSpaces.getState().create({ root: "c:/WORK/ALPHA" });
    expect(duplicate.id).toBe(first.id);
    expect(useSpaces.getState().spaces).toHaveLength(2);
    expect(
      findSpaceByRoot(useSpaces.getState().spaces, "C:/work/alpha/"),
    ).toMatchObject({
      id: first.id,
      name: "My project",
      root: "c:/work/alpha",
    });
    expect(writes.save).toHaveBeenLastCalledWith(
      "spaces",
      useSpaces.getState().spaces,
    );
  });

  it("keeps Default first, unlocked with null root, and permanent while ordinary spaces can move and disappear", () => {
    const a = useSpaces.getState().create({ root: "/work/a" });
    const b = useSpaces.getState().create({ root: "/work/b" });
    useSpaces.getState().reorder([b.id, DEFAULT_SPACE_ID, a.id]);
    useSpaces.getState().rename(DEFAULT_SPACE_ID, "Changed");
    useSpaces.getState().remove(DEFAULT_SPACE_ID);
    expect(useSpaces.getState().spaces.map((space) => space.id)).toEqual([
      DEFAULT_SPACE_ID,
      b.id,
      a.id,
    ]);
    expect(useSpaces.getState().spaces[0]).toMatchObject({
      name: "Default",
      root: null,
    });
    expect(writes.remove).not.toHaveBeenCalled();
    useSpaces.getState().remove(b.id);
    expect(useSpaces.getState().spaces.map((space) => space.id)).toEqual([
      DEFAULT_SPACE_ID,
      a.id,
    ]);
    expect(
      withDefaultSpace([{ ...createDefaultSpace(), root: "/stale" }])[0].root,
    ).toBeNull();
  });

  it.each([
    ["/", "/"],
    ["C:\\", "c:/"],
    ["/work///", "/work"],
    ["//server/share/", "//server/share"],
  ])("normalizes %s without destroying filesystem roots", (input, expected) => {
    expect(normalizeSpaceRoot(input)).toBe(expected);
  });
});
