use crate::repository::{git, git_with_stdin, inspect_repository};
use crate::worktree::read_worktree;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub commits: Vec<Commit>,
    pub refs: Vec<GitRef>,
    pub wip: Option<WorkInProgress>,
    pub has_more: bool,
    pub github_repository: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub id: String,
    pub parents: Vec<String>,
    pub subject: String,
    pub author: String,
    pub author_email: String,
    pub timestamp: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRef {
    pub name: String,
    pub kind: String,
    pub target: String,
    pub current: bool,
    /// Tags only: the tag is an object with its own message, not just a name for the commit.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub annotated: bool,
    /// Local branches only: the remote-tracking branch it tracks, as `<remote>/<branch>`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream: Option<String>,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkInProgress {
    pub staged: usize,
    pub unstaged: usize,
    pub untracked: usize,
    pub conflicts: usize,
    /// Distinct paths across all groups: a file both staged and unstaged counts once.
    pub files: usize,
    pub added: usize,
    pub removed: usize,
    pub parent: Option<String>,
}

fn read_wip_diffstat(path: &Path, has_head: bool) -> (usize, usize) {
    let args: &[&str] = if has_head {
        &["diff", "--numstat", "HEAD"]
    } else {
        &["diff", "--numstat", "--cached"]
    };
    let Ok(bytes) = output(path, args) else {
        return (0, 0);
    };
    let text = String::from_utf8_lossy(&bytes);
    let mut added = 0usize;
    let mut removed = 0usize;
    for line in text.lines() {
        let mut cols = line.split('\t');
        if let (Some(a), Some(r)) = (cols.next(), cols.next()) {
            if let (Ok(a_num), Ok(r_num)) = (a.parse::<usize>(), r.parse::<usize>()) {
                added = added.saturating_add(a_num);
                removed = removed.saturating_add(r_num);
            }
        }
    }
    (added, removed)
}

fn output(path: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let result = git(path, args)?;
    if !result.status.success() {
        return Err(app_error!("history.error.readFailed", error = String::from_utf8_lossy(&result.stderr).trim()));
    }
    Ok(result.stdout)
}

fn output_with_stdin(path: &Path, args: &[&str], input: &str) -> Result<Vec<u8>, String> {
    let result = git_with_stdin(path, args, input.as_bytes())?;
    if !result.status.success() {
        return Err(app_error!("history.error.readFailed", error = String::from_utf8_lossy(&result.stderr).trim()));
    }
    Ok(result.stdout)
}

#[cfg(test)]
pub fn read_history(path: &Path, limit: usize) -> Result<History, String> {
    read_visible_history(path, limit, true, false)
}

fn parse_commits(raw: &[u8]) -> Result<Vec<(Commit, i64)>, String> {
    let mut fields: Vec<_> = raw.split(|byte| *byte == 0).collect();
    if fields.last() == Some(&&b""[..]) {
        fields.pop();
    }
    if fields.len() % 7 != 0 {
        return Err(app_error!("history.error.invalidLogResponse"));
    }
    fields
        .chunks_exact(7)
        .map(|chunk| {
            let string = |index| String::from_utf8_lossy(chunk[index]).into_owned();
            Ok((
                Commit {
                    id: string(0),
                    parents: string(1).split_whitespace().map(str::to_owned).collect(),
                    subject: string(2),
                    author: string(3),
                    author_email: string(4),
                    timestamp: string(5)
                        .parse()
                        .map_err(|_| app_error!("history.error.invalidCommitDate"))?,
                },
                string(6)
                    .parse()
                    .map_err(|_| app_error!("history.error.invalidCommitDate"))?,
            ))
        })
        .collect()
}

#[cfg(test)]
pub fn read_visible_history(
    path: &Path,
    limit: usize,
    show_tags: bool,
    show_stashes: bool,
) -> Result<History, String> {
    read_filtered_history(path, limit, show_tags, show_stashes, &[])
}

#[cfg(test)]
pub fn read_filtered_history(
    path: &Path,
    limit: usize,
    show_tags: bool,
    show_stashes: bool,
    hidden_branches: &[String],
) -> Result<History, String> {
    read_history_revealing(path, limit, show_tags, show_stashes, hidden_branches, None)
}

const MAX_COMMITS: usize = 20_000;
/// Rows loaded past a revealed commit, so it doesn't land on the last line of the graph.
const REVEAL_MARGIN: usize = 200;

