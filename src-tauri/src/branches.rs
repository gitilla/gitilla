use crate::repository::{Repository, ensure_idle, git, git_command, inspect_repository};
use serde::Serialize;
use std::path::{Path, PathBuf};

fn run(path: &Path, args: &[&str]) -> Result<(), String> {
    let output = git(path, args)?;
    if !output.status.success() {
        return Err(app_error!("branch.error.operationFailed", detail = String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(())
}

/// Git words its errors in the user's locale, so checkout runs in the C locale to recognise
/// local changes that block it and let the UI offer to stash them.
pub(crate) fn checkout(path: &Path, args: &[&str]) -> Result<(), String> {
    let output = crate::activity::output(path, git_command(path).env("LC_ALL", "C").args(args))
        .map_err(|e| app_error!("stash.error.gitRunFailed", error = e))?;
    if output.status.success() {
        return Ok(());
    }
    let error = String::from_utf8_lossy(&output.stderr);
    if error.contains("would be overwritten by checkout")
        || error.contains("commit your changes or stash them")
    {
        return Err(app_error!("branch.error.localChanges", error = error.trim()));
    }
    Err(app_error!("branch.error.operationFailed", detail = error.trim()))
}

fn valid_name(path: &Path, name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('-')
        || name == "HEAD"
        || !git(path, &["check-ref-format", &format!("refs/heads/{name}")])?
            .status
            .success()
    {
        return Err(app_error!("branch.error.invalidName"));
    }
    Ok(())
}

/// Splits `<remote>/<branch>` by the configured remotes, longest name first, since a remote
/// name may contain "/" too.
pub(crate) fn split_remote_branch(root: &Path, name: &str) -> Result<(String, String), String> {
    let output = git(root, &["remote"])?;
    let remotes = String::from_utf8_lossy(&output.stdout);
    let mut remotes: Vec<&str> = remotes.lines().collect();
    remotes.sort_by_key(|remote| std::cmp::Reverse(remote.len()));
    remotes
        .iter()
        .find_map(|remote| {
            name.strip_prefix(remote)
                .and_then(|rest| rest.strip_prefix('/'))
                .filter(|branch| !branch.is_empty())
                .map(|branch| ((*remote).to_owned(), branch.to_owned()))
        })
        .or_else(|| name.split_once('/').map(|(remote, branch)| (remote.to_owned(), branch.to_owned())))
        .ok_or_else(|| app_error!("branch.error.invalidRemoteReference"))
}

enum LocalBranch {
    Existing(String),
    New(String),
}

/// The local branch a remote branch checks out as. A local branch of the same name is reused when
/// it tracks that remote branch or nothing; one tracking another remote is left alone, and the
/// remote branch gets its own `<remote>-<branch>` name instead, as `upstream/master` next to an
/// `origin` master.
fn local_for_remote(root: &Path, remote: &str, branch: &str) -> Result<LocalBranch, String> {
    let config = |key: String| -> Result<Option<String>, String> {
        let output = git(root, &["config", "--get", &key])?;
        Ok(output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned()))
    };
    let merge = format!("refs/heads/{branch}");
    let prefixed = format!("{remote}-{branch}");
    let candidates = [branch.to_owned(), prefixed.clone()]
        .into_iter()
        .chain((2..100).map(|index| format!("{prefixed}-{index}")));
    for (index, local) in candidates.enumerate() {
        valid_name(root, &local)?;
        let exists = git(root, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{local}")])?
            .status
            .success();
        if !exists {
            return Ok(LocalBranch::New(local));
        }
        let tracked = config(format!("branch.{local}.remote"))?;
        let tracks_this = tracked.as_deref() == Some(remote)
            && config(format!("branch.{local}.merge"))?.as_deref() == Some(merge.as_str());
        // Only the plain name may be reused without tracking: a prefixed one was made for a remote branch.
        if tracks_this || (index == 0 && tracked.is_none()) {
            return Ok(LocalBranch::Existing(local));
        }
    }
    Err(app_error!("branch.error.invalidName"))
}

pub fn update_branch(
    path: &Path,
    action: &str,
    kind: &str,
    name: &str,
    new_name: &str,
) -> Result<Repository, String> {
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("files.disabled.bareRepository"));
    }
    let root = Path::new(&repository.path);
    ensure_idle(root)?;
    let reference = match kind {
        "local" | "remote" | "tag" => {
            let prefix = match kind {
                "local" => "heads",
                "remote" => "remotes",
                _ => "tags",
            };
            let reference = format!("refs/{prefix}/{name}");
            if !git(root, &["check-ref-format", &reference])?
                .status
                .success()
                || !git(root, &["show-ref", "--verify", "--quiet", &reference])?
                    .status
                    .success()
            {
                return Err(app_error!("branch.error.referenceMissing"));
            }
            reference
        }
        "commit"
            if (name.len() == 40 || name.len() == 64)
                && name.bytes().all(|c| c.is_ascii_hexdigit()) =>
        {
            name.into()
        }
        "head" if name == "HEAD" => "HEAD".into(),
        _ => return Err(app_error!("branch.error.invalidReference")),
    };
    match action {
        "create" => {
            valid_name(root, new_name)?;
            checkout(
                root,
                &[
                    "checkout",
                    "--no-overwrite-ignore",
                    "-b",
                    new_name,
                    &reference,
                    "--",
                ],
            )?;
        }
        "rename" if kind == "local" => {
            valid_name(root, name)?;
            valid_name(root, new_name)?;
            run(root, &["branch", "-m", "--", name, new_name])?;
        }
        "checkout" if kind == "local" => {
            valid_name(root, name)?;
            checkout(
                root,
                &[
                    "checkout",
                    "--no-guess",
                    "--no-overwrite-ignore",
                    name,
                    "--",
                ],
            )?;
        }
        "checkout" if kind == "remote" && !name.ends_with("/HEAD") => {
            let (remote, branch) = split_remote_branch(root, name)?;
            match local_for_remote(root, &remote, &branch)? {
                LocalBranch::Existing(local) => checkout(
                    root,
                    &["checkout", "--no-guess", "--no-overwrite-ignore", &local, "--"],
                )?,
                LocalBranch::New(local) => checkout(
                    root,
                    &[
                        "checkout",
                        "--no-overwrite-ignore",
                        "--track",
                        "-b",
                        &local,
                        &reference,
                        "--",
                    ],
                )?,
            }
        }
        "checkout" if kind == "tag" || kind == "commit" => {
            checkout(
                root,
                &[
                    "checkout",
                    "--no-overwrite-ignore",
                    "--detach",
                    &reference,
                    "--",
                ],
            )?;
        }
        "tag" if kind == "commit" => {
            if new_name.is_empty()
                || new_name.starts_with('-')
                || !git(root, &["check-ref-format", &format!("refs/tags/{new_name}")])?
                    .status
                    .success()
            {
                return Err(app_error!("tag.error.invalidName"));
            }
            run(root, &["tag", new_name, &reference])?;
        }
        "reset" if kind == "commit" && matches!(new_name, "soft" | "mixed" | "hard") => {
            run(root, &["reset", &format!("--{new_name}"), &reference, "--"])?;
        }
        "undo-commit" if kind == "commit" => {
            let head = git(root, &["rev-parse", "HEAD"])?;
            if String::from_utf8_lossy(&head.stdout).trim() != name {
                return Err(app_error!("branch.error.commitNotLatest"));
            }
            run(root, &["reset", "--soft", "HEAD~1", "--"])?;
        }
        _ => return Err(app_error!("branch.error.invalidOperation")),
    }
    inspect_repository(root)
}

/// Another worktree of the same repository that has a branch checked out, which Git refuses to check out twice.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchWorktree {
    pub path: String,
    pub head: String,
    /// Its directory is gone, so `git worktree prune` can drop the stale entry.
    pub prunable: bool,
    pub locked: bool,
}

