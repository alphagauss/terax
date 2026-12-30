//! Git 操作集成测试。
//!
//! 使用真实临时仓库锁定工作区授权、状态解析和 HEAD Quick Diff 基线不变量。

mod common;

use common::{git_available, GitRepoFixture};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use tempfile::TempDir;
use terax_core::modules::fs::to_canon;
use terax_core::modules::workspace::{WorkspaceEnv, WorkspaceRegistry};
use terax_git::errors::GitError;
use terax_git::operations;
use terax_git::types::{DiscardEntry, GitDiffSide, GitQuickDiffBaseline};

fn skip_if_no_git() -> bool {
    if !git_available() {
        eprintln!("skipping: git not on PATH");
        return true;
    }
    false
}

fn git_stdout(fx: &GitRepoFixture, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(&fx.repo_path)
        .output()
        .expect("git on PATH");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn panel_diff_stats(
    fx: &GitRepoFixture,
) -> terax_git::errors::Result<terax_git::types::GitPanelDiffStats> {
    let status = operations::status(&fx.registry, &fx.repo_str(), &fx.workspace)?;
    operations::panel_diff_stats(&fx.registry, &fx.repo_str(), &fx.workspace, &status)
}

#[test]
fn remote_actions_reject_concurrent_calls_do_not_retry_and_leave_reads_offline() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let origin = TempDir::new().unwrap();
    assert!(Command::new("git")
        .args(["init", "--bare", "-q"])
        .arg(origin.path())
        .status()
        .unwrap()
        .success());
    fx.write_file("file.txt", "seed\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-qm", "seed"]);
    fx.run_git(&["remote", "add", "origin", &to_canon(origin.path())]);
    fx.run_git(&["push", "-qu", "origin", "main"]);
    fx.write_file("file.txt", "next\n");
    fx.run_git(&["commit", "-qam", "next"]);
    let hook = fx.repo_path.join(".git/hooks/pre-push");
    std::fs::write(&hook,
        "#!/bin/sh\nprintf 'push\\n' >>.git/push-calls\n: >.git/push-started\ni=0\nwhile [ ! -f .git/push-release ] && [ \"$i\" -lt 1000 ]; do sleep 0.01; i=$((i+1)); done\nexit 1\n"
    ).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    std::thread::scope(|scope| {
        let first = scope
            .spawn(|| operations::push(&fx.registry, &fx.repo_str(), &fx.workspace, None, None));
        let started = Instant::now();
        let marker = fx.repo_path.join(".git/push-started");
        while !marker.exists() && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(10));
        }
        let entered_hook = marker.exists();
        let duplicate = operations::fetch(&fx.registry, &fx.repo_str(), &fx.workspace, None, None);
        std::fs::write(fx.repo_path.join(".git/push-release"), "release").unwrap();
        assert!(first.join().unwrap().is_err());
        assert!(entered_hook, "push never reached the test hook");
        assert!(matches!(duplicate, Err(GitError::RemoteOperationBusy)));
    });
    assert_eq!(
        std::fs::read_to_string(fx.repo_path.join(".git/push-calls")).unwrap(),
        "push\n"
    );
    // 真实 Git hook 的子进程也必须被终止，不能只让调用方停止等待。
    std::fs::remove_file(fx.repo_path.join(".git/push-started")).unwrap();
    std::fs::write(&hook, "#!/bin/sh\n(sleep 3; printf alive >.git/child-survived) &\n: >.git/push-started\nsleep 30\n").unwrap();
    let operation_id = uuid::Uuid::new_v4().to_string();
    std::thread::scope(|scope| {
        let running = scope.spawn(|| {
            operations::push(
                &fx.registry,
                &fx.repo_str(),
                &fx.workspace,
                Some(&operation_id),
                None,
            )
        });
        let started = Instant::now();
        while !fx.repo_path.join(".git/push-started").exists()
            && started.elapsed() < Duration::from_secs(10)
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(fx.repo_path.join(".git/push-started").exists());
        assert!(!terax_git::network::cancel(
            &WorkspaceEnv::Ssh {
                profile_id: "unrelated".into()
            },
            &operation_id
        )
        .unwrap());
        assert!(terax_git::network::cancel(&fx.workspace, &operation_id).unwrap());
        assert!(matches!(running.join().unwrap(), Err(GitError::Cancelled)));
    });
    assert!(!terax_git::network::cancel(&fx.workspace, &operation_id).unwrap());
    std::thread::sleep(Duration::from_secs(3));
    assert!(
        !fx.repo_path.join(".git/child-survived").exists(),
        "Git descendant escaped cancellation"
    );
    // 失败后释放原生防重入，后续显式获取可以正常执行。
    operations::fetch(&fx.registry, &fx.repo_str(), &fx.workspace, None, None).unwrap();
    fx.run_git(&[
        "remote",
        "set-url",
        "origin",
        &to_canon(origin.path().join("missing")),
    ]);
    // origin 已不可访问，展示读取仍只依赖工作树及现有引用。
    let snapshot =
        operations::panel_snapshot(&fx.registry, &fx.repo_str(), &fx.workspace, true).unwrap();
    assert_eq!(snapshot.status.unwrap().ahead, 1);
    assert_eq!(
        operations::log(&fx.registry, &fx.repo_str(), 40, 0, &fx.workspace)
            .unwrap()
            .len(),
        2
    );
    panel_diff_stats(&fx).unwrap();
}

#[test]
fn local_network_progress_uses_real_git_stages_without_changing_results() {
    use std::sync::{Arc, Mutex};
    use terax_core::events::OutputSink;
    use terax_git::types::{GitProgress, GitProgressStage};

    if skip_if_no_git() {
        return;
    }
    let source = GitRepoFixture::new();
    let target = GitRepoFixture::new();
    let origin = TempDir::new().unwrap();
    assert!(Command::new("git")
        .args(["init", "--bare", "-q"])
        .arg(origin.path())
        .status()
        .unwrap()
        .success());
    source.write_file("file.txt", "seed\n");
    source.run_git(&["add", "."]);
    source.run_git(&["commit", "-qm", "seed"]);
    source.run_git(&["remote", "add", "origin", &to_canon(origin.path())]);
    source.run_git(&["push", "-qu", "origin", "main"]);
    target.run_git(&["remote", "add", "origin", &to_canon(origin.path())]);

    let events = Arc::new(Mutex::new(Vec::<Option<GitProgress>>::new()));
    let output = events.clone();
    let sink = OutputSink::new(move |event| {
        output.lock().unwrap().push(event);
        // 模拟面板接收失败，Git 仍应完成并返回真实结果。
        Err("view closed".into())
    });
    operations::fetch(
        &target.registry,
        &target.repo_str(),
        &target.workspace,
        None,
        Some(sink.clone()),
    )
    .unwrap();
    // 小包可能省略接收与解包输出，按实际报告的计数阶段验证。
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .flatten()
        .any(|event| event.stage == GitProgressStage::Counting && event.percent == 100));
    assert_eq!(events.lock().unwrap().last(), Some(&None));
    target.run_git(&["checkout", "-q", "-B", "main", "--track", "origin/main"]);

    events.lock().unwrap().clear();
    source.write_file("file.txt", "next\n");
    source.run_git(&["commit", "-qam", "next"]);
    operations::push(
        &source.registry,
        &source.repo_str(),
        &source.workspace,
        None,
        Some(sink.clone()),
    )
    .unwrap();
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .flatten()
        .any(|event| event.stage == GitProgressStage::Writing && event.percent == 100));
    events.lock().unwrap().clear();
    target.run_git(&["config", "fetch.unpackLimit", "1"]);
    operations::pull_ff_only(
        &target.registry,
        &target.repo_str(),
        &target.workspace,
        None,
        Some(sink.clone()),
    )
    .unwrap();
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .flatten()
        .any(|event| event.stage == GitProgressStage::Receiving));
    assert_eq!(
        std::fs::read_to_string(target.repo_path.join("file.txt")).unwrap(),
        "next\n"
    );

    target.run_git(&[
        "remote",
        "set-url",
        "origin",
        &to_canon(origin.path().join("missing")),
    ]);
    let error = operations::fetch(
        &target.registry,
        &target.repo_str(),
        &target.workspace,
        None,
        Some(sink),
    )
    .unwrap_err();
    assert!(
        matches!(error, GitError::CommandFailed { detail, .. } if detail.contains("does not appear to be a git repository"))
    );
}

#[test]
fn resolve_repo_returns_none_outside_repo() {
    if skip_if_no_git() {
        return;
    }
    let tmp = TempDir::new().unwrap();
    let canonical = std::fs::canonicalize(tmp.path()).unwrap();
    let registry = WorkspaceRegistry::default();
    registry.authorize(&canonical).unwrap();

    let info = operations::resolve_repo(&registry, &to_canon(&canonical), &WorkspaceEnv::Local)
        .expect("resolve_repo");
    assert!(info.is_none());
}

#[test]
fn resolve_repo_returns_branch_for_real_repo() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("seed.txt", "seed\n");
    fx.run_git(&["add", "seed.txt"]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);

    let info = operations::resolve_repo(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("resolve_repo")
        .expect("repo present");
    assert_eq!(info.branch, "main");
    assert!(info.upstream.is_none());
    assert!(!info.is_detached);
}

#[test]
fn resolve_repo_returns_branch_for_unborn_head() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let info = operations::resolve_repo(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("resolve_repo")
        .expect("repo present even without commits");
    assert_eq!(info.branch, "main");
    assert!(info.upstream.is_none());
    assert!(!info.is_detached);
}

