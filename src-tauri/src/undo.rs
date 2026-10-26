//! Undo and redo of operations started from Gitilla (GK-077).
//!
//! Each supported operation stores the refs, HEAD and stash list it found before and after it ran.
//! Undo moves the repository from the "after" state back to the "before" one, and only when the
//! refs it touches are still where the operation left them; redo does the opposite.
use crate::{
    repository::{ensure_idle, git, git_command, inspect_repository},
    worktree::read_worktree_changes,
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
};

const LIMIT: usize = 50;

/// How the checked-out branch goes back: soft and mixed like `git reset`, keep preserves local
/// changes and refuses to overwrite them, checkout switches HEAD instead of moving a branch.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Move {
    Soft,
    Mixed,
    Keep,
    Checkout,
}

#[derive(Clone, Debug)]
pub struct Action {
    kind: &'static str,
    name: String,
    detail: Option<String>,
    mode: Move,
    /// Message and paths used to create the stash again on redo.
    stash: Option<(String, Option<Vec<String>>)>,
    /// Commit made by `git stash create` with the tracked changes a hard reset discarded.
    saved: Option<String>,
    /// Files discarded on their own, discarded again on redo.
    paths: Vec<String>,
}

impl Action {
    pub fn new(kind: &'static str, name: impl Into<String>, mode: Move) -> Self {
        Self {
            kind,
            name: name.into(),
            detail: None,
            mode,
            stash: None,
            saved: None,
            paths: Vec::new(),
        }
    }
    pub fn detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }
    pub fn stash(message: &str, paths: Option<Vec<String>>) -> Self {
        let mut action = Self::new("stash", message.trim(), Move::Soft);
        action.stash = Some((message.into(), paths));
        action
    }
    /// A hard reset keeps the local changes it discards, so undo can bring them back.
    pub fn saved(mut self, saved: Option<String>) -> Self {
        self.saved = saved;
        self
    }
    pub fn discard_files(paths: Vec<String>, saved: Option<String>) -> Self {
        let mut action = Self::new("discard-files", "", Move::Keep).saved(saved);
        action.paths = paths;
        action
    }
    fn discards(&self) -> bool {
        matches!(self.kind, "discard" | "discard-files")
    }
    fn hard_reset(&self) -> bool {
        self.kind == "reset" && self.detail.as_deref() == Some("hard")
    }
    fn touches_stash(&self) -> bool {
        matches!(self.kind, "stash" | "stash-drop" | "stash-edit")
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
struct Snapshot {
    /// `refs/heads/<name>` when HEAD is on a branch.
    head: Option<String>,
    oid: Option<String>,
    /// Local branches and tags.
    refs: BTreeMap<String, String>,
    /// `branch.<name>.remote` and `.merge`, to give a restored branch its upstream back.
    upstreams: BTreeMap<String, (String, String)>,
    /// Stash entries, newest first: commit and reflog subject.
    stashes: Vec<(String, String)>,
}

impl Snapshot {
    fn same_state(&self, other: &Self) -> bool {
        self.head == other.head
            && self.oid == other.oid
            && self.refs == other.refs
            && self.stashes == other.stashes
    }
}

fn text(root: &Path, args: &[&str]) -> Result<Option<String>, String> {
    let output = git(root, args)?;
    Ok(output.status.success().then(|| {
        String::from_utf8_lossy(&output.stdout)
            .trim_end()
            .to_owned()
    }))
}

fn required(root: &Path, args: &[&str]) -> Result<String, String> {
    let output = git(root, args)?;
    if !output.status.success() {
        return Err(app_error!("reword.error.gitFailed", error = String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim_end()
        .to_owned())
}

fn run(root: &Path, args: &[&str]) -> Result<(), String> {
    required(root, args).map(|_| ())
}

/// Records staged and unstaged changes to tracked files as a dangling stash commit, without
/// touching the working directory or the stash list; `None` when there is nothing to keep.
pub fn save_local_changes(path: &Path) -> Result<Option<String>, String> {
    Ok(text(path, &["stash", "create", "gitilla: hard reset"])?.filter(|oid| !oid.is_empty()))
}

/// Like `save_local_changes`, but untracked files are kept too, because discarding everything
/// deletes them. Git saves them as a stash entry that is dropped at once, leaving only the
/// dangling commit; `None` when there is nothing to keep or Git can't stash (e.g. unborn HEAD).
pub fn save_all_local_changes(path: &Path) -> Result<Option<String>, String> {
    if text(path, &["status", "--porcelain=v1", "--untracked-files=all"])?.is_none_or(|status| status.is_empty()) {
        return Ok(None);
    }
    let before = text(path, &["rev-parse", "-q", "--verify", "refs/stash"])?;
    if text(path, &["stash", "push", "--include-untracked", "-q", "-m", "gitilla: discard all"])?.is_none() {
        return Ok(None);
    }
    let saved = text(path, &["rev-parse", "-q", "--verify", "refs/stash"])?.filter(|oid| Some(oid) != before.as_ref());
    if saved.is_some() {
        run(path, &["stash", "drop", "-q", "stash@{0}"])?;
    }
    Ok(saved)
}

fn snapshot(root: &Path) -> Result<Snapshot, String> {
    let head = text(root, &["symbolic-ref", "-q", "HEAD"])?;
    let oid = text(root, &["rev-parse", "-q", "--verify", "HEAD"])?;
    let mut refs = BTreeMap::new();
    let listed = required(
        root,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)",
            "refs/heads",
            "refs/tags",
        ],
    )?;
    for line in listed.lines() {
        if let Some((name, oid)) = line.split_once('\0') {
            refs.insert(name.to_owned(), oid.to_owned());
        }
    }
    let config = git(
        root,
        &[
            "config",
            "-z",
            "--get-regexp",
            r"^branch\..*\.(remote|merge)$",
        ],
    )?;
    let mut parts: BTreeMap<String, (Option<String>, Option<String>)> = BTreeMap::new();
    for record in String::from_utf8_lossy(&config.stdout).split('\0') {
        let Some((key, value)) = record.split_once('\n') else {
            continue;
        };
        let Some((name, field)) = key
            .strip_prefix("branch.")
            .and_then(|key| key.rsplit_once('.'))
        else {
            continue;
        };
        let entry = parts.entry(name.to_owned()).or_default();
        if field == "remote" {
            entry.0 = Some(value.to_owned());
        } else {
            entry.1 = Some(value.to_owned());
        }
    }
    let upstreams = parts
        .into_iter()
        .filter_map(|(name, parts)| match parts {
            (Some(remote), Some(merge)) => Some((name, (remote, merge))),
            _ => None,
        })
        .collect();
    let stashes = required(root, &["stash", "list", "--format=%H%x00%gs"])?
        .lines()
        .filter_map(|line| line.split_once('\0'))
        .map(|(oid, subject)| (oid.to_owned(), subject.to_owned()))
        .collect();
    Ok(Snapshot {
        head,
        oid,
        refs,
        upstreams,
        stashes,
    })
}

struct Entry {
    id: u64,
    action: Action,
    before: Snapshot,
    after: Snapshot,
}

#[derive(Default)]
struct Stacks {
    undo: Vec<Entry>,
    redo: Vec<Entry>,
    /// An operation stopped on conflicts: it is recorded when continue completes it.
    pending: Option<(Action, Snapshot)>,
}

#[derive(Default)]
struct Inner {
    next: u64,
    repositories: HashMap<PathBuf, Stacks>,
}

/// In-memory journal for the current app session, one undo and one redo stack per repository.
#[derive(Clone, Default)]
pub struct Journal(Arc<Mutex<Inner>>);

pub enum Outcome {
    /// The operation finished: record it.
    Done,
    /// The operation stopped and waits for continue or abort.
    Pending,
    /// Continue, skip or abort ended a stopped operation.
    Settled { aborted: bool },
    /// Still in progress, or nothing to record.
    Ignore,
}

#[derive(Debug, Serialize)]
pub struct Change {
    kind: &'static str,
    name: String,
    from: Option<String>,
    to: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Step {
    id: u64,
    kind: &'static str,
    name: String,
    detail: Option<String>,
    changes: Vec<Change>,
    /// Why the step can't run now; the toolbar shows it disabled with this reason.
    blocked: Option<String>,
    /// Remote-tracking refs that already contain commits this step removes locally.
    pushed: Vec<String>,
    note: Option<String>,
}

#[derive(Debug, Default, Serialize)]
pub struct UndoState {
    undo: Option<Step>,
    redo: Option<Step>,
}

fn root_of(path: &Path) -> Result<Option<PathBuf>, String> {
    let repository = inspect_repository(path)?;
    Ok((!repository.bare).then(|| PathBuf::from(repository.path)))
}

fn short(name: &str) -> String {
    name.strip_prefix("refs/heads/")
        .or_else(|| name.strip_prefix("refs/tags/"))
        .unwrap_or(name)
        .to_owned()
}

fn abbrev(oid: Option<&String>) -> Option<String> {
    oid.map(|oid| oid.chars().take(8).collect())
}

impl Journal {
    /// Runs an operation and records it when `outcome` says it changed the repository.
    pub fn record<T>(
        &self,
        path: &Path,
        action: Action,
        run: impl FnOnce() -> Result<T, String>,
        outcome: impl FnOnce(&T) -> Outcome,
    ) -> Result<T, String> {
        let root = root_of(path).ok().flatten();
        let before = root.as_deref().and_then(|root| snapshot(root).ok());
        let result = run();
        let (Some(root), Some(before)) = (root, before) else {
            return result;
        };
        let outcome = match &result {
            Ok(value) => outcome(value),
            // A failure that still moved refs (local branches deleted, remote refused) can be undone too.
            Err(_) if ensure_idle(&root).is_ok() => Outcome::Done,
            Err(_) => Outcome::Ignore,
        };
        let Ok(mut inner) = self.0.lock() else {
            return result;
        };
        let Inner { next, repositories } = &mut *inner;
        let stacks = repositories.entry(root.clone()).or_default();
        match outcome {
            Outcome::Ignore => {}
            Outcome::Pending => stacks.pending = Some((action, before)),
            Outcome::Settled { aborted } => {
                if let Some((action, before)) = stacks.pending.take()
                    && !aborted
                {
                    push(next, stacks, &root, action, before);
                }
            }
            Outcome::Done => push(next, stacks, &root, action, before),
        }
        result
    }

    pub fn state(&self, path: &Path) -> Result<UndoState, String> {
        let Some(root) = root_of(path)? else {
            return Ok(UndoState::default());
        };
        let inner = self
            .0
            .lock()
            .map_err(|_| app_error!("undo.error.journalUnavailable"))?;
        let Some(stacks) = inner.repositories.get(&root) else {
            return Ok(UndoState::default());
        };
        if stacks.undo.is_empty() && stacks.redo.is_empty() {
            return Ok(UndoState::default());
        }
        let current = snapshot(&root)?;
        Ok(UndoState {
            undo: stacks
                .undo
                .last()
                .map(|entry| step(&root, &current, entry, true)),
            redo: stacks
                .redo
                .last()
                .map(|entry| step(&root, &current, entry, false)),
        })
    }

    /// Undoes (`undo == true`) or redoes the latest entry, which must still be `id`.
    pub fn apply(
        &self,
        path: &Path,
        undo: bool,
        id: u64,
        confirmed: bool,
    ) -> Result<UndoState, String> {
        let root = root_of(path)?.ok_or_else(|| app_error!("files.disabled.bareRepository"))?;
        {
            let mut inner = self
                .0
                .lock()
                .map_err(|_| app_error!("undo.error.journalUnavailable"))?;
            let stacks = inner.repositories.entry(root.clone()).or_default();
            let stack = if undo {
                &mut stacks.undo
            } else {
                &mut stacks.redo
            };
            if stack.last().map(|entry| entry.id) != Some(id) {
                return Err(app_error!("undo.error.operationChanged"));
            }
            let mut entry = stack.pop().expect("checked above");
            let result = snapshot(&root).and_then(|current| {
                let (from, to) = if undo {
                    (&entry.after, &entry.before)
                } else {
                    (&entry.before, &entry.after)
                };
                check(&root, &current, from, to, &entry.action, undo)?;
                if !confirmed && !pushed(&root, from, to, entry.action.mode)?.is_empty() {
                    return Err(app_error!("undo.error.confirmPushed"));
                }
                transition(&root, from, to, &entry.action, undo)
            });
            match result {
                Err(error) => {
                    stack.push(entry);
                    return Err(error);
                }
                // Redoing a hard reset discards what is local now: that is what undo brings back.
                Ok(saved) if !undo && (entry.action.hard_reset() || entry.action.discards()) => entry.action.saved = saved,
                Ok(_) => {}
            }
            // The new state is what the opposite step must find (a stash created again has a new id).
            let now = snapshot(&root)?;
            if undo {
                entry.before = now;
                stacks.redo.push(entry);
            } else {
                entry.after = now;
                stacks.undo.push(entry);
            }
        }
        self.state(&root)
    }
}

fn push(next: &mut u64, stacks: &mut Stacks, root: &Path, action: Action, before: Snapshot) {
    let Ok(after) = snapshot(root) else {
        return;
    };
    stacks.pending = None;
    // A hard reset to HEAD only discards local changes: it is recorded to bring them back.
    if after.same_state(&before) && action.saved.is_none() {
        return;
    }
    *next += 1;
    stacks.undo.push(Entry {
        id: *next,
        action,
        before,
        after,
    });
    if stacks.undo.len() > LIMIT {
        stacks.undo.remove(0);
    }
    stacks.redo.clear();
}

/// Refs that differ between the two states.
fn affected<'a>(from: &'a Snapshot, to: &'a Snapshot) -> BTreeSet<&'a String> {
    from.refs
        .keys()
        .chain(to.refs.keys())
        .filter(|name| from.refs.get(*name) != to.refs.get(*name))
        .collect()
}

fn step(root: &Path, current: &Snapshot, entry: &Entry, undo: bool) -> Step {
    let (from, to) = if undo {
        (&entry.after, &entry.before)
    } else {
        (&entry.before, &entry.after)
    };
    let action = &entry.action;
    let mut changes = Vec::new();
    if action.mode == Move::Checkout && (from.head != to.head || from.oid != to.oid) {
        changes.push(Change {
            kind: "checkout",
            name: to
                .head
                .as_deref()
                .map(short)
                .or_else(|| abbrev(to.oid.as_ref()))
                .unwrap_or_default(),
            from: from
                .head
                .as_deref()
                .map(short)
                .or_else(|| abbrev(from.oid.as_ref())),
            to: abbrev(to.oid.as_ref()),
        });
    }
    if action.mode != Move::Checkout && from.oid != to.oid {
        changes.push(Change {
            kind: "move",
            name: from
                .head
                .as_deref()
                .map(short)
                .unwrap_or_else(|| "HEAD".into()),
            from: abbrev(from.oid.as_ref()),
            to: abbrev(to.oid.as_ref()),
        });
    }
    for name in affected(from, to) {
        if action.mode != Move::Checkout && Some(name) == from.head.as_ref() {
            continue;
        }
        let tag = name.starts_with("refs/tags/");
        let kind = match (from.refs.get(name), to.refs.get(name)) {
            (None, _) if tag => "create-tag",
            (None, _) => "create",
            (_, None) if tag => "delete-tag",
            (_, None) => "delete",
            // The checked-out branch is already listed as the HEAD move.
            _ => continue,
        };
        changes.push(Change {
            kind,
            name: short(name),
            from: abbrev(from.refs.get(name)),
            to: abbrev(to.refs.get(name)),
        });
    }
    if action.saved.is_some() {
        changes.push(Change {
            kind: if undo {
                "restore-changes"
            } else {
                "discard-changes"
            },
            name: String::new(),
            from: None,
            to: None,
        });
    } else if action.hard_reset() && !undo {
        changes.push(Change {
            kind: "discard-changes",
            name: String::new(),
            from: None,
            to: None,
        });
    }
    if action.touches_stash() {
        let name = if action.kind == "stash-edit" {
            action.detail.clone().unwrap_or_default()
        } else {
            from.stashes
                .iter()
                .chain(&to.stashes)
                .find(|item| !from.stashes.contains(item) || !to.stashes.contains(item))
                .map(|(_, subject)| subject.clone())
                .unwrap_or_else(|| action.name.clone())
        };
        let kind = match (action.kind, undo) {
            ("stash-edit", true) => "stash-file-restore",
            ("stash-edit", false) => "stash-file-remove",
            ("stash", true) => "stash-apply",
            ("stash", false) => "stash-save",
            (_, true) => "stash-restore",
            (_, false) => "stash-drop",
        };
        changes.push(Change {
            kind,
            name,
            from: None,
            to: None,
        });
    }
    let blocked = check(root, current, from, to, action, undo).err();
    let pushed = if blocked.is_none() {
        pushed(root, from, to, action.mode).unwrap_or_default()
    } else {
        Vec::new()
    };
    let note = match (action.kind, action.detail.as_deref(), undo) {
        ("branch-delete", Some("remote"), true) => Some(
            app_error!("undo.deletedBranchesNote"),
        ),
        ("tag-delete", Some("remote"), true) => Some(
            app_error!("undo.deletedTagNote"),
        ),
        _ => None,
    };
    Step {
        id: entry.id,
        kind: action.kind,
        name: action.name.clone(),
        detail: action.detail.clone(),
        changes,
        blocked,
        pushed,
        note,
    }
}

/// The repository must still be where the operation left it, for every ref the step touches.
fn check(
    root: &Path,
    current: &Snapshot,
    from: &Snapshot,
    to: &Snapshot,
    action: &Action,
    undo: bool,
) -> Result<(), String> {
    ensure_idle(root)?;
    if !read_worktree_changes(root)?.conflicts.is_empty() {
        return Err(app_error!("undo.error.resolveConflictsFirst"));
    }
    let changed = if undo {
        app_error!("undo.error.cannotUndoSafely")
    } else {
        app_error!("undo.error.cannotRedoSafely")
    };
    let affected = affected(from, to);
    // Checkout must find its target branch where it was, so going back really is going back.
    let target = (action.mode == Move::Checkout)
        .then_some(to.head.as_ref())
        .flatten()
        .filter(|head| !affected.contains(head));
    if current.head != from.head
        || current.oid != from.oid
        || affected
            .iter()
            .any(|name| current.refs.get(*name) != from.refs.get(*name))
        || target.is_some_and(|head| current.refs.get(head) != to.refs.get(head))
        || (action.touches_stash() && current.stashes != from.stashes)
    {
        return Err(changed.into());
    }
    // Apart from the checked-out branch moving with HEAD, refs are only created or deleted.
    let moves_other = affected.iter().any(|name| {
        from.refs.contains_key(*name)
            && to.refs.contains_key(*name)
            && (action.mode == Move::Checkout || Some(*name) != from.head.as_ref())
    });
    if moves_other || (action.mode != Move::Checkout && from.head != to.head) {
        return Err(app_error!("undo.error.unsafe"));
    }
    if matches!(action.mode, Move::Mixed | Move::Keep) && from.oid != to.oid && to.oid.is_none() {
        return Err(app_error!("undo.error.beforeFirstCommit"));
    }
    if action.saved.is_some() && undo {
        let changes = read_worktree_changes(root)?;
        // Files discarded on their own only need themselves untouched; other changes may stay.
        let blocks = |file: &crate::worktree::ChangedFile| if action.kind == "discard-files" {
            action.paths.iter().any(|path| *path == file.path || file.original_path.as_ref() == Some(path))
        } else {
            file.status != "untracked"
        };
        if changes.staged.iter().chain(&changes.unstaged).any(blocks) {
            return Err(
                app_error!("reset.undoBlockedByChanges"),
            );
        }
    }
    if action.kind == "stash" && undo {
        let (stash, _) = from.stashes.first().ok_or(changed)?;
        let files = required(
            root,
            &[
                "stash",
                "show",
                "--include-untracked",
                "--name-only",
                "-z",
                stash,
            ],
        )?;
        let files: BTreeSet<&str> = files.split('\0').filter(|f| !f.is_empty()).collect();
        let changes = read_worktree_changes(root)?;
        if changes
            .staged
            .iter()
            .chain(&changes.unstaged)
            .any(|file| files.contains(file.path.as_str()))
        {
            return Err(app_error!("undo.error.stashFilesChanged"));
        }
    }
    Ok(())
}

/// Remote-tracking refs holding commits that the step removes from local branches and tags.
fn pushed(root: &Path, from: &Snapshot, to: &Snapshot, mode: Move) -> Result<Vec<String>, String> {
    let mut tips: BTreeSet<&String> = affected(from, to)
        .into_iter()
        .filter_map(|name| from.refs.get(name))
        .collect();
    if mode != Move::Checkout && from.head.is_none() {
        tips.extend(from.oid.as_ref());
    }
    if tips.is_empty() {
        return Ok(Vec::new());
    }
    let keep: String = to
        .refs
        .values()
        .chain(to.oid.as_ref())
        .map(|oid| format!("^{oid}\n"))
        .collect();
    let list = |extra: &[&str]| -> Result<Vec<String>, String> {
        let failed = |error: std::io::Error| app_error!("stash.error.gitRunFailed", error = error);
        let mut child = git_command(root)
            .arg("rev-list")
            .args(tips.iter().map(|tip| tip.as_str()))
            .args(extra)
            .arg("--stdin")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(failed)?;
        child
            .stdin
            .take()
            .ok_or_else(|| app_error!("git.error.runFailed"))?
            .write_all(keep.as_bytes())
            .map_err(failed)?;
        let output = child.wait_with_output().map_err(failed)?;
        if !output.status.success() {
            return Err(app_error!("undo.error.pushedCheckFailed"));
        }
        Ok(String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::to_owned)
            .collect())
    };
    let dropped = list(&[])?;
    if dropped.is_empty() {
        return Ok(Vec::new());
    }
    let unpushed: BTreeSet<String> = list(&["--not", "--remotes"])?.into_iter().collect();
    let Some(newest) = dropped.iter().find(|oid| !unpushed.contains(*oid)) else {
        return Ok(Vec::new());
    };
    Ok(required(
        root,
        &[
            "for-each-ref",
            "--format=%(refname:short)",
            "--contains",
            newest,
            "refs/remotes",
        ],
    )?
    .lines()
    .filter(|name| !name.ends_with("/HEAD"))
    .map(str::to_owned)
    .collect())
}

fn transition(
    root: &Path,
    from: &Snapshot,
    to: &Snapshot,
    action: &Action,
    undo: bool,
) -> Result<Option<String>, String> {
    let message = format!(
        "gitilla: {} {}",
        if undo { "undo" } else { "redo" },
        action.kind
    );
    // The checked-out branch moves with HEAD below, even when it is born or becomes unborn.
    let mut affected = affected(from, to);
    if action.mode != Move::Checkout {
        affected.retain(|name| Some(*name) != from.head.as_ref());
    }
    // Refs come back first, so a checkout can reach them.
    for name in affected
        .iter()
        .filter(|name| !from.refs.contains_key(**name))
    {
        run(
            root,
            &["update-ref", "-m", &message, name, &to.refs[*name], ""],
        )?;
        if let Some(branch) = name.strip_prefix("refs/heads/")
            && let Some((remote, merge)) = to.upstreams.get(branch)
            && !from.upstreams.contains_key(branch)
        {
            run(
                root,
                &["config", &format!("branch.{branch}.remote"), remote],
            )?;
            run(root, &["config", &format!("branch.{branch}.merge"), merge])?;
        }
    }
    let mut saved = None;
    if action.kind == "discard" && !undo {
        saved = save_all_local_changes(root)?;
        crate::staging::discard_all(root)?;
    } else if action.kind == "discard-files" && !undo {
        saved = crate::staging::discard_files(root, &action.paths)?.0;
    } else if action.hard_reset() && !undo {
        saved = save_local_changes(root)?;
        let oid = to.oid.as_deref().ok_or_else(|| app_error!("undo.error.invalidHead"))?;
        run(root, &["reset", "--hard", "-q", oid, "--"])?;
    } else if action.mode == Move::Checkout {
        if from.head != to.head || from.oid != to.oid {
            match (&to.head, &to.oid) {
                (Some(head), _) => run(
                    root,
                    &[
                        "checkout",
                        "--no-guess",
                        "--no-overwrite-ignore",
                        &short(head),
                        "--",
                    ],
                )?,
                (None, Some(oid)) => run(
                    root,
                    &["checkout", "--no-overwrite-ignore", "--detach", oid, "--"],
                )?,
                (None, None) => return Err(app_error!("undo.error.invalidHead")),
            }
        }
    } else if from.oid != to.oid {
        let head = from.head.as_deref().unwrap_or("HEAD");
        let old = from.oid.as_deref().unwrap_or("");
        match (action.mode, &to.oid) {
            (Move::Soft, Some(oid)) => {
                let mut args = vec!["update-ref", "-m", &message];
                if from.head.is_none() {
                    args.push("--no-deref");
                }
                args.extend([head, oid, old]);
                run(root, &args)?;
            }
            // Undoing the first commit leaves the branch unborn, with the changes still staged.
            (Move::Soft, None) => run(root, &["update-ref", "-m", &message, "-d", head, old])?,
            (Move::Mixed, Some(oid)) => run(root, &["reset", "--mixed", "-q", oid, "--"])?,
            (Move::Keep, Some(oid)) => run(root, &["reset", "--keep", "-q", oid, "--"])
                .map_err(|error| {
                    app_error!("undo.error.wouldOverwrite", error = error)
                })?,
            _ => return Err(app_error!("undo.error.unsafe")),
        }
    }
    if undo && let Some(changes) = &action.saved {
        if action.kind == "discard-files" {
            crate::staging::restore_discarded_files(root, changes)?;
        } else {
            run(root, &["stash", "apply", "--index", "-q", changes])?;
        }
    }
    for name in affected.iter().filter(|name| !to.refs.contains_key(**name)) {
        match name.strip_prefix("refs/heads/") {
            Some(branch) => run(root, &["branch", "-D", "--", branch])?,
            None => run(
                root,
                &["update-ref", "-m", &message, "-d", name, &from.refs[*name]],
            )?,
        }
    }
    match (action.kind, undo) {
        ("stash", true) => run(root, &["stash", "pop", "--index", "-q", "stash@{0}"])?,
        ("stash", false) => {
            let (message, paths) = action.stash.clone().unwrap_or_default();
            crate::stash::create_stash(root, &message, paths)?;
        }
        ("stash-drop", true) => {
            let (oid, subject) = to
                .stashes
                .iter()
                .find(|item| !from.stashes.contains(item))
                .ok_or_else(|| app_error!("undo.error.stashUnavailable"))?;
            run(root, &["stash", "store", "-m", subject, oid])?;
        }
        ("stash-edit", _) => {
            let index = from
                .stashes
                .iter()
                .zip(&to.stashes)
                .position(|(before, after)| before != after)
                .ok_or_else(|| app_error!("stash.error.missing"))?;
            crate::stash::replace_stash_entry(
                root,
                index,
                &from.stashes[index].0,
                &to.stashes[index].0,
            )?;
        }
        ("stash-drop", false) => {
            let index = from
                .stashes
                .iter()
                .position(|item| !to.stashes.contains(item))
                .ok_or_else(|| app_error!("stash.error.missing"))?;
            run(
                root,
                &["stash", "drop", "-q", &format!("stash@{{{index}}}")],
            )?;
        }
        _ => {}
    }
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    fn act(journal: &Journal, f: &Fixture, action: Action, args: &[&str]) {
        journal
            .record(&f.0, action, || Ok(f.run(args)), |_| Outcome::Done)
            .unwrap();
    }
    fn undo(journal: &Journal, f: &Fixture) -> UndoState {
        let id = journal.state(&f.0).unwrap().undo.expect("undo step").id;
        journal.apply(&f.0, true, id, false).unwrap()
    }
    fn redo(journal: &Journal, f: &Fixture) -> UndoState {
        let id = journal.state(&f.0).unwrap().redo.expect("redo step").id;
        journal.apply(&f.0, false, id, false).unwrap()
    }

    #[test]
    fn undoes_and_redoes_a_commit_keeping_its_changes_staged() {
        let f = Fixture::new("undo-commit");
        let journal = Journal::default();
        f.write("a", "one");
        f.run(&["add", "a"]);
        act(
            &journal,
            &f,
            Action::new("commit", "first", Move::Soft),
            &["commit", "-qm", "first"],
        );
        let first = f.run(&["rev-parse", "HEAD"]);
        f.write("a", "two");
        f.run(&["add", "a"]);
        act(
            &journal,
            &f,
            Action::new("commit", "second", Move::Soft),
            &["commit", "-qm", "second"],
        );
        let second = f.run(&["rev-parse", "HEAD"]);
        let state = journal.state(&f.0).unwrap();
        let step = state.undo.unwrap();
        assert_eq!((step.kind, step.name.as_str()), ("commit", "second"));
        assert_eq!(step.changes[0].kind, "move");
        let state = undo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), first);
        assert_eq!(f.run(&["diff", "--cached", "--name-only"]), "a");
        assert_eq!(state.redo.unwrap().name, "second");
        redo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), second);
        assert_eq!(f.run(&["status", "--porcelain"]), "");
        // Down to the first commit: the branch becomes unborn again, with the files staged.
        undo(&journal, &f);
        undo(&journal, &f);
        assert!(
            git(&f.0, &["rev-parse", "-q", "--verify", "HEAD"])
                .unwrap()
                .stdout
                .is_empty()
        );
        assert_eq!(f.run(&["diff", "--cached", "--name-only"]), "a");
        assert!(journal.state(&f.0).unwrap().undo.is_none());
        redo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), first);
    }

    #[test]
    fn undoes_checkout_and_branch_creation_rename_and_deletion() {
        let f = Fixture::new("undo-branches");
        let journal = Journal::default();
        f.commit("base");
        act(
            &journal,
            &f,
            Action::new("branch-create", "feature", Move::Checkout),
            &["checkout", "-qb", "feature"],
        );
        let created = f.commit("feature work");
        // The commit on feature was not recorded, so the branch moved: undo is blocked, not forced.
        let step = journal.state(&f.0).unwrap().undo.unwrap();
        assert!(step.blocked.is_some());
        assert!(journal.apply(&f.0, true, step.id, true).is_err());
        assert_eq!(f.run(&["branch", "--show-current"]), "feature");
        f.run(&["checkout", "-q", "main"]);
        f.run(&["branch", "--set-upstream-to=main", "feature"]);
        act(
            &journal,
            &f,
            Action::new("branch-delete", "feature", Move::Checkout),
            &["branch", "-qD", "feature"],
        );
        let step = journal.state(&f.0).unwrap().undo.unwrap();
        assert_eq!(step.changes[0].kind, "create");
        undo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "feature"]), created);
        assert_eq!(
            f.run(&["config", "branch.feature.merge"]),
            "refs/heads/main"
        );
        redo(&journal, &f);
        assert!(f.run(&["branch", "--list", "feature"]).is_empty());
        undo(&journal, &f);
        act(
            &journal,
            &f,
            Action::new("checkout", "feature", Move::Checkout),
            &["checkout", "-q", "feature"],
        );
        act(
            &journal,
            &f,
            Action::new("branch-rename", "feature → topic", Move::Checkout),
            &["branch", "-m", "topic"],
        );
        undo(&journal, &f);
        assert_eq!(f.run(&["branch", "--show-current"]), "feature");
        assert!(f.run(&["branch", "--list", "topic"]).is_empty());
        undo(&journal, &f);
        assert_eq!(f.run(&["branch", "--show-current"]), "main");
        redo(&journal, &f);
        assert_eq!(f.run(&["branch", "--show-current"]), "feature");
    }

    #[test]
    fn blocks_when_the_repository_moved_and_keeps_local_changes_on_merge_undo() {
        let f = Fixture::new("undo-merge");
        let journal = Journal::default();
        f.write("a", "base");
        let base = f.commit("base");
        f.run(&["checkout", "-qb", "topic"]);
        f.write("b", "topic");
        let topic = f.commit("topic");
        f.run(&["checkout", "-q", "main"]);
        act(
            &journal,
            &f,
            Action::new("merge", "topic", Move::Keep),
            &["merge", "-q", "--ff-only", "topic"],
        );
        f.write("a", "local");
        let state = undo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), base);
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "local");
        assert!(!f.0.join("b").exists());
        assert!(state.redo.unwrap().blocked.is_none());
        f.run(&["commit", "-qam", "outside"]);
        let blocked = journal.state(&f.0).unwrap().redo.unwrap();
        assert!(blocked.blocked.is_some());
        assert!(journal.apply(&f.0, false, blocked.id, true).is_err());
        assert_ne!(f.run(&["rev-parse", "HEAD"]), topic);
    }

    #[test]
    fn asks_before_undoing_pushed_commits_and_hard_resets() {
        let f = Fixture::new("undo-pushed");
        let remote = Fixture::new("undo-pushed-remote");
        remote.run(&["init", "-q", "--bare", "origin.git"]);
        f.run(&[
            "remote",
            "add",
            "origin",
            remote.0.join("origin.git").to_str().unwrap(),
        ]);
        f.commit("base");
        let journal = Journal::default();
        f.write("a", "x");
        f.run(&["add", "a"]);
        act(
            &journal,
            &f,
            Action::new("commit", "shared", Move::Soft),
            &["commit", "-qm", "shared"],
        );
        assert!(journal.state(&f.0).unwrap().undo.unwrap().pushed.is_empty());
        f.run(&["push", "-q", "origin", "main"]);
        let step = journal.state(&f.0).unwrap().undo.unwrap();
        assert_eq!(step.pushed, ["origin/main"]);
        assert!(journal.apply(&f.0, true, step.id, false).is_err());
        assert_eq!(
            f.run(&["rev-parse", "HEAD"]),
            f.run(&["rev-parse", "origin/main"])
        );
        journal.apply(&f.0, true, step.id, true).unwrap();
        assert_ne!(
            f.run(&["rev-parse", "HEAD"]),
            f.run(&["rev-parse", "origin/main"])
        );
        f.run(&["reset", "-q", "--hard", "HEAD"]);
        f.write("c", "lost");
        act(
            &journal,
            &f,
            Action::new("reset", "base", Move::Keep).detail("hard"),
            &["reset", "-q", "--hard", "origin/main"],
        );
        let step = journal.state(&f.0).unwrap().undo.unwrap();
        // Untracked files survive a hard reset: there is nothing to bring back.
        assert!(
            step.changes
                .iter()
                .all(|change| change.kind != "restore-changes")
        );
        // Going back from origin/main to the older local commit drops a pushed commit locally.
        assert_eq!(step.pushed, ["origin/main"]);
    }

    #[test]
    fn undoing_discard_all_brings_back_staged_unstaged_and_untracked_files() {
        let f = Fixture::new("undo-discard-all");
        let journal = Journal::default();
        f.write("a", "one");
        f.commit("base");
        f.write("a", "staged");
        f.run(&["add", "a"]);
        f.write("a", "unstaged");
        f.write("new.txt", "untracked");
        let saved = save_all_local_changes(&f.0).unwrap();
        assert!(saved.is_some());
        // Saving leaves the stash list as it was.
        assert_eq!(f.run(&["stash", "list"]), "");
        journal
            .record(&f.0, Action::new("discard", "", Move::Keep).saved(saved), || crate::staging::discard_all(&f.0), |_| Outcome::Done)
            .unwrap();
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "one");
        assert!(!f.0.join("new.txt").exists());

        undo(&journal, &f);
        assert_eq!(f.run(&["show", ":a"]), "staged");
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "unstaged");
        assert_eq!(std::fs::read_to_string(f.0.join("new.txt")).unwrap(), "untracked");

        redo(&journal, &f);
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "one");
        assert!(!f.0.join("new.txt").exists());
        undo(&journal, &f);
        assert_eq!(std::fs::read_to_string(f.0.join("new.txt")).unwrap(), "untracked");
        assert_eq!(f.run(&["stash", "list"]), "");
    }

    #[test]
    fn undoing_a_file_discard_brings_back_only_that_file() {
        let f = Fixture::new("undo-discard-files");
        let journal = Journal::default();
        f.write("a", "one");
        f.write("b", "one");
        f.commit("base");
        f.write("a", "staged");
        f.run(&["add", "a"]);
        f.write("a", "unstaged");
        f.write("b", "kept");
        f.run(&["add", "b"]);
        f.write("new.txt", "untracked");
        f.write("added.txt", "staged new");
        f.run(&["add", "added.txt"]);
        let paths = vec!["a".to_owned(), "new.txt".to_owned(), "added.txt".to_owned()];
        let (saved, changes) = crate::staging::discard_files(&f.0, &paths).unwrap();
        assert!(saved.is_some());
        journal.record(&f.0, Action::discard_files(paths, saved), || Ok(changes), |_| Outcome::Done).unwrap();
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "one");
        assert!(!f.0.join("new.txt").exists());
        // The other file keeps its staged change, and the stash list stays as it was.
        assert_eq!(f.run(&["show", ":b"]), "kept");
        assert_eq!(f.run(&["stash", "list"]), "");

        undo(&journal, &f);
        assert_eq!(f.run(&["show", ":a"]), "staged");
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "unstaged");
        assert_eq!(std::fs::read_to_string(f.0.join("new.txt")).unwrap(), "untracked");
        assert_eq!(f.run(&["show", ":added.txt"]), "staged new");
        assert_eq!(f.run(&["show", ":b"]), "kept");

        redo(&journal, &f);
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "one");
        assert!(!f.0.join("new.txt").exists());
        assert_eq!(f.run(&["show", ":b"]), "kept");
        assert_eq!(f.run(&["stash", "list"]), "");
    }

    #[test]
    fn undoing_a_hard_reset_brings_back_the_discarded_changes() {
        let f = Fixture::new("undo-hard-reset");
        let journal = Journal::default();
        f.write("a", "one");
        let base = f.commit("base");
        f.write("a", "two");
        let tip = f.commit("tip");
        f.write("a", "staged");
        f.run(&["add", "a"]);
        f.write("a", "unstaged");
        f.write("b", "untracked");
        let hard = |target: &str| {
            let saved = save_local_changes(&f.0).unwrap();
            let action = Action::new("reset", "base", Move::Keep)
                .detail("hard")
                .saved(saved);
            act(&journal, &f, action, &["reset", "-q", "--hard", target]);
        };
        hard(&base);
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "one");
        let step = journal.state(&f.0).unwrap().undo.unwrap();
        assert!(step.note.is_none());
        assert!(
            step.changes
                .iter()
                .any(|change| change.kind == "restore-changes")
        );
        f.write("a", "new work");
        assert!(journal.state(&f.0).unwrap().undo.unwrap().blocked.is_some());
        f.run(&["checkout", "--", "a"]);

        undo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), tip);
        assert_eq!(f.run(&["show", ":a"]), "staged");
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "unstaged");
        assert_eq!(std::fs::read_to_string(f.0.join("b")).unwrap(), "untracked");

        let step = journal.state(&f.0).unwrap().redo.unwrap();
        assert!(
            step.changes
                .iter()
                .any(|change| change.kind == "discard-changes")
        );
        redo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), base);
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "one");
        undo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), tip);
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "unstaged");

        // A hard reset to HEAD only discards changes, and is recorded so they can come back.
        hard("HEAD");
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "two");
        undo(&journal, &f);
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "unstaged");
        assert_eq!(f.run(&["show", ":a"]), "staged");
    }

    #[test]
    fn undoes_stash_creation_and_deletion() {
        let f = Fixture::new("undo-stash");
        let journal = Journal::default();
        f.write("a", "base");
        f.commit("base");
        // A different length keeps Git from treating the file as unchanged when the commit and the
        // edit land in the same timestamp tick (racy-git), which made this test intermittent.
        f.write("a", "working");
        f.write("new", "untracked");
        journal
            .record(
                &f.0,
                Action::stash("wip", None),
                || crate::stash::create_stash(&f.0, "wip", None),
                |_| Outcome::Done,
            )
            .unwrap();
        assert_eq!(f.run(&["status", "--porcelain"]), "");
        let step = journal.state(&f.0).unwrap().undo.unwrap();
        assert_eq!(step.changes[0].kind, "stash-apply");
        undo(&journal, &f);
        assert_eq!(std::fs::read_to_string(f.0.join("a")).unwrap(), "working");
        assert!(f.0.join("new").exists());
        assert!(f.run(&["stash", "list"]).is_empty());
        redo(&journal, &f);
        assert_eq!(f.run(&["status", "--porcelain"]), "");
        let stash = f.run(&["rev-parse", "stash@{0}"]);
        act(
            &journal,
            &f,
            Action::new("stash-drop", "wip", Move::Soft),
            &["stash", "drop", "-q"],
        );
        undo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "stash@{0}"]), stash);
        redo(&journal, &f);
        assert!(f.run(&["stash", "list"]).is_empty());
    }

    #[test]
    fn undoes_removing_a_file_from_a_stash_in_place() {
        let f = Fixture::new("undo-stash-file");
        let journal = Journal::default();
        f.write("a", "base");
        f.write("b", "base");
        f.commit("base");
        f.write("a", "older");
        crate::stash::create_stash(&f.0, "older", None).unwrap();
        f.write("a", "work");
        f.write("b", "work");
        crate::stash::create_stash(&f.0, "edited", None).unwrap();
        f.write("b", "newer");
        crate::stash::create_stash(&f.0, "newer", None).unwrap();
        let list = f.run(&["stash", "list", "--format=%H %gs"]);
        let id = f.run(&["rev-parse", "stash@{1}"]);
        journal
            .record(
                &f.0,
                Action::new("stash-edit", "edited", Move::Soft).detail("a"),
                || crate::stash::remove_stash_file(&f.0, &id, "a"),
                |_| Outcome::Done,
            )
            .unwrap();
        let edited = f.run(&["stash", "list", "--format=%H %gs"]);
        assert_eq!(
            f.run(&["diff", "--name-only", "stash@{1}^", "stash@{1}"]),
            "b"
        );
        let step = journal.state(&f.0).unwrap().undo.unwrap();
        assert_eq!(
            (step.changes[0].kind, step.changes[0].name.as_str()),
            ("stash-file-restore", "a")
        );
        undo(&journal, &f);
        assert_eq!(f.run(&["stash", "list", "--format=%H %gs"]), list);
        redo(&journal, &f);
        assert_eq!(f.run(&["stash", "list", "--format=%H %gs"]), edited);
    }

    #[test]
    fn records_an_operation_stopped_on_conflicts_once_it_completes() {
        let f = Fixture::new("undo-pending");
        let journal = Journal::default();
        f.write("a", "base");
        let base = f.commit("base");
        f.run(&["checkout", "-qb", "topic"]);
        f.write("a", "topic");
        f.commit("topic");
        f.run(&["checkout", "-q", "main"]);
        f.write("a", "main");
        let main = f.commit("main");
        journal
            .record(
                &f.0,
                Action::new("merge", "topic", Move::Keep),
                || Ok(git(&f.0, &["merge", "-q", "topic"]).unwrap()),
                |_| Outcome::Pending,
            )
            .unwrap();
        assert!(journal.state(&f.0).unwrap().undo.is_none());
        f.write("a", "resolved");
        f.run(&["add", "a"]);
        journal
            .record(
                &f.0,
                Action::new("merge", "", Move::Keep),
                || Ok(f.run(&["commit", "-qm", "merge"])),
                |_| Outcome::Settled { aborted: false },
            )
            .unwrap();
        let step = journal.state(&f.0).unwrap().undo.unwrap();
        assert_eq!((step.kind, step.name.as_str()), ("merge", "topic"));
        undo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), main);
        assert_ne!(main, base);
    }

    #[test]
    fn undoes_and_redoes_a_reworded_commit() {
        let f = Fixture::new("undo-reword");
        let target = f.commit("first");
        let head = f.commit("second");
        let journal = Journal::default();
        journal
            .record(
                &f.0,
                Action::new("reword", "renamed", Move::Soft),
                || crate::reword::reword_commit(&f.0, &target, "renamed", "", &head, false),
                |_| Outcome::Done,
            )
            .unwrap();
        let rewritten = f.run(&["rev-parse", "HEAD"]);
        assert_eq!(f.run(&["log", "-1", "--format=%s", "HEAD~1"]), "renamed");
        let step = journal.state(&f.0).unwrap().undo.unwrap();
        assert_eq!((step.kind, step.changes[0].kind), ("reword", "move"));
        undo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        redo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), rewritten);
    }

    #[test]
    fn undoes_and_redoes_a_squash() {
        let f = Fixture::new("undo-squash");
        f.commit("base");
        f.commit("first");
        let head = f.commit("second");
        let journal = Journal::default();
        journal
            .record(
                &f.0,
                Action::new("squash", "both", Move::Soft),
                || crate::squash::squash_commits(&f.0, &[head.clone()], "both", "", &head, false),
                |_| Outcome::Done,
            )
            .unwrap();
        let squashed = f.run(&["rev-parse", "HEAD"]);
        assert_eq!(f.run(&["rev-list", "--count", "HEAD"]), "2");
        let step = journal.state(&f.0).unwrap().undo.unwrap();
        assert_eq!((step.kind, step.changes[0].kind), ("squash", "move"));
        undo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), head);
        redo(&journal, &f);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), squashed);
    }
}
