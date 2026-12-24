//! Linked worktrees of a repository (`git worktree`), listed with their state and managed from the sidebar.
//! Not to be confused with `worktree.rs`, which reads the changes of the current working directory.
use crate::repository::{canonical, ensure_idle, git, inspect_repository};
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    /// Commit checked out; empty for a bare main repository.
    pub head: String,
    /// Short branch name, `None` when the worktree is on a detached HEAD.
    pub branch: Option<String>,
    /// The repository's own working directory, listed first by Git and never removable.
    pub main: bool,
    /// The worktree this repository tab is showing.
    pub current: bool,
    pub bare: bool,
    /// `Some("")` when locked without a reason.
    pub locked: Option<String>,
    /// Its directory is gone, so `git worktree prune` drops the entry.
    pub prunable: bool,
    /// Number of changed or untracked files, `None` when the directory cannot be read.
    pub changes: Option<usize>,
}

/// `key` names a message that takes Git's stderr as `detail`.
fn failure(output: &std::process::Output, key: &str) -> String {
    crate::app_error::encode(
        key,
        &[("detail", String::from_utf8_lossy(&output.stderr).trim().to_owned())],
    )
}

fn run(path: &Path, args: &[&str], key: &str) -> Result<(), String> {
    let output = git(path, args)?;
    if !output.status.success() {
        return Err(failure(&output, key));
    }
    Ok(())
}

pub(crate) fn same_path(a: &Path, b: &Path) -> bool {
    let resolve = |path: &Path| canonical(path).unwrap_or_else(|_| PathBuf::from(path));
    resolve(a) == resolve(b)
}

/// Parses `git worktree list --porcelain`; the first entry is always the main worktree.
pub(crate) fn parse_worktrees(text: &str) -> Vec<Worktree> {
    let mut worktrees = Vec::new();
    for entry in text.split("\n\n").filter(|entry| !entry.trim().is_empty()) {
        let mut worktree = Worktree::default();
        for line in entry.lines() {
            let (key, value) = line.split_once(' ').unwrap_or((line, ""));
            match key {
                "worktree" => worktree.path = value.into(),
                "HEAD" => worktree.head = value.into(),
                "branch" => {
                    worktree.branch =
                        Some(value.strip_prefix("refs/heads/").unwrap_or(value).into())
                }
                "bare" => worktree.bare = true,
                "locked" => worktree.locked = Some(value.into()),
                "prunable" => worktree.prunable = true,
                _ => {}
            }
        }
        if !worktree.path.is_empty() {
            worktree.main = worktrees.is_empty();
            worktrees.push(worktree);
        }
    }
    worktrees
}

fn count_changes(path: &Path) -> Option<usize> {
    let output = git(path, &["status", "--porcelain", "--untracked-files=normal"]).ok()?;
    output.status.success().then(|| {
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter(|line| !line.is_empty())
            .count()
    })
}

fn list_worktrees_raw(root: &Path) -> Result<Vec<Worktree>, String> {
    let output = git(root, &["worktree", "list", "--porcelain"])?;
    if !output.status.success() {
        return Err(failure(&output, "worktrees.error.listFailed"));
    }
    let mut worktrees = parse_worktrees(&String::from_utf8_lossy(&output.stdout));
    for worktree in &mut worktrees {
        worktree.current = same_path(Path::new(&worktree.path), root);
    }
    Ok(worktrees)
}

