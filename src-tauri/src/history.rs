use crate::repository::{git, inspect_repository};
use crate::worktree::read_worktree;
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub commits: Vec<Commit>,
    pub refs: Vec<GitRef>,
    pub wip: Option<WorkInProgress>,
    pub has_more: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub id: String,
    pub parents: Vec<String>,
    pub subject: String,
    pub author: String,
    pub timestamp: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRef {
    pub name: String,
    pub kind: String,
    pub target: String,
    pub current: bool,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkInProgress {
    pub staged: usize,
    pub unstaged: usize,
    pub untracked: usize,
    pub conflicts: usize,
    pub parent: Option<String>,
}

fn output(path: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let result = git(path, args)?;
    if !result.status.success() {
        return Err(format!(
            "Impossibile leggere la cronologia Git: {}",
            String::from_utf8_lossy(&result.stderr).trim()
        ));
    }
    Ok(result.stdout)
}

pub fn read_history(path: &Path, limit: usize) -> Result<History, String> {
    let repository = inspect_repository(path)?;
    let path = Path::new(&repository.path);
    let limit = limit.clamp(1, 2000);
    let mut refs = Vec::new();
    let raw_refs = output(
        path,
        &[
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(objecttype)%00%(*objecttype)",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ],
    )?;
    let raw_refs = String::from_utf8_lossy(&raw_refs);
    for line in raw_refs.lines() {
        let fields: Vec<_> = line.split('\0').collect();
        if fields.len() != 5 {
            return Err("Risposta Git refs non valida.".into());
        }
        let (kind, name) = if let Some(name) = fields[0].strip_prefix("refs/heads/") {
            ("local", name)
        } else if let Some(name) = fields[0].strip_prefix("refs/remotes/") {
            ("remote", name)
        } else if let Some(name) = fields[0].strip_prefix("refs/tags/") {
            ("tag", name)
        } else {
            continue;
        };
        let target = if fields[3] == "commit" {
            fields[1].to_owned()
        } else if fields[4] == "commit" {
            fields[2].to_owned()
        } else if fields[3] == "tag" && fields[4] == "tag" {
            let peeled = git(
                path,
                &[
                    "rev-parse",
                    "--verify",
                    &format!("{}^{{commit}}", fields[0]),
                ],
            )?;
            if !peeled.status.success() {
                continue;
            }
            String::from_utf8_lossy(&peeled.stdout).trim().to_owned()
        } else {
            continue;
        };
        refs.push(GitRef {
            name: name.into(),
            kind: kind.into(),
            target,
            current: kind == "local" && repository.branch.as_deref() == Some(name),
        });
    }
    if let Some(head) = &repository.head {
        refs.push(GitRef {
            name: "HEAD".into(),
            kind: "head".into(),
            target: head.clone(),
            current: true,
        });
    }
    let mut commits = Vec::new();
    if repository.head.is_some() || !refs.is_empty() {
        let count = (limit + 1).to_string();
        let mut args = vec![
            "log",
            "--branches",
            "--remotes",
            "--tags",
            "--topo-order",
            "-z",
            "--no-show-signature",
            "--format=%H%x00%P%x00%s%x00%an%x00%at",
            "-n",
            &count,
        ];
        if repository.head.is_some() {
            args.push("HEAD");
        }
        args.push("--");
        let raw = output(path, &args)?;
        let mut fields: Vec<_> = raw.split(|byte| *byte == 0).collect();
        if fields.last() == Some(&&b""[..]) {
            fields.pop();
        }
        if fields.len() % 5 != 0 {
            return Err("Risposta Git log non valida.".into());
        }
        for chunk in fields.chunks_exact(5) {
            let string = |index| String::from_utf8_lossy(chunk[index]).into_owned();
            commits.push(Commit {
                id: string(0),
                parents: string(1).split_whitespace().map(str::to_owned).collect(),
                subject: string(2),
                author: string(3),
                timestamp: string(4)
                    .parse()
                    .map_err(|_| "Data del commit Git non valida.")?,
            });
        }
    }
    let has_more = commits.len() > limit;
    commits.truncate(limit);
    let wip = if repository.bare {
        None
    } else {
        let changes = read_worktree(path, false)?;
        let untracked = changes
            .unstaged
            .iter()
            .filter(|file| file.status == "untracked")
            .count();
        Some(WorkInProgress {
            staged: changes.staged.len(),
            unstaged: changes.unstaged.len() - untracked,
            untracked,
            conflicts: changes.conflicts.len(),
            parent: repository.head,
        })
    };
    Ok(History {
        commits,
        refs,
        wip,
        has_more,
    })
}

pub fn search_commits(path: &Path, query: &str) -> Result<Vec<Commit>, String> {
    let repo = inspect_repository(path)?;
    let root = Path::new(&repo.path);
    let query = query.trim();
    if query.is_empty() {
        return Ok(vec![]);
    }
    if query.contains('\0') || query.len() > 1000 {
        return Err("Testo di ricerca non valido.".into());
    }
    let mut found = Vec::new();
    let mut searches = vec![
        vec!["--grep".to_owned(), query.into()],
        vec!["--author".to_owned(), query.into()],
    ];
    if query.len() >= 4 && query.len() <= 64 && query.bytes().all(|b| b.is_ascii_hexdigit()) {
        let resolved = git(
            root,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("{query}^{{commit}}"),
            ],
        )?;
        if resolved.status.success() {
            searches.push(vec![
                String::from_utf8_lossy(&resolved.stdout).trim().into(),
            ]);
        }
    }
    for search in searches {
        let mut args = vec![
            "log",
            "--regexp-ignore-case",
            "--fixed-strings",
            "-z",
            "--no-show-signature",
            "--format=%H%x00%P%x00%s%x00%an%x00%at",
            "-n",
            "100",
        ];
        if search[0].starts_with("--") {
            args.extend(["--branches", "--remotes", "--tags"]);
            if repo.head.is_some() {
                args.push("HEAD");
            }
        }
        args.extend(search.iter().map(String::as_str));
        args.push("--");
        let raw = output(root, &args)?;
        let mut fields: Vec<_> = raw.split(|b| *b == 0).collect();
        if fields.last() == Some(&&b""[..]) {
            fields.pop();
        }
        if fields.len() % 5 != 0 {
            return Err("Risposta Git log non valida.".into());
        }
        for c in fields.chunks_exact(5) {
            let s = |i| String::from_utf8_lossy(c[i]).into_owned();
            if !found.iter().any(|commit: &Commit| commit.id == s(0)) {
                found.push(Commit {
                    id: s(0),
                    parents: s(1).split_whitespace().map(str::to_owned).collect(),
                    subject: s(2),
                    author: s(3),
                    timestamp: s(4).parse().map_err(|_| "Data commit non valida.")?,
                });
            }
        }
    }
    found.sort_by(|a, b| b.timestamp.cmp(&a.timestamp).then(a.id.cmp(&b.id)));
    found.truncate(100);
    Ok(found)
}

#[cfg(test)]
mod search_tests {
    use super::*;
    use crate::test_support::Fixture;
    #[test]
    fn searches_full_messages_authors_and_sha_beyond_graph_page() {
        let f = Fixture::new("search");
        assert!(search_commits(&f.0, "anything").unwrap().is_empty());
        let first = f.commit("Unique [literal]\n\nBody needle");
        for _ in 0..3 {
            f.commit("later");
        }
        assert_eq!(read_history(&f.0, 1).unwrap().commits.len(), 1);
        for query in ["[LITERAL]", "body NEEDLE", &first[..9], &first] {
            let found = search_commits(&f.0, query).unwrap();
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].id, first);
        }
        assert_eq!(search_commits(&f.0, "Gitilla Test").unwrap().len(), 4);
        assert!(search_commits(&f.0, "missing").unwrap().is_empty());
        assert!(search_commits(&f.0, " ").unwrap().is_empty());
        assert!(search_commits(&f.0, "bad\0query").is_err());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };
    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "gitilla-history-{}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path.canonicalize().unwrap())
        }
        fn run(&self, args: &[&str]) -> String {
            String::from_utf8(output(&self.0, args).unwrap())
                .unwrap()
                .trim()
                .to_owned()
        }
        fn init(&self) {
            self.run(&["init", "--initial-branch=main"]);
            for (key, value) in [
                ("user.name", "Gitilla Test"),
                ("user.email", "test@example.invalid"),
                ("commit.gpgsign", "false"),
                ("tag.gpgsign", "false"),
                ("core.hooksPath", "/dev/null"),
            ] {
                self.run(&["config", key, value]);
            }
        }
        fn commit(&self, message: &str) -> String {
            self.run(&["add", "--all"]);
            self.run(&["commit", "--allow-empty", "-m", message]);
            self.run(&["rev-parse", "HEAD"])
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn reads_merge_parents_all_refs_and_peeled_tags_with_pagination() {
        let repo = Fixture::new();
        repo.init();
        let initial = repo.commit("inizio è 🦑");
        repo.run(&["checkout", "-b", "feature"]);
        let feature = repo.commit("feature");
        repo.run(&["checkout", "main"]);
        let main = repo.commit("main");
        repo.run(&["merge", "--no-ff", "feature", "-m", "merge"]);
        let merge = repo.run(&["rev-parse", "HEAD"]);
        repo.run(&["tag", "light", &initial]);
        repo.run(&["tag", "-a", "annotated", "-m", "annotated", &feature]);
        repo.run(&["update-ref", "refs/remotes/origin/main", &main]);
        fs::write(repo.0.join("stashed"), "work in stash").unwrap();
        repo.run(&[
            "stash",
            "push",
            "--include-untracked",
            "-m",
            "not branch history",
        ]);
        let history = read_history(&repo.0, 100).unwrap();
        assert_eq!(history.commits.len(), 4);
        assert_eq!(history.commits[0].id, merge);
        assert_eq!(
            history.commits[0].parents,
            vec![main.clone(), feature.clone()]
        );
        assert!(
            history
                .commits
                .iter()
                .any(|c| c.id == initial && c.subject == "inizio è 🦑")
        );
        assert!(
            history
                .refs
                .iter()
                .any(|r| r.name == "annotated" && r.kind == "tag" && r.target == feature)
        );
        assert!(
            history
                .refs
                .iter()
                .any(|r| r.name == "light" && r.target == initial)
        );
        assert!(
            history
                .refs
                .iter()
                .any(|r| r.name == "origin/main" && r.kind == "remote" && r.target == main)
        );
        assert!(history.refs.iter().any(|r| r.name == "main" && r.current));
        let limited = read_history(&repo.0, 0).unwrap();
        assert_eq!(limited.commits.len(), 1);
        assert!(limited.has_more);
        assert!(!history.has_more);
    }

    #[test]
    fn includes_detached_commits_and_linked_worktree_head() {
        let repo = Fixture::new();
        repo.init();
        repo.commit("initial");
        repo.run(&["checkout", "--detach"]);
        let detached = repo.commit("detached");
        let history = read_history(&repo.0, 20).unwrap();
        assert_eq!(history.commits[0].id, detached);
        assert!(
            history
                .refs
                .iter()
                .any(|r| r.kind == "head" && r.target == detached)
        );
        assert!(!history.refs.iter().any(|r| r.kind == "local" && r.current));
        repo.run(&["worktree", "add", "-b", "linked", "linked"]);
        let linked = read_history(&repo.0.join("linked"), 20).unwrap();
        assert!(linked.refs.iter().any(|r| r.name == "linked" && r.current));
        assert_eq!(
            linked.wip.unwrap().parent.as_deref(),
            Some(detached.as_str())
        );
    }

    #[test]
    fn handles_unborn_and_bare_repositories_and_rejects_non_repository() {
        let repo = Fixture::new();
        assert!(read_history(&repo.0, 20).is_err());
        repo.init();
        fs::write(repo.0.join("new"), "new").unwrap();
        let empty = read_history(&repo.0, 20).unwrap();
        assert!(empty.commits.is_empty());
        assert!(empty.refs.is_empty());
        let wip = empty.wip.unwrap();
        assert!(wip.parent.is_none());
        assert_eq!(wip.untracked, 1);
        let commit = repo.commit("initial");
        let bare = Fixture::new();
        bare.run(&["clone", "--bare", repo.0.to_str().unwrap(), "."]);
        let history = read_history(&bare.0, 20).unwrap();
        assert!(history.wip.is_none());
        assert_eq!(history.commits[0].id, commit);
        let unborn_bare = Fixture::new();
        unborn_bare.run(&["init", "--bare", "--initial-branch=main"]);
        assert!(read_history(&unborn_bare.0, 20).unwrap().commits.is_empty());
    }

    #[test]
    fn counts_staged_unstaged_untracked_and_rename_without_writes() {
        let repo = Fixture::new();
        repo.init();
        fs::write(repo.0.join("old"), "old").unwrap();
        fs::write(repo.0.join("tracked"), "original").unwrap();
        let head = repo.commit("initial");
        repo.run(&["mv", "old", "nuovo è\nname"]);
        fs::write(repo.0.join("tracked"), "updated").unwrap();
        fs::write(repo.0.join("untracked è\nname"), "new").unwrap();
        let before_index = fs::read(repo.0.join(".git/index")).unwrap();
        let wip = read_history(&repo.0, 20).unwrap().wip.unwrap();
        assert_eq!(
            (wip.staged, wip.unstaged, wip.untracked, wip.conflicts),
            (1, 1, 1, 0)
        );
        assert_eq!(wip.parent.as_deref(), Some(head.as_str()));
        assert_eq!(before_index, fs::read(repo.0.join(".git/index")).unwrap());
    }

    #[test]
    fn counts_real_merge_conflict_separately() {
        let repo = Fixture::new();
        repo.init();
        fs::write(repo.0.join("file"), "initial\n").unwrap();
        repo.commit("initial");
        repo.run(&["checkout", "-b", "feature"]);
        fs::write(repo.0.join("file"), "feature\n").unwrap();
        repo.commit("feature");
        repo.run(&["checkout", "main"]);
        fs::write(repo.0.join("file"), "main\n").unwrap();
        repo.commit("main");
        assert!(
            !git(&repo.0, &["merge", "feature"])
                .unwrap()
                .status
                .success()
        );
        let wip = read_history(&repo.0, 20).unwrap().wip.unwrap();
        assert_eq!(
            (wip.staged, wip.unstaged, wip.untracked, wip.conflicts),
            (0, 0, 0, 1)
        );
    }
}
