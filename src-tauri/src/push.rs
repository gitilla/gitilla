use crate::repository::{git, git_command, inspect_repository};
use serde::Serialize;
use std::{path::Path, process::Stdio};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushInfo {
    pub branch: String,
    pub remotes: Vec<String>,
    pub default_remote: Option<String>,
    pub upstream_remote: Option<String>,
    pub upstream_branch: Option<String>,
}

fn read(path: &Path, args: &[&str]) -> Result<String, String> {
    let output = git(path, args)?;
    if !output.status.success() {
        return Err(app_error!("push.error.prepareFailed", error = String::from_utf8_lossy(&output.stderr).trim()));
    }
    String::from_utf8(output.stdout)
        .map(|value| value.trim_end_matches(['\r', '\n']).to_owned())
        .map_err(|_| app_error!("push.error.configNotUtf8"))
}

fn config(path: &Path, key: &str) -> Result<Option<String>, String> {
    let output = git(path, &["config", "--get", key])?;
    match output.status.code() {
        Some(0) => String::from_utf8(output.stdout)
            .map(|value| Some(value.trim_end_matches(['\r', '\n']).to_owned()))
            .map_err(|_| app_error!("push.error.configNotUtf8")),
        Some(1) => Ok(None),
        _ => Err(app_error!("identity.error.pushConfigUnreadable")),
    }
}

pub fn read_push_info(path: &Path) -> Result<PushInfo, String> {
    let repository = inspect_repository(path)?;
    let branch = repository
        .branch
        .ok_or_else(|| app_error!("push.error.detachedHead"))?;
    if repository.head.is_none() {
        return Err(app_error!("push.error.noCommits"));
    }
    let root = Path::new(&repository.path);
    let remotes: Vec<String> = read(root, &["remote"])?
        .lines()
        .map(str::to_owned)
        .collect();
    let upstream_remote = config(root, &format!("branch.{branch}.remote"))?;
    let upstream_branch = config(root, &format!("branch.{branch}.merge"))?
        .and_then(|value| value.strip_prefix("refs/heads/").map(str::to_owned));
    let default_remote = [
        config(root, &format!("branch.{branch}.pushRemote"))?,
        config(root, "remote.pushDefault")?,
        upstream_remote.clone(),
        Some("origin".into()),
        remotes.first().cloned(),
    ]
    .into_iter()
    .flatten()
    .find(|name| remotes.contains(name));
    Ok(PushInfo {
        branch,
        remotes,
        default_remote,
        upstream_remote,
        upstream_branch,
    })
}

#[derive(Debug, Serialize)]
pub struct SyncStatus {
    pub ahead: usize,
    pub behind: usize,
    /// Commits ahead that some remote branch already has, e.g. after merging `origin/main`.
    pub published: usize,
}

/// Commits ahead of and behind the upstream; `None` without an upstream.
pub fn read_sync_status(path: &Path) -> Result<Option<SyncStatus>, String> {
    let output = git(
        path,
        &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
    )?;
    if !output.status.success() {
        return Ok(None);
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut counts = text.split_whitespace().map(|value| value.parse().unwrap_or(0));
    let ahead = counts.next().unwrap_or(0);
    let behind = counts.next().unwrap_or(0);
    let mut published = 0;
    if ahead > 0 {
        let output = git(
            path,
            &["rev-list", "--count", "HEAD", "--not", "@{upstream}", "--remotes"],
        )?;
        if output.status.success() {
            let unpublished: usize = String::from_utf8_lossy(&output.stdout)
                .trim()
                .parse()
                .unwrap_or(ahead);
            published = ahead.saturating_sub(unpublished);
        }
    }
    Ok(Some(SyncStatus {
        ahead,
        behind,
        published,
    }))
}

/// Network without prompts: credentials and SSH fail instead of blocking the app.
pub(crate) fn non_interactive<'a>(
    root: &Path,
    command: &'a mut std::process::Command,
) -> Result<&'a mut std::process::Command, String> {
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .env("SSH_ASKPASS_REQUIRE", "never")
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
    crate::git_identity::prepare_ssh_command(root, command)?;
    Ok(command)
}