/// Reads the graph page; with `reveal`, the page grows until it includes that commit.
/// Every `git log --date-order` walks the whole history before printing, so one long read
/// costs about as much as a short one, while growing the page step by step repeats the walk.
pub fn read_history_revealing(
    path: &Path,
    limit: usize,
    show_tags: bool,
    show_stashes: bool,
    hidden_branches: &[String],
    reveal: Option<&str>,
) -> Result<History, String> {
    let repository = inspect_repository(path)?;
    let path = Path::new(&repository.path);
    let limit = limit.clamp(1, MAX_COMMITS);
    let mut refs = Vec::new();
    let raw_refs = output(
        path,
        &[
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(objecttype)%00%(*objecttype)%00%(upstream)",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ],
    )?;
    let raw_refs = String::from_utf8_lossy(&raw_refs);
    for line in raw_refs.lines() {
        let fields: Vec<_> = line.split('\0').collect();
        if fields.len() != 6 {
            return Err(app_error!("history.error.invalidRefsResponse"));
        }
        let (kind, name) = if let Some(name) = fields[0].strip_prefix("refs/heads/") {
            ("local", name)
        } else if let Some(name) = fields[0].strip_prefix("refs/remotes/") {
            // `<remote>/HEAD` only points at the remote's default branch, which is already listed.
            if name.ends_with("/HEAD") {
                continue;
            }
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
            annotated: kind == "tag" && fields[3] == "tag",
            upstream: (kind == "local")
                .then(|| fields[5].strip_prefix("refs/remotes/").map(str::to_owned))
                .flatten(),
        });
    }
    if let Some(head) = &repository.head {
        refs.push(GitRef {
            name: "HEAD".into(),
            kind: "head".into(),
            target: head.clone(),
            current: true,
            annotated: false,
            upstream: None,
        });
    }
    let stashes = if show_stashes {
        crate::stash::read_stashes(path)?
            .into_iter()
            .filter(|stash| {
                // A stash belongs to the branch it was made on; hiding that branch hides its stashes too.
                stash_branch(&stash.message)
                    .is_none_or(|branch| !hidden_branches.contains(&format!("local:{branch}")))
            })
            .collect()
    } else {
        Vec::new()
    };
    refs.extend(stashes.iter().map(|stash| GitRef {
        name: stash.selector.clone(),
        kind: "stash".into(),
        target: stash.id.clone(),
        current: false,
        annotated: false,
        upstream: None,
    }));
    let mut seen_roots = HashSet::new();
    let roots: Vec<_> = refs
        .iter()
        .filter(|reference| match reference.kind.as_str() {
            "local" | "remote" => {
                !hidden_branches.contains(&format!("{}:{}", reference.kind, reference.name))
            }
            "tag" => show_tags,
            _ => false,
        })
        .map(|reference| reference.target.as_str())
        .filter(|target| seen_roots.insert(*target))
        .collect();
    let show_head = repository.head.is_some()
        && repository
            .branch
            .as_ref()
            .is_none_or(|branch| !hidden_branches.contains(&format!("local:{branch}")));
    let mut commits = Vec::new();
    if show_head || !roots.is_empty() || !stashes.is_empty() {
        let count = (if reveal.is_some() { MAX_COMMITS } else { limit } + 1).to_string();
        // Pass starting revisions on stdin so repositories with many refs never hit OS
        // command-line length limits (e.g. 32 KiB on Windows, os error 206).
        let mut revisions = String::new();
        for root in roots {
            revisions.push_str(root);
            revisions.push('\n');
        }
        // Walk stash bases normally, but never walk their index/untracked parents.
        for stash in &stashes {
            revisions.push_str(&stash.id);
            revisions.push_str("^1\n");
        }
        if show_head {
            if let Some(head) = &repository.head {
                if seen_roots.insert(head.as_str()) {
                    revisions.push_str(head);
                    revisions.push('\n');
                }
            }
        }
        let args = [
            "log",
            "--date-order",
            "-z",
            "--no-show-signature",
            "--format=%H%x00%P%x00%s%x00%an%x00%ae%x00%at%x00%ct",
            "-n",
            &count,
            "--stdin",
            "--",
        ];
        commits = parse_commits(&output_with_stdin(path, &args, &revisions)?)?;
        if !stashes.is_empty() {
            let mut stash_revisions = String::new();
            for stash in &stashes {
                stash_revisions.push_str(&stash.id);
                stash_revisions.push('\n');
            }
            let args = [
                "log",
                "--no-walk",
                "--date-order",
                "-z",
                "--no-show-signature",
                "--format=%H%x00%P%x00%s%x00%an%x00%ae%x00%at%x00%ct",
                "--stdin",
                "--",
            ];
            let snapshots = parse_commits(&output_with_stdin(path, &args, &stash_revisions)?)?;
            for (mut snapshot, date) in snapshots {
                snapshot.parents.truncate(1);
                if commits.iter().any(|(commit, _)| commit.id == snapshot.id) {
                    continue;
                }
                let index = commits
                    .iter()
                    .position(|(commit, commit_date)| {
                        *commit_date < date || snapshot.parents.contains(&commit.id)
                    })
                    .unwrap_or(commits.len());
                commits.insert(index, (snapshot, date));
            }
        }
    }
    let limit = reveal
        .and_then(|id| commits.iter().position(|(commit, _)| commit.id == id))
        .map_or(limit, |index| {
            limit.max(index + 1 + REVEAL_MARGIN).min(MAX_COMMITS)
        });
    let has_more = commits.len() > limit;
    commits.truncate(limit);
    let commits = commits.into_iter().map(|(commit, _)| commit).collect();
    let wip = if repository.bare {
        None
    } else {
        let changes = read_worktree(path, false)?;
        let untracked = changes
            .unstaged
            .iter()
            .filter(|file| file.status == "untracked")
            .count();
        let files = changes
            .staged
            .iter()
            .chain(&changes.unstaged)
            .chain(&changes.conflicts)
            .map(|file| file.path.as_str())
            .collect::<std::collections::HashSet<_>>()
            .len();
        let (added, removed) = if files > 0 {
            read_wip_diffstat(path, repository.head.is_some())
        } else {
            (0, 0)
        };
        Some(WorkInProgress {
            staged: changes.staged.len(),
            unstaged: changes.unstaged.len() - untracked,
            untracked,
            conflicts: changes.conflicts.len(),
            files,
            added,
            removed,
            parent: repository.head,
        })
    };
    Ok(History {
        commits,
        refs,
        wip,
        has_more,
        github_repository: github_repository(path),
    })
}

