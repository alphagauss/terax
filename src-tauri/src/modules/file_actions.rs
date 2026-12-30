//! 用户主动触发的系统打开方式与另存为。环境来自当前进程，远端下载交给传输运行时。

use crate::modules::{fs::file, workspace::WorkspaceEnv, workspace_process::WorkspaceProcessState};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{webview::DownloadEvent, Manager};
use tauri_plugin_dialog::DialogExt;
use terax_transfers::{
    models::{EnqueueTransferRequest, TransferDirection, TransferStrategy},
    TransferState,
};

const DEFAULT_DOWNLOAD_FILENAME: &str = "download";

#[derive(Debug, Clone)]
struct StagedDownload {
    url: String,
    staging_dir: PathBuf,
    staging_path: PathBuf,
    filename: String,
}

/// 跟踪 WebView 发起的暂存下载，待下载完成后弹出系统保存对话框并原子移动到目标路径。
pub struct WebviewDownloadState {
    staging_root: PathBuf,
    pending: Mutex<Vec<StagedDownload>>,
}

impl Default for WebviewDownloadState {
    fn default() -> Self {
        Self::with_root(std::env::temp_dir().join("terax-downloads"))
    }
}

impl WebviewDownloadState {
    fn with_root(staging_root: PathBuf) -> Self {
        Self {
            staging_root,
            pending: Mutex::new(Vec::new()),
        }
    }

    fn stage_request(
        &self,
        url: &str,
        destination: &mut PathBuf,
    ) -> Result<StagedDownload, String> {
        let filename = sanitize_download_filename(destination);
        let staging_dir = self
            .staging_root
            .join(uuid::Uuid::new_v4().simple().to_string());
        std::fs::create_dir_all(&staging_dir).map_err(|e| e.to_string())?;
        let staging_path = staging_dir.join(&filename);
        *destination = staging_path.clone();

        let entry = StagedDownload {
            url: url.to_string(),
            staging_dir,
            staging_path,
            filename,
        };
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(entry.clone());
        Ok(entry)
    }

    fn take_finished(&self, url: &str, path: Option<&Path>) -> Option<StagedDownload> {
        let normalized_path = path.map(normalize_download_path);
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let index = normalized_path
            .as_ref()
            .and_then(|target| {
                pending
                    .iter()
                    .position(|entry| is_same_staged_path(&entry.staging_path, target))
            })
            .or_else(|| pending.iter().position(|entry| entry.url == url))?;
        Some(pending.remove(index))
    }

    /// 进程退出时清理未完成的临时下载目录。
    pub fn cleanup_pending(&self) {
        let entries = {
            let mut pending = self
                .pending
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            std::mem::take(&mut *pending)
        };
        for entry in entries {
            let _ = std::fs::remove_dir_all(entry.staging_dir);
        }
    }
}

struct StagedDirGuard(PathBuf);

impl Drop for StagedDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn sanitize_download_filename(destination: &Path) -> String {
    let raw = destination
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::trim)
        .unwrap_or("");
    let cleaned: String = raw
        .chars()
        .filter(|ch| {
            !ch.is_control() && !matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        DEFAULT_DOWNLOAD_FILENAME.to_string()
    } else {
        trimmed.to_string()
    }
}

fn is_same_staged_path(staged: &Path, candidate: &Path) -> bool {
    if staged == candidate {
        return true;
    }
    // 兼容 Windows 8.3 短路径与 macOS /var -> /private/var 路径前缀差异：
    // 每个暂存目录均使用独立 UUID 命名，比对末两级目录与文件名即可唯一识别。
    staged.file_name().is_some()
        && staged.file_name() == candidate.file_name()
        && staged.parent().and_then(Path::file_name) == candidate.parent().and_then(Path::file_name)
}

fn normalize_download_path(path: &Path) -> PathBuf {
    if let Some(raw) = path.to_str() {
        if raw.starts_with("file://") {
            if let Ok(parsed) = tauri::Url::parse(raw) {
                if let Ok(file_path) = parsed.to_file_path() {
                    return file_path;
                }
            }
        }
    }
    path.to_path_buf()
}

