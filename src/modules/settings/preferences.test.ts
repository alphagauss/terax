/**
 * 本文件验证偏好 Store 通过共享存储引擎实现单次水合、零延迟乐观更新和未改字段引用稳定。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type EventPayload = {
  store: string;
  source?: "optimistic" | "commit" | "rollback" | "watcher";
  revision?: string;
  baseRevision?: string;
  txId?: number;
  clientOpId?: string;
  clientOpIds?: string[];
  mutations?: Array<
    | { kind: "set"; key: string; value: unknown }
    | { kind: "delete"; key: string }
  >;
};

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Set<(event: { payload: EventPayload }) => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (
      _event: string,
      listener: (event: { payload: EventPayload }) => void,
    ) => {
      mocks.listeners.add(listener);
      return () => {
        mocks.listeners.delete(listener);
      };
    },
  ),
}));

function emitStoreEvent(payload: EventPayload) {
  for (const listener of [...mocks.listeners]) {
    listener({ payload });
  }
}

describe("usePreferencesStore optimistic shared-store sync", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.listeners.clear();
    const events = new EventTarget();
    vi.stubGlobal("window", events);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hydrates with a single snapshot read and applies local/sibling changes immediately without breaking selector references", async () => {
    let resolveWrite: ((rev: string) => void) | undefined;
    let capturedOpId: string | undefined;

    mocks.invoke.mockImplementation(
      (command: string, args: Record<string, unknown>) => {
        if (command === "shared_store_snapshot") {
          return Promise.resolve({
            values: {
              theme: "dark",
              showHidden: false,
              shortcuts: { toggleSidebar: [] },
            },
            revision: "r1",
            pending: [],
          });
        }
        if (command === "shared_store_set") {
          capturedOpId = args.clientOpId as string;
          return new Promise<string>((resolve) => {
            resolveWrite = resolve;
          });
        }
        throw new Error(`unexpected command: ${command}`);
      },
    );

    const { usePreferencesStore } = await import("./preferences");
    const { setShowHidden, setTheme } = await import("./store");

    await usePreferencesStore.getState().init();
    expect(usePreferencesStore.getState().hydrated).toBe(true);
    expect(usePreferencesStore.getState().theme).toBe("dark");
    expect(usePreferencesStore.getState().showHidden).toBe(false);
    // 启动阶段只发一次快照请求，不再重复读盘。
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    const shortcutsBefore = usePreferencesStore.getState().shortcuts;
    const providerModelsBefore = usePreferencesStore.getState().providerModels;

    // 当前窗口修改偏好后同步更新 store，无需等待落盘。
    const savingTheme = setTheme("light");
    expect(usePreferencesStore.getState().theme).toBe("light");
    expect(usePreferencesStore.getState().shortcuts).toBe(shortcutsBefore);
    expect(usePreferencesStore.getState().providerModels).toBe(
      providerModelsBefore,
    );

    emitStoreEvent({
      store: "settings",
      source: "optimistic",
      txId: 1,
      clientOpId: capturedOpId,
      mutations: [{ kind: "set", key: "theme", value: "light" }],
    });
    emitStoreEvent({
      store: "settings",
      source: "commit",
      txId: 1,
      clientOpIds: capturedOpId ? [capturedOpId] : [],
      baseRevision: "r1",
      revision: "r2",
      mutations: [{ kind: "set", key: "theme", value: "light" }],
    });
    resolveWrite?.("r2");
    await savingTheme;

    mocks.invoke.mockClear();

    // 同进程兄弟窗口（如设置页 -> 主窗口）的乐观事件零 IPC 立即生效。
    emitStoreEvent({
      store: "settings",
      source: "optimistic",
      txId: 2,
      clientOpId: "settings-window:1",
      mutations: [{ kind: "set", key: "showHidden", value: true }],
    });
    expect(usePreferencesStore.getState().showHidden).toBe(true);
    expect(usePreferencesStore.getState().shortcuts).toBe(shortcutsBefore);
    expect(mocks.invoke).not.toHaveBeenCalled();

    // 回退本地写入失败场景：乐观值须自动恢复。
    mocks.invoke.mockRejectedValueOnce(new Error("write failed"));
    await expect(setShowHidden(false)).rejects.toThrow("write failed");
    expect(usePreferencesStore.getState().showHidden).toBe(true);
  });
});
