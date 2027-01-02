use crate::{
    repository::{git, git_command, inspect_repository},
    worktree::read_worktree_changes,
};
use serde::Serialize;
use std::{
    path::Path,
    process::{Command, Stdio},
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullInfo {
    pub branch: String,
    pub remotes: Vec<String>,
    pub upstream_remote: Option<String>,
    pub upstream_branch: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PullResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmation: Option<PullHeads>,
    pub status: String,
    pub message: String,
}

#[derive(Debug, PartialEq, Serialize, serde::Deserialize)]
pub struct PullHeads {
    local: String,
    upstream: String,
}

fn config(path: &Path, key: &str) -> Result<Option<String>, String> {
    let output = git(path, &["config", "--get", key])?;
    match output.status.code() {
        Some(0) => String::from_utf8(output.stdout)
            .map(|s| Some(s.trim_end_matches(['\r', '\n']).into()))
            .map_err(|_| app_error!("identity.error.configNotUtf8")),
        Some(1) => Ok(None),
        _ => Err(app_error!("identity.error.pullConfigUnreadable")),
    }
}

fn read(path: &Path, args: &[&str]) -> Result<String, String> {
    let output = git(path, args)?;
    if !output.status.success() {
        return Err(app_error!("identity.error.repositoryPullConfigUnreadable"));
    }
    String::from_utf8(output.stdout)
        .map(|s| s.trim_end_matches(['\r', '\n']).into())
        .map_err(|_| app_error!("identity.error.configNotUtf8"))
}

pub fn read_pull_info(path: &Path) -> Result<PullInfo, String> {
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("pull.error.bareRepository"));
    }
    let branch = repository
        .branch
        .ok_or_else(|| app_error!("pull.error.detachedHead"))?;
    if repository.head.is_none() {
        return Err(app_error!("pull.error.noCommits"));
    }
    let root = Path::new(&repository.path);
    let remotes: Vec<String> = read(root, &["remote"])?
        .lines()
        .map(str::to_owned)
        .collect();
    let mut upstream_remote = config(root, &format!("branch.{branch}.remote"))?;
    let merges = git(
        root,
        &["config", "--get-all", &format!("branch.{branch}.merge")],
    )?;
    if !matches!(merges.status.code(), Some(0) | Some(1)) {
        return Err(app_error!("pull.error.readUpstreamFailed"));
    }
    let merges = String::from_utf8(merges.stdout).map_err(|_| app_error!("pull.error.upstreamNotUtf8"))?;
    let refs: Vec<_> = merges.lines().collect();
    if refs.len() > 1 {
        return Err(app_error!("pull.error.multipleUpstreams"));
    }
    let mut upstream_branch = refs
        .first()
        .and_then(|r| r.strip_prefix("refs/heads/"))
        .filter(|r| !r.is_empty())
        .map(str::to_owned);
    let valid_remote = upstream_remote
        .as_deref()
        .is_some_and(|remote| remote == "." || remotes.iter().any(|r| r == remote));
    if !valid_remote || upstream_branch.is_none() {
        upstream_remote = None;
        upstream_branch = None;
    }
    Ok(PullInfo {
        branch,
        remotes,
        upstream_remote,
        upstream_branch,
    })
}

pub fn configure_pull_upstream(
    path: &Path,
    branch: &str,
    remote: &str,
    target_branch: &str,
) -> Result<PullInfo, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    ensure_idle(root)?;
    let info = read_pull_info(root)?;
    if info.branch != branch {
        return Err(app_error!("pull.error.branchChanged"));
    }
    if !info.remotes.iter().any(|r| r == remote) {
        return Err(app_error!("pull.error.unknownRemote"));
    }
    let source = format!("refs/heads/{target_branch}");
    let reference = format!("refs/remotes/{remote}/{target_branch}");
    for value in [&source, &reference] {
        if !git(root, &["check-ref-format", value])?.status.success() {
            return Err(app_error!("pull.error.invalidUpstreamName"));
        }
    }
    if git(root, &["symbolic-ref", "--quiet", &reference])?
        .status
        .success()
    {
        return Err(app_error!("pull.error.symbolicHead"));
    }
    if !git(root, &["show-ref", "--verify", "--quiet", &reference])?
        .status
        .success()
    {
        let urls = read(root, &["remote", "get-url", "--all", remote])?;
        let mut command = git_command(root);
        command.args([
            "fetch",
            "--no-tags",
            "--recurse-submodules=no",
            "--",
            remote,
            &format!("{source}:{reference}"),
        ]);
        prepare_network_command(root, &mut command)?;
        let output = crate::credentials::output(root, &mut command)
            .map_err(|e| app_error!("pull.error.fetchUpstreamFailed", error = e))?;
        if !output.status.success() {
            let mut details = String::from_utf8_lossy(&output.stderr).into_owned();
            for url in urls.lines() {
                details = details.replace(url, remote);
            }
            return Err(app_error!("fetch.error.remoteBranchFailed", remote = remote, target_branch = target_branch, detail = details.trim()));
        }
    }
    // Fetch can run hooks/helpers: revalidate the branch before changing its configuration.
    if inspect_repository(root)?.branch.as_deref() != Some(branch) {
        return Err(app_error!("fetch.error.branchChanged"));
    }
    ensure_idle(root)?;
    let output = git(
        root,
        &["branch", "--set-upstream-to", &reference, "--", branch],
    )?;
    if !output.status.success() {
        return Err(app_error!("pull.error.configureUpstreamFailed"));
    }
    read_pull_info(root)
}

