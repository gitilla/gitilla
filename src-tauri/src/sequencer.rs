pub mod bisect;
use crate::{
    repository::{ensure_idle, git, git_command, inspect_repository},
    worktree::read_worktree_changes,
};
use serde::Serialize;
use std::{fs, path::Path};

#[derive(Debug, Serialize)]
pub struct CommitOperationState {
    pub kind: Option<String>,
    pub active: bool,
    pub conflicts: usize,
    pub detail: String,
    /// What is being merged or rebased onto, and the branch receiving it, named for the banner.
    pub source: Option<String>,
    pub target: Option<String>,
    /// Unreferenced commits from the bisect session.
    pub leftover: Vec<String>,
    pub bisect: Option<bisect::Session>,
}

/// A readable name for a commit: the branch or tag pointing at it, else its short id.
fn ref_name(root: &Path, rev: &str) -> Option<String> {
    let named = git(root, &["name-rev", "--name-only", "--no-undefined", "--exclude=refs/stash", rev]).ok()?;
    let name = String::from_utf8_lossy(&named.stdout).trim().to_owned();
    if named.status.success() && !name.is_empty() && !name.contains(['~', '^']) {
        return Some(name.trim_start_matches("remotes/").trim_start_matches("tags/").to_owned());
    }
    let short = git(root, &["rev-parse", "--short", rev]).ok()?;
    short.status.success().then(|| String::from_utf8_lossy(&short.stdout).trim().to_owned())
}

/// Source and target of a merge or rebase in progress.
fn operation_names(root: &Path, kind: Option<&str>) -> (Option<String>, Option<String>) {
    let branch = || {
        let output = git(root, &["symbolic-ref", "--short", "-q", "HEAD"]).ok()?;
        output.status.success().then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
    };
    match kind {
        Some("merge") => (ref_name(root, "MERGE_HEAD"), branch()),
        Some("rebase") => {
            let read = |name: &str| ["rebase-merge", "rebase-apply"].iter().find_map(|dir| {
                let path = state_path(root, &format!("{dir}/{name}")).ok()?;
                fs::read_to_string(path).ok().map(|text| text.trim().to_owned())
            });
            let onto = read("onto").and_then(|oid| ref_name(root, &oid));
            let head = read("head-name").map(|name| name.trim_start_matches("refs/heads/").to_owned());
            (onto, head)
        }
        _ => (None, None),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebasePreview {
    pub branch: String,
    pub head: String,
    pub onto: String,
    pub commits: Vec<RebaseCommit>,
    /// The branch's upstream (or "remote"), named when some commits are already published.
    pub published_on: Option<String>,
    /// Local changes block the rebase until they are committed or stashed.
    pub dirty: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseCommit {
    pub id: String,
    pub subject: String,
    /// Reachable from a remote-tracking branch: rewriting it needs a force push.
    pub published: bool,
}

fn state_path(root: &Path, name: &str) -> Result<std::path::PathBuf, String> {
    let output = git(
        root,
        &["rev-parse", "--path-format=absolute", "--git-path", name],
    )?;
    if !output.status.success() {
        return Err(app_error!("sequence.error.operationCheckFailed"));
    }
    Ok(String::from_utf8(output.stdout)
        .map_err(|_| app_error!("commit.error.statePathNotUtf8"))?
        .trim_end_matches('\n')
        .into())
}

fn read_state(root: &Path) -> Result<CommitOperationState, String> {
    let kind = if state_path(root, "rebase-merge")?.exists()
        || state_path(root, "rebase-apply")?.exists()
    {
        Some("rebase")
    } else if state_path(root, "REVERT_HEAD")?.exists() {
        Some("revert")
    } else if state_path(root, "CHERRY_PICK_HEAD")?.exists() {
        Some("cherry-pick")
    } else if state_path(root, "MERGE_HEAD")?.exists() {
        Some("merge")
    } else {
        let todo = state_path(root, "sequencer/todo")?;
        if todo.exists() {
            let todo = fs::read_to_string(todo).map_err(|e| e.to_string())?;
            match todo
                .lines()
                .find(|line| !line.is_empty() && !line.starts_with('#'))
            {
                Some(line) if line.starts_with("revert ") => Some("revert"),
                Some(line) if line.starts_with("pick ") => Some("cherry-pick"),
                _ => None,
            }
        } else {
            None
        }
    };
    let kind = if kind.is_some() {
        kind
    } else if state_path(root, "BISECT_LOG")?.exists() {
        Some("bisect")
    } else {
        None
    };
    let (source, target) = operation_names(root, kind);
    Ok(CommitOperationState {
        source,
        target,
        leftover: Vec::new(),
        bisect: if kind == Some("bisect") { Some(bisect::session(root)?) } else { None },
        active: kind.is_some(),
        kind: kind.map(str::to_owned),
        conflicts: read_worktree_changes(root)?.conflicts.len(),
        detail: String::new(),
    })
}

/// A later mark can replace refs/bisect/bad. Save the replay records before reset
/// removes them, accepting only full object IDs, never options or revision syntax.
fn bisect_candidates(root: &Path) -> Result<Vec<String>, String> {
    let head = head_id(root)?;
    let mut ids = vec![head.clone()];
    let log = fs::read(state_path(root, "BISECT_LOG")?).map_err(|e| e.to_string())?;
    for line in String::from_utf8_lossy(&log).lines() {
        let Some(record) = line.strip_prefix("git bisect ") else {
            continue;
        };
        let mut fields = record.split_ascii_whitespace();
        if fields.next() == Some("start") {
            continue;
        }
        for id in fields {
            if id.len() == head.len() && id.bytes().all(|b| b.is_ascii_hexdigit()) {
                ids.push(id.to_owned());
            }
        }
    }
    ids.sort_unstable();
    ids.dedup();
    Ok(ids)
}

fn leftover_commits(root: &Path, candidates: &[String]) -> Result<Vec<String>, String> {
    // Bound the command line even for long automated bisects.
    let mut seen = std::collections::HashSet::new();
    let mut commits = Vec::new();
    for batch in candidates.chunks(256) {
        let mut args = vec!["rev-list"];
        args.extend(batch.iter().map(String::as_str));
        args.extend(["--not", "HEAD", "--branches", "--tags", "--remotes"]);
        let output = git(root, &args)?;
        if !output.status.success() {
            return Err(app_error!("sequence.error.operationCheckFailed"));
        }
        for id in String::from_utf8_lossy(&output.stdout).lines() {
            if seen.insert(id.to_owned()) {
                commits.push(id.to_owned());
            }
        }
    }
    Ok(commits)
}

fn head_id(root: &Path) -> Result<String, String> {
    let output = git(root, &["rev-parse", "HEAD"])?;
    if !output.status.success() {
        return Err(app_error!("sequence.error.operationCheckFailed"));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

/// Stops a bisect with plain `git bisect reset`. Never forces, and never runs while
/// a merge, rebase, cherry-pick or revert is the operation `read_state` reports.
pub fn run_bisect(path: &Path, action: &str) -> Result<CommitOperationState, String> {
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("files.disabled.bareRepository"));
    }
    let root = Path::new(&repository.path);
    if action == "status" {
        return read_state(root);
    }
    if action != "reset" {
        return Err(app_error!("sequence.error.invalidOperation"));
    }
    let current = read_state(root)?;
    match current.kind.as_deref() {
        Some("bisect") => {}
        Some(operation) => {
            return Err(app_error!("bisect.error.blockedByOperation", operation = operation));
        }
        None => return Err(app_error!("bisect.error.noneInProgress")),
    }
    reset_bisect(root, None)
}

fn reset_bisect(root: &Path, destination: Option<&str>) -> Result<CommitOperationState, String> {
    let candidates = bisect_candidates(root)?;
    let output = crate::activity::output(
        root,
        git_command(root)
            .args(["bisect", "reset"])
            .args(destination)
            .env("GIT_EDITOR", ":")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "Never"),
    )
    .map_err(|e| e.to_string())?;
    if !output.status.success() {
        let detail = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout).trim(),
            String::from_utf8_lossy(&output.stderr).trim()
        )
        .trim()
        .to_owned();
        return Err(app_error!("bisect.error.resetFailed", detail = detail));
    }
    let mut state = read_state(root)?;
    // The bisect is already stopped. A listing failure must not turn that into an error.
    state.leftover = leftover_commits(root, &candidates).unwrap_or_default();
    Ok(state)
}