#[test]
fn quick_diff_baseline_reads_head_instead_of_worktree() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("src/main.ts", "const value = 1;\n");
    fx.run_git(&["add", "src/main.ts"]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);
    fx.write_file("src/main.ts", "const value = 2;\n");

    let path = to_canon(fx.repo_path.join("src/main.ts"));
    let baseline = operations::quick_diff_baseline(&fx.registry, &path, &fx.workspace)
        .expect("quick diff baseline");
    let GitQuickDiffBaseline::Text {
        repo_root,
        relative_path,
        head_sha,
        content,
    } = baseline
    else {
        panic!("tracked text file should have a baseline");
    };

    assert_eq!(content, "const value = 1;\n");
    assert_eq!(relative_path, "src/main.ts");
    assert_eq!(repo_root, fx.repo_str());
    assert!(head_sha.is_some());
}

#[test]
fn quick_diff_baseline_uses_empty_content_for_unborn_files() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("new.txt", "new\n");
    let path = to_canon(fx.repo_path.join("new.txt"));

    let baseline = operations::quick_diff_baseline(&fx.registry, &path, &fx.workspace)
        .expect("quick diff baseline");

    let GitQuickDiffBaseline::Text {
        head_sha, content, ..
    } = baseline
    else {
        panic!("new text file should have an empty HEAD baseline");
    };
    assert_eq!(content, "");
    assert!(head_sha.is_none());
}

#[test]
fn quick_diff_baseline_uses_empty_content_for_files_added_after_head() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("seed.txt", "seed\n");
    fx.run_git(&["add", "seed.txt"]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);
    fx.write_file("new.txt", "new\n");
    fx.run_git(&["add", "new.txt"]);
    let path = to_canon(fx.repo_path.join("new.txt"));

    let baseline = operations::quick_diff_baseline(&fx.registry, &path, &fx.workspace)
        .expect("quick diff baseline");
    let GitQuickDiffBaseline::Text {
        head_sha, content, ..
    } = baseline
    else {
        panic!("added text file should have an empty HEAD baseline");
    };

    assert_eq!(content, "");
    assert!(head_sha.is_some());
}

#[test]
fn quick_diff_baseline_excludes_ignored_files_but_preserves_tracked_files() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file(".gitignore", "logs/\n");
    fx.write_file("logs/app.log", "log entry\n");
    let path = to_canon(fx.repo_path.join("logs/app.log"));

    // 忽略规则在首次提交前后都生效；强制加入索引后仍应提供新增基线。
    for committed in [false, true] {
        if committed {
            fx.run_git(&["add", ".gitignore"]);
            fx.run_git(&["commit", "-q", "-m", "seed"]);
        }
        let baseline = operations::quick_diff_baseline(&fx.registry, &path, &fx.workspace)
            .expect("ignored baseline");
        assert!(matches!(baseline, GitQuickDiffBaseline::Ignored));
    }

    fx.run_git(&["add", "-f", "logs/app.log"]);
    let baseline = operations::quick_diff_baseline(&fx.registry, &path, &fx.workspace)
        .expect("staged baseline");
    assert!(matches!(baseline, GitQuickDiffBaseline::Text { content, .. } if content.is_empty()));

    fx.run_git(&["commit", "-q", "-m", "track log"]);
    fx.write_file("logs/app.log", "log entry\nnew entry\n");
    let baseline = operations::quick_diff_baseline(&fx.registry, &path, &fx.workspace)
        .expect("tracked baseline");
    assert!(
        matches!(baseline, GitQuickDiffBaseline::Text { content, .. } if content == "log entry\n")
    );
}

#[test]
fn quick_diff_baseline_rejects_untracked_binary_and_oversized_files() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    std::fs::write(fx.repo_path.join("binary.bin"), [0, 1, 2]).expect("write binary");
    fx.write_file("large.txt", &"x".repeat(2 * 1024 * 1024 + 1));

    for path in ["binary.bin", "large.txt"] {
        let path = to_canon(fx.repo_path.join(path));
        let baseline = operations::quick_diff_baseline(&fx.registry, &path, &fx.workspace)
            .expect("quick diff baseline");
        assert!(matches!(baseline, GitQuickDiffBaseline::Unsupported));
    }
}

#[cfg(unix)]
#[test]
fn quick_diff_baseline_does_not_follow_untracked_symlinks() {
    use std::os::unix::fs::symlink;

    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let outside = TempDir::new().expect("outside tempdir");
    let target = outside.path().join("secret.txt");
    std::fs::write(&target, "secret\n").expect("write outside target");
    fx.write_file("tracked.txt", "tracked\n");
    fx.run_git(&["add", "tracked.txt"]);
    fx.run_git(&["commit", "-qm", "seed"]);

    for (name, target) in [
        ("outside-link.txt", target),
        ("inside-link.txt", fx.repo_path.join("tracked.txt")),
    ] {
        let link = fx.repo_path.join(name);
        symlink(target, &link).expect("create symlink");
        let baseline =
            operations::quick_diff_baseline(&fx.registry, &to_canon(link), &fx.workspace)
                .expect("quick diff baseline");
        assert!(matches!(baseline, GitQuickDiffBaseline::Unsupported));
    }
}

#[test]
fn quick_diff_baseline_ignores_oversized_head_content() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("large.txt", &"x".repeat(2 * 1024 * 1024 + 1));
    fx.run_git(&["add", "large.txt"]);
    fx.run_git(&["commit", "-q", "-m", "large"]);
    let path = to_canon(fx.repo_path.join("large.txt"));

    let baseline = operations::quick_diff_baseline(&fx.registry, &path, &fx.workspace)
        .expect("quick diff baseline");

    assert!(matches!(baseline, GitQuickDiffBaseline::Unsupported));
}

#[test]
fn status_on_empty_repo_has_no_files() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let snap = operations::status(&fx.registry, &fx.repo_str(), &fx.workspace).expect("status");
    assert_eq!(snap.branch, "main");
    assert!(snap.head_sha.is_none());
    assert!(snap.changed_files.is_empty());
    assert_eq!(snap.ahead, 0);
    assert_eq!(snap.behind, 0);
}

