//! 桌面共享配置命令、进程内乐观同步队列与低频文件变更通知。
//!
//! 文件锁、校验和原子写入归共享服务；桌面层负责在校验后立即进行进程内广播，
//! 并将同 store 写入按 FIFO 串行合并落盘，同时按修订指纹去重文件监听器回声。

use crate::modules::shared_store::{self as service, SharedStoreMutation, StoreEvents};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use serde_json::{Map, Value};
use service::{store_dir, STORES};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{mpsc, oneshot};

/// 当前进程内已接受乐观广播但尚未完成落盘的精确变更。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSharedStoreTx {
    tx_id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    client_op_id: Option<String>,
    mutations: Vec<SharedStoreMutation>,
}

/// 前端订阅初始化或重同步时获取的一致快照载荷。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedStoreSnapshotPayload {
    values: Map<String, Value>,
    revision: String,
    pending: Vec<PendingSharedStoreTx>,
}

struct QueuedWrite {
    tx_id: u64,
    client_op_id: Option<String>,
    mutations: Vec<SharedStoreMutation>,
    reply: oneshot::Sender<Result<String, String>>,
}

#[derive(Default)]
struct StoreRuntime {
    pending: HashMap<String, Vec<PendingSharedStoreTx>>,
    queues: HashMap<String, mpsc::UnboundedSender<QueuedWrite>>,
}