pub fn preview_rebase(path: &Path, onto: &str) -> Result<RebasePreview, String> {
    let repo = inspect_repository(path)?;
    let branch = repo
        .branch
        .ok_or_else(|| app_error!("rebase.error.needsLocalBranch"))?;
    let head = repo.head.ok_or_else(|| app_error!("rebase.error.noHead"))?;
    if !valid_oid(onto) {
        return Err(app_error!("rebase.error.invalidTarget"));
    }
    let output = git(
        Path::new(&repo.path),
        &["rev-parse", "--verify", &format!("{onto}^{{commit}}")],
    )?;
    if !output.status.success() || String::from_utf8_lossy(&output.stdout).trim() != onto {
        return Err(app_error!("rebase.error.targetMissing"));
    }
    let output = git(
        Path::new(&repo.path),
        &[
            "log",
            "-z",
            "--reverse",
            "--topo-order",
            "--format=%H%x00%s",
            &format!("{onto}..{head}"),
        ],
    )?;
    if !output.status.success() {
        return Err(app_error!("rebase.error.previewFailed"));
    }
    let fields: Vec<_> = output.stdout.split(|b| *b == 0).collect();
    let mut commits = Vec::new();
    for pair in fields.chunks_exact(2) {
        let id = String::from_utf8_lossy(pair[0]).trim().to_owned();
        let subject = String::from_utf8_lossy(pair[1])
            .trim_end_matches('\n')
            .to_owned();
        if !id.is_empty() {
            commits.push(RebaseCommit { id, subject, published: false });
        }
    }
    let root = Path::new(&repo.path);
    let unpublished = git(root, &["rev-list", &format!("{onto}..{head}"), "--not", "--remotes"])?;
    if !unpublished.status.success() {
        return Err(app_error!("rebase.error.previewFailed"));
    }
    let unpublished = String::from_utf8_lossy(&unpublished.stdout);
    let unpublished: std::collections::HashSet<_> = unpublished.lines().collect();
    for commit in &mut commits {
        commit.published = !unpublished.contains(commit.id.as_str());
    }
    let published_on = if commits.iter().any(|commit| commit.published) {
        let upstream = git(root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])?;
        Some(if upstream.status.success() { String::from_utf8_lossy(&upstream.stdout).trim().to_owned() } else { "remote".to_owned() })
    } else {
        None
    };
    let status = git(root, &["status", "--porcelain=v1", "--untracked-files=all"])?;
    let dirty = !status.status.success() || !status.stdout.is_empty();
    Ok(RebasePreview {
        branch,
        head,
        onto: onto.to_owned(),
        commits,
        published_on,
        dirty,
    })
}

fn valid_oid(id: &str) -> bool {
    (id.len() == 40 || id.len() == 64) && id.bytes().all(|c| c.is_ascii_hexdigit())
}

fn sequence_editor() -> Result<(std::path::PathBuf, String), String> {
    // A unique name per call: concurrent rebases in one process must not share (and delete) the script.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let path = std::env::temp_dir().join(format!(
        "gitilla-sequence-{}-{}.sh",
        std::process::id(),
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    fs::write(&path, r#"#!/bin/sh
awk -v order="$GITILLA_REBASE_ORDER" -v actions="$GITILLA_REBASE_ACTIONS" 'BEGIN { n=split(order, ids, ","); split(actions, acts, ",") } /^pick / { line[$2]=$0; next } { other[++count]=$0 } END { for (i=1; i<=n; i++) for (id in line) if (substr(ids[i], 1, length(id)) == id) { l=line[id]; if (acts[i] != "") sub(/^pick/, acts[i], l); print l } for (i=1; i<=count; i++) print other[i] }' "$1" > "$1.gitilla" && mv "$1.gitilla" "$1"
"#).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    }
    let command = format!("sh '{}'", path.to_string_lossy().replace('\'', "'\\''"));
    Ok((path, command))
}

pub fn run_operation(
    path: &Path,
    kind: &str,
    mainline: Option<usize>,
    action: &str,
    ids: &[String],
    expected_head: &str,
    expected_branch: &str,
) -> Result<CommitOperationState, String> {
    if !["cherry-pick", "revert", "rebase"].contains(&kind) {
        return Err(app_error!("sequence.error.invalidOperation"));
    }
    let rebasing = kind == "rebase";
    let reverting = kind == "revert";
    let label = if rebasing {
        "Rebase"
    } else if reverting {
        "Revert"
    } else {
        "Cherry-pick"
    };
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("files.disabled.bareRepository"));
    }
    let root = Path::new(&repository.path);
    if action == "status" {
        return read_state(root);
    }
    let mut args = vec![kind];
    let parent_number = mainline.unwrap_or(0).to_string();
    let revisions: Vec<String> = ids
        .iter()
        .map(|id| {
            if reverting {
                format!("{id}^!")
            } else {
                id.clone()
            }
        })
        .collect();
    match action {
        "start" => {
            ensure_idle(root)?;
            if repository.head.as_deref() != Some(expected_head)
                || repository.branch.as_deref() != Some(expected_branch)
            {
                return Err(app_error!("sequence.error.headChanged", operation = label));
            }
            let status = git(root, &["status", "--porcelain=v1", "--untracked-files=all"])?;
            if !status.status.success() || !status.stdout.is_empty() {
                return Err(app_error!("sequence.error.dirtyWorkingTree", operation = label));
            }
            if reverting && ids.len() != 1 {
                return Err(app_error!("revert.error.selectOne"));
            }
            if rebasing {
                return Err(app_error!("rebase.error.usePreview"));
            }
            if !reverting && mainline.is_some() {
                return Err(app_error!("sequence.error.invalidParent"));
            }
            if ids.is_empty() || ids.len() > 2000 {
                return Err(app_error!("cherryPick.error.selectionRange"));
            }
            let ignored = git(
                root,
                &[
                    "ls-files",
                    "--others",
                    "--ignored",
                    "--exclude-standard",
                    "--directory",
                    "-z",
                ],
            )?;
            if !ignored.status.success() {
                return Err(app_error!("sequence.error.ignoredFilesCheckFailed"));
            }
            let ignored: Vec<&[u8]> = ignored
                .stdout
                .split(|b| *b == 0)
                .filter(|p| !p.is_empty())
                .map(|p| p.strip_suffix(b"/").unwrap_or(p))
                .collect();
            let mut seen = std::collections::HashSet::new();
            // Validate the entire selection before Git can create the first commit.
            for id in ids {
                if !(id.len() == 40 || id.len() == 64)
                    || !id.bytes().all(|c| c.is_ascii_hexdigit())
                    || !seen.insert(id)
                {
                    return Err(app_error!("sequence.error.invalidSelection"));
                }
                let output = git(root, &["rev-list", "--parents", "-n", "1", id])?;
                if !output.status.success() || output.stdout.is_empty() {
                    return Err(
                        app_error!("sequence.error.commitMissing"),
                    );
                }
                let parents: Vec<String> = String::from_utf8_lossy(&output.stdout)
                    .split_whitespace()
                    .skip(1)
                    .map(str::to_owned)
                    .collect();
                if parents.len() > 1 && !reverting {
                    return Err(app_error!("cherryPick.error.mergeUnsupported"));
                }
                if reverting
                    && ((parents.len() > 1
                        && !mainline.is_some_and(|n| n > 0 && n <= parents.len()))
                        || (parents.len() < 2 && mainline.is_some()))
                {
                    return Err(app_error!("revert.error.invalidMainline"));
                }
                if !ignored.is_empty() {
                    let mut diff_args = vec![
                        "diff-tree",
                        "--root",
                        "--no-commit-id",
                        "--name-only",
                        "--no-renames",
                        "-r",
                        "-z",
                    ];
                    if parents.len() > 1 {
                        diff_args.push(&parents[mainline.unwrap() - 1]);
                    }
                    diff_args.extend([id.as_str(), "--"]);
                    let touched = git(root, &diff_args)?;
                    if !touched.status.success() {
                        return Err(app_error!("sequence.error.ignoredFilesCheckFailed"));
                    }
                    // Git's merge machinery may overwrite ignored files without warning.
                    for path in touched.stdout.split(|b| *b == 0).filter(|p| !p.is_empty()) {
                        if ignored.iter().any(|ignored| {
                            path == *ignored
                                || path
                                    .strip_prefix(*ignored)
                                    .is_some_and(|rest| rest.starts_with(b"/"))
                                || ignored
                                    .strip_prefix(path)
                                    .is_some_and(|rest| rest.starts_with(b"/"))
                        }) {
                            return Err(app_error!("sequence.error.ignoredFiles", operation = label, path = String::from_utf8_lossy(path)));
                        }
                    }
                }
            }
            if reverting {
                args.push("--no-edit");
                if mainline.is_some() {
                    args.extend(["--mainline", &parent_number]);
                }
                // A one-commit walk retains sequencer state after empty results or failed hooks.
                args.push("--do-walk");
            } else {
                args.push("--no-walk=unsorted");
            }
            args.push("--");
            args.extend(revisions.iter().map(String::as_str));
        }
        "continue" | "skip" | "abort" => {
            if read_state(root)?.kind.as_deref() != Some(kind) {
                return Err(app_error!("sequence.error.noneInProgress", operation = label));
            }
            args.push(match action {
                "continue" => "--continue",
                "skip" => "--skip",
                _ => "--abort",
            });
        }
        _ => return Err(app_error!("sequence.error.invalidOperation")),
    }
    let output = crate::activity::output(root, git_command(root)
        .args(args)
        .env("GIT_EDITOR", ":")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never"))
        .map_err(|e| e.to_string())?;
    let mut state = read_state(root)?;
    if !output.status.success() {
        state.detail = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout).trim(),
            String::from_utf8_lossy(&output.stderr).trim()
        )
        .trim()
        .into();
        // Git drops REVERT_HEAD before running commit hooks, so a failed hook needs it for --continue.
        if reverting
            && action == "start"
            && state.kind.as_deref() == Some("revert")
            && state.conflicts == 0
            && !state_path(root, "REVERT_HEAD")?.exists()
            && git(root, &["diff", "--cached", "--quiet"])?.status.code() == Some(1)
            && inspect_repository(root)?.head.as_deref() == Some(expected_head)
        {
            let marker = git(
                root,
                &[
                    "update-ref",
                    "REVERT_HEAD",
                    &ids[0],
                    &"0".repeat(ids[0].len()),
                ],
            )?;
            if !marker.status.success() {
                state.detail.push_str(&format!(
                    "\n{}",
                    String::from_utf8_lossy(&marker.stderr).trim()
                ));
            }
        }
        if !state.active {
            return Err(app_error!("sequence.error.notCompleted", operation = label, detail = state.detail));
        }
    }
    Ok(state)
}

