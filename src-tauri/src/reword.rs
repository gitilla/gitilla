//! Rewording a commit message on the checked-out branch.
//!
//! The commit and its descendants up to HEAD are recreated with the same trees, authors and
//! parents (mapped to the new commits), so the index and working directory are never touched and
//! no conflict can happen. The branch is then moved with a compare-and-swap on the old HEAD.
use crate::repository::{ensure_idle, git, git_command, inspect_repository};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RewordPreview {
    pub id: String,
    pub summary: String,
    pub description: String,
    /// HEAD the reword must still find when it runs.
    pub head: String,
    pub branch: Option<String>,
    /// Commits recreated, the reworded one included.
    pub rewritten: usize,
    /// Remote-tracking refs that already contain the commit.
    pub pushed: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RewordResult {
    /// The new id of the reworded commit.
    pub id: String,
    pub head: String,
}

pub(crate) fn text(root: &Path, args: &[&str]) -> Result<String, String> {
    let output = git(root, args)?;
    if !output.status.success() {
        return Err(format!(
            "Operazione Git non riuscita: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim_end()
        .to_owned())
}

pub(crate) fn worktree_root(path: &Path) -> Result<PathBuf, String> {
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err("Questa operazione richiede una directory di lavoro.".into());
    }
    Ok(PathBuf::from(repository.path))
}

pub(crate) fn full_id(root: &Path, id: &str) -> Result<String, String> {
    if id.is_empty() || id.starts_with('-') || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Commit non valido.".into());
    }
    text(
        root,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{id}^{{commit}}"),
        ],
    )
    .map_err(|_| "Commit non valido.".into())
}

/// The commit must be in the history of HEAD, so only the checked-out branch moves.
fn ensure_on_head(root: &Path, id: &str) -> Result<String, String> {
    head_containing(
        root,
        id,
        "Si può modificare solo il messaggio di un commit del branch corrente.",
    )
}

/// HEAD, when `id` is in its history; `outside` is the error otherwise.
pub(crate) fn head_containing(root: &Path, id: &str, outside: &str) -> Result<String, String> {
    let head = text(root, &["rev-parse", "--verify", "HEAD"])
        .map_err(|_| String::from("Il branch corrente non ha ancora commit."))?;
    let output = git(root, &["merge-base", "--is-ancestor", id, &head])?;
    match output.status.code() {
        Some(0) => Ok(head),
        Some(1) => Err(outside.into()),
        _ => Err("Impossibile verificare la cronologia del branch corrente.".into()),
    }
}

/// Descendants of `id` reachable from `head`, parents before children.
pub(crate) fn descendants(root: &Path, id: &str, head: &str) -> Result<Vec<String>, String> {
    Ok(text(
        root,
        &[
            "rev-list",
            "--reverse",
            "--topo-order",
            "--ancestry-path",
            &format!("{id}..{head}"),
        ],
    )?
    .lines()
    .map(str::to_owned)
    .collect())
}

pub(crate) fn pushed(root: &Path, id: &str) -> Result<Vec<String>, String> {
    Ok(text(
        root,
        &[
            "for-each-ref",
            "--format=%(refname:short)",
            "--contains",
            id,
            "refs/remotes",
        ],
    )?
    .lines()
    .filter(|name| !name.ends_with("/HEAD"))
    .map(str::to_owned)
    .collect())
}

pub fn preview_reword(path: &Path, id: &str) -> Result<RewordPreview, String> {
    let root = worktree_root(path)?;
    let id = full_id(&root, id)?;
    let head = ensure_on_head(&root, &id)?;
    let message = text(&root, &["log", "-1", "--format=%B", &id])?;
    let (summary, description) = message.split_once('\n').unwrap_or((&message, ""));
    let branch = text(&root, &["symbolic-ref", "-q", "--short", "HEAD"]).ok();
    Ok(RewordPreview {
        summary: summary.trim().to_owned(),
        description: description.trim().to_owned(),
        rewritten: descendants(&root, &id, &head)?.len() + 1,
        pushed: pushed(&root, &id)?,
        id,
        head,
        branch,
    })
}