fn same_path(a: &Path, b: &Path) -> bool {
    let resolve = |path: &Path| std::fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path));
    resolve(a) == resolve(b)
}

pub fn branch_worktree(path: &Path, name: &str) -> Result<Option<BranchWorktree>, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    valid_name(root, name)?;
    let output = git(root, &["worktree", "list", "--porcelain"])?;
    if !output.status.success() {
        return Err(app_error!("branch.error.operationFailed", detail = String::from_utf8_lossy(&output.stderr).trim()));
    }
    let branch = format!("refs/heads/{name}");
    let text = String::from_utf8_lossy(&output.stdout);
    for entry in text.split("\n\n") {
        let mut found = BranchWorktree {
            path: String::new(),
            head: String::new(),
            prunable: false,
            locked: false,
        };
        let mut holds = false;
        for line in entry.lines() {
            let (key, value) = line.split_once(' ').unwrap_or((line, ""));
            match key {
                "worktree" => found.path = value.into(),
                "HEAD" => found.head = value.into(),
                "branch" => holds = value == branch,
                "prunable" => found.prunable = true,
                "locked" => found.locked = true,
                _ => {}
            }
        }
        if holds && !found.path.is_empty() && !same_path(Path::new(&found.path), root) {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

/// Drops the entries of worktrees whose directory no longer exists; live worktrees stay untouched.
pub fn prune_worktrees(path: &Path) -> Result<(), String> {
    let repository = inspect_repository(path)?;
    run(Path::new(&repository.path), &["worktree", "prune"])
}

/// Elimina branch locali (`local:nome`) e remoti (`remote:remote/nome`) in un’unica operazione.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetPreview {
    pub from: Option<String>,
    pub to: String,
    /// Commits the branch no longer points to after the reset.
    pub leaving: usize,
    /// Commits the branch gains when the target is ahead of it.
    pub arriving: usize,
}

/// Where a reset moves the current branch, for the confirmation's summary line.
pub fn preview_reset(path: &Path, target: &str) -> Result<ResetPreview, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let resolve = |rev: &str| -> Result<Option<String>, String> {
        let output = git(root, &["rev-parse", "--verify", "--quiet", "--short", &format!("{rev}^{{commit}}")])?;
        Ok(output.status.success().then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned()))
    };
    if target.starts_with('-') {
        return Err(app_error!("branch.error.invalidReference"));
    }
    let to = resolve(target)?.ok_or_else(|| app_error!("branch.error.referenceMissing"))?;
    let from = resolve("HEAD")?;
    let count = |range: String| -> Result<usize, String> {
        let output = git(root, &["rev-list", "--count", &range])?;
        Ok(String::from_utf8_lossy(&output.stdout).trim().parse().unwrap_or(0))
    };
    let (leaving, arriving) = if from.is_some() { (count(format!("{target}..HEAD"))?, count(format!("HEAD..{target}"))?) } else { (0, 0) };
    Ok(ResetPreview { from, to, leaving, arriving })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchLoss {
    pub name: String,
    /// Merged into the current branch, so a plain delete is allowed.
    pub merged: bool,
    /// Commits no other branch, remote-tracking branch, tag or HEAD reaches.
    pub only_here: usize,
    pub commits: Vec<LostCommit>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LostCommit {
    pub short_sha: String,
    pub subject: String,
}

const LISTED_LOST_COMMITS: usize = 5;

/// What deleting each local branch would lose, so the dialog can say it before the click.
pub fn preview_branch_deletion(path: &Path, branches: &[String]) -> Result<Vec<BranchLoss>, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let mut losses = Vec::new();
    for name in branches.iter().filter_map(|entry| entry.strip_prefix("local:")) {
        let reference = format!("refs/heads/{name}");
        if name.starts_with('-') || !git(root, &["show-ref", "--verify", "--quiet", &reference])?.status.success() {
            return Err(app_error!("branch.error.referenceMissing"));
        }
        let merged = git(root, &["merge-base", "--is-ancestor", &reference, "HEAD"])?.status.success();
        let output = git(root, &[
            "log",
            "--format=%h%x1f%s",
            &reference,
            "--not",
            // --branches matches short names, so the exclusion is too.
            &format!("--exclude={name}"),
            "--branches",
            "--remotes",
            "--tags",
            "HEAD",
        ])?;
        if !output.status.success() {
            return Err(app_error!("branch.error.operationFailed", detail = String::from_utf8_lossy(&output.stderr).trim()));
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let lines: Vec<_> = text.lines().collect();
        let commits = lines
            .iter()
            .take(LISTED_LOST_COMMITS)
            .filter_map(|line| line.split_once('\u{1f}'))
            .map(|(short_sha, subject)| LostCommit { short_sha: short_sha.to_owned(), subject: subject.to_owned() })
            .collect();
        losses.push(BranchLoss { name: name.to_owned(), merged, only_here: lines.len(), commits });
    }
    Ok(losses)
}

pub fn delete_branches(
    path: &Path,
    branches: &[String],
    force: bool,
    confirmed: bool,
) -> Result<Repository, String> {
    if !confirmed {
        return Err(app_error!("branch.error.confirmDeletion"));
    }
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("files.disabled.bareRepository"));
    }
    let root = Path::new(&repository.path);
    ensure_idle(root)?;
    let remotes = String::from_utf8_lossy(&git(root, &["remote"])?.stdout).into_owned();
    let mut locals = Vec::new();
    let mut remote_branches: Vec<(&str, &str)> = Vec::new();
    for entry in branches {
        let (kind, name) = entry.split_once(':').ok_or_else(|| app_error!("branch.error.invalidReference"))?;
        let prefix = match kind {
            "local" => "heads",
            "remote" => "remotes",
            _ => return Err(app_error!("branch.error.onlyBranchesDeletable")),
        };
        let reference = format!("refs/{prefix}/{name}");
        if name.starts_with('-')
            || !git(root, &["check-ref-format", &reference])?
                .status
                .success()
            || !git(root, &["show-ref", "--verify", "--quiet", &reference])?
                .status
                .success()
        {
            return Err(app_error!("branch.error.referenceMissing"));
        }
        if kind == "local" {
            if repository.branch.as_deref() == Some(name) {
                return Err(app_error!("branch.error.cannotDeleteCurrent", name = name));
            }
            locals.push(name);
            continue;
        }
        let remote = remotes
            .lines()
            .filter(|remote| {
                name.len() > remote.len() + 1 && name.starts_with(&format!("{remote}/"))
            })
            .max_by_key(|remote| remote.len())
            .ok_or_else(|| app_error!("branch.error.noRemoteFor", name = name))?;
        let branch = &name[remote.len() + 1..];
        if branch == "HEAD" || branch.starts_with('-') {
            return Err(app_error!("branch.error.invalidRemoteReference"));
        }
        remote_branches.push((remote, branch));
    }
    if !force {
        let mut unmerged = Vec::new();
        for name in &locals {
            let tip = format!("refs/heads/{name}");
            if !git(root, &["merge-base", "--is-ancestor", &tip, "HEAD"])?
                .status
                .success()
            {
                unmerged.push(*name);
            }
        }
        if !unmerged.is_empty() {
            return Err(app_error!("branch.error.unmerged", names = unmerged.join(", ")));
        }
    }
    if !locals.is_empty() {
        // The merge has already been checked against HEAD: -D skips git's upstream check.
        let mut args = vec!["branch", "-D", "--"];
        args.extend(&locals);
        run(root, &args)?;
    }
    let mut failures = Vec::new();
    for remote in remote_branches
        .iter()
        .map(|(remote, _)| *remote)
        .collect::<std::collections::BTreeSet<_>>()
    {
        let mut command = crate::repository::git_command(root);
        command.args(["push", "--porcelain", "--delete", remote]);
        command.args(
            remote_branches
                .iter()
                .filter(|(r, _)| *r == remote)
                .map(|(_, branch)| *branch),
        );
        let output = crate::credentials::output(root, crate::push::non_interactive(root, &mut command)?)
            .map_err(|error| app_error!("branch.error.pushRunFailed", error = error))?;
        if !output.status.success() {
            let mut details = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            let urls = git(root, &["remote", "get-url", "--push", "--all", remote])?;
            for url in String::from_utf8_lossy(&urls.stdout).lines() {
                details = details.replace(url, remote);
            }
            failures.push(format!("{remote}: {details}"));
        }
    }
    if !failures.is_empty() {
        return Err(app_error!("branch.error.remoteDeletionFailed", details = failures.join("\n")));
    }
    inspect_repository(root)
}