fn finalize_staged_download(staging_path: &Path, destination: &Path) -> Result<(), String> {
    if staging_path == destination {
        return Ok(());
    }
    // 优先同卷原子重命名，跨盘或跨挂载点时回退为原子复制并移除暂存文件。
    if std::fs::rename(staging_path, destination).is_ok() {
        return Ok(());
    }
    copy_file_atomic(staging_path, destination)?;
    let _ = std::fs::remove_file(staging_path);
    Ok(())
}

/// 统一拦截 WebView 浏览器下载，改由临时暂存 + 系统原生保存对话框落地。
///
/// 不能在 WebView 主线程回调内同步弹出模态对话框，否则会触发主线程死锁或
/// WebView2 COM 重入异常；改为暂存到独立临时目录后在后台异步弹窗并移动文件。
pub fn handle_webview_download(webview: tauri::Webview, event: DownloadEvent<'_>) -> bool {
    let Some(state) = webview.try_state::<WebviewDownloadState>() else {
        return false;
    };
    match event {
        DownloadEvent::Requested { url, destination } => {
            match state.stage_request(url.as_str(), destination) {
                Ok(_) => true,
                Err(error) => {
                    log::warn!("failed to stage webview download {url}: {error}");
                    false
                }
            }
        }
        DownloadEvent::Finished { url, path, success } => {
            let Some(entry) = state.take_finished(url.as_str(), path.as_deref()) else {
                return true;
            };
            let guard = StagedDirGuard(entry.staging_dir.clone());
            if !success || !entry.staging_path.is_file() {
                drop(guard);
                return true;
            }
            let window = webview.window();
            tauri::async_runtime::spawn(async move {
                let _guard = guard;
                let destination = window
                    .dialog()
                    .file()
                    .set_parent(&window)
                    .set_file_name(&entry.filename)
                    .blocking_save_file();
                let Some(destination) = destination else {
                    return;
                };
                let destination = match destination.into_path() {
                    Ok(path) => path,
                    Err(error) => {
                        log::warn!("failed to resolve download destination: {error}");
                        return;
                    }
                };
                let staging_path = entry.staging_path;
                let result = tauri::async_runtime::spawn_blocking(move || {
                    finalize_staged_download(&staging_path, &destination)
                })
                .await;
                match result {
                    Ok(Ok(())) => {}
                    Ok(Err(error)) => {
                        log::warn!("failed to save downloaded file: {error}");
                    }
                    Err(error) => {
                        log::warn!("download save task panicked: {error}");
                    }
                }
            });
            true
        }
        _ => true,
    }
}

/// 将前端生成的文本另存到用户选择的本机位置，取消时不写入。
#[tauri::command]
pub async fn text_save_as(
    content: String,
    filename: String,
    extension: Option<String>,
    title: String,
    file_filter: String,
    window: tauri::WebviewWindow,
) -> Result<bool, String> {
    if content.len() > 20 * 1024 * 1024 {
        return Err("text export exceeds the 20 MB limit".into());
    }
    let mut dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .set_file_name(filename);
    // 无扩展名附件不设置过滤器，避免原生对话框强制补上后缀。
    if let Some(extension) = extension {
        dialog = dialog.add_filter(file_filter, &[&extension]);
    }
    let destination = dialog.blocking_save_file();
    let Some(destination) = destination else {
        return Ok(false);
    };
    let destination = destination.into_path().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::modules::storage::write_atomic(&destination, content.as_bytes())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    Ok(true)
}

