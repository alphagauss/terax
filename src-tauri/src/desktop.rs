//! Terax Tauri 后端入口。
//!
//! 本模块注册原生命令、共享状态和插件，并建立 WebView 与系统能力之间的边界。

use crate::adapters::tauri as commands;
use crate::{fullscreen, menu, modules};

use modules::screenshots;
use modules::{
    agent, ai_sessions, app_data, auxiliary_window, external_agent, fs, git, history, lsp,
    markdown_images, notifications, open_with, pty, python, remote, secrets, shared_store, shell,
    transfers, workspace, workspace_process, workspace_runtime,
};
use std::sync::{Arc, Mutex};
use tauri::{Manager, PhysicalPosition, PhysicalSize, State};
use tauri_plugin_window_state::{StateFlags, WindowExt};

/// Drained on first read so HMR / re-mounts can't replay the launch dir.
#[derive(Default)]
struct LaunchDir(Mutex<Option<String>>);

#[tauri::command]
fn get_launch_dir(state: State<'_, LaunchDir>) -> Option<String> {
    state.0.lock().expect("LaunchDir mutex poisoned").take()
}

/// 启动 Terax 原生进程并注册共享状态、插件和全部 IPC 命令。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    terax_core::runtime::set_runtime(tauri::async_runtime::handle().inner().clone());
    #[cfg(windows)]
    {
        let args: Vec<String> = std::env::args().collect();
        if args.get(1).map(String::as_str) == Some("__terax_notify") {
            if let (Some(agent), Some(event)) = (args.get(2), args.get(3)) {
                agent::emit_conout_marker(agent, event);
            }
            use std::io::Write;
            let mut out = std::io::stdout();
            let _ = out.write_all(b"{}");
            let _ = out.flush();
            std::process::exit(0);
        }
    }

    let request = workspace_process::parse_args(std::env::args().skip(1)).unwrap_or_else(|error| {
        eprintln!("Terax startup error: {error}");
        std::process::exit(2);
    });
    let workspace_dir =
        app_data::directory(app_data::Directory::Workspaces).unwrap_or_else(|error| {
            eprintln!("Terax startup error: {error}");
            std::process::exit(2);
        });
    let workspace_process = match workspace_process::initialize(&workspace_dir, request) {
        Ok(workspace_process::InitializeOutcome::Opened(state)) => *state,
        Ok(workspace_process::InitializeOutcome::ActivatedExisting) => std::process::exit(0),
        Err(error) => {
            eprintln!("Terax startup error: {error}");
            std::process::exit(2);
        }
    };
    if let Err(error) = workspace_runtime::register_window(&workspace_process) {
        eprintln!("Terax Workspace runtime registration failed: {error}");
    }
    let cli_dir = workspace_process.bootstrap().launch_dir.clone();
    let window_geometry = workspace_process.bootstrap().window_geometry;
    let show_loading_window =
        workspace_process::should_show_loading_window(&workspace_process.bootstrap().env);
    let window_state_path = app_data::directory(app_data::Directory::WindowState)
        .map(|directory| directory.join(&workspace_process.bootstrap().window_state_filename))
        .unwrap_or_else(|error| {
            eprintln!("Terax startup error: {error}");
            std::process::exit(2);
        });
    if let Some(parent) = window_state_path.parent() {
        std::fs::create_dir_all(parent).unwrap_or_else(|error| {
            eprintln!("Terax startup error: create {}: {error}", parent.display());
            std::process::exit(2);
        });
    }
    let restore_window_state = shared_store::shared_store_read("settings".to_string())
        .ok()
        .and_then(|settings| settings.get("restoreWindowState").and_then(|v| v.as_bool()))
        .unwrap_or(true);
    let has_window_state = restore_window_state && window_state_path.exists();
    let window_state_flags = StateFlags::all() & !StateFlags::VISIBLE;
    workspace::init_launch_cwd(cli_dir.as_deref());

    let builder = tauri::Builder::default();
    let builder = builder.plugin(tauri_plugin_clipboard_manager::init());
    builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // 不恢复 VISIBLE；且由 setup 按 restoreWindowState 偏好决定是否恢复主窗口位置与尺寸。
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_filename(window_state_path.to_string_lossy().into_owned())
                // 每个进程只恢复完整 Workspace 窗口，辅助窗口始终按业务定义定位。
                .with_filter(|label| label == "main")
                .with_state_flags(window_state_flags)
                .skip_initial_state("main")
                .build(),
        )
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_os::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(tauri_plugin_log::log::LevelFilter::Info)
                .clear_targets()
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Folder {
                        path: app_data::directory(app_data::Directory::Logs).unwrap_or_else(
                            |error| {
                                eprintln!("Terax startup error: {error}");
                                std::process::exit(2);
                            },
                        ),
                        file_name: None,
                    },
                ))
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            // Localized native menu bar, built from the persisted `language`
            // preference. No-op off macOS.
            #[cfg(target_os = "macos")]
            {
                let _ = menu::build_menu(app.handle());
            }
            app.manage(commands::store::SharedStoreState::new(app.handle())?);
            app.manage(workspace_runtime::WorkspaceRuntimeState::new(app.handle())?);
            // 主窗口在配置中标记为 create: false，在此统一挂载 on_download 拦截器。
            for window_config in app.config().app.windows.iter().filter(|w| !w.create) {
                tauri::WebviewWindowBuilder::from_config(app.handle(), window_config)?
                    .on_download(crate::modules::file_actions::handle_webview_download)
                    .build()?;
            }
            if restore_window_state && window_geometry.is_none() {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.restore_state(window_state_flags);
                }
            }
            remote::start_workspace_connection(app.handle().clone());
            Ok(())
        })
        .manage(crate::modules::file_actions::WebviewDownloadState::default())
        .manage(pty::PtyState::default())
        .manage(workspace_process)
        .manage(auxiliary_window::AuxiliaryWindowState::default())
        .manage(notifications::NotificationState::default())
        .manage(screenshots::ScreenshotState::default())
        .manage(ai_sessions::AiSessionsState::default())
        .manage(terax_http::HttpState::default())
        .manage(remote::RemoteState::default())
        .manage(shell::ShellState::default())
        .manage(terax_transfers::TransferState::default())
        .manage(secrets::SecretsState::default())
        .manage(fs::watch::FsWatchState::default())
        .manage(fs::properties::FilePropertiesState::default())
        .manage(history::HistoryState::default())
        .manage(Arc::new(lsp::LspState::default()))
        .manage(markdown_images::MarkdownImageState::default())
        .manage(fs::grep::ContentSearchState::default())
        .manage(fs::search::PathSearchState::default())
        .manage(fs::agent::AgentFileState::default())
        .manage({
            let registry = workspace::WorkspaceRegistry::default();
            workspace::bootstrap_registry(&registry);
            if let Some(ref launch_dir) = cli_dir {
                let _ = registry.authorize(launch_dir);
            }
            registry
        })
        .manage(LaunchDir(Mutex::new(cli_dir)))
        .manage(fullscreen::FullscreenState::default())
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)]
            crate::modules::editor_menu::editor_menu_connect,
            #[cfg(windows)]
            crate::modules::editor_menu::editor_menu_disconnect,
            #[cfg(windows)]
            crate::modules::editor_menu::editor_menu_finish,
            commands::net::http_prepare_file,
            commands::net::http_file_request,
            commands::net::http_release_file,
            screenshots::screenshot_status,
            screenshots::screenshot_configure,
            screenshots::screenshot_start,
            screenshots::screenshot_frame,
            screenshots::screenshot_image,
            screenshots::screenshot_present,
            screenshots::screenshot_cancel,
            screenshots::screenshot_export,
            pty::pty_open,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_close,
            pty::pty_close_all,
            pty::pty_has_running_tasks,
            pty::pty_has_foreground_job,
            pty::pty_shell_name,
            pty::pty_list_shells,
            remote::commands::ssh_runtime_connect,
            remote::commands::ssh_runtime_disconnect,
            remote::commands::ssh_runtime_snapshot,
            remote::commands::ssh_traffic_snapshot,
            remote::commands::ssh_health_snapshot,
            remote::commands::ssh_capabilities_snapshot,
            remote::commands::ssh_capabilities_reprobe,
            remote::commands::ssh_runtime_wake,
            remote::commands::ssh_runtime_set_foreground,
            remote::commands::ssh_confirm_host_key,
            remote::commands::ssh_pending_host_key,
            remote::commands::ssh_import_config,
            remote::commands::ssh_tunnel_start,
            remote::commands::ssh_tunnel_stop,
            remote::commands::ssh_tunnel_update,
            remote::commands::ssh_tunnel_list,
            transfers::commands::transfer_enqueue,
            transfers::commands::transfer_sync_preview,
            transfers::commands::transfer_sync_settings,
            transfers::commands::transfer_resolve_conflict,
            transfers::commands::transfer_ignore_failure,
            transfers::commands::transfer_retry_failure,
            transfers::commands::transfer_list,
            transfers::commands::transfer_pause,
            transfers::commands::transfer_resume,
            transfers::commands::transfer_cancel,
            transfers::commands::transfer_retry,
            transfers::commands::transfer_remove,
            transfers::commands::transfer_clear_completed,
            transfers::commands::transfer_clear_all,
            commands::tree::list_subdirs,
            commands::tree::fs_read_dir,
            commands::files::fs_read_file,
            commands::files::fs_sync_file,
            commands::files::fs_read_binary,
            commands::files::fs_read_binary_raw,
            commands::files::fs_file_version,
            commands::files::fs_write_file,
            commands::files::fs_write_file_checked,
            commands::files::fs_stat,
            crate::modules::file_actions::file_save_as,
            crate::modules::file_actions::text_save_as,
            crate::modules::clipboard_files::clipboard_read_files,
            crate::modules::clipboard_images::clipboard_write_image,
            crate::modules::file_actions::file_open_with,
            commands::files::fs_canonicalize,
            fs::properties::fs_properties_get,
            fs::properties::fs_properties_scan,
            fs::properties::fs_properties_scan_cancel,
            markdown_images::markdown_image_prepare,
            markdown_images::markdown_image_release,
            markdown_images::markdown_image_save_as,
            commands::mutate::fs_create_file,
            commands::mutate::fs_create_dir,
            commands::mutate::fs_rename,
            commands::mutate::fs_delete,
            commands::mutate::fs_trash,
            commands::mutate::fs_copy,
            commands::mutate::fs_paste,
            fs::watch::fs_watch_add,
            fs::watch::fs_watch_remove,
            lsp::lsp_detect,
            lsp::lsp_host_pid,
            lsp::lsp_resolve_root,
            lsp::lsp_spawn,
            lsp::lsp_send,
            lsp::lsp_kill,
            commands::search::fs_search,
            commands::search::fs_content_search,
            commands::search::fs_glob,
            commands::agent::agent_read_workspace_instruction,
            commands::agent::agent_file_read,
            commands::agent::agent_file_find,
            commands::agent::agent_file_grep,
            commands::agent::agent_file_prepare_mutation,
            commands::agent::agent_file_commit_mutation,
            commands::agent::agent_file_clear_mutation,
            commands::agent::agent_file_clear_owner,
            commands::agent::agent_file_operation,
            git::commands::git_resolve_repo,
            git::commands::git_panel_snapshot,
            git::commands::git_panel_diff_stats,
            git::commands::git_status,
            git::commands::git_diff,
            git::commands::git_quick_diff_baseline,
            git::commands::git_diff_content,
            git::commands::git_stage,
            git::commands::git_unstage,
            git::commands::git_discard,
            git::commands::git_commit,
            git::commands::git_undo_commit,
            git::commands::git_fetch,
            git::commands::git_cancel_remote_operation,
            git::commands::git_pull_ff_only,
            git::commands::git_push,
            git::commands::git_log,
            git::commands::git_file_history,
            git::commands::git_show_commit,
            git::commands::git_commit_message,
            git::commands::git_commit_files,
            git::commands::git_commit_file_diff,
            git::commands::git_remote_url,
            git::commands::git_list_branches,
            git::commands::git_checkout_branch,
            git::commands::git_checkout_tag,
            commands::shell::shell_run_command,
            commands::shell::shell_environment,
            commands::shell::shell_exec,
            commands::shell::shell_process,
            commands::shell::shell_list,
            commands::shell::shell_clear_owner,
            commands::shell::shell_open_execution,
            commands::shell::shell_close_execution,
            commands::shell::shell_stop_execution,
            commands::shell::shell_stop_task,
            commands::shell::shell_stop_active,
            external_agent::external_agent_list,
            external_agent::external_agent_run,
            external_agent::external_agent_cancel,
            commands::workspace::wsl_list_distros,
            commands::workspace::wsl_default_distro,
            commands::workspace::wsl_capabilities_probe,
            commands::workspace::wsl_home,
            commands::workspace::workspace_authorize,
            commands::workspace::workspace_prepare_default_root,
            commands::workspace::workspace_current_dir,
            workspace_process::get_workspace_bootstrap,
            workspace_process::spawn_workspace_process,
            workspace_runtime::workspace_runtime_list_temporary_windows,
            workspace_runtime::workspace_runtime_send_page,
            workspace_runtime::workspace_runtime_spawn_with_page,
            workspace_runtime::workspace_runtime_take_messages,
            commands::sessions::ai_sessions_list,
            commands::sessions::ai_session_read,
            commands::sessions::ai_sessions_search,
            commands::sessions::ai_session_commit,
            commands::sessions::ai_session_revise_history,
            commands::sessions::ai_session_delete,
            commands::sessions::ai_agent_delete,
            commands::sessions::ai_session_run_acquire,
            commands::sessions::ai_session_run_release,
            commands::store::shared_store_read,
            commands::store::shared_store_snapshot,
            commands::store::shared_store_set,
            commands::store::shared_store_delete,
            commands::store::shared_store_mutate,
            commands::store::shared_store_revision,
            open_with::open_with_register,
            open_with::open_with_unregister,
            get_launch_dir,
            fullscreen::toggle_fullscreen,
            fullscreen::set_fullscreen,
            auxiliary_window::open_auxiliary_window,
            auxiliary_window::show_auxiliary_window,
            auxiliary_window::get_auxiliary_window_request,
            auxiliary_window::set_auxiliary_window_appearance,
            agent::agent_enable_hooks,
            notifications::notification_prepare,
            notifications::notification_send,
            notifications::notification_get_activation,
            notifications::notification_ack_activation,
            agent::agent_disable_hooks,
            agent::agent_hooks_status,
            commands::secrets::secrets_get,
            commands::secrets::secrets_set,
            commands::secrets::secrets_delete,
            commands::secrets::secrets_get_all,
            commands::network::network_validate_proxy,
            commands::network::network_system_proxy_revision,
            commands::net::http_request,
            commands::net::http_cancel,
            history::history_suggest,
            history::history_commands,
            history::history_record,
            history::history_list,
            python::python_list_interpreters,
            python::python_probe_interpreter,
            menu::apply_menu_language,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |app, event| {
            if let tauri::RunEvent::WindowEvent { label, event, .. } = &event {
                if label == "screenshot" {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        screenshots::close_requested(app);
                    }
                }
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    #[cfg(windows)]
                    crate::modules::editor_menu::window_destroyed(label);
                    app.state::<terax_http::HttpState>().cancel_owner(label);
                }
                if label == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                    screenshots::shutdown(app);
                    auxiliary_window::destroy_all_auxiliary_windows(app);
                }
                if label == "screenshot" && matches!(event, tauri::WindowEvent::Destroyed) {
                    screenshots::window_destroyed(app);
                }
            }
            if let tauri::RunEvent::Ready = event {
                screenshots::initialize(app);
                if let Some(main) = app.get_webview_window("main") {
                    if let Some(geometry) = window_geometry {
                        let _ = main.set_size(PhysicalSize::new(geometry.width, geometry.height));
                        let _ = main.set_position(PhysicalPosition::new(geometry.x, geometry.y));
                    } else if !has_window_state {
                        if let Some(geometry) = workspace_process::fitted_window_geometry(&main) {
                            let _ =
                                main.set_size(PhysicalSize::new(geometry.width, geometry.height));
                            let _ =
                                main.set_position(PhysicalPosition::new(geometry.x, geometry.y));
                        }
                    }
                    if show_loading_window {
                        let _ = main.show();
                    }
                }
            }
            // 进程退出不保证析构，先有界等待受管命令清理，尤其是 WSL 与 SSH 的异步终止。
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<shell::ShellState>() {
                    match tauri::async_runtime::block_on(async {
                        tokio::time::timeout(std::time::Duration::from_secs(5), state.shutdown())
                            .await
                    }) {
                        Ok(Ok(())) => {}
                        Ok(Err(error)) => log::warn!("cannot clean up Agent processes: {error}"),
                        Err(_) => log::warn!("Agent process cleanup timed out during exit"),
                    }
                }
                if let Some(state) = app.try_state::<workspace_process::WorkspaceProcessState>() {
                    if let Err(error) = workspace_runtime::unregister_window(&state) {
                        log::warn!("cannot unregister Workspace runtime window: {error}");
                    }
                }
                if let Some(state) = app.try_state::<Arc<lsp::LspState>>() {
                    state.shutdown();
                }
                if let Some(state) =
                    app.try_state::<crate::modules::file_actions::WebviewDownloadState>()
                {
                    state.cleanup_pending();
                }
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                let paths = urls
                    .iter()
                    .filter_map(|url| url.to_file_path().ok())
                    .collect::<Vec<_>>();
                if let Err(error) = workspace_process::route_local_open_paths(paths) {
                    log::warn!("could not open system paths: {error}");
                }
            }
        });
}