#[test]
fn graph_revision_ignores_worktree_and_tracks_graph_inputs() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let empty = operations::graph_revision(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("empty graph revision");

    fx.write_file("untracked.txt", "worktree only\n");
    let worktree = operations::graph_revision(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("worktree graph revision");
    assert_eq!(worktree, empty);

    fx.run_git(&["add", "untracked.txt"]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);
    let committed = operations::graph_revision(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("committed graph revision");
    assert_ne!(committed, empty);

    fx.run_git(&["branch", "other"]);
    let before_checkout = operations::graph_revision(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("pre-checkout graph revision");
    fx.run_git(&["checkout", "-q", "other"]);
    let after_checkout = operations::graph_revision(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("post-checkout graph revision");
    assert_ne!(after_checkout, before_checkout);

    fx.run_git(&["tag", "v1"]);
    let tagged = operations::graph_revision(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("tagged graph revision");
    assert_ne!(tagged, after_checkout);
}

#[test]
fn status_lists_untracked_file() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("hello.txt", "hi\n");
    let snap = operations::status(&fx.registry, &fx.repo_str(), &fx.workspace).expect("status");
    let entry = snap
        .changed_files
        .iter()
        .find(|f| f.path == "hello.txt")
        .expect("hello.txt in changed_files");
    assert!(entry.untracked);
    assert!(!entry.staged);
}

#[test]
fn stage_then_commit_produces_log_entry() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "alpha\n");
    operations::stage(
        &fx.registry,
        &fx.repo_str(),
        &["a.txt".into()],
        &fx.workspace,
    )
    .expect("stage");

    let snap = operations::status(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();
    let entry = snap
        .changed_files
        .iter()
        .find(|f| f.path == "a.txt")
        .expect("a.txt staged");
    assert!(entry.staged);
    assert!(!entry.untracked);

    let commit =
        operations::commit(&fx.registry, &fx.repo_str(), "add a", &fx.workspace).expect("commit");
    assert_eq!(commit.summary, "add a");
    assert_eq!(commit.commit_sha.len(), 40);

    let entries = operations::log(&fx.registry, &fx.repo_str(), 10, 0, &fx.workspace).expect("log");
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].sha, commit.commit_sha);
    assert_eq!(entries[0].subject, "add a");
    assert!(entries[0]
        .refs
        .iter()
        .any(|reference| reference.label.contains("main")));

    let snap = operations::status(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();
    assert_eq!(snap.head_sha.as_deref(), Some(commit.commit_sha.as_str()));
}

#[test]
fn undo_commit_moves_head_and_keeps_changes_staged() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "v1\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "v1"]);
    let first = operations::log(&fx.registry, &fx.repo_str(), 1, 0, &fx.workspace).unwrap()[0]
        .sha
        .clone();

    fx.write_file("a.txt", "v2\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "v2"]);
    let second = operations::log(&fx.registry, &fx.repo_str(), 1, 0, &fx.workspace).unwrap()[0]
        .sha
        .clone();

    operations::undo_commit(&fx.registry, &fx.repo_str(), &second, &fx.workspace)
        .expect("undo_commit");

    let status = operations::status(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();
    assert_eq!(status.head_sha.as_deref(), Some(first.as_str()));
    let changed = status
        .changed_files
        .iter()
        .find(|file| file.path == "a.txt")
        .expect("undone commit remains staged");
    assert!(changed.staged);
    assert!(!changed.unstaged);
}

#[test]
fn undo_commit_rejects_a_stale_expected_head() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    for version in 1..=3 {
        fx.write_file("a.txt", &format!("v{version}\n"));
        fx.run_git(&["add", "a.txt"]);
        fx.run_git(&["commit", "-q", "-m", &format!("v{version}")]);
    }
    let entries = operations::log(&fx.registry, &fx.repo_str(), 3, 0, &fx.workspace).unwrap();
    let current = entries[0].sha.clone();
    let stale = entries[1].sha.clone();

    let error = operations::undo_commit(&fx.registry, &fx.repo_str(), &stale, &fx.workspace)
        .expect_err("stale HEAD must fail");
    assert!(error.to_string().contains("HEAD changed"));
    let status = operations::status(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();
    assert_eq!(status.head_sha.as_deref(), Some(current.as_str()));
}

#[test]
fn undo_commit_requires_a_full_sha() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let error = operations::undo_commit(&fx.registry, &fx.repo_str(), "abc123", &fx.workspace)
        .expect_err("abbreviated SHA must fail");
    assert!(error.to_string().contains("invalid expected HEAD sha"));
}

#[test]
fn undo_commit_rejects_the_root_commit() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "root\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "root"]);
    let root = operations::log(&fx.registry, &fx.repo_str(), 1, 0, &fx.workspace).unwrap()[0]
        .sha
        .clone();

    let error = operations::undo_commit(&fx.registry, &fx.repo_str(), &root, &fx.workspace)
        .expect_err("root commit must fail");
    assert!(error.to_string().contains("root commit cannot be undone"));
}

#[test]
fn unstage_clears_index_entry() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "alpha\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "init"]);
    fx.write_file("a.txt", "beta\n");
    operations::stage(
        &fx.registry,
        &fx.repo_str(),
        &["a.txt".into()],
        &fx.workspace,
    )
    .unwrap();

    operations::unstage(
        &fx.registry,
        &fx.repo_str(),
        &["a.txt".into()],
        &fx.workspace,
    )
    .expect("unstage");

    let snap = operations::status(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();
    let entry = snap
        .changed_files
        .iter()
        .find(|f| f.path == "a.txt")
        .expect("a.txt present");
    assert!(!entry.staged);
    assert!(entry.unstaged);
}

#[test]
fn index_mutations_retry_while_another_git_process_temporarily_holds_the_lock() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "base\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);
    fx.write_file("a.txt", "modified\n");
    with_git_index_lock(&fx, || {
        operations::stage(
            &fx.registry,
            &fx.repo_str(),
            &["a.txt".into()],
            &fx.workspace,
        )
        .expect("stage retries the temporary lock");
    });
    assert_eq!(git_stdout(&fx, &["show", ":a.txt"]), "modified");
    with_git_index_lock(&fx, || {
        operations::unstage(
            &fx.registry,
            &fx.repo_str(),
            &["a.txt".into()],
            &fx.workspace,
        )
        .expect("reset retries the temporary lock");
    });
    assert_eq!(git_stdout(&fx, &["show", ":a.txt"]), "base");
    with_git_index_lock(&fx, || {
        operations::discard(
            &fx.registry,
            &fx.repo_str(),
            &[DiscardEntry {
                path: "a.txt".into(),
                untracked: false,
            }],
            &fx.workspace,
        )
        .expect("restore retries the temporary lock");
    });
    assert_eq!(
        std::fs::read_to_string(fx.repo_path.join("a.txt")).unwrap(),
        "base\n"
    );

    let unborn = GitRepoFixture::new();
    unborn.write_file("a.txt", "new\n");
    unborn.run_git(&["add", "."]);
    with_git_index_lock(&unborn, || {
        operations::unstage(
            &unborn.registry,
            &unborn.repo_str(),
            &["a.txt".into()],
            &unborn.workspace,
        )
        .expect("rm --cached retries the temporary lock without HEAD");
    });
    assert!(git_stdout(&unborn, &["ls-files"]).is_empty());
    assert_eq!(
        std::fs::read_to_string(unborn.repo_path.join("a.txt")).unwrap(),
        "new\n"
    );
}

/// update-index 在等待标准输入时持有真实索引锁，用 EOF 控制其正常退出和释放。
fn with_git_index_lock(fx: &GitRepoFixture, operation: impl FnOnce()) {
    let mut holder = Command::new("git")
        .args(["update-index", "--index-info"])
        .current_dir(&fx.repo_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let started = Instant::now();
    while !fx.repo_path.join(".git/index.lock").exists() {
        if started.elapsed() > Duration::from_secs(5) || holder.try_wait().unwrap().is_some() {
            let _ = holder.kill();
            let output = holder.wait_with_output().unwrap();
            panic!(
                "git did not acquire index lock: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    std::thread::scope(|scope| {
        let release = scope.spawn(move || {
            std::thread::sleep(Duration::from_millis(500));
            drop(holder.stdin.take());
            let output = holder.wait_with_output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        });
        operation();
        release.join().unwrap();
    });
    assert!(!fx.repo_path.join(".git/index.lock").exists());
}

#[test]
fn bulk_mutations_handle_long_path_lists_without_touching_other_changes() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let paths = bulk_paths();
    let (tracked, untracked) = paths.split_at(800);
    for path in tracked {
        fx.write_file(path, "base\n");
    }
    fx.write_file("keep.txt", "base\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);
    fx.write_file("keep.txt", "index\n");
    fx.run_git(&["add", "keep.txt"]);
    fx.write_file("keep.txt", "worktree\n");
    fx.write_file("keep-new.txt", "keep\n");
    fx.write_file(".gitignore", "ignored.txt\n");
    fx.write_file("ignored.txt", "ignored\n");

    for (index, path) in tracked.iter().enumerate() {
        if index % 2 == 0 {
            fx.write_file(path, "modified\n");
        } else {
            std::fs::remove_file(fx.repo_path.join(path)).unwrap();
        }
    }
    for path in untracked {
        fx.write_file(path, "new\n");
    }

    // 非法路径位于列表末尾，必须在执行任何批次前拒绝整个请求。
    let mut invalid_paths = paths.clone();
    invalid_paths.push("../outside.txt".into());
    operations::stage(&fx.registry, &fx.repo_str(), &invalid_paths, &fx.workspace)
        .expect_err("validate every path before staging");
    assert_eq!(
        git_stdout(&fx, &["diff", "--cached", "--name-only"]),
        "keep.txt"
    );

    operations::stage(&fx.registry, &fx.repo_str(), &paths, &fx.workspace)
        .expect("stage long path list");
    assert_eq!(
        git_stdout(&fx, &["diff", "--cached", "--name-only", "-z"])
            .split_terminator('\0')
            .count(),
        paths.len() + 1
    );
    operations::unstage(&fx.registry, &fx.repo_str(), &paths, &fx.workspace)
        .expect("unstage long path list");
    assert_eq!(
        git_stdout(&fx, &["diff", "--cached", "--name-only"]),
        "keep.txt"
    );

    let mut entries: Vec<_> = paths
        .iter()
        .enumerate()
        .map(|(index, path)| DiscardEntry {
            path: path.clone(),
            untracked: index >= tracked.len(),
        })
        .collect();
    entries.push(DiscardEntry {
        path: "../outside.txt".into(),
        untracked: true,
    });
    operations::discard(&fx.registry, &fx.repo_str(), &entries, &fx.workspace)
        .expect_err("validate every entry before discarding");
    entries.pop();
    assert_eq!(
        std::fs::read_to_string(fx.repo_path.join(&tracked[0])).unwrap(),
        "modified\n"
    );
    assert!(!fx.repo_path.join(&tracked[1]).exists());
    assert!(fx.repo_path.join(&untracked[0]).exists());

    operations::discard(&fx.registry, &fx.repo_str(), &entries, &fx.workspace)
        .expect("discard long tracked and untracked path lists");
    for path in tracked {
        assert_eq!(
            std::fs::read_to_string(fx.repo_path.join(path)).unwrap(),
            "base\n"
        );
    }
    for path in untracked {
        assert!(!fx.repo_path.join(path).exists(), "{path} must be removed");
    }
    assert_eq!(git_stdout(&fx, &["show", ":keep.txt"]), "index");
    for (path, expected) in [
        ("keep.txt", "worktree\n"),
        ("keep-new.txt", "keep\n"),
        ("ignored.txt", "ignored\n"),
        (".gitignore", "ignored.txt\n"),
    ] {
        assert_eq!(
            std::fs::read_to_string(fx.repo_path.join(path)).unwrap(),
            expected
        );
    }
}

#[test]
fn bulk_unstage_without_head_handles_long_path_lists_and_keeps_worktree() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let paths = bulk_paths();
    for path in &paths {
        fx.write_file(path, "new\n");
    }
    fx.write_file("keep.txt", "keep\n");
    fx.run_git(&["add", "."]);

    operations::unstage(&fx.registry, &fx.repo_str(), &paths, &fx.workspace)
        .expect("unstage long path list without HEAD");

    assert_eq!(git_stdout(&fx, &["ls-files"]), "keep.txt");
    for path in paths {
        assert_eq!(
            std::fs::read_to_string(fx.repo_path.join(path)).unwrap(),
            "new\n"
        );
    }
}

fn bulk_paths() -> Vec<String> {
    let paths: Vec<_> = (0..1600)
        .map(|index| format!("目录 with spaces/file '{index:04}-{}.txt", "x".repeat(40)))
        .collect();
    // 两类撤销路径各自超过 Windows 命令行上限，确保 restore 和 clean 都覆盖分批边界。
    for half in paths.chunks(800) {
        assert!(
            half.iter()
                .map(|path| path.encode_utf16().count() + 1)
                .sum::<usize>()
                > 32_767
        );
    }
    paths
}

#[test]
fn commit_with_empty_message_is_rejected() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "alpha\n");
    fx.run_git(&["add", "a.txt"]);

    match operations::commit(&fx.registry, &fx.repo_str(), "   ", &fx.workspace) {
        Err(GitError::EmptyCommitMessage) => {}
        Err(other) => panic!("expected EmptyCommitMessage, got {other}"),
        Ok(_) => panic!("expected error for empty message"),
    }
}