pub fn list_worktrees(path: &Path) -> Result<Vec<Worktree>, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let mut worktrees = list_worktrees_raw(root)?;
    let targets: Vec<(usize, PathBuf)> = worktrees
        .iter()
        .enumerate()
        .filter_map(|(index, worktree)| {
            let directory = PathBuf::from(&worktree.path);
            (!worktree.bare && !worktree.prunable && directory.is_dir()).then_some((index, directory))
        })
        .collect();
    if targets.len() <= 1 {
        for (index, directory) in targets {
            worktrees[index].changes = count_changes(&directory);
        }
    } else {
        let counts: Vec<(usize, Option<usize>)> = std::thread::scope(|scope| {
            let handles: Vec<_> = targets
                .into_iter()
                .map(|(index, directory)| {
                    scope.spawn(move || (index, count_changes(&directory)))
                })
                .collect();
            handles
                .into_iter()
                .filter_map(|handle| handle.join().ok())
                .collect()
        });
        for (index, count) in counts {
            worktrees[index].changes = count;
        }
    }
    Ok(worktrees)
}

fn find_worktree_in(worktrees: &[Worktree], path: &str) -> Result<Worktree, String> {
    worktrees
        .iter()
        .find(|worktree| same_path(Path::new(&worktree.path), Path::new(path)))
        .map(|worktree| Worktree {
            path: worktree.path.clone(),
            head: worktree.head.clone(),
            branch: worktree.branch.clone(),
            main: worktree.main,
            current: worktree.current,
            bare: worktree.bare,
            locked: worktree.locked.clone(),
            prunable: worktree.prunable,
            changes: worktree.changes,
        })
        .ok_or_else(|| app_error!("worktrees.error.missing"))
}

#[cfg(test)]
fn find_worktree(root: &Path, path: &str) -> Result<Worktree, String> {
    let worktrees = list_worktrees(root)?;
    find_worktree_in(&worktrees, path)
}

/// A folder name that is valid on every platform: branch separators and characters Windows
/// rejects become dashes.
fn folder_name(name: &str) -> String {
    let folder: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() || c.is_whitespace() => '-',
            c => c,
        })
        .collect();
    let folder = folder.trim_matches(|c| c == '-' || c == '.');
    if folder.is_empty() { "worktree".into() } else { folder.into() }
}

/// Proposes a destination folder for a new worktree according to `preset`:
/// - `sibling-dir` (default): `<parent>/<repository>.worktrees/<name>`
/// - `inside`: `<repository>/.worktrees/<name>`
/// - `flat`: `<parent>/<repository>-<name>`
pub fn suggest_path_with_preset(
    path: &Path,
    name: &str,
    preset: Option<&str>,
) -> Result<String, String> {
    let repository = inspect_repository(path)?;
    let worktrees = list_worktrees_raw(Path::new(&repository.path))?;
    let main = worktrees
        .first()
        .map(|worktree| PathBuf::from(&worktree.path))
        .ok_or_else(|| app_error!("worktrees.error.unreadable"))?;
    let repo_name = main
        .file_name()
        .map(|name| name.to_string_lossy().trim_end_matches(".git").to_owned())
        .unwrap_or_else(|| "repository".into());
    let parent = main.parent().unwrap_or(&main);
    let folder = folder_name(name);
    let (base, stem) = match preset.unwrap_or("sibling-dir") {
        "inside" => (main.join(".worktrees"), folder),
        "flat" => (parent.to_path_buf(), format!("{repo_name}-{folder}")),
        _ => (parent.join(format!("{repo_name}.worktrees")), folder),
    };
    let mut candidate = base.join(&stem);
    let mut index = 2;
    while candidate.exists() {
        candidate = base.join(format!("{stem}-{index}"));
        index += 1;
    }
    Ok(candidate.to_string_lossy().into_owned())
}

#[cfg(test)]
pub fn suggest_path(path: &Path, name: &str) -> Result<String, String> {
    suggest_path_with_preset(path, name, None)
}