static PUSH_EVENTS: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

pub fn register_push_events(app: &tauri::AppHandle) {
    let _ = PUSH_EVENTS.set(app.clone());
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PushedRefs<'a> {
    path: &'a Path,
    remote: &'a str,
    started_at: u64,
    refs: std::collections::BTreeMap<&'a str, &'a str>,
}

// Git's porcelain flags distinguish updates from unchanged, deleted and rejected refs.
fn updated_refs(stdout: &str) -> impl Iterator<Item = (&str, &str)> {
    stdout.lines().filter_map(|line| {
        let mut fields = line.split('\t');
        if !matches!(fields.next()?, " " | "+" | "*") {
            return None;
        }
        let (source, destination) = fields.next()?.split_once(':')?;
        let name = destination
            .strip_prefix("refs/heads/")
            .or_else(|| destination.strip_prefix("refs/tags/"))?;
        Some((source, name))
    })
}

pub(crate) fn push_output(
    root: &Path,
    remote: &str,
    command: &mut std::process::Command,
    head: Option<&str>,
) -> Result<std::process::Output, String> {
    use tauri::Emitter;

    let started_at = std::time::UNIX_EPOCH
        .elapsed()
        .unwrap_or_default()
        .as_millis() as u64;
    let output = crate::credentials::output(root, non_interactive(root, command)?)
        .map_err(|error| app_error!("branch.error.pushRunFailed", error = error))?;
    if let Some(app) = PUSH_EVENTS.get() {
        let stdout = String::from_utf8_lossy(&output.stdout);
        let updates: Vec<_> = updated_refs(&stdout).collect();
        if !updates.is_empty() {
            // Bulk pushes and annotated tags need the commit behind each source ref.
            let listing = if head.is_none() {
                read(
                    root,
                    &[
                        "for-each-ref",
                        "--format=%(refname)%09%(objectname)%09%(*objectname)",
                        "refs/heads",
                        "refs/tags",
                    ],
                )
                .unwrap_or_default()
            } else {
                String::new()
            };
            let tips: std::collections::HashMap<_, _> = listing
                .lines()
                .filter_map(|line| {
                    let (name, ids) = line.split_once('\t')?;
                    let (oid, peeled) = ids.split_once('\t')?;
                    Some((name, if peeled.is_empty() { oid } else { peeled }))
                })
                .collect();
            let refs = updates
                .into_iter()
                .filter_map(|(source, name)| {
                    Some((name, head.or_else(|| tips.get(source).copied())?))
                })
                .collect();
            let _ = app.emit(
                "gitilla-push",
                PushedRefs {
                    path: root,
                    remote,
                    started_at,
                    refs,
                },
            );
        }
    }
    Ok(output)
}