fn prepare_network_command(root: &Path, command: &mut Command) -> Result<(), String> {
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("GIT_EDITOR", ":")
        .stdin(Stdio::null());
    if std::env::var_os("GIT_SSH_COMMAND").is_none()
        && std::env::var_os("GIT_SSH").is_none()
        && config(root, "core.sshCommand")?.is_none()
    {
        command.env(
            "GIT_SSH_COMMAND",
            "ssh -o BatchMode=yes -o ConnectTimeout=30",
        );
    }
    crate::git_identity::prepare_ssh_command(root, command)
}

fn ensure_idle(root: &Path) -> Result<(), String> {
    for state in [
        "MERGE_HEAD",
        "rebase-merge",
        "rebase-apply",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "sequencer",
    ] {
        let location = read(
            root,
            &["rev-parse", "--path-format=absolute", "--git-path", state],
        )?;
        if Path::new(&location).exists() {
            return Err(app_error!("pull.error.operationInProgress"));
        }
    }
    if !read_worktree_changes(root)?.conflicts.is_empty() {
        return Err(app_error!("pull.error.unresolvedConflicts"));
    }
    Ok(())
}

// Pin both commits before choosing how to integrate. A confirmation is valid
// only while both tips still match the history shown to the user.
fn fetch_pull_heads(
    root: &Path,
    info: &PullInfo,
    remote: &str,
    target_branch: &str,
    urls: &str,
    original_head: Option<&str>,
    confirmed: Option<&PullHeads>,
) -> Result<PullHeads, String> {
    let source = format!("refs/heads/{target_branch}");
    let mut fetch = git_command(root);
    fetch.args(["fetch", "--recurse-submodules=no", "--", remote, &source]);
    prepare_network_command(root, &mut fetch)?;
    let output = crate::credentials::output(root, &mut fetch)
        .map_err(|e| app_error!("pull.error.runFailed", error = e))?;
    if !output.status.success() {
        let mut detail = String::from_utf8_lossy(&output.stderr).into_owned();
        for url in urls.lines() {
            detail = detail.replace(url, remote);
        }
        return Err(app_error!(
            "pull.error.failedFrom",
            remote = remote,
            target_branch = target_branch,
            detail = detail.trim()
        ));
    }
    let heads = PullHeads {
        local: read(root, &["rev-parse", "--verify", "HEAD"])?,
        upstream: read(root, &["rev-parse", "--verify", "FETCH_HEAD^{commit}"])?,
    };
    // FETCH_HEAD is shared with other fetches. Check the tracking ref when
    // the remote has a fetch mapping for this branch.
    let tracking = git(root, &["rev-parse", "--verify", "--quiet", "@{upstream}"])?;
    if tracking.status.success()
        && String::from_utf8_lossy(&tracking.stdout).trim() != heads.upstream
    {
        return Err(app_error!("pull.error.branchOrUpstreamChanged"));
    }
    ensure_idle(root)?;
    let current = read_pull_info(root)?;
    if current.branch != info.branch
        || current.upstream_remote != info.upstream_remote
        || current.upstream_branch != info.upstream_branch
        || original_head != Some(heads.local.as_str())
        || confirmed.is_some_and(|expected| expected != &heads)
    {
        return Err(app_error!("pull.error.branchOrUpstreamChanged"));
    }
    Ok(heads)
}

