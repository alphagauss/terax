/**
 * 本文件封装跨 Terax 进程共享的白名单配置存储客户端引擎。
 *
 * 写入由 Rust 端校验、同进程广播并加锁原子落盘；前端按 store 复用单一事件通道，
 * 维护已提交快照、进程内在途事务和本窗口乐观叠加层，实现零延迟生效与修订指纹去重。
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type SharedStoreName =
  | "channels"
  | "settings"
  | "ssh-profiles"
  | "custom-themes"
  | "ai-agents"
  | "ai-snippets"
  | "ui-layout"
  | "keys-epoch";

export type SharedStoreMutation =
  | { kind: "set"; key: string; value: unknown }
  | { kind: "delete"; key: string };

export type SharedStoreChangeCallback = (
  values?: Record<string, unknown>,
) => void | Promise<void>;

type PendingTx = {
  txId: number;
  clientOpId?: string;
  mutations: SharedStoreMutation[];
};

type LocalOp = {
  clientOpId: string;
  mutations: SharedStoreMutation[];
};

type StoreSnapshotPayload = {
  values: Record<string, unknown>;
  revision: string;
  pending?: PendingTx[];
};

type StoreChangedPayload = {
  store: string;
  source?: "optimistic" | "commit" | "rollback" | "watcher";
  revision?: string;
  baseRevision?: string;
  txId?: number;
  clientOpId?: string;
  clientOpIds?: string[];
  mutations?: SharedStoreMutation[];
};

type StoreChannel = {
  store: SharedStoreName;
  subscribers: Set<SharedStoreChangeCallback>;
  refCount: number;
  committedValues: Record<string, unknown> | null;
  committedRevision: string | null;
  effectiveValues: Record<string, unknown> | null;
  pendingTxs: Map<number, PendingTx>;
  maxSettledTxId: number;
  unlisten: UnlistenFn | null;
  onFocus: (() => void) | null;
  initPromise: Promise<void> | null;
  syncing: boolean;
  syncAgain: boolean;
  disposed: boolean;
};

const CLIENT_INSTANCE_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `client-${Math.random().toString(36).slice(2, 10)}`;

let nextClientOpSeq = 0;

const pendingWrites = new Set<Promise<void>>();
const channels = new Map<SharedStoreName, StoreChannel>();
const localOpsByStore = new Map<SharedStoreName, Map<string, LocalOp>>();

/** 跟踪跨进程共享存储写入，供应用关闭前等待所有原子替换完成。 */
function trackSharedStoreWrite(operation: Promise<void>): Promise<void> {
  pendingWrites.add(operation);
  const remove = () => pendingWrites.delete(operation);
  void operation.then(remove, remove);
  return operation;
}

/** 依赖 Rust 侧强校验的键等待校验通过后的同进程乐观广播，避免非法输入在界面闪烁。 */
function isBackendValidated(
  store: SharedStoreName,
  mutations: readonly SharedStoreMutation[],
): boolean {
  if (store === "ssh-profiles") return true;
  if (store === "settings") {
    return mutations.some((mutation) => mutation.key.startsWith("network."));
  }
  if (store === "ai-agents") {
    return mutations.some(
      (mutation) =>
        mutation.kind === "delete" && mutation.key.startsWith("agent:"),
    );
  }
  return false;
}

function getLocalOps(store: SharedStoreName): Map<string, LocalOp> {
  let ops = localOpsByStore.get(store);
  if (!ops) {
    ops = new Map();
    localOpsByStore.set(store, ops);
  }
  return ops;
}

function deleteLocalOp(store: SharedStoreName, clientOpId: string): boolean {
  const ops = localOpsByStore.get(store);
  if (!ops) return false;
  const removed = ops.delete(clientOpId);
  if (ops.size === 0) localOpsByStore.delete(store);
  return removed;
}

function applyMutationsToMap(
  target: Record<string, unknown>,
  mutations: readonly SharedStoreMutation[],
): void {
  for (const mutation of mutations) {
    if (mutation.kind === "set") {
      target[mutation.key] = mutation.value;
    } else {
      delete target[mutation.key];
    }
  }
}

function valuesEqual(
  previous: Record<string, unknown> | null,
  next: Record<string, unknown>,
): boolean {
  if (previous === null) return false;
  const prevKeys = new Set(Object.keys(previous));
  const nextKeys = Object.keys(next);
  if (prevKeys.size !== nextKeys.length) return false;
  for (const key of nextKeys) {
    if (!prevKeys.has(key)) return false;
    const before = previous[key];
    const after = next[key];
    if (Object.is(before, after)) continue;
    if (
      typeof before === "object" &&
      before !== null &&
      typeof after === "object" &&
      after !== null
    ) {
      if (JSON.stringify(before) !== JSON.stringify(after)) return false;
    } else {
      return false;
    }
  }
  return true;
}