/// Renames a remote with `git remote rename`, which also moves its remote-tracking branches
/// and the upstream settings of the local branches that follow it.
pub fn rename_remote(path: &Path, name: &str, new_name: &str) -> Result<Repository, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let remotes = String::from_utf8_lossy(&git(root, &["remote"])?.stdout).into_owned();
    let remotes: Vec<&str> = remotes.lines().collect();
    if !remotes.contains(&name) {
        return Err(app_error!("remote.error.missing"));
    }
    if remotes.contains(&new_name) {
        return Err(app_error!("remote.error.nameTaken", name = new_name));
    }
    // Same rule Git applies to remote names: they must form a valid `refs/remotes/<name>/…`.
    if new_name.is_empty()
        || new_name.starts_with('-')
        || !git(root, &["check-ref-format", &format!("refs/remotes/{new_name}/HEAD")])?
            .status
            .success()
    {
        return Err(app_error!("remote.error.invalidName"));
    }
    let output = git(root, &["remote", "rename", "--", name, new_name])?;
    if !output.status.success() {
        return Err(app_error!("remote.error.renameFailed", detail = String::from_utf8_lossy(&output.stderr).trim()));
    }
    inspect_repository(root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    #[test]
    fn creates_branch_at_clicked_historical_commit_instead_of_current_head() {
        let f = Fixture::new("branch-here");
        f.write("file", "historical");
        let historical = f.commit("historical");
        f.write("file", "current");
        let current = f.commit("current");
        let created =
            update_branch(&f.0, "create", "commit", &historical, "from-historical").unwrap();
        assert_eq!(created.head.as_deref(), Some(historical.as_str()));
        assert_eq!(created.branch.as_deref(), Some("from-historical"));
        assert_eq!(f.run(&["rev-parse", "main"]), current);
        assert_eq!(
            std::fs::read_to_string(f.0.join("file")).unwrap(),
            "historical"
        );
    }

    #[test]
    fn create_rename_checkout_tags_commits_and_remote_tracking() {
        let f = Fixture::new("branches");
        let head = f.commit("first");
        assert_eq!(
            update_branch(&f.0, "create", "head", "HEAD", "feature/è")
                .unwrap()
                .branch
                .as_deref(),
            Some("feature/è")
        );
        assert_eq!(
            update_branch(&f.0, "rename", "local", "feature/è", "renamed")
                .unwrap()
                .branch
                .as_deref(),
            Some("renamed")
        );
        assert_eq!(
            update_branch(&f.0, "checkout", "local", "main", "")
                .unwrap()
                .branch
                .as_deref(),
            Some("main")
        );
        f.run(&["tag", "-a", "v1", "-m", "Version"]);
        assert!(
            update_branch(&f.0, "checkout", "tag", "v1", "")
                .unwrap()
                .branch
                .is_none()
        );
        assert_eq!(
            update_branch(&f.0, "checkout", "commit", &head, "")
                .unwrap()
                .head
                .as_deref(),
            Some(head.as_str())
        );
        f.run(&["config", "remote.origin.url", "."]);
        f.run(&[
            "config",
            "remote.origin.fetch",
            "+refs/heads/*:refs/remotes/origin/*",
        ]);
        f.run(&["update-ref", "refs/remotes/origin/remote-feature", &head]);
        assert_eq!(
            update_branch(&f.0, "checkout", "remote", "origin/remote-feature", "")
                .unwrap()
                .branch
                .as_deref(),
            Some("remote-feature")
        );
        assert_eq!(
            f.run(&["rev-parse", "--abbrev-ref", "@{upstream}"]),
            "origin/remote-feature"
        );
    }

    #[test]
    fn checks_out_a_remote_branch_whose_name_is_taken_by_another_remote() {
        let f = Fixture::new("branches-same-name-remotes");
        let head = f.commit("one");
        for remote in ["origin", "upstream", "team/fork"] {
            f.run(&["config", &format!("remote.{remote}.url"), "."]);
            f.run(&["config", &format!("remote.{remote}.fetch"), &format!("+refs/heads/*:refs/remotes/{remote}/*")]);
            f.run(&["update-ref", &format!("refs/remotes/{remote}/master"), &head]);
        }
        f.run(&["branch", "--quiet", "-M", "master"]);
        f.run(&["branch", "--quiet", "--set-upstream-to", "origin/master"]);
        f.run(&["switch", "--quiet", "--detach"]);
        let checkout = |name: &str| update_branch(&f.0, "checkout", "remote", name, "").unwrap().branch.unwrap();
        let upstream = |local: &str| f.run(&["rev-parse", "--abbrev-ref", &format!("{local}@{{upstream}}")]);

        // master already tracks origin/master: switch to it.
        assert_eq!(checkout("origin/master"), "master");
        // upstream/master gets its own branch, and checking it out again reuses it.
        assert_eq!(checkout("upstream/master"), "upstream-master");
        assert_eq!(upstream("upstream-master"), "upstream/master");
        assert_eq!(checkout("upstream/master"), "upstream-master");
        // A remote name with "/" keeps the whole branch name.
        assert_eq!(checkout("team/fork/master"), "team/fork-master");
        assert_eq!(upstream("team/fork-master"), "team/fork/master");
        assert_eq!(upstream("master"), "origin/master");
    }

    #[test]
    fn tags_resets_and_undoes_the_last_commit() {
        let f = Fixture::new("branches-tag-reset");
        f.write("file", "one");
        let first = f.commit("first");
        f.write("file", "two");
        let second = f.commit("second");
        update_branch(&f.0, "tag", "commit", &first, "v1").unwrap();
        assert_eq!(f.run(&["rev-parse", "v1^{commit}"]), first);
        assert!(update_branch(&f.0, "tag", "commit", &first, "v1").is_err());
        assert!(update_branch(&f.0, "tag", "commit", &first, "-bad").is_err());
        assert!(update_branch(&f.0, "undo-commit", "commit", &first, "").is_err());
        let undone = update_branch(&f.0, "undo-commit", "commit", &second, "").unwrap();
        assert_eq!(undone.head.as_deref(), Some(first.as_str()));
        assert_eq!(f.run(&["diff", "--cached", "--name-only"]), "file");
        f.run(&["commit", "-qm", "again"]);
        assert!(update_branch(&f.0, "reset", "commit", &first, "keep").is_err());
        let reset = update_branch(&f.0, "reset", "commit", &first, "hard").unwrap();
        assert_eq!(reset.head.as_deref(), Some(first.as_str()));
        assert_eq!(std::fs::read_to_string(f.0.join("file")).unwrap(), "one");
    }

    #[test]
    fn rejects_invalid_names_collisions_dirty_checkout_and_operations() {
        let f = Fixture::new("branches-safe");
        f.write("file", "base");
        f.commit("base");
        update_branch(&f.0, "create", "head", "HEAD", "feature").unwrap();
        f.write("file", "feature");
        f.commit("change");
        update_branch(&f.0, "checkout", "local", "main", "").unwrap();
        f.write("file", "keep me");
        assert!(update_branch(&f.0, "checkout", "local", "feature", "").is_err());
        assert_eq!(
            std::fs::read_to_string(f.0.join("file")).unwrap(),
            "keep me"
        );
        for name in ["--force", "bad..name", "@{-1}", "HEAD", ""] {
            assert!(update_branch(&f.0, "create", "head", "HEAD", name).is_err());
        }
        assert!(update_branch(&f.0, "rename", "local", "main", "feature").is_err());
        assert!(update_branch(&f.0, "checkout", "commit", "--force", "").is_err());
        f.write(".git/MERGE_HEAD", "pending");
        assert!(update_branch(&f.0, "checkout", "local", "main", "").is_err());
    }

    #[test]
    fn renames_remote_and_rejects_invalid_or_taken_names() {
        let f = Fixture::new("branches-remote-rename");
        f.commit("base");
        let remote = f.0.join("remote.git");
        f.run(&["init", "-q", "--bare", remote.to_str().unwrap()]);
        f.run(&["remote", "add", "origin", remote.to_str().unwrap()]);
        f.run(&["remote", "add", "backup", remote.to_str().unwrap()]);
        f.run(&["push", "-q", "-u", "origin", "main"]);
        assert!(rename_remote(&f.0, "missing", "other").is_err());
        assert!(rename_remote(&f.0, "origin", "backup").is_err());
        assert!(rename_remote(&f.0, "origin", "bad name").is_err());
        assert!(rename_remote(&f.0, "origin", "-x").is_err());
        rename_remote(&f.0, "origin", "upstream").unwrap();
        let remotes = String::from_utf8_lossy(&git(&f.0, &["remote"]).unwrap().stdout).into_owned();
        assert_eq!(remotes.lines().collect::<Vec<_>>(), vec!["backup", "upstream"]);
        let tracking = git(&f.0, &["config", "branch.main.remote"]).unwrap();
        assert_eq!(String::from_utf8_lossy(&tracking.stdout).trim(), "upstream");
        assert!(
            git(&f.0, &["show-ref", "--verify", "--quiet", "refs/remotes/upstream/main"])
                .unwrap()
                .status
                .success()
        );
    }

    #[test]
    fn deletes_local_and_remote_branches_and_protects_current_and_unmerged() {
        let f = Fixture::new("branches-delete");
        f.commit("base");
        for name in ["merged", "other", "gone"] {
            f.run(&["branch", name]);
        }
        f.run(&["checkout", "-q", "-b", "unmerged"]);
        f.commit("extra");
        f.run(&["checkout", "-q", "main"]);
        // Local bare remote, created after the commits so that `add --all` does not include it.
        let remote = f.0.join("remote.git");
        f.run(&["init", "-q", "--bare", remote.to_str().unwrap()]);
        f.run(&["remote", "add", "origin", remote.to_str().unwrap()]);
        f.run(&["push", "-q", "origin", "main", "other", "gone"]);
        f.run(&["fetch", "-q", "origin"]);
        let all = |names: &[&str]| {
            names
                .iter()
                .map(|name| name.to_string())
                .collect::<Vec<_>>()
        };
        let base = f.run(&["rev-parse", "HEAD"]);
        let preview = preview_reset(&f.0, &base).unwrap();
        assert_eq!((preview.leaving, preview.arriving), (0, 0));
        let preview = preview_reset(&f.0, "unmerged").unwrap();
        assert_eq!((preview.leaving, preview.arriving), (0, 1));
        let losses = preview_branch_deletion(&f.0, &all(&["local:merged", "local:unmerged", "local:other"])).unwrap();
        assert_eq!(losses.iter().map(|l| (l.name.as_str(), l.merged, l.only_here)).collect::<Vec<_>>(),
            [("merged", true, 0), ("unmerged", false, 1), ("other", true, 0)]);
        assert_eq!(losses[1].commits[0].subject, "extra");
        assert!(delete_branches(&f.0, &all(&["local:merged"]), false, false).is_err());
        assert!(delete_branches(&f.0, &all(&["local:main"]), true, true).is_err());
        assert!(delete_branches(&f.0, &all(&["remote:origin/HEAD"]), true, true).is_err());
        assert!(delete_branches(&f.0, &all(&["tag:merged"]), true, true).is_err());
        let error = delete_branches(&f.0, &all(&["local:merged", "local:unmerged"]), false, true)
            .unwrap_err();
        assert_eq!(error, app_error!("branch.error.unmerged", names = "unmerged"));
        assert!(!f.run(&["branch", "--list", "merged"]).is_empty());
        delete_branches(
            &f.0,
            &all(&[
                "local:merged",
                "local:unmerged",
                "remote:origin/other",
                "remote:origin/gone",
            ]),
            true,
            true,
        )
        .unwrap();
        assert_eq!(
            f.run(&["branch", "--format=%(refname:short)"]),
            "gone\nmain\nother"
        );
        // Recent Git versions also create origin/HEAD when fetching the remote.
        assert_eq!(
            f.run(&["branch", "-r", "--format=%(refname)"])
                .lines()
                .filter(|reference| *reference != "refs/remotes/origin/HEAD")
                .collect::<Vec<_>>(),
            vec!["refs/remotes/origin/main"]
        );
        assert_eq!(
            git(&remote, &["branch", "--format=%(refname:short)"])
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
                .unwrap(),
            "main"
        );
    }

    #[test]
    fn reports_local_changes_that_block_checkout() {
        let f = Fixture::new("branch-blocked");
        f.write("file", "main");
        f.commit("first");
        f.run(&["checkout", "-q", "-b", "other"]);
        f.write("file", "other");
        f.write("extra", "tracked");
        f.commit("other");
        f.run(&["checkout", "-q", "main"]);
        f.write("file", "edited");
        let error = update_branch(&f.0, "checkout", "local", "other", "").unwrap_err();
        assert!(
            error.contains("branch.error.localChanges"),
            "{error}"
        );
        // An untracked file that the target branch tracks blocks it the same way.
        f.write("file", "main");
        f.write("extra", "untracked");
        let error = update_branch(&f.0, "checkout", "local", "other", "").unwrap_err();
        assert!(
            error.contains("branch.error.localChanges"),
            "{error}"
        );
        assert!(
            !update_branch(&f.0, "checkout", "local", "missing", "")
                .unwrap_err()
                .contains("branch.error.localChanges")
        );
    }

    #[test]
    fn finds_the_worktree_holding_a_branch_and_prunes_stale_ones() {
        let f = Fixture::new("branch-worktree");
        let head = f.commit("first");
        f.run(&["branch", "held"]);
        assert_eq!(branch_worktree(&f.0, "held").unwrap(), None);
        assert_eq!(branch_worktree(&f.0, "main").unwrap(), None);
        let linked = f.0.with_extension("linked");
        f.run(&["worktree", "add", linked.to_str().unwrap(), "held"]);
        let found = branch_worktree(&f.0, "held").unwrap().unwrap();
        assert!(same_path(Path::new(&found.path), &linked));
        assert_eq!(found.head, head);
        assert!(!found.prunable);
        assert!(update_branch(&f.0, "checkout", "local", "held", "").is_err());
        // From the linked worktree, main is the branch held elsewhere.
        assert!(same_path(
            Path::new(&branch_worktree(&linked, "main").unwrap().unwrap().path),
            &f.0
        ));
        std::fs::remove_dir_all(&linked).unwrap();
        assert!(branch_worktree(&f.0, "held").unwrap().unwrap().prunable);
        prune_worktrees(&f.0).unwrap();
        assert_eq!(branch_worktree(&f.0, "held").unwrap(), None);
        assert_eq!(
            update_branch(&f.0, "checkout", "local", "held", "")
                .unwrap()
                .branch
                .as_deref(),
            Some("held")
        );
    }
}
