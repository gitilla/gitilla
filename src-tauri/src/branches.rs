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

/// Elimina branch locali (`local:nome`) e remoti (`remote:remote/nome`) in un’unica operazione.
pub fn delete_branches(
    path: &Path,
    branches: &[String],
    force: bool,
    confirmed: bool,
) -> Result<Repository, String> {
    if !confirmed {
        return Err("Conferma l’eliminazione dei branch.".into());
    }
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err("Questa operazione richiede una directory di lavoro.".into());
    }
    let root = Path::new(&repository.path);
    ensure_idle(root)?;
    let remotes = String::from_utf8_lossy(&git(root, &["remote"])?.stdout).into_owned();
    let mut locals = Vec::new();
    let mut remote_branches: Vec<(&str, &str)> = Vec::new();
    for entry in branches {
        let (kind, name) = entry.split_once(':').ok_or("Riferimento Git non valido.")?;
        let prefix = match kind {
            "local" => "heads",
            "remote" => "remotes",
            _ => return Err("Si possono eliminare solo branch.".into()),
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
            return Err("Il riferimento non esiste più. Aggiorna il repository.".into());
        }
        if kind == "local" {
            if repository.branch.as_deref() == Some(name) {
                return Err(format!("Non puoi eliminare il branch corrente: {name}"));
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
            .ok_or_else(|| format!("Remote non configurato per {name}"))?;
        let branch = &name[remote.len() + 1..];
        if branch == "HEAD" || branch.starts_with('-') {
            return Err("Riferimento remoto non valido.".into());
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
            return Err(format!(
                "Branch non uniti nel branch corrente: {}",
                unmerged.join(", ")
            ));
        }
    }
    if !locals.is_empty() {
        // L’unione è già stata verificata rispetto a HEAD: -D evita il controllo di git sull’upstream.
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
        let output = crate::activity::output(root, crate::push::non_interactive(root, &mut command)?)
            .map_err(|error| format!("Impossibile eseguire il push: {error}"))?;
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
        return Err(format!(
            "Eliminazione remota non riuscita.\n{}",
            failures.join("\n")
        ));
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
        // Remote bare locale, creato dopo i commit perché `add --all` non lo includa.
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
        assert!(delete_branches(&f.0, &all(&["local:merged"]), false, false).is_err());
        assert!(delete_branches(&f.0, &all(&["local:main"]), true, true).is_err());
        assert!(delete_branches(&f.0, &all(&["remote:origin/HEAD"]), true, true).is_err());
        assert!(delete_branches(&f.0, &all(&["tag:merged"]), true, true).is_err());
        let error = delete_branches(&f.0, &all(&["local:merged", "local:unmerged"]), false, true)
            .unwrap_err();
        assert_eq!(error, "Branch non uniti nel branch corrente: unmerged");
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
}