function invokeSubscriber(
  store: SharedStoreName,
  callback: SharedStoreChangeCallback,
  values: Record<string, unknown>,
): Promise<void> {
  try {
    const result = callback({ ...values });
    if (result && typeof (result as Promise<void>).then === "function") {
      return (result as Promise<void>).catch((error) => {
        console.error(`[terax] ${store} shared-store refresh failed:`, error);
      });
    }
  } catch (error) {
    console.error(`[terax] ${store} shared-store refresh failed:`, error);
  }
  return Promise.resolve();
}

function buildEffectiveValues(channel: StoreChannel): Record<string, unknown> {
  const next: Record<string, unknown> = { ...channel.committedValues };
  if (channel.pendingTxs.size > 0) {
    const ordered = [...channel.pendingTxs.values()].sort(
      (left, right) => left.txId - right.txId,
    );
    for (const tx of ordered) {
      applyMutationsToMap(next, tx.mutations);
    }
  }
  const localOps = localOpsByStore.get(channel.store);
  if (localOps) {
    for (const op of localOps.values()) {
      applyMutationsToMap(next, op.mutations);
    }
  }
  return next;
}

function recomputeAndNotify(channel: StoreChannel, forceNotify = false): void {
  if (channel.disposed || channel.committedValues === null) return;
  const next = buildEffectiveValues(channel);
  const changed = forceNotify || !valuesEqual(channel.effectiveValues, next);
  channel.effectiveValues = next;
  if (!changed) return;
  for (const subscriber of [...channel.subscribers]) {
    void invokeSubscriber(channel.store, subscriber, next);
  }
}

function prunePendingThrough(channel: StoreChannel, txId: number): void {
  channel.maxSettledTxId = Math.max(channel.maxSettledTxId, txId);
  for (const id of [...channel.pendingTxs.keys()]) {
    if (id <= txId) channel.pendingTxs.delete(id);
  }
}

function fetchSnapshot(store: SharedStoreName): Promise<StoreSnapshotPayload> {
  return invoke<StoreSnapshotPayload>("shared_store_snapshot", { store });
}

function sharedStoreRevision(store: SharedStoreName): Promise<string> {
  return invoke<string>("shared_store_revision", { store });
}

function applySnapshot(
  channel: StoreChannel,
  snapshot: StoreSnapshotPayload,
): void {
  channel.committedValues = { ...snapshot.values };
  channel.committedRevision = snapshot.revision;
  if (snapshot.pending) {
    for (const tx of snapshot.pending) {
      if (tx.txId <= channel.maxSettledTxId) continue;
      if (tx.clientOpId) deleteLocalOp(channel.store, tx.clientOpId);
      channel.pendingTxs.set(tx.txId, tx);
    }
  }
}

async function syncFromDisk(
  channel: StoreChannel,
  forceNotify = false,
): Promise<void> {
  if (channel.disposed) return;
  if (channel.syncing) {
    channel.syncAgain = true;
    return;
  }
  channel.syncing = true;
  try {
    const snapshot = await fetchSnapshot(channel.store);
    if (channel.disposed) return;
    applySnapshot(channel, snapshot);
    recomputeAndNotify(channel, forceNotify);
  } catch (error) {
    console.error(
      `[terax] ${channel.store} shared-store refresh failed:`,
      error,
    );
  } finally {
    channel.syncing = false;
    if (channel.syncAgain && !channel.disposed) {
      channel.syncAgain = false;
      void syncFromDisk(channel);
    }
  }
}