pub fn pull_branch(
    path: &Path,
    branch: &str,
    remote: &str,
    target_branch: &str,
    mode: &str,
    confirmed: Option<PullHeads>,
) -> Result<PullResult, String> {
    if !matches!(mode, "merge" | "rebase" | "ff-only") {
        return Err(app_error!("pull.error.invalidMode"));
    }
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    ensure_idle(root)?;
    let info = read_pull_info(root)?;
    if info.upstream_remote.is_none() || info.upstream_branch.is_none() {
        return Err(app_error!("pull.error.noUpstream"));
    }
    if info.branch != branch
        || info.upstream_remote.as_deref() != Some(remote)
        || info.upstream_branch.as_deref() != Some(target_branch)
    {
        return Err(app_error!("pull.error.branchOrUpstreamChanged"));
    }
    let urls = if remote == "." {
        String::new()
    } else {
        read(root, &["remote", "get-url", "--all", remote])?
    };
    let mut command = git_command(root);
    if mode == "rebase" || confirmed.is_some() {
        let heads = fetch_pull_heads(
            root,
            &info,
            remote,
            target_branch,
            &urls,
            repository.head.as_deref(),
            confirmed.as_ref(),
        )?;
        let range = format!("{}...{}", heads.local, heads.upstream);
        let counts = read(root, &["rev-list", "--left-right", "--count", &range])?;
        let (ahead, behind) = counts
            .split_once('\t')
            .ok_or_else(|| app_error!("identity.error.repositoryPullConfigUnreadable"))?;
        if behind == "0" {
            return Ok(PullResult {
                confirmation: None,
                status: "completed".into(),
                message: app_error!(
                    "pull.completedFrom",
                    remote = remote,
                    target_branch = target_branch
                ),
            });
        }
        if ahead == "0" || mode != "rebase" {
            let strategy = if mode == "merge" { "--ff" } else { "--ff-only" };
            command.args([
                "merge",
                "--autostash",
                "--no-edit",
                strategy,
                &heads.upstream,
            ]);
        } else {
            let outgoing = format!("{}..{}", heads.upstream, heads.local);
            if confirmed.is_none()
                && !read(root, &["rev-list", "--merges", "-1", &outgoing])?.is_empty()
            {
                return Ok(PullResult {
                    confirmation: Some(heads),
                    status: "confirmation".into(),
                    message: String::new(),
                });
            }
            command.args([
                "-c",
                "rebase.updateRefs=false",
                "rebase",
                "--autostash",
                "--rebase-merges",
                &heads.upstream,
            ]);
        }
    } else {
        let strategy = if mode == "merge" { "--ff" } else { "--ff-only" };
        command.args([
            "-c",
            "pull.ff=true",
            "pull",
            "--autostash",
            "--no-edit",
            "--recurse-submodules=no",
            "--no-rebase",
            strategy,
            "--",
            remote,
            &format!("refs/heads/{target_branch}"),
        ]);
    }
    prepare_network_command(root, &mut command)?;
    crate::signing::prepare(root);
    let output = crate::credentials::output(root, &mut command)
        .map_err(|e| app_error!("pull.error.runFailed", error = e))?;
    let mut details = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stderr).trim(),
        String::from_utf8_lossy(&output.stdout).trim()
    );
    for url in urls.lines() {
        details = details.replace(url, remote);
    }
    if !read_worktree_changes(root)?.conflicts.is_empty() {
        return Ok(PullResult {
            confirmation: None,
            status: "conflicts".into(),
            message: app_error!("pull.conflictsDescription", detail = details.trim()),
        });
    }
    if output.status.success() {
        return Ok(PullResult {
            confirmation: None,
            status: "completed".into(),
            message: app_error!(
                "pull.completedFrom",
                remote = remote,
                target_branch = target_branch
            ),
        });
    }
    Err(app_error!(
        "pull.error.failedFrom",
        remote = remote,
        target_branch = target_branch,
        detail = crate::signing::failure(&details).unwrap_or_else(|| details.trim().to_owned())
    ))
}

/// Fetches one remote, or every configured remote when `remote` is `None`.
/// Only remote-tracking refs and FETCH_HEAD change: branches, index and files stay untouched.
/// When the remotes were last fetched, in seconds since the Unix epoch, from FETCH_HEAD's
/// modification time; `None` when this repository was never fetched.
pub fn last_fetch(path: &Path) -> Result<Option<u64>, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let output = git(root, &["rev-parse", "--path-format=absolute", "--git-path", "FETCH_HEAD"])?;
    if !output.status.success() {
        return Ok(None);
    }
    let file = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    Ok(std::fs::metadata(file)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|age| age.as_secs()))
}

/// Fetches one remote, or each remote in turn so that one unreachable remote does not keep the
/// others from updating. `prune` also drops remote-tracking branches deleted on the remote.
pub fn fetch_remotes(path: &Path, remote: Option<&str>, prune: bool) -> Result<PullResult, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let remotes: Vec<String> = read(root, &["remote"])?
        .lines()
        .map(str::to_owned)
        .collect();
    if remotes.is_empty() {
        return Err(
            app_error!("fetch.error.noRemotes"),
        );
    }
    if let Some(name) = remote {
        if !remotes.iter().any(|r| r == name) {
            return Err(app_error!("pull.error.unknownRemote"));
        }
    }
    let selected: Vec<&String> = remotes
        .iter()
        .filter(|r| remote.is_none_or(|n| n == r.as_str()))
        .collect();
    let mut failures: Vec<(String, String)> = Vec::new();
    for name in &selected {
        if let Err(detail) = fetch_one(root, name, prune, None) {
            failures.push(((*name).clone(), detail));
        }
    }
    match failures.as_slice() {
        [] => Ok(PullResult {
            confirmation: None,
            status: "completed".into(),
            message: match remote {
                Some(name) => app_error!("fetch.completedFromRemote", remote = name),
                None => app_error!("fetch.completedAllRemotes"),
            },
        }),
        // A login request goes back as is, so the app can ask for it and fetch again.
        _ if failures.iter().any(|(_, detail)| detail.contains("credentials.error.")) => Err(failures
            .into_iter()
            .find(|(_, detail)| detail.contains("credentials.error."))
            .map(|(_, detail)| detail)
            .unwrap_or_default()),
        [(_, detail)] if selected.len() == 1 => Err(app_error!("fetch.error.failedWithDetail", detail = detail)),
        _ => Err(app_error!(
            "fetch.error.someRemotesFailed",
            remotes = failures.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>().join(", "),
            detail = failures.iter().map(|(name, detail)| format!("{name}: {detail}")).collect::<Vec<_>>().join("\n")
        )),
    }
}