/// 选择本机保存位置；本机原子复制，WSL 与 SSH 使用已有后台下载队列。
#[tauri::command]
pub async fn file_save_as(
    path: String,
    title: String,
    window: tauri::WebviewWindow,
    workspace: tauri::State<'_, WorkspaceProcessState>,
    transfers: tauri::State<'_, TransferState>,
) -> Result<Option<String>, String> {
    let env = workspace.bootstrap().env.clone();
    let stat = file::fs_stat(path.clone(), Some(env.clone()), false)
        .await?
        .ok_or("file not found")?;
    if !matches!(stat.kind, file::StatKind::File) {
        return Err("source is not a regular file".into());
    }
    let name = path.rsplit('/').next().unwrap_or("file");
    let destination = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .set_file_name(name)
        .blocking_save_file();
    let Some(destination) = destination else {
        return Ok(None);
    };
    let destination = destination.into_path().map_err(|e| e.to_string())?;
    if env == WorkspaceEnv::Local {
        tauri::async_runtime::spawn_blocking(move || {
            copy_file_atomic(Path::new(&path), &destination)
        })
        .await
        .map_err(|e| e.to_string())??;
    } else {
        let parent = destination.parent().ok_or("destination has no parent")?;
        let name = destination
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("invalid destination filename")?;
        let task = transfers
            .manager()
            .enqueue(
                crate::adapters::tauri::host::transfer(window.app_handle()),
                env,
                workspace.bootstrap().id.clone(),
                EnqueueTransferRequest {
                    sync: None,
                    direction: TransferDirection::Download,
                    strategy: TransferStrategy::Direct,
                    sources: vec![path],
                    destination: parent.to_string_lossy().into_owned(),
                    destination_name: Some(name.to_string()),
                },
            )
            .await
            .map_err(|e| format!("{e:?}"))?;
        return Ok(Some(task.id));
    }
    Ok(None)
}

fn copy_file_atomic(source: &Path, destination: &Path) -> Result<(), String> {
    let mut input = open_regular_file(source)?;
    let parent = destination.parent().ok_or("destination has no parent")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    std::io::copy(&mut input, temporary.as_file_mut()).map_err(|e| e.to_string())?;
    drop(input);
    temporary.as_file().sync_all().map_err(|e| e.to_string())?;
    temporary
        .persist(destination)
        .map_err(|e| e.error.to_string())?;
    Ok(())
}

/// 拒绝链接和特殊文件；在 Unix 上避免来源被替换为 FIFO 后阻塞读取线程。
fn open_regular_file(path: &Path) -> Result<std::fs::File, String> {
    if !std::fs::symlink_metadata(path)
        .map_err(|e| e.to_string())?
        .is_file()
    {
        return Err("source is not a regular file".into());
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|e| e.to_string())?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("source is not a regular file".into());
    }
    Ok(file)
}

/// 只允许当前本机环境通过系统应用选择器打开普通文件，不向系统传递行号。
#[tauri::command]
pub async fn file_open_with(
    path: String,
    title: String,
    window: tauri::WebviewWindow,
    workspace: tauri::State<'_, WorkspaceProcessState>,
) -> Result<(), String> {
    if workspace.bootstrap().env != WorkspaceEnv::Local {
        return Err("system applications require a local workspace".into());
    }
    let path = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !path.is_file() {
        return Err("source is not a regular file".into());
    }
    open_with(path, title, window).await
}

