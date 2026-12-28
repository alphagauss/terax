/** Space 元数据管理默认跟随与项目绝对路径绑定；终端跟随目录不写入持久化根。 */
import { create } from "zustand";
import { pathBasename, normalizePathForIdentity } from "@/lib/utils";
import { documentPathIdentity } from "@/lib/pathIdentity";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { DEFAULT_SPACE_ID } from "@/modules/workbench/types";
import {
  deleteSpaceData,
  newSpaceId,
  type SpaceMeta,
  saveActiveId,
  saveSpacesList,
} from "./store";

type CreateInput = {
  root: string;
  name?: string;
};

/** 保留文件系统根的分隔符，消除目录末尾分隔符引起的重复切换。 */
export function normalizeSpaceRoot(path: string): string {
  const normalized = normalizePathForIdentity(path);
  return (
    normalized.replace(/\/+$/, "") +
    (/^(?:\/|[a-z]:\/)$/i.test(normalized) ? "/" : "")
  );
}

/** 返回项目 Space 绑定的绝对路径；Default 固定解锁返回 null。 */
export function projectSpaceRoot(
  space: Pick<SpaceMeta, "id" | "root"> | undefined,
): string | null {
  return space && space.id !== DEFAULT_SPACE_ID ? space.root : null;
}

/** 创建绑定规范绝对路径的项目 Space 元数据。 */
export function createProjectSpace(root: string, name?: string): SpaceMeta {
  const normalized = normalizeSpaceRoot(root);
  const now = Date.now();
  return {
    id: newSpaceId(),
    name: name ?? pathBasename(normalized),
    root: normalized,
    createdAt: now,
    updatedAt: now,
  };
}

/** 按当前环境路径语义查找已绑定该绝对路径的项目 Space。 */
export function findSpaceByRoot(
  spaces: readonly SpaceMeta[],
  root: string,
  workspace = currentWorkspaceEnv(),
): SpaceMeta | null {
  const identity = documentPathIdentity(workspace, normalizeSpaceRoot(root));
  return (
    spaces.find((space) => {
      const boundRoot = projectSpaceRoot(space);
      return (
        boundRoot !== null &&
        documentPathIdentity(workspace, normalizeSpaceRoot(boundRoot)) ===
          identity
      );
    }) ?? null
  );
}

/** Default 固定解锁跟随，不绑定项目根目录。 */
export function createDefaultSpace(): SpaceMeta {
  return {
    id: DEFAULT_SPACE_ID,
    name: "Default",
    root: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export function withDefaultSpace(spaces: SpaceMeta[]): SpaceMeta[] {
  const current = spaces.find((space) => space.id === DEFAULT_SPACE_ID);
  const defaultSpace = current
    ? current.root === null
      ? current
      : { ...current, root: null }
    : createDefaultSpace();
  return [
    defaultSpace,
    ...spaces.filter((space) => space.id !== DEFAULT_SPACE_ID),
  ];
}

type State = {
  spaces: SpaceMeta[];
  activeId: string | null;
  hydrated: boolean;
  hydrate: (spaces: SpaceMeta[], activeId: string | null) => void;
  create: (input: CreateInput) => SpaceMeta;
  rename: (id: string, name: string) => void;
  setColor: (id: string, color: number | undefined) => void;
  reorder: (orderedIds: string[]) => void;
  remove: (id: string) => string | null;
  setActive: (id: string) => void;
};

export const useSpaces = create<State>((set, get) => ({
  spaces: [],
  activeId: null,
  hydrated: false,
  hydrate: (spaces, activeId) => {
    set({ spaces: withDefaultSpace(spaces), activeId, hydrated: true });
  },

  create: (input) => {
    const normalizedRoot = normalizeSpaceRoot(input.root);
    const existing = findSpaceByRoot(get().spaces, normalizedRoot);
    if (existing) return existing;
    const meta = createProjectSpace(normalizedRoot, input.name);
    const spaces = [...get().spaces, meta];
    set({ spaces });
    void saveSpacesList(spaces);
    return meta;
  },

  rename: (id, name) => {
    if (id === DEFAULT_SPACE_ID) return;
    const spaces = get().spaces.map((s) =>
      s.id === id ? { ...s, name, updatedAt: Date.now() } : s,
    );
    set({ spaces });
    void saveSpacesList(spaces);
  },

  setColor: (id, color) => {
    const spaces = get().spaces.map((s) =>
      s.id === id ? { ...s, color, updatedAt: Date.now() } : s,
    );
    set({ spaces });
    void saveSpacesList(spaces);
  },

  reorder: (orderedIds) => {
    const byId = new Map(get().spaces.map((s) => [s.id, s]));
    const next: SpaceMeta[] = [];
    for (const id of orderedIds) {
      const s = byId.get(id);
      if (s && !next.includes(s)) next.push(s);
    }
    for (const s of get().spaces) {
      if (!next.includes(s)) next.push(s);
    }
    if (next.length !== get().spaces.length) return;
    const ordered = withDefaultSpace(next);
    set({ spaces: ordered });
    void saveSpacesList(ordered);
  },

  remove: (id) => {
    const prev = get();
    if (id === DEFAULT_SPACE_ID) return prev.activeId;
    const spaces = prev.spaces.filter((s) => s.id !== id);
    let activeId = prev.activeId;
    if (activeId === id) activeId = spaces[0]?.id ?? null;
    set({ spaces, activeId });
    void saveSpacesList(spaces);
    void deleteSpaceData(id);
    if (activeId !== prev.activeId) void saveActiveId(activeId);
    return activeId;
  },

  setActive: (id) => {
    if (get().activeId === id) return;
    set({ activeId: id });
    void saveActiveId(id);
  },
}));