/// One remote's fetch; the error is Git's message with the remote's URLs replaced by its name.
pub fn checkout_pull(path: &Path, remote: &str, number: u64, sha: &str) -> Result<String, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    crate::repository::ensure_idle(root)?;
    if !read(root, &["remote"])?.lines().any(|name| name == remote) || remote.starts_with('-') {
        return Err(app_error!("pull.error.unknownRemote"));
    }
    // GitHub publishes fork heads on the base remote. Never trust a fork URL or branch name.
    fetch_one(root, remote, false, Some(&format!("refs/pull/{number}/head")))?;
    let head = read(root, &["rev-parse", "--verify", "FETCH_HEAD^{commit}"])?;
    if head != sha {
        return Err(app_error!("github.pullChanged"));
    }
    let mut branch = format!("pr-{number}");
    for _ in 0..2 {
        let reference = format!("refs/heads/{branch}");
        let existing = git(root, &["show-ref", "--verify", "--quiet", &reference])?;
        if !existing.status.success() {
            crate::branches::checkout(root, &["checkout", "--no-track", "-b", &branch, &head, "--"])?;
            return Ok(branch);
        }
        if read(root, &["rev-parse", "--verify", &reference])? == head {
            crate::branches::checkout(root, &["checkout", &branch, "--"])?;
            return Ok(branch);
        }
        branch = format!("pr-{number}-{}", &head[..10]);
    }
    Err(app_error!("github.pullBranchExists"))
}