/// Normalizes a relative file path to copy from the main worktree, rejecting traversal,
/// absolute paths, and `.git` internals.
fn sanitize_relative_copy_path(raw: &str) -> Option<(String, PathBuf)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let normalized = trimmed.replace('\\', "/");
    let stripped = normalized.trim_start_matches("./").trim_start_matches('/');
    if stripped.is_empty() {
        return None;
    }
    let mut parts = Vec::new();
    let mut rel = PathBuf::new();
    for component in Path::new(stripped).components() {
        match component {
            Component::Normal(part) => {
                let text = part.to_str()?;
                if text.is_empty() || text == ".git" {
                    return None;
                }
                if parts.is_empty() && text.eq_ignore_ascii_case(".git") {
                    return None;
                }
                parts.push(text.to_owned());
                rel.push(text);
            }
            _ => return None,
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some((parts.join("/"), rel))
}

/// Lists which requested relative files exist as safe regular files in the main worktree.
pub fn find_copy_candidates(path: &Path, patterns: &[String]) -> Result<Vec<String>, String> {
    let repository = inspect_repository(path)?;
    let worktrees = list_worktrees_raw(Path::new(&repository.path))?;
    let main = worktrees
        .first()
        .filter(|worktree| !worktree.bare)
        .map(|worktree| PathBuf::from(&worktree.path))
        .ok_or_else(|| app_error!("worktrees.error.unreadable"))?;
    let main_canon = canonical(&main).unwrap_or(main);
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for raw in patterns {
        let Some((display, rel)) = sanitize_relative_copy_path(raw) else {
            continue;
        };
        if !seen.insert(display.clone()) {
            continue;
        }
        let source = main_canon.join(&rel);
        let Ok(meta) = std::fs::metadata(&source) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Ok(source_canon) = canonical(&source) else {
            continue;
        };
        if source_canon.starts_with(&main_canon) {
            found.push(display);
        }
    }
    Ok(found)
}

fn copy_files_from_main(source_repo: &Path, created_root: &Path, copy_files: &[String]) {
    if copy_files.is_empty() {
        return;
    }
    let Ok(worktrees) = list_worktrees_raw(source_repo) else {
        return;
    };
    let Some(main) = worktrees.first().filter(|w| !w.bare).map(|w| PathBuf::from(&w.path)) else {
        return;
    };
    let main_canon = canonical(&main).unwrap_or(main);
    let dest_canon = canonical(created_root).unwrap_or_else(|_| created_root.to_path_buf());
    let mut seen = HashSet::new();
    for raw in copy_files {
        let Some((display, rel)) = sanitize_relative_copy_path(raw) else {
            continue;
        };
        if !seen.insert(display) {
            continue;
        }
        let source = main_canon.join(&rel);
        let Ok(meta) = std::fs::metadata(&source) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Ok(source_canon) = canonical(&source) else {
            continue;
        };
        if !source_canon.starts_with(&main_canon) {
            continue;
        }
        let destination = dest_canon.join(&rel);
        // Never overwrite tracked files checked out by Git.
        if destination.exists() {
            continue;
        }
        if let Some(parent) = destination.parent() {
            if std::fs::create_dir_all(parent).is_err() {
                continue;
            }
        }
        let _ = std::fs::copy(&source_canon, &destination);
    }
}

/// Creates a worktree at `target`. `mode` is `checkout` (an existing local branch), `create`
/// (a new branch starting at `reference`, tracking it when it is a remote branch) or `detach`.
pub fn add_worktree_with_copy(
    path: &Path,
    target: &str,
    mode: &str,
    kind: &str,
    reference: &str,
    new_branch: &str,
    copy_files: &[String],
) -> Result<String, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let target_path = Path::new(target);
    if target.trim().is_empty() || !target_path.is_absolute() {
        return Err(app_error!("worktrees.error.absolutePathRequired"));
    }
    if target_path.exists()
        && std::fs::read_dir(target_path)
            .map(|mut entries| entries.next().is_some())
            .unwrap_or(true)
    {
        return Err(app_error!("worktrees.error.folderNotEmpty"));
    }
    let full = match kind {
        "local" => format!("refs/heads/{reference}"),
        "remote" => format!("refs/remotes/{reference}"),
        "tag" => format!("refs/tags/{reference}"),
        "commit" if reference.len() >= 7 && reference.bytes().all(|c| c.is_ascii_hexdigit()) => {
            reference.into()
        }
        _ => return Err(app_error!("branch.error.invalidReference")),
    };
    if reference.starts_with('-')
        || !git(root, &["rev-parse", "--verify", "--quiet", &format!("{full}^{{commit}}")])?
            .status
            .success()
    {
        return Err(app_error!("branch.error.referenceMissing"));
    }
    let mut args = vec!["worktree", "add"];
    match mode {
        "checkout" if kind == "local" => args.extend(["--", target, reference]),
        "create" => {
            if new_branch.is_empty()
                || new_branch.starts_with('-')
                || !git(root, &["check-ref-format", &format!("refs/heads/{new_branch}")])?
                    .status
                    .success()
            {
                return Err(app_error!("branch.error.invalidName"));
            }
            args.extend(["-b", new_branch]);
            args.push(if kind == "remote" { "--track" } else { "--no-track" });
            args.extend(["--", target, &full]);
        }
        "detach" => args.extend(["--detach", "--", target, &full]),
        _ => return Err(app_error!("worktrees.error.invalidOperation")),
    }
    run(root, &args, "worktrees.error.createFailed")?;
    let created = canonical(target_path).unwrap_or_else(|_| target_path.to_path_buf());
    copy_files_from_main(root, &created, copy_files);
    Ok(created.to_string_lossy().into_owned())
}

