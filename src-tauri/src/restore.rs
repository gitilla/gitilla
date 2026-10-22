use crate::repository::{ensure_idle, git, inspect_repository};
use crate::worktree::{WorktreeChanges, read_worktree_changes};
use std::path::Path;

fn run(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let output = git(root, args)?;
    if !output.status.success() {
        return Err(format!(
            "Impossibile ripristinare i file: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output.stdout)
}

/// Brings files back to their content in `commit_id`. The index entry returns to HEAD,
/// so the result shows up as unstaged changes on the current branch.
pub fn restore_files(
    path: &Path,
    commit_id: &str,
    paths: &[String],
    overwrite: bool,
) -> Result<WorktreeChanges, String> {
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err("Questa operazione richiede una directory di lavoro.".into());
    }
    let root = Path::new(&repository.path);
    ensure_idle(root)?;
    if paths.is_empty() || paths.iter().any(|path| path.is_empty()) {
        return Err("Seleziona almeno un file da ripristinare.".into());
    }
    let commit = if commit_id.starts_with('-') {
        None
    } else {
        git(
            root,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                "--end-of-options",
                &format!("{commit_id}^{{commit}}"),
            ],
        )?
        .status
        .success()
        .then(|| commit_id)
    }
    .ok_or("Il commit non esiste più. Aggiorna il repository.")?;
    for file in paths {
        let entry = run(
            root,
            &[
                "--literal-pathspecs",
                "ls-tree",
                "-z",
                "--full-tree",
                commit,
                "--",
                file,
            ],
        )?;
        // A blob or symlink at exactly this path; directories and submodules are not restored.
        let blob = entry
            .split(|byte| *byte == 0)
            .filter_map(|line| std::str::from_utf8(line).ok())
            .any(|line| {
                line.split_once('\t').is_some_and(|(meta, name)| {
                    name == file && meta.split(' ').nth(1) == Some("blob")
                })
            });
        if !blob {
            return Err(format!("Il file {file} non esiste in questo commit."));
        }
    }
    let mut args = vec![
        "--literal-pathspecs",
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--",
    ];
    args.extend(paths.iter().map(String::as_str));
    if !overwrite && !run(root, &args)?.is_empty() {
        return Err("I file hanno modifiche locali che verrebbero sovrascritte. Conferma il ripristino per continuare.".into());
    }
    let mut unstage = vec!["--literal-pathspecs"];
    if repository.head.is_some() {
        unstage.extend(["reset", "--quiet", "--"]);
    } else {
        unstage.extend(["rm", "--cached", "--quiet", "--ignore-unmatch", "--"]);
    }
    unstage.extend(paths.iter().map(String::as_str));
    run(root, &unstage)?;
    let source = format!("--source={commit}");
    let mut restore = vec![
        "--literal-pathspecs",
        "restore",
        source.as_str(),
        "--worktree",
        "--",
    ];
    restore.extend(paths.iter().map(String::as_str));
    run(root, &restore)?;
    read_worktree_changes(root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;
    use std::fs;

    fn names(files: &[crate::worktree::ChangedFile]) -> Vec<&str> {
        files.iter().map(|file| file.path.as_str()).collect()
    }

    #[test]
    fn restores_a_historical_version_as_unstaged_change_on_the_current_branch() {
        let f = Fixture::new("restore");
        f.write("a.txt", "one\n");
        f.write("b.txt", "keep\n");
        let old = f.commit("first");
        f.write("a.txt", "two\n");
        f.write("b.txt", "later\n");
        f.commit("second");
        let changes = restore_files(&f.0, &old, &["a.txt".into()], false).unwrap();
        assert_eq!(fs::read_to_string(f.0.join("a.txt")).unwrap(), "one\n");
        assert_eq!(fs::read_to_string(f.0.join("b.txt")).unwrap(), "later\n");
        assert!(changes.staged.is_empty());
        assert_eq!(names(&changes.unstaged), ["a.txt"]);
        assert_eq!(f.run(&["symbolic-ref", "--short", "HEAD"]), "main");
    }

    #[test]
    fn restores_files_deleted_since_the_commit_and_literal_paths() {
        let f = Fixture::new("restore");
        let literal = crate::test_support::portable_name(":(glob)*");
        f.write(literal, "literal\n");
        f.write("gone.txt", "old\n");
        let old = f.commit("first");
        f.run(&["rm", "-q", "gone.txt"]);
        f.write(literal, "changed\n");
        f.commit("second");
        restore_files(&f.0, &old, &["gone.txt".into(), literal.into()], false).unwrap();
        assert_eq!(fs::read_to_string(f.0.join("gone.txt")).unwrap(), "old\n");
        assert_eq!(fs::read_to_string(f.0.join(literal)).unwrap(), "literal\n");
    }

    #[test]
    fn local_changes_require_overwrite_and_staged_changes_are_reset() {
        let f = Fixture::new("restore");
        f.write("a.txt", "one\n");
        let old = f.commit("first");
        f.write("a.txt", "two\n");
        f.commit("second");
        f.write("a.txt", "staged\n");
        f.run(&["add", "a.txt"]);
        f.write("a.txt", "dirty\n");
        let error = restore_files(&f.0, &old, &["a.txt".into()], false).unwrap_err();
        assert!(error.contains("modifiche locali"), "{error}");
        assert_eq!(fs::read_to_string(f.0.join("a.txt")).unwrap(), "dirty\n");
        let changes = restore_files(&f.0, &old, &["a.txt".into()], true).unwrap();
        assert_eq!(fs::read_to_string(f.0.join("a.txt")).unwrap(), "one\n");
        assert!(changes.staged.is_empty());
        assert_eq!(names(&changes.unstaged), ["a.txt"]);
    }

    #[test]
    fn untracked_file_in_the_way_requires_overwrite() {
        let f = Fixture::new("restore");
        f.write("a.txt", "old\n");
        let old = f.commit("first");
        f.run(&["rm", "-q", "a.txt"]);
        f.commit("second");
        f.write("a.txt", "mine\n");
        assert!(restore_files(&f.0, &old, &["a.txt".into()], false).is_err());
        assert_eq!(fs::read_to_string(f.0.join("a.txt")).unwrap(), "mine\n");
    }

    #[test]
    fn rejects_missing_paths_directories_unknown_commits_and_options() {
        let f = Fixture::new("restore");
        fs::create_dir(f.0.join("dir")).unwrap();
        f.write("dir/a.txt", "one\n");
        let old = f.commit("first");
        for (commit, path) in [
            (old.as_str(), "missing"),
            (old.as_str(), "dir"),
            ("--all", "dir/a.txt"),
            ("0000000000000000000000000000000000000000", "dir/a.txt"),
        ] {
            assert!(
                restore_files(&f.0, commit, &[path.into()], true).is_err(),
                "{commit} {path}"
            );
        }
        assert!(restore_files(&f.0, &old, &[], true).is_err());
    }

    #[test]
    fn refuses_during_a_merge() {
        let f = Fixture::new("restore");
        f.write("a.txt", "base\n");
        let old = f.commit("base");
        f.run(&["checkout", "-q", "-b", "other"]);
        f.write("a.txt", "other\n");
        f.commit("other");
        f.run(&["checkout", "-q", "main"]);
        f.write("a.txt", "main\n");
        f.commit("main");
        assert!(!git(&f.0, &["merge", "other"]).unwrap().status.success());
        assert!(restore_files(&f.0, &old, &["a.txt".into()], true).is_err());
    }
}