pub fn run_rebase(
    path: &Path,
    action: &str,
    onto: &str,
    ids: &[String],
    expected_head: &str,
    expected_branch: &str,
    interactive: bool,
    actions: &[String],
) -> Result<CommitOperationState, String> {
    let repo = inspect_repository(path)?;
    if repo.bare {
        return Err(app_error!("files.disabled.bareRepository"));
    }
    let root = Path::new(&repo.path);
    if action == "status" {
        return read_state(root);
    }
    let mut editor = None;
    let mut command = git_command(root);
    let mut args: Vec<String> = Vec::new();
    match action {
        "start" => {
            ensure_idle(root)?;
            let preview = preview_rebase(root, onto)?;
            if preview.head != expected_head || preview.branch != expected_branch {
                return Err(app_error!("rebase.error.headChanged"));
            }
            if preview.commits.is_empty() {
                return Err(app_error!("rebase.error.nothingToMove"));
            }
            let status = git(root, &["status", "--porcelain=v1", "--untracked-files=all"])?;
            if !status.status.success() || !status.stdout.is_empty() {
                return Err(app_error!("rebase.error.dirtyWorkingTree"));
            }
            let ignored = git(
                root,
                &[
                    "ls-files",
                    "--others",
                    "--ignored",
                    "--exclude-standard",
                    "--directory",
                    "-z",
                ],
            )?;
            let touched = git(
                root,
                &[
                    "diff",
                    "--name-only",
                    "--no-renames",
                    "-z",
                    &format!("{onto}..{}", preview.head),
                    "--",
                ],
            )?;
            if !ignored.status.success() || !touched.status.success() {
                return Err(app_error!("sequence.error.ignoredFilesCheckFailed"));
            }
            let ignored: Vec<_> = ignored
                .stdout
                .split(|b| *b == 0)
                .filter(|p| !p.is_empty())
                .map(|p| p.strip_suffix(b"/").unwrap_or(p))
                .collect();
            for path in touched.stdout.split(|b| *b == 0).filter(|p| !p.is_empty()) {
                if ignored.iter().any(|other| {
                    path == *other
                        || path
                            .strip_prefix(*other)
                            .is_some_and(|rest| rest.starts_with(b"/"))
                        || other
                            .strip_prefix(path)
                            .is_some_and(|rest| rest.starts_with(b"/"))
                }) {
                    return Err(app_error!("rebase.error.ignoredFiles", path = String::from_utf8_lossy(path)));
                }
            }
            if interactive {
                let merges = git(
                    root,
                    &["rev-list", "--merges", &format!("{onto}..{}", preview.head)],
                )?;
                if !merges.stdout.is_empty() {
                    return Err(
                        app_error!("rebase.error.mergeCommitsInRange"),
                    );
                }
                let expected: std::collections::HashSet<_> =
                    preview.commits.iter().map(|c| c.id.as_str()).collect();
                let supplied: std::collections::HashSet<_> =
                    ids.iter().map(String::as_str).collect();
                if ids.len() != expected.len()
                    || supplied.len() != ids.len()
                    || supplied != expected
                    || ids.iter().any(|id| !valid_oid(id))
                {
                    return Err(app_error!("rebase.error.invalidOrder"));
                }
                // One action per commit, in the same order: pick, squash into the previous kept
                // commit, or drop. No actions means pick everything.
                if !actions.is_empty() {
                    if actions.len() != ids.len()
                        || actions
                            .iter()
                            .any(|action| !["pick", "squash", "drop"].contains(&action.as_str()))
                    {
                        return Err(
                            app_error!("rebase.error.invalidActions")
                        );
                    }
                    match actions.iter().find(|action| *action != "drop") {
                        None => {
                            return Err(
                                app_error!("rebase.error.allDropped"),
                            );
                        }
                        Some(first) if first == "squash" => {
                            return Err(
                                app_error!("rebase.error.squashFirst"),
                            );
                        }
                        _ => {}
                    }
                }
                let (path, sequence_editor) = sequence_editor()?;
                editor = Some(path);
                command
                    .env("GIT_SEQUENCE_EDITOR", sequence_editor)
                    .env("GITILLA_REBASE_ORDER", ids.join(","))
                    .env("GITILLA_REBASE_ACTIONS", actions.join(","));
                args.push("--interactive".into());
            }
            args.extend(["--onto".into(), onto.into(), onto.into()]);
        }
        "continue" | "skip" | "abort" => {
            if read_state(root)?.kind.as_deref() != Some("rebase") {
                return Err(app_error!("rebase.error.noneInProgress"));
            }
            args.push(
                match action {
                    "continue" => "--continue",
                    "skip" => "--skip",
                    _ => "--abort",
                }
                .into(),
            );
        }
        _ => return Err(app_error!("sequence.error.invalidOperation")),
    }
    command
        .arg("rebase")
        .args(args)
        .env("GIT_EDITOR", ":")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never");
    let output = crate::activity::output(root, &mut command).map_err(|e| e.to_string())?;
    if let Some(path) = editor {
        let _ = fs::remove_file(path);
    }
    let mut state = read_state(root)?;
    if !output.status.success() {
        state.detail = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout).trim(),
            String::from_utf8_lossy(&output.stderr).trim()
        )
        .trim()
        .into();
        if !state.active {
            return Err(app_error!("rebase.error.notCompleted", detail = state.detail));
        }
    }
    Ok(state)
}