/// Recreates `id` with `parents` and, when given, a new message or tree; Git applies the
/// configured signing, and the committer becomes the current user as in a rebase.
pub(crate) fn recreate(
    root: &Path,
    id: &str,
    parents: &[String],
    message: Option<&str>,
    tree: Option<&str>,
) -> Result<String, String> {
    let fields = text(
        root,
        &[
            "show",
            "-s",
            "--date=raw",
            "--format=%T%x00%an%x00%ae%x00%ad",
            id,
        ],
    )?;
    let tree_override = tree;
    let mut fields = fields.split('\0');
    let (Some(tree), Some(name), Some(email), Some(date)) =
        (fields.next(), fields.next(), fields.next(), fields.next())
    else {
        return Err("Impossibile leggere il commit da riscrivere.".into());
    };
    let message = match message {
        Some(message) => message.as_bytes().to_vec(),
        None => {
            // The original bytes, so descendants keep their messages exactly.
            let output = git(root, &["cat-file", "commit", id])?;
            let raw = output.stdout;
            let start = raw
                .windows(2)
                .position(|pair| pair == b"\n\n")
                .map_or(raw.len(), |index| index + 2);
            raw[start..].to_vec()
        }
    };
    let mut command = git_command(root);
    command.args(["commit-tree", tree_override.unwrap_or(tree)]);
    for parent in parents {
        command.args(["-p", parent]);
    }
    command
        .args(["-F", "-"])
        .env("GIT_AUTHOR_NAME", name)
        .env("GIT_AUTHOR_EMAIL", email)
        .env("GIT_AUTHOR_DATE", date)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let failed = |error: std::io::Error| format!("Impossibile eseguire Git: {error}");
    let mut child = command.spawn().map_err(failed)?;
    child
        .stdin
        .take()
        .ok_or("Impossibile eseguire Git.")?
        .write_all(&message)
        .map_err(failed)?;
    let output = child.wait_with_output().map_err(failed)?;
    if !output.status.success() {
        return Err(format!(
            "Commit non riscritto: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

/// Validates a summary and description and joins them into a commit message.
pub(crate) fn compose_message(summary: &str, description: &str) -> Result<String, String> {
    let summary = summary.trim();
    if summary.is_empty() || summary.contains(['\n', '\r', '\0']) {
        return Err("Inserisci un riepilogo non vuoto su una sola riga.".into());
    }
    if description.contains('\0') {
        return Err("La descrizione contiene un carattere non valido.".into());
    }
    let description = description.trim();
    Ok(if description.is_empty() {
        format!("{summary}\n")
    } else {
        format!("{summary}\n\n{description}\n")
    })
}

/// Recreates the descendants of `old` up to `head` on top of `new`, then moves the checked-out
/// branch to the new tip only if it is still at `head`. Returns the new tip.
pub(crate) fn rebuild_onto(
    root: &Path,
    old: &str,
    new: &str,
    head: &str,
    reflog: &str,
    stale: &str,
) -> Result<String, String> {
    let mut mapped: HashMap<String, String> = HashMap::from([(old.to_owned(), new.to_owned())]);
    let mut tip = new.to_owned();
    for commit in descendants(root, old, head)? {
        let parents: Vec<String> = text(root, &["rev-list", "--parents", "-n", "1", &commit])?
            .split_whitespace()
            .skip(1)
            .map(|parent| {
                mapped
                    .get(parent)
                    .cloned()
                    .unwrap_or_else(|| parent.to_owned())
            })
            .collect();
        tip = recreate(root, &commit, &parents, None, None)?;
        mapped.insert(commit, tip.clone());
    }
    let branch = text(root, &["symbolic-ref", "-q", "HEAD"]).ok();
    let mut args = vec!["update-ref", "-m", reflog];
    if branch.is_none() {
        args.push("--no-deref");
    }
    let reference = branch.as_deref().unwrap_or("HEAD");
    args.extend([reference, tip.as_str(), head]);
    text(root, &args).map_err(|_| String::from(stale))?;
    Ok(tip)
}

pub fn reword_commit(
    path: &Path,
    id: &str,
    summary: &str,
    description: &str,
    expected_head: &str,
    confirmed: bool,
) -> Result<RewordResult, String> {
    let message = compose_message(summary, description)?;
    let root = worktree_root(path)?;
    ensure_idle(&root)?;
    let id = full_id(&root, id)?;
    let head = ensure_on_head(&root, &id)?;
    let stale = "Il branch corrente è cambiato. Riapri la modifica del messaggio.";
    if head != expected_head {
        return Err(stale.into());
    }
    if !confirmed && !pushed(&root, &id)?.is_empty() {
        return Err("Conferma la modifica: il commit è già stato inviato.".into());
    }
    let parents: Vec<String> = text(&root, &["rev-list", "--parents", "-n", "1", &id])?
        .split_whitespace()
        .skip(1)
        .map(str::to_owned)
        .collect();
    let reworded = recreate(&root, &id, &parents, Some(&message), None)?;
    let tip = rebuild_onto(&root, &id, &reworded, &head, "gitilla: reword", stale)?;
    Ok(RewordResult {
        id: reworded,
        head: tip,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    fn tree_and_author(f: &Fixture, rev: &str) -> String {
        f.run(&["show", "-s", "--format=%T %an <%ae> %at", rev])
    }

    #[test]
    fn rewords_a_commit_in_the_middle_keeping_trees_authors_and_local_changes() {
        let f = Fixture::new("reword");
        f.write("a", "one");
        let base = f.commit("base");
        f.write("a", "two");
        let target = f.commit("tpyo");
        f.write("b", "three");
        f.commit("after\n\nbody stays\n");
        let before = [tree_and_author(&f, "HEAD~1"), tree_and_author(&f, "HEAD")];
        f.write("a", "local");
        f.write("untracked", "keep");
        f.run(&["add", "untracked"]);
        let status = f.run(&["status", "--porcelain"]);

        let preview = preview_reword(&f.0, &target[..8]).unwrap();
        assert_eq!(
            (preview.summary.as_str(), preview.description.as_str()),
            ("tpyo", "")
        );
        assert_eq!(
            (preview.rewritten, preview.branch.as_deref()),
            (2, Some("main"))
        );
        assert!(preview.pushed.is_empty());
        let result =
            reword_commit(&f.0, &target, "typo fixed", "why\n", &preview.head, false).unwrap();

        assert_eq!(f.run(&["rev-parse", "HEAD"]), result.head);
        assert_eq!(f.run(&["rev-parse", "HEAD~1"]), result.id);
        assert_eq!(f.run(&["rev-parse", "HEAD~2"]), base);
        assert_eq!(
            f.run(&["log", "-1", "--format=%B", "HEAD~1"]),
            "typo fixed\n\nwhy"
        );
        assert_eq!(
            f.run(&["log", "-1", "--format=%B", "HEAD"]),
            "after\n\nbody stays"
        );
        assert_eq!(
            [tree_and_author(&f, "HEAD~1"), tree_and_author(&f, "HEAD")],
            before
        );
        assert_eq!(f.run(&["status", "--porcelain"]), status);
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "local");
    }

    #[test]
    fn rewords_head_root_and_merges_and_rejects_invalid_requests() {
        let f = Fixture::new("reword-merge");
        let root = f.commit("root");
        f.run(&["checkout", "-qb", "topic"]);
        f.write("t", "topic");
        f.commit("topic");
        f.run(&["checkout", "-q", "main"]);
        f.write("m", "main");
        f.commit("main");
        f.run(&["merge", "-q", "--no-ff", "-m", "merge topic", "topic"]);
        let head = f.run(&["rev-parse", "HEAD"]);
        let topic = f.run(&["rev-parse", "topic"]);

        // Off the current branch, stale HEAD, bad messages.
        f.run(&["checkout", "-qb", "side", &root]);
        let side = f.commit("side");
        f.run(&["checkout", "-q", "main"]);
        assert!(preview_reword(&f.0, &side).is_err());
        assert!(reword_commit(&f.0, &root, "new root", "", &side, false).is_err());
        assert!(reword_commit(&f.0, &root, "two\nlines", "", &head, false).is_err());
        assert!(reword_commit(&f.0, "--all", "x", "", &head, false).is_err());
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);

        let preview = preview_reword(&f.0, &root).unwrap();
        assert_eq!(preview.rewritten, 4);
        let result = reword_commit(&f.0, &root, "new root", "", &head, false).unwrap();
        assert_eq!(f.run(&["rev-list", "--max-parents=0", "HEAD"]), result.id);
        assert_eq!(f.run(&["log", "-1", "--format=%s", "HEAD"]), "merge topic");
        assert_eq!(f.run(&["rev-list", "--count", "HEAD"]), "4");
        assert_eq!(
            f.run(&["rev-parse", "HEAD^{tree}"]),
            f.run(&["rev-parse", &format!("{head}^{{tree}}")])
        );
        // Other branches keep the old commits, as after a rebase.
        assert_eq!(f.run(&["rev-parse", "topic"]), topic);

        let head = f.run(&["rev-parse", "HEAD"]);
        let result = reword_commit(&f.0, &head, "merged", "", &head, false).unwrap();
        assert_eq!(result.id, result.head);
        assert_eq!(
            f.run(&["rev-list", "--parents", "-n", "1", "HEAD"])
                .split(' ')
                .count(),
            3
        );
        assert_eq!(f.run(&["log", "-1", "--format=%s"]), "merged");

        f.write(".git/MERGE_HEAD", &head);
        assert!(reword_commit(&f.0, &result.id, "busy", "", &result.head, false).is_err());
    }

    #[test]
    fn asks_for_confirmation_when_the_commit_was_pushed() {
        let f = Fixture::new("reword-pushed");
        let remote = Fixture::new("reword-pushed-remote");
        remote.run(&["init", "-q", "--bare", "origin.git"]);
        f.run(&[
            "remote",
            "add",
            "origin",
            remote.0.join("origin.git").to_str().unwrap(),
        ]);
        let shared = f.commit("shared");
        f.run(&["push", "-q", "origin", "main"]);
        let local = f.commit("local");
        assert!(preview_reword(&f.0, &local).unwrap().pushed.is_empty());
        let preview = preview_reword(&f.0, &shared).unwrap();
        assert_eq!(preview.pushed, ["origin/main"]);
        assert!(reword_commit(&f.0, &shared, "shared!", "", &local, false).is_err());
        assert_eq!(f.run(&["rev-parse", "HEAD"]), local);
        reword_commit(&f.0, &shared, "shared!", "", &local, true).unwrap();
        assert_eq!(f.run(&["log", "-1", "--format=%s", "HEAD~1"]), "shared!");
    }
}