#[test]
fn log_on_empty_repo_returns_empty_list() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let entries = operations::log(&fx.registry, &fx.repo_str(), 10, 0, &fx.workspace).expect("log");
    assert!(entries.is_empty());
}

#[test]
fn diff_shows_worktree_change() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "alpha\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "init"]);
    fx.write_file("a.txt", "alpha\nbeta\n");

    let diff = operations::diff(
        &fx.registry,
        &fx.repo_str(),
        None,
        GitDiffSide::Worktree,
        &fx.workspace,
    )
    .expect("diff");
    assert!(diff.diff_text.contains("+beta"));
}

#[test]
fn diff_staged_only_shows_index_change() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "alpha\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "init"]);
    fx.write_file("a.txt", "alpha\nbeta\n");
    fx.run_git(&["add", "a.txt"]);
    fx.write_file("a.txt", "alpha\nbeta\ngamma\n");

    let staged = operations::diff(
        &fx.registry,
        &fx.repo_str(),
        None,
        GitDiffSide::Index,
        &fx.workspace,
    )
    .expect("staged diff");
    assert!(staged.diff_text.contains("+beta"));
    assert!(!staged.diff_text.contains("+gamma"));
}

#[test]
fn large_file_preview_keeps_three_context_lines_without_color() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let path = "large.mjs";
    let original = (1..=4000)
        .map(|line| format!("// {line}: {}\n", "context ".repeat(10)))
        .collect::<String>();
    fx.write_file(path, &original);
    fx.run_git(&["add", path]);
    fx.run_git(&["commit", "-qm", "baseline"]);
    fx.run_git(&["config", "diff.context", "0"]);
    fx.run_git(&["config", "diff.interHunkContext", "20"]);
    fx.run_git(&["config", "color.ui", "always"]);
    fx.write_file(
        path,
        &original
            .replace("// 10:", "// first:")
            .replace("// 20:", "// second:"),
    );

    let worktree = operations::diff_content(
        &fx.registry,
        &fx.repo_str(),
        path,
        GitDiffSide::Worktree,
        None,
        &fx.workspace,
    )
    .unwrap();
    let patch = worktree.fallback_patch;
    assert!(patch.contains("@@ -7,7 +7,7 @@"));
    assert!(patch.contains("@@ -17,7 +17,7 @@"));
    assert_eq!(
        patch.lines().filter(|line| line.starts_with(' ')).count(),
        12
    );
    assert!(!patch.contains('\x1b'));

    fx.run_git(&["add", path]);
    let staged = operations::diff_content(
        &fx.registry,
        &fx.repo_str(),
        path,
        GitDiffSide::Index,
        None,
        &fx.workspace,
    )
    .unwrap();
    assert_eq!(staged.fallback_patch, patch);

    fx.run_git(&["commit", "-qm", "change"]);
    let head = git_stdout(&fx, &["rev-parse", "HEAD"]);
    let committed = operations::commit_file_diff(
        &fx.registry,
        &fx.repo_str(),
        &head,
        path,
        None,
        &fx.workspace,
    )
    .unwrap();
    assert_eq!(committed.fallback_patch, patch);
}

#[test]
fn discard_tracked_restores_worktree() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "alpha\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "init"]);
    fx.write_file("a.txt", "tampered\n");

    operations::discard(
        &fx.registry,
        &fx.repo_str(),
        &[DiscardEntry {
            path: "a.txt".into(),
            untracked: false,
        }],
        &fx.workspace,
    )
    .expect("discard");

    let content = std::fs::read_to_string(fx.repo_path.join("a.txt")).unwrap();
    assert_eq!(content, "alpha\n");
}

#[test]
fn discard_untracked_removes_file() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("garbage.txt", "junk\n");

    operations::discard(
        &fx.registry,
        &fx.repo_str(),
        &[DiscardEntry {
            path: "garbage.txt".into(),
            untracked: true,
        }],
        &fx.workspace,
    )
    .expect("discard");

    assert!(!fx.repo_path.join("garbage.txt").exists());
}

#[test]
fn panel_snapshot_returns_repo_and_status_after_commit() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "alpha\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);
    fx.write_file("b.txt", "beta\n");

    let snap = operations::panel_snapshot(&fx.registry, &fx.repo_str(), &fx.workspace, true)
        .expect("panel_snapshot");
    assert_eq!(
        snap.graph_revision,
        Some(operations::graph_revision(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap())
    );
    let repo = snap.repo.expect("repo present");
    assert_eq!(repo.branch, "main");
    let status = snap.status.expect("status present");
    assert!(status.changed_files.iter().any(|f| f.path == "b.txt"));
}

#[test]
fn panel_snapshot_outside_repo_is_empty() {
    if skip_if_no_git() {
        return;
    }
    let tmp = TempDir::new().unwrap();
    let canonical = std::fs::canonicalize(tmp.path()).unwrap();
    let registry = WorkspaceRegistry::default();
    registry.authorize(&canonical).unwrap();

    let snap = operations::panel_snapshot(
        &registry,
        &to_canon(&canonical),
        &WorkspaceEnv::Local,
        false,
    )
    .expect("panel_snapshot");
    assert!(snap.repo.is_none());
    assert!(snap.status.is_none());
}

#[test]
fn show_commit_diff_returns_patch_for_known_sha() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "alpha\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);

    let entries = operations::log(&fx.registry, &fx.repo_str(), 10, 0, &fx.workspace).unwrap();
    let sha = &entries[0].sha;

    let diff = operations::show_commit_diff(&fx.registry, &fx.repo_str(), sha, &fx.workspace)
        .expect("show_commit_diff");
    assert!(diff.diff_text.contains("a.txt"));
    assert!(diff.diff_text.contains("+alpha"));
}

#[test]
fn show_commit_diff_rejects_invalid_sha() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    match operations::show_commit_diff(&fx.registry, &fx.repo_str(), "not-a-sha", &fx.workspace) {
        Err(GitError::CommandFailed { .. }) => {}
        Err(other) => panic!("expected CommandFailed, got {other}"),
        Ok(_) => panic!("expected error for invalid sha"),
    }
}

#[test]
fn log_paginates_with_offset() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    for i in 0..3 {
        fx.write_file(&format!("f{i}.txt"), &format!("v{i}\n"));
        fx.run_git(&["add", &format!("f{i}.txt")]);
        fx.run_git(&["commit", "-q", "-m", &format!("c{i}")]);
    }

    let first_page = operations::log(&fx.registry, &fx.repo_str(), 1, 0, &fx.workspace).unwrap();
    assert_eq!(first_page.len(), 1);
    let cursor = first_page[0].sha.clone();

    let second_page = operations::log(&fx.registry, &fx.repo_str(), 10, 1, &fx.workspace).unwrap();
    assert!(second_page.iter().all(|e| e.sha != cursor));
    assert_eq!(second_page.len(), 2);
}

#[test]
fn log_offset_pages_cover_diverged_head_and_upstream_once() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("base.txt", "base\n");
    fx.run_git(&["add", "base.txt"]);
    fx.run_git(&["commit", "-q", "-m", "base"]);
    fx.run_git(&["remote", "add", "origin", "https://example.com/repo.git"]);
    fx.run_git(&["config", "branch.main.remote", "origin"]);
    fx.run_git(&["config", "branch.main.merge", "refs/heads/main"]);
    let base = git_stdout(&fx, &["rev-parse", "HEAD"]);
    fx.run_git(&["checkout", "-q", "--detach", &base]);
    fx.write_file("remote.txt", "remote\n");
    fx.run_git(&["add", "remote.txt"]);
    fx.run_git(&["commit", "-q", "-m", "remote"]);
    let remote_head = git_stdout(&fx, &["rev-parse", "HEAD"]);
    fx.run_git(&["update-ref", "refs/remotes/origin/main", &remote_head]);
    fx.run_git(&["checkout", "-q", "main"]);
    fx.write_file("main.txt", "main\n");
    fx.run_git(&["add", "main.txt"]);
    fx.run_git(&["commit", "-q", "-m", "main"]);

    let all = operations::log(&fx.registry, &fx.repo_str(), 10, 0, &fx.workspace).unwrap();
    assert_eq!(all.len(), 3);
    let paged: Vec<_> = (0..all.len())
        .map(|skip| {
            operations::log(&fx.registry, &fx.repo_str(), 1, skip as u32, &fx.workspace).unwrap()[0]
                .sha
                .clone()
        })
        .collect();

    assert_eq!(
        paged,
        all.iter()
            .map(|entry| entry.sha.clone())
            .collect::<Vec<_>>()
    );
}

