//! Git 命令跨进程返回的数据结构与内部输出类型。
//!
//! 所有公开结构使用 camelCase 序列化，避免前端维护额外的协议转换层。

use serde::{Deserialize, Serialize};

pub(crate) const DEFAULT_TIMEOUT_SECS: u64 = 30;
pub(crate) const MAX_TIMEOUT_SECS: u64 = 180;
pub(crate) const MAX_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
pub(crate) const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const MIN_GIT_VERSION: &str = "2.23";

/// Git 单个阶段的百分比，不代表整次联网操作的完成度。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitProgress {
    pub stage: GitProgressStage,
    pub percent: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GitProgressStage {
    Counting,
    Compressing,
    Receiving,
    Unpacking,
    Resolving,
    Writing,
    Updating,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRepoInfo {
    pub repo_root: String,
    pub branch: String,
    pub upstream: Option<String>,
    pub is_detached: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChangedFile {
    pub path: String,
    pub original_path: Option<String>,
    pub index_status: String,
    pub worktree_status: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub status_label: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusSnapshot {
    pub repo_root: String,
    pub branch: String,
    pub head_sha: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub is_detached: bool,
    pub truncated: bool,
    pub changed_files: Vec<GitChangedFile>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPanelSnapshot {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub graph_revision: Option<String>,
    pub repo: Option<GitRepoInfo>,
    pub status: Option<GitStatusSnapshot>,
}

/// 面板两侧独立统计，失败不影响仓库状态快照。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPanelDiffStats {
    pub worktree: Option<GitLineStats>,
    pub index: Option<GitLineStats>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLineStats {
    pub files: std::collections::HashMap<String, GitFileLineStats>,
    pub added: u64,
    pub removed: u64,
    pub incomplete: bool,
}

/// 单个文件的文本行统计；二进制与无法完整读取的情况分别标记。
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileLineStats {
    pub added: u64,
    pub removed: u64,
    pub incomplete: bool,
    pub is_binary: bool,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscardEntry {
    pub path: String,
    pub untracked: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffResult {
    pub diff_text: String,
    pub truncated: bool,
}

/// Git 差异的可变侧，明确区分工作区与暂存区。
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitDiffSide {
    Worktree,
    Index,
}

/// 编辑器 Quick Diff 使用的 HEAD 文本基线结果。
#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GitQuickDiffBaseline {
    Text {
        repo_root: String,
        relative_path: String,
        head_sha: Option<String>,
        content: String,
    },
    Ignored,
    Unsupported,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffContentResult {
    pub original_content: String,
    pub modified_content: String,
    pub is_binary: bool,
    pub fallback_patch: String,
    pub truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitResult {
    pub commit_sha: String,
    pub summary: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFileChange {
    pub path: String,
    pub original_path: Option<String>,
    pub status: String,
    pub status_label: String,
    pub added: u32,
    pub removed: u32,
    pub is_binary: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLogEntry {
    pub sha: String,
    pub short_sha: String,
    pub author: String,
    pub author_email: String,
    pub timestamp_secs: i64,
    pub parents: Vec<String>,
    pub refs: Vec<GitLogRef>,
    pub subject: String,
}

/// 单文件历史保留每次提交中的路径，重命名前的记录不能使用当前文件名打开。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileHistoryEntry {
    #[serde(flatten)]
    pub commit: GitLogEntry,
    pub path: String,
    pub original_path: Option<String>,
}

/// 提交装饰引用，保留本地、远端和标签的类别供界面区分图标。
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GitLogRefKind {
    Local,
    Remote,
    Tag,
}

/// 引用在提交图谱中的语义角色，区分当前分支、跟踪分支、基准主分支与标签。
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GitLogRefRole {
    Head,
    Upstream,
    Base,
    Tag,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitLogRef {
    pub label: String,
    pub kind: GitLogRefKind,
    pub role: GitLogRefRole,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPushResult {
    pub remote: Option<String>,
    pub branch: Option<String>,
    pub pushed: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchEntry {
    pub name: String,
    pub kind: String, // 本地分支、远程分支、工作树或标签：local | remote | worktree | tag
    pub worktree_path: Option<String>,
    pub is_head: bool,
    pub is_detached: bool,
    pub timestamp_secs: Option<i64>,
    /// 标签提交可达的本地引用类别，不表示标签最初来自哪个远端。
    pub tag_sources: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchListResult {
    pub branches: Vec<GitBranchEntry>,
}

pub(crate) struct GitOutput {
    pub(crate) stdout: Vec<u8>,
    pub(crate) stderr: Vec<u8>,
    pub(crate) exit_code: Option<i32>,
    pub(crate) timed_out: bool,
    pub(crate) truncated: bool,
}

pub(crate) enum TextSource {
    Missing,
    Binary,
    Text(String),
}

impl TextSource {
    pub(crate) fn into_text(self) -> String {
        match self {
            TextSource::Text(text) => text,
            TextSource::Missing | TextSource::Binary => String::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::GitDiffSide;

    #[test]
    fn git_diff_side_only_accepts_explicit_protocol_names() {
        assert!(matches!(
            serde_json::from_str::<GitDiffSide>(r#""worktree""#),
            Ok(GitDiffSide::Worktree)
        ));
        assert!(matches!(
            serde_json::from_str::<GitDiffSide>(r#""index""#),
            Ok(GitDiffSide::Index)
        ));
        assert!(serde_json::from_str::<GitDiffSide>("true").is_err());
    }
}