pub fn push_branch(
    path: &Path,
    branch: &str,
    remote: &str,
    target_branch: &str,
    set_upstream: bool,
    skip_hooks: bool,
) -> Result<(), String> {
    run_push(path, branch, remote, target_branch, set_upstream, None, skip_hooks)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCommit {
    pub sha: String,
    pub short_sha: String,
    pub subject: String,
    pub author: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushRejection {
    /// Remote-tracking tip a force push may replace; `None` when it was never fetched.
    pub expected: Option<String>,
    /// Commits of the remote-tracking branch that the local branch doesn't contain.
    pub incoming: usize,
    /// The most recent of those commits, so the user sees whose work is involved.
    pub commits: Vec<RemoteCommit>,
    /// Local commits the remote doesn't have yet.
    pub outgoing: usize,
}

const LISTED_COMMITS: usize = 8;

fn tracking_tip(root: &Path, remote: &str, target_branch: &str) -> Result<Option<String>, String> {
    let reference = format!("refs/remotes/{remote}/{target_branch}");
    let output = git(root, &["rev-parse", "--verify", "--quiet", &format!("{reference}^{{commit}}")])?;
    Ok(output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned()))
}

/// Explains a rejected push: what the remote has that the local branch lacks.
/// With `refresh` the remote is fetched first, so the answer reflects what was just refused.
pub fn push_rejection(
    path: &Path,
    remote: &str,
    target_branch: &str,
    refresh: bool,
) -> Result<PushRejection, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    // A failed fetch still leaves the last known state, which is better than nothing.
    if refresh {
        let _ = crate::pull::fetch_remotes(root, Some(remote), false);
    }
    let Some(expected) = tracking_tip(root, remote, target_branch)? else {
        return Ok(PushRejection { expected: None, incoming: 0, commits: Vec::new(), outgoing: 0 });
    };
    let count = |range: String| -> Result<usize, String> {
        Ok(read(root, &["rev-list", "--count", &range])?.parse().unwrap_or(0))
    };
    let incoming = count(format!("HEAD..{expected}"))?;
    let outgoing = count(format!("{expected}..HEAD"))?;
    let commits = read(root, &[
        "log",
        &format!("--max-count={LISTED_COMMITS}"),
        "--format=%H%x1f%h%x1f%s%x1f%an",
        &format!("HEAD..{expected}"),
    ])?
    .lines()
    .filter_map(|line| {
        let mut fields = line.split('\u{1f}');
        Some(RemoteCommit {
            sha: fields.next()?.to_owned(),
            short_sha: fields.next()?.to_owned(),
            subject: fields.next()?.to_owned(),
            author: fields.next()?.to_owned(),
        })
    })
    .collect();
    Ok(PushRejection { expected: Some(expected), incoming, commits, outgoing })
}

/// Replaces the remote branch only if it still points where the confirmation said.
pub fn force_push_branch(
    path: &Path,
    branch: &str,
    remote: &str,
    target_branch: &str,
    set_upstream: bool,
    expected: &str,
    confirmed: bool,
    skip_hooks: bool,
) -> Result<(), String> {
    if !confirmed {
        return Err(app_error!("push.error.forceNeedsConfirmation"));
    }
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    if tracking_tip(root, remote, target_branch)?.as_deref() != Some(expected) {
        return Err(app_error!("push.error.remoteChangedSinceConfirmation"));
    }
    run_push(path, branch, remote, target_branch, set_upstream, Some(expected), skip_hooks)
}