#[test]
fn log_includes_current_upstream_and_excludes_unrelated_refs() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "base\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "base"]);
    fx.run_git(&["remote", "add", "origin", "https://example.com/repo.git"]);
    fx.run_git(&["config", "branch.main.remote", "origin"]);
    fx.run_git(&["config", "branch.main.merge", "refs/heads/main"]);
    let local_head = git_stdout(&fx, &["rev-parse", "HEAD"]);
    fx.run_git(&["checkout", "-q", "--detach"]);
    fx.write_file("a.txt", "remote\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "remote"]);
    let remote_head = git_stdout(&fx, &["rev-parse", "HEAD"]);
    fx.run_git(&["update-ref", "refs/remotes/origin/main", &remote_head]);
    fx.run_git(&["checkout", "-q", "--detach", &local_head]);
    fx.write_file("other.txt", "other\n");
    fx.run_git(&["add", "other.txt"]);
    fx.run_git(&["commit", "-q", "-m", "other"]);
    let unrelated_head = git_stdout(&fx, &["rev-parse", "HEAD"]);
    fx.run_git(&["update-ref", "refs/remotes/origin/other", &unrelated_head]);
    fx.run_git(&["update-ref", "refs/heads/feature", &unrelated_head]);
    fx.run_git(&["update-ref", "refs/heads/nightly", &local_head]);
    fx.run_git(&["update-ref", "refs/remotes/origin/nightly", &local_head]);
    fx.run_git(&["checkout", "-q", "main"]);

    let entries = operations::log(&fx.registry, &fx.repo_str(), 10, 0, &fx.workspace).unwrap();

    assert_eq!(git_stdout(&fx, &["rev-parse", "HEAD"]), local_head);
    assert_eq!(entries[0].sha, remote_head);
    let remote = entries
        .iter()
        .find(|entry| entry.sha == remote_head)
        .expect("remote-only commit present");
    assert!(remote.refs.iter().any(|reference| {
        reference.label == "origin/main"
            && reference.kind == terax_git::types::GitLogRefKind::Remote
            && reference.role == terax_git::types::GitLogRefRole::Upstream
    }));
    let local = entries
        .iter()
        .find(|entry| entry.sha == local_head)
        .expect("local HEAD present");
    assert!(local.refs.iter().any(|reference| {
        reference.label == "main"
            && reference.kind == terax_git::types::GitLogRefKind::Local
            && reference.role == terax_git::types::GitLogRefRole::Head
    }));
    assert!(local
        .refs
        .iter()
        .all(|reference| { reference.label != "nightly" && reference.label != "origin/nightly" }));
    assert!(entries.iter().all(|entry| entry.sha != unrelated_head));
}

#[test]
fn log_includes_diverged_base_branch_with_semantic_roles_and_supports_custom_origin_head() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "root\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "root"]);
    let fork_sha = git_stdout(&fx, &["rev-parse", "HEAD"]);

    fx.run_git(&["remote", "add", "origin", "https://example.com/repo.git"]);
    // 模拟主分支在远端前进了一个分叉提交，同时存在非默认的 origin/HEAD 指向 trunk。
    fx.run_git(&["checkout", "-q", "--detach", &fork_sha]);
    fx.write_file("trunk.txt", "trunk\n");
    fx.run_git(&["add", "trunk.txt"]);
    fx.run_git(&["commit", "-q", "-m", "trunk advance"]);
    let trunk_sha = git_stdout(&fx, &["rev-parse", "HEAD"]);
    fx.run_git(&["update-ref", "refs/remotes/origin/trunk", &trunk_sha]);
    fx.run_git(&[
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/trunk",
    ]);

    // 从分叉点切出特性分支并提交，另配自身 upstream 与无关分支。
    fx.run_git(&["checkout", "-q", "-b", "upgrade/dsh-0.3", &fork_sha]);
    fx.write_file("feat.txt", "feat\n");
    fx.run_git(&["add", "feat.txt"]);
    fx.run_git(&["commit", "-q", "-m", "feat work"]);
    let feat_sha = git_stdout(&fx, &["rev-parse", "HEAD"]);
    fx.run_git(&[
        "update-ref",
        "refs/remotes/origin/upgrade/dsh-0.3",
        &feat_sha,
    ]);
    fx.run_git(&["config", "branch.upgrade/dsh-0.3.remote", "origin"]);
    fx.run_git(&[
        "config",
        "branch.upgrade/dsh-0.3.merge",
        "refs/heads/upgrade/dsh-0.3",
    ]);
    fx.run_git(&["update-ref", "refs/heads/unrelated", &fork_sha]);

    let entries = operations::log(&fx.registry, &fx.repo_str(), 10, 0, &fx.workspace).unwrap();
    let feat = entries
        .iter()
        .find(|entry| entry.sha == feat_sha)
        .expect("feature commit present");
    assert_eq!(
        feat.refs,
        vec![
            terax_git::types::GitLogRef {
                label: "upgrade/dsh-0.3".into(),
                kind: terax_git::types::GitLogRefKind::Local,
                role: terax_git::types::GitLogRefRole::Head,
            },
            terax_git::types::GitLogRef {
                label: "origin/upgrade/dsh-0.3".into(),
                kind: terax_git::types::GitLogRefKind::Remote,
                role: terax_git::types::GitLogRefRole::Upstream,
            },
        ]
    );
    let base = entries
        .iter()
        .find(|entry| entry.sha == trunk_sha)
        .expect("base branch commit present");
    assert_eq!(
        base.refs,
        vec![terax_git::types::GitLogRef {
            label: "origin/trunk".into(),
            kind: terax_git::types::GitLogRefKind::Remote,
            role: terax_git::types::GitLogRefRole::Base,
        }]
    );
    let fork = entries
        .iter()
        .find(|entry| entry.sha == fork_sha)
        .expect("merge-base commit present");
    assert!(fork
        .refs
        .iter()
        .all(|reference| reference.label != "unrelated"));
}

#[test]
fn log_falls_back_to_local_main_as_base_without_remotes() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "main\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "main seed"]);
    let main_sha = git_stdout(&fx, &["rev-parse", "HEAD"]);

    fx.run_git(&["checkout", "-q", "-b", "feature/local"]);
    fx.write_file("b.txt", "feat\n");
    fx.run_git(&["add", "b.txt"]);
    fx.run_git(&["commit", "-q", "-m", "feature commit"]);

    let entries = operations::log(&fx.registry, &fx.repo_str(), 10, 0, &fx.workspace).unwrap();
    let main_entry = entries
        .iter()
        .find(|entry| entry.sha == main_sha)
        .expect("local main commit present");
    assert_eq!(
        main_entry.refs,
        vec![terax_git::types::GitLogRef {
            label: "main".into(),
            kind: terax_git::types::GitLogRefKind::Local,
            role: terax_git::types::GitLogRefRole::Base,
        }]
    );
}

#[test]
fn commit_files_reports_added_and_modified() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "alpha\n");
    fx.write_file("b.txt", "beta\n");
    fx.run_git(&["add", "a.txt", "b.txt"]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);
    fx.write_file("a.txt", "alpha2\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "modify"]);

    let entries = operations::log(&fx.registry, &fx.repo_str(), 10, 0, &fx.workspace).unwrap();
    let head = &entries[0].sha;

    let files =
        operations::commit_files(&fx.registry, &fx.repo_str(), head, &fx.workspace).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, "a.txt");
    assert_eq!(files[0].status, "M");
    assert_eq!(files[0].status_label, "Modified");
    assert_eq!(files[0].added, 1);
    assert_eq!(files[0].removed, 1);
    assert!(!files[0].is_binary);
}

#[test]
fn commit_files_reports_files_from_the_root_commit() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("root.txt", "first\nsecond\n");
    fx.run_git(&["add", "root.txt"]);
    fx.run_git(&["commit", "-q", "-m", "root"]);

    let root = operations::log(&fx.registry, &fx.repo_str(), 1, 0, &fx.workspace).unwrap()[0]
        .sha
        .clone();
    let files = operations::commit_files(&fx.registry, &fx.repo_str(), &root, &fx.workspace)
        .expect("root commit files");

    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, "root.txt");
    assert_eq!(files[0].status, "A");
    assert_eq!((files[0].added, files[0].removed), (2, 0));
}

#[test]
fn merge_files_and_diff_share_the_first_parent_baseline() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("base.txt", "base\n");
    fx.run_git(&["add", "base.txt"]);
    fx.run_git(&["commit", "-q", "-m", "base"]);

    fx.run_git(&["checkout", "-q", "-b", "feature"]);
    fx.write_file("base.txt", "updated\nextra\n");
    fx.write_file("feature.txt", "feature\n");
    fx.run_git(&["add", "base.txt", "feature.txt"]);
    fx.run_git(&["commit", "-q", "-m", "feature"]);

    fx.run_git(&["checkout", "-q", "main"]);
    fx.write_file("main.txt", "main\n");
    fx.run_git(&["add", "main.txt"]);
    fx.run_git(&["commit", "-q", "-m", "main"]);
    fx.run_git(&["merge", "-q", "--no-ff", "feature", "-m", "merge"]);

    let history = operations::log(&fx.registry, &fx.repo_str(), 1, 0, &fx.workspace).unwrap();
    let merge = &history[0];
    assert_eq!(merge.parents.len(), 2);
    let files = operations::commit_files(&fx.registry, &fx.repo_str(), &merge.sha, &fx.workspace)
        .expect("merge commit files");

    assert_eq!(files.len(), 2);
    assert_eq!(files.iter().map(|file| file.added).sum::<u32>(), 3);
    assert_eq!(files.iter().map(|file| file.removed).sum::<u32>(), 1);
    assert!(files.iter().all(|file| file.path != "main.txt"));
    let feature = files
        .iter()
        .find(|file| file.path == "feature.txt")
        .unwrap();
    assert_eq!(feature.status, "A");
    assert_eq!((feature.added, feature.removed), (1, 0));
    let diff = operations::commit_file_diff(
        &fx.registry,
        &fx.repo_str(),
        &merge.sha,
        "base.txt",
        None,
        &fx.workspace,
    )
    .expect("merge file diff");
    assert_eq!(diff.original_content, "base\n");
    assert_eq!(diff.modified_content, "updated\nextra\n");
}