#[cfg(target_os = "windows")]
async fn open_with(
    path: PathBuf,
    _title: String,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{SHOpenWithDialog, OAIF_EXEC, OPENASINFO};
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let parent = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
    window
        .run_on_main_thread(move || {
            let shell_path =
                std::ffi::OsString::from(crate::modules::fs::to_canon(&path).replace('/', "\\"));
            let path: Vec<u16> = shell_path.encode_wide().chain(Some(0)).collect();
            let info = OPENASINFO {
                pcszFile: path.as_ptr(),
                pcszClass: std::ptr::null(),
                oaifInFlags: OAIF_EXEC,
            };
            // 路径缓冲区在原生对话框返回前保持有效，窗口句柄来自当前窗口。
            let result = unsafe { SHOpenWithDialog(parent as _, &info) };
            let _ = sender.send(if result >= 0 || result as u32 == 0x800704c7 {
                Ok(())
            } else {
                Err(format!("Open With failed: {result:#x}"))
            });
        })
        .map_err(|e| e.to_string())?;
    receiver.await.map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
async fn open_with(
    path: PathBuf,
    title: String,
    _window: tauri::WebviewWindow,
) -> Result<(), String> {
    // 静态 JXA 脚本仅通过 argv 接收路径，应用列表由 NSWorkspace 查询。
    const SCRIPT: &str = r#"ObjC.import('AppKit'); function run(argv) {
      const app = Application.currentApplication(); app.includeStandardAdditions = true;
      const url = $.NSURL.fileURLWithPath(argv[0]);
      const urls = $.NSWorkspace.sharedWorkspace.URLsForApplicationsToOpenURL(url);
      const paths = []; for (let i = 0; i < urls.count; i++) paths.push(ObjC.unwrap(urls.objectAtIndex(i).path));
      const chosen = app.chooseFromList(paths, {withPrompt: argv[1]});
      return chosen === false ? "" : chosen[0];
    }"#;
    let output = tokio::process::Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", SCRIPT, "--"])
        .arg(&path)
        .arg(title)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }
    let chosen = String::from_utf8(output.stdout).map_err(|e| e.to_string())?;
    let chosen = chosen.trim_end_matches(['\r', '\n']);
    if chosen.is_empty() {
        return Ok(());
    }
    let output = tokio::process::Command::new("/usr/bin/open")
        .arg("-a")
        .arg(chosen)
        .arg(&path)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).into_owned())
    }
}

