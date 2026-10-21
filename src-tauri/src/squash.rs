//! Squashing consecutive commits of the checked-out branch into one (GK-070).
//!
//! The squashed commit takes the tree of the newest commit, and the parents, author and date of
//! the oldest one; later commits are recreated on top of it with the same trees. Since no tree
//! changes, the index and working directory are never touched and no conflict can happen.
use crate::repository::ensure_idle;
use crate::reword::{
    compose_message, full_id, head_containing, pushed, rebuild_onto, recreate, text, worktree_root,
};
use serde::Serialize;
use std::{collections::HashMap, path::Path};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SquashCommit {
    pub id: String,
    pub subject: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SquashPreview {
    /// The commits that become one, oldest first.
    pub commits: Vec<SquashCommit>,
    /// The messages of all the commits, oldest first, as the starting message.
    pub summary: String,
    pub description: String,
    /// HEAD the squash must still find when it runs.
    pub head: String,
    pub branch: Option<String>,
    /// Later commits recreated on top of the squashed one.
    pub descendants: usize,
    /// Remote-tracking refs that already contain the oldest commit.
    pub pushed: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SquashResult {
    /// The id of the squashed commit.
    pub id: String,
    pub head: String,
}

fn parents(root: &Path, id: &str) -> Result<Vec<String>, String> {
    Ok(text(root, &["rev-list", "--parents", "-n", "1", id])?
        .split_whitespace()
        .skip(1)
        .map(str::to_owned)
        .collect())
}

struct Chain {
    /// Oldest first.
    ids: Vec<String>,
    head: String,
}

/// One id squashes the commit into its parent; more ids must be consecutive commits of the
/// current branch, in any order. Merge commits can't be part of a squash.
fn chain(root: &Path, ids: &[String]) -> Result<Chain, String> {
    if ids.is_empty() || ids.len() > 2000 {
        return Err("Seleziona da 1 a 2000 commit da unire.".into());
    }
    let mut selected = Vec::new();
    for id in ids {
        let id = full_id(root, id)?;
        if selected.contains(&id) {
            return Err("Selezione di commit non valida.".into());
        }
        selected.push(id);
    }
    let mut parent_of = HashMap::new();
    for id in &selected {
        let found = parents(root, id)?;
        if found.len() > 1 {
            return Err("Non si possono unire commit di merge.".into());
        }
        parent_of.insert(id.clone(), found.into_iter().next());
    }
    if selected.len() == 1 {
        let parent = parent_of[&selected[0]]
            .clone()
            .ok_or("Il primo commit del repository non ha un genitore in cui unirlo.")?;
        if parents(root, &parent)?.len() > 1 {
            return Err("Non si possono unire commit di merge.".into());
        }
        selected.insert(0, parent);
    }
    // The newest is the only selected commit that is no other one's parent.
    let newest: Vec<&String> = selected
        .iter()
        .filter(|id| {
            !parent_of
                .values()
                .any(|parent| parent.as_ref() == Some(*id))
        })
        .collect();
    let [newest] = newest[..] else {
        return Err("I commit da unire devono essere consecutivi.".into());
    };
    let mut ordered = vec![newest.clone()];
    while ordered.len() < selected.len() {
        match parent_of.get(ordered.last().unwrap()).cloned().flatten() {
            Some(parent) if selected.contains(&parent) => ordered.push(parent),
            _ => return Err("I commit da unire devono essere consecutivi.".into()),
        }
    }
    ordered.reverse();
    let head = head_containing(
        root,
        ordered.last().unwrap(),
        "Si possono unire solo commit del branch corrente.",
    )?;
    Ok(Chain { ids: ordered, head })
}

pub fn preview_squash(path: &Path, ids: &[String]) -> Result<SquashPreview, String> {
    let root = worktree_root(path)?;
    let chain = chain(&root, ids)?;
    let mut messages = Vec::new();
    let mut commits = Vec::new();
    for id in &chain.ids {
        let message = text(&root, &["log", "-1", "--format=%B", id])?;
        commits.push(SquashCommit {
            id: id.clone(),
            subject: message.lines().next().unwrap_or("").to_owned(),
        });
        if !message.trim().is_empty() {
            messages.push(message.trim().to_owned());
        }
    }
    let message = messages.join("\n\n");
    let (summary, description) = message.split_once('\n').unwrap_or((&message, ""));
    let newest = chain.ids.last().unwrap();
    Ok(SquashPreview {
        summary: summary.trim().to_owned(),
        description: description.trim().to_owned(),
        descendants: crate::reword::descendants(&root, newest, &chain.head)?.len(),
        pushed: pushed(&root, &chain.ids[0])?,
        branch: text(&root, &["symbolic-ref", "-q", "--short", "HEAD"]).ok(),
        head: chain.head,
        commits,
    })
}

pub fn squash_commits(
    path: &Path,
    ids: &[String],
    summary: &str,
    description: &str,
    expected_head: &str,
    confirmed: bool,
) -> Result<SquashResult, String> {
    let message = compose_message(summary, description)?;
    let root = worktree_root(path)?;
    ensure_idle(&root)?;
    let chain = chain(&root, ids)?;
    let stale = "Il branch corrente è cambiato. Riapri l’unione dei commit.";
    if chain.head != expected_head {
        return Err(stale.into());
    }
    if !confirmed && !pushed(&root, &chain.ids[0])?.is_empty() {
        return Err("Conferma l’unione: i commit sono già stati inviati.".into());
    }
    let oldest = &chain.ids[0];
    let newest = chain.ids.last().unwrap();
    let tree = text(&root, &["rev-parse", &format!("{newest}^{{tree}}")])?;
    let squashed = recreate(
        &root,
        oldest,
        &parents(&root, oldest)?,
        Some(&message),
        Some(&tree),
    )?;
    let tip = rebuild_onto(
        &root,
        newest,
        &squashed,
        &chain.head,
        "gitilla: squash",
        stale,
    )?;
    Ok(SquashResult {
        id: squashed,
        head: tip,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    fn ids(values: &[&String]) -> Vec<String> {
        values.iter().map(|value| (*value).clone()).collect()
    }

    #[test]
    fn squashes_consecutive_commits_keeping_trees_author_and_local_changes() {
        let f = Fixture::new("squash");
        let base = f.commit("base");
        f.write("a", "one");
        let first = f.commit("first\n\nfirst body\n");
        f.write("a", "two");
        let second = f.commit("second");
        f.write("b", "three");
        let third = f.commit("third");
        f.write("c", "after");
        f.commit("after");
        let trees = [
            f.run(&["rev-parse", "HEAD~1^{tree}"]),
            f.run(&["rev-parse", "HEAD^{tree}"]),
        ];
        let author = f.run(&["show", "-s", "--format=%an <%ae> %at", &first]);
        f.write("a", "local");
        f.write("staged", "keep");
        f.run(&["add", "staged"]);
        let status = f.run(&["status", "--porcelain"]);

        // Selection order doesn't matter; gaps and merges are refused.
        let selection = ids(&[&third, &first, &second]);
        let preview = preview_squash(&f.0, &selection).unwrap();
        assert_eq!(
            preview
                .commits
                .iter()
                .map(|c| c.id.as_str())
                .collect::<Vec<_>>(),
            [first.as_str(), second.as_str(), third.as_str()]
        );
        assert_eq!(preview.summary, "first");
        assert_eq!(preview.description, "first body\n\nsecond\n\nthird");
        assert_eq!(
            (preview.descendants, preview.branch.as_deref()),
            (1, Some("main"))
        );
        assert!(preview_squash(&f.0, &ids(&[&first, &third])).is_err());

        let result =
            squash_commits(&f.0, &selection, "all three", "", &preview.head, false).unwrap();
        assert_eq!(f.run(&["rev-parse", "HEAD"]), result.head);
        assert_eq!(f.run(&["rev-parse", "HEAD~1"]), result.id);
        assert_eq!(f.run(&["rev-parse", "HEAD~2"]), base);
        assert_eq!(f.run(&["log", "-1", "--format=%B", "HEAD~1"]), "all three");
        assert_eq!(f.run(&["log", "-1", "--format=%s", "HEAD"]), "after");
        assert_eq!(
            [
                f.run(&["rev-parse", "HEAD~1^{tree}"]),
                f.run(&["rev-parse", "HEAD^{tree}"]),
            ],
            trees
        );
        assert_eq!(
            f.run(&["show", "-s", "--format=%an <%ae> %at", "HEAD~1"]),
            author
        );
        assert_eq!(f.run(&["status", "--porcelain"]), status);
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "local");
    }

    #[test]
    fn squashes_one_commit_into_its_parent_and_rejects_invalid_requests() {
        let f = Fixture::new("squash-parent");
        let root = f.commit("root");
        f.write("a", "one");
        let child = f.commit("child");
        let head = child.clone();
        assert!(preview_squash(&f.0, &ids(&[&root])).is_err());
        assert!(squash_commits(&f.0, &ids(&[&child]), "x", "", &root, false).is_err());
        assert!(squash_commits(&f.0, &ids(&[&child]), "a\nb", "", &head, false).is_err());
        assert!(squash_commits(&f.0, &["--all".to_owned()], "x", "", &head, false).is_err());

        let preview = preview_squash(&f.0, &ids(&[&child])).unwrap();
        assert_eq!(preview.commits.len(), 2);
        assert_eq!(preview.descendants, 0);
        let result = squash_commits(&f.0, &ids(&[&child]), "root", "", &head, false).unwrap();
        assert_eq!(result.id, result.head);
        assert_eq!(f.run(&["rev-list", "--count", "HEAD"]), "1");
        assert_eq!(f.run(&["show", "HEAD:a"]), "one");

        // Merge commits and commits outside the current branch are not offered.
        f.run(&["checkout", "-qb", "topic"]);
        f.write("t", "topic");
        let topic = f.commit("topic");
        f.run(&["checkout", "-q", "main"]);
        f.write("m", "main");
        f.commit("main");
        assert!(preview_squash(&f.0, &ids(&[&topic])).is_err());
        f.run(&["merge", "-q", "--no-ff", "-m", "merge topic", "topic"]);
        let merge = f.run(&["rev-parse", "HEAD"]);
        assert!(preview_squash(&f.0, &ids(&[&merge])).is_err());
        f.write(".git/MERGE_HEAD", &merge);
        let main = f.run(&["rev-parse", "HEAD~1"]);
        assert!(squash_commits(&f.0, &ids(&[&main]), "busy", "", &merge, false).is_err());
    }

    #[test]
    fn asks_for_confirmation_when_the_commits_were_pushed() {
        let f = Fixture::new("squash-pushed");
        let remote = Fixture::new("squash-pushed-remote");
        remote.run(&["init", "-q", "--bare", "origin.git"]);
        f.run(&[
            "remote",
            "add",
            "origin",
            remote.0.join("origin.git").to_str().unwrap(),
        ]);
        f.commit("base");
        f.commit("shared");
        f.run(&["push", "-q", "origin", "main"]);
        let local = f.commit("local");
        let preview = preview_squash(&f.0, &ids(&[&local])).unwrap();
        assert_eq!(preview.pushed, ["origin/main"]);
        assert!(squash_commits(&f.0, &ids(&[&local]), "both", "", &local, false).is_err());
        assert_eq!(f.run(&["rev-parse", "HEAD"]), local);
        squash_commits(&f.0, &ids(&[&local]), "both", "", &local, true).unwrap();
        assert_eq!(f.run(&["rev-list", "--count", "HEAD"]), "2");
    }
}