#[test]
fn merge_with_unchanged_first_parent_tree_reports_no_changes() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("base.txt", "base\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "base"]);
    fx.run_git(&["checkout", "-q", "-b", "feature"]);
    fx.write_file("feature.txt", "feature\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "feature"]);
    fx.run_git(&["checkout", "-q", "main"]);
    fx.run_git(&[
        "merge", "-q", "--no-ff", "-s", "ours", "feature", "-m", "merge",
    ]);

    let history = operations::log(&fx.registry, &fx.repo_str(), 10, 0, &fx.workspace).unwrap();
    let merge = &history[0];
    assert_eq!(merge.parents.len(), 2);
    let files = operations::commit_files(&fx.registry, &fx.repo_str(), &merge.sha, &fx.workspace)
        .expect("unchanged merge files");
    assert!(files.is_empty());
    let feature = history
        .iter()
        .find(|entry| entry.subject == "feature")
        .unwrap();
    let feature_files =
        operations::commit_files(&fx.registry, &fx.repo_str(), &feature.sha, &fx.workspace)
            .unwrap();
    assert_eq!(feature_files.len(), 1);
    assert_eq!((feature_files[0].added, feature_files[0].removed), (1, 0));
}

#[test]
fn commit_files_merges_status_and_numstat_for_added_modified_and_deleted() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("modified.txt", "before\n");
    fx.write_file("deleted.txt", "remove me\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);

    fx.write_file("modified.txt", "after\n");
    fx.write_file("added.txt", "new\n");
    std::fs::remove_file(fx.repo_path.join("deleted.txt")).unwrap();
    fx.run_git(&["add", "-A"]);
    fx.run_git(&["commit", "-q", "-m", "mixed"]);

    let head = operations::log(&fx.registry, &fx.repo_str(), 1, 0, &fx.workspace).unwrap()[0]
        .sha
        .clone();
    let files = operations::commit_files(&fx.registry, &fx.repo_str(), &head, &fx.workspace)
        .expect("commit_files");

    let added = files.iter().find(|file| file.path == "added.txt").unwrap();
    assert_eq!(
        (added.status.as_str(), added.added, added.removed),
        ("A", 1, 0)
    );
    let modified = files
        .iter()
        .find(|file| file.path == "modified.txt")
        .unwrap();
    assert_eq!(
        (modified.status.as_str(), modified.added, modified.removed),
        ("M", 1, 1)
    );
    let deleted = files
        .iter()
        .find(|file| file.path == "deleted.txt")
        .unwrap();
    assert_eq!(
        (deleted.status.as_str(), deleted.added, deleted.removed),
        ("D", 0, 1)
    );
}

#[test]
fn commit_message_returns_subject_and_body() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "a\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&[
        "commit",
        "-q",
        "-m",
        "subject line",
        "-m",
        "body line one\nbody line two",
    ]);
    let head = operations::log(&fx.registry, &fx.repo_str(), 1, 0, &fx.workspace).unwrap()[0]
        .sha
        .clone();

    let message = operations::commit_message(&fx.registry, &fx.repo_str(), &head, &fx.workspace)
        .expect("commit_message");
    assert_eq!(message, "subject line\n\nbody line one\nbody line two");
}

#[test]
fn commit_file_diff_returns_original_and_modified_text() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "v1\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "v1"]);
    fx.write_file("a.txt", "v2\n");
    fx.run_git(&["add", "a.txt"]);
    fx.run_git(&["commit", "-q", "-m", "v2"]);

    let entries = operations::log(&fx.registry, &fx.repo_str(), 10, 0, &fx.workspace).unwrap();
    let head = &entries[0].sha;

    let diff = operations::commit_file_diff(
        &fx.registry,
        &fx.repo_str(),
        head,
        "a.txt",
        None,
        &fx.workspace,
    )
    .unwrap();
    assert_eq!(diff.original_content, "v1\n");
    assert_eq!(diff.modified_content, "v2\n");
    assert!(!diff.is_binary);
}

#[test]
fn remote_url_returns_none_for_missing_remote() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let url =
        operations::remote_url(&fx.registry, &fx.repo_str(), "origin", &fx.workspace).unwrap();
    assert!(url.is_none());
}

#[test]
fn remote_url_returns_configured_url() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.run_git(&["remote", "add", "origin", "https://example.com/x.git"]);

    let url =
        operations::remote_url(&fx.registry, &fx.repo_str(), "origin", &fx.workspace).unwrap();
    assert_eq!(url.as_deref(), Some("https://example.com/x.git"));
}

#[test]
fn remote_url_rejects_unsafe_remote_name() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let url = operations::remote_url(
        &fx.registry,
        &fx.repo_str(),
        "name with space",
        &fx.workspace,
    )
    .unwrap();
    assert!(url.is_none());
}

#[test]
fn discovering_parent_repository_does_not_expand_workspace_access() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let child = fx.repo_path.join("frontend");
    std::fs::create_dir(&child).unwrap();
    let registry = WorkspaceRegistry::default();
    let cwd = to_canon(registry.authorize(child).unwrap());
    assert!(matches!(
        operations::resolve_repo(&registry, &cwd, &fx.workspace),
        Err(GitError::PathOutsideWorkspace(_))
    ));
    assert!(matches!(
        operations::panel_snapshot(&registry, &cwd, &fx.workspace, true),
        Err(GitError::PathOutsideWorkspace(_))
    ));
    let root = std::fs::canonicalize(&fx.repo_path).unwrap();
    assert!(!registry.is_authorized(&root));
    registry.authorize(root).unwrap();
    let snapshot = operations::panel_snapshot(&registry, &cwd, &fx.workspace, true).unwrap();
    assert_eq!(snapshot.repo.unwrap().repo_root, fx.repo_str());
}

#[test]
fn unauthorized_path_is_rejected() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let registry = WorkspaceRegistry::default();
    let status = operations::status(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();

    assert!(matches!(
        operations::status(&registry, &fx.repo_str(), &fx.workspace),
        Err(GitError::PathOutsideWorkspace(_))
    ));
    assert!(matches!(
        operations::panel_diff_stats(&registry, &fx.repo_str(), &fx.workspace, &status),
        Err(GitError::PathOutsideWorkspace(_))
    ));
}

#[test]
fn checkout_branch_rejects_unsafe_names() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();

    let err_empty =
        operations::checkout_branch(&fx.registry, &fx.repo_str(), "", false, &fx.workspace)
            .unwrap_err();
    assert!(matches!(err_empty, GitError::InvalidPath(p) if p.is_empty()));

    let err_dash =
        operations::checkout_branch(&fx.registry, &fx.repo_str(), "-f", false, &fx.workspace)
            .unwrap_err();
    assert!(matches!(err_dash, GitError::InvalidPath(p) if p == "-f"));

    let err_dash_long = operations::checkout_branch(
        &fx.registry,
        &fx.repo_str(),
        "--detach",
        false,
        &fx.workspace,
    )
    .unwrap_err();
    assert!(matches!(err_dash_long, GitError::InvalidPath(p) if p == "--detach"));
}