fn stash_branch(message: &str) -> Option<&str> {
    let rest = message
        .strip_prefix("WIP on ")
        .or_else(|| message.strip_prefix("On "))?;
    rest.split_once(':').map(|(branch, _)| branch)
}

fn github_repository(path: &Path) -> Option<String> {
    let remotes = git(path, &["config", "--get-regexp", "^remote\\..*\\.url$"]).ok()?;
    if !remotes.status.success() { return None; }
    let raw = String::from_utf8_lossy(&remotes.stdout);
    let urls: Vec<_> = raw.lines().filter_map(|line| line.split_once(' ')).collect();
    let (_, url) = urls.iter().find(|(key, _)| *key == "remote.origin.url").or_else(|| urls.first())?;
    github_slug(url)
}

fn github_slug(url: &str) -> Option<String> {
    // Only return public GitHub coordinates, never remote credentials or local paths.
    let path = url.strip_prefix("git@github.com:")
        .or_else(|| url.strip_prefix("https://github.com/"))
        .or_else(|| url.strip_prefix("ssh://git@github.com/"))?;
    let path = path.trim_end_matches('/').strip_suffix(".git").unwrap_or(path.trim_end_matches('/'));
    let parts: Vec<_> = path.split('/').collect();
    if parts.len() != 2 || parts.iter().any(|part| part.is_empty() || *part == "." || *part == ".." || !part.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))) { return None; }
    Some(path.to_owned())
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchFilters {
    pub author: String,
    pub message: String,
    pub path: String,
    pub code: String,
    pub since: String,
    pub until: String,
    pub branch: String,
}

#[cfg(test)]
pub fn search_commits(path: &Path, query: &str) -> Result<Vec<Commit>, String> {
    search_commits_filtered(path, query, &SearchFilters::default())
}

