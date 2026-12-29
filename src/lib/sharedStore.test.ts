/**
 * 本文件测试跨进程共享存储引擎的乐观更新、同进程同步、修订去重、失败回滚与关闭前写入屏障。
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
  unlisten: vi.fn(),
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
        mocks.unlisten();
      };
    },
  ),
}));

import {
  deleteSharedStoreKey,
  flushSharedStoreWrites,
  mutateSharedStore,
  onSharedStoreChange,
  readSharedStore,
  setSharedStoreKey,
} from "./sharedStore";

function emitStoreEvent(payload: EventPayload) {
  for (const listener of [...mocks.listeners]) {
    listener({ payload });
  }
}

describe("shared store sync engine", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listeners.clear();
    const events = new EventTarget();
    vi.stubGlobal("window", events);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reloads once after subscribing and shares one native listener across subscribers", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "shared_store_snapshot") {
        return { values: { theme: "dark" }, revision: "r1", pending: [] };
      }
      throw new Error(`unexpected command: ${command}`);
    });

    const first = vi.fn();
    const second = vi.fn();
    const [disposeFirst, disposeSecond] = await Promise.all([
      onSharedStoreChange("settings", first),
      onSharedStoreChange("settings", second),
    ]);

    expect(first).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenLastCalledWith({ theme: "dark" });
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenLastCalledWith({ theme: "dark" });
    expect(mocks.listeners.size).toBe(1);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(await readSharedStore("settings")).toEqual({ theme: "dark" });
    // 已订阅时 readSharedStore 直接命中内存视图，不额外发 IPC。
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    disposeFirst();
    expect(mocks.unlisten).not.toHaveBeenCalled();
    disposeSecond();
    expect(mocks.unlisten).toHaveBeenCalledOnce();
  });

  it("applies local write synchronously and suppresses optimistic/commit/watcher echoes", async () => {
    let resolveWrite: ((rev: string) => void) | undefined;
    let capturedClientOpId: string | undefined;

    mocks.invoke.mockImplementation(
      (command: string, args: Record<string, unknown>) => {
        if (command === "shared_store_snapshot") {
          return Promise.resolve({
            values: { theme: "dark" },
            revision: "r1",
            pending: [],
          });
        }
        if (command === "shared_store_set") {
          capturedClientOpId = args.clientOpId as string;
          return new Promise<string>((resolve) => {
            resolveWrite = resolve;
          });
        }
        throw new Error(`unexpected command: ${command}`);
      },
    );

    const callback = vi.fn();
    const dispose = await onSharedStoreChange("settings", callback);
    callback.mockClear();
    mocks.invoke.mockClear();

    const writePromise = setSharedStoreKey("settings", "theme", "light");

    // 写入发起的同一同步帧内即更新内存并通知订阅者。
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenLastCalledWith({ theme: "light" });
    expect(await readSharedStore("settings")).toEqual({ theme: "light" });
    expect(capturedClientOpId).toBeTruthy();
    const opId = capturedClientOpId ?? "";

    // Rust 回传本窗口乐观事件、快速路径提交事件、以及相同 revision 的 watcher 事件均不再重复触发。
    emitStoreEvent({
      store: "settings",
      source: "optimistic",
      txId: 1,
      clientOpId: opId,
      mutations: [{ kind: "set", key: "theme", value: "light" }],
    });
    emitStoreEvent({
      store: "settings",
      source: "commit",
      txId: 1,
      clientOpIds: [opId],
      baseRevision: "r1",
      revision: "r2",
      mutations: [{ kind: "set", key: "theme", value: "light" }],
    });
    emitStoreEvent({
      store: "settings",
      source: "watcher",
      revision: "r2",
    });
    resolveWrite?.("r2");
    await writePromise;

    expect(callback).toHaveBeenCalledTimes(1);
    // 全程仅发起了一次 shared_store_set，零次额外 snapshot/revision 回读。
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("updates sibling webview immediately on optimistic event without reading disk", async () => {
    mocks.invoke.mockResolvedValue({
      values: { theme: "dark", zoomLevel: 1 },
      revision: "r1",
      pending: [],
    });

    const callback = vi.fn();
    const dispose = await onSharedStoreChange("settings", callback);
    callback.mockClear();
    mocks.invoke.mockClear();

    emitStoreEvent({
      store: "settings",
      source: "optimistic",
      txId: 7,
      clientOpId: "other-window:1",
      mutations: [{ kind: "set", key: "theme", value: "light" }],
    });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenLastCalledWith({ theme: "light", zoomLevel: 1 });
    expect(mocks.invoke).not.toHaveBeenCalled();

    emitStoreEvent({
      store: "settings",
      source: "commit",
      txId: 7,
      baseRevision: "r1",
      revision: "r2",
      mutations: [{ kind: "set", key: "theme", value: "light" }],
    });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).not.toHaveBeenCalled();
    dispose();
  });

  it("reloads authoritative snapshot when commit baseRevision diverges while keeping newer pending txs", async () => {
    let snapshotCalls = 0;
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "shared_store_snapshot") {
        snapshotCalls += 1;
        if (snapshotCalls === 1) {
          return {
            values: { theme: "dark", language: "en" },
            revision: "r1",
            pending: [],
          };
        }
        return {
          values: { theme: "light", language: "zh-CN" },
          revision: "r3",
          pending: [],
        };
      }
      throw new Error(`unexpected command: ${command}`);
    });

    const callback = vi.fn();
    const dispose = await onSharedStoreChange("settings", callback);
    callback.mockClear();

    emitStoreEvent({
      store: "settings",
      source: "optimistic",
      txId: 1,
      mutations: [{ kind: "set", key: "theme", value: "light" }],
    });
    emitStoreEvent({
      store: "settings",
      source: "optimistic",
      txId: 2,
      mutations: [{ kind: "set", key: "zoomLevel", value: 1.2 }],
    });
    expect(callback).toHaveBeenLastCalledWith({
      theme: "light",
      language: "en",
      zoomLevel: 1.2,
    });

    // baseRevision=r2 != r1 说明另一个进程先提交了 language=zh-CN，须重同步并保留 txId=2 乐观叠加。
    emitStoreEvent({
      store: "settings",
      source: "commit",
      txId: 1,
      baseRevision: "r2",
      revision: "r3",
      mutations: [{ kind: "set", key: "theme", value: "light" }],
    });

    await vi.waitFor(() => {
      expect(callback).toHaveBeenLastCalledWith({
        theme: "light",
        language: "zh-CN",
        zoomLevel: 1.2,
      });
    });
    dispose();
  });

  it("reverts local optimistic state on write rejection and backend rollback", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "shared_store_snapshot") {
        return { values: { theme: "dark" }, revision: "r1", pending: [] };
      }
      if (command === "shared_store_set") {
        throw new Error("disk full");
      }
      throw new Error(`unexpected command: ${command}`);
    });

    const callback = vi.fn();
    const dispose = await onSharedStoreChange("settings", callback);
    callback.mockClear();

    await expect(
      setSharedStoreKey("settings", "theme", "light"),
    ).rejects.toThrow("disk full");

    expect(callback).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenNthCalledWith(1, { theme: "light" });
    expect(callback).toHaveBeenNthCalledWith(2, { theme: "dark" });

    // 兄弟窗口收到 rollback 时同样回退到磁盘快照。
    callback.mockClear();
    emitStoreEvent({
      store: "settings",
      source: "optimistic",
      txId: 3,
      mutations: [{ kind: "set", key: "theme", value: "light" }],
    });
    expect(callback).toHaveBeenLastCalledWith({ theme: "light" });

    emitStoreEvent({
      store: "settings",
      source: "rollback",
      txId: 3,
    });
    await vi.waitFor(() => {
      expect(callback).toHaveBeenLastCalledWith({ theme: "dark" });
    });
    dispose();
  });

  it("defers backend-validated keys until Rust optimistic broadcast", async () => {
    let resolveWrite: ((rev: string) => void) | undefined;
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "shared_store_snapshot") {
        return Promise.resolve({ values: {}, revision: "r1", pending: [] });
      }
      if (command === "shared_store_set") {
        return new Promise<string>((resolve) => {
          resolveWrite = resolve;
        });
      }
      throw new Error(`unexpected command: ${command}`);
    });

    const callback = vi.fn();
    const dispose = await onSharedStoreChange("settings", callback);
    callback.mockClear();

    const saving = setSharedStoreKey(
      "settings",
      "network.proxyUrl",
      "http://user:pass@127.0.0.1:8080",
    );
    // 未经 Rust 校验前不应先闪到界面。
    expect(callback).not.toHaveBeenCalled();

    resolveWrite?.("r1");
    await saving;
    dispose();
  });

  it("coalesces rapid watcher events and reloads immediately when revision changes", async () => {
    let revision = "r1";
    let theme = "dark";
    let releaseSecondRead: (() => void) | undefined;
    let snapshotReads = 0;

    mocks.invoke.mockImplementation((command: string) => {
      if (command === "shared_store_snapshot") {
        snapshotReads += 1;
        if (snapshotReads === 2) {
          return new Promise((resolve) => {
            releaseSecondRead = () =>
              resolve({ values: { theme }, revision, pending: [] });
          });
        }
        return Promise.resolve({ values: { theme }, revision, pending: [] });
      }
      throw new Error(`unexpected command: ${command}`);
    });

    const callback = vi.fn();
    const dispose = await onSharedStoreChange("settings", callback);
    callback.mockClear();

    // 相同 revision 直接忽略。
    emitStoreEvent({ store: "settings", source: "watcher", revision: "r1" });
    expect(snapshotReads).toBe(1);

    // 跨进程新 revision 立即触发加载，并在加载期间合并后续 watcher 事件。
    revision = "r2";
    theme = "light";
    emitStoreEvent({ store: "settings", source: "watcher", revision: "r2" });
    expect(snapshotReads).toBe(2);

    revision = "r3";
    theme = "system";
    emitStoreEvent({ store: "settings", source: "watcher", revision: "r3" });
    releaseSecondRead?.();

    await vi.waitFor(() => {
      expect(callback).toHaveBeenLastCalledWith({ theme: "system" });
    });
    expect(snapshotReads).toBe(3);
    dispose();
  });

  it("keeps the listener active when the initial refresh fails", async () => {
    let revision = "r1";
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "shared_store_snapshot") {
        return { values: { rev: revision }, revision, pending: [] };
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const callback = vi
      .fn()
      .mockRejectedValueOnce(new Error("reload failed"))
      .mockResolvedValue(undefined);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const dispose = await onSharedStoreChange("settings", callback);
    revision = "r2";
    emitStoreEvent({ store: "settings", source: "watcher", revision: "r2" });

    await vi.waitFor(() => {
      expect(callback).toHaveBeenCalledTimes(2);
    });
    expect(mocks.unlisten).not.toHaveBeenCalled();
    dispose();
    expect(mocks.unlisten).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it("关闭刷新会等待所有在途共享存储写入，并支持删除与批量提交", async () => {
    let releaseWrite: (() => void) | undefined;
    mocks.invoke.mockReturnValue(
      new Promise<string>((resolve) => {
        releaseWrite = () => resolve("r2");
      }),
    );

    const writing = setSharedStoreKey("ui-layout", "sidebar", {
      primary: [],
    });
    let flushed = false;
    const flushing = flushSharedStoreWrites().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);

    releaseWrite?.();
    await writing;
    await flushing;
    expect(flushed).toBe(true);

    mocks.invoke.mockResolvedValue("r3");
    await deleteSharedStoreKey("ui-layout", "sidebar");
    await mutateSharedStore("ui-layout", [
      { kind: "set", key: "sidebar", value: { primary: ["explorer"] } },
    ]);
    expect(mocks.invoke).toHaveBeenCalledWith(
      "shared_store_delete",
      expect.objectContaining({ store: "ui-layout", key: "sidebar" }),
    );
    expect(mocks.invoke).toHaveBeenCalledWith(
      "shared_store_mutate",
      expect.objectContaining({
        store: "ui-layout",
        mutations: [
          { kind: "set", key: "sidebar", value: { primary: ["explorer"] } },
        ],
      }),
    );
  });
});