#[test]
fn tag_list_uses_only_local_and_origin_history_without_network() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("seed.txt", "base\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-qm", "base"]);
    let base = git_stdout(&fx, &["rev-parse", "HEAD"]);
    fx.run_git(&["tag", "shared"]);
    fx.run_git(&["tag", "-a", "shared-annotated", "-m", "shared"]);
    fx.run_git(&["remote", "add", "origin", "https://origin.invalid/repo.git"]);
    fx.run_git(&[
        "remote",
        "add",
        "upstream",
        "https://upstream.invalid/repo.git",
    ]);
    fx.run_git(&["config", "protocol.allow", "never"]);
    fx.run_git(&["config", "log.excludeDecoration", "refs/tags/*"]);

    fx.write_file("seed.txt", "local\n");
    fx.run_git(&["commit", "-qam", "local"]);
    fx.run_git(&["tag", "local"]);
    fx.run_git(&["tag", "-a", "local-annotated", "-m", "local"]);

    fx.run_git(&["checkout", "-qb", "feature", &base]);
    fx.write_file("seed.txt", "feature\n");
    fx.run_git(&["commit", "-qam", "feature"]);
    fx.run_git(&["tag", "feature-tag"]);

    fx.run_git(&["checkout", "-q", "--detach", &base]);
    fx.write_file("seed.txt", "origin\n");
    fx.run_git(&["commit", "-qam", "origin"]);
    fx.run_git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
    fx.run_git(&["tag", "origin"]);
    fx.run_git(&["tag", "origin,comma"]);
    fx.run_git(&["tag", "-a", "origin-annotated", "-m", "origin"]);

    fx.run_git(&["checkout", "-q", "--detach", &base]);
    fx.write_file("seed.txt", "upstream\n");
    fx.run_git(&["commit", "-qam", "upstream"]);
    fx.run_git(&["update-ref", "refs/remotes/upstream/main", "HEAD"]);
    fx.run_git(&["tag", "upstream"]);
    fx.run_git(&["tag", "-a", "upstream-annotated", "-m", "upstream"]);

    fx.run_git(&["checkout", "-q", "--detach", &base]);
    fx.write_file("seed.txt", "tag-only\n");
    fx.run_git(&["commit", "-qam", "tag-only"]);
    fx.run_git(&["tag", "tag-only"]);
    fx.run_git(&["checkout", "-q", "main"]);

    let result = operations::list_branches(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();
    let mut tags: Vec<_> = result
        .branches
        .iter()
        .filter(|entry| entry.kind == "tag")
        .map(|entry| {
            (
                entry.name.as_str(),
                entry
                    .tag_sources
                    .iter()
                    .map(String::as_str)
                    .collect::<Vec<_>>(),
            )
        })
        .collect();
    tags.sort();
    assert_eq!(
        tags,
        vec![
            ("feature-tag", vec!["local"]),
            ("local", vec!["local"]),
            ("local-annotated", vec!["local"]),
            ("origin", vec!["origin"]),
            ("origin,comma", vec!["origin"]),
            ("origin-annotated", vec!["origin"]),
            ("shared", vec!["local", "origin"]),
            ("shared-annotated", vec!["local", "origin"]),
        ]
    );

    fx.run_git(&["update-ref", "-d", "refs/remotes/origin/main"]);
    let result = operations::list_branches(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();
    let tags: Vec<_> = result
        .branches
        .iter()
        .filter(|entry| entry.kind == "tag")
        .collect();
    assert_eq!(tags.len(), 5);
    assert!(tags.iter().all(|entry| entry.tag_sources == ["local"]));

    // 刚初始化并 fetch 的仓库可以只有远程引用和标签，当前本地分支尚未产生提交。
    fx.run_git(&["checkout", "-q", "--detach", &base]);
    fx.run_git(&["update-ref", "-d", "refs/heads/main"]);
    fx.run_git(&["update-ref", "-d", "refs/heads/feature"]);
    fx.run_git(&["symbolic-ref", "HEAD", "refs/heads/main"]);
    fx.run_git(&["update-ref", "refs/remotes/origin/main", &base]);
    let result = operations::list_branches(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();
    let tags: Vec<_> = result
        .branches
        .iter()
        .filter(|entry| entry.kind == "tag")
        .collect();
    assert_eq!(tags.len(), 2);
    assert!(tags.iter().all(|entry| entry.tag_sources == ["origin"]));

    fx.run_git(&["update-ref", "-d", "refs/remotes/origin/main"]);
    let result = operations::list_branches(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();
    assert!(result.branches.iter().all(|entry| entry.kind != "tag"));
}

#[test]
fn tags_keep_their_namespace_and_checkout_detaches_without_overwriting_changes() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "old\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-qm", "old"]);
    fx.run_git(&["tag", "main"]);
    fx.run_git(&["tag", "-a", "release/v1", "-m", "release"]);
    fx.run_git(&["branch", "origin/feature", "refs/heads/main"]);
    fx.run_git(&["update-ref", "refs/remotes/origin/feature", "HEAD"]);
    let old_head = std::fs::read_to_string(fx.repo_path.join(".git/refs/heads/main")).unwrap();
    fx.write_file("a.txt", "new\n");
    fx.run_git(&["commit", "-qam", "new"]);

    let result = operations::list_branches(&fx.registry, &fx.repo_str(), &fx.workspace).unwrap();
    assert!(result
        .branches
        .iter()
        .any(|entry| entry.kind == "local" && entry.name == "main" && entry.is_head));
    let tags: Vec<_> = result
        .branches
        .iter()
        .filter(|entry| entry.kind == "tag")
        .collect();
    assert_eq!(tags.len(), 2);
    assert!(tags.iter().any(|entry| entry.name == "main"));
    assert!(tags.iter().any(|entry| entry.name == "release/v1"));
    assert!(tags.iter().all(|entry| entry.timestamp_secs.is_some()));
    for kind in ["local", "remote"] {
        assert!(result
            .branches
            .iter()
            .any(|entry| entry.kind == kind && entry.name == "origin/feature"));
    }

    fx.write_file("a.txt", "uncommitted\n");
    assert!(operations::checkout_tag(&fx.registry, &fx.repo_str(), "main", &fx.workspace).is_err());
    assert_eq!(
        std::fs::read_to_string(fx.repo_path.join("a.txt")).unwrap(),
        "uncommitted\n"
    );
    assert!(
        !operations::resolve_repo(&fx.registry, &fx.repo_str(), &fx.workspace)
            .unwrap()
            .unwrap()
            .is_detached
    );
    fx.run_git(&["restore", "a.txt"]);

    for tag in ["main", "release/v1"] {
        operations::checkout_tag(&fx.registry, &fx.repo_str(), tag, &fx.workspace).unwrap();
        let head = std::fs::read_to_string(fx.repo_path.join(".git/HEAD")).unwrap();
        assert_eq!(head.trim(), old_head.trim());
        assert!(
            operations::resolve_repo(&fx.registry, &fx.repo_str(), &fx.workspace)
                .unwrap()
                .unwrap()
                .is_detached
        );
        operations::checkout_branch(&fx.registry, &fx.repo_str(), "main", false, &fx.workspace)
            .unwrap();
    }

    for invalid in ["", "--detach", "main~1", "main^{}", "missing"] {
        assert!(
            operations::checkout_tag(&fx.registry, &fx.repo_str(), invalid, &fx.workspace).is_err()
        );
    }
    let unauthorized = WorkspaceRegistry::default();
    assert!(matches!(
        operations::checkout_tag(&unauthorized, &fx.repo_str(), "main", &fx.workspace),
        Err(GitError::PathOutsideWorkspace(_))
    ));
}

#[test]
fn list_branches_keeps_current_branch_local_and_surfaces_worktrees() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "a\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "init"]);
    fx.run_git(&["branch", "feature"]);

    let wt = TempDir::new().unwrap();
    let wt_path = wt.path().join("linked");
    fx.run_git(&[
        "worktree",
        "add",
        "-q",
        wt_path.to_str().unwrap(),
        "feature",
    ]);

    let result = operations::list_branches(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("list_branches");

    // current branch stays local+head despite the main worktree being listed
    let main = result
        .branches
        .iter()
        .find(|b| b.name == "main")
        .expect("main branch present");
    assert_eq!(main.kind, "local");
    assert!(main.is_head);
    assert!(main.worktree_path.is_none());

    let feature: Vec<_> = result
        .branches
        .iter()
        .filter(|b| b.name == "feature")
        .collect();
    assert_eq!(feature.len(), 1);
    assert_eq!(feature[0].kind, "worktree");
    assert!(!feature[0].is_head);
    assert!(feature[0].worktree_path.is_some());
}

#[test]
fn list_branches_includes_remote_refs_and_commit_times() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "a\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "init"]);
    fx.run_git(&[
        "remote",
        "add",
        "origin",
        "https://example.invalid/repo.git",
    ]);
    fx.run_git(&["update-ref", "refs/remotes/origin/feature", "HEAD"]);
    fx.run_git(&["update-ref", "refs/remotes/upstream/feature", "HEAD"]);
    fx.run_git(&[
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/main",
    ]);

    let result = operations::list_branches(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("list_branches");

    let main = result
        .branches
        .iter()
        .find(|branch| branch.name == "main")
        .expect("main branch present");
    assert_eq!(main.kind, "local");
    assert!(main.timestamp_secs.is_some());

    let remote = result
        .branches
        .iter()
        .find(|branch| branch.name == "origin/feature")
        .expect("remote branch present");
    assert_eq!(remote.kind, "remote");
    assert!(remote.timestamp_secs.is_some());
    assert!(!result.branches.iter().any(|branch| branch.name == "origin"));
    assert!(!result
        .branches
        .iter()
        .any(|branch| branch.name.starts_with("upstream/")));
}

#[test]
fn list_branches_sorts_local_and_remote_by_commit_time() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "a\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "newer"]);

    let tree = Command::new("git")
        .args(["rev-parse", "HEAD^{tree}"])
        .current_dir(&fx.repo_path)
        .output()
        .expect("resolve tree");
    assert!(tree.status.success());
    let tree = String::from_utf8(tree.stdout).expect("tree output");
    let older = Command::new("git")
        .args(["commit-tree", tree.trim(), "-m", "older"])
        .env("GIT_AUTHOR_DATE", "2000-01-01T00:00:00Z")
        .env("GIT_COMMITTER_DATE", "2000-01-01T00:00:00Z")
        .current_dir(&fx.repo_path)
        .output()
        .expect("create older commit");
    assert!(older.status.success());
    let older = String::from_utf8(older.stdout).expect("older commit output");
    let older = older.trim();
    fx.run_git(&["branch", "older", older]);
    fx.run_git(&["update-ref", "refs/remotes/origin/older", older]);
    fx.run_git(&["update-ref", "refs/remotes/origin/newer", "HEAD"]);

    let result = operations::list_branches(&fx.registry, &fx.repo_str(), &fx.workspace)
        .expect("list_branches");
    let local: Vec<_> = result
        .branches
        .iter()
        .filter(|branch| branch.kind == "local")
        .map(|branch| branch.name.as_str())
        .collect();
    let remote: Vec<_> = result
        .branches
        .iter()
        .filter(|branch| branch.kind == "remote")
        .map(|branch| branch.name.as_str())
        .collect();

    assert_eq!(local, ["main", "older"]);
    assert_eq!(remote, ["origin/newer", "origin/older"]);
}

#[test]
fn checkout_remote_branch_creates_a_tracking_branch() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("a.txt", "a\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "init"]);
    fx.run_git(&[
        "remote",
        "add",
        "origin",
        "https://example.invalid/repo.git",
    ]);
    fx.run_git(&["update-ref", "refs/remotes/origin/feature", "HEAD"]);

    operations::checkout_branch(
        &fx.registry,
        &fx.repo_str(),
        "origin/feature",
        true,
        &fx.workspace,
    )
    .expect("checkout remote branch");

    let current = fx.repo_path.join(".git").join("HEAD");
    let head = std::fs::read_to_string(current).expect("read HEAD");
    assert_eq!(head.trim(), "ref: refs/heads/feature");
}

