//! Commit Composer (GK-208): the AI splits the local changes into a sequence of focused
//! commits, the user reviews and edits the plan, and Gitilla creates the commits in order.
//!
//! The plan works on whole files: each changed file goes into at most one commit. Creating
//! the commits unstages everything first, then stages and commits one group at a time, so a
//! file that was only partly staged is committed as it is in the working directory.
use crate::{
    commit::{self, CommitResult},
    commit_message::{AiChoice, provider_name, run_provider, validate_choice},
    repository::{ensure_idle, git, inspect_repository},
    staging::update_stage,
    worktree::{WorktreeChanges, read_worktree_changes},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

/// Compositions started from the commit form, keyed by repository, so a second request or
/// the cancel button can stop the one already running.
#[derive(Default)]
pub struct CommitComposer {
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

/// A changed file as the composer shows it. A staged rename keeps its old path, which is
/// committed together with the new one.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeFile {
    pub path: String,
    pub original_path: Option<String>,
    pub status: String,
    /// Lines added and removed against HEAD; `None` for binary files and unread ones.
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposedCommit {
    pub summary: String,
    #[serde(default)]
    pub description: String,
    pub files: Vec<String>,
}

/// The proposed commits, oldest first, and the changed files no commit includes.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposePlan {
    pub head: Option<String>,
    pub files: Vec<ComposeFile>,
    pub commits: Vec<ComposedCommit>,
    pub unassigned: Vec<String>,
}

/// The commits created, and the error that stopped the sequence early, if any.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeResult {
    pub commits: Vec<CommitResult>,
    pub error: Option<String>,
}

const MAX_FILES: usize = 300;
const DIFF_LIMIT: usize = 80_000;
const UNTRACKED_FILE_LIMIT: u64 = 4_000;
const UNTRACKED_TOTAL_LIMIT: usize = 20_000;
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// Appended after the editable commit message instructions, so the reply can always be parsed.
const COMPOSE_RULES: &str = "The instructions above describe how to write each commit message. Now split all the changes below into a short sequence of focused commits that each make sense on their own, ordered so that each commit builds on the previous ones (the first one is created first). Keep related files together and do not create more commits than needed: a single commit is fine when the changes belong together. Every file listed under \"Changed files\" must appear in exactly one commit, written exactly as listed. Reply with JSON only, without code fences or comments, in this shape: {\"commits\":[{\"summary\":\"...\",\"description\":\"...\",\"files\":[\"path\"]}]}. The summary is a single line; the description may be empty. Do not run commands or edit files; everything you need is below.";

impl CommitComposer {
    pub fn cancel(&self, path: &str) {
        if let Some(flag) = self.running.lock().unwrap().remove(path) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    pub fn propose(
        &self,
        path: &str,
        instructions: &str,
        choice: &AiChoice,
    ) -> Result<ComposePlan, String> {
        let cancelled = Arc::new(AtomicBool::new(false));
        if let Some(previous) = self
            .running
            .lock()
            .unwrap()
            .insert(path.to_owned(), cancelled.clone())
        {
            previous.store(true, Ordering::SeqCst);
        }
        let result = propose(Path::new(path), instructions, choice, |prompt| {
            run_provider(prompt, choice, &cancelled)
        });
        let mut running = self.running.lock().unwrap();
        if running
            .get(path)
            .is_some_and(|flag| Arc::ptr_eq(flag, &cancelled))
        {
            running.remove(path);
        }
        result
    }
}

/// Reads the changes, asks `ask` for the grouping and turns the reply into a plan.
fn propose(
    path: &Path,
    instructions: &str,
    choice: &AiChoice,
    ask: impl FnOnce(&str) -> Result<String, String>,
) -> Result<ComposePlan, String> {
    validate_choice(choice)?;
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("commitMessage.error.bare"));
    }
    let root = Path::new(&repository.path);
    ensure_idle(root)?;
    let changes = read_worktree_changes(root)?;
    if !changes.conflicts.is_empty() {
        return Err(app_error!("commit.error.unresolvedConflicts"));
    }
    let mut files = changed_files(&changes);
    if files.is_empty() {
        return Err(app_error!("commitMessage.error.noChanges"));
    }
    if files.len() > MAX_FILES {
        return Err(app_error!(
            "commitComposer.error.tooManyFiles",
            count = MAX_FILES
        ));
    }
    count_lines(root, repository.head.as_deref(), &mut files);
    let prompt = build_prompt(
        root,
        instructions,
        repository.branch.as_deref(),
        repository.head.as_deref(),
        &files,
    )?;
    let reply = ask(&prompt)?;
    let (commits, unassigned) = parse_plan(&reply, &files).ok_or_else(|| {
        app_error!(
            "commitComposer.error.unrecognizedReply",
            provider = provider_name(&choice.provider)
        )
    })?;
    Ok(ComposePlan {
        head: repository.head,
        files,
        commits,
        unassigned,
    })
}