#[cfg(test)]
pub fn add_worktree(
    path: &Path,
    target: &str,
    mode: &str,
    kind: &str,
    reference: &str,
    new_branch: &str,
) -> Result<String, String> {
    add_worktree_with_copy(path, target, mode, kind, reference, new_branch, &[])
}

/// Removes a linked worktree, then optionally its branch (`branch`: `none`, `local` or `remote`,
/// the last one also deleting the branch's upstream on the server). Works even when invoked
/// from inside the linked worktree itself by delegating the Git command to the main worktree.
pub fn remove_worktree(
    path: &Path,
    worktree: &str,
    force: bool,
    branch: &str,
) -> Result<(), String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let worktrees = list_worktrees_raw(root)?;
    let found = find_worktree_in(&worktrees, worktree)?;
    if found.main {
        return Err(app_error!("worktrees.error.cannotRemoveMain"));
    }
    if found.locked.is_some() {
        return Err(app_error!("worktrees.error.locked"));
    }
    // Run removal from the main worktree if invoked from inside the worktree being removed.
    let exec_root_buf = if found.current {
        let main = worktrees
            .first()
            .map(|entry| PathBuf::from(&entry.path))
            .ok_or_else(|| app_error!("worktrees.error.openAnotherFirst"))?;
        if same_path(&main, Path::new(&found.path)) {
            return Err(app_error!("worktrees.error.openAnotherFirst"));
        }
        main
    } else {
        root.to_path_buf()
    };
    let exec_root = exec_root_buf.as_path();

    let name = found.branch.clone().filter(|_| branch != "none");
    let upstream = match (&name, branch) {
        (Some(name), "remote") => {
            let output = git(
                exec_root,
                &["for-each-ref", "--format=%(upstream:short)", &format!("refs/heads/{name}")],
            )?;
            let upstream = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if upstream.is_empty() {
                return Err(app_error!("worktrees.error.noUpstream", name = name));
            }
            Some(upstream)
        }
        _ => None,
    };
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.extend(["--", &found.path]);
    run(exec_root, &args, "worktrees.error.removeFailed")?;
    if let Some(name) = name {
        ensure_idle(exec_root)?;
        let mut entries = vec![format!("local:{name}")];
        entries.extend(upstream.map(|upstream| format!("remote:{upstream}")));
        crate::branches::delete_branches(exec_root, &entries, true, true)?;
    }
    Ok(())
}