/// 桌面进程持有的共享配置监听器与进程内串行落盘状态，随宿主退出释放。
pub struct SharedStoreState {
    _watcher: Mutex<RecommendedWatcher>,
    next_tx_id: AtomicU64,
    runtime: Arc<Mutex<StoreRuntime>>,
    last_emitted_revision: Arc<Mutex<HashMap<String, String>>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SharedStoreChanged {
    store: String,
    source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tx_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    client_op_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    client_op_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mutations: Option<Vec<SharedStoreMutation>>,
}

impl SharedStoreChanged {
    fn new(store: impl Into<String>, source: &'static str) -> Self {
        Self {
            store: store.into(),
            source,
            revision: None,
            base_revision: None,
            tx_id: None,
            client_op_id: None,
            client_op_ids: None,
            mutations: None,
        }
    }
}

fn emit_event(app: &AppHandle, payload: SharedStoreChanged) -> Result<(), String> {
    app.emit("terax://shared-store-changed", payload)
        .map_err(|error| error.to_string())
}

/// 合并同一批次内对相同键的连续变更，仅保留每个键的最终操作。
fn compact_mutations(mutations: Vec<SharedStoreMutation>) -> Vec<SharedStoreMutation> {
    let mut last_index = HashMap::with_capacity(mutations.len());
    for (index, mutation) in mutations.iter().enumerate() {
        last_index.insert(mutation.key().to_string(), index);
    }
    mutations
        .into_iter()
        .enumerate()
        .filter(|(index, mutation)| last_index.get(mutation.key()) == Some(index))
        .map(|(_, mutation)| mutation)
        .collect()
}

/// 记录最新已广播的修订指纹；若与当前值一致返回 false，供 watcher 跳过重复通知。
fn record_revision_if_changed(
    table: &Mutex<HashMap<String, String>>,
    store: &str,
    revision: &str,
) -> bool {
    let mut guard = table.lock().unwrap();
    if guard.get(store).map(String::as_str) == Some(revision) {
        return false;
    }
    guard.insert(store.to_string(), revision.to_string());
    true
}

fn spawn_store_worker(
    app: AppHandle,
    store: String,
    runtime: Arc<Mutex<StoreRuntime>>,
    last_emitted_revision: Arc<Mutex<HashMap<String, String>>>,
    mut rx: mpsc::UnboundedReceiver<QueuedWrite>,
) {
    tauri::async_runtime::spawn(async move {
        while let Some(first) = rx.recv().await {
            let mut batch = vec![first];
            while let Ok(next) = rx.try_recv() {
                batch.push(next);
            }
            let max_tx_id = batch.last().map(|item| item.tx_id).unwrap_or(0);
            let client_op_ids: Vec<String> = batch
                .iter()
                .filter_map(|item| item.client_op_id.clone())
                .collect();
            let combined: Vec<SharedStoreMutation> = batch
                .iter()
                .flat_map(|item| item.mutations.iter().cloned())
                .collect();
            let compacted = compact_mutations(combined);
            let disk_mutations = compacted.clone();
            let store_for_disk = store.clone();

            let result = match tokio::task::spawn_blocking(move || {
                service::commit_mutations(&store_for_disk, disk_mutations)
            })
            .await
            {
                Ok(result) => result,
                Err(error) => Err(error.to_string()),
            };

            // 必须先清理 pending 并记录最新 revision，再广播 commit/rollback，
            // 避免新快照或 watcher 观察到已完成的过渡态。
            {
                let mut guard = runtime.lock().unwrap();
                if let Some(list) = guard.pending.get_mut(&store) {
                    list.retain(|item| item.tx_id > max_tx_id);
                    if list.is_empty() {
                        guard.pending.remove(&store);
                    }
                }
            }

            let op_ids_payload = (!client_op_ids.is_empty()).then_some(client_op_ids);
            match result {
                Ok(commit) => {
                    {
                        let mut revisions = last_emitted_revision.lock().unwrap();
                        revisions.insert(store.clone(), commit.revision.clone());
                    }
                    let _ = emit_event(
                        &app,
                        SharedStoreChanged {
                            revision: Some(commit.revision.clone()),
                            base_revision: Some(commit.base_revision),
                            tx_id: Some(max_tx_id),
                            client_op_ids: op_ids_payload,
                            mutations: Some(compacted),
                            ..SharedStoreChanged::new(store.clone(), "commit")
                        },
                    );
                    for item in batch {
                        let _ = item.reply.send(Ok(commit.revision.clone()));
                    }
                }
                Err(error) => {
                    let _ = emit_event(
                        &app,
                        SharedStoreChanged {
                            tx_id: Some(max_tx_id),
                            client_op_ids: op_ids_payload,
                            ..SharedStoreChanged::new(store.clone(), "rollback")
                        },
                    );
                    for item in batch {
                        let _ = item.reply.send(Err(error.clone()));
                    }
                }
            }
        }
    });
}

impl SharedStoreState {
    /// 复用一个 watcher 观察两个低频配置目录；协议状态不参与跨窗口广播。
    pub fn new(app: &AppHandle) -> Result<Self, String> {
        let roots = [store_dir("settings")?, store_dir("channels")?];
        for root in &roots {
            fs::create_dir_all(root).map_err(|error| error.to_string())?;
        }
        let handle = app.clone();
        let watched = roots.clone();
        let last_emitted_revision = Arc::new(Mutex::new(HashMap::new()));
        let revisions_for_watcher = Arc::clone(&last_emitted_revision);
        let mut watcher =
            notify::recommended_watcher(move |result: Result<notify::Event, notify::Error>| {
                let Ok(event) = result else {
                    return;
                };
                if matches!(event.kind, EventKind::Access(_)) {
                    return;
                }
                let mut seen = HashSet::new();
                for path in event.paths {
                    let Some(file) = path.file_name().and_then(|value| value.to_str()) else {
                        continue;
                    };
                    if let Some((store, _)) = STORES.iter().find(|(store, candidate)| {
                        *candidate == file
                            && path.parent()
                                == Some(
                                    if *store == "channels" {
                                        &watched[1]
                                    } else {
                                        &watched[0]
                                    }
                                    .as_path(),
                                )
                    }) {
                        if !seen.insert(*store) {
                            continue;
                        }
                        let Ok(revision) = service::shared_store_revision((*store).to_string())
                        else {
                            continue;
                        };
                        if !record_revision_if_changed(&revisions_for_watcher, store, &revision) {
                            continue;
                        }
                        let _ = emit_event(
                            &handle,
                            SharedStoreChanged {
                                revision: Some(revision),
                                ..SharedStoreChanged::new(*store, "watcher")
                            },
                        );
                    }
                }
            })
            .map_err(|error| error.to_string())?;
        for root in &roots {
            watcher
                .watch(root, RecursiveMode::NonRecursive)
                .map_err(|error| error.to_string())?;
        }
        Ok(Self {
            _watcher: Mutex::new(watcher),
            next_tx_id: AtomicU64::new(0),
            runtime: Arc::new(Mutex::new(StoreRuntime::default())),
            last_emitted_revision,
        })
    }

