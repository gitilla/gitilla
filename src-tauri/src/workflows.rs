use crate::{
    branches,
    pull,
    push,
    repository::{git, inspect_repository},
    sequencer,
    stash,
    tags,
    worktree::read_worktree_changes,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

const STORE_FILE: &str = "workflows.json";
const TRUST_FILE: &str = "workflows-trust.json";
const SHARED_RELATIVE_PATH: &str = ".gitilla/workflows.json";
const AUTO_STASH_MESSAGE: &str = "gitilla-workflow-autostash";
const MAX_COMMAND_OUTPUT_BYTES: usize = 32 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WorkflowScope {
    Global,
    Repo,
    Shared,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MergeStrategy {
    Auto,
    FastForward,
    NoFf,
}

impl MergeStrategy {
    fn as_merge_action(self) -> &'static str {
        match self {
            MergeStrategy::Auto => "start",
            MergeStrategy::FastForward => "fast-forward",
            MergeStrategy::NoFf => "no-ff",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum WorkflowStep {
    Fetch {
        #[serde(default)]
        remote: Option<String>,
        #[serde(default = "default_true")]
        prune: bool,
    },
    Promote {
        source: String,
        target: String,
        #[serde(default = "default_merge_strategy")]
        strategy: MergeStrategy,
        #[serde(default = "default_true")]
        pull_before: bool,
        #[serde(default = "default_true")]
        push_after: bool,
        #[serde(default)]
        remote: Option<String>,
    },
    Checkout {
        branch: String,
    },
    Merge {
        source: String,
        #[serde(default = "default_merge_strategy")]
        strategy: MergeStrategy,
    },
    Push {
        #[serde(default)]
        branch: Option<String>,
        #[serde(default)]
        remote: Option<String>,
        #[serde(default)]
        push_tags: bool,
    },
    CreateTag {
        name: String,
        #[serde(default)]
        message: Option<String>,
        #[serde(default = "default_true")]
        push: bool,
        #[serde(default)]
        remote: Option<String>,
        #[serde(default = "default_true")]
        prompt_name: bool,
    },
    Command {
        command: String,
        #[serde(default)]
        cwd: Option<String>,
        #[serde(default)]
        label: Option<String>,
    },
}

fn default_true() -> bool {
    true
}

fn default_merge_strategy() -> MergeStrategy {
    MergeStrategy::Auto
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowGuardrails {
    #[serde(default = "default_true")]
    pub auto_stash: bool,
    #[serde(default = "default_true")]
    pub restore_branch: bool,
}

impl Default for WorkflowGuardrails {
    fn default() -> Self {
        Self {
            auto_stash: true,
            restore_branch: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowDefinition {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub scope: WorkflowScope,
    #[serde(default)]
    pub repo_path: Option<String>,
    #[serde(default)]
    pub favorite: bool,
    pub steps: Vec<WorkflowStep>,
    #[serde(default)]
    pub guardrails: WorkflowGuardrails,
    #[serde(default)]
    pub last_run_at: Option<u64>,
    #[serde(default)]
    pub last_run_status: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkflowStoreFile {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    workflows: Vec<WorkflowDefinition>,
}

fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharedWorkflowsFile {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    workflows: Vec<WorkflowDefinition>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrustStoreFile {
    #[serde(default)]
    trusted_commands: HashMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepPreview {
    pub index: usize,
    pub summary: String,
    pub detail: Option<String>,
    pub commits_count: Option<usize>,
    pub fast_forward: Option<bool>,
    pub warning: Option<String>,
    pub command_preview: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightReport {
    pub workflow_id: String,
    pub workflow_name: String,
    pub scope: WorkflowScope,
    pub current_branch: Option<String>,
    pub working_tree_clean: bool,
    pub dirty_count: usize,
    pub will_auto_stash: bool,
    pub latest_tag: Option<String>,
    pub suggested_patch: String,
    pub suggested_minor: String,
    pub suggested_major: String,
    pub needs_tag_input: bool,
    pub default_tag: String,
    pub untrusted_commands: Vec<String>,
    pub step_previews: Vec<StepPreview>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StepStatus {
    Pending,
    Running,
    Done,
    Conflict,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepRunState {
    pub index: usize,
    pub title: String,
    pub status: StepStatus,
    pub detail: Option<String>,
    pub output: Option<String>,
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RunStatus {
    Running,
    PausedConflict,
    Completed,
    Failed,
    Aborted,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRunSnapshot {
    pub run_id: String,
    pub workflow_id: String,
    pub workflow_name: String,
    pub repo_path: String,
    pub status: RunStatus,
    pub current_step: usize,
    pub steps: Vec<StepRunState>,
    pub conflict_files: Vec<String>,
    pub original_branch: Option<String>,
    pub auto_stashed: bool,
    pub resolved_tag: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
struct PendingPostMerge {
    target_branch: String,
    push_after: bool,
    remote: Option<String>,
}

/// The merge a workflow waits for while it is paused: the commit merged and the branch receiving it.
#[derive(Debug, Clone)]
struct PendingMerge {
    source: String,
    branch: String,
}

#[derive(Debug, Clone)]
struct ActiveRun {
    workflow: WorkflowDefinition,
    snapshot: WorkflowRunSnapshot,
    resolved_tag: String,
    next_patch: String,
    next_minor: String,
    next_major: String,
    repo_name: String,
    pending_post_merge: Option<PendingPostMerge>,
    pending_merge: Option<PendingMerge>,
}

#[derive(Default)]
pub struct WorkflowRunner {
    runs: Mutex<HashMap<String, ActiveRun>>,
}

impl WorkflowRunner {
    pub fn active_snapshot(&self, repo_path: &Path) -> Option<WorkflowRunSnapshot> {
        let key = canonical_repo_key(repo_path);
        self.runs
            .lock()
            .ok()?
            .get(&key)
            .map(|run| run.snapshot.clone())
    }

    pub fn clear_finished(&self, repo_path: &Path) {
        let key = canonical_repo_key(repo_path);
        if let Ok(mut map) = self.runs.lock() {
            if let Some(run) = map.get(&key) {
                if matches!(
                    run.snapshot.status,
                    RunStatus::Completed | RunStatus::Aborted | RunStatus::Failed
                ) {
                    map.remove(&key);
                }
            }
        }
    }
}

fn canonical_repo_key(path: &Path) -> String {
    inspect_repository(path)
        .map(|repo| repo.path)
        .unwrap_or_else(|_| path.to_string_lossy().into_owned())
}

fn repo_display_name(root: &Path) -> String {
    root.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned())
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn today_iso() -> String {
    let secs = now_unix() as i64;
    // Civil date from Unix days (Howard Hinnant algorithm) — zero external dependencies.
    let z = secs.div_euclid(86_400) + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

fn read_user_store(config_dir: &Path) -> WorkflowStoreFile {
    let path = config_dir.join(STORE_FILE);
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<WorkflowStoreFile>(&raw).ok())
        .unwrap_or_default()
}

fn write_user_store(config_dir: &Path, store: &WorkflowStoreFile) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|e| format!("Failed to create config dir: {e}"))?;
    let path = config_dir.join(STORE_FILE);
    let body = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Failed to serialize workflows: {e}"))?;
    fs::write(path, body).map_err(|e| format!("Failed to save workflows: {e}"))
}

fn read_shared_store(repo_root: &Path) -> Vec<WorkflowDefinition> {
    let path = repo_root.join(SHARED_RELATIVE_PATH);
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(mut parsed) = serde_json::from_str::<SharedWorkflowsFile>(&raw) else {
        return Vec::new();
    };
    for wf in &mut parsed.workflows {
        wf.scope = WorkflowScope::Shared;
        wf.repo_path = Some(repo_root.to_string_lossy().into_owned());
    }
    parsed.workflows
}

fn write_shared_store(repo_root: &Path, workflows: &[WorkflowDefinition]) -> Result<(), String> {
    let path = repo_root.join(SHARED_RELATIVE_PATH);
    if workflows.is_empty() {
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create .gitilla directory: {e}"))?;
    }
    let cleaned: Vec<WorkflowDefinition> = workflows
        .iter()
        .cloned()
        .map(|mut wf| {
            wf.scope = WorkflowScope::Shared;
            wf.repo_path = None;
            wf.last_run_at = None;
            wf.last_run_status = None;
            wf
        })
        .collect();
    let payload = SharedWorkflowsFile {
        schema_version: 1,
        workflows: cleaned,
    };
    let body = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("Failed to serialize shared workflows: {e}"))?;
    fs::write(path, format!("{body}\n"))
        .map_err(|e| format!("Failed to write .gitilla/workflows.json: {e}"))
}

fn read_trust_store(config_dir: &Path) -> TrustStoreFile {
    let path = config_dir.join(TRUST_FILE);
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<TrustStoreFile>(&raw).ok())
        .unwrap_or_default()
}

fn write_trust_store(config_dir: &Path, store: &TrustStoreFile) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|e| format!("Failed to create config dir: {e}"))?;
    let path = config_dir.join(TRUST_FILE);
    let body = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Failed to serialize workflow trust store: {e}"))?;
    fs::write(path, body).map_err(|e| format!("Failed to write workflow trust store: {e}"))
}

fn record_trusted_commands(
    config_dir: &Path,
    repo_key: &str,
    commands: &[String],
) -> Result<(), String> {
    if commands.is_empty() {
        return Ok(());
    }
    let mut store = read_trust_store(config_dir);
    let entry = store
        .trusted_commands
        .entry(repo_key.to_owned())
        .or_default();
    for cmd in commands {
        if !entry.contains(cmd) {
            entry.push(cmd.clone());
        }
    }
    write_trust_store(config_dir, &store)
}

fn untrusted_shared_commands(
    config_dir: &Path,
    repo_key: &str,
    workflow: &WorkflowDefinition,
) -> Vec<String> {
    if workflow.scope != WorkflowScope::Shared {
        return Vec::new();
    }
    let store = read_trust_store(config_dir);
    let trusted: HashSet<&str> = store
        .trusted_commands
        .get(repo_key)
        .map(|list| list.iter().map(String::as_str).collect())
        .unwrap_or_default();
    let mut untrusted = Vec::new();
    for step in &workflow.steps {
        if let WorkflowStep::Command { command, .. } = step {
            let trimmed = command.trim();
            if !trimmed.is_empty() && !trusted.contains(trimmed) && !untrusted.iter().any(|c| c == trimmed) {
                untrusted.push(trimmed.to_owned());
            }
        }
    }
    untrusted
}

pub fn list_workflows(config_dir: &Path, repo_path: &Path) -> Result<Vec<WorkflowDefinition>, String> {
    let repo_key = canonical_repo_key(repo_path);
    let user_store = read_user_store(config_dir);
    let mut items: Vec<WorkflowDefinition> = read_shared_store(Path::new(&repo_key));

    for wf in user_store.workflows {
        match wf.scope {
            WorkflowScope::Global => items.push(wf),
            WorkflowScope::Repo => {
                if wf.repo_path.as_deref() == Some(repo_key.as_str()) {
                    items.push(wf);
                }
            }
            WorkflowScope::Shared => {}
        }
    }

    // Favorites first, then shared, then repo, then global, then name.
    items.sort_by(|a, b| {
        b.favorite
            .cmp(&a.favorite)
            .then_with(|| scope_rank(&a.scope).cmp(&scope_rank(&b.scope)))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(items)
}

fn scope_rank(scope: &WorkflowScope) -> u8 {
    match scope {
        WorkflowScope::Shared => 0,
        WorkflowScope::Repo => 1,
        WorkflowScope::Global => 2,
    }
}

pub fn save_workflow(
    config_dir: &Path,
    repo_path: &Path,
    mut workflow: WorkflowDefinition,
) -> Result<WorkflowDefinition, String> {
    let name = workflow.name.trim().to_owned();
    if name.is_empty() {
        return Err("Workflow name cannot be empty.".into());
    }
    if workflow.steps.is_empty() {
        return Err("Workflow must contain at least one step.".into());
    }
    workflow.name = name;
    if workflow.id.trim().is_empty() {
        workflow.id = format!("wf-{}", now_unix());
    }

    let repo_key = canonical_repo_key(repo_path);
    let repo_root = Path::new(&repo_key);

    // Always clean out any previous copy with the same id from both stores so scope moves cleanly.
    let mut user_store = read_user_store(config_dir);
    user_store.workflows.retain(|w| w.id != workflow.id);
    let mut shared = read_shared_store(repo_root);
    let had_shared = shared.iter().any(|w| w.id == workflow.id);
    shared.retain(|w| w.id != workflow.id);

    match workflow.scope {
        WorkflowScope::Shared => {
            workflow.repo_path = Some(repo_key.clone());
            shared.push(workflow.clone());
            write_shared_store(repo_root, &shared)?;
            write_user_store(config_dir, &user_store)?;
        }
        WorkflowScope::Repo => {
            workflow.repo_path = Some(repo_key.clone());
            user_store.workflows.push(workflow.clone());
            write_user_store(config_dir, &user_store)?;
            if had_shared {
                write_shared_store(repo_root, &shared)?;
            }
        }
        WorkflowScope::Global => {
            workflow.repo_path = None;
            user_store.workflows.push(workflow.clone());
            write_user_store(config_dir, &user_store)?;
            if had_shared {
                write_shared_store(repo_root, &shared)?;
            }
        }
    }
    Ok(workflow)
}

pub fn delete_workflow(config_dir: &Path, repo_path: &Path, workflow_id: &str) -> Result<(), String> {
    let repo_key = canonical_repo_key(repo_path);
    let repo_root = Path::new(&repo_key);

    let mut user_store = read_user_store(config_dir);
    let before = user_store.workflows.len();
    user_store.workflows.retain(|w| w.id != workflow_id);
    if user_store.workflows.len() != before {
        write_user_store(config_dir, &user_store)?;
    }

    let mut shared = read_shared_store(repo_root);
    let before_shared = shared.len();
    shared.retain(|w| w.id != workflow_id);
    if shared.len() != before_shared {
        write_shared_store(repo_root, &shared)?;
    }
    Ok(())
}

fn record_last_run(config_dir: &Path, workflow_id: &str, status: &str) {
    let mut store = read_user_store(config_dir);
    let mut changed = false;
    for wf in &mut store.workflows {
        if wf.id == workflow_id {
            wf.last_run_at = Some(now_unix());
            wf.last_run_status = Some(status.to_owned());
            changed = true;
        }
    }
    if changed {
        let _ = write_user_store(config_dir, &store);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct SemVer {
    major: u64,
    minor: u64,
    patch: u64,
}

fn parse_semver(tag: &str) -> Option<(String, SemVer)> {
    let trimmed = tag.trim();
    let (prefix, rest) = if let Some(r) = trimmed.strip_prefix('v') {
        ("v".to_owned(), r)
    } else if let Some(r) = trimmed.strip_prefix('V') {
        ("V".to_owned(), r)
    } else {
        (String::new(), trimmed)
    };
    let core = rest.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((prefix, SemVer { major, minor, patch }))
}

pub fn suggest_next_tags(tags_list: &[String]) -> (Option<String>, String, String, String) {
    let mut best: Option<(SemVer, String, String)> = None;
    for raw in tags_list {
        if let Some((prefix, ver)) = parse_semver(raw) {
            let replace = match &best {
                None => true,
                Some((best_ver, _, _)) => ver > *best_ver,
            };
            if replace {
                best = Some((ver, prefix, raw.trim().to_owned()));
            }
        }
    }
    match best {
        Some((ver, prefix, latest)) => (
            Some(latest),
            format!("{prefix}{}.{}.{}", ver.major, ver.minor, ver.patch + 1),
            format!("{prefix}{}.{}.0", ver.major, ver.minor + 1),
            format!("{prefix}{}.0.0", ver.major + 1),
        ),
        None => (None, "v0.1.0".into(), "v0.1.0".into(), "v1.0.0".into()),
    }
}

fn repo_tags(root: &Path) -> Vec<String> {
    let Ok(output) = git(root, &["tag", "--list"]) else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

pub fn expand_template(
    input: &str,
    branch: &str,
    tag: &str,
    next_patch: &str,
    next_minor: &str,
    next_major: &str,
    repo_name: &str,
    date: &str,
) -> String {
    input
        .replace("{{branch}}", branch)
        .replace("{{current_branch}}", branch)
        .replace("{{tag}}", tag)
        .replace("{{semver}}", tag)
        .replace("{{next_patch}}", next_patch)
        .replace("{{next_minor}}", next_minor)
        .replace("{{next_major}}", next_major)
        .replace("{{repo_name}}", repo_name)
        .replace("{{date}}", date)
}

fn ref_exists(root: &Path, full_ref: &str) -> bool {
    git(root, &["show-ref", "--verify", "--quiet", full_ref])
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn resolve_branch_ref(root: &Path, branch: &str, remote: Option<&str>) -> Option<String> {
    let local = format!("refs/heads/{branch}");
    if ref_exists(root, &local) {
        return Some(local);
    }
    let remote_name = remote.unwrap_or("origin");
    let remote_ref = format!("refs/remotes/{remote_name}/{branch}");
    if ref_exists(root, &remote_ref) {
        return Some(remote_ref);
    }
    None
}

fn default_remote_for_repo(root: &Path, preferred: Option<&str>) -> String {
    if let Some(r) = preferred.filter(|s| !s.trim().is_empty()) {
        return r.trim().to_owned();
    }
    if let Ok(info) = pull::read_pull_info(root) {
        if let Some(r) = info.upstream_remote {
            return r;
        }
    }
    if let Ok(output) = git(root, &["remote"]) {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            let remotes: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
            if remotes.contains(&"origin") {
                return "origin".into();
            }
            if let Some(first) = remotes.first() {
                return (*first).to_owned();
            }
        }
    }
    "origin".into()
}

fn step_display_title(step: &WorkflowStep, resolved_tag: &str) -> String {
    match step {
        WorkflowStep::Fetch { remote, prune } => {
            let r = remote.as_deref().unwrap_or("origin");
            if *prune {
                format!("Fetch {r} (--prune)")
            } else {
                format!("Fetch {r}")
            }
        }
        WorkflowStep::Promote {
            source,
            target,
            push_after,
            ..
        } => {
            if *push_after {
                format!("Promote {source} → {target} (+ push)")
            } else {
                format!("Promote {source} → {target}")
            }
        }
        WorkflowStep::Checkout { branch } => format!("Checkout {branch}"),
        WorkflowStep::Merge { source, .. } => format!("Merge {source}"),
        WorkflowStep::Push {
            branch,
            remote,
            push_tags,
        } => {
            let r = remote.as_deref().unwrap_or("origin");
            if *push_tags {
                format!("Push tags → {r}")
            } else if let Some(b) = branch {
                format!("Push {b} → {r}")
            } else {
                format!("Push → {r}")
            }
        }
        WorkflowStep::CreateTag { name, push, .. } => {
            let tag_label = if !resolved_tag.is_empty()
                && (name.contains("{{") || name.trim().is_empty())
            {
                resolved_tag.to_owned()
            } else {
                name.clone()
            };
            if *push {
                format!("Tag {tag_label} (+ push)")
            } else {
                format!("Tag {tag_label}")
            }
        }
        WorkflowStep::Command { command, label, .. } => {
            if let Some(l) = label.as_deref().filter(|s| !s.trim().is_empty()) {
                l.trim().to_owned()
            } else {
                format!("Run: {}", command.trim())
            }
        }
    }
}

fn find_workflow(
    config_dir: &Path,
    repo_path: &Path,
    workflow_id: &str,
) -> Result<WorkflowDefinition, String> {
    list_workflows(config_dir, repo_path)?
        .into_iter()
        .find(|w| w.id == workflow_id)
        .ok_or_else(|| format!("Workflow '{workflow_id}' not found."))
}

pub fn preflight(
    config_dir: &Path,
    repo_path: &Path,
    workflow_id: &str,
    tag_override: Option<&str>,
) -> Result<PreflightReport, String> {
    let repo = inspect_repository(repo_path)?;
    if repo.bare {
        return Err("Workflows cannot run on a bare repository.".into());
    }
    let root = Path::new(&repo.path);
    let workflow = find_workflow(config_dir, root, workflow_id)?;
    let changes = read_worktree_changes(root)?;
    let dirty_count = changes.staged.len() + changes.unstaged.len() + changes.conflicts.len();
    let working_tree_clean = dirty_count == 0;
    let will_auto_stash = !working_tree_clean && workflow.guardrails.auto_stash;

    let all_tags = repo_tags(root);
    let (latest_tag, suggested_patch, suggested_minor, suggested_major) =
        suggest_next_tags(&all_tags);

    let needs_tag_input = workflow.steps.iter().any(|step| match step {
        WorkflowStep::CreateTag {
            name, prompt_name, ..
        } => *prompt_name || name.contains("{{tag}}") || name.contains("{{semver}}"),
        WorkflowStep::Command { command, .. } => {
            command.contains("{{tag}}") || command.contains("{{semver}}")
        }
        _ => false,
    });

    let current_branch = repo.branch.clone().unwrap_or_default();
    let repo_name = repo_display_name(root);
    let date = today_iso();
    let default_tag = tag_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| {
            workflow
                .steps
                .iter()
                .find_map(|s| match s {
                    WorkflowStep::CreateTag { name, .. } => {
                        let expanded = expand_template(
                            name,
                            &current_branch,
                            &suggested_patch,
                            &suggested_patch,
                            &suggested_minor,
                            &suggested_major,
                            &repo_name,
                            &date,
                        );
                        (!expanded.trim().is_empty()).then_some(expanded)
                    }
                    _ => None,
                })
                .unwrap_or_else(|| suggested_patch.clone())
        });

    let untrusted_commands = untrusted_shared_commands(config_dir, &repo.path, &workflow);

    let mut step_previews = Vec::with_capacity(workflow.steps.len());
    for (index, step) in workflow.steps.iter().enumerate() {
        let mut commits_count = None;
        let mut fast_forward = None;
        let mut warning = None;
        let mut detail = None;
        let mut command_preview = None;

        match step {
            WorkflowStep::Promote {
                source,
                target,
                strategy,
                remote,
                ..
            } => {
                let src_ref = resolve_branch_ref(root, source, remote.as_deref());
                let tgt_ref = resolve_branch_ref(root, target, remote.as_deref());
                match (src_ref, tgt_ref) {
                    (Some(s), Some(t)) => {
                        if let Ok(out) = git(root, &["rev-list", "--count", &format!("{t}..{s}")]) {
                            if out.status.success() {
                                commits_count = String::from_utf8_lossy(&out.stdout)
                                    .trim()
                                    .parse::<usize>()
                                    .ok();
                            }
                        }
                        if let Ok(out) = git(root, &["merge-base", "--is-ancestor", &t, &s]) {
                            fast_forward = Some(out.status.success());
                        }
                        let strat_label = match strategy {
                            MergeStrategy::Auto => "auto",
                            MergeStrategy::FastForward => "ff-only",
                            MergeStrategy::NoFf => "no-ff",
                        };
                        detail = Some(format!("strategy: {strat_label}"));
                        if *strategy == MergeStrategy::FastForward && fast_forward == Some(false) {
                            warning = Some(format!(
                                "Branch '{target}' diverged from '{source}': fast-forward will fail."
                            ));
                        }
                    }
                    (None, _) => {
                        warning = Some(format!("Source branch '{source}' not found locally or on remote."));
                    }
                    (_, None) => {
                        warning = Some(format!("Target branch '{target}' not found locally or on remote."));
                    }
                }
            }
            WorkflowStep::Checkout { branch } => {
                if resolve_branch_ref(root, branch, None).is_none() {
                    warning = Some(format!("Branch '{branch}' not found locally or on remote."));
                }
            }
            WorkflowStep::Merge { source, .. } => {
                if resolve_branch_ref(root, source, None).is_none() {
                    warning = Some(format!("Branch '{source}' not found locally or on remote."));
                }
            }
            WorkflowStep::CreateTag { name, .. } => {
                let resolved = expand_template(
                    name,
                    &current_branch,
                    &default_tag,
                    &suggested_patch,
                    &suggested_minor,
                    &suggested_major,
                    &repo_name,
                    &date,
                );
                detail = Some(resolved.clone());
                if ref_exists(root, &format!("refs/tags/{resolved}")) {
                    warning = Some(format!("Tag '{resolved}' already exists."));
                }
            }
            WorkflowStep::Command { command, cwd, .. } => {
                let expanded = expand_template(
                    command,
                    &current_branch,
                    &default_tag,
                    &suggested_patch,
                    &suggested_minor,
                    &suggested_major,
                    &repo_name,
                    &date,
                );
                command_preview = Some(expanded);
                if let Some(dir) = cwd.as_deref().filter(|s| !s.trim().is_empty()) {
                    detail = Some(format!("cwd: {dir}"));
                }
            }
            _ => {}
        }

        step_previews.push(StepPreview {
            index,
            summary: step_display_title(step, &default_tag),
            detail,
            commits_count,
            fast_forward,
            warning,
            command_preview,
        });
    }

    Ok(PreflightReport {
        workflow_id: workflow.id,
        workflow_name: workflow.name,
        scope: workflow.scope,
        current_branch: repo.branch,
        working_tree_clean,
        dirty_count,
        will_auto_stash,
        latest_tag,
        suggested_patch,
        suggested_minor,
        suggested_major,
        needs_tag_input,
        default_tag,
        untrusted_commands,
        step_previews,
    })
}

fn ensure_checked_out_branch(root: &Path, branch: &str, remote: Option<&str>) -> Result<(), String> {
    let repo = inspect_repository(root)?;
    if repo.branch.as_deref() == Some(branch) {
        return Ok(());
    }
    if ref_exists(root, &format!("refs/heads/{branch}")) {
        branches::update_branch(root, "checkout", "local", branch, "")?;
        return Ok(());
    }
    let remote_name = default_remote_for_repo(root, remote);
    let remote_branch = format!("{remote_name}/{branch}");
    if ref_exists(root, &format!("refs/remotes/{remote_branch}")) {
        branches::update_branch(root, "checkout", "remote", &remote_branch, "")?;
        return Ok(());
    }
    Err(format!("Branch '{branch}' does not exist locally or on '{remote_name}'."))
}

fn run_shell_command(root: &Path, command: &str, cwd: Option<&str>) -> Result<String, String> {
    let work_dir: PathBuf = match cwd.map(str::trim).filter(|s| !s.is_empty()) {
        Some(rel) => {
            let candidate = root.join(rel);
            if !candidate.exists() {
                return Err(format!("Working directory '{rel}' does not exist."));
            }
            candidate
        }
        None => root.to_path_buf(),
    };

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        crate::repository::hide_console_window(&mut c);
        c.args(["/C", command]);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = Command::new("/bin/sh");
        c.args(["-c", command]);
        c
    };

    let output = cmd
        .current_dir(&work_dir)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to execute command: {e}"))?;

    let mut combined = String::new();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stdout.trim().is_empty() {
        combined.push_str(stdout.trim_end());
    }
    if !stderr.trim().is_empty() {
        if !combined.is_empty() {
            combined.push('\n');
        }
        combined.push_str(stderr.trim_end());
    }
    if combined.len() > MAX_COMMAND_OUTPUT_BYTES {
        combined.truncate(MAX_COMMAND_OUTPUT_BYTES);
        combined.push_str("\n… (output truncated)");
    }

    if output.status.success() {
        Ok(combined)
    } else {
        let code = output
            .status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "signal".into());
        if combined.is_empty() {
            Err(format!("Command exited with code {code}."))
        } else {
            Err(format!("Command exited with code {code}:\n{combined}"))
        }
    }
}

fn finalize_guardrails(root: &Path, run: &mut ActiveRun) -> Result<(), String> {
    if run.workflow.guardrails.restore_branch {
        if let Some(orig) = run.snapshot.original_branch.clone() {
            let repo = inspect_repository(root)?;
            if repo.branch.as_deref() != Some(orig.as_str()) {
                ensure_checked_out_branch(root, &orig, None)?;
            }
        }
    }
    if run.snapshot.auto_stashed {
        if let Ok(stashes) = stash::read_stashes(root) {
            if let Some(entry) = stashes
                .iter()
                .find(|s| s.message.contains(AUTO_STASH_MESSAGE))
            {
                let _ = stash::stash_action(root, &entry.id, "pop");
            }
        }
        run.snapshot.auto_stashed = false;
    }
    Ok(())
}

fn annotate_dirty_worktree_error(root: &Path, err: String) -> String {
    if !err.contains("dirtyWorkingTree") {
        return err;
    }
    let Ok(changes) = read_worktree_changes(root) else {
        return err;
    };
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    for entry in changes
        .conflicts
        .iter()
        .chain(changes.staged.iter())
        .chain(changes.unstaged.iter())
    {
        if seen.insert(entry.path.clone()) {
            files.push(entry.path.clone());
        }
    }
    if files.is_empty() {
        return err;
    }
    const MAX_SHOWN: usize = 5;
    let shown = files
        .iter()
        .take(MAX_SHOWN)
        .cloned()
        .collect::<Vec<_>>()
        .join(", ");
    if files.len() > MAX_SHOWN {
        format!("{err}\n{shown} (+{})", files.len() - MAX_SHOWN)
    } else {
        format!("{err}\n{shown}")
    }
}

enum StepOutcome {
    Done {
        detail: Option<String>,
        output: Option<String>,
    },
    PausedConflict {
        files: Vec<String>,
        post_merge: Option<PendingPostMerge>,
    },
}

fn merge_head(root: &Path) -> Option<String> {
    let output = git(root, &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

/// Fails when a merge without conflicts is still open, because a hook or its signature stopped it:
/// the next steps would publish the old commit. The merge is undone, so that the step can be tried
/// again, unless that would lose something.
fn ensure_merged(root: &Path, state: &sequencer::CommitOperationState) -> Result<(), String> {
    if !state.active {
        return Ok(());
    }
    if only_merge_staged(root) && sequencer::recreated_files(root).is_ok_and(|files| files.is_empty()) {
        let _ = sequencer::run_merge(root, "abort", "", "", "");
    }
    Err(if merge_head(root).is_some() {
        app_error!("workflows.error.mergeOpen", detail = state.detail)
    } else {
        state.detail.clone()
    })
}

/// Whether the index is exactly what the merge produced. Aborting drops all that is staged, also
/// what the user or a hook added while Git waited for the signature. When in doubt, as with a Git
/// too old to compare, the answer is no.
fn only_merge_staged(root: &Path) -> bool {
    let tree = |args: &[&str]| git(root, args).ok().filter(|output| output.status.success()).map(|output| output.stdout);
    let merged = tree(&["merge-tree", "--write-tree", "HEAD", "MERGE_HEAD"]);
    merged.is_some() && merged == tree(&["write-tree"])
}

fn execute_single_step(
    root: &Path,
    step: &WorkflowStep,
    run: &ActiveRun,
) -> Result<StepOutcome, String> {
    let date = today_iso();
    let repo = inspect_repository(root)?;
    let cur_branch = repo.branch.clone().unwrap_or_default();

    match step {
        WorkflowStep::Fetch { remote, prune } => {
            let result = pull::fetch_remotes(root, remote.as_deref(), *prune)?;
            Ok(StepOutcome::Done {
                detail: Some(if result.message.is_empty() {
                    "Remotes updated".into()
                } else {
                    result.message
                }),
                output: None,
            })
        }
        WorkflowStep::Checkout { branch } => {
            ensure_checked_out_branch(root, branch, None)?;
            Ok(StepOutcome::Done {
                detail: Some(format!("Switched to {branch}")),
                output: None,
            })
        }
        WorkflowStep::Merge { source, strategy } => {
            let repo = inspect_repository(root)?;
            let head = repo
                .head
                .ok_or_else(|| "Cannot merge on an unborn branch.".to_owned())?;
            let current = repo
                .branch
                .ok_or_else(|| "Cannot merge on a detached HEAD.".to_owned())?;
            let source_ref = resolve_branch_ref(root, source, None)
                .ok_or_else(|| format!("Source branch '{source}' not found."))?;
            let state = sequencer::run_merge(
                root,
                strategy.as_merge_action(),
                &source_ref,
                &head,
                &current,
            )
            .map_err(|err| annotate_dirty_worktree_error(root, err))?;
            if state.active && state.conflicts > 0 {
                let files = read_worktree_changes(root)?
                    .conflicts
                    .into_iter()
                    .map(|f| f.path)
                    .collect();
                return Ok(StepOutcome::PausedConflict {
                    files,
                    post_merge: None,
                });
            }
            ensure_merged(root, &state)?;
            Ok(StepOutcome::Done {
                detail: Some(if state.detail.is_empty() {
                    format!("Merged {source} into {current}")
                } else {
                    state.detail
                }),
                output: None,
            })
        }
        WorkflowStep::Promote {
            source,
            target,
            strategy,
            pull_before,
            push_after,
            remote,
        } => {
            ensure_checked_out_branch(root, target, remote.as_deref())?;

            if *pull_before {
                if let Ok(info) = pull::read_pull_info(root) {
                    if let (Some(up_remote), Some(up_branch)) =
                        (info.upstream_remote.as_deref(), info.upstream_branch.as_deref())
                    {
                        pull::pull_branch(root, target, up_remote, up_branch, "ff-only", None)?;
                    }
                }
            }

            let repo_after = inspect_repository(root)?;
            let head = repo_after
                .head
                .ok_or_else(|| format!("Target branch '{target}' has no commits."))?;
            let source_ref = resolve_branch_ref(root, source, remote.as_deref())
                .ok_or_else(|| format!("Source branch '{source}' not found."))?;

            let merge_state = sequencer::run_merge(
                root,
                strategy.as_merge_action(),
                &source_ref,
                &head,
                target,
            )
            .map_err(|err| annotate_dirty_worktree_error(root, err))?;
            if merge_state.active && merge_state.conflicts > 0 {
                let files = read_worktree_changes(root)?
                    .conflicts
                    .into_iter()
                    .map(|f| f.path)
                    .collect();
                return Ok(StepOutcome::PausedConflict {
                    files,
                    post_merge: Some(PendingPostMerge {
                        target_branch: target.clone(),
                        push_after: *push_after,
                        remote: remote.clone(),
                    }),
                });
            }
            ensure_merged(root, &merge_state)?;

            if *push_after {
                let remote_name = default_remote_for_repo(root, remote.as_deref());
                push::push_branch(root, target, &remote_name, target, false, false)?;
                Ok(StepOutcome::Done {
                    detail: Some(format!("{source} → {target} merged & pushed to {remote_name}")),
                    output: None,
                })
            } else {
                Ok(StepOutcome::Done {
                    detail: Some(format!("{source} → {target} merged locally")),
                    output: None,
                })
            }
        }
        WorkflowStep::Push {
            branch,
            remote,
            push_tags,
        } => {
            let remote_name = default_remote_for_repo(root, remote.as_deref());
            if *push_tags {
                tags::push_tags(root, &remote_name, &[], false, false)?;
                Ok(StepOutcome::Done {
                    detail: Some(format!("Pushed tags to {remote_name}")),
                    output: None,
                })
            } else {
                let target_branch = match branch.as_deref().filter(|s| !s.trim().is_empty()) {
                    Some(b) => {
                        ensure_checked_out_branch(root, b, Some(&remote_name))?;
                        b.to_owned()
                    }
                    None => {
                        if cur_branch.is_empty() {
                            return Err("Cannot push from a detached HEAD.".into());
                        }
                        cur_branch.clone()
                    }
                };
                push::push_branch(root, &target_branch, &remote_name, &target_branch, false, false)?;
                Ok(StepOutcome::Done {
                    detail: Some(format!("Pushed {target_branch} to {remote_name}")),
                    output: None,
                })
            }
        }
        WorkflowStep::CreateTag {
            name,
            message,
            push,
            remote,
            ..
        } => {
            let repo = inspect_repository(root)?;
            let head = repo
                .head
                .ok_or_else(|| "Cannot tag an unborn branch.".to_owned())?;
            let tag_name = if !run.resolved_tag.is_empty()
                && (name.contains("{{") || name.trim().is_empty())
            {
                run.resolved_tag.clone()
            } else {
                expand_template(
                    name,
                    &cur_branch,
                    &run.resolved_tag,
                    &run.next_patch,
                    &run.next_minor,
                    &run.next_major,
                    &run.repo_name,
                    &date,
                )
            };
            let tag_msg = message
                .as_deref()
                .map(|m| {
                    expand_template(
                        m,
                        &cur_branch,
                        &tag_name,
                        &run.next_patch,
                        &run.next_minor,
                        &run.next_major,
                        &run.repo_name,
                        &date,
                    )
                })
                .unwrap_or_default();
            tags::create_tag(root, &head, &tag_name, &tag_msg, false)?;
            if *push {
                let remote_name = default_remote_for_repo(root, remote.as_deref());
                tags::push_tags(root, &remote_name, &[tag_name.clone()], false, false)?;
                Ok(StepOutcome::Done {
                    detail: Some(format!("Created and pushed tag {tag_name} to {remote_name}")),
                    output: None,
                })
            } else {
                Ok(StepOutcome::Done {
                    detail: Some(format!("Created local tag {tag_name}")),
                    output: None,
                })
            }
        }
        WorkflowStep::Command { command, cwd, .. } => {
            let expanded = expand_template(
                command,
                &cur_branch,
                &run.resolved_tag,
                &run.next_patch,
                &run.next_minor,
                &run.next_major,
                &run.repo_name,
                &date,
            );
            let output = run_shell_command(root, &expanded, cwd.as_deref())?;
            Ok(StepOutcome::Done {
                detail: Some("Command succeeded (exit 0)".into()),
                output: (!output.is_empty()).then_some(output),
            })
        }
    }
}

fn drive_steps<F>(
    config_dir: &Path,
    runner: &WorkflowRunner,
    repo_key: &str,
    start_index: usize,
    mut emit: F,
) -> Result<WorkflowRunSnapshot, String>
where
    F: FnMut(&WorkflowRunSnapshot),
{
    let root = Path::new(repo_key);
    let mut run = {
        let map = runner.runs.lock().map_err(|_| "Workflow runner lock poisoned.")?;
        map.get(repo_key)
            .cloned()
            .ok_or_else(|| "No active workflow run for this repository.".to_owned())?
    };

    run.snapshot.status = RunStatus::Running;
    run.snapshot.error = None;
    run.snapshot.conflict_files.clear();

    let total = run.workflow.steps.len();
    for idx in start_index..total {
        run.snapshot.current_step = idx;
        run.snapshot.steps[idx].status = StepStatus::Running;
        run.snapshot.steps[idx].detail = None;
        run.snapshot.steps[idx].output = None;
        save_active(runner, repo_key, &run);
        emit(&run.snapshot);

        let started = Instant::now();
        let step = run.workflow.steps[idx].clone();
        match execute_single_step(root, &step, &run) {
            Ok(StepOutcome::Done { detail, output }) => {
                run.snapshot.steps[idx].status = StepStatus::Done;
                run.snapshot.steps[idx].detail = detail;
                run.snapshot.steps[idx].output = output;
                run.snapshot.steps[idx].duration_ms = Some(started.elapsed().as_millis() as u64);
                save_active(runner, repo_key, &run);
                emit(&run.snapshot);
            }
            Ok(StepOutcome::PausedConflict { files, post_merge }) => {
                run.snapshot.steps[idx].status = StepStatus::Conflict;
                run.snapshot.steps[idx].detail = Some(format!(
                    "Merge conflict in {} file(s) — resolve conflicts and resume.",
                    files.len()
                ));
                run.snapshot.steps[idx].duration_ms = Some(started.elapsed().as_millis() as u64);
                run.snapshot.status = RunStatus::PausedConflict;
                run.snapshot.conflict_files = files;
                run.pending_post_merge = post_merge;
                let branch = inspect_repository(root)?.branch;
                run.pending_merge = merge_head(root).zip(branch).map(|(source, branch)| PendingMerge { source, branch });
                save_active(runner, repo_key, &run);
                record_last_run(config_dir, &run.workflow.id, "conflict");
                emit(&run.snapshot);
                return Ok(run.snapshot);
            }
            Err(err) => {
                run.snapshot.steps[idx].status = StepStatus::Failed;
                run.snapshot.steps[idx].detail = Some(err.clone());
                run.snapshot.steps[idx].duration_ms = Some(started.elapsed().as_millis() as u64);
                run.snapshot.status = RunStatus::Failed;
                run.snapshot.error = Some(err);
                save_active(runner, repo_key, &run);
                record_last_run(config_dir, &run.workflow.id, "failed");
                emit(&run.snapshot);
                return Ok(run.snapshot);
            }
        }
    }

    if let Err(err) = finalize_guardrails(root, &mut run) {
        run.snapshot.status = RunStatus::Failed;
        run.snapshot.error = Some(err);
        save_active(runner, repo_key, &run);
        record_last_run(config_dir, &run.workflow.id, "failed");
        emit(&run.snapshot);
        return Ok(run.snapshot);
    }

    run.snapshot.status = RunStatus::Completed;
    save_active(runner, repo_key, &run);
    record_last_run(config_dir, &run.workflow.id, "success");
    emit(&run.snapshot);
    Ok(run.snapshot)
}

fn save_active(runner: &WorkflowRunner, repo_key: &str, run: &ActiveRun) {
    if let Ok(mut map) = runner.runs.lock() {
        map.insert(repo_key.to_owned(), run.clone());
    }
}

pub fn run_workflow<F>(
    config_dir: &Path,
    runner: &WorkflowRunner,
    repo_path: &Path,
    workflow_id: &str,
    tag_override: Option<&str>,
    trust_commands: bool,
    emit: F,
) -> Result<WorkflowRunSnapshot, String>
where
    F: FnMut(&WorkflowRunSnapshot),
{
    let repo = inspect_repository(repo_path)?;
    if repo.bare {
        return Err("Workflows cannot run on a bare repository.".into());
    }
    let root = Path::new(&repo.path);
    let workflow = find_workflow(config_dir, root, workflow_id)?;

    let untrusted = untrusted_shared_commands(config_dir, &repo.path, &workflow);
    if !untrusted.is_empty() {
        if trust_commands {
            record_trusted_commands(config_dir, &repo.path, &untrusted)?;
        } else {
            return Err(
                "This shared repository workflow contains unapproved shell commands. Approve them in pre-flight before running."
                    .into(),
            );
        }
    }

    let changes = read_worktree_changes(root)?;
    if !changes.conflicts.is_empty() {
        return Err("Resolve existing merge conflicts before running a workflow.".into());
    }
    let dirty = !changes.staged.is_empty() || !changes.unstaged.is_empty();
    let mut auto_stashed = false;
    if dirty {
        if workflow.guardrails.auto_stash {
            stash::create_stash(root, AUTO_STASH_MESSAGE, None)?;
            auto_stashed = true;
        } else {
            return Err("Working tree has uncommitted changes (auto-stash is disabled).".into());
        }
    }

    let all_tags = repo_tags(root);
    let (_, next_patch, next_minor, next_major) = suggest_next_tags(&all_tags);
    let resolved_tag = tag_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| next_patch.clone());

    let steps: Vec<StepRunState> = workflow
        .steps
        .iter()
        .enumerate()
        .map(|(index, step)| StepRunState {
            index,
            title: step_display_title(step, &resolved_tag),
            status: StepStatus::Pending,
            detail: None,
            output: None,
            duration_ms: None,
        })
        .collect();

    let run = ActiveRun {
        workflow: workflow.clone(),
        snapshot: WorkflowRunSnapshot {
            run_id: format!("run-{}", now_unix()),
            workflow_id: workflow.id.clone(),
            workflow_name: workflow.name.clone(),
            repo_path: repo.path.clone(),
            status: RunStatus::Running,
            current_step: 0,
            steps,
            conflict_files: Vec::new(),
            original_branch: repo.branch.clone(),
            auto_stashed,
            resolved_tag: Some(resolved_tag.clone()),
            error: None,
        },
        resolved_tag,
        next_patch,
        next_minor,
        next_major,
        repo_name: repo_display_name(root),
        pending_post_merge: None,
        pending_merge: None,
    };

    save_active(runner, &repo.path, &run);
    drive_steps(config_dir, runner, &repo.path, 0, emit)
}

pub fn resume_workflow<F>(
    config_dir: &Path,
    runner: &WorkflowRunner,
    repo_path: &Path,
    mut emit: F,
) -> Result<WorkflowRunSnapshot, String>
where
    F: FnMut(&WorkflowRunSnapshot),
{
    let repo_key = canonical_repo_key(repo_path);
    let root = Path::new(&repo_key);
    let mut run = {
        let map = runner.runs.lock().map_err(|_| "Workflow runner lock poisoned.")?;
        map.get(&repo_key)
            .cloned()
            .ok_or_else(|| "No paused workflow to resume.".to_owned())?
    };

    if run.snapshot.status != RunStatus::PausedConflict {
        return Err("Workflow is not paused on a conflict.".into());
    }

    let changes = read_worktree_changes(root)?;
    if !changes.conflicts.is_empty() {
        let names: Vec<String> = changes.conflicts.into_iter().map(|f| f.path).collect();
        return Err(format!(
            "Unresolved conflicts remain: {}",
            names.join(", ")
        ));
    }

    let merge = run.pending_merge.clone().ok_or_else(|| "No paused merge to resume.".to_owned())?;
    // Complete the merge if it is still open (user might have resolved files without committing yet).
    if merge_head(root).as_ref() == Some(&merge.source) {
        // Still paused when Git does not complete it, so the resolution stays and resuming tries again.
        let state = sequencer::run_merge(root, "continue", "", "", "")?;
        if state.active {
            return Err(state.detail);
        }
    }
    // The next steps work on the branch of the merge.
    ensure_checked_out_branch(root, &merge.branch, None)?;

    let step_idx = run.snapshot.current_step;
    // Aborted outside the workflow: going on would publish the old commit.
    if !git(root, &["merge-base", "--is-ancestor", &merge.source, "HEAD"])?.status.success() {
        let error = app_error!("workflows.error.mergeMissing", branch = merge.branch);
        run.snapshot.steps[step_idx].status = StepStatus::Failed;
        run.snapshot.steps[step_idx].detail = Some(error.clone());
        run.snapshot.status = RunStatus::Failed;
        run.snapshot.error = Some(error);
        run.snapshot.conflict_files.clear();
        run.pending_post_merge = None;
        run.pending_merge = None;
        save_active(runner, &repo_key, &run);
        record_last_run(config_dir, &run.workflow.id, "failed");
        emit(&run.snapshot);
        return Ok(run.snapshot);
    }

    let mut post_detail = "Conflict resolved and merge completed".to_owned();
    if let Some(post) = run.pending_post_merge.take() {
        if post.push_after {
            let remote_name = default_remote_for_repo(root, post.remote.as_deref());
            push::push_branch(
                root,
                &post.target_branch,
                &remote_name,
                &post.target_branch,
                false,
                false,
            )?;
            post_detail = format!(
                "Conflict resolved, merged & pushed {} to {}",
                post.target_branch, remote_name
            );
        }
    }

    run.pending_merge = None;
    run.snapshot.steps[step_idx].status = StepStatus::Done;
    run.snapshot.steps[step_idx].detail = Some(post_detail);
    run.snapshot.conflict_files.clear();
    save_active(runner, &repo_key, &run);
    emit(&run.snapshot);

    drive_steps(config_dir, runner, &repo_key, step_idx + 1, emit)
}

pub fn retry_failed_step<F>(
    config_dir: &Path,
    runner: &WorkflowRunner,
    repo_path: &Path,
    emit: F,
) -> Result<WorkflowRunSnapshot, String>
where
    F: FnMut(&WorkflowRunSnapshot),
{
    let repo_key = canonical_repo_key(repo_path);
    let step_idx = {
        let map = runner.runs.lock().map_err(|_| "Workflow runner lock poisoned.")?;
        let run = map
            .get(&repo_key)
            .ok_or_else(|| "No failed workflow to retry.".to_owned())?;
        if run.snapshot.status != RunStatus::Failed {
            return Err("Workflow is not in a failed state.".into());
        }
        run.snapshot.current_step
    };
    drive_steps(config_dir, runner, &repo_key, step_idx, emit)
}

pub fn abort_workflow<F>(
    config_dir: &Path,
    runner: &WorkflowRunner,
    repo_path: &Path,
    mut emit: F,
) -> Result<WorkflowRunSnapshot, String>
where
    F: FnMut(&WorkflowRunSnapshot),
{
    let repo_key = canonical_repo_key(repo_path);
    let root = Path::new(&repo_key);
    let mut run = {
        let map = runner.runs.lock().map_err(|_| "Workflow runner lock poisoned.")?;
        map.get(&repo_key)
            .cloned()
            .ok_or_else(|| "No active workflow to abort.".to_owned())?
    };

    if let Some(open) = merge_head(root) {
        // Only the merge the workflow is paused on is its own to undo: one still open after a
        // failure was kept because it holds other changes, or was started by the user.
        if run.pending_merge.as_ref().is_none_or(|merge| merge.source != open) {
            return Err(app_error!("workflows.error.abortMergeOpen"));
        }
        let _ = sequencer::run_merge(root, "abort", "", "", "");
    }

    let _ = finalize_guardrails(root, &mut run);
    run.snapshot.status = RunStatus::Aborted;
    run.snapshot.conflict_files.clear();
    run.pending_post_merge = None;
    run.pending_merge = None;
    for step in &mut run.snapshot.steps {
        if matches!(step.status, StepStatus::Pending | StepStatus::Conflict) {
            step.status = StepStatus::Skipped;
        }
    }
    record_last_run(config_dir, &run.workflow.id, "aborted");
    save_active(runner, &repo_key, &run);
    emit(&run.snapshot);
    Ok(run.snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(label: &str) -> Self {
            let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "gitilla-wf-test-{label}-{}-{n}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn run_git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_AUTHOR_NAME", "Tester")
            .env("GIT_AUTHOR_EMAIL", "tester@example.com")
            .env("GIT_COMMITTER_NAME", "Tester")
            .env("GIT_COMMITTER_EMAIL", "tester@example.com")
            .output()
            .expect("git failed to spawn");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_owned()
    }

    fn setup_env_repo() -> (TempDir, PathBuf, PathBuf, PathBuf) {
        let tmp = TempDir::new("workflows");
        let config_dir = tmp.path().join("config");
        let remote_dir = tmp.path().join("remote.git");
        let repo_dir = tmp.path().join("repo");
        fs::create_dir_all(&config_dir).unwrap();
        fs::create_dir_all(&remote_dir).unwrap();
        fs::create_dir_all(&repo_dir).unwrap();

        run_git(&remote_dir, &["init", "--bare"]);
        run_git(&repo_dir, &["init", "-b", "main"]);
        run_git(&repo_dir, &["config", "user.name", "Tester"]);
        run_git(&repo_dir, &["config", "user.email", "tester@example.com"]);
        run_git(
            &repo_dir,
            &["remote", "add", "origin", remote_dir.to_str().unwrap()],
        );

        fs::write(repo_dir.join("app.txt"), "v1\n").unwrap();
        run_git(&repo_dir, &["add", "."]);
        run_git(&repo_dir, &["commit", "-m", "initial"]);
        run_git(&repo_dir, &["push", "-u", "origin", "main"]);
        run_git(&repo_dir, &["tag", "v1.2.3"]);

        // Create int and dev branches mirroring main, pushed to origin
        run_git(&repo_dir, &["checkout", "-b", "int"]);
        run_git(&repo_dir, &["push", "-u", "origin", "int"]);
        run_git(&repo_dir, &["checkout", "-b", "dev"]);
        run_git(&repo_dir, &["push", "-u", "origin", "dev"]);

        (tmp, config_dir, repo_dir, remote_dir)
    }

    #[test]
    fn semver_suggestions_pick_highest_tag() {
        let tags = vec![
            "v0.9.0".into(),
            "v1.10.2".into(),
            "v1.2.9".into(),
            "release-notes".into(),
        ];
        let (latest, patch, minor, major) = suggest_next_tags(&tags);
        assert_eq!(latest.as_deref(), Some("v1.10.2"));
        assert_eq!(patch, "v1.10.3");
        assert_eq!(minor, "v1.11.0");
        assert_eq!(major, "v2.0.0");

        let (none, p0, m0, maj0) = suggest_next_tags(&[]);
        assert_eq!(none, None);
        assert_eq!(p0, "v0.1.0");
        assert_eq!(m0, "v0.1.0");
        assert_eq!(maj0, "v1.0.0");
    }

    #[test]
    fn template_expansion_substitutes_variables() {
        let expanded = expand_template(
            "echo {{repo_name}} {{branch}} {{tag}} {{next_minor}}",
            "dev",
            "v1.2.4",
            "v1.2.4",
            "v1.3.0",
            "v2.0.0",
            "gitilla",
            "2026-12-06",
        );
        assert_eq!(expanded, "echo gitilla dev v1.2.4 v1.3.0");
    }

    #[test]
    fn promotes_dev_to_int_to_main_tags_and_restores_branch_with_autostash() {
        let (_tmp, config_dir, repo_dir, _remote_dir) = setup_env_repo();

        // Commit a feature on dev
        fs::write(repo_dir.join("app.txt"), "v1\nfeature-on-dev\n").unwrap();
        run_git(&repo_dir, &["add", "app.txt"]);
        run_git(&repo_dir, &["commit", "-m", "feat: dev change"]);
        run_git(&repo_dir, &["push"]);

        // Leave an uncommitted local edit to verify auto-stash & restore
        fs::write(repo_dir.join("wip.txt"), "local draft\n").unwrap();
        run_git(&repo_dir, &["add", "wip.txt"]);

        let wf = WorkflowDefinition {
            id: "promote-prod".into(),
            name: "Promote dev -> int -> main".into(),
            description: None,
            scope: WorkflowScope::Repo,
            repo_path: None,
            favorite: true,
            steps: vec![
                WorkflowStep::Fetch {
                    remote: Some("origin".into()),
                    prune: true,
                },
                WorkflowStep::Promote {
                    source: "dev".into(),
                    target: "int".into(),
                    strategy: MergeStrategy::Auto,
                    pull_before: true,
                    push_after: true,
                    remote: Some("origin".into()),
                },
                WorkflowStep::Promote {
                    source: "int".into(),
                    target: "main".into(),
                    strategy: MergeStrategy::NoFf,
                    pull_before: true,
                    push_after: true,
                    remote: Some("origin".into()),
                },
                WorkflowStep::CreateTag {
                    name: "{{next_patch}}".into(),
                    message: Some("Release {{tag}}".into()),
                    push: true,
                    remote: Some("origin".into()),
                    prompt_name: true,
                },
            ],
            guardrails: WorkflowGuardrails {
                auto_stash: true,
                restore_branch: true,
            },
            last_run_at: None,
            last_run_status: None,
        };
        save_workflow(&config_dir, &repo_dir, wf).unwrap();

        let pf = preflight(&config_dir, &repo_dir, "promote-prod", None).unwrap();
        assert!(!pf.working_tree_clean);
        assert!(pf.will_auto_stash);
        assert_eq!(pf.suggested_patch, "v1.2.4");
        assert_eq!(pf.step_previews[1].commits_count, Some(1));
        assert_eq!(pf.step_previews[1].fast_forward, Some(true));

        let runner = WorkflowRunner::default();
        let snap = run_workflow(
            &config_dir,
            &repo_dir,
            &runner,
            "promote-prod",
            Some("v1.2.4"),
            false,
        );
        // Call via helper below
        assert_eq!(snap.status, RunStatus::Completed);
        assert!(snap.steps.iter().all(|s| s.status == StepStatus::Done));

        // Returned to dev and restored wip.txt
        let repo = inspect_repository(&repo_dir).unwrap();
        assert_eq!(repo.branch.as_deref(), Some("dev"));
        assert_eq!(fs::read_to_string(repo_dir.join("wip.txt")).unwrap(), "local draft\n");

        // Tag v1.2.4 exists and main has feature-on-dev
        assert!(ref_exists(&repo_dir, "refs/tags/v1.2.4"));
        run_git(&repo_dir, &["checkout", "main"]);
        assert!(fs::read_to_string(repo_dir.join("app.txt"))
            .unwrap()
            .contains("feature-on-dev"));
    }

    fn run_workflow(
        config_dir: &Path,
        repo_dir: &Path,
        runner: &WorkflowRunner,
        id: &str,
        tag: Option<&str>,
        trust: bool,
    ) -> WorkflowRunSnapshot {
        super::run_workflow(config_dir, runner, repo_dir, id, tag, trust, |_| {}).unwrap()
    }

    #[test]
    fn pauses_on_merge_conflict_and_resumes_cleanly_after_resolution() {
        let (_tmp, config_dir, repo_dir, _remote_dir) = setup_env_repo();

        // Create divergent edits on int and dev to trigger a conflict on dev -> int
        run_git(&repo_dir, &["checkout", "int"]);
        fs::write(repo_dir.join("app.txt"), "int-change\n").unwrap();
        run_git(&repo_dir, &["add", "app.txt"]);
        run_git(&repo_dir, &["commit", "-m", "int edit"]);
        run_git(&repo_dir, &["push"]);

        run_git(&repo_dir, &["checkout", "dev"]);
        fs::write(repo_dir.join("app.txt"), "dev-change\n").unwrap();
        run_git(&repo_dir, &["add", "app.txt"]);
        run_git(&repo_dir, &["commit", "-m", "dev edit"]);
        run_git(&repo_dir, &["push"]);

        let wf = WorkflowDefinition {
            id: "conflict-flow".into(),
            name: "Conflict Flow".into(),
            description: None,
            scope: WorkflowScope::Global,
            repo_path: None,
            favorite: false,
            steps: vec![
                WorkflowStep::Promote {
                    source: "dev".into(),
                    target: "int".into(),
                    strategy: MergeStrategy::Auto,
                    pull_before: false,
                    push_after: true,
                    remote: Some("origin".into()),
                },
                WorkflowStep::Promote {
                    source: "int".into(),
                    target: "main".into(),
                    strategy: MergeStrategy::Auto,
                    pull_before: false,
                    push_after: true,
                    remote: Some("origin".into()),
                },
            ],
            guardrails: WorkflowGuardrails::default(),
            last_run_at: None,
            last_run_status: None,
        };
        save_workflow(&config_dir, &repo_dir, wf).unwrap();

        let runner = WorkflowRunner::default();
        let paused = run_workflow(&config_dir, &repo_dir, &runner, "conflict-flow", None, false);
        assert_eq!(paused.status, RunStatus::PausedConflict);
        assert_eq!(paused.current_step, 0);
        assert_eq!(paused.conflict_files, vec!["app.txt".to_owned()]);

        // Resolve conflict manually and stage file
        fs::write(repo_dir.join("app.txt"), "resolved-both\n").unwrap();
        run_git(&repo_dir, &["add", "app.txt"]);

        let resumed = resume_workflow(&config_dir, &runner, &repo_dir, |_| {}).unwrap();
        assert_eq!(resumed.status, RunStatus::Completed);
        assert!(resumed.steps.iter().all(|s| s.status == StepStatus::Done));
        assert_eq!(inspect_repository(&repo_dir).unwrap().branch.as_deref(), Some("dev"));
    }

    /// Makes every merge commit fail, as when its signature is refused.
    fn block_merges(repo_dir: &Path, blocked: bool) {
        run_git(repo_dir, &["config", "gpg.format", "ssh"]);
        run_git(repo_dir, &["config", "user.signingKey", "/missing/key"]);
        run_git(repo_dir, &["config", "gpg.ssh.program", "false"]);
        run_git(repo_dir, &["config", "commit.gpgSign", if blocked { "true" } else { "false" }]);
    }

    fn merge_and_tag(id: &str, merge: WorkflowStep) -> WorkflowDefinition {
        WorkflowDefinition {
            id: id.into(),
            name: id.into(),
            description: None,
            scope: WorkflowScope::Global,
            repo_path: None,
            favorite: false,
            steps: vec![
                merge,
                WorkflowStep::CreateTag { name: "v9.0.0".into(), message: None, push: true, remote: Some("origin".into()), prompt_name: false },
            ],
            guardrails: WorkflowGuardrails::default(),
            last_run_at: None,
            last_run_status: None,
        }
    }

    #[test]
    fn a_merge_that_is_not_completed_stops_the_workflow_and_can_be_retried() {
        let promote = WorkflowStep::Promote {
            source: "dev".into(),
            target: "main".into(),
            strategy: MergeStrategy::NoFf,
            pull_before: false,
            push_after: true,
            remote: Some("origin".into()),
        };
        let merge = WorkflowStep::Merge { source: "dev".into(), strategy: MergeStrategy::NoFf };
        for (id, step) in [("promote", promote), ("merge", merge)] {
            let (_tmp, config_dir, repo_dir, remote_dir) = setup_env_repo();
            fs::write(repo_dir.join("new.txt"), "new\n").unwrap();
            run_git(&repo_dir, &["add", "."]);
            run_git(&repo_dir, &["commit", "-m", "new"]);
            if id == "merge" {
                run_git(&repo_dir, &["checkout", "main"]);
            }
            let before = run_git(&remote_dir, &["rev-parse", "main"]);
            save_workflow(&config_dir, &repo_dir, merge_and_tag(id, step)).unwrap();
            block_merges(&repo_dir, true);
            let runner = WorkflowRunner::default();
            let failed = run_workflow(&config_dir, &repo_dir, &runner, id, None, false);
            assert_eq!(failed.status, RunStatus::Failed, "{id}");
            assert_eq!(failed.steps[1].status, StepStatus::Pending);
            assert!(!failed.error.unwrap_or_default().is_empty());
            assert_eq!(run_git(&remote_dir, &["rev-parse", "main"]), before);
            assert_eq!(run_git(&remote_dir, &["tag"]), "");
            assert_eq!(run_git(&repo_dir, &["status", "--porcelain"]), "");

            block_merges(&repo_dir, false);
            // A merge started by hand after the failure is not the workflow's to undo.
            run_git(&repo_dir, &["merge", "--no-ff", "--no-commit", "dev"]);
            assert!(abort_workflow(&config_dir, &runner, &repo_dir, |_| {}).is_err());
            assert!(merge_head(&repo_dir).is_some());
            run_git(&repo_dir, &["merge", "--abort"]);
            let done = retry_failed_step(&config_dir, &runner, &repo_dir, |_| {}).unwrap();
            assert_eq!(done.status, RunStatus::Completed, "{:?}", done.error);
            assert_eq!(run_git(&remote_dir, &["rev-parse", "v9.0.0^{commit}"]), run_git(&repo_dir, &["rev-parse", "main"]));
            assert_ne!(run_git(&repo_dir, &["rev-parse", "main"]), before);
        }
    }

    #[test]
    fn a_resolved_merge_that_is_not_completed_stays_paused_with_its_resolution() {
        let (_tmp, config_dir, repo_dir, remote_dir) = setup_env_repo();
        for (branch, text) in [("main", "main-change\n"), ("dev", "dev-change\n")] {
            run_git(&repo_dir, &["checkout", branch]);
            fs::write(repo_dir.join("app.txt"), text).unwrap();
            run_git(&repo_dir, &["commit", "-am", branch]);
            run_git(&repo_dir, &["push"]);
        }
        let before = run_git(&remote_dir, &["rev-parse", "main"]);
        let promote = WorkflowStep::Promote {
            source: "dev".into(),
            target: "main".into(),
            strategy: MergeStrategy::Auto,
            pull_before: false,
            push_after: true,
            remote: Some("origin".into()),
        };
        save_workflow(&config_dir, &repo_dir, merge_and_tag("resume", promote)).unwrap();
        let runner = WorkflowRunner::default();
        let paused = run_workflow(&config_dir, &repo_dir, &runner, "resume", None, false);
        assert_eq!(paused.status, RunStatus::PausedConflict);
        fs::write(repo_dir.join("app.txt"), "resolved\n").unwrap();
        run_git(&repo_dir, &["add", "app.txt"]);

        block_merges(&repo_dir, true);
        assert!(resume_workflow(&config_dir, &runner, &repo_dir, |_| {}).is_err());
        assert_eq!(run_git(&remote_dir, &["rev-parse", "main"]), before);
        assert_eq!(run_git(&remote_dir, &["tag"]), "");
        assert_eq!(fs::read_to_string(repo_dir.join("app.txt")).unwrap(), "resolved\n");

        block_merges(&repo_dir, false);
        let done = resume_workflow(&config_dir, &runner, &repo_dir, |_| {}).unwrap();
        assert_eq!(done.status, RunStatus::Completed, "{:?}", done.error);
        assert_eq!(run_git(&remote_dir, &["show", "v9.0.0:app.txt"]), "resolved");
        assert_eq!(run_git(&remote_dir, &["rev-parse", "main"]), run_git(&repo_dir, &["rev-parse", "main"]));
    }

    #[cfg(unix)]
    #[test]
    fn a_merge_that_is_not_completed_keeps_what_was_staged_meanwhile() {
        // What happens while Git waits for the signature, and what must still be there afterwards.
        for (case, script, file, text) in [
            ("new file", "echo mine > added.txt; git add added.txt", "added.txt", "mine\n"),
            ("staged change", "echo mine > app.txt; git add app.txt", "app.txt", "mine\n"),
            ("unstaged change to a merged file", "echo mine > new.txt", "new.txt", "mine\n"),
            ("ignored file the merge removes", "echo mine > .env", ".env", "mine\n"),
            ("hook", "", "hooked.txt", "hook\n"),
        ] {
            let (tmp, config_dir, repo_dir, remote_dir) = setup_env_repo();
            run_git(&repo_dir, &["checkout", "main"]);
            fs::write(repo_dir.join(".env"), "old\n").unwrap();
            run_git(&repo_dir, &["add", "."]);
            run_git(&repo_dir, &["commit", "-m", "env"]);
            run_git(&repo_dir, &["push"]);
            run_git(&repo_dir, &["checkout", "dev"]);
            run_git(&repo_dir, &["merge", "main"]);
            run_git(&repo_dir, &["rm", ".env"]);
            fs::write(repo_dir.join(".gitignore"), ".env\n").unwrap();
            fs::write(repo_dir.join("new.txt"), "new\n").unwrap();
            run_git(&repo_dir, &["add", "."]);
            run_git(&repo_dir, &["commit", "-m", "new"]);
            let before = run_git(&remote_dir, &["rev-parse", "main"]);
            let program = if script.is_empty() {
                repo_dir.join(".git/hooks/pre-merge-commit")
            } else {
                tmp.path().join("sign")
            };
            let script = if script.is_empty() { "echo hook > hooked.txt; git add hooked.txt" } else { script };
            fs::create_dir_all(program.parent().unwrap()).unwrap();
            fs::write(&program, format!("#!/bin/sh\ncd '{}'\n{script}\nexit 1\n", repo_dir.display())).unwrap();
            fs::set_permissions(&program, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
            if case != "hook" {
                block_merges(&repo_dir, true);
                run_git(&repo_dir, &["config", "gpg.ssh.program", program.to_str().unwrap()]);
            }
            let promote = WorkflowStep::Promote {
                source: "dev".into(),
                target: "main".into(),
                strategy: MergeStrategy::NoFf,
                pull_before: false,
                push_after: true,
                remote: Some("origin".into()),
            };
            save_workflow(&config_dir, &repo_dir, merge_and_tag("staged", promote)).unwrap();
            let runner = WorkflowRunner::default();
            let failed = run_workflow(&config_dir, &repo_dir, &runner, "staged", None, false);
            assert_eq!(failed.status, RunStatus::Failed, "{case}");
            assert_eq!(fs::read_to_string(repo_dir.join(file)).unwrap(), text, "{case}");
            let error = failed.error.unwrap();
            assert!(error.contains("workflows.error.mergeOpen"), "{case}: {error}");
            assert_eq!(run_git(&remote_dir, &["rev-parse", "main"]), before);
            assert_eq!(run_git(&remote_dir, &["tag"]), "");

            // Giving up does not undo it either.
            let refused = abort_workflow(&config_dir, &runner, &repo_dir, |_| {}).unwrap_err();
            assert!(refused.contains("workflows.error.abortMergeOpen"), "{refused}");
            assert_eq!(fs::read_to_string(repo_dir.join(file)).unwrap(), text, "{case}");

            // Once the merge is finished by hand, trying again goes on.
            block_merges(&repo_dir, false);
            run_git(&repo_dir, &["commit", "--no-verify", "-am", "by hand"]);
            let done = retry_failed_step(&config_dir, &runner, &repo_dir, |_| {}).unwrap();
            assert_eq!(done.status, RunStatus::Completed, "{case}: {:?}", done.error);
            assert_eq!(run_git(&remote_dir, &["rev-parse", "v9.0.0^{commit}"]), run_git(&repo_dir, &["rev-parse", "main"]));
        }
    }

    #[test]
    fn a_merge_aborted_or_committed_outside_a_paused_workflow_is_told_apart() {
        for merged in [false, true] {
            let (_tmp, config_dir, repo_dir, remote_dir) = setup_env_repo();
            for (branch, text) in [("main", "main-change\n"), ("dev", "dev-change\n")] {
                run_git(&repo_dir, &["checkout", branch]);
                fs::write(repo_dir.join("app.txt"), text).unwrap();
                run_git(&repo_dir, &["commit", "-am", branch]);
                run_git(&repo_dir, &["push"]);
            }
            let before = run_git(&remote_dir, &["rev-parse", "main"]);
            let promote = WorkflowStep::Promote {
                source: "dev".into(),
                target: "main".into(),
                strategy: MergeStrategy::Auto,
                pull_before: false,
                push_after: true,
                remote: Some("origin".into()),
            };
            save_workflow(&config_dir, &repo_dir, merge_and_tag("outside", promote)).unwrap();
            let runner = WorkflowRunner::default();
            let paused = run_workflow(&config_dir, &repo_dir, &runner, "outside", None, false);
            assert_eq!(paused.status, RunStatus::PausedConflict);
            if merged {
                fs::write(repo_dir.join("app.txt"), "resolved\n").unwrap();
                run_git(&repo_dir, &["commit", "-am", "by hand"]);
                // The next steps work on the branch of the merge, whatever is checked out meanwhile.
                run_git(&repo_dir, &["checkout", "dev"]);
            } else {
                run_git(&repo_dir, &["merge", "--abort"]);
            }
            let resumed = resume_workflow(&config_dir, &runner, &repo_dir, |_| {}).unwrap();
            if merged {
                assert_eq!(resumed.status, RunStatus::Completed, "{:?}", resumed.error);
                assert_eq!(run_git(&remote_dir, &["show", "v9.0.0:app.txt"]), "resolved");
                continue;
            }
            assert_eq!(resumed.status, RunStatus::Failed);
            assert!(resumed.error.unwrap().contains("workflows.error.mergeMissing"));
            assert_eq!(run_git(&remote_dir, &["rev-parse", "main"]), before);
            assert_eq!(run_git(&remote_dir, &["tag"]), "");
            // Trying again starts the merge over.
            let retried = retry_failed_step(&config_dir, &runner, &repo_dir, |_| {}).unwrap();
            assert_eq!(retried.status, RunStatus::PausedConflict);
            // Giving up on a conflict still undoes its merge.
            let aborted = abort_workflow(&config_dir, &runner, &repo_dir, |_| {}).unwrap();
            assert_eq!(aborted.status, RunStatus::Aborted);
            assert!(merge_head(&repo_dir).is_none());
        }
    }

    #[test]
    fn shared_workflow_commands_require_explicit_trust_and_stop_on_failure() {
        let (_tmp, config_dir, repo_dir, _remote_dir) = setup_env_repo();

        let wf = WorkflowDefinition {
            id: "shared-cmd".into(),
            name: "Shared Build Check".into(),
            description: None,
            scope: WorkflowScope::Shared,
            repo_path: None,
            favorite: false,
            steps: vec![WorkflowStep::Command {
                command: "echo hello-{{branch}}".into(),
                cwd: None,
                label: Some("Echo check".into()),
            }],
            guardrails: WorkflowGuardrails::default(),
            last_run_at: None,
            last_run_status: None,
        };
        save_workflow(&config_dir, &repo_dir, wf).unwrap();
        assert!(repo_dir.join(SHARED_RELATIVE_PATH).exists());

        let pf = preflight(&config_dir, &repo_dir, "shared-cmd", None).unwrap();
        assert_eq!(pf.untrusted_commands, vec!["echo hello-{{branch}}".to_owned()]);

        let runner = WorkflowRunner::default();
        let blocked = super::run_workflow(&config_dir, &runner, &repo_dir, "shared-cmd", None, false, |_| {});
        assert!(blocked.is_err());

        // Once approved, runs and stays trusted on subsequent preflight calls
        let ok = run_workflow(&config_dir, &repo_dir, &runner, "shared-cmd", None, true);
        assert_eq!(ok.status, RunStatus::Completed);
        assert_eq!(ok.steps[0].output.as_deref(), Some("hello-dev"));

        let pf2 = preflight(&config_dir, &repo_dir, "shared-cmd", None).unwrap();
        assert!(pf2.untrusted_commands.is_empty());
    }

    #[test]
    fn dirty_working_tree_error_lists_offending_files() {
        let (_tmp, config_dir, repo_dir, _remote_dir) = setup_env_repo();

        // Add .gitignore on dev (ignoring local.tmp) while int does not ignore it yet.
        fs::write(repo_dir.join(".gitignore"), "local.tmp\n").unwrap();
        run_git(&repo_dir, &["add", ".gitignore"]);
        run_git(&repo_dir, &["commit", "-m", "ignore local.tmp"]);
        run_git(&repo_dir, &["push"]);

        // local.tmp is ignored on dev, so the repo looks clean before switching to int.
        fs::write(repo_dir.join("local.tmp"), "scratch\n").unwrap();

        let wf = WorkflowDefinition {
            id: "dirty-after-checkout".into(),
            name: "Promote dev -> int".into(),
            description: None,
            scope: WorkflowScope::Repo,
            repo_path: None,
            favorite: false,
            steps: vec![WorkflowStep::Promote {
                source: "dev".into(),
                target: "int".into(),
                strategy: MergeStrategy::Auto,
                pull_before: false,
                push_after: false,
                remote: Some("origin".into()),
            }],
            guardrails: WorkflowGuardrails::default(),
            last_run_at: None,
            last_run_status: None,
        };
        save_workflow(&config_dir, &repo_dir, wf).unwrap();

        let runner = WorkflowRunner::default();
        let snap = run_workflow(&config_dir, &repo_dir, &runner, "dirty-after-checkout", None, false);
        assert_eq!(snap.status, RunStatus::Failed);
        let err = snap.error.as_deref().unwrap_or_default();
        assert!(err.contains("merge.error.dirtyWorkingTree"), "unexpected error: {err}");
        assert!(err.contains("local.tmp"), "expected offending file in error: {err}");
    }
}
