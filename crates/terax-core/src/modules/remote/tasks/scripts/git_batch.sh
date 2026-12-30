# 每个输出使用长度帧，不用命令替换保存可能含 NUL 的 Git 输出。
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS= SSH_ASKPASS= GIT_OPTIONAL_LOCKS=0 GCM_INTERACTIVE=Never LC_ALL=C
cd -- "$target" || exit 1
temp_dir=$(mktemp -d) || exit 1
trap 'rm -rf -- "$temp_dir"' 0

# 禁用仓库内可执行的 fsmonitor 钩子，防止只读批次检查执行不受信任程序。
git_safe() {
  git -c core.fsmonitor= "$@"
}

emit() {
  frame_name=$1
  shift
  # 多保留一个字节识别截断，并排空剩余输出；退出状态经独立文件保留，兼容 POSIX sh。
  { "$@" </dev/null 2>"$temp_dir/err"; printf '%s' "$?" >"$temp_dir/code"; } |
    { head -c 2097153 >"$temp_dir/out"; cat >/dev/null; }
  IFS= read -r last_code <"$temp_dir/code" || :
  printf '%s\0%s\0%s\0%s\0' "$frame_name" "$last_code" "$(wc -c <"$temp_dir/out")" "$(wc -c <"$temp_dir/err")"
  cat -- "$temp_dir/out" "$temp_dir/err"
}

case $mode in
snapshot)
  emit root git_safe rev-parse --show-toplevel
  [ "$last_code" = 0 ] || exit 0
  emit status git_safe status --porcelain=v2 --find-renames=50% --branch -z --untracked-files=all
  [ "$last_code" = 0 ] || exit 0
  if [ "$graph" = 1 ]; then
    emit refs git_safe show-ref --head --dereference
    emit symbolic git_safe rev-parse --symbolic-full-name HEAD '@{upstream}'
  fi
  ;;
action)
  case $action in
    fetch) emit action git fetch --prune ;;
    pull) emit action git pull --ff-only --prune ;;
    push)
      emit upstream git_safe rev-parse --abbrev-ref --symbolic-full-name '@{u}'
      [ "$last_code" = 0 ] || exit 0
      emit action git push
      ;;
  esac
  ;;
history)
  emit remote git_safe remote
  remotes=$(cat -- "$temp_dir/out")
  emit branch git_safe symbolic-ref --quiet --short HEAD
  branch=
  if [ "$last_code" = 0 ]; then
    IFS= read -r branch <"$temp_dir/out" || :
  fi
  emit upstream git_safe rev-parse --symbolic-full-name '@{upstream}'
  # 依赖值直接从同一批次的输出读取，不额外建立远端请求。
  upstream=
  if [ "$last_code" = 0 ]; then
    IFS= read -r upstream <"$temp_dir/out" || :
  fi
  head_ref=
  [ -z "$branch" ] || head_ref="refs/heads/$branch"
  has_origin=0
  remote_count=0
  single_remote=
  while IFS= read -r remote_name; do
    [ -n "$remote_name" ] || continue
    remote_count=$((remote_count + 1))
    single_remote=$remote_name
    [ "$remote_name" = origin ] && has_origin=1
  done <<EOF
$remotes
EOF
  base_remote=
  case $upstream in
    refs/remotes/*/*)
      rest=${upstream#refs/remotes/}
      base_remote=${rest%%/*}
      ;;
  esac
  if [ -z "$base_remote" ]; then
    if [ "$has_origin" = 1 ]; then
      base_remote=origin
    elif [ "$remote_count" = 1 ]; then
      base_remote=$single_remote
    fi
  fi
  set -- refs/heads/main refs/heads/master
  if [ "$has_origin" = 1 ]; then
    set -- refs/remotes/origin/HEAD refs/remotes/origin/main refs/remotes/origin/master "$@"
  fi
  if [ -n "$base_remote" ] && [ "$base_remote" != origin ]; then
    set -- "refs/remotes/$base_remote/HEAD" "refs/remotes/$base_remote/main" "refs/remotes/$base_remote/master" "$@"
  fi
  base_primary_sym=
  base_origin_sym=
  base_existing="
"
  while IFS=' ' read -r ref sym; do
    [ -n "$ref" ] || continue
    if [ -n "$base_remote" ] && [ "$ref" = "refs/remotes/$base_remote/HEAD" ] && [ -n "$sym" ]; then
      base_primary_sym=$sym
    elif [ "$ref" = "refs/remotes/origin/HEAD" ] && [ -n "$sym" ]; then
      base_origin_sym=$sym
    else
      base_existing="${base_existing}${ref}
"
    fi
  done <<EOF
$(git_safe for-each-ref --format='%(refname) %(symref)' "$@" 2>/dev/null)
EOF
  base=
  if [ -n "$base_primary_sym" ]; then
    base=$base_primary_sym
  elif [ -n "$base_origin_sym" ]; then
    base=$base_origin_sym
  else
    for candidate do
      case $candidate in */HEAD) continue ;; esac
      case $base_existing in
        *"
$candidate
"*)
          base=$candidate
          break
          ;;
      esac
    done
  fi
  if [ -n "$base" ] && { [ "$base" = "$head_ref" ] || [ "$base" = "$upstream" ]; }; then
    base=
  fi
  if [ -n "$base" ]; then
    emit base printf '%s\n' "$base"
  else
    emit base true
  fi
  set -- HEAD
  [ -z "$upstream" ] || set -- "$@" "$upstream"
  [ -z "$base" ] || set -- "$@" "$base"
  emit log git_safe log --no-color --no-ext-diff --no-textconv --topo-order --ignore-missing --max-count="$limit" --skip="$skip" --format="$history_format" "$@" --
  ;;
statistics)
  emit worktree git_safe diff --numstat -z --find-renames=50% --no-ext-diff --no-textconv
  emit index git_safe diff --numstat -z --find-renames=50% --no-ext-diff --no-textconv --cached
  root=$(pwd -P) || exit 1
  root=${root%/}
  for path do
    # 未跟踪文件只在执行环境内统计；拒绝链接越界、末级符号链接和过大文件。
    case $path in */*) parent=${path%/*} ;; *) parent=. ;; esac
    parent=$(cd -P -- "$parent" && pwd -P) || parent=
    case $parent in "$root"|"$root"/*) inside=1 ;; *) inside=0 ;; esac
    if [ "$inside" = 0 ] || [ -L "$path" ] || [ ! -f "$path" ] || ! size=$(stat -c %s -- "$path") || [ "$size" -gt 2097152 ]; then
      emit "untracked:$path" false
    else
      emit "untracked:$path" git_safe diff --no-index --numstat -z --no-ext-diff --no-textconv -- /dev/null "$path"
    fi
  done
  ;;
esac