    /// 供进程内非队列写入路径同步最新修订指纹，避免后续 watcher 重复通知。
    fn record_emitted_revision(&self, store: &str, revision: &str) {
        let mut revisions = self.last_emitted_revision.lock().unwrap();
        revisions.insert(store.to_string(), revision.to_string());
    }

    /// 校验后立即在本进程广播乐观变更，并将实际落盘交给单 store 串行队列。
    async fn enqueue_mutations(
        &self,
        app: AppHandle,
        store: String,
        mutations: Vec<SharedStoreMutation>,
        client_op_id: Option<String>,
    ) -> Result<String, String> {
        service::validate_mutations(&store, &mutations)?;
        if mutations.is_empty() {
            return tokio::task::spawn_blocking(move || service::shared_store_revision(store))
                .await
                .map_err(|error| error.to_string())?;
        }

        let (reply_tx, reply_rx) = oneshot::channel();
        {
            let mut guard = self.runtime.lock().unwrap();
            let tx_id = self.next_tx_id.fetch_add(1, Ordering::Relaxed) + 1;
            guard
                .pending
                .entry(store.clone())
                .or_default()
                .push(PendingSharedStoreTx {
                    tx_id,
                    client_op_id: client_op_id.clone(),
                    mutations: mutations.clone(),
                });

            let sender = guard
                .queues
                .entry(store.clone())
                .or_insert_with(|| {
                    let (tx, rx) = mpsc::unbounded_channel();
                    spawn_store_worker(
                        app.clone(),
                        store.clone(),
                        Arc::clone(&self.runtime),
                        Arc::clone(&self.last_emitted_revision),
                        rx,
                    );
                    tx
                })
                .clone();

            // 必须先发出 optimistic 再投递到落盘队列，保证同进程事件顺序严格先于 commit。
            let _ = emit_event(
                &app,
                SharedStoreChanged {
                    tx_id: Some(tx_id),
                    client_op_id: client_op_id.clone(),
                    mutations: Some(mutations.clone()),
                    ..SharedStoreChanged::new(store.clone(), "optimistic")
                },
            );

            if sender
                .send(QueuedWrite {
                    tx_id,
                    client_op_id,
                    mutations,
                    reply: reply_tx,
                })
                .is_err()
            {
                if let Some(list) = guard.pending.get_mut(&store) {
                    list.retain(|item| item.tx_id != tx_id);
                    if list.is_empty() {
                        guard.pending.remove(&store);
                    }
                }
                return Err(format!("shared store {store} write queue is closed"));
            }
        }

        reply_rx
            .await
            .map_err(|_| format!("shared store {store} write aborted"))?
    }