fn is_date(value: &str) -> bool {
    let b = value.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

fn search_pathspecs(raw: &str) -> Vec<String> {
    let normalized = raw.replace('\\', "/");
    let mut trimmed = normalized.trim();
    if trimmed.starts_with(":(") {
        return vec![trimmed.to_owned()];
    }
    while let Some(rest) = trimmed.strip_prefix("./") {
        trimmed = rest;
    }
    trimmed = trimmed.trim_matches('/');
    if trimmed.is_empty() || trimmed == "." {
        return vec![];
    }
    if trimmed.contains('*') || trimmed.contains('?') {
        return vec![
            format!(":(icase,glob)**/{trimmed}"),
            format!(":(icase,glob)**/{trimmed}/**"),
        ];
    }
    let mut escaped = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        if matches!(ch, '\\' | '[' | ']') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    vec![
        format!(":(icase,glob)**/*{escaped}*"),
        format!(":(icase,glob)**/*{escaped}*/**"),
    ]
}

pub fn search_commits_filtered(
    path: &Path,
    query: &str,
    filters: &SearchFilters,
) -> Result<Vec<Commit>, String> {
    let repo = inspect_repository(path)?;
    let root = Path::new(&repo.path);
    let query = query.trim();
    let f = |value: &str| value.trim().to_owned();
    let (author, text, file, code, since, until, branch) = (
        f(&filters.author),
        f(&filters.message),
        f(&filters.path),
        f(&filters.code),
        f(&filters.since),
        f(&filters.until),
        f(&filters.branch),
    );
    let all = [query, &author, &text, &file, &code, &since, &until, &branch];
    if all.iter().all(|value| value.is_empty()) {
        return Ok(vec![]);
    }
    if all.iter().any(|value| value.contains('\0') || value.len() > 1000) {
        return Err(app_error!("history.error.invalidSearchText"));
    }
    if [&since, &until].iter().any(|value| !value.is_empty() && !is_date(value)) {
        return Err(app_error!("history.error.invalidSearchDate"));
    }
    let mut filter_args = Vec::new();
    if !author.is_empty() {
        filter_args.push(format!("--author={author}"));
    }
    if !text.is_empty() {
        filter_args.extend(["--all-match".to_owned(), format!("--grep={text}")]);
    }
    if !code.is_empty() {
        filter_args.push(format!("-S{code}"));
    }
    if !since.is_empty() {
        filter_args.push(format!("--since={since} 00:00:00"));
    }
    if !until.is_empty() {
        filter_args.push(format!("--until={until} 23:59:59"));
    }
    let revisions: Vec<String> = if branch.is_empty() {
        let mut revisions: Vec<String> = ["--branches", "--remotes", "--tags"].map(String::from).into();
        if repo.head.is_some() {
            revisions.push("HEAD".into());
        }
        revisions
    } else {
        if branch.starts_with('-') {
            return Err(app_error!("history.error.searchBranchNotFound"));
        }
        let resolved = git(
            root,
            &["rev-parse", "--verify", "--quiet", &format!("{branch}^{{commit}}")],
        )?;
        if !resolved.status.success() {
            return Err(app_error!("history.error.searchBranchNotFound"));
        }
        vec![String::from_utf8_lossy(&resolved.stdout).trim().into()]
    };
    let mut found = Vec::new();
    // Free text matches message, author or SHA; filters narrow every variant.
    let mut searches = if query.is_empty() {
        vec![vec![]]
    } else {
        vec![
            vec!["--all-match".to_owned(), format!("--grep={query}")],
            vec![format!("--author={query}")],
        ]
    };
    let author_variant = searches.len() - 1;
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
                "--no-walk".into(),
                String::from_utf8_lossy(&resolved.stdout).trim().into(),
            ]);
        }
    }
    for (index, mut search) in searches.into_iter().enumerate() {
        // Git ORs repeated --author patterns, so the free-text author check is applied here.
        let author_query = (!query.is_empty() && index == author_variant && !author.is_empty())
            .then(|| query.to_lowercase());
        if author_query.is_some() {
            search.clear();
        }
        let mut args = vec![
            "log",
            "--regexp-ignore-case",
            "--fixed-strings",
            "-z",
            "--no-show-signature",
            "--format=%H%x00%P%x00%s%x00%an%x00%ae%x00%at",
            "-n",
            "100",
        ];
        args.extend(filter_args.iter().map(String::as_str));
        args.extend(search.iter().map(String::as_str));
        if search.first().map_or(true, |arg| arg != "--no-walk") {
            args.extend(revisions.iter().map(String::as_str));
        }
        args.push("--");
        let pathspecs = search_pathspecs(&file);
        args.extend(pathspecs.iter().map(String::as_str));
        let raw = output(root, &args)?;
        let mut fields: Vec<_> = raw.split(|b| *b == 0).collect();
        if fields.last() == Some(&&b""[..]) {
            fields.pop();
        }
        if fields.len() % 6 != 0 {
            return Err(app_error!("history.error.invalidLogResponse"));
        }
        for c in fields.chunks_exact(6) {
            let s = |i| String::from_utf8_lossy(c[i]).into_owned();
            if author_query.as_ref().is_some_and(|q| {
                !format!("{} <{}>", s(3), s(4)).to_lowercase().contains(q.as_str())
            }) {
                continue;
            }
            if !found.iter().any(|commit: &Commit| commit.id == s(0)) {
                found.push(Commit {
                    id: s(0),
                    parents: s(1).split_whitespace().map(str::to_owned).collect(),
                    subject: s(2),
                    author: s(3),
                    author_email: s(4),
                    timestamp: s(5).parse().map_err(|_| app_error!("commitDetails.error.invalidCommitDate"))?,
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

    #[test]
    fn advanced_filters_combine_with_free_text() {
        let f = Fixture::new("advanced-search");
        f.write("a.txt", "needle\n");
        let alpha = f.commit("fix alpha");
        f.run(&[
            "commit",
            "--allow-empty",
            "--author=Mario Rossi <mario@example.invalid>",
            "-m",
            "fix beta",
        ]);
        let beta = f.run(&["rev-parse", "HEAD"]);
        f.write("b.txt", "other\n");
        let docs = f.commit("docs");
        f.run(&["checkout", "-q", "-b", "side", &alpha]);
        let side = f.commit("side fix");
        f.run(&["checkout", "-q", "main"]);
        let ids = |query: &str, filters: SearchFilters| -> Vec<String> {
            let mut ids: Vec<_> = search_commits_filtered(&f.0, query, &filters)
                .unwrap()
                .into_iter()
                .map(|c| c.id)
                .collect();
            ids.sort();
            ids
        };
        let sorted = |mut v: Vec<&String>| {
            v.sort();
            v.into_iter().cloned().collect::<Vec<_>>()
        };
        let by = |field: fn(&mut SearchFilters) -> &mut String, value: &str| {
            let mut filters = SearchFilters::default();
            *field(&mut filters) = value.into();
            filters
        };
        assert_eq!(ids("", by(|f| &mut f.author, "MARIO")), [beta.clone()]);
        assert_eq!(
            ids("", by(|f| &mut f.message, "fix")),
            sorted(vec![&alpha, &beta, &side])
        );
        let mut main_fixes = by(|f| &mut f.message, "fix");
        main_fixes.branch = "main".into();
        assert_eq!(ids("", main_fixes), sorted(vec![&alpha, &beta]));
        assert_eq!(ids("", by(|f| &mut f.path, "a.txt")), [alpha.clone()]);
        std::fs::create_dir_all(f.0.join("src/components")).unwrap();
        f.write("src/components/App.tsx", "export default function App() {}\n");
        let nested = f.commit("add nested app");
        assert_eq!(ids("", by(|f| &mut f.path, "app.tsx")), [nested.clone()]);
        assert_eq!(ids("", by(|f| &mut f.path, "src/components")), [nested.clone()]);
        assert_eq!(ids("", by(|f| &mut f.path, "./src")), [nested.clone()]);
        assert_eq!(ids("", by(|f| &mut f.path, "./src/components/App.tsx")), [nested.clone()]);
        assert_eq!(ids("", by(|f| &mut f.path, "components")), [nested.clone()]);
        assert_eq!(ids("", by(|f| &mut f.path, "*.tsx")), [nested.clone()]);
        assert_eq!(ids("", by(|f| &mut f.code, "needle")), [alpha.clone()]);
        assert_eq!(ids("beta", by(|f| &mut f.author, "mario")), [beta.clone()]);
        assert!(ids("alpha", by(|f| &mut f.author, "mario")).is_empty());
        assert!(ids("mario", by(|f| &mut f.author, "gitilla")).is_empty());
        assert!(ids(&docs[..10], by(|f| &mut f.message, "fix")).is_empty());
        assert_eq!(
            ids(&docs[..10], by(|f| &mut f.path, "b.txt")),
            [docs.clone()]
        );
        assert!(ids("", by(|f| &mut f.since, "2099-01-01")).is_empty());
        assert!(ids("", by(|f| &mut f.until, "2000-01-01")).is_empty());
        assert_eq!(ids("", by(|f| &mut f.since, "2000-01-01")).len(), 5);
        for filters in [
            by(|f| &mut f.since, "ieri"),
            by(|f| &mut f.branch, "-x"),
            by(|f| &mut f.branch, "missing"),
        ] {
            assert!(search_commits_filtered(&f.0, "", &filters).is_err());
        }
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
            Self(crate::repository::canonical(&path).unwrap())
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
    fn history_and_search_expose_author_email_and_only_safe_github_coordinates() {
        let repo = Fixture::new();
        repo.init();
        repo.run(&["commit", "--allow-empty", "--author=Other Author <author@example.com>", "-m", "avatar test"]);
        repo.run(&["remote", "add", "origin", "git@github.com:team/project.git"]);
        let history = read_history(&repo.0, 20).unwrap();
        assert_eq!(history.github_repository.as_deref(), Some("team/project"));
        assert_eq!(history.commits[0].author_email, "author@example.com");
        assert_eq!(search_commits(&repo.0, "avatar test").unwrap()[0].author_email, "author@example.com");
        for url in ["https://github.com/team/project.git", "ssh://git@github.com/team/project.git/"] {
            assert_eq!(github_slug(url).as_deref(), Some("team/project"));
        }
        for url in ["https://github.com.evil.test/team/project", "https://token@github.com/team/project.git", "git@github.com:../secret", "git@github.com:team/repo?token=secret", "/tmp/repo"] {
            assert!(github_slug(url).is_none());
        }
        repo.run(&["remote", "set-url", "origin", "https://gitlab.com/team/project.git"]);
        assert!(read_history(&repo.0, 20).unwrap().github_repository.is_none());
    }

    #[test]
    fn remote_head_alias_is_not_listed() {
        let repo = Fixture::new();
        repo.init();
        let main = repo.commit("base");
        repo.run(&["update-ref", "refs/remotes/origin/main", &main]);
        repo.run(&["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
        let names: Vec<_> = read_history(&repo.0, 20)
            .unwrap()
            .refs
            .into_iter()
            .filter(|reference| reference.kind == "remote")
            .map(|reference| reference.name)
            .collect();
        assert_eq!(names, ["origin/main"]);
    }

    #[test]
    fn stacked_branches_stay_visible_after_checkout() {
        let repo = Fixture::new();
        repo.init();
        repo.commit("base");
        repo.run(&["branch", "-m", "master"]);
        repo.run(&["remote", "add", "origin", "."]);
        for name in ["A", "B"] {
            repo.run(&["checkout", "-b", name]);
            let tip = repo.commit(name);
            repo.run(&["update-ref", &format!("refs/remotes/origin/{name}"), &tip]);
            repo.run(&["branch", "--set-upstream-to", &format!("origin/{name}"), name]);
        }
        for branch in ["A", "B", "A"] {
            repo.run(&["checkout", branch]);
            let history = read_history(&repo.0, 200).unwrap();
            assert_eq!(history.commits.len(), 3);
            assert_eq!(history.commits[0].subject, "B");
            for name in ["master", "A", "B", "origin/A", "origin/B"] {
                assert!(history.refs.iter().any(|reference| reference.name == name));
            }
        }
    }

    #[test]
    fn hidden_branches_remove_only_exclusive_history_and_keep_refs_for_restoring() {
        let repo = Fixture::new();
        repo.init();
        let base = repo.commit("base");
        repo.run(&["checkout", "-b", "feature"]);
        let feature = repo.commit("feature only");
        repo.run(&["update-ref", "refs/remotes/origin/feature", &feature]);
        repo.run(&["checkout", "main"]);
        let head = repo.commit("working branch");
        let hidden = vec!["local:feature".into(), "remote:origin/feature".into()];
        let history = read_filtered_history(&repo.0, 20, false, false, &hidden).unwrap();
        assert!(history.commits.iter().any(|commit| commit.id == base));
        assert!(history.commits.iter().any(|commit| commit.id == head));
        assert!(!history.commits.iter().any(|commit| commit.id == feature));
        assert!(
            history
                .refs
                .iter()
                .any(|reference| reference.name == "feature")
        );
        let remote_visible =
            read_filtered_history(&repo.0, 20, false, false, &hidden[..1]).unwrap();
        assert!(
            remote_visible
                .commits
                .iter()
                .any(|commit| commit.id == feature)
        );
        let limited = read_filtered_history(&repo.0, 1, false, false, &hidden).unwrap();
        assert_eq!(limited.commits.len(), 1);
        assert!(limited.has_more);
        repo.run(&["merge", "--no-ff", "feature", "-m", "merge feature"]);
        let merged = read_filtered_history(&repo.0, 20, false, false, &hidden).unwrap();
        assert!(merged.commits.iter().any(|commit| commit.id == feature));
        assert_eq!(merged.commits[0].parents.len(), 2);
    }

    #[test]
    fn hidden_branches_hide_their_stashes() {
        let repo = Fixture::new();
        repo.init();
        repo.commit("base");
        repo.run(&["checkout", "-b", "feature"]);
        fs::write(repo.0.join("file.txt"), "feature").unwrap();
        let tip = repo.commit("feature only");
        fs::write(repo.0.join("file.txt"), "stashed on feature").unwrap();
        repo.run(&["stash", "push", "-m", "feature work"]);
        repo.run(&["checkout", "main"]);
        let hidden = vec!["local:feature".into()];
        let history = read_filtered_history(&repo.0, 20, false, true, &hidden).unwrap();
        assert!(!history.commits.iter().any(|commit| commit.id == tip));
        assert!(!history.refs.iter().any(|reference| reference.kind == "stash"));
        let shown = read_filtered_history(&repo.0, 20, false, true, &[]).unwrap();
        assert!(shown.refs.iter().any(|reference| reference.kind == "stash"));
        assert_eq!(stash_branch("WIP on fix/a: 123 subject"), Some("fix/a"));
        assert_eq!(stash_branch("On dev: codex: keep"), Some("dev"));
        assert_eq!(stash_branch("autostash"), None);
    }

    #[test]
    fn hiding_current_branch_does_not_keep_its_history_through_head() {
        let repo = Fixture::new();
        repo.init();
        let base = repo.commit("base");
        repo.run(&["checkout", "-b", "feature"]);
        let tip = repo.commit("feature only");
        let hidden = vec!["local:feature".into()];
        let history = read_filtered_history(&repo.0, 20, false, false, &hidden).unwrap();
        assert_eq!(history.commits.len(), 1);
        assert_eq!(history.commits[0].id, base);
        assert!(
            history
                .refs
                .iter()
                .any(|reference| reference.kind == "head" && reference.target == tip)
        );

        let all_hidden = vec!["local:feature".into(), "local:main".into()];
        assert!(
            read_filtered_history(&repo.0, 20, false, false, &all_hidden)
                .unwrap()
                .commits
                .is_empty()
        );

        repo.run(&["update-ref", "refs/remotes/origin/feature", &tip]);
        assert_eq!(
            read_filtered_history(&repo.0, 20, false, false, &all_hidden)
                .unwrap()
                .commits[0]
                .id,
            tip
        );
        repo.run(&["update-ref", "-d", "refs/remotes/origin/feature"]);
        repo.run(&["checkout", "--detach", &tip]);
        assert_eq!(
            read_filtered_history(&repo.0, 20, false, false, &all_hidden)
                .unwrap()
                .commits[0]
                .id,
            tip
        );
    }

    #[test]
    fn toggles_tag_only_history_but_keeps_tag_refs_and_branch_ancestry() {
        let repo = Fixture::new();
        repo.init();
        let base = repo.commit("base");
        repo.run(&["checkout", "-b", "temporary"]);
        let tagged = repo.commit("tag-only");
        repo.run(&["tag", "-a", "release", "-m", "release"]);
        repo.run(&["checkout", "main"]);
        repo.run(&["branch", "-D", "temporary"]);
        let visible = read_visible_history(&repo.0, 20, true, false).unwrap();
        assert!(visible.commits.iter().any(|commit| commit.id == tagged));
        let hidden = read_visible_history(&repo.0, 20, false, false).unwrap();
        assert_eq!(hidden.commits.len(), 1);
        assert_eq!(hidden.commits[0].id, base);
        assert!(
            hidden
                .refs
                .iter()
                .any(|reference| reference.kind == "tag" && reference.target == tagged)
        );
        repo.run(&["update-ref", "refs/remotes/origin/release", &tagged]);
        assert!(
            read_visible_history(&repo.0, 20, false, false)
                .unwrap()
                .commits
                .iter()
                .any(|commit| commit.id == tagged)
        );
    }

    #[test]
    fn includes_every_stash_snapshot_without_internal_parents_and_paginates_visible_nodes() {
        let repo = Fixture::new();
        repo.init();
        fs::write(repo.0.join("tracked"), "base").unwrap();
        let base = repo.commit("base");
        let mut ids = Vec::new();
        let mut internal = Vec::new();
        for message in ["older stash", "newer stash"] {
            fs::write(repo.0.join("tracked"), message).unwrap();
            repo.run(&["add", "tracked"]);
            fs::write(repo.0.join("untracked"), message).unwrap();
            repo.run(&["stash", "push", "-u", "-m", message]);
            ids.push(repo.run(&["rev-parse", "refs/stash"]));
            internal.push(repo.run(&["rev-parse", "refs/stash^2"]));
            internal.push(repo.run(&["rev-parse", "refs/stash^3"]));
        }
        repo.run(&["checkout", "-b", "feature"]);
        let feature = repo.commit("feature");
        repo.run(&["checkout", "main"]);
        let main = repo.commit("main");
        repo.run(&["merge", "--no-ff", "feature", "-m", "merge"]);
        let merge = repo.run(&["rev-parse", "HEAD"]);
        let before = fs::read(repo.0.join(".git/index")).unwrap();
        let history = read_visible_history(&repo.0, 20, true, true).unwrap();
        assert_eq!(history.commits.len(), 6);
        assert!(!history.has_more);
        assert_eq!(
            history
                .refs
                .iter()
                .filter(|reference| reference.kind == "stash")
                .count(),
            2
        );
        for id in &ids {
            let position = history
                .commits
                .iter()
                .position(|commit| &commit.id == id)
                .unwrap();
            assert_eq!(history.commits[position].parents, [base.clone()]);
            assert!(
                position
                    < history
                        .commits
                        .iter()
                        .position(|commit| commit.id == base)
                        .unwrap()
            );
        }
        assert!(
            !history
                .commits
                .iter()
                .any(|commit| internal.contains(&commit.id))
        );
        assert_eq!(
            history
                .commits
                .iter()
                .find(|commit| commit.id == merge)
                .unwrap()
                .parents,
            [main, feature]
        );
        let limited = read_visible_history(&repo.0, 5, true, true).unwrap();
        assert_eq!(limited.commits.len(), 5);
        assert!(limited.has_more);
        assert_eq!(
            limited
                .commits
                .iter()
                .map(|commit| &commit.id)
                .collect::<Vec<_>>(),
            history.commits[..5]
                .iter()
                .map(|commit| &commit.id)
                .collect::<Vec<_>>()
        );
        let hidden = read_visible_history(&repo.0, 20, true, false).unwrap();
        assert_eq!(hidden.commits.len(), 4);
        assert!(!hidden.commits.iter().any(|commit| ids.contains(&commit.id)));
        assert_eq!(before, fs::read(repo.0.join(".git/index")).unwrap());
        assert_eq!(repo.run(&["rev-parse", "HEAD"]), merge);
        assert_eq!(crate::stash::read_stashes(&repo.0).unwrap().len(), 2);
    }

    #[test]
    fn stash_base_history_survives_deleted_branch_and_hidden_tags() {
        let repo = Fixture::new();
        repo.init();
        repo.commit("main");
        repo.run(&["checkout", "-b", "temporary"]);
        let base = repo.commit("stash base");
        fs::write(repo.0.join("new"), "stashed").unwrap();
        repo.run(&["stash", "push", "-u", "-m", "orphan base"]);
        let snapshot = repo.run(&["rev-parse", "refs/stash"]);
        repo.run(&["checkout", "main"]);
        repo.run(&["branch", "-D", "temporary"]);
        let history = read_visible_history(&repo.0, 20, false, true).unwrap();
        assert_eq!(history.commits.len(), 3);
        assert!(
            history
                .commits
                .iter()
                .any(|commit| commit.id == snapshot && commit.parents == [base.clone()])
        );
        assert!(history.commits.iter().any(|commit| commit.id == base));
    }

    #[test]
    fn interleaves_branches_by_commit_date_without_putting_parents_before_children() {
        let fixture = Fixture::new();
        fixture.init();
        let commit = |subject: &str, date: &str| {
            let result = crate::repository::git_command(&fixture.0)
                .args(["commit", "--allow-empty", "-m", subject])
                .env("GIT_AUTHOR_DATE", date)
                .env("GIT_COMMITTER_DATE", date)
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
        };
        commit("base", "2026-10-10T12:00:00+00:00");
        fixture.run(&["checkout", "-b", "feature"]);
        commit("feature-old", "2026-10-11T12:00:00+00:00");
        commit("feature-new", "2026-10-13T12:00:00+00:00");
        fixture.run(&["checkout", "main"]);
        commit("main-old", "2026-10-12T12:00:00+00:00");
        commit("main-new", "2026-10-14T12:00:00+00:00");
        let history = read_history(&fixture.0, 200).unwrap();
        assert_eq!(
            history
                .commits
                .iter()
                .map(|c| c.subject.as_str())
                .collect::<Vec<_>>(),
            ["main-new", "feature-new", "main-old", "feature-old", "base"]
        );
        for (index, commit) in history.commits.iter().enumerate() {
            for parent in &commit.parents {
                assert!(
                    history
                        .commits
                        .iter()
                        .position(|c| &c.id == parent)
                        .unwrap()
                        > index
                );
            }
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
                .any(|r| r.name == "annotated" && r.kind == "tag" && r.target == feature && r.annotated)
        );
        assert!(
            history
                .refs
                .iter()
                .any(|r| r.name == "light" && r.kind == "tag" && !r.annotated)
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
    fn reveal_grows_the_page_until_it_includes_the_commit() {
        let repo = Fixture::new();
        repo.init();
        let oldest = repo.commit("oldest");
        for index in 0..5 {
            repo.commit(&format!("commit {index}"));
        }
        let page = read_history_revealing(&repo.0, 2, true, false, &[], None).unwrap();
        assert!(page.has_more && !page.commits.iter().any(|c| c.id == oldest));
        let revealed =
            read_history_revealing(&repo.0, 2, true, false, &[], Some(&oldest)).unwrap();
        assert_eq!(revealed.commits.last().map(|c| c.id.as_str()), Some(oldest.as_str()));
        assert!(!revealed.has_more);
        let missing =
            read_history_revealing(&repo.0, 2, true, false, &[], Some("0000000")).unwrap();
        assert_eq!(missing.commits.len(), 2);
        assert!(missing.has_more);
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
        repo.run(&[
            "mv",
            "old",
            crate::test_support::portable_name("nuovo è\nname"),
        ]);
        fs::write(repo.0.join("tracked"), "updated").unwrap();
        fs::write(
            repo.0.join(crate::test_support::portable_name("untracked è\nname")),
            "new",
        )
        .unwrap();
        let before_index = fs::read(repo.0.join(".git/index")).unwrap();
        let wip = read_history(&repo.0, 20).unwrap().wip.unwrap();
        assert_eq!(
            (wip.staged, wip.unstaged, wip.untracked, wip.conflicts),
            (1, 1, 1, 0)
        );
        assert_eq!(wip.files, 3);
        assert_eq!(wip.parent.as_deref(), Some(head.as_str()));
        assert_eq!(before_index, fs::read(repo.0.join(".git/index")).unwrap());
    }

    #[test]
    fn counts_a_partially_staged_file_once() {
        let repo = Fixture::new();
        repo.init();
        fs::write(repo.0.join("tracked"), "original").unwrap();
        repo.commit("initial");
        fs::write(repo.0.join("tracked"), "staged").unwrap();
        repo.run(&["add", "tracked"]);
        fs::write(repo.0.join("tracked"), "staged and unstaged").unwrap();
        let wip = read_history(&repo.0, 20).unwrap().wip.unwrap();
        assert_eq!((wip.staged, wip.unstaged, wip.files), (1, 1, 1));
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

    #[test]
    fn loads_history_with_more_refs_than_windows_command_line_limit() {
        let repo = Fixture::new();
        repo.init();
        // 1,000 distinct commit SHAs (~41 KiB) exceed Windows' 32 KiB CreateProcessW limit.
        let mut stream = String::new();
        for index in 0..1000usize {
            let timestamp = 1_700_000_000 + index;
            let message = format!("commit {index}\n");
            stream.push_str(&format!(
                "commit refs/heads/main\nmark :{mark}\ncommitter Gitilla Test <test@example.invalid> {timestamp} +0000\ndata {len}\n{message}",
                mark = index + 1,
                len = message.len()
            ));
            if index > 0 {
                stream.push_str(&format!("from :{index}\n"));
            }
            stream.push_str(&format!("reset refs/tags/t{index:04}\nfrom :{mark}\n", mark = index + 1));
        }
        stream.push_str("done\n");
        let imported = git_with_stdin(&repo.0, &["fast-import", "--quiet"], stream.as_bytes()).unwrap();
        assert!(
            imported.status.success(),
            "{}",
            String::from_utf8_lossy(&imported.stderr)
        );
        let history = read_history(&repo.0, 20).unwrap();
        assert_eq!(history.commits.len(), 20);
        assert!(history.has_more);
        assert_eq!(history.commits[0].subject, "commit 999");
        assert_eq!(
            history
                .refs
                .iter()
                .filter(|reference| reference.kind == "tag")
                .count(),
            1000
        );
        // Also verify small limits with a large revision list on stdin don't fail or deadlock.
        let single = read_history(&repo.0, 1).unwrap();
        assert_eq!(single.commits.len(), 1);
        assert!(single.has_more);
    }
}