#[test]
fn panel_line_stats_separates_index_and_worktree_and_counts_untracked() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("tracked.txt", "base\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-qm", "seed"]);
    fx.write_file("tracked.txt", "staged\nsecond\n");
    fx.run_git(&["add", "."]);
    fx.write_file("tracked.txt", "worktree\nsecond\nthird\n");
    fx.write_file("untracked.txt", "one\r\ntwo");
    fx.write_file("empty.txt", "");
    fx.write_file("binary.dat", "\0binary\n");
    let snapshot =
        operations::panel_snapshot(&fx.registry, &fx.repo_str(), &fx.workspace, false).unwrap();
    let stats = operations::panel_diff_stats(
        &fx.registry,
        &fx.repo_str(),
        &fx.workspace,
        snapshot.status.as_ref().unwrap(),
    )
    .unwrap();
    let index = stats.index.unwrap();
    let worktree = stats.worktree.unwrap();
    assert_eq!((index.added, index.removed), (2, 1));
    assert_eq!((worktree.added, worktree.removed), (4, 1));
    assert!(!index.incomplete && !worktree.incomplete);
    assert_eq!(
        (
            index.files["tracked.txt"].added,
            index.files["tracked.txt"].removed
        ),
        (2, 1)
    );
    assert_eq!(
        (
            worktree.files["tracked.txt"].added,
            worktree.files["tracked.txt"].removed
        ),
        (2, 1)
    );
    assert_eq!(worktree.files["untracked.txt"].added, 2);
    assert_eq!(worktree.files["empty.txt"].added, 0);
    assert!(worktree.files["binary.dat"].is_binary);
    assert!(!index.files.contains_key("untracked.txt"));
    let mut status = snapshot.status.unwrap();
    assert!(status
        .changed_files
        .iter()
        .any(|file| file.path == "untracked.txt" && file.untracked));
    status.repo_root.push_str("/other");
    assert!(matches!(
        operations::panel_diff_stats(&fx.registry, &fx.repo_str(), &fx.workspace, &status),
        Err(GitError::InvalidPath(_))
    ));
}

#[test]
fn panel_line_stats_handles_unborn_head_and_unstaged_then_staged_moves() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    let content = "one\ntwo\nthree\nfour\nfive\n";
    fx.write_file("old.txt", content);
    fx.run_git(&["add", "."]);
    let stats = panel_diff_stats(&fx).unwrap();
    assert_eq!(stats.index.unwrap().added, 5);
    assert_eq!(stats.worktree.unwrap().added, 0);
    fx.run_git(&["commit", "-qm", "seed"]);
    std::fs::rename(fx.repo_path.join("old.txt"), fx.repo_path.join("new.txt")).unwrap();
    let stats = panel_diff_stats(&fx).unwrap().worktree.unwrap();
    assert_eq!((stats.added, stats.removed), (5, 5));
    fx.run_git(&["config", "diff.renames", "false"]);
    fx.run_git(&["add", "-A"]);
    let stats = panel_diff_stats(&fx).unwrap().index.unwrap();
    assert_eq!((stats.added, stats.removed), (0, 0));
    assert_eq!(stats.files["new.txt"].added, 0);
    assert!(!stats.files.contains_key("old.txt"));
    fx.write_file("new.txt", "one\ntwo\nthree\nfour\nchanged\n");
    fx.run_git(&["add", "-A"]);
    let stats = panel_diff_stats(&fx).unwrap().index.unwrap();
    assert_eq!((stats.added, stats.removed), (1, 1));
    operations::unstage(
        &fx.registry,
        &fx.repo_str(),
        &["new.txt".into(), "old.txt".into()],
        &fx.workspace,
    )
    .unwrap();
    let snapshot =
        operations::panel_snapshot(&fx.registry, &fx.repo_str(), &fx.workspace, false).unwrap();
    assert!(!snapshot
        .status
        .unwrap()
        .changed_files
        .iter()
        .any(|file| file.staged));
    assert!(panel_diff_stats(&fx)
        .unwrap()
        .index
        .unwrap()
        .files
        .is_empty());
}

#[test]
fn panel_line_stats_marks_unreadable_large_files_without_losing_status() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("large.txt", &"x".repeat(2 * 1024 * 1024 + 1));
    let snapshot =
        operations::panel_snapshot(&fx.registry, &fx.repo_str(), &fx.workspace, false).unwrap();
    assert_eq!(snapshot.status.unwrap().changed_files.len(), 1);
    let stats = panel_diff_stats(&fx).unwrap().worktree.unwrap();
    assert!(stats.incomplete);
    assert!(stats.files["large.txt"].incomplete);
}

#[test]
fn panel_line_stats_marks_merge_conflicts_incomplete() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("conflict.txt", "base\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-qm", "base"]);
    fx.run_git(&["checkout", "-qb", "other"]);
    fx.write_file("conflict.txt", "other\n");
    fx.run_git(&["commit", "-qam", "other"]);
    fx.run_git(&["checkout", "main"]);
    fx.write_file("conflict.txt", "main\n");
    fx.run_git(&["commit", "-qam", "main"]);
    let merge = Command::new("git")
        .current_dir(&fx.repo_path)
        .args(["merge", "other"])
        .output()
        .unwrap();
    assert!(!merge.status.success());
    let snapshot =
        operations::panel_snapshot(&fx.registry, &fx.repo_str(), &fx.workspace, false).unwrap();
    assert!(snapshot
        .status
        .unwrap()
        .changed_files
        .iter()
        .any(|file| file.index_status == "U"));
    let stats = panel_diff_stats(&fx).unwrap();
    assert!(stats.index.unwrap().files["conflict.txt"].incomplete);
    assert!(stats.worktree.unwrap().files["conflict.txt"].incomplete);
}

#[test]
fn file_history_pages_follow_renames_and_open_historical_diffs_from_a_fixed_head() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("old name.txt", "first\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "create"]);
    fx.write_file("old name.txt", "second\n");
    fx.run_git(&["commit", "-q", "-am", "old edit"]);
    fx.run_git(&["mv", "old name.txt", "new [1].txt"]);
    fx.run_git(&["commit", "-q", "-m", "rename"]);
    fx.write_file("new 1.txt", "unrelated\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "unrelated"]);
    fx.write_file("new [1].txt", "third\n");
    fx.run_git(&["commit", "-q", "-am", "new edit"]);
    let head = git_stdout(&fx, &["rev-parse", "HEAD"]);
    fx.write_file("new [1].txt", "future\n");
    fx.run_git(&["commit", "-q", "-am", "future"]);
    fx.run_git(&["config", "diff.renames", "false"]);
    let path = to_canon(fx.repo_path.join("new [1].txt"));
    let mut history = Vec::new();
    for skip in 0..5 {
        let page = operations::file_history(
            &fx.registry,
            &fx.repo_str(),
            &path,
            &head,
            1,
            skip,
            &fx.workspace,
        )
        .unwrap();
        assert!(page.len() <= 1);
        history.extend(page);
    }
    assert_eq!(
        history
            .iter()
            .map(|entry| entry.commit.subject.as_str())
            .collect::<Vec<_>>(),
        ["new edit", "rename", "old edit", "create"]
    );
    assert_eq!(history[1].original_path.as_deref(), Some("old name.txt"));
    assert_eq!(history[2].path, "old name.txt");
    for (entry, expected) in history
        .iter()
        .zip(["third\n", "second\n", "second\n", "first\n"])
    {
        let diff = operations::commit_file_diff(
            &fx.registry,
            &fx.repo_str(),
            &entry.commit.sha,
            &entry.path,
            entry.original_path.as_deref(),
            &fx.workspace,
        )
        .unwrap();
        assert_eq!(diff.modified_content, expected);
    }
    fx.write_file("untracked.txt", "untracked\n");
    assert!(operations::file_history(
        &fx.registry,
        &fx.repo_str(),
        &to_canon(fx.repo_path.join("untracked.txt")),
        &head,
        40,
        0,
        &fx.workspace
    )
    .unwrap()
    .is_empty());
}

#[test]
fn file_history_rejects_unauthorized_repositories_outside_paths_and_unsafe_revisions() {
    if skip_if_no_git() {
        return;
    }
    let fx = GitRepoFixture::new();
    fx.write_file("file.txt", "text\n");
    fx.run_git(&["add", "."]);
    fx.run_git(&["commit", "-q", "-m", "seed"]);
    let head = git_stdout(&fx, &["rev-parse", "HEAD"]);
    let path = to_canon(fx.repo_path.join("file.txt"));
    assert!(matches!(
        operations::file_history(
            &WorkspaceRegistry::default(),
            &fx.repo_str(),
            &path,
            &head,
            40,
            0,
            &fx.workspace
        ),
        Err(GitError::PathOutsideWorkspace(_))
    ));
    let outside = TempDir::new().unwrap();
    std::fs::write(outside.path().join("secret.txt"), "secret").unwrap();
    assert!(operations::file_history(
        &fx.registry,
        &fx.repo_str(),
        &to_canon(outside.path().join("secret.txt")),
        &head,
        40,
        0,
        &fx.workspace
    )
    .is_err());
    assert!(operations::file_history(
        &fx.registry,
        &fx.repo_str(),
        &path,
        "--all",
        40,
        0,
        &fx.workspace
    )
    .is_err());
}