function handleStoreEvent(
  channel: StoreChannel,
  payload: StoreChangedPayload,
): void {
  if (channel.disposed || payload.store !== channel.store) return;

  if (payload.source === "optimistic") {
    if (payload.clientOpId) {
      deleteLocalOp(channel.store, payload.clientOpId);
    }
    if (
      typeof payload.txId === "number" &&
      payload.txId > channel.maxSettledTxId &&
      payload.mutations
    ) {
      channel.pendingTxs.set(payload.txId, {
        txId: payload.txId,
        clientOpId: payload.clientOpId,
        mutations: payload.mutations,
      });
    }
    recomputeAndNotify(channel);
    return;
  }

  if (payload.source === "commit") {
    if (payload.clientOpIds) {
      for (const opId of payload.clientOpIds) {
        deleteLocalOp(channel.store, opId);
      }
    }
    if (typeof payload.txId === "number") {
      prunePendingThrough(channel, payload.txId);
    }
    if (channel.committedValues === null) {
      void syncFromDisk(channel);
      return;
    }
    if (payload.revision && payload.revision === channel.committedRevision) {
      recomputeAndNotify(channel);
      return;
    }
    // 磁盘基线与本地一致且携带精确变更时，直接前推本地已提交快照，免去回读 IPC。
    if (
      payload.revision &&
      payload.baseRevision &&
      payload.baseRevision === channel.committedRevision &&
      payload.mutations
    ) {
      const nextCommitted = { ...channel.committedValues };
      applyMutationsToMap(nextCommitted, payload.mutations);
      channel.committedValues = nextCommitted;
      channel.committedRevision = payload.revision;
      recomputeAndNotify(channel);
      return;
    }
    void syncFromDisk(channel);
    return;
  }

  if (payload.source === "rollback") {
    if (payload.clientOpIds) {
      for (const opId of payload.clientOpIds) {
        deleteLocalOp(channel.store, opId);
      }
    }
    if (typeof payload.txId === "number") {
      prunePendingThrough(channel, payload.txId);
    }
    recomputeAndNotify(channel);
    void syncFromDisk(channel);
    return;
  }

  // watcher 事件（及缺省来源）：修订指纹一致时直接 O(1) 忽略，否则立即同步。
  if (payload.revision && payload.revision === channel.committedRevision) {
    return;
  }
  void syncFromDisk(channel);
}

function checkRevisionOnFocus(channel: StoreChannel): void {
  if (channel.disposed || channel.syncing) return;
  void sharedStoreRevision(channel.store)
    .then((revision) => {
      if (channel.disposed) return;
      if (revision !== channel.committedRevision) {
        void syncFromDisk(channel);
      }
    })
    .catch(() => undefined);
}

function startChannel(store: SharedStoreName): StoreChannel {
  const channel: StoreChannel = {
    store,
    subscribers: new Set(),
    refCount: 0,
    committedValues: null,
    committedRevision: null,
    effectiveValues: null,
    pendingTxs: new Map(),
    maxSettledTxId: 0,
    unlisten: null,
    onFocus: null,
    initPromise: null,
    syncing: false,
    syncAgain: false,
    disposed: false,
  };
  channels.set(store, channel);

  channel.initPromise = (async () => {
    // 先挂监听再取基线快照，避免启动窗口期内的写入丢失。
    const unlisten = await listen<StoreChangedPayload>(
      "terax://shared-store-changed",
      (event) => handleStoreEvent(channel, event.payload),
    );
    if (channel.disposed) {
      unlisten();
      return;
    }
    channel.unlisten = unlisten;
    const onFocus = () => checkRevisionOnFocus(channel);
    channel.onFocus = onFocus;
    window.addEventListener("focus", onFocus);

    channel.syncing = true;
    try {
      const snapshot = await fetchSnapshot(store);
      if (channel.disposed) return;
      applySnapshot(channel, snapshot);
      channel.effectiveValues = buildEffectiveValues(channel);
    } catch (error) {
      console.error(`[terax] ${store} shared-store refresh failed:`, error);
    } finally {
      channel.syncing = false;
    }
    if (channel.syncAgain && !channel.disposed) {
      channel.syncAgain = false;
      await syncFromDisk(channel);
    }
  })();

  return channel;
}

function disposeChannelIfUnused(channel: StoreChannel): void {
  if (channel.refCount > 0 || channel.disposed) return;
  channel.disposed = true;
  if (channel.unlisten) {
    channel.unlisten();
    channel.unlisten = null;
  }
  if (channel.onFocus) {
    window.removeEventListener("focus", channel.onFocus);
    channel.onFocus = null;
  }
  if (channels.get(channel.store) === channel) {
    channels.delete(channel.store);
  }
}