pub fn lock_worktree(path: &Path, worktree: &str, lock: bool, reason: &str) -> Result<(), String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let worktrees = list_worktrees_raw(root)?;
    let found = find_worktree_in(&worktrees, worktree)?;
    if found.main {
        return Err(app_error!("worktrees.error.cannotLockMain"));
    }
    let reason = reason.trim();
    let mut args = vec!["worktree", if lock { "lock" } else { "unlock" }];
    if lock && !reason.is_empty() {
        args.extend(["--reason", reason]);
    }
    args.extend(["--", &found.path]);
    run(root, &args, "worktrees.error.updateFailed")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    #[test]
    fn parses_branches_detached_locked_and_prunable_entries() {
        let text = "worktree /repo\nHEAD aaaa\nbranch refs/heads/main\n\nworktree /repo-feature\nHEAD bbbb\nbranch refs/heads/feature/x\nlocked on a USB disk\n\nworktree /repo-review\nHEAD cccc\ndetached\n\nworktree /gone\nHEAD dddd\nbranch refs/heads/old\nlocked\nprunable gitdir file points to non-existent location\n";
        let worktrees = parse_worktrees(text);
        assert_eq!(worktrees.len(), 4);
        assert!(worktrees[0].main && !worktrees[1].main);
        assert_eq!(worktrees[0].branch.as_deref(), Some("main"));
        assert_eq!(worktrees[1].branch.as_deref(), Some("feature/x"));
        assert_eq!(worktrees[1].locked.as_deref(), Some("on a USB disk"));
        assert_eq!(worktrees[2].branch, None);
        assert_eq!(worktrees[2].head, "cccc");
        assert_eq!(worktrees[3].locked.as_deref(), Some(""));
        assert!(worktrees[3].prunable);
    }

    #[test]
    fn folder_names_stay_valid_on_windows() {
        assert_eq!(folder_name("feature/login"), "feature-login");
        assert_eq!(folder_name("fix: a|b?"), "fix--a-b");
        assert_eq!(folder_name("///"), "worktree");
    }

    #[test]
    fn sanitize_relative_copy_path_blocks_traversal_and_git_dir() {
        assert_eq!(sanitize_relative_copy_path(".env").map(|v| v.0), Some(".env".into()));
        assert_eq!(
            sanitize_relative_copy_path("./config\\.env.local").map(|v| v.0),
            Some("config/.env.local".into())
        );
        assert!(sanitize_relative_copy_path("../secret").is_none());
        assert!(sanitize_relative_copy_path(".git/config").is_none());
        assert!(sanitize_relative_copy_path(".GIT/HEAD").is_none());
        assert!(sanitize_relative_copy_path("  ").is_none());
    }

    #[test]
    fn creates_lists_locks_and_removes_worktrees_with_their_branches() {
        let f = Fixture::new("worktrees");
        let head = f.commit("first");
        f.run(&["branch", "feature/login"]);
        let parent = f.0.parent().unwrap().to_path_buf();
        let suggestion = suggest_path(&f.0, "feature/login").unwrap();
        assert!(suggestion.ends_with("feature-login"));
        assert!(Path::new(&suggestion).starts_with(canonical(&parent).unwrap()));

        let inside = suggest_path_with_preset(&f.0, "feature/login", Some("inside")).unwrap();
        assert!(inside.contains(".worktrees"));
        let flat = suggest_path_with_preset(&f.0, "feature/login", Some("flat")).unwrap();
        assert!(flat.ends_with("-feature-login"));

        let linked = add_worktree(&f.0, &suggestion, "checkout", "local", "feature/login", "").unwrap();
        let created = add_worktree(
            &f.0,
            &format!("{suggestion}-new"),
            "create",
            "commit",
            &head,
            "fix/new",
        )
        .unwrap();
        let detached = add_worktree(&f.0, &format!("{suggestion}-detached"), "detach", "local", "main", "").unwrap();
        std::fs::write(Path::new(&linked).join("dirty.txt"), "x").unwrap();

        let worktrees = list_worktrees(&f.0).unwrap();
        assert_eq!(worktrees.len(), 4);
        assert!(worktrees[0].main && worktrees[0].current);
        let login = worktrees.iter().find(|w| same_path(Path::new(&w.path), Path::new(&linked))).unwrap();
        assert_eq!(login.branch.as_deref(), Some("feature/login"));
        assert_eq!(login.changes, Some(1));
        assert!(worktrees.iter().any(|w| same_path(Path::new(&w.path), Path::new(&detached)) && w.branch.is_none()));
        // The same list read from inside a linked worktree marks that one as current.
        assert!(list_worktrees(Path::new(&linked)).unwrap().iter().any(|w| w.current && w.branch.as_deref() == Some("feature/login")));

        lock_worktree(&f.0, &created, true, "external disk").unwrap();
        assert_eq!(find_worktree(&f.0, &created).unwrap().locked.as_deref(), Some("external disk"));
        assert!(remove_worktree(&f.0, &created, false, "none").is_err());
        lock_worktree(&f.0, &created, false, "").unwrap();
        // Removing a linked worktree invoked from inside itself delegates to the main worktree.
        remove_worktree(Path::new(&created), &created, false, "local").unwrap();
        assert!(!git(&f.0, &["show-ref", "--verify", "--quiet", "refs/heads/fix/new"]).unwrap().status.success());

        assert!(remove_worktree(&f.0, &linked, false, "none").is_err(), "dirty worktrees need force");
        remove_worktree(&f.0, &linked, true, "none").unwrap();
        assert!(git(&f.0, &["show-ref", "--verify", "--quiet", "refs/heads/feature/login"]).unwrap().status.success());
        assert!(remove_worktree(&f.0, &f.0.to_string_lossy(), true, "none").is_err());

        std::fs::remove_dir_all(&detached).unwrap();
        assert!(list_worktrees(&f.0).unwrap().iter().any(|w| w.prunable));
        crate::branches::prune_worktrees(&f.0).unwrap();
        assert_eq!(list_worktrees(&f.0).unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(Path::new(&suggestion).parent().unwrap());
    }

    #[test]
    fn copies_existing_ignored_files_into_new_worktree_without_overwriting_tracked_files() {
        let f = Fixture::new("worktrees-copy");
        std::fs::write(f.0.join(".gitignore"), ".env\n.env.local\n").unwrap();
        std::fs::write(f.0.join("tracked.txt"), "original\n").unwrap();
        f.commit("init");
        std::fs::write(f.0.join(".env"), "API_KEY=local\n").unwrap();
        std::fs::create_dir_all(f.0.join(".vscode")).unwrap();
        std::fs::write(f.0.join(".vscode/settings.json"), "{}\n").unwrap();

        let candidates = find_copy_candidates(
            &f.0,
            &[
                ".env".into(),
                ".env.local".into(),
                ".vscode/settings.json".into(),
                "../outside".into(),
                ".git/config".into(),
            ],
        )
        .unwrap();
        assert_eq!(candidates, vec![".env", ".vscode/settings.json"]);

        let suggestion = suggest_path(&f.0, "feat-copy").unwrap();
        let created = add_worktree_with_copy(
            &f.0,
            &suggestion,
            "create",
            "local",
            "main",
            "feat/copy",
            &[".env".into(), ".vscode/settings.json".into(), "tracked.txt".into()],
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(Path::new(&created).join(".env")).unwrap(), "API_KEY=local\n");
        assert_eq!(
            std::fs::read_to_string(Path::new(&created).join(".vscode/settings.json")).unwrap(),
            "{}\n"
        );
        assert_eq!(
            std::fs::read_to_string(Path::new(&created).join("tracked.txt")).unwrap(),
            "original\n"
        );
        remove_worktree(&f.0, &created, true, "local").unwrap();
        let _ = std::fs::remove_dir_all(Path::new(&suggestion).parent().unwrap());
    }
}
