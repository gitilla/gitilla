use crate::repository::{Repository, git, git_command, inspect_repository};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub name: String,
    pub fetch_url: String,
    /// Only set when pushes go to another URL than fetches.
    pub push_url: Option<String>,
}

fn read(root: &Path, args: &[&str]) -> Result<String, String> {
    let output = git(root, args)?;
    if !output.status.success() {
        return Err(app_error!("remote.error.failed", detail = String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Runs a change to the remotes so it shows in the activity log.
fn change(root: &Path, args: &[&str]) -> Result<(), String> {
    let output = crate::activity::output(root, git_command(root).args(args))
        .map_err(|e| app_error!("remote.error.failed", detail = e))?;
    if !output.status.success() {
        return Err(app_error!("remote.error.failed", detail = String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(())
}

fn names(root: &Path) -> Result<Vec<String>, String> {
    Ok(read(root, &["remote"])?.lines().map(str::to_owned).collect())
}

fn first_url(root: &Path, key: &str) -> Result<Option<String>, String> {
    let output = git(root, &["config", "--get-all", key])?;
    Ok(String::from_utf8_lossy(&output.stdout).lines().next().map(str::to_owned))
}

pub fn list_remotes(path: &Path) -> Result<Vec<RemoteInfo>, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    names(root)?
        .into_iter()
        .map(|name| {
            let fetch_url = first_url(root, &format!("remote.{name}.url"))?.unwrap_or_default();
            let push_url = first_url(root, &format!("remote.{name}.pushurl"))?.filter(|url| *url != fetch_url);
            Ok(RemoteInfo { name, fetch_url, push_url })
        })
        .collect()
}

/// Same rule Git applies to remote names: they must form a valid `refs/remotes/<name>/…`.
pub(crate) fn valid_remote_name(root: &Path, name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('-')
        || !git(root, &["check-ref-format", &format!("refs/remotes/{name}/HEAD")])?
            .status
            .success()
    {
        return Err(app_error!("remote.error.invalidName"));
    }
    Ok(())
}

/// A URL that Git could read as an option, or that carries line breaks into the config, is refused.
fn valid_url(url: &str) -> Result<(), String> {
    if url.is_empty() || url.starts_with('-') || url.chars().any(char::is_control) {
        return Err(app_error!("remote.error.invalidUrl"));
    }
    Ok(())
}

fn set_push_url(root: &Path, name: &str, fetch_url: &str, push_url: Option<&str>) -> Result<(), String> {
    let key = format!("remote.{name}.pushurl");
    match push_url.map(str::trim).filter(|url| !url.is_empty() && *url != fetch_url) {
        Some(url) => {
            valid_url(url)?;
            change(root, &["config", "--replace-all", &key, url])
        }
        None => {
            // Exit code 5 only means there was nothing to unset.
            let output = git(root, &["config", "--unset-all", &key])?;
            match output.status.code() {
                Some(0) | Some(5) => Ok(()),
                _ => Err(app_error!("remote.error.failed", detail = String::from_utf8_lossy(&output.stderr).trim())),
            }
        }
    }
}

pub fn add_remote(path: &Path, name: &str, fetch_url: &str, push_url: Option<&str>) -> Result<Repository, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let (name, fetch_url) = (name.trim(), fetch_url.trim());
    valid_remote_name(root, name)?;
    valid_url(fetch_url)?;
    if names(root)?.iter().any(|remote| remote == name) {
        return Err(app_error!("remote.error.nameTaken", name = name));
    }
    change(root, &["remote", "add", "--", name, fetch_url])?;
    set_push_url(root, name, fetch_url, push_url)?;
    inspect_repository(root)
}

/// Renames a remote and changes its URLs in one step; an empty push URL means "same as fetch".
pub fn edit_remote(
    path: &Path,
    name: &str,
    new_name: &str,
    fetch_url: &str,
    push_url: Option<&str>,
) -> Result<Repository, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let (new_name, fetch_url) = (new_name.trim(), fetch_url.trim());
    valid_url(fetch_url)?;
    if !names(root)?.iter().any(|remote| remote == name) {
        return Err(app_error!("remote.error.missing"));
    }
    if new_name != name {
        crate::branches::rename_remote(root, name, new_name)?;
    }
    if first_url(root, &format!("remote.{new_name}.url"))?.as_deref() != Some(fetch_url) {
        change(root, &["remote", "set-url", "--", new_name, fetch_url])?;
    }
    set_push_url(root, new_name, fetch_url, push_url)?;
    inspect_repository(root)
}

/// Removes a remote with its remote-tracking branches; local branches that tracked it stay.
pub fn remove_remote(path: &Path, name: &str) -> Result<Repository, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    if !names(root)?.iter().any(|remote| remote == name) {
        return Err(app_error!("remote.error.missing"));
    }
    change(root, &["remote", "remove", "--", name])?;
    inspect_repository(root)
}

/// Makes a local branch track a remote-tracking branch, or nothing when `upstream` is `None`.
pub fn set_upstream(path: &Path, branch: &str, upstream: Option<&str>) -> Result<Repository, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    if branch.starts_with('-')
        || !git(root, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{branch}")])?
            .status
            .success()
    {
        return Err(app_error!("branch.error.referenceMissing"));
    }
    match upstream {
        Some(upstream) => {
            crate::branches::split_remote_branch(root, upstream)?;
            let reference = format!("refs/remotes/{upstream}");
            if !git(root, &["check-ref-format", &reference])?.status.success()
                || !git(root, &["show-ref", "--verify", "--quiet", &reference])?.status.success()
            {
                return Err(app_error!("branch.error.referenceMissing"));
            }
            change(root, &["branch", "--quiet", &format!("--set-upstream-to={reference}"), "--", branch])?;
        }
        None => {
            // A branch that tracks nothing has nothing to unset.
            if git(root, &["config", "--get", &format!("branch.{branch}.merge")])?.status.success() {
                change(root, &["branch", "--quiet", "--unset-upstream", "--", branch])?;
            }
        }
    }
    inspect_repository(root)
}

/// Publishes every local branch and tag on a remote, as for a new empty repository. Branches that
/// track nothing yet start tracking their copy there; the others keep their upstream.
pub fn push_local_refs(path: &Path, remote: &str, skip_hooks: bool) -> Result<(), String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    if !names(root)?.iter().any(|name| name == remote) {
        return Err(app_error!("remote.error.missing"));
    }
    let untracked: Vec<String> = read(root, &["for-each-ref", "--format=%(refname:short)%00%(upstream)", "refs/heads"])?
        .lines()
        .filter_map(|line| line.split_once('\0'))
        .filter(|(_, upstream)| upstream.is_empty())
        .map(|(branch, _)| branch.to_owned())
        .collect();
    let urls = read(root, &["remote", "get-url", "--push", "--all", remote])?;
    let mut command = git_command(root);
    command.args(["-c", &format!("remote.{remote}.mirror=false"), "push", "--porcelain", "--recurse-submodules=no"]);
    if skip_hooks {
        command.arg("--no-verify");
    }
    command.args(["--", remote, "refs/heads/*:refs/heads/*", "refs/tags/*:refs/tags/*"]);
    let output = crate::credentials::output(root, crate::push::non_interactive(root, &mut command)?)
        .map_err(|error| app_error!("branch.error.pushRunFailed", error = error))?;
    if !output.status.success() {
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
    for branch in untracked {
        // A failure here leaves the branch pushed but untracked, which the push button can still fix.
        let _ = git(root, &["branch", "--quiet", &format!("--set-upstream-to={remote}/{branch}"), "--", &branch]);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    #[test]
    fn adds_edits_and_removes_remotes_with_separate_push_urls() {
        let f = Fixture::new("remotes");
        let head = f.commit("first");
        add_remote(&f.0, "origin", "https://example.invalid/team/app.git", None).unwrap();
        add_remote(&f.0, " fork ", " git@example.invalid:me/app.git ", Some("git@example.invalid:me/app-push.git")).unwrap();
        assert_eq!(
            list_remotes(&f.0).unwrap(),
            vec![
                RemoteInfo { name: "fork".into(), fetch_url: "git@example.invalid:me/app.git".into(), push_url: Some("git@example.invalid:me/app-push.git".into()) },
                RemoteInfo { name: "origin".into(), fetch_url: "https://example.invalid/team/app.git".into(), push_url: None },
            ]
        );
        assert!(add_remote(&f.0, "origin", "https://example.invalid/other.git", None).unwrap_err().contains("remote.error.nameTaken"));
        assert!(add_remote(&f.0, "bad name", "https://example.invalid/x.git", None).unwrap_err().contains("remote.error.invalidName"));
        assert!(add_remote(&f.0, "x", "--upload-pack=touch", None).unwrap_err().contains("remote.error.invalidUrl"));
        assert!(add_remote(&f.0, "y", "https://example.invalid/y.git\n[core]", None).unwrap_err().contains("remote.error.invalidUrl"));

        // Rename, new fetch URL, and the push URL back to "same as fetch".
        f.run(&["update-ref", "refs/remotes/fork/main", &head]);
        edit_remote(&f.0, "fork", "mine", "https://example.invalid/me/app.git", Some("")).unwrap();
        assert_eq!(
            list_remotes(&f.0).unwrap()[0],
            RemoteInfo { name: "mine".into(), fetch_url: "https://example.invalid/me/app.git".into(), push_url: None }
        );
        assert_eq!(f.run(&["rev-parse", "refs/remotes/mine/main"]), head);
        edit_remote(&f.0, "mine", "mine", "https://example.invalid/me/app.git", Some("https://example.invalid/me/push.git")).unwrap();
        assert_eq!(list_remotes(&f.0).unwrap()[0].push_url.as_deref(), Some("https://example.invalid/me/push.git"));
        assert!(edit_remote(&f.0, "mine", "origin", "https://example.invalid/me/app.git", None).unwrap_err().contains("remote.error.nameTaken"));

        // Removing drops the remote-tracking branches but keeps local branches.
        f.run(&["branch", "--track", "local-copy", "mine/main"]);
        remove_remote(&f.0, "mine").unwrap();
        assert_eq!(list_remotes(&f.0).unwrap().len(), 1);
        assert!(!git(&f.0, &["rev-parse", "--verify", "--quiet", "refs/remotes/mine/main"]).unwrap().status.success());
        assert_eq!(f.run(&["rev-parse", "local-copy"]), head);
        assert!(remove_remote(&f.0, "mine").unwrap_err().contains("remote.error.missing"));
    }

    #[test]
    fn sets_changes_and_removes_the_upstream_of_a_branch() {
        let f = Fixture::new("remotes-upstream");
        let head = f.commit("first");
        for remote in ["origin", "team/fork"] {
            add_remote(&f.0, remote, "https://example.invalid/app.git", None).unwrap();
            f.run(&["update-ref", &format!("refs/remotes/{remote}/feature/x"), &head]);
        }
        set_upstream(&f.0, "main", Some("team/fork/feature/x")).unwrap();
        assert_eq!(f.run(&["config", "branch.main.remote"]), "team/fork");
        assert_eq!(f.run(&["config", "branch.main.merge"]), "refs/heads/feature/x");
        set_upstream(&f.0, "main", Some("origin/feature/x")).unwrap();
        assert_eq!(f.run(&["rev-parse", "--abbrev-ref", "main@{upstream}"]), "origin/feature/x");
        assert!(set_upstream(&f.0, "main", Some("origin/missing")).unwrap_err().contains("branch.error.referenceMissing"));
        assert!(set_upstream(&f.0, "missing", Some("origin/feature/x")).unwrap_err().contains("branch.error.referenceMissing"));
        set_upstream(&f.0, "main", None).unwrap();
        set_upstream(&f.0, "main", None).unwrap();
        assert!(!git(&f.0, &["config", "branch.main.merge"]).unwrap().status.success());
    }

    #[test]
    fn pushes_every_branch_and_tag_to_a_new_remote() {
        let f = Fixture::new("remotes-push-all");
        let head = f.commit("first");
        f.run(&["branch", "feature/a"]);
        f.run(&["tag", "-a", "v1", "-m", "One"]);
        let bare = f.0.with_extension("bare");
        f.run(&["init", "--quiet", "--bare", bare.to_str().unwrap()]);
        add_remote(&f.0, "backup", bare.to_str().unwrap(), None).unwrap();
        // main already tracks another remote: it keeps it.
        f.run(&["config", "branch.main.remote", "backup"]);
        f.run(&["config", "branch.main.merge", "refs/heads/elsewhere"]);
        push_local_refs(&f.0, "backup", false).unwrap();
        let remote = |reference: &str| String::from_utf8(git(&bare, &["rev-parse", reference]).unwrap().stdout).unwrap().trim().to_owned();
        assert_eq!(remote("refs/heads/main"), head);
        assert_eq!(remote("refs/heads/feature/a"), head);
        assert_eq!(remote("refs/tags/v1^{commit}"), head);
        assert_eq!(f.run(&["rev-parse", "--abbrev-ref", "feature/a@{upstream}"]), "backup/feature/a");
        assert_eq!(f.run(&["config", "branch.main.merge"]), "refs/heads/elsewhere");
        let _ = std::fs::remove_dir_all(&bare);
    }
}