/// Merges a local or remote-tracking branch (full ref name) into the current branch:
/// fast-forward when possible, otherwise a merge commit; conflicts leave MERGE_HEAD for the app.
pub fn run_merge(
    path: &Path,
    action: &str,
    source: &str,
    expected_head: &str,
    expected_branch: &str,
) -> Result<CommitOperationState, String> {
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("files.disabled.bareRepository"));
    }
    let root = Path::new(&repository.path);
    let message;
    let args = match action {
        // start: fast-forward when possible; fast-forward: only move the pointer; no-ff: always a merge commit.
        "start" | "fast-forward" | "no-ff" => {
            ensure_idle(root)?;
            if repository.head.as_deref() != Some(expected_head)
                || repository.branch.as_deref() != Some(expected_branch)
            {
                return Err(app_error!("merge.error.headChanged"));
            }
            if !(source.starts_with("refs/heads/") || source.starts_with("refs/remotes/"))
                || source == format!("refs/heads/{expected_branch}")
                || !git(root, &["show-ref", "--verify", "--quiet", source])?
                    .status
                    .success()
            {
                return Err(app_error!("merge.error.chooseOtherBranch"));
            }
            let status = git(root, &["status", "--porcelain=v1", "--untracked-files=all"])?;
            if !status.status.success() || !status.stdout.is_empty() {
                return Err(app_error!("merge.error.dirtyWorkingTree"));
            }
            let ignored = git(
                root,
                &[
                    "ls-files",
                    "--others",
                    "--ignored",
                    "--exclude-standard",
                    "--directory",
                    "-z",
                ],
            )?;
            let touched = git(
                root,
                &[
                    "diff",
                    "--name-only",
                    "--no-renames",
                    "-z",
                    &format!("HEAD...{source}"),
                    "--",
                ],
            )?;
            if !ignored.status.success() || !touched.status.success() {
                return Err(app_error!("sequence.error.ignoredFilesCheckFailed"));
            }
            // Git's merge machinery may overwrite ignored files without warning.
            for ignored in ignored.stdout.split(|b| *b == 0).filter(|p| !p.is_empty()) {
                let ignored = ignored.strip_suffix(b"/").unwrap_or(ignored);
                if let Some(path) = touched.stdout.split(|b| *b == 0).find(|path| {
                    !path.is_empty()
                        && (*path == ignored
                            || path
                                .strip_prefix(ignored)
                                .is_some_and(|rest| rest.starts_with(b"/"))
                            || ignored
                                .strip_prefix(*path)
                                .is_some_and(|rest| rest.starts_with(b"/")))
                }) {
                    return Err(app_error!("merge.error.ignoredFiles", path = String::from_utf8_lossy(path)));
                }
            }
            // Full ref names avoid tag ambiguity; the message keeps Git's usual wording.
            message = match source.strip_prefix("refs/heads/") {
                Some(name) => format!("Merge branch '{name}'"),
                None => format!("Merge remote-tracking branch '{}'", &source[13..]),
            };
            vec![
                "merge",
                "--no-edit",
                match action {
                    "fast-forward" => "--ff-only",
                    "no-ff" => "--no-ff",
                    _ => "--ff",
                },
                "--no-autostash",
                "-m",
                &message,
                source,
            ]
        }
        "continue" | "abort" => {
            if read_state(root)?.kind.as_deref() != Some("merge") {
                return Err(app_error!("merge.error.noneInProgress"));
            }
            vec![
                "merge",
                if action == "continue" {
                    "--continue"
                } else {
                    "--abort"
                },
            ]
        }
        _ => return Err(app_error!("sequence.error.invalidOperation")),
    };
    let output = crate::activity::output(
        root,
        git_command(root)
            .args(args)
            .env("GIT_EDITOR", ":")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "Never"),
    )
    .map_err(|e| e.to_string())?;
    let mut state = read_state(root)?;
    if !output.status.success() {
        state.detail = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout).trim(),
            String::from_utf8_lossy(&output.stderr).trim()
        )
        .trim()
        .into();
        if !state.active {
            return Err(app_error!("merge.error.notCompleted", detail = state.detail));
        }
    }
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    fn revert(
        f: &Fixture,
        action: &str,
        ids: &[String],
        head: &str,
    ) -> Result<CommitOperationState, String> {
        run_operation(&f.0, "revert", None, action, ids, head, "main")
    }

    #[test]
    fn revert_preserves_history_and_later_changes_and_can_undo_a_root_commit() {
        let f = Fixture::new("revert-history");
        f.write("file", "base\n");
        let base = f.commit("base");
        f.write("file", "changed\n");
        let target = f.commit("change è <script>");
        f.write("later", "keep\n");
        let head = f.commit("later");
        assert!(
            !revert(&f, "start", &[target.clone()], &head)
                .unwrap()
                .active
        );
        assert_eq!(f.run(&["rev-parse", "HEAD^"]), head);
        assert_eq!(f.run(&["show", "HEAD:file"]), "base");
        assert_eq!(f.run(&["show", "HEAD:later"]), "keep");
        assert_eq!(
            f.run(&["show", "-s", "--format=%s", "HEAD"]),
            "Revert \"change è <script>\""
        );
        assert!(
            f.run(&["show", "-s", "--format=%B", "HEAD"])
                .contains(&target)
        );
        assert_eq!(f.run(&["rev-list", "--count", "HEAD"]), "4");
        let head = f.run(&["rev-parse", "HEAD"]);
        assert!(!revert(&f, "start", &[base], &head).unwrap().active);
        assert!(!f.0.join("file").exists());
        assert!(f.0.join("later").exists());
        assert_eq!(f.run(&["status", "--porcelain"]), "");
    }

    #[test]
    fn revert_conflicts_resume_via_resolver_skip_or_abort_and_never_as_cherry_pick() {
        for action in ["continue", "skip", "abort"] {
            let f = Fixture::new("revert-conflict");
            f.write("file", "base\n");
            f.commit("base");
            f.write("file", "target\n");
            let target = f.commit("target");
            f.write("file", "later\n");
            let head = f.commit("later");
            let state = revert(&f, "start", &[target.clone()], &head).unwrap();
            assert!(state.active);
            assert_eq!(state.kind.as_deref(), Some("revert"));
            assert_eq!(state.conflicts, 1);
            assert_eq!(
                cherry_pick(&f.0, "status", &[], "", "")
                    .unwrap()
                    .kind
                    .as_deref(),
                Some("revert")
            );
            assert!(cherry_pick(&f.0, "abort", &[], "", "").is_err());
            assert!(revert(&f, "continue", &[], "").unwrap().active);
            if action == "continue" {
                let snapshot = crate::conflicts::read_conflict(&f.0, "file").unwrap();
                crate::conflicts::resolve_conflict(&f.0, &snapshot, "result", "resolved è\n")
                    .unwrap();
            }
            assert!(!revert(&f, action, &[], "").unwrap().active);
            if action == "continue" {
                assert_eq!(f.run(&["rev-parse", "HEAD^"]), head);
                assert_eq!(f.run(&["show", "HEAD:file"]), "resolved è");
            } else {
                assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
                assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), "later\n");
            }
            assert_eq!(f.run(&["status", "--porcelain"]), "");
            assert!(!f.0.join(".git/REVERT_HEAD").exists());
            assert!(revert(&f, "abort", &[], "").is_err());
        }
    }

    #[test]
    fn merge_revert_requires_an_explicit_valid_parent_and_preserves_the_chosen_tree() {
        for parent in [1, 2] {
            let f = Fixture::new("revert-merge");
            f.write("base", "base\n");
            f.commit("base");
            f.run(&["checkout", "-b", "feature"]);
            f.write("feature", "feature\n");
            let feature = f.commit("feature");
            f.run(&["checkout", "main"]);
            f.write("main", "main\n");
            let main = f.commit("main");
            f.run(&["merge", "--no-ff", "feature", "-m", "merge"]);
            let head = f.run(&["rev-parse", "HEAD"]);
            for invalid in [None, Some(0), Some(3)] {
                assert!(
                    run_operation(
                        &f.0,
                        "revert",
                        invalid,
                        "start",
                        &[head.clone()],
                        &head,
                        "main"
                    )
                    .is_err()
                );
                assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
                assert_eq!(f.run(&["status", "--porcelain"]), "");
            }
            assert!(
                !run_operation(
                    &f.0,
                    "revert",
                    Some(parent),
                    "start",
                    &[head.clone()],
                    &head,
                    "main"
                )
                .unwrap()
                .active
            );
            let expected = if parent == 1 { main } else { feature.clone() };
            assert_eq!(
                f.run(&["rev-parse", "HEAD^{tree}"]),
                f.run(&["rev-parse", &format!("{expected}^{{tree}}")])
            );
            assert_eq!(f.run(&["rev-parse", "HEAD^"]), head);
            assert_eq!(f.run(&["rev-parse", "feature"]), feature);
        }
    }

    #[test]
    fn revert_rejects_invalid_targets_dirty_worktrees_and_stale_previews() {
        let f = Fixture::new("revert-safe");
        f.write("file", "base\n");
        let base = f.commit("base");
        f.write("file", "target\n");
        let head = f.commit("target");
        let index = fs::read(f.0.join(".git/index")).unwrap();
        for ids in [
            vec![],
            vec![base.clone(), head.clone()],
            vec!["--abort".into()],
            vec!["a".repeat(40)],
        ] {
            assert!(revert(&f, "start", &ids, &head).is_err());
        }
        assert!(revert(&f, "start", &[head.clone()], &base).is_err());
        assert!(
            run_operation(
                &f.0,
                "revert",
                None,
                "start",
                &[head.clone()],
                &head,
                "wrong"
            )
            .is_err()
        );
        assert!(
            run_operation(
                &f.0,
                "revert",
                Some(1),
                "start",
                &[head.clone()],
                &head,
                "main"
            )
            .is_err()
        );
        assert!(
            run_operation(&f.0, "reset", None, "start", &[head.clone()], &head, "main").is_err()
        );
        assert!(revert(&f, "invalid", &[], "").is_err());
        assert_eq!(fs::read(f.0.join(".git/index")).unwrap(), index);
        for operation in ["MERGE_HEAD", "CHERRY_PICK_HEAD", "rebase-merge"] {
            let path = f.0.join(".git").join(operation);
            f.write(&format!(".git/{operation}"), &head);
            assert!(revert(&f, "start", &[head.clone()], &head).is_err());
            fs::remove_file(path).unwrap();
        }
        for staged in [false, true] {
            f.write("file", "keep me\n");
            if staged {
                f.run(&["add", "file"]);
            }
            assert!(revert(&f, "start", &[head.clone()], &head).is_err());
            assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), "keep me\n");
        }
        f.run(&["restore", "--staged", "--worktree", "--", "file"]);
        f.write("untracked", "keep me");
        assert!(revert(&f, "start", &[head.clone()], &head).is_err());
        assert_eq!(
            fs::read_to_string(f.0.join("untracked")).unwrap(),
            "keep me"
        );
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
    }

    #[test]
    fn revert_never_overwrites_ignored_files_when_restoring_deleted_paths() {
        for directory in [false, true] {
            let f = Fixture::new("revert-ignored");
            let path = if directory { "cache/file" } else { "ignored" };
            if directory {
                fs::create_dir(f.0.join("cache")).unwrap();
            }
            f.write(path, "original\n");
            f.commit("base");
            f.run(&["rm", path]);
            let target = f.commit("remove");
            f.write(".gitignore", "cache\nignored\nother\n");
            let head = f.commit("ignore");
            if directory {
                fs::create_dir_all(f.0.join("cache")).unwrap();
            }
            f.write(path, "local ignored work\n");
            assert!(
                revert(&f, "start", &[target.clone()], &head)
                    .unwrap_err()
                    .contains("sequence.error.ignoredFiles")
            );
            assert_eq!(
                fs::read_to_string(f.0.join(path)).unwrap(),
                "local ignored work\n"
            );
            assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
            if directory {
                fs::remove_dir_all(f.0.join("cache")).unwrap();
            } else {
                fs::remove_file(f.0.join(path)).unwrap();
            }
            f.write("other", "unrelated ignored work");
            assert!(!revert(&f, "start", &[target], &head).unwrap().active);
            assert_eq!(fs::read_to_string(f.0.join(path)).unwrap(), "original\n");
            assert_eq!(
                fs::read_to_string(f.0.join("other")).unwrap(),
                "unrelated ignored work"
            );
        }
    }

    #[test]
    fn revert_empty_changes_can_be_skipped_and_index_locks_preserve_work() {
        let f = Fixture::new("revert-empty");
        f.write("file", "base\n");
        f.commit("base");
        let head = f.commit("empty");
        let state = revert(&f, "start", &[head.clone()], &head).unwrap();
        assert!(state.active);
        assert_eq!(state.conflicts, 0);
        assert!(!revert(&f, "skip", &[], "").unwrap().active);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        f.write(".git/index.lock", "owned elsewhere");
        let locked = revert(&f, "start", &[head.clone()], &head);
        assert!(
            locked
                .as_ref()
                .map_or(true, |state| state.active && !state.detail.is_empty())
        );
        assert_eq!(
            fs::read_to_string(f.0.join(".git/index.lock")).unwrap(),
            "owned elsewhere"
        );
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        assert_eq!(f.run(&["status", "--porcelain"]), "");
        fs::remove_file(f.0.join(".git/index.lock")).unwrap();
        if locked.is_ok() {
            assert!(!revert(&f, "abort", &[], "").unwrap().active);
        }
    }

    #[cfg(unix)]
    #[test]
    fn revert_hook_failure_can_be_retried_without_losing_pending_changes() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new("revert-hook");
        f.write("file", "base\n");
        f.commit("base");
        f.write("file", "target\n");
        let head = f.commit("target");
        let hook = f.0.join(".git/hooks/prepare-commit-msg");
        fs::write(&hook, "#!/bin/sh\necho hook-rejected >&2\nexit 1\n").unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        let state = revert(&f, "start", &[head.clone()], &head).unwrap();
        assert!(state.active);
        assert!(state.detail.contains("hook-rejected"));
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        fs::remove_file(hook).unwrap();
        assert!(!revert(&f, "continue", &[], "").unwrap().active);
        assert_eq!(f.run(&["show", "HEAD:file"]), "base");
        assert_eq!(f.run(&["rev-parse", "HEAD^"]), head);
    }

    #[test]
    fn revert_in_linked_worktree_leaves_main_checkout_unchanged_and_rejects_bare() {
        let f = Fixture::new("revert-worktree");
        f.write("file", "base\n");
        f.commit("base");
        f.write("file", "target\n");
        let head = f.commit("target");
        f.run(&["worktree", "add", "-b", "linked", "linked", "main"]);
        let linked = f.0.join("linked");
        assert!(
            !run_operation(
                &linked,
                "revert",
                None,
                "start",
                &[head.clone()],
                &head,
                "linked"
            )
            .unwrap()
            .active
        );
        assert_eq!(fs::read_to_string(linked.join("file")).unwrap(), "base\n");
        assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), "target\n");
        assert_eq!(f.run(&["rev-parse", "main"]), head);
        let bare = f.0.join("bare.git");
        f.run(&["init", "--bare", bare.to_str().unwrap()]);
        assert!(
            run_operation(
                &bare,
                "revert",
                None,
                "start",
                &[head.clone()],
                &head,
                "main"
            )
            .is_err()
        );
    }

    fn cherry_pick(
        path: &Path,
        action: &str,
        ids: &[String],
        head: &str,
        branch: &str,
    ) -> Result<CommitOperationState, String> {
        run_operation(path, "cherry-pick", None, action, ids, head, branch)
    }

    fn source(f: &Fixture) -> (String, String, String) {
        f.write("file", "base\n");
        let base = f.commit("base");
        f.run(&["checkout", "-b", "source"]);
        f.write("first", "one\n");
        let one = f.commit("first source");
        f.write("second", "two\n");
        let two = f.commit("second source");
        f.run(&["checkout", "main"]);
        f.write("destination", "main\n");
        let head = f.commit("destination");
        assert_ne!(base, head);
        (head, one, two)
    }

    #[test]
    fn operation_state_names_what_is_merged_or_rebased_into_what() {
        let f = Fixture::new("operation-names");
        f.write("file", "base\n");
        f.commit("base");
        f.run(&["checkout", "-q", "-b", "feature"]);
        f.write("file", "feature\n");
        f.commit("feature");
        f.run(&["checkout", "-q", "main"]);
        f.write("file", "main\n");
        f.commit("main");
        let _ = git(&f.0, &["merge", "--no-ff", "feature", "-m", "merge"]);
        let state = read_state(&f.0).unwrap();
        assert_eq!((state.kind.as_deref(), state.conflicts), (Some("merge"), 1));
        assert_eq!((state.source.as_deref(), state.target.as_deref()), (Some("feature"), Some("main")));
        f.run(&["merge", "--abort"]);
        let _ = git(&f.0, &["rebase", "feature"]);
        let state = read_state(&f.0).unwrap();
        assert_eq!(state.kind.as_deref(), Some("rebase"));
        assert_eq!((state.source.as_deref(), state.target.as_deref()), (Some("feature"), Some("main")));
        f.run(&["rebase", "--abort"]);
    }

    #[test]
    fn rebase_previews_and_reorders_the_complete_commit_range() {
        let f = Fixture::new("rebase-order");
        let (_, one, two) = source(&f);
        let onto = f.run(&["rev-parse", "main"]);
        f.run(&["checkout", "source"]);
        let source_head = f.run(&["rev-parse", "HEAD"]);
        let preview = preview_rebase(&f.0, &onto).unwrap();
        assert_eq!(preview.head, f.run(&["rev-parse", "HEAD"]));
        assert_eq!(preview.branch, "source");
        assert_eq!(
            preview
                .commits
                .iter()
                .map(|c| c.id.as_str())
                .collect::<Vec<_>>(),
            [one.as_str(), two.as_str()]
        );
        assert!(preview.commits.iter().all(|c| !c.published));
        assert_eq!((preview.published_on.as_deref(), preview.dirty), (None, false));
        // Pretend `one` was pushed: a remote-tracking ref now contains it.
        f.run(&["update-ref", "refs/remotes/origin/source", &one]);
        fs::write(f.0.join("scratch.txt"), "local").unwrap();
        let preview = preview_rebase(&f.0, &onto).unwrap();
        assert_eq!(preview.commits.iter().map(|c| c.published).collect::<Vec<_>>(), [true, false]);
        assert_eq!((preview.published_on.as_deref(), preview.dirty), (Some("remote"), true));
        fs::remove_file(f.0.join("scratch.txt")).unwrap();
        f.run(&["update-ref", "-d", "refs/remotes/origin/source"]);
        assert!(
            !run_rebase(
                &f.0,
                "start",
                &onto,
                &[two.clone(), one.clone()],
                &source_head,
                "source",
                true,
                &[]
            )
            .unwrap()
            .active
        );
        assert_eq!(
            f.run(&["log", "--format=%s", "-2"]),
            "first source\nsecond source"
        );
        assert_eq!(f.run(&["rev-parse", "HEAD^^"]), onto);
        assert_eq!(f.run(&["status", "--porcelain"]), "");
    }

    #[test]
    fn interactive_rebase_picks_squashes_and_drops_commits() {
        let f = Fixture::new("rebase-actions");
        let onto = f.commit("base");
        let mut ids = Vec::new();
        for (name, body) in [
            ("a", "first"),
            ("b", "second"),
            ("c", "third"),
            ("d", "fourth"),
        ] {
            f.write(name, name);
            ids.push(f.commit(body));
        }
        let head = ids[3].clone();
        let actions = |values: &[&str]| values.iter().map(|v| v.to_string()).collect::<Vec<_>>();
        // Invalid action lists are refused before Git runs.
        for invalid in [
            actions(&["pick", "edit", "pick", "pick"]),
            actions(&["pick", "pick"]),
            actions(&["drop", "squash", "pick", "pick"]),
            actions(&["drop", "drop", "drop", "drop"]),
        ] {
            assert!(run_rebase(&f.0, "start", &onto, &ids, &head, "main", true, &invalid).is_err());
        }
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);

        let state = run_rebase(
            &f.0,
            "start",
            &onto,
            &ids,
            &head,
            "main",
            true,
            &actions(&["pick", "drop", "squash", "pick"]),
        )
        .unwrap();
        assert!(!state.active);
        assert_eq!(
            f.run(&["log", "--format=%s", &format!("{onto}..HEAD")]),
            "fourth\nfirst"
        );
        assert_eq!(
            f.run(&["log", "-1", "--format=%B", "HEAD~1"]),
            "first\n\nthird"
        );
        assert_eq!(f.run(&["ls-tree", "--name-only", "HEAD"]), "a\nc\nd");
        assert_eq!(f.run(&["rev-parse", "HEAD~2"]), onto);
        assert_eq!(f.run(&["status", "--porcelain"]), "");
    }

    #[test]
    fn rebase_conflict_can_be_aborted_and_restores_the_original_head() {
        let f = Fixture::new("rebase-abort");
        f.write("file", "base\n");
        f.commit("base");
        f.run(&["checkout", "-b", "source"]);
        f.write("file", "source\n");
        f.commit("source change");
        let original = f.run(&["rev-parse", "HEAD"]);
        f.run(&["checkout", "main"]);
        f.write("file", "target\n");
        let onto = f.commit("target change");
        f.run(&["checkout", "source"]);
        let state = run_rebase(&f.0, "start", &onto, &[], &original, "source", false, &[]).unwrap();
        assert!(state.active);
        assert_eq!(state.kind.as_deref(), Some("rebase"));
        assert_eq!(state.conflicts, 1);
        assert!(
            !run_rebase(&f.0, "abort", &onto, &[], "", "", false, &[])
                .unwrap()
                .active
        );
        assert_eq!(f.run(&["rev-parse", "HEAD"]), original);
        assert_eq!(f.run(&["status", "--porcelain"]), "");
    }

    #[test]
    fn applies_explicit_commits_in_order_preserving_source_and_author() {
        let f = Fixture::new("cherry-sequence");
        let (head, one, two) = source(&f);
        let state = cherry_pick(&f.0, "start", &[one.clone(), two.clone()], &head, "main").unwrap();
        assert!(!state.active);
        assert_eq!(
            f.run(&["log", "--format=%s", "-3"]),
            "second source\nfirst source\ndestination"
        );
        assert_eq!(f.run(&["rev-parse", "source"]), two);
        assert_eq!(f.run(&["show", "HEAD:first"]), "one");
        assert_eq!(f.run(&["show", "HEAD:second"]), "two");
        assert_eq!(
            f.run(&["show", "-s", "--format=%an <%ae>", "HEAD"]),
            f.run(&["show", "-s", "--format=%an <%ae>", &one])
        );
        assert_eq!(f.run(&["status", "--porcelain"]), "");
    }

    #[test]
    fn validates_whole_selection_and_protects_local_work_and_stale_destination() {
        let f = Fixture::new("cherry-safe");
        let (head, one, two) = source(&f);
        for ids in [
            vec![],
            vec![one.clone(), "--abort".into()],
            vec![one.clone(), "a".repeat(40)],
            vec![one.clone(), one.clone()],
        ] {
            assert!(cherry_pick(&f.0, "start", &ids, &head, "main").is_err());
            assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        }
        assert!(cherry_pick(&f.0, "start", &[one.clone()], &two, "main").is_err());
        assert!(cherry_pick(&f.0, "start", &[one.clone()], &head, "other").is_err());
        for staged in [false, true] {
            f.write("file", "keep me\n");
            if staged {
                f.run(&["add", "file"]);
            }
            assert!(cherry_pick(&f.0, "start", &[one.clone()], &head, "main").is_err());
            assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), "keep me\n");
        }
        f.run(&["reset", "--hard", "HEAD"]);
        f.write("untracked", "keep me");
        assert!(cherry_pick(&f.0, "start", &[one.clone()], &head, "main").is_err());
        fs::remove_file(f.0.join("untracked")).unwrap();
        f.run(&["checkout", "--detach"]);
        assert!(cherry_pick(&f.0, "start", &[one.clone()], &head, "main").is_err());
        f.run(&["checkout", "main"]);
        f.write(".git/MERGE_HEAD", &two);
        assert!(cherry_pick(&f.0, "start", &[one], &head, "main").is_err());
    }

    #[test]
    fn conflicts_can_continue_skip_or_abort_with_sequence_intact() {
        for action in ["continue", "skip", "abort"] {
            let f = Fixture::new("cherry-conflict");
            f.write("file", "base\n");
            f.commit("base");
            f.run(&["checkout", "-b", "source"]);
            f.write("file", "source\n");
            let one = f.commit("conflicting");
            f.write("later", "later\n");
            let two = f.commit("later");
            f.run(&["checkout", "main"]);
            f.write("file", "destination\n");
            let head = f.commit("destination");
            let state = cherry_pick(&f.0, "start", &[one, two], &head, "main").unwrap();
            assert!(state.active);
            assert_eq!(state.conflicts, 1);
            assert!(cherry_pick(&f.0, "status", &[], "", "").unwrap().active);
            assert!(cherry_pick(&f.0, "continue", &[], "", "").unwrap().active);
            if action == "continue" {
                f.write("file", "resolved\n");
                f.run(&["add", "file"]);
            }
            assert!(!cherry_pick(&f.0, action, &[], "", "").unwrap().active);
            if action == "abort" {
                assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
                assert_eq!(
                    fs::read_to_string(f.0.join("file")).unwrap(),
                    "destination\n"
                );
            } else {
                assert_eq!(f.run(&["show", "HEAD:later"]), "later");
                assert_eq!(
                    f.run(&["show", "HEAD:file"]),
                    if action == "continue" {
                        "resolved"
                    } else {
                        "destination"
                    }
                );
            }
            assert!(cherry_pick(&f.0, "abort", &[], "", "").is_err());
        }
    }

    #[test]
    fn already_applied_commit_can_be_skipped_and_merges_are_rejected_before_changes() {
        let f = Fixture::new("cherry-empty");
        let (head, one, two) = source(&f);
        cherry_pick(&f.0, "start", &[one.clone()], &head, "main").unwrap();
        let head = f.run(&["rev-parse", "HEAD"]);
        let empty = cherry_pick(&f.0, "start", &[one.clone(), two.clone()], &head, "main").unwrap();
        assert!(empty.active);
        assert_eq!(empty.conflicts, 0);
        assert!(!cherry_pick(&f.0, "skip", &[], "", "").unwrap().active);
        f.run(&["merge", "--no-ff", "source", "-m", "merge"]);
        let merge = f.run(&["rev-parse", "HEAD"]);
        assert!(
            cherry_pick(&f.0, "start", &[one, merge.clone()], &merge, "main")
                .unwrap_err()
                .contains("cherryPick.error.mergeUnsupported")
        );
        assert_eq!(f.run(&["rev-parse", "HEAD"]), merge);
    }
    #[test]
    fn linked_worktree_uses_its_own_index_and_bare_repositories_are_rejected() {
        let f = Fixture::new("cherry-worktree");
        let (head, one, _) = source(&f);
        f.run(&["worktree", "add", "-b", "linked", "linked", "main"]);
        let linked = f.0.join("linked");
        assert!(
            !cherry_pick(&linked, "start", &[one], &head, "linked")
                .unwrap()
                .active
        );
        assert!(linked.join("first").exists());
        assert!(!f.0.join("first").exists());
        assert_eq!(f.run(&["rev-parse", "main"]), head);
        let bare = f.0.join("bare.git");
        f.run(&["init", "--bare", bare.to_str().unwrap()]);
        assert!(cherry_pick(&bare, "start", &[], "", "").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn hook_failure_preserves_pending_state_for_retry_or_abort() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new("cherry-hook");
        let (head, one, _) = source(&f);
        let hook = f.0.join(".git/hooks/prepare-commit-msg");
        fs::write(&hook, "#!/bin/sh\necho hook-rejected >&2\nexit 1\n").unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        let result = cherry_pick(&f.0, "start", &[one], &head, "main").unwrap();
        assert!(result.active);
        assert!(result.detail.contains("hook-rejected"));
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        assert!(!cherry_pick(&f.0, "abort", &[], "", "").unwrap().active);
        assert_eq!(f.run(&["status", "--porcelain"]), "");
    }
    #[test]
    fn protects_ignored_files_directories_and_file_directory_collisions() {
        for ignored_path in ["ignored", "cache/keep", "cache"] {
            let f = Fixture::new("cherry-ignored");
            f.commit("base");
            f.run(&["checkout", "-b", "source"]);
            let tracked_path = if ignored_path == "ignored" {
                "ignored"
            } else if ignored_path == "cache/keep" {
                "cache"
            } else {
                "cache/keep"
            };
            if tracked_path.contains('/') {
                fs::create_dir_all(f.0.join("cache")).unwrap();
            }
            f.write(tracked_path, "source");
            let source = f.commit("source");
            f.run(&["checkout", "main"]);
            f.write(".gitignore", "ignored\ncache\nother\n");
            let head = f.commit("ignore");
            if ignored_path.contains('/') {
                fs::create_dir_all(f.0.join("cache")).unwrap();
            }
            f.write(ignored_path, "keep me");
            assert!(
                cherry_pick(&f.0, "start", &[source.clone()], &head, "main")
                    .unwrap_err()
                    .contains("sequence.error.ignoredFiles")
            );
            assert_eq!(
                fs::read_to_string(f.0.join(ignored_path)).unwrap(),
                "keep me"
            );
            assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
            if f.0.join("cache").is_dir() {
                fs::remove_dir_all(f.0.join("cache")).unwrap();
            } else {
                fs::remove_file(f.0.join(ignored_path)).unwrap();
            }
            f.write("other", "unrelated ignored file");
            assert!(
                !cherry_pick(&f.0, "start", &[source], &head, "main")
                    .unwrap()
                    .active
            );
            assert_eq!(
                fs::read_to_string(f.0.join("other")).unwrap(),
                "unrelated ignored file"
            );
        }
    }

    #[test]
    fn merge_fast_forwards_creates_merge_commits_and_hands_conflicts_to_the_app() {
        let f = Fixture::new("merge");
        f.write("file", "base\n");
        let base = f.commit("base");
        f.run(&["checkout", "-b", "feature"]);
        f.write("feature", "feature\n");
        let feature = f.commit("feature");
        f.run(&["checkout", "main"]);
        let merge =
            |action: &str, source: &str, head: &str| run_merge(&f.0, action, source, head, "main");
        assert!(merge("start", "refs/heads/main", &base).is_err());
        assert!(merge("start", "feature", &base).is_err());
        assert!(merge("start", "refs/heads/missing", &base).is_err());
        f.write("untracked", "keep me");
        assert!(merge("start", "refs/heads/feature", &base).is_err());
        fs::remove_file(f.0.join("untracked")).unwrap();
        assert!(!merge("start", "refs/heads/feature", &base).unwrap().active);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), feature);

        f.run(&["checkout", "feature"]);
        f.write("file", "feature\n");
        f.commit("conflicting");
        f.run(&["checkout", "main"]);
        f.write("file", "main\n");
        let head = f.commit("main conflicting");
        let state = merge("start", "refs/heads/feature", &head).unwrap();
        assert_eq!(state.kind.as_deref(), Some("merge"));
        assert_eq!(state.conflicts, 1);
        assert!(merge("continue", "", "").unwrap().active);
        assert!(!merge("abort", "", "").unwrap().active);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        assert_eq!(f.run(&["status", "--porcelain"]), "");

        merge("start", "refs/heads/feature", &head).unwrap();
        f.write("file", "resolved\n");
        f.run(&["add", "file"]);
        assert!(!merge("continue", "", "").unwrap().active);
        assert_eq!(f.run(&["rev-parse", "HEAD^1"]), head);
        assert_eq!(
            f.run(&["show", "-s", "--format=%s", "HEAD"]),
            "Merge branch 'feature'"
        );
        assert!(merge("abort", "", "").is_err());
    }

    #[test]
    fn merge_can_force_a_fast_forward_or_a_merge_commit() {
        for action in ["fast-forward", "no-ff"] {
            let f = Fixture::new("merge-mode");
            f.write("file", "base\n");
            let base = f.commit("base");
            f.run(&["checkout", "-b", "feature"]);
            f.write("feature", "feature\n");
            let feature = f.commit("feature");
            f.run(&["checkout", "main"]);
            assert!(
                !run_merge(&f.0, action, "refs/heads/feature", &base, "main")
                    .unwrap()
                    .active
            );
            if action == "fast-forward" {
                assert_eq!(f.run(&["rev-parse", "HEAD"]), feature);
            } else {
                assert_eq!(f.run(&["rev-parse", "HEAD^1"]), base);
                assert_eq!(f.run(&["rev-parse", "HEAD^2"]), feature);
            }
        }
        let f = Fixture::new("merge-diverged");
        f.write("file", "base\n");
        f.commit("base");
        f.run(&["checkout", "-b", "feature"]);
        f.write("feature", "feature\n");
        f.commit("feature");
        f.run(&["checkout", "main"]);
        f.write("main", "main\n");
        let head = f.commit("main");
        assert!(run_merge(&f.0, "fast-forward", "refs/heads/feature", &head, "main").is_err());
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
    }

    fn bisect_history(label: &str) -> (Fixture, String, String) {
        let f = Fixture::new(label);
        f.write("file", "one\n");
        let good = f.commit("c1");
        f.write("file", "two\n");
        f.commit("c2");
        f.write("file", "three\n");
        let bad = f.commit("c3");
        (f, good, bad)
    }

    fn detached(path: &Path) -> bool {
        !git(path, &["symbolic-ref", "--short", "-q", "HEAD"])
            .unwrap()
            .status
            .success()
    }

    #[test]
    fn bisect_restart_with_conflicting_edits_can_use_a_detached_worktree() {
        use bisect::{Options, execute};
        let (f, good, bad) = bisect_history("bisect-dirty-restart");
        let start = || Options { token: bad.clone(), bad: "HEAD".into(), good: vec![good.clone()], ..Default::default() };
        execute(&f.0, "start", start()).unwrap();
        run_bisect(&f.0, "reset").unwrap();
        f.write("file", "local edits\n");
        assert_eq!(execute(&f.0, "start", start()).unwrap_err(), app_error!("bisect.checkoutBlocked"));
        assert!(!read_state(&f.0).unwrap().active);
        let linked = f.0.join("linked");
        crate::worktrees::add_worktree(&f.0, linked.to_str().unwrap(), "detach", "commit", &bad, "").unwrap();
        for _ in 0..2 {
            assert!(execute(&linked, "start", start()).unwrap().active);
            assert!(!run_bisect(&linked, "reset").unwrap().active);
        }
        assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), "local edits\n");
        assert_eq!(head_id(&f.0).unwrap(), bad);
        assert!(!read_state(&f.0).unwrap().active);
    }

    #[test]
    fn bisect_gui_manual_marks_paths_next_and_skip_range() {
        use bisect::{Options, execute};
        let (f, good, _) = bisect_history("gui-bisect-manual");
        for n in 4..=9 {
            f.write("file", &format!("{n}\n"));
            f.commit(&format!("c{n}"));
        }
        let start = Options { first_parent: true, paths: vec!["file".into()], ..Default::default() };
        let session = execute(&f.0, "start", start).unwrap().bisect.unwrap();
        let mark = Options { token: session.token, ..Default::default() };
        let session = execute(&f.0, "bad", mark).unwrap().bisect.unwrap();
        let mark = Options { token: session.token, revisions: vec![good], ..Default::default() };
        let session = execute(&f.0, "good", mark).unwrap().bisect.unwrap();
        assert_eq!(session.current, f.run(&["rev-parse", "main~4"]));
        let next = Options { token: session.token, ..Default::default() };
        let session = execute(&f.0, "next", next).unwrap().bisect.unwrap();
        let mark = Options { token: session.token, revisions: vec!["main~6..main~4".into()], ..Default::default() };
        let session = execute(&f.0, "skip", mark).unwrap().bisect.unwrap();
        assert_eq!(session.log.matches("git bisect skip ").count(), 2);
        run_bisect(&f.0, "reset").unwrap();
    }

    #[test]
    fn bisect_gui_can_finish_on_a_specific_revision() {
        use bisect::{Options, execute};
        let (f, good, bad) = bisect_history("gui-bisect-finish");
        let start = Options { bad, good: vec![good.clone()], ..Default::default() };
        let session = execute(&f.0, "start", start).unwrap().bisect.unwrap();
        let finish = Options { token: session.token, revisions: vec![good.clone()], ..Default::default() };
        assert!(!execute(&f.0, "finish", finish).unwrap().active);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), good);
    }

    #[test]
    fn bisect_gui_start_classify_replay_and_reset() {
        use bisect::{Options, execute};
        let (f, good, bad) = bisect_history("gui-bisect");
        let start = Options { bad: "HEAD".into(), good: vec![good], ..Default::default() };
        let session = execute(&f.0, "start", start).unwrap().bisect.unwrap();
        assert_ne!(session.current, bad);
        let mark = Options { token: session.token.clone(), ..Default::default() };
        let found = execute(&f.0, "good", mark).unwrap().bisect.unwrap();
        assert_eq!(found.result, [bad.clone()]);
        assert!(execute(&f.0, "bad", Options { token: session.token, ..Default::default() }).is_err());
        run_bisect(&f.0, "reset").unwrap();
        let replay = Options { log: found.log, ..Default::default() };
        let replayed = execute(&f.0, "replay", replay).unwrap().bisect.unwrap();
        assert_eq!(replayed.result, [bad]);
        run_bisect(&f.0, "reset").unwrap();
    }

    #[test]
    fn bisect_gui_skip_reports_candidates_and_custom_terms_work_without_checkout() {
        use bisect::{Options, execute};
        let (f, good, bad) = bisect_history("gui-bisect-skip");
        let start = Options { bad: bad.clone(), good: vec![good.clone()], ..Default::default() };
        let session = execute(&f.0, "start", start).unwrap().bisect.unwrap();
        let skipped = execute(&f.0, "skip", Options { token: session.token, ..Default::default() }).unwrap();
        assert_eq!(skipped.bisect.unwrap().result.len(), 2);
        run_bisect(&f.0, "reset").unwrap();
        let start = Options { bad: bad.clone(), good: vec![good], no_checkout: true,
            terms: vec!["old".into(), "new".into()], ..Default::default() };
        let session = execute(&f.0, "start", start).unwrap().bisect.unwrap();
        assert_eq!(f.run(&["rev-parse", "HEAD"]), bad);
        assert_ne!(session.current, bad);
        let found = execute(&f.0, "bad", Options { token: session.token, ..Default::default() }).unwrap();
        assert_eq!(found.bisect.unwrap().result, [session.current]);
    }

    #[test]
    fn bisect_gui_rejects_reversed_range_and_invalid_input_before_start() {
        use bisect::{Options, execute};
        let (f, good, bad) = bisect_history("gui-invalid");
        for options in [
            Options { bad: good, good: vec![bad], ..Default::default() },
            Options { bad: "--help".into(), ..Default::default() },
            Options { terms: vec!["good".into(), "--help".into()], ..Default::default() },
        ] {
            assert!(execute(&f.0, "start", options).is_err());
            assert!(!read_state(&f.0).unwrap().active);
        }
    }

    #[test]
    fn start_only_bisect_is_detected() {
        let (f, _, _) = bisect_history("bisect-start-only");
        f.run(&["bisect", "start"]);
        let state = read_state(&f.0).unwrap();
        assert_eq!(state.kind.as_deref(), Some("bisect"));
        assert!(state.active);
        assert_eq!(f.run(&["symbolic-ref", "--short", "HEAD"]), "main");
    }

    #[test]
    fn active_bisect_with_detached_head_is_detected() {
        let (f, good, bad) = bisect_history("bisect-active");
        f.run(&["bisect", "start"]);
        f.run(&["bisect", "good", &good]);
        f.run(&["bisect", "bad", &bad]);
        assert!(detached(&f.0));
        let state = read_state(&f.0).unwrap();
        assert_eq!(state.kind.as_deref(), Some("bisect"));
        assert!(state.active);
    }

    #[test]
    fn operation_in_progress_during_a_bisect_takes_priority() {
        let (f, _, _) = bisect_history("bisect-priority");
        f.run(&["bisect", "start"]);
        let middle = f.run(&["rev-parse", "HEAD~1"]);
        let _ = git(&f.0, &["cherry-pick", &middle]);
        assert!(f.0.join(".git/BISECT_LOG").exists());
        assert!(f.0.join(".git/CHERRY_PICK_HEAD").exists());
        let state = read_state(&f.0).unwrap();
        assert_eq!(state.kind.as_deref(), Some("cherry-pick"));
        assert!(state.active);
        let stop = run_bisect(&f.0, "reset");
        assert!(
            stop.as_ref()
                .err()
                .is_some_and(|error| error.contains("bisect.error.blockedByOperation")),
            "{stop:?}"
        );
        assert!(f.0.join(".git/BISECT_LOG").exists());
        assert!(f.0.join(".git/CHERRY_PICK_HEAD").exists());
        assert_eq!(read_state(&f.0).unwrap().kind.as_deref(), Some("cherry-pick"));
    }

    #[test]
    fn stop_bisect_returns_to_the_original_branch_and_idle_state() {
        let (f, good, bad) = bisect_history("bisect-stop");
        f.run(&["bisect", "start"]);
        f.run(&["bisect", "good", &good]);
        f.run(&["bisect", "bad", &bad]);
        let state = run_bisect(&f.0, "reset").unwrap();
        assert!(!state.active);
        assert_eq!(state.kind, None);
        assert!(state.leftover.is_empty());
        assert_eq!(f.run(&["symbolic-ref", "--short", "HEAD"]), "main");
        assert!(!f.0.join(".git/BISECT_LOG").exists());
        let idle = read_state(&f.0).unwrap();
        assert!(!idle.active);
        assert_eq!(idle.kind, None);
    }

    #[test]
    fn stop_bisect_with_conflicting_local_changes_keeps_files_and_the_bisect() {
        let (f, good, bad) = bisect_history("bisect-stop-dirty");
        f.run(&["bisect", "start"]);
        f.run(&["bisect", "good", &good]);
        f.run(&["bisect", "bad", &bad]);
        f.write("file", "local-change\n");
        let stop = run_bisect(&f.0, "reset");
        let error = stop.expect_err("reset must refuse when Git would overwrite local changes");
        assert!(
            error.contains("bisect.error.resetFailed"),
            "{error}"
        );
        assert!(
            error.contains("would be overwritten"),
            "{error}"
        );
        assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), "local-change\n");
        assert!(f.0.join(".git/BISECT_LOG").exists());
        assert!(detached(&f.0));
        assert_eq!(read_state(&f.0).unwrap().kind.as_deref(), Some("bisect"));
    }

    #[test]
    fn stop_bisect_when_none_is_running_changes_nothing() {
        let (f, _, bad) = bisect_history("bisect-stop-idle");
        let stop = run_bisect(&f.0, "reset");
        assert!(
            stop.as_ref()
                .err()
                .is_some_and(|error| error.contains("bisect.error.noneInProgress")),
            "{stop:?}"
        );
        assert_eq!(f.run(&["rev-parse", "HEAD"]), bad);
        assert_eq!(f.run(&["symbolic-ref", "--short", "HEAD"]), "main");
        assert!(!read_state(&f.0).unwrap().active);
    }

    #[test]
    fn bisect_started_twice_in_one_worktree_needs_only_one_stop() {
        let (f, good, bad) = bisect_history("bisect-restart");
        f.run(&["bisect", "start", &bad, &good]);
        assert!(detached(&f.0));
        f.run(&["bisect", "start"]);
        f.run(&["bisect", "good", &good]);
        f.run(&["bisect", "good", &good]);
        assert!(!run_bisect(&f.0, "reset").unwrap().active);
        assert_eq!(f.run(&["symbolic-ref", "--short", "HEAD"]), "main");
        assert!(f.run(&["for-each-ref", "refs/bisect"]).is_empty());
        assert!(!git(&f.0, &["bisect", "log"]).unwrap().status.success());
    }

    #[test]
    fn stopping_one_of_two_simultaneous_bisects_preserves_the_other_worktree() {
        let (f, good, bad) = bisect_history("bisect-parallel");
        f.run(&["worktree", "add", "-b", "linked", "linked", "main"]);
        let linked = f.0.join("linked");
        f.run(&["bisect", "start", &bad, &good]);
        f.run(&["-C", "linked", "bisect", "start", &bad, &good]);
        assert!(!run_bisect(&f.0, "reset").unwrap().active);
        assert_eq!(read_state(&linked).unwrap().kind.as_deref(), Some("bisect"));
        assert!(!run_bisect(&linked, "reset").unwrap().active);
        assert!(!read_state(&f.0).unwrap().active);
    }

    #[test]
    fn bisect_in_a_linked_worktree_does_not_affect_the_main_worktree() {
        let (f, good, bad) = bisect_history("bisect-linked");
        f.run(&["worktree", "add", "-b", "linked", "linked", "main"]);
        let linked = f.0.join("linked");
        crate::repository::git(&linked, &["bisect", "start"]).unwrap();
        crate::repository::git(&linked, &["bisect", "good", &good]).unwrap();
        crate::repository::git(&linked, &["bisect", "bad", &bad]).unwrap();
        let main = read_state(&f.0).unwrap();
        assert!(!main.active);
        assert_eq!(main.kind, None);
        let linked_state = read_state(&linked).unwrap();
        assert_eq!(linked_state.kind.as_deref(), Some("bisect"));
        assert!(linked_state.active);
        let stopped = run_bisect(&linked, "reset").unwrap();
        assert!(!stopped.active);
        assert_eq!(
            String::from_utf8_lossy(
                &crate::repository::git(&linked, &["symbolic-ref", "--short", "HEAD"])
                    .unwrap()
                    .stdout
            )
            .trim(),
            "linked"
        );
        assert_eq!(f.run(&["symbolic-ref", "--short", "HEAD"]), "main");
        assert!(!read_state(&f.0).unwrap().active);
    }

    #[test]
    fn bisect_reports_a_detached_commit_even_after_bad_moves_head_again() {
        let (f, good, _) = bisect_history("bisect-moved");
        for n in 4..=9 {
            f.write("file", &format!("{n}\n"));
            f.commit(&format!("c{n}"));
        }
        f.run(&["bisect", "start", "HEAD", &good]);
        f.write("extra", "temporary\n");
        let temporary = f.commit("temporary");
        f.run(&["bisect", "bad"]);
        assert_ne!(f.run(&["rev-parse", "HEAD"]), temporary);
        // Replace the bad ref as well. Only the session log still records this test.
        f.run(&["bisect", "bad"]);
        let state = run_bisect(&f.0, "reset").unwrap();
        assert_eq!(state.leftover, vec![temporary]);
        assert_eq!(f.run(&["symbolic-ref", "--short", "HEAD"]), "main");
    }

    #[test]
    fn stop_after_a_commit_during_an_active_bisect_reports_that_commit() {
        let (f, good, bad) = bisect_history("bisect-leftover");
        f.run(&["bisect", "start"]);
        f.run(&["bisect", "good", &good]);
        f.run(&["bisect", "bad", &bad]);
        f.write("extra", "during bisect\n");
        let leftover = f.commit("during bisect");
        let state = run_bisect(&f.0, "reset").unwrap();
        assert!(!state.active);
        assert_eq!(f.run(&["symbolic-ref", "--short", "HEAD"]), "main");
        assert!(
            state.leftover.iter().any(|id| id == &leftover),
            "{:?}",
            state.leftover
        );
        assert_eq!(f.run(&["cat-file", "-t", &leftover]), "commit");
    }

    #[test]
    fn stop_after_a_start_only_bisect_on_a_detached_unreferenced_commit_reports_no_leftover() {
        let (f, _, _) = bisect_history("bisect-detached-start");
        f.run(&["checkout", "--detach", "HEAD"]);
        f.write("extra", "unreferenced\n");
        let loose = f.commit("unreferenced");
        f.run(&["bisect", "start"]);
        let state = run_bisect(&f.0, "reset").unwrap();
        assert!(!state.active);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), loose);
        assert!(
            state.leftover.is_empty(),
            "reset returned to {loose}, leftover was {:?}",
            state.leftover
        );
    }
}