fn fetch_one(root: &Path, name: &str, prune: bool, reference: Option<&str>) -> Result<(), String> {
    let urls = read(root, &["remote", "get-url", "--all", name])?;
    let mut command = git_command(root);
    command.args(["fetch", "--recurse-submodules=no"]);
    if prune {
        command.arg("--prune");
    }
    if let Some(reference) = reference {
        command.args(["--no-tags", "--refmap=", "--", name, reference]);
    } else {
        command.args(["--", name]);
    }
    prepare_network_command(root, &mut command)?;
    let output = crate::credentials::output(root, &mut command)
        .map_err(|e| app_error!("fetch.error.runFailed", error = e))?;
    if output.status.success() {
        return Ok(());
    }
    let mut details = String::from_utf8_lossy(&output.stderr).into_owned();
    for url in urls.lines().filter(|url| !url.is_empty()) {
        details = details.replace(url, name);
    }
    Err(details.trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Fixture {
        root: PathBuf,
        source: PathBuf,
        local: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "gitilla-pull-{}-{}-{} è",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).unwrap();
            let source = root.join("source repo");
            fs::create_dir(&source).unwrap();
            let local = root.join("local repo");
            let f = Self {
                root,
                source,
                local,
            };
            f.run_at(&f.source, &["init", "--initial-branch=main"]);
            f.configure(&f.source);
            f.commit_at(&f.source, "file.txt", "base\n", "Base");
            f.run_at(
                &f.root,
                &[
                    "clone",
                    "-c",
                    "core.autocrlf=false",
                    f.source.to_str().unwrap(),
                    f.local.to_str().unwrap(),
                ],
            );
            f.configure(&f.local);
            f
        }
        fn configure(&self, path: &Path) {
            for (key, value) in [
                ("user.name", "Gitilla Test"),
                ("user.email", "test@example.invalid"),
                ("commit.gpgsign", "false"),
                ("core.hooksPath", ".git/hooks"),
                ("core.autocrlf", "false"),
            ] {
                self.run_at(path, &["config", key, value]);
            }
        }
        fn run_at(&self, path: &Path, args: &[&str]) -> String {
            let output = git(path, args).unwrap();
            assert!(
                output.status.success(),
                "{args:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8(output.stdout)
                .unwrap()
                .trim_end_matches('\n')
                .into()
        }
        fn run(&self, args: &[&str]) -> String {
            self.run_at(&self.local, args)
        }
        fn commit_at(&self, path: &Path, file: &str, text: &str, title: &str) -> String {
            fs::write(path.join(file), text).unwrap();
            self.run_at(path, &["add", "--", file]);
            self.run_at(path, &["commit", "-m", title]);
            self.run_at(path, &["rev-parse", "HEAD"])
        }
        fn pull(&self, mode: &str) -> Result<PullResult, String> {
            pull_branch(&self.local, "main", "origin", "main", mode, None)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn upstream_info_and_fast_forward_modes_preserve_unrelated_dirty_files() {
        for mode in ["merge", "rebase", "ff-only"] {
            let f = Fixture::new();
            let info = read_pull_info(&f.local).unwrap();
            assert_eq!(info.branch, "main");
            assert_eq!(info.upstream_remote.as_deref(), Some("origin"));
            assert_eq!(info.upstream_branch.as_deref(), Some("main"));
            f.run(&["config", "pull.ff", "only"]);
            let remote_head = f.commit_at(&f.source, "remote.txt", "remote\n", "Remote");
            // Untracked files that do not overlap incoming files remain untouched in every mode.
            fs::write(f.local.join("keep.txt"), "untracked").unwrap();
            assert_eq!(f.pull(mode).unwrap().status, "completed");
            assert_eq!(f.run(&["rev-parse", "HEAD"]), remote_head);
            assert_eq!(
                fs::read_to_string(f.local.join("keep.txt")).unwrap(),
                "untracked"
            );
            assert_eq!(f.pull(mode).unwrap().status, "completed");
            assert_eq!(f.run(&["stash", "list"]), "");
        }
    }

    fn merge_dev(f: &Fixture) -> String {
        f.run(&["checkout", "-b", "dev"]);
        for name in ["B", "C", "D"] {
            f.commit_at(&f.local, name, name, name);
        }
        f.run(&["checkout", "main"]);
        f.run(&["merge", "--no-ff", "-m", "Merge dev", "dev"]);
        f.run(&["rev-parse", "HEAD"])
    }

    #[test]
    fn rebase_pull_keeps_unpublished_merge_when_remote_has_not_advanced() {
        let f = Fixture::new();
        let original = merge_dev(&f);
        fs::write(f.local.join("file.txt"), "staged").unwrap();
        f.run(&["add", "file.txt"]);
        fs::write(f.local.join("file.txt"), "unstaged").unwrap();
        assert_eq!(f.pull("rebase").unwrap().status, "completed");
        assert_eq!(f.run(&["rev-parse", "HEAD"]), original);
        assert_eq!(f.run(&["show", ":file.txt"]), "staged");
        assert_eq!(
            fs::read_to_string(f.local.join("file.txt")).unwrap(),
            "unstaged"
        );
    }

    #[test]
    fn diverged_pull_waits_for_choice_and_preserves_merge_structure() {
        for mode in ["merge", "rebase"] {
            let f = Fixture::new();
            let original = merge_dev(&f);
            let dev = f.run(&["rev-parse", "dev"]);
            let remote = f.commit_at(&f.source, "remote", "incoming", "Remote");
            f.run(&["config", "rebase.updateRefs", "true"]);
            let pending = f.pull("rebase").unwrap();
            assert_eq!(pending.status, "confirmation");
            assert_eq!(f.run(&["rev-parse", "HEAD"]), original);
            assert!(!f.local.join("remote").exists());
            let result = pull_branch(
                &f.local,
                "main",
                "origin",
                "main",
                mode,
                pending.confirmation,
            )
            .unwrap();
            assert_eq!(result.status, "completed");
            assert_eq!(f.run(&["rev-parse", "dev"]), dev);
            assert_eq!(f.run(&["diff", "--name-only", &original, "HEAD"]), "remote");
            if mode == "merge" {
                assert_eq!(f.run(&["rev-parse", "HEAD^1"]), original);
                assert_eq!(f.run(&["rev-parse", "HEAD^2"]), remote);
            } else {
                assert_eq!(f.run(&["rev-parse", "HEAD^1"]), remote);
                assert_eq!(f.run(&["log", "-1", "--format=%s"]), "Merge dev");
                assert_eq!(f.run(&["rev-list", "--count", "HEAD^1..HEAD^2"]), "3");
            }
        }
    }

    #[test]
    fn changed_remote_invalidates_pull_confirmation() {
        let f = Fixture::new();
        let original = merge_dev(&f);
        f.commit_at(&f.source, "remote", "first", "Remote");
        let pending = f.pull("rebase").unwrap();
        f.commit_at(&f.source, "remote", "second", "Another change");
        let error = pull_branch(
            &f.local,
            "main",
            "origin",
            "main",
            "rebase",
            pending.confirmation,
        )
        .unwrap_err();
        assert!(error.contains("pull.error.branchOrUpstreamChanged"));
        assert_eq!(f.run(&["rev-parse", "HEAD"]), original);
    }

    #[test]
    fn divergence_merge_creates_two_parents_rebase_replays_and_ff_only_refuses() {
        for mode in ["merge", "rebase", "ff-only"] {
            let f = Fixture::new();
            let local_head = f.commit_at(&f.local, "local.txt", "local\n", "Local");
            let remote_head = f.commit_at(&f.source, "remote.txt", "remote\n", "Remote");
            // Explicit UI choice overrides repository defaults.
            f.run(&["config", "pull.rebase", "true"]);
            f.run(&["config", "pull.ff", "only"]);
            let result = f.pull(mode);
            if mode == "ff-only" {
                assert!(result.is_err());
                assert_eq!(f.run(&["rev-parse", "HEAD"]), local_head);
                assert!(!f.local.join("remote.txt").exists());
            } else {
                assert_eq!(result.unwrap().status, "completed");
                let parents = f.run(&["rev-list", "--parents", "-1", "HEAD"]);
                let parts: Vec<_> = parents.split_whitespace().collect();
                assert_eq!(parts.len(), if mode == "merge" { 3 } else { 2 });
                if mode == "rebase" {
                    assert_eq!(parts[1], remote_head);
                }
                assert_eq!(
                    fs::read_to_string(f.local.join("local.txt")).unwrap(),
                    "local\n"
                );
            }
            assert_eq!(f.run_at(&f.source, &["rev-parse", "HEAD"]), remote_head);
        }
    }

    #[test]
    fn merge_and_rebase_conflicts_remain_available_without_automatic_abort() {
        for mode in ["merge", "rebase"] {
            let f = Fixture::new();
            f.commit_at(&f.local, "file.txt", "local\n", "Local");
            f.commit_at(&f.source, "file.txt", "remote\n", "Remote");
            let result = f.pull(mode).unwrap();
            assert_eq!(result.status, "conflicts");
            assert!(
                !read_worktree_changes(&f.local)
                    .unwrap()
                    .conflicts
                    .is_empty()
            );
            assert!(
                fs::read_to_string(f.local.join("file.txt"))
                    .unwrap()
                    .contains("<<<<<<<")
            );
            let index = f.run(&["ls-files", "--stage"]);
            assert!(f.pull(mode).unwrap_err().contains("pull.error.operationInProgress"));
            assert_eq!(f.run(&["ls-files", "--stage"]), index);
            assert!(
                f.local
                    .join(if mode == "merge" {
                        ".git/MERGE_HEAD"
                    } else {
                        ".git/rebase-merge"
                    })
                    .exists()
            );
        }
    }

    #[test]
    fn autostash_restores_dirty_tracked_files_and_preserves_untracked_files() {
        for mode in ["merge", "rebase", "ff-only"] {
            let f = Fixture::new();
            let remote = f.commit_at(&f.source, "remote.txt", "remote\n", "Remote");
            fs::write(f.local.join("file.txt"), "staged\n").unwrap();
            f.run(&["add", "file.txt"]);
            fs::write(f.local.join("file.txt"), "unstaged\n").unwrap();
            fs::write(f.local.join("untracked.txt"), "keep\n").unwrap();
            f.run(&["config", "pull.autostash", "false"]);
            assert_eq!(f.pull(mode).unwrap().status, "completed");
            assert_eq!(f.run(&["rev-parse", "HEAD"]), remote);
            assert_eq!(
                fs::read_to_string(f.local.join("file.txt")).unwrap(),
                "unstaged\n"
            );
            assert_eq!(
                fs::read_to_string(f.local.join("untracked.txt")).unwrap(),
                "keep\n"
            );
            assert_eq!(f.run(&["stash", "list"]), "");
        }
    }

    #[test]
    fn autostash_restore_conflicts_are_reported_even_when_git_exits_successfully() {
        for mode in ["merge", "rebase", "ff-only"] {
            let f = Fixture::new();
            let remote = f.commit_at(&f.source, "file.txt", "remote\n", "Remote");
            fs::write(f.local.join("file.txt"), "dirty local\n").unwrap();
            assert_eq!(f.pull(mode).unwrap().status, "conflicts");
            assert_eq!(f.run(&["rev-parse", "HEAD"]), remote);
            assert!(
                !read_worktree_changes(&f.local)
                    .unwrap()
                    .conflicts
                    .is_empty()
            );
            assert!(!f.run(&["stash", "list"]).is_empty());
            assert!(f.run(&["stash", "show", "-p"]).contains("dirty local"));
        }
    }

    #[test]
    fn autostash_never_overwrites_untracked_files_and_ff_only_failure_restores_dirty_changes() {
        for mode in ["merge", "rebase", "ff-only"] {
            let f = Fixture::new();
            let head = f.run(&["rev-parse", "HEAD"]);
            f.commit_at(&f.source, "incoming.txt", "remote\n", "Remote");
            fs::write(f.local.join("incoming.txt"), "precious untracked\n").unwrap();
            fs::write(f.local.join("file.txt"), "dirty tracked\n").unwrap();
            assert!(f.pull(mode).is_err());
            assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
            assert_eq!(
                fs::read_to_string(f.local.join("incoming.txt")).unwrap(),
                "precious untracked\n"
            );
            assert_eq!(
                fs::read_to_string(f.local.join("file.txt")).unwrap(),
                "dirty tracked\n"
            );
        }
        let f = Fixture::new();
        let head = f.commit_at(&f.local, "local.txt", "local\n", "Local");
        f.commit_at(&f.source, "remote.txt", "remote\n", "Remote");
        fs::write(f.local.join("file.txt"), "keep dirty\n").unwrap();
        assert!(f.pull("ff-only").is_err());
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        assert_eq!(
            fs::read_to_string(f.local.join("file.txt")).unwrap(),
            "keep dirty\n"
        );
    }

    #[test]
    fn configuring_upstream_accepts_cached_or_fetched_branch_and_preserves_worktree() {
        let f = Fixture::new();
        f.run(&["branch", "--unset-upstream"]);
        let info = read_pull_info(&f.local).unwrap();
        assert!(info.upstream_remote.is_none());
        assert_eq!(info.remotes, vec!["origin"]);
        fs::write(f.local.join("file.txt"), "dirty\n").unwrap();
        let before = f.run(&["status", "--porcelain"]);
        assert!(configure_pull_upstream(&f.local, "main", "origin", "missing").is_err());
        assert!(configure_pull_upstream(&f.local, "other", "origin", "main").is_err());
        let info = configure_pull_upstream(&f.local, "main", "origin", "main").unwrap();
        assert_eq!(info.upstream_remote.as_deref(), Some("origin"));
        assert_eq!(info.upstream_branch.as_deref(), Some("main"));
        assert_eq!(f.run(&["status", "--porcelain"]), before);
        f.run_at(&f.source, &["branch", "new/remote"]);
        let info = configure_pull_upstream(&f.local, "main", "origin", "new/remote").unwrap();
        assert_eq!(info.upstream_branch.as_deref(), Some("new/remote"));
        assert_eq!(f.run(&["status", "--porcelain"]), before);
        for invalid in ["missing", "bad name", "main:refs/heads/evil", "../main"] {
            assert!(configure_pull_upstream(&f.local, "main", "origin", invalid).is_err());
            assert_eq!(
                read_pull_info(&f.local).unwrap().upstream_branch.as_deref(),
                Some("new/remote")
            );
        }
    }

    #[test]
    fn rejects_stale_targets_invalid_modes_missing_upstream_bare_detached_unborn_and_active_operations()
     {
        let f = Fixture::new();
        let head = f.run(&["rev-parse", "HEAD"]);
        for (branch, remote, target, mode) in [
            ("other", "origin", "main", "merge"),
            ("main", "backup", "main", "merge"),
            ("main", "origin", "other", "merge"),
            ("main", "origin", "main", "invalid"),
        ] {
            assert!(pull_branch(&f.local, branch, remote, target, mode, None).is_err());
        }
        for state in ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"] {
            fs::write(f.local.join(".git").join(state), &head).unwrap();
            assert!(f.pull("merge").unwrap_err().contains("pull.error.operationInProgress"));
            fs::remove_file(f.local.join(".git").join(state)).unwrap();
        }
        f.run(&["config", "--unset", "branch.main.remote"]);
        assert!(read_pull_info(&f.local).unwrap().upstream_remote.is_none());
        f.run(&["checkout", "--detach"]);
        assert!(read_pull_info(&f.local).unwrap_err().contains("pull.error.detachedHead"));
        f.run(&["checkout", "--orphan", "empty"]);
        assert!(read_pull_info(&f.local).unwrap_err().contains("pull.error.noCommits"));
        let bare = f.root.join("bare.git");
        f.run_at(&f.root, &["init", "--bare", bare.to_str().unwrap()]);
        assert!(read_pull_info(&bare).unwrap_err().contains("bare"));
    }

    #[cfg(unix)]
    #[test]
    fn rejecting_merge_hook_is_respected_without_discarding_local_history() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new();
        let local = f.commit_at(&f.local, "local.txt", "local\n", "Local");
        f.commit_at(&f.source, "remote.txt", "remote\n", "Remote");
        let hook = f.local.join(".git/hooks/pre-merge-commit");
        fs::write(
            &hook,
            "#!/bin/sh\necho 'Hook refuses this merge' >&2\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        let error = f.pull("merge").unwrap_err();
        assert!(error.contains("Hook refuses this merge"), "{error}");
        assert_eq!(f.run(&["rev-parse", "HEAD"]), local);
        assert!(f.local.join(".git/MERGE_HEAD").exists());
        assert!(f.pull("merge").unwrap_err().contains("pull.error.operationInProgress"));
    }

    #[test]
    fn pull_checkout_leaves_conflicting_edits_intact() {
        let f = Fixture::new();
        f.commit_at(&f.source, "file.txt", "change", "PR");
        f.run_at(&f.source, &["update-ref", "refs/pull/18/head", "HEAD"]);
        let sha = f.run_at(&f.source, &["rev-parse", "HEAD"]);
        let file = f.local.join("file.txt");
        fs::write(&file, "local edit").unwrap();
        assert!(checkout_pull(&f.local, "origin", 18, &sha).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "local edit");
        assert_eq!(f.run(&["branch", "--show-current"]), "main");
    }

    #[test]
    fn checks_out_pull_without_overwriting_local_branches() {
        let f = Fixture::new();
        f.run(&["branch", "pr-18"]);
        f.commit_at(&f.source, "file.txt", "change", "PR");
        f.run_at(&f.source, &["update-ref", "refs/pull/18/head", "HEAD"]);
        let sha = f.run_at(&f.source, &["rev-parse", "HEAD"]);
        assert!(checkout_pull(&f.local, "origin", 18, "stale").is_err());
        assert_eq!(f.run(&["branch", "--show-current"]), "main");
        let branch = checkout_pull(&f.local, "origin", 18, &sha).unwrap();
        assert_eq!(branch, format!("pr-18-{}", &sha[..10]));
        assert_eq!(f.run(&["rev-parse", "HEAD"]), sha);
        assert_eq!(f.run(&["rev-parse", "pr-18"]), f.run(&["rev-parse", "main"]));
        assert_eq!(checkout_pull(&f.local, "origin", 18, &sha).unwrap(), branch);
    }

    #[test]
    fn fetch_updates_remote_refs_only_for_one_or_all_remotes() {
        let f = Fixture::new();
        let backup = f.root.join("backup repo");
        f.run_at(
            &f.root,
            &[
                "clone",
                "--bare",
                f.source.to_str().unwrap(),
                backup.to_str().unwrap(),
            ],
        );
        f.run(&["remote", "add", "backup", backup.to_str().unwrap()]);
        let head = f.run(&["rev-parse", "HEAD"]);
        fs::write(f.local.join("file.txt"), "dirty\n").unwrap();
        let remote_head = f.commit_at(&f.source, "remote.txt", "remote\n", "Remote");
        let _ = fs::remove_file(f.local.join(".git/FETCH_HEAD"));
        assert_eq!(last_fetch(&f.local).unwrap(), None);
        let result = fetch_remotes(&f.local, Some("origin"), false).unwrap();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
        assert!(last_fetch(&f.local).unwrap().is_some_and(|when| now.abs_diff(when) < 60));
        assert_eq!(result.message, app_error!("fetch.completedFromRemote", remote = "origin"));
        assert_eq!(f.run(&["rev-parse", "origin/main"]), remote_head);
        assert!(
            git(
                &f.local,
                &["rev-parse", "--verify", "--quiet", "backup/main"]
            )
            .unwrap()
            .stdout
            .is_empty()
        );
        assert!(fetch_remotes(&f.local, Some("missing"), false).is_err());
        fetch_remotes(&f.local, None, false).unwrap();
        assert_eq!(f.run(&["rev-parse", "backup/main"]), head);
        // Fetch never moves the branch or touches local files.
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        assert_eq!(
            fs::read_to_string(f.local.join("file.txt")).unwrap(),
            "dirty\n"
        );
        assert!(!f.local.join("remote.txt").exists());
        // Detached HEAD still fetches; a repository without remotes explains why it cannot.
        f.run(&["checkout", "--detach"]);
        fetch_remotes(&f.local, None, false).unwrap();
        f.run(&["remote", "remove", "backup"]);
        f.run(&["remote", "remove", "origin"]);
        assert!(
            fetch_remotes(&f.local, None, false)
                .unwrap_err()
                .contains("fetch.error.noRemotes")
        );
    }

    #[test]
    fn an_unreachable_remote_does_not_block_the_others_and_prune_drops_deleted_branches() {
        let f = Fixture::new();
        let missing = f.root.join("missing repo");
        f.run(&["remote", "add", "gone", missing.to_str().unwrap()]);
        f.run_at(&f.source, &["branch", "old"]);
        fetch_remotes(&f.local, Some("origin"), false).unwrap();
        assert!(!f.run(&["rev-parse", "--verify", "origin/old"]).is_empty());
        let remote_head = f.commit_at(&f.source, "remote.txt", "remote\n", "Remote");
        f.run_at(&f.source, &["branch", "-D", "old"]);
        let error = fetch_remotes(&f.local, None, false).unwrap_err();
        assert!(error.contains("fetch.error.someRemotesFailed") && error.contains("gone"), "{error}");
        // origin was still fetched, and without prune its deleted branch stays.
        assert_eq!(f.run(&["rev-parse", "origin/main"]), remote_head);
        assert!(git(&f.local, &["rev-parse", "--verify", "--quiet", "origin/old"]).unwrap().status.success());
        fetch_remotes(&f.local, Some("origin"), true).unwrap();
        assert!(!git(&f.local, &["rev-parse", "--verify", "--quiet", "origin/old"]).unwrap().status.success());
    }

    #[cfg(unix)]
    #[test]
    fn respects_custom_ssh_and_redacts_fetch_credentials() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new();
        let url = "ssh://test:fake-secret@example.invalid/repository";
        f.run(&["remote", "set-url", "origin", url]);
        let ssh = f.root.join("fake-ssh");
        fs::write(
            &ssh,
            format!("#!/bin/sh\necho 'Permission denied (publickey) at {url}' >&2\nexit 1\n"),
        )
        .unwrap();
        fs::set_permissions(&ssh, fs::Permissions::from_mode(0o755)).unwrap();
        f.run(&["config", "core.sshCommand", &format!("'{}'", ssh.display())]);
        let error = f.pull("merge").unwrap_err();
        assert!(error.contains("Permission denied"), "{error}");
        assert!(!error.contains("fake-secret"), "{error}");
        f.run(&["branch", "--unset-upstream"]);
        let error = configure_pull_upstream(&f.local, "main", "origin", "uncached").unwrap_err();
        assert!(error.contains("Permission denied"), "{error}");
        assert!(!error.contains("fake-secret"), "{error}");
        assert!(read_pull_info(&f.local).unwrap().upstream_remote.is_none());
        let error = fetch_remotes(&f.local, None, false).unwrap_err();
        assert!(error.contains("Permission denied"), "{error}");
        assert!(!error.contains("fake-secret"), "{error}");
    }
}