fn run_push(
    path: &Path,
    branch: &str,
    remote: &str,
    target_branch: &str,
    set_upstream: bool,
    lease: Option<&str>,
    skip_hooks: bool,
) -> Result<(), String> {
    let repository = inspect_repository(path)?;
    if repository.branch.as_deref() != Some(branch) {
        return Err(
            app_error!("push.error.branchChanged"),
        );
    }
    if repository.head.is_none() {
        return Err(app_error!("push.error.noCommits"));
    }
    let root = Path::new(&repository.path);
    if !read(root, &["remote"])?.lines().any(|name| name == remote) {
        return Err(app_error!("pull.error.unknownRemote"));
    }
    let destination = format!("refs/heads/{target_branch}");
    if !git(root, &["check-ref-format", &destination])?
        .status
        .success()
    {
        return Err(app_error!("push.error.invalidTargetBranch"));
    }
    let urls = read(root, &["remote", "get-url", "--push", "--all", remote])?;
    let mut command = git_command(root);
    // A push from the UI covers a single branch, even with mirror or custom push configurations.
    command.args([
        "-c",
        &format!("remote.{remote}.mirror=false"),
        "push",
        "--porcelain",
        "--no-follow-tags",
        "--recurse-submodules=no",
    ]);
    if set_upstream {
        command.arg("--set-upstream");
    }
    // Skips the pre-push hook only; a server-side hook can still refuse the push.
    if skip_hooks {
        command.arg("--no-verify");
    }
    // The lease names the exact commit the user saw, so newer remote work is never overwritten.
    if let Some(expected) = lease {
        command.arg(format!("--force-with-lease={destination}:{expected}"));
    }
    command.args(["--", remote, &format!("refs/heads/{branch}:{destination}")]);
    let output = push_output(root, remote, &mut command, repository.head.as_deref())?;
    if !output.status.success() {
        if lease.is_some() && String::from_utf8_lossy(&output.stdout).contains("[rejected] (stale info)") {
            return Err(app_error!("push.error.remoteChangedSinceFetch", remote = remote, target_branch = target_branch));
        }
        let mut details = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stderr).trim(),
            String::from_utf8_lossy(&output.stdout).trim()
        );
        for url in urls.lines() {
            details = details.replace(url, remote);
        }
        return Err(app_error!("push.error.failedTo", remote = remote, detail = details.trim()));
    }
    Ok(())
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

    #[test]
    fn push_events_only_include_changed_destinations() {
        let output = "To example\n*\trefs/heads/local:refs/heads/new\t[new branch]\n \trefs/heads/main:refs/heads/main\t123..456\n+\trefs/tags/v1:refs/tags/v1\tforced\n=\trefs/heads/old:refs/heads/old\tup to date\n!\trefs/heads/a:refs/heads/a\trejected\n-\t:refs/tags/v2\tdeleted";
        assert_eq!(
            updated_refs(output).collect::<Vec<_>>(),
            [("refs/heads/local", "new"), ("refs/heads/main", "main"), ("refs/tags/v1", "v1")]
        );
    }

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "gitilla-push-{}-{}-{} è",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            let fixture = Self(crate::repository::canonical(&path).unwrap());
            fs::create_dir(fixture.work()).unwrap();
            fixture.run(&["init", "--initial-branch=main"]);
            for (key, value) in [
                ("user.name", "Gitilla Test"),
                ("user.email", "test@example.invalid"),
                ("commit.gpgsign", "false"),
                ("tag.gpgsign", "false"),
                ("push.gpgSign", "false"),
            ] {
                fixture.run(&["config", key, value]);
            }
            fixture.run(&[
                "config",
                "core.hooksPath",
                fixture.work().join(".git/hooks").to_str().unwrap(),
            ]);
            fixture.commit("Initial");
            fixture
        }
        fn work(&self) -> PathBuf {
            self.0.join("working repo")
        }
        fn at(&self, path: &Path, args: &[&str]) -> String {
            let output = git(path, args).unwrap();
            assert!(
                output.status.success(),
                "{args:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8(output.stdout).unwrap().trim().to_owned()
        }
        fn run(&self, args: &[&str]) -> String {
            self.at(&self.work(), args)
        }
        fn commit(&self, subject: &str) -> String {
            self.run(&["commit", "--allow-empty", "-m", subject]);
            self.run(&["rev-parse", "HEAD"])
        }
        fn remote(&self, name: &str) -> PathBuf {
            let path = self.0.join(format!("{name} remote.git"));
            fs::create_dir(&path).unwrap();
            self.at(&path, &["init", "--bare", "--initial-branch=main"]);
            self.run(&["remote", "add", name, path.to_str().unwrap()]);
            path
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn reads_remotes_without_refs_and_respects_push_remote_precedence() {
        let f = Fixture::new();
        assert!(read_push_info(&f.work()).unwrap().remotes.is_empty());
        f.remote("origin");
        f.remote("backup");
        assert_eq!(
            read_push_info(&f.work()).unwrap().default_remote.as_deref(),
            Some("origin")
        );
        f.run(&["config", "branch.main.remote", "origin"]);
        f.run(&["config", "branch.main.merge", "refs/heads/release"]);
        f.run(&["config", "remote.pushDefault", "backup"]);
        let info = read_push_info(&f.work()).unwrap();
        assert_eq!(info.default_remote.as_deref(), Some("backup"));
        assert_eq!(info.upstream_branch.as_deref(), Some("release"));
        f.run(&["config", "branch.main.pushRemote", "origin"]);
        assert_eq!(
            read_push_info(&f.work()).unwrap().default_remote.as_deref(),
            Some("origin")
        );
    }

    #[test]
    fn sync_status_counts_ahead_commits_already_on_other_remote_branches() {
        let f = Fixture::new();
        f.remote("origin");
        f.run(&["push", "-u", "origin", "main:feature"]);
        f.run(&["checkout", "-b", "feature"]);
        f.run(&["branch", "--set-upstream-to=origin/feature"]);
        f.run(&["checkout", "main"]);
        f.commit("Main fix");
        f.commit("Main feature");
        f.run(&["push", "origin", "main"]);
        f.run(&["checkout", "feature"]);
        f.run(&["merge", "--no-ff", "-m", "Merge main", "main"]);
        f.commit("Local only");
        let status = read_sync_status(&f.work()).unwrap().unwrap();
        assert_eq!((status.ahead, status.behind, status.published), (4, 0, 2));
        f.run(&["push", "origin", "feature"]);
        f.run(&["fetch", "origin"]);
        let status = read_sync_status(&f.work()).unwrap().unwrap();
        assert_eq!((status.ahead, status.published), (0, 0));
    }

    #[test]
    fn publishes_only_selected_branch_sets_upstream_and_preserves_local_changes() {
        let f = Fixture::new();
        let origin = f.remote("origin");
        let backup = f.remote("backup");
        let head = f.run(&["rev-parse", "HEAD"]);
        f.run(&["branch", "other"]);
        f.run(&["tag", "-a", "not-to-push", "-m", "Keep local"]);
        f.run(&["config", "remote.origin.mirror", "true"]);
        f.run(&["config", "remote.origin.push", "+refs/heads/*:refs/heads/*"]);
        f.run(&["config", "push.followTags", "true"]);
        fs::write(f.work().join("file.txt"), "staged").unwrap();
        f.run(&["add", "file.txt"]);
        fs::write(f.work().join("file.txt"), "unstaged").unwrap();
        fs::write(f.work().join("untracked.txt"), "keep").unwrap();
        let index = fs::read(f.work().join(".git/index")).unwrap();
        let before = f.run(&["status", "--porcelain"]);
        push_branch(&f.work(), "main", "origin", "pubblicato/è", true, false).unwrap();
        assert_eq!(
            f.at(&origin, &["rev-parse", "refs/heads/pubblicato/è"]),
            head
        );
        assert_eq!(
            f.at(&origin, &["for-each-ref", "--format=%(refname)"]),
            "refs/heads/pubblicato/è"
        );
        assert!(
            f.at(&backup, &["for-each-ref", "--format=%(refname)"])
                .is_empty()
        );
        assert_eq!(f.run(&["config", "branch.main.remote"]), "origin");
        assert_eq!(
            f.run(&["config", "branch.main.merge"]),
            "refs/heads/pubblicato/è"
        );
        assert_eq!(f.run(&["status", "--porcelain"]), before);
        assert_eq!(fs::read(f.work().join(".git/index")).unwrap(), index);
        assert_eq!(
            fs::read_to_string(f.work().join("file.txt")).unwrap(),
            "unstaged"
        );
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        // Repeating an up-to-date push is successful and does not alter tracking when unchecked.
        push_branch(&f.work(), "main", "origin", "pubblicato/è", false, false).unwrap();
        push_branch(&f.work(), "main", "backup", "main", false, false).unwrap();
        assert_eq!(f.run(&["config", "branch.main.remote"]), "origin");
    }

    #[test]
    fn rejects_invalid_targets_unknown_remotes_branch_changes_detached_and_unborn_heads() {
        let f = Fixture::new();
        let remote = f.remote("origin");
        for target in ["", "main:refs/heads/other", "bad name", "../main"] {
            assert!(push_branch(&f.work(), "main", "origin", target, false, false).is_err());
        }
        assert!(push_branch(&f.work(), "main", "--all", "main", false, false).is_err());
        f.run(&["checkout", "-b", "other"]);
        assert!(
            push_branch(&f.work(), "main", "origin", "main", false, false)
                .unwrap_err()
                .contains("push.error.branchChanged")
        );
        f.run(&["checkout", "--detach"]);
        assert!(read_push_info(&f.work()).unwrap_err().contains("push.error.detachedHead"));
        assert!(push_branch(&f.work(), "other", "origin", "main", false, false).is_err());
        f.run(&["checkout", "--orphan", "unborn"]);
        assert!(read_push_info(&f.work()).unwrap_err().contains("push.error.noCommits"));
        assert!(push_branch(&f.work(), "unborn", "origin", "main", false, false).is_err());
        assert!(
            f.at(&remote, &["for-each-ref", "--format=%(refname)"])
                .is_empty()
        );
        assert!(read_push_info(&f.0.join("missing")).is_err());
    }

    #[test]
    fn rejects_non_fast_forward_without_overwriting_remote_history() {
        let f = Fixture::new();
        let remote = f.remote("origin");
        push_branch(&f.work(), "main", "origin", "main", true, false).unwrap();
        let base = f.run(&["rev-parse", "HEAD"]);
        let other = f.commit("Remote history");
        push_branch(&f.work(), "main", "origin", "main", false, false).unwrap();
        f.run(&["reset", "--hard", &base]);
        let local = f.commit("Local history");
        f.run(&[
            "config",
            "remote.origin.push",
            "+refs/heads/main:refs/heads/main",
        ]);
        let error = push_branch(&f.work(), "main", "origin", "main", false, false).unwrap_err();
        assert!(
            error.contains("rejected") || error.contains("respinto"),
            "{error}"
        );
        assert_eq!(f.at(&remote, &["rev-parse", "refs/heads/main"]), other);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), local);
    }

    #[cfg(unix)]
    #[test]
    fn pre_push_hook_refuses_unless_hooks_are_skipped() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new();
        let remote = f.remote("origin");
        let hook = f.work().join(".git/hooks/pre-push");
        fs::write(&hook, "#!/bin/sh\necho 'Hook refuses this push' >&2\nexit 1\n").unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        let error = push_branch(&f.work(), "main", "origin", "main", false, false).unwrap_err();
        assert!(error.contains("Hook refuses this push"), "{error}");
        push_branch(&f.work(), "main", "origin", "main", false, true).unwrap();
        assert_eq!(
            f.at(&remote, &["rev-parse", "refs/heads/main"]),
            f.run(&["rev-parse", "HEAD"])
        );
    }

    #[test]
    fn push_rejection_fetches_the_work_that_refused_the_push() {
        let f = Fixture::new();
        let remote = f.remote("origin");
        push_branch(&f.work(), "main", "origin", "main", true, false).unwrap();
        let base = f.run(&["rev-parse", "HEAD"]);
        // A colleague publishes after our last fetch.
        let theirs = f.at(&remote, &["commit-tree", "-p", &base, "-m", "Colleague work", &format!("{base}^{{tree}}")]);
        f.at(&remote, &["update-ref", "refs/heads/main", &theirs]);
        f.commit("Local work");
        let error = push_branch(&f.work(), "main", "origin", "main", false, false).unwrap_err();
        assert!(error.contains("[rejected] (fetch first)"), "{error}");
        let stale = push_rejection(&f.work(), "origin", "main", false).unwrap();
        assert_eq!(stale.incoming, 0);
        let fresh = push_rejection(&f.work(), "origin", "main", true).unwrap();
        assert_eq!(fresh.expected.as_deref(), Some(theirs.as_str()));
        assert_eq!((fresh.incoming, fresh.outgoing), (1, 1));
        assert_eq!(fresh.commits[0].subject, "Colleague work");
    }

    #[test]
    fn force_push_requires_confirmation_and_a_matching_lease() {
        let f = Fixture::new();
        let remote = f.remote("origin");
        push_branch(&f.work(), "main", "origin", "main", true, false).unwrap();
        let base = f.run(&["rev-parse", "HEAD"]);
        let other = f.commit("Remote history");
        push_branch(&f.work(), "main", "origin", "main", false, false).unwrap();
        f.run(&["reset", "--hard", &base]);
        let local = f.commit("Local history");
        assert!(push_branch(&f.work(), "main", "origin", "main", false, false).is_err());
        let preview = push_rejection(&f.work(), "origin", "main", false).unwrap();
        assert_eq!(preview.expected.as_deref(), Some(other.as_str()));
        assert_eq!((preview.incoming, preview.outgoing), (1, 1));
        assert_eq!(preview.commits[0].subject, "Remote history");
        assert_eq!(preview.commits[0].author, "Gitilla Test");
        assert!(push_rejection(&f.work(), "origin", "missing", false)
            .unwrap()
            .expected
            .is_none());
        let error =
            force_push_branch(&f.work(), "main", "origin", "main", false, &other, false, false).unwrap_err();
        assert!(error.contains("push.error.forceNeedsConfirmation"), "{error}");
        assert!(
            force_push_branch(&f.work(), "main", "origin", "main", false, &base, true, false)
                .unwrap_err()
                .contains("push.error.remoteChangedSinceConfirmation")
        );
        assert_eq!(f.at(&remote, &["rev-parse", "refs/heads/main"]), other);
        // Someone else pushes after our fetch: the lease refuses to overwrite their work.
        let newer = f.at(&remote, &["commit-tree", "-p", &other, "-m", "Newer", &format!("{other}^{{tree}}")]);
        f.at(&remote, &["update-ref", "refs/heads/main", &newer]);
        let error =
            force_push_branch(&f.work(), "main", "origin", "main", false, &other, true, false).unwrap_err();
        assert!(error.contains("push.error.remoteChangedSinceFetch"), "{error}");
        assert_eq!(f.at(&remote, &["rev-parse", "refs/heads/main"]), newer);
        f.run(&["fetch", "origin"]);
        force_push_branch(&f.work(), "main", "origin", "main", false, &newer, true, false).unwrap();
        assert_eq!(f.at(&remote, &["rev-parse", "refs/heads/main"]), local);
    }

    #[cfg(unix)]
    #[test]
    fn runs_pre_push_hook_and_preserves_remote_on_rejection() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new();
        let remote = f.remote("origin");
        let hook = f.work().join(".git/hooks/pre-push");
        fs::write(
            &hook,
            "#!/bin/sh\necho 'Hook refuses this push' >&2\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        let error = push_branch(&f.work(), "main", "origin", "main", true, false).unwrap_err();
        assert!(error.contains("Hook refuses this push"), "{error}");
        assert!(
            f.at(&remote, &["for-each-ref", "--format=%(refname)"])
                .is_empty()
        );
        assert!(config(&f.work(), "branch.main.remote").unwrap().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn respects_custom_ssh_command_and_redacts_remote_urls_in_errors() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new();
        let url = "ssh://test:fake-secret@example.invalid/repository";
        f.run(&["remote", "add", "origin", url]);
        let ssh = f.0.join("fake-ssh");
        fs::write(
            &ssh,
            format!("#!/bin/sh\necho 'Permission denied (publickey) at {url}' >&2\nexit 1\n"),
        )
        .unwrap();
        fs::set_permissions(&ssh, fs::Permissions::from_mode(0o755)).unwrap();
        f.run(&["config", "core.sshCommand", &format!("'{}'", ssh.display())]);
        let error = push_branch(&f.work(), "main", "origin", "main", false, false).unwrap_err();
        assert!(error.contains("Permission denied"), "{error}");
        assert!(!error.contains("fake-secret"), "{error}");
    }
}