#[cfg(target_os = "linux")]
async fn open_with(
    path: PathBuf,
    _title: String,
    _window: tauri::WebviewWindow,
) -> Result<(), String> {
    use futures_util::StreamExt;
    use std::{collections::HashMap, os::fd::AsFd};
    use zbus::zvariant::{Fd, OwnedObjectPath, OwnedValue, Value};
    let connection = zbus::Connection::session()
        .await
        .map_err(|e| e.to_string())?;
    let proxy = zbus::Proxy::new(
        &connection,
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.OpenURI",
    )
    .await
    .map_err(|e| e.to_string())?;
    // 在发送请求前订阅响应，避免快速取消或失败发生在订阅之前。
    let token = format!("terax_{}", uuid::Uuid::new_v4().simple());
    let sender = connection
        .unique_name()
        .ok_or("portal connection has no unique name")?
        .as_str()
        .trim_start_matches(':')
        .replace('.', "_");
    let request_path = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");
    let request = zbus::Proxy::new(
        &connection,
        "org.freedesktop.portal.Desktop",
        request_path.as_str(),
        "org.freedesktop.portal.Request",
    )
    .await
    .map_err(|e| e.to_string())?;
    let mut responses = request
        .receive_signal("Response")
        .await
        .map_err(|e| e.to_string())?;
    let file = open_regular_file(&path)?;
    let options = HashMap::from([
        ("ask", Value::from(true)),
        ("handle_token", Value::from(token.as_str())),
    ]);
    let _: OwnedObjectPath = proxy
        .call("OpenFile", &("", Fd::from(file.as_fd()), options))
        .await
        .map_err(|e| e.to_string())?;
    let response = responses
        .next()
        .await
        .ok_or("application chooser disconnected")?;
    let (code, _): (u32, HashMap<String, OwnedValue>) =
        response.body().deserialize().map_err(|e| e.to_string())?;
    match code {
        0 | 1 => Ok(()),
        _ => Err("system application chooser failed".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn save_rejects_directory_without_changing_destination() {
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("copy");
        std::fs::write(&destination, b"old").unwrap();
        assert!(copy_file_atomic(directory.path(), &destination).is_err());
        assert_eq!(std::fs::read(destination).unwrap(), b"old");
    }
    #[cfg(unix)]
    #[test]
    fn save_rejects_fifo_and_symlink_without_opening_them() {
        use std::os::unix::ffi::OsStrExt;
        let directory = tempfile::tempdir().unwrap();
        let fifo = directory.path().join("fifo");
        let name = std::ffi::CString::new(fifo.as_os_str().as_bytes()).unwrap();
        // 测试只在独立临时目录创建 FIFO，读取入口必须立即拒绝。
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        let destination = directory.path().join("copy");
        assert!(copy_file_atomic(&fifo, &destination).is_err());
        let source = directory.path().join("source");
        std::fs::write(&source, b"text").unwrap();
        let link = directory.path().join("link");
        std::os::unix::fs::symlink(&source, &link).unwrap();
        assert!(copy_file_atomic(&link, &destination).is_err());
        assert!(!destination.exists());
    }
    #[test]
    fn save_preserves_bytes_and_replaces_destination() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("源文件.bin");
        let destination = directory.path().join("copy.bin");
        std::fs::write(&source, [0, 255, 13, 10]).unwrap();
        std::fs::write(&destination, b"old").unwrap();
        copy_file_atomic(&source, &destination).unwrap();
        assert_eq!(std::fs::read(&destination).unwrap(), [0, 255, 13, 10]);
        assert_eq!(std::fs::read(&source).unwrap(), [0, 255, 13, 10]);
    }
    #[test]
    fn missing_source_does_not_change_destination() {
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("copy");
        std::fs::write(&destination, b"old").unwrap();
        assert!(copy_file_atomic(&directory.path().join("missing"), &destination).is_err());
        assert_eq!(std::fs::read(destination).unwrap(), b"old");
    }

    #[test]
    fn staged_webview_download_redirects_out_of_downloads_and_matches_on_finish() {
        let staging_root = tempfile::tempdir().unwrap();
        let state = WebviewDownloadState::with_root(staging_root.path().to_path_buf());

        let mut destination = PathBuf::from("/Users/test/Downloads/report.docx");
        let entry = state
            .stage_request("blob:http://tauri.localhost/abc", &mut destination)
            .unwrap();
        assert!(destination.starts_with(staging_root.path()));
        assert_eq!(entry.filename, "report.docx");
        assert_eq!(destination, entry.staging_path);

        std::fs::write(&entry.staging_path, b"docx-bytes").unwrap();
        // 模拟 macOS WKWebView 回调中 path 为 None 的场景，应按 url 匹配并取出暂存项。
        let finished = state
            .take_finished("blob:http://tauri.localhost/abc", None)
            .unwrap();
        assert_eq!(finished.staging_path, entry.staging_path);

        let target_dir = tempfile::tempdir().unwrap();
        let saved_path = target_dir.path().join("final.docx");
        finalize_staged_download(&finished.staging_path, &saved_path).unwrap();
        assert_eq!(std::fs::read(&saved_path).unwrap(), b"docx-bytes");
    }

    #[test]
    fn staged_webview_download_sanitizes_invalid_filenames_and_cleans_up_pending() {
        let staging_root = tempfile::tempdir().unwrap();
        let state = WebviewDownloadState::with_root(staging_root.path().to_path_buf());

        let mut invalid = PathBuf::from("..");
        let entry = state
            .stage_request("blob:http://tauri.localhost/invalid", &mut invalid)
            .unwrap();
        assert_eq!(entry.filename, DEFAULT_DOWNLOAD_FILENAME);
        assert!(entry.staging_dir.exists());

        let mut illegal = PathBuf::from("dir/a:b?c*.pdf.");
        let sanitized = state
            .stage_request("blob:http://tauri.localhost/illegal", &mut illegal)
            .unwrap();
        assert_eq!(sanitized.filename, "abc.pdf");
        // 模拟符号链接或短路径前缀差异时，仍能通过唯一 UUID 目录与文件名命中。
        let aliased = PathBuf::from("/private/tmp/terax-downloads")
            .join(sanitized.staging_dir.file_name().unwrap())
            .join(&sanitized.filename);
        let matched = state
            .take_finished("blob:http://tauri.localhost/other", Some(&aliased))
            .unwrap();
        assert_eq!(matched.staging_path, sanitized.staging_path);
        let _ = std::fs::remove_dir_all(&sanitized.staging_dir);

        state.cleanup_pending();
        assert!(!entry.staging_dir.exists());
    }
}
