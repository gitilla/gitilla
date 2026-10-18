use crate::repository::{Repository, ensure_idle, git, inspect_repository};
use std::path::Path;

fn run(path: &Path, args: &[&str]) -> Result<(), String> {
    let output = git(path, args)?;
    if !output.status.success() {
        return Err(format!(
            "Operazione branch non riuscita: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

fn valid_name(path: &Path, name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('-')
        || name == "HEAD"
        || !git(path, &["check-ref-format", &format!("refs/heads/{name}")])?
            .status
            .success()
    {
        return Err("Nome branch non valido.".into());
    }
    Ok(())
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
        return Err("Questa operazione richiede una directory di lavoro.".into());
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
                return Err("Il riferimento non esiste più. Aggiorna il repository.".into());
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
        _ => return Err("Riferimento Git non valido.".into()),
    };
    match action {
        "create" => {
            valid_name(root, new_name)?;
            run(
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
            run(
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
            let (_, local) = name
                .split_once('/')
                .ok_or("Riferimento remoto non valido.")?;
            valid_name(root, local)?;
            run(
                root,
                &[
                    "checkout",
                    "--no-overwrite-ignore",
                    "--track",
                    "-b",
                    local,
                    &reference,
                    "--",
                ],
            )?;
        }
        "checkout" if kind == "tag" || kind == "commit" => {
            run(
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
                return Err("Nome tag non valido.".into());
            }
            run(root, &["tag", new_name, &reference])?;
        }
        "reset" if kind == "commit" && matches!(new_name, "soft" | "mixed" | "hard") => {
            run(root, &["reset", &format!("--{new_name}"), &reference, "--"])?;
        }
        "undo-commit" if kind == "commit" => {
            let head = git(root, &["rev-parse", "HEAD"])?;
            if String::from_utf8_lossy(&head.stdout).trim() != name {
                return Err("Il commit non è più l’ultimo: annullamento non disponibile.".into());
            }
            run(root, &["reset", "--soft", "HEAD~1", "--"])?;
        }
        _ => return Err("Operazione branch non valida.".into()),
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
}