/// Staged and unstaged changes as one list of files, in status order.
fn changed_files(changes: &WorktreeChanges) -> Vec<ComposeFile> {
    let mut files: Vec<ComposeFile> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    for change in changes.staged.iter().chain(&changes.unstaged) {
        match index.get(&change.path) {
            Some(&position) => {
                if files[position].original_path.is_none() {
                    files[position].original_path = change.original_path.clone();
                }
            }
            None => {
                index.insert(change.path.clone(), files.len());
                files.push(ComposeFile {
                    path: change.path.clone(),
                    original_path: change.original_path.clone(),
                    status: change.status.clone(),
                    additions: None,
                    deletions: None,
                });
            }
        }
    }
    // An old path that is also a change of its own (a file created again where one was
    // renamed from) is committed on its own, not as the other half of the rename.
    let paths: HashSet<String> = files.iter().map(|file| file.path.clone()).collect();
    for file in &mut files {
        if file
            .original_path
            .as_ref()
            .is_some_and(|original| paths.contains(original))
        {
            file.original_path = None;
        }
    }
    files
}

/// Fills in the lines each file adds and removes, as the composer shows them next to it.
fn count_lines(root: &Path, head: Option<&str>, files: &mut [ComposeFile]) {
    let mut counts: HashMap<String, (Option<u32>, Option<u32>)> = HashMap::new();
    if let Ok(output) = git(
        root,
        &[
            "diff",
            "--numstat",
            "-z",
            "--find-renames",
            "--no-ext-diff",
            head.unwrap_or(EMPTY_TREE),
        ],
    ) && output.status.success()
    {
        // Each record is `added<TAB>deleted<TAB>path<NUL>`, or for a rename
        // `added<TAB>deleted<TAB><NUL>old<NUL>new<NUL>`; binary files count as `-`.
        let mut fields = output.stdout.split(|byte| *byte == 0);
        while let Some(record) = fields.next() {
            let text = String::from_utf8_lossy(record);
            let mut columns = text.splitn(3, '\t');
            let (Some(added), Some(deleted), Some(path)) =
                (columns.next(), columns.next(), columns.next())
            else {
                continue;
            };
            let path = if path.is_empty() {
                fields.next();
                fields
                    .next()
                    .map(|name| String::from_utf8_lossy(name).into_owned())
                    .unwrap_or_default()
            } else {
                path.to_owned()
            };
            counts.insert(path, (added.parse().ok(), deleted.parse().ok()));
        }
    }
    for file in files {
        if let Some((added, deleted)) = counts.get(&file.path) {
            (file.additions, file.deletions) = (*added, *deleted);
        } else if file.status == "untracked"
            && let Ok(bytes) = std::fs::read(root.join(&file.path))
            && !bytes.contains(&0)
        {
            let lines = bytes
                .split(|byte| *byte == b'\n')
                .filter(|line| !line.is_empty())
                .count();
            (file.additions, file.deletions) = (Some(lines as u32), Some(0));
        }
    }
}