    fn pending_for(&self, store: &str) -> Vec<PendingSharedStoreTx> {
        self.runtime
            .lock()
            .unwrap()
            .pending
            .get(store)
            .cloned()
            .unwrap_or_default()
    }
}

pub(crate) struct DesktopStoreEvents(pub(crate) AppHandle);

impl StoreEvents for DesktopStoreEvents {
    fn changed(&self, store: &str, revision: &str) -> Result<(), String> {
        if let Some(state) = self.0.try_state::<SharedStoreState>() {
            state.record_emitted_revision(store, revision);
        }
        emit_event(
            &self.0,
            SharedStoreChanged {
                revision: Some(revision.to_string()),
                ..SharedStoreChanged::new(store, "commit")
            },
        )
    }
}

/// 将桌面读取请求交给阻塞线程池，并叠加本进程尚未落盘的乐观变更，避免读到旧盘面。
#[tauri::command]
pub async fn shared_store_read(
    state: State<'_, SharedStoreState>,
    store: String,
) -> Result<Map<String, Value>, String> {
    let pending = state.pending_for(&store);
    let mut values = tokio::task::spawn_blocking(move || service::shared_store_read(store))
        .await
        .map_err(|error| error.to_string())??;
    for tx in pending {
        for mutation in tx.mutations {
            mutation.apply(&mut values);
        }
    }
    Ok(values)
}

/// 返回磁盘快照、修订指纹和本进程在途变更，供前端零竞态初始化与重同步。
#[tauri::command]
pub async fn shared_store_snapshot(
    state: State<'_, SharedStoreState>,
    store: String,
) -> Result<SharedStoreSnapshotPayload, String> {
    // 先取 pending 再读磁盘：若期间某笔写入刚落盘，磁盘已包含它且前端按 txId 幂等收敛；
    // 不会出现“磁盘读到旧值但 pending 已被清空”的丢更新窗口。
    let pending = state.pending_for(&store);
    let snapshot = tokio::task::spawn_blocking(move || service::shared_store_snapshot(&store))
        .await
        .map_err(|error| error.to_string())??;
    Ok(SharedStoreSnapshotPayload {
        values: snapshot.values,
        revision: snapshot.revision,
        pending,
    })
}

/// 校验后立即同进程广播并异步落盘单个配置键。
#[tauri::command]
pub async fn shared_store_set(
    app: AppHandle,
    state: State<'_, SharedStoreState>,
    store: String,
    key: String,
    value: Value,
    client_op_id: Option<String>,
) -> Result<String, String> {
    state
        .enqueue_mutations(
            app,
            store,
            vec![SharedStoreMutation::Set { key, value }],
            client_op_id,
        )
        .await
}

/// 校验后立即同进程广播并异步删除单个配置键。
#[tauri::command]
pub async fn shared_store_delete(
    app: AppHandle,
    state: State<'_, SharedStoreState>,
    store: String,
    key: String,
    client_op_id: Option<String>,
) -> Result<String, String> {
    state
        .enqueue_mutations(
            app,
            store,
            vec![SharedStoreMutation::Delete { key }],
            client_op_id,
        )
        .await
}

/// 校验后立即同进程广播并在单次文件锁内异步应用批量键变更。
#[tauri::command]
pub async fn shared_store_mutate(
    app: AppHandle,
    state: State<'_, SharedStoreState>,
    store: String,
    mutations: Vec<SharedStoreMutation>,
    client_op_id: Option<String>,
) -> Result<String, String> {
    state
        .enqueue_mutations(app, store, mutations, client_op_id)
        .await
}

/// 在阻塞线程池计算配置修订指纹。
#[tauri::command]
pub async fn shared_store_revision(store: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || service::shared_store_revision(store))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn compact_mutations_keeps_only_the_final_operation_per_key_in_order() {
        let compacted = compact_mutations(vec![
            SharedStoreMutation::Set {
                key: "zoom".into(),
                value: json!(1.1),
            },
            SharedStoreMutation::Set {
                key: "theme".into(),
                value: json!("light"),
            },
            SharedStoreMutation::Set {
                key: "zoom".into(),
                value: json!(1.2),
            },
            SharedStoreMutation::Delete {
                key: "theme".into(),
            },
            SharedStoreMutation::Set {
                key: "zoom".into(),
                value: json!(1.3),
            },
        ]);

        assert_eq!(
            compacted,
            vec![
                SharedStoreMutation::Delete {
                    key: "theme".into(),
                },
                SharedStoreMutation::Set {
                    key: "zoom".into(),
                    value: json!(1.3),
                },
            ]
        );
    }

    #[test]
    fn record_revision_if_changed_deduplicates_matching_revisions() {
        let table = Mutex::new(HashMap::new());
        assert!(record_revision_if_changed(&table, "settings", "r1"));
        assert!(!record_revision_if_changed(&table, "settings", "r1"));
        assert!(record_revision_if_changed(&table, "settings", "r2"));
        assert!(record_revision_if_changed(&table, "ui-layout", "r1"));
    }
}
