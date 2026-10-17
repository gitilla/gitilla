use crate::{
    repository::{ensure_idle, git, git_command, inspect_repository},
    worktree::read_worktree_changes,
};
use serde::Serialize;
use std::{fs, path::Path};

#[derive(Debug, Serialize)]
pub struct CherryPickState {
    pub active: bool,
    pub conflicts: usize,
    pub detail: String,
}

fn state_path(root: &Path, name: &str) -> Result<std::path::PathBuf, String> {
    let output = git(
        root,
        &["rev-parse", "--path-format=absolute", "--git-path", name],
    )?;
    if !output.status.success() {
        return Err("Impossibile verificare il cherry-pick in corso.".into());
    }
    Ok(String::from_utf8(output.stdout)
        .map_err(|_| "Percorso dello stato Git non UTF-8.")?
        .trim_end_matches('\n')
        .into())
}

fn read_state(root: &Path) -> Result<CherryPickState, String> {
    let head = state_path(root, "CHERRY_PICK_HEAD")?;
    let todo = state_path(root, "sequencer/todo")?;
    let active = head.exists()
        || if todo.exists() {
            fs::read_to_string(todo)
                .map_err(|e| e.to_string())?
                .lines()
                .any(|line| line.starts_with("pick "))
        } else {
            false
        };
    Ok(CherryPickState {
        active,
        conflicts: read_worktree_changes(root)?.conflicts.len(),
        detail: String::new(),
    })
}

pub fn cherry_pick(
    path: &Path,
    action: &str,
    ids: &[String],
    expected_head: &str,
    expected_branch: &str,
) -> Result<CherryPickState, String> {
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err("Questa operazione richiede una directory di lavoro.".into());
    }
    let root = Path::new(&repository.path);
    if action == "status" {
        return read_state(root);
    }
    let mut args = vec!["cherry-pick"];
    match action {
        "start" => {
            ensure_idle(root)?;
            if repository.head.as_deref() != Some(expected_head)
                || repository.branch.as_deref() != Some(expected_branch)
            {
                return Err("Il branch o HEAD è cambiato. Riapri il cherry-pick e riprova.".into());
            }
            let status = git(root, &["status", "--porcelain=v1", "--untracked-files=all"])?;
            if !status.status.success() || !status.stdout.is_empty() {
                return Err(
                    "Salva o metti in stash le modifiche locali prima del cherry-pick.".into(),
                );
            }
            if ids.is_empty() || ids.len() > 2000 {
                return Err("Seleziona da 1 a 2000 commit per il cherry-pick.".into());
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
                return Err("Impossibile verificare i file ignorati locali.".into());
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
                    return Err("Selezione di commit non valida.".into());
                }
                let output = git(root, &["rev-list", "--parents", "-n", "1", id])?;
                if !output.status.success() || output.stdout.is_empty() {
                    return Err(
                        "Un commit selezionato non esiste più. Aggiorna la cronologia.".into(),
                    );
                }
                if String::from_utf8_lossy(&output.stdout)
                    .split_whitespace()
                    .count()
                    > 2
                {
                    return Err("Il cherry-pick dei merge richiede la scelta di un genitore e non è ancora supportato.".into());
                }
                if !ignored.is_empty() {
                    let touched = git(
                        root,
                        &[
                            "diff-tree",
                            "--root",
                            "--no-commit-id",
                            "--name-only",
                            "--no-renames",
                            "-r",
                            "-z",
                            id,
                            "--",
                        ],
                    )?;
                    if !touched.status.success() {
                        return Err("Impossibile verificare i file ignorati locali.".into());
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
                            return Err(format!(
                                "Il cherry-pick toccherebbe file ignorati locali: {}. Spostali prima di continuare.",
                                String::from_utf8_lossy(path)
                            ));
                        }
                    }
                }
            }
            args.extend(["--no-walk=unsorted", "--"]);
            args.extend(ids.iter().map(String::as_str));
        }
        "continue" | "skip" | "abort" => {
            if !read_state(root)?.active {
                return Err("Nessun cherry-pick in corso.".into());
            }
            args.push(match action {
                "continue" => "--continue",
                "skip" => "--skip",
                _ => "--abort",
            });
        }
        _ => return Err("Operazione cherry-pick non valida.".into()),
    }
    let output = git_command(root)
        .args(args)
        .env("GIT_EDITOR", ":")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .output()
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
            return Err(format!("Cherry-pick non completato: {}", state.detail));
        }
    }
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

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
                .contains("genitore")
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
                    .contains("ignorati")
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
}
