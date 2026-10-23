//! Linked worktrees of a repository (`git worktree`), listed with their state and managed from the sidebar.
//! Not to be confused with `worktree.rs`, which reads the changes of the current working directory.
use crate::repository::{canonical, ensure_idle, git, inspect_repository};
use serde::Serialize;
use std::path::{Path, PathBuf};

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

fn failure(output: &std::process::Output, prefix: &str) -> String {
    format!(
        "{prefix}: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    )
}

fn run(path: &Path, args: &[&str], prefix: &str) -> Result<(), String> {
    let output = git(path, args)?;
    if !output.status.success() {
        return Err(failure(&output, prefix));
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

pub fn list_worktrees(path: &Path) -> Result<Vec<Worktree>, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let output = git(root, &["worktree", "list", "--porcelain"])?;
    if !output.status.success() {
        return Err(failure(&output, "Impossibile leggere i worktree"));
    }
    let mut worktrees = parse_worktrees(&String::from_utf8_lossy(&output.stdout));
    for worktree in &mut worktrees {
        let directory = Path::new(&worktree.path);
        worktree.current = same_path(directory, root);
        if !worktree.bare && !worktree.prunable && directory.is_dir() {
            worktree.changes = count_changes(directory);
        }
    }
    Ok(worktrees)
}

fn find_worktree(root: &Path, path: &str) -> Result<Worktree, String> {
    list_worktrees(root)?
        .into_iter()
        .find(|worktree| same_path(Path::new(&worktree.path), Path::new(path)))
        .ok_or_else(|| "Il worktree non esiste più. Aggiorna il repository.".into())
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

/// Proposes `<parent>/<repository>.worktrees/<name>` beside the main worktree, skipping folders
/// that already exist.
pub fn suggest_path(path: &Path, name: &str) -> Result<String, String> {
    let worktrees = list_worktrees(path)?;
    let main = worktrees
        .first()
        .map(|worktree| PathBuf::from(&worktree.path))
        .ok_or("Impossibile leggere i worktree.")?;
    let repository = main
        .file_name()
        .map(|name| name.to_string_lossy().trim_end_matches(".git").to_owned())
        .unwrap_or_else(|| "repository".into());
    let base = main
        .parent()
        .unwrap_or(&main)
        .join(format!("{repository}.worktrees"));
    let folder = folder_name(name);
    let mut candidate = base.join(&folder);
    let mut index = 2;
    while candidate.exists() {
        candidate = base.join(format!("{folder}-{index}"));
        index += 1;
    }
    Ok(candidate.to_string_lossy().into_owned())
}

/// Creates a worktree at `target`. `mode` is `checkout` (an existing local branch), `create`
/// (a new branch starting at `reference`, tracking it when it is a remote branch) or `detach`.
pub fn add_worktree(
    path: &Path,
    target: &str,
    mode: &str,
    kind: &str,
    reference: &str,
    new_branch: &str,
) -> Result<String, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let target_path = Path::new(target);
    if target.trim().is_empty() || !target_path.is_absolute() {
        return Err("Scegli una cartella con un percorso completo.".into());
    }
    if target_path.exists()
        && std::fs::read_dir(target_path)
            .map(|mut entries| entries.next().is_some())
            .unwrap_or(true)
    {
        return Err("La cartella esiste già e non è vuota.".into());
    }
    let full = match kind {
        "local" => format!("refs/heads/{reference}"),
        "remote" => format!("refs/remotes/{reference}"),
        "tag" => format!("refs/tags/{reference}"),
        "commit" if reference.len() >= 7 && reference.bytes().all(|c| c.is_ascii_hexdigit()) => {
            reference.into()
        }
        _ => return Err("Riferimento Git non valido.".into()),
    };
    if reference.starts_with('-')
        || !git(root, &["rev-parse", "--verify", "--quiet", &format!("{full}^{{commit}}")])?
            .status
            .success()
    {
        return Err("Il riferimento non esiste più. Aggiorna il repository.".into());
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
                return Err("Nome branch non valido.".into());
            }
            args.extend(["-b", new_branch]);
            args.push(if kind == "remote" { "--track" } else { "--no-track" });
            args.extend(["--", target, &full]);
        }
        "detach" => args.extend(["--detach", "--", target, &full]),
        _ => return Err("Operazione worktree non valida.".into()),
    }
    run(root, &args, "Creazione del worktree non riuscita")?;
    Ok(canonical(target_path)
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|_| target.into()))
}

/// Removes a linked worktree, then optionally its branch (`branch`: `none`, `local` or `remote`,
/// the last one also deleting the branch's upstream on the server).
pub fn remove_worktree(
    path: &Path,
    worktree: &str,
    force: bool,
    branch: &str,
) -> Result<(), String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let found = find_worktree(root, worktree)?;
    if found.main {
        return Err("Il worktree principale non si può rimuovere.".into());
    }
    if found.current {
        return Err("Apri un altro worktree prima di rimuovere questo.".into());
    }
    if found.locked.is_some() {
        return Err("Il worktree è bloccato: sbloccalo prima di rimuoverlo.".into());
    }
    let name = found.branch.clone().filter(|_| branch != "none");
    let upstream = match (&name, branch) {
        (Some(name), "remote") => {
            let output = git(
                root,
                &["for-each-ref", "--format=%(upstream:short)", &format!("refs/heads/{name}")],
            )?;
            let upstream = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if upstream.is_empty() {
                return Err(format!("{name} non ha un branch remoto collegato."));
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
    run(root, &args, "Rimozione del worktree non riuscita")?;
    if let Some(name) = name {
        ensure_idle(root)?;
        let mut entries = vec![format!("local:{name}")];
        entries.extend(upstream.map(|upstream| format!("remote:{upstream}")));
        crate::branches::delete_branches(root, &entries, true, true)?;
    }
    Ok(())
}

pub fn lock_worktree(path: &Path, worktree: &str, lock: bool, reason: &str) -> Result<(), String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let found = find_worktree(root, worktree)?;
    if found.main {
        return Err("Il worktree principale non si può bloccare.".into());
    }
    let reason = reason.trim();
    let mut args = vec!["worktree", if lock { "lock" } else { "unlock" }];
    if lock && !reason.is_empty() {
        args.extend(["--reason", reason]);
    }
    args.extend(["--", &found.path]);
    run(root, &args, "Operazione sul worktree non riuscita")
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
    fn creates_lists_locks_and_removes_worktrees_with_their_branches() {
        let f = Fixture::new("worktrees");
        let head = f.commit("first");
        f.run(&["branch", "feature/login"]);
        let parent = f.0.parent().unwrap().to_path_buf();
        let suggestion = suggest_path(&f.0, "feature/login").unwrap();
        assert!(suggestion.ends_with("feature-login"));
        assert!(Path::new(&suggestion).starts_with(canonical(&parent).unwrap()));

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
        remove_worktree(&f.0, &created, false, "local").unwrap();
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
}