fn read_git(root: &Path, args: &[&str]) -> Result<String, String> {
    let output = git(root, args)?;
    if !output.status.success() {
        return Err(app_error!(
            "commitMessage.error.readChanges",
            detail = String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn truncate(text: &mut String, limit: usize) {
    if text.len() > limit {
        let mut end = limit;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push_str("\n[truncated]");
    }
}

fn build_prompt(
    root: &Path,
    instructions: &str,
    branch: Option<&str>,
    head: Option<&str>,
    files: &[ComposeFile],
) -> Result<String, String> {
    let mut prompt = String::new();
    prompt.push_str(instructions.trim());
    prompt.push_str("\n\n");
    prompt.push_str(COMPOSE_RULES);
    if let Some(branch) = branch {
        prompt.push_str(&format!("\n\nBranch: {branch}"));
    }
    if head.is_some() {
        let subjects =
            read_git(root, &["log", "-10", "--no-merges", "--format=%s"]).unwrap_or_default();
        if !subjects.trim().is_empty() {
            prompt.push_str(&format!(
                "\n\nRecent commit subjects:\n{}",
                subjects.trim_end()
            ));
        }
    }
    prompt.push_str("\n\nChanged files:\n");
    for file in files {
        match &file.original_path {
            Some(original) => prompt.push_str(&format!(
                "- {} ({}, from {original})\n",
                file.path, file.status
            )),
            None => prompt.push_str(&format!("- {} ({})\n", file.path, file.status)),
        }
    }
    // Staged and unstaged changes together, as the commits will contain them.
    let mut diff = read_git(
        root,
        &[
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--find-renames",
            "--stat",
            "--patch",
            head.unwrap_or(EMPTY_TREE),
        ],
    )?;
    truncate(&mut diff, DIFF_LIMIT);
    if !diff.trim().is_empty() {
        prompt.push_str(&format!(
            "\nChanges compared with the last commit:\n<diff>\n{diff}\n</diff>\n"
        ));
    }
    let mut untracked = String::new();
    for file in files.iter().filter(|file| file.status == "untracked") {
        untracked.push_str(&format!("<file path=\"{}\">\n", file.path));
        untracked.push_str(&untracked_preview(&root.join(&file.path)));
        untracked.push_str("\n</file>\n");
        if untracked.len() > UNTRACKED_TOTAL_LIMIT {
            break;
        }
    }
    truncate(&mut untracked, UNTRACKED_TOTAL_LIMIT);
    if !untracked.is_empty() {
        prompt.push_str(&format!("\nNew untracked files:\n{untracked}"));
    }
    Ok(prompt)
}

/// The start of a new text file, or a note for binary and large ones.
fn untracked_preview(path: &Path) -> String {
    let Ok(metadata) = std::fs::metadata(path) else {
        return "[unreadable]".into();
    };
    if metadata.len() > UNTRACKED_FILE_LIMIT {
        return format!("[{} bytes, not shown]", metadata.len());
    }
    match std::fs::read(path) {
        Ok(bytes) if !bytes.contains(&0) => match String::from_utf8(bytes) {
            Ok(text) => text,
            Err(_) => "[binary file]".into(),
        },
        Ok(_) => "[binary file]".into(),
        Err(_) => "[unreadable]".into(),
    }
}

#[derive(Deserialize)]
struct Reply {
    commits: Vec<ReplyCommit>,
}

#[derive(Deserialize)]
struct ReplyCommit {
    #[serde(default)]
    summary: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    files: Vec<String>,
}

/// The commits in the reply, keeping only files that are really changed and each one once;
/// the files no commit took are returned apart. `None` when the reply is not the JSON asked
/// for or proposes no commit at all.
fn parse_plan(reply: &str, files: &[ComposeFile]) -> Option<(Vec<ComposedCommit>, Vec<String>)> {
    let start = reply.find('{')?;
    let end = reply.rfind('}')?;
    if end < start {
        return None;
    }
    let reply: Reply = serde_json::from_str(&reply[start..=end]).ok()?;
    // The AI may name a rename by its old path.
    let mut lookup: HashMap<&str, &str> = HashMap::new();
    for file in files {
        if let Some(original) = &file.original_path {
            lookup.insert(original, &file.path);
        }
    }
    for file in files {
        lookup.insert(&file.path, &file.path);
    }
    let mut assigned: HashSet<&str> = HashSet::new();
    let mut commits = Vec::new();
    for commit in reply.commits {
        let mut paths = Vec::new();
        for name in &commit.files {
            let name = name.trim();
            let name = name.strip_prefix("./").unwrap_or(name);
            if let Some(&path) = lookup.get(name)
                && assigned.insert(path)
            {
                paths.push(path.to_owned());
            }
        }
        if paths.is_empty() {
            continue;
        }
        let summary = commit
            .summary
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .unwrap_or_default()
            .replace('\0', "");
        commits.push(ComposedCommit {
            summary,
            description: commit.description.trim().replace('\0', ""),
            files: paths,
        });
    }
    if commits.is_empty() {
        return None;
    }
    let unassigned = files
        .iter()
        .filter(|file| !assigned.contains(file.path.as_str()))
        .map(|file| file.path.clone())
        .collect();
    Some((commits, unassigned))
}

/// Creates the commits in order. The plan is checked against the current changes first; once
/// the commits start, a failure stops the sequence and is returned with the commits already
/// made, so the caller can show both.
pub fn apply(
    path: &Path,
    commits: &[ComposedCommit],
    expected_head: Option<&str>,
    skip_hooks: bool,
) -> Result<ComposeResult, String> {
    if commits.is_empty() {
        return Err(app_error!("commitComposer.error.noCommits"));
    }
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("commit.error.bareNoChanges"));
    }
    let root = Path::new(&repository.path);
    ensure_idle(root)?;
    if repository.head.as_deref() != expected_head {
        return Err(app_error!("commitComposer.error.headChanged"));
    }
    let changes = read_worktree_changes(root)?;
    if !changes.conflicts.is_empty() {
        return Err(app_error!("commit.error.unresolvedConflicts"));
    }
    let files = changed_files(&changes);
    let known: HashMap<&str, &ComposeFile> = files
        .iter()
        .map(|file| (file.path.as_str(), file))
        .collect();
    let mut seen: HashSet<&str> = HashSet::new();
    for (index, commit) in commits.iter().enumerate() {
        let summary = commit.summary.trim();
        if summary.is_empty() || summary.contains(['\n', '\r', '\0']) {
            return Err(app_error!(
                "commitComposer.error.invalidSummary",
                number = index + 1
            ));
        }
        if commit.files.is_empty() {
            return Err(app_error!(
                "commitComposer.error.emptyCommit",
                number = index + 1
            ));
        }
        for file in &commit.files {
            if !known.contains_key(file.as_str()) {
                return Err(app_error!("commitComposer.error.fileChanged", path = file));
            }
            if !seen.insert(file) {
                return Err(app_error!(
                    "commitComposer.error.duplicateFile",
                    path = file
                ));
            }
        }
    }

    let mut current = if changes.staged.is_empty() {
        changes
    } else {
        update_stage(root, None, "unstage")?
    };
    let mut created = Vec::new();
    for commit in commits {
        let step = stage_group(root, &current, commit, &known).and_then(|staged| {
            current = staged;
            commit::create_commit(root, &commit.summary, &commit.description, skip_hooks)
        });
        match step {
            Ok(result) => created.push(result),
            Err(error) => {
                return Ok(ComposeResult {
                    commits: created,
                    error: Some(error),
                });
            }
        }
        current = read_worktree_changes(root)?;
    }
    Ok(ComposeResult {
        commits: created,
        error: None,
    })
}

/// Stages the files of one commit, with the old path of each rename, and only the paths
/// that still differ from HEAD.
fn stage_group(
    root: &Path,
    current: &WorktreeChanges,
    commit: &ComposedCommit,
    known: &HashMap<&str, &ComposeFile>,
) -> Result<WorktreeChanges, String> {
    let unstaged: HashSet<&str> = current
        .unstaged
        .iter()
        .map(|file| file.path.as_str())
        .collect();
    let mut targets = Vec::new();
    for path in &commit.files {
        let file = known[path.as_str()];
        for target in std::iter::once(&file.path).chain(&file.original_path) {
            if unstaged.contains(target.as_str()) && !targets.contains(target) {
                targets.push(target.clone());
            }
        }
    }
    if targets.is_empty() {
        return Err(app_error!("commit.error.nothingStaged"));
    }
    update_stage(root, Some(targets), "stage")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    fn fixture() -> Fixture {
        let fixture = Fixture::new("composer");
        fixture.run(&["config", "core.hooksPath", ".git/no-hooks"]);
        fixture.write("app.txt", "app\n");
        fixture.write("docs.md", "docs\n");
        fixture.write("old.txt", "old\n");
        fixture.commit("initial");
        fixture
    }

    fn subjects(fixture: &Fixture) -> Vec<String> {
        let output = git(&fixture.0, &["log", "--format=%s"]).unwrap();
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::to_owned)
            .collect()
    }

    fn head(fixture: &Fixture) -> Option<String> {
        inspect_repository(&fixture.0).unwrap().head
    }

    fn commit(summary: &str, files: &[&str]) -> ComposedCommit {
        ComposedCommit {
            summary: summary.into(),
            description: String::new(),
            files: files.iter().map(|file| (*file).to_owned()).collect(),
        }
    }

    #[test]
    fn parses_the_plan_and_keeps_only_known_files_once() {
        let files = vec![
            ComposeFile {
                path: "a.rs".into(),
                original_path: None,
                status: "modified".into(),
                additions: None,
                deletions: None,
            },
            ComposeFile {
                path: "new.rs".into(),
                original_path: Some("old.rs".into()),
                status: "renamed".into(),
                additions: None,
                deletions: None,
            },
            ComposeFile {
                path: "c.md".into(),
                original_path: None,
                status: "untracked".into(),
                additions: None,
                deletions: None,
            },
        ];
        let reply = "Here you go:\n```json\n{\"commits\":[{\"summary\":\"Add a\\nextra\",\"description\":\" Body \",\"files\":[\"./a.rs\",\"unknown\",\"old.rs\"]},{\"summary\":\"Again\",\"files\":[\"a.rs\"]}]}\n```";
        let (commits, unassigned) = parse_plan(reply, &files).unwrap();
        assert_eq!(
            commits,
            vec![ComposedCommit {
                summary: "Add a".into(),
                description: "Body".into(),
                files: vec!["a.rs".into(), "new.rs".into()],
            }]
        );
        assert_eq!(unassigned, vec!["c.md".to_owned()]);
        assert!(parse_plan("no json here", &files).is_none());
        assert!(parse_plan("{\"commits\":[]}", &files).is_none());
    }

    #[test]
    fn proposes_from_staged_unstaged_and_untracked_changes() {
        let fixture = fixture();
        fixture.write("app.txt", "app changed\n");
        fixture.run(&["add", "app.txt"]);
        fixture.write("docs.md", "docs changed\n");
        fixture.write("new.txt", "brand new\n");
        let mut prompt = String::new();
        let plan = propose(&fixture.0, "Write good messages.", &AiChoice::default(), |text| {
            prompt = text.to_owned();
            Ok("{\"commits\":[{\"summary\":\"Change the app\",\"files\":[\"app.txt\",\"new.txt\"]}]}".into())
        })
        .unwrap();
        assert!(prompt.starts_with("Write good messages."));
        assert!(prompt.contains("- docs.md (modified)"));
        assert!(prompt.contains("+app changed"));
        assert!(prompt.contains("+docs changed"));
        assert!(prompt.contains("brand new"));
        assert_eq!(plan.head, head(&fixture));
        assert_eq!(
            plan.commits[0].files,
            vec!["app.txt".to_owned(), "new.txt".to_owned()]
        );
        assert_eq!(plan.unassigned, vec!["docs.md".to_owned()]);
        let lines = |path: &str| {
            let file = plan.files.iter().find(|file| file.path == path).unwrap();
            (file.additions, file.deletions)
        };
        assert_eq!(lines("app.txt"), (Some(1), Some(1)));
        assert_eq!(lines("new.txt"), (Some(1), Some(0)));
    }

    #[test]
    fn refuses_to_propose_without_changes() {
        let fixture = fixture();
        let error =
            propose(&fixture.0, "", &AiChoice::default(), |_| Ok(String::new())).unwrap_err();
        assert!(error.contains("commitMessage.error.noChanges"));
    }

    #[test]
    fn creates_the_commits_in_order_and_leaves_the_rest_uncommitted() {
        let fixture = fixture();
        fixture.write("app.txt", "app changed\n");
        fixture.run(&["add", "app.txt"]);
        fixture.write("docs.md", "docs changed\n");
        fixture.write("new.txt", "brand new\n");
        fixture.run(&["mv", "old.txt", "renamed.txt"]);
        let plan = [
            commit("Rename old and add new", &["renamed.txt", "new.txt"]),
            commit("Update the docs", &["docs.md"]),
        ];
        let result = apply(&fixture.0, &plan, head(&fixture).as_deref(), false).unwrap();
        assert_eq!(result.error, None);
        assert_eq!(result.commits.len(), 2);
        assert_eq!(
            subjects(&fixture),
            vec!["Update the docs", "Rename old and add new", "initial"]
        );
        let first = git(
            &fixture.0,
            &["show", "--name-status", "--format=", "HEAD~1"],
        )
        .unwrap();
        let first = String::from_utf8_lossy(&first.stdout);
        assert!(first.contains("new.txt"));
        assert!(first.contains("old.txt"));
        assert!(first.contains("renamed.txt"));
        let changes = read_worktree_changes(&fixture.0).unwrap();
        assert!(changes.staged.is_empty());
        assert_eq!(
            changes
                .unstaged
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec!["app.txt"]
        );
    }

    #[test]
    fn checks_the_plan_before_changing_anything() {
        let fixture = fixture();
        fixture.write("app.txt", "app changed\n");
        fixture.run(&["add", "app.txt"]);
        let current = head(&fixture);
        for (plan, key) in [
            (
                vec![commit("Twice", &["app.txt"]), commit("Again", &["app.txt"])],
                "duplicateFile",
            ),
            (vec![commit("Unknown", &["docs.md"])], "fileChanged"),
            (vec![commit(" ", &["app.txt"])], "invalidSummary"),
            (vec![commit("Empty", &[])], "emptyCommit"),
        ] {
            let error = apply(&fixture.0, &plan, current.as_deref(), false).unwrap_err();
            assert!(error.contains(key), "{error}");
        }
        let error = apply(
            &fixture.0,
            &[commit("Stale", &["app.txt"])],
            Some("0000"),
            false,
        )
        .unwrap_err();
        assert!(error.contains("headChanged"));
        let changes = read_worktree_changes(&fixture.0).unwrap();
        assert_eq!(changes.staged.len(), 1);
        assert_eq!(subjects(&fixture), vec!["initial"]);
    }

    #[test]
    fn stops_at_the_first_failing_commit_and_reports_the_ones_made() {
        let fixture = fixture();
        fixture.write("app.txt", "app changed\n");
        fixture.write("docs.md", "docs changed\n");
        let hooks = fixture.0.join(".git/no-hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        // The hook refuses the second commit only.
        let hook = hooks.join("commit-msg");
        std::fs::write(
            &hook,
            "#!/bin/sh\ngrep -q Refused \"$1\" && exit 1\nexit 0\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let plan = [
            commit("Accepted", &["app.txt"]),
            commit("Refused", &["docs.md"]),
        ];
        let result = apply(&fixture.0, &plan, head(&fixture).as_deref(), false).unwrap();
        assert_eq!(result.commits.len(), 1);
        assert!(result.error.is_some());
        assert_eq!(subjects(&fixture), vec!["Accepted", "initial"]);
    }
}