function submitMutations(
  store: SharedStoreName,
  command: "shared_store_set" | "shared_store_delete" | "shared_store_mutate",
  args: Record<string, unknown>,
  mutations: SharedStoreMutation[],
): Promise<void> {
  if (mutations.length === 0) return Promise.resolve();
  const clientOpId = `${CLIENT_INSTANCE_ID}:${++nextClientOpSeq}`;
  const applyLocal = !isBackendValidated(store, mutations);

  if (applyLocal) {
    getLocalOps(store).set(clientOpId, { clientOpId, mutations });
    const channel = channels.get(store);
    if (channel && !channel.disposed && channel.committedValues !== null) {
      recomputeAndNotify(channel);
    }
  }

  const operation = invoke<string | undefined>(command, {
    ...args,
    clientOpId,
  }).then(
    (revision) => {
      if (!applyLocal) return;
      const channel = channels.get(store);
      if (!channel || channel.disposed) {
        deleteLocalOp(store, clientOpId);
        return;
      }
      // 正常路径下 optimistic/commit 事件已接管并清理该 clientOpId；
      // 若尚未收到事件但返回了已提交修订号，则主动同步并在同步后清理。
      if (!localOpsByStore.get(store)?.has(clientOpId)) return;
      if (
        typeof revision === "string" &&
        revision === channel.committedRevision
      ) {
        deleteLocalOp(store, clientOpId);
        recomputeAndNotify(channel);
        return;
      }
      void syncFromDisk(channel).finally(() => {
        if (deleteLocalOp(store, clientOpId)) {
          recomputeAndNotify(channel);
        }
      });
    },
    (error) => {
      if (applyLocal && deleteLocalOp(store, clientOpId)) {
        const channel = channels.get(store);
        if (channel && !channel.disposed && channel.committedValues !== null) {
          recomputeAndNotify(channel);
        }
      }
      throw error;
    },
  );

  return trackSharedStoreWrite(operation);
}

/** 读取共享存储当前有效视图；已订阅时直接命中内存视图，否则读原生并叠加本窗口在途修改。 */
export async function readSharedStore(
  store: SharedStoreName,
): Promise<Record<string, unknown>> {
  const channel = channels.get(store);
  if (channel && !channel.disposed) {
    if (channel.initPromise) {
      await channel.initPromise;
    }
    if (!channel.disposed && channel.effectiveValues !== null) {
      return { ...channel.effectiveValues };
    }
  }
  const values = await invoke<Record<string, unknown>>("shared_store_read", {
    store,
  });
  const merged = { ...values };
  const localOps = localOpsByStore.get(store);
  if (localOps) {
    for (const op of localOps.values()) {
      applyMutationsToMap(merged, op.mutations);
    }
  }
  return merged;
}

export function setSharedStoreKey(
  store: SharedStoreName,
  key: string,
  value: unknown,
): Promise<void> {
  return submitMutations(store, "shared_store_set", { store, key, value }, [
    { kind: "set", key, value },
  ]);
}

export function deleteSharedStoreKey(
  store: SharedStoreName,
  key: string,
): Promise<void> {
  return submitMutations(store, "shared_store_delete", { store, key }, [
    { kind: "delete", key },
  ]);
}

/** 在同一把文件锁内原子应用一组精确的共享存储键变更。 */
export function mutateSharedStore(
  store: SharedStoreName,
  mutations: SharedStoreMutation[],
): Promise<void> {
  return submitMutations(
    store,
    "shared_store_mutate",
    { store, mutations },
    mutations,
  );
}

/** 等待当前所有共享存储写入完成。 */
export async function flushSharedStoreWrites(): Promise<void> {
  while (pendingWrites.size > 0) {
    await Promise.all(pendingWrites);
  }
}

/**
 * 订阅指定共享存储变更，并在监听建立后执行一次基线回调。
 * 同 WebView 内对同一 store 的多个订阅复用单一原生监听器与内存快照。
 */
export async function onSharedStoreChange(
  store: SharedStoreName,
  callback: SharedStoreChangeCallback,
): Promise<UnlistenFn> {
  let channel = channels.get(store);
  if (!channel || channel.disposed) {
    channel = startChannel(store);
  }
  channel.refCount += 1;

  let active = true;
  const dispose: UnlistenFn = () => {
    if (!active) return;
    active = false;
    channel.subscribers.delete(callback);
    channel.refCount -= 1;
    disposeChannelIfUnused(channel);
  };

  try {
    await channel.initPromise;
  } catch (error) {
    dispose();
    throw error;
  }

  if (!active || channel.disposed) {
    return dispose;
  }

  if (channel.committedValues === null) {
    await syncFromDisk(channel);
  }

  if (!active || channel.disposed) {
    return dispose;
  }

  channel.subscribers.add(callback);
  if (channel.effectiveValues !== null) {
    await invokeSubscriber(store, callback, channel.effectiveValues);
  }

  return dispose;
}
