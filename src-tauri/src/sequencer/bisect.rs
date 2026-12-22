use super::{CommitOperationState, head_id, read_state, state_path, valid_oid};
use crate::repository::{ensure_idle, git, git_command, inspect_repository};
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::Path};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub(super) log: String,
    pub(super) current: String,
    good: String,
    bad: String,
    has_good: bool,
    has_bad: bool,
    no_checkout: bool,
    pub(super) result: Vec<String>,
    pub(super) token: String,
}

pub(super) fn session(root: &Path) -> Result<Session, String> {
    use sha2::{Digest, Sha256};
    let log_path = state_path(root, "BISECT_LOG")?;
    let dir = log_path
        .parent()
        .ok_or_else(|| app_error!("sequence.error.operationCheckFailed"))?;
    let bytes = fs::read(&log_path).map_err(|e| e.to_string())?;
    let log = String::from_utf8_lossy(&bytes).into_owned();
    let terms = fs::read_to_string(dir.join("BISECT_TERMS")).unwrap_or_default();
    let mut lines = terms.lines();
    let bad = lines.next().unwrap_or("bad").to_owned();
    let good = lines.next().unwrap_or("good").to_owned();
    let refs = git(
        root,
        &["for-each-ref", "--format=%(refname)", "refs/bisect/"],
    )?;
    if !refs.status.success() {
        return Err(app_error!("sequence.error.operationCheckFailed"));
    }
    let names = String::from_utf8_lossy(&refs.stdout);
    let has_bad = names
        .lines()
        .any(|name| name == format!("refs/bisect/{bad}"));
    let prefix = format!("refs/bisect/{good}-");
    let has_good = names.lines().any(|name| name.starts_with(&prefix));
    let head = head_id(root)?;
    let alternate = fs::read_to_string(dir.join("BISECT_HEAD")).ok();
    let current = alternate.as_deref().unwrap_or(&head).trim().to_owned();
    let mut hash = Sha256::new();
    hash.update(&bytes);
    hash.update(&head);
    hash.update(&current);
    let token = format!("{:x}", hash.finalize());
    // Git appends the answer to the log, including each possible answer after skips.
    let mut result = Vec::new();
    for line in log.lines().rev() {
        let Some((label, rest)) = line.split_once(": [") else {
            break;
        };
        if label != format!("# first {bad} commit")
            && label != format!("# possible first {bad} commit")
        {
            break;
        }
        if let Some((id, _)) = rest.split_once(']') {
            if valid_oid(id) {
                result.push(id.to_owned());
            }
        }
    }
    Ok(Session {
        log,
        current,
        good,
        bad,
        has_good,
        has_bad,
        no_checkout: alternate.is_some(),
        result,
        token,
    })
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub(super) token: String,
    pub(super) bad: String,
    pub(super) good: Vec<String>,
    pub(super) first_parent: bool,
    pub(super) no_checkout: bool,
    pub(super) paths: Vec<String>,
    pub(super) terms: Vec<String>,
    pub(super) revisions: Vec<String>,
    pub(super) log: String,
}

fn resolve(root: &Path, rev: &str) -> Result<String, String> {
    let output = git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{rev}^{{commit}}"),
        ],
    )?;
    let id = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if !output.status.success() || !valid_oid(&id) {
        return Err(app_error!("bisect.invalidRef", name = rev));
    }
    Ok(id)
}

fn valid_term(term: &str) -> bool {
    !term.is_empty()
        && !term.starts_with('-')
        && term
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

pub(super) fn execute(
    root: &Path,
    action: &str,
    options: Options,
) -> Result<CommitOperationState, String> {
    let mut command = git_command(root);
    command
        .args(["--no-pager", "bisect"])
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0");
    let mut replay;
    if matches!(action, "start" | "replay") {
        ensure_idle(root)?;
        if !options.token.is_empty() && head_id(root)? != options.token {
            return Err(app_error!("bisect.changed"));
        }
        if action == "replay" {
            // Only replay into an idle worktree. Git itself parses its log, never a shell.
            if options.log.len() > 2_000_000
                || !options
                    .log
                    .lines()
                    .any(|s| s == "git bisect start" || s.starts_with("git bisect start "))
            {
                return Err(app_error!("bisect.invalidLog"));
            }
            replay = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
            replay
                .write_all(options.log.as_bytes())
                .map_err(|e| e.to_string())?;
            command.arg("replay").arg(replay.path());
        } else {
            command.arg("start");
            if options.first_parent {
                command.arg("--first-parent");
            }
            if options.no_checkout {
                command.arg("--no-checkout");
            }
            if !options.terms.is_empty() {
                if options.terms.len() != 2 || !options.terms.iter().all(|t| valid_term(t)) {
                    return Err(app_error!("bisect.invalidTerms"));
                }
                command
                    .arg(format!("--term-good={}", options.terms[0]))
                    .arg(format!("--term-bad={}", options.terms[1]));
            }
            if !options.bad.is_empty() {
                let bad = resolve(root, &options.bad)?;
                command.arg(&bad);
                for name in &options.good {
                    let good = resolve(root, name)?;
                    if good == bad
                        || git(root, &["merge-base", "--is-ancestor", &bad, &good])?
                            .status
                            .success()
                    {
                        return Err(app_error!("bisect.invalidRange"));
                    }
                    command.arg(good);
                }
            } else if !options.good.is_empty() {
                return Err(app_error!("bisect.invalidRange"));
            }
            command.arg("--").args(&options.paths);
        }
    } else {
        let current = read_state(root)?
            .bisect
            .ok_or_else(|| app_error!("bisect.error.noneInProgress"))?;
        if options.token != current.token {
            return Err(app_error!("bisect.changed"));
        }
        match action {
            "finish" if options.revisions.len() == 1 => {
                let destination = resolve(root, &options.revisions[0])?;
                return super::reset_bisect(root, Some(&destination));
            }
            "good" => {
                command.arg(&current.good);
            }
            "bad" => {
                command.arg(&current.bad);
            }
            "skip" => {
                command.arg("skip");
            }
            "next" if current.has_bad && current.has_good => {
                command.arg("next");
            }
            _ => return Err(app_error!("sequence.error.invalidOperation")),
        }
        if action != "next" {
            if options.revisions.is_empty() {
                command.arg(&current.current);
            } else {
                for rev in options.revisions {
                    if let Some((from, to)) = rev.split_once("..").filter(|_| action == "skip") {
                        command.arg(format!("{}..{}", resolve(root, from)?, resolve(root, to)?));
                    } else {
                        command.arg(resolve(root, &rev)?);
                    }
                }
            }
        }
    }
    let output = crate::activity::output(root, &mut command).map_err(|e| e.to_string())?;
    let state = read_state(root)?;
    if !output.status.success()
        && !(output.status.code() == Some(2)
            && state.bisect.as_ref().is_some_and(|s| s.result.len() > 1))
    {
        let detail = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        if detail.contains("would be overwritten by checkout") {
            return Err(app_error!("bisect.checkoutBlocked"));
        }
        return Err(app_error!("bisect.failed", detail = detail.trim()));
    }
    Ok(state)
}

#[tauri::command]
pub async fn repository_bisect(
    path: String,
    action: String,
    options: Options,
) -> Result<CommitOperationState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let repo = inspect_repository(Path::new(&path))?;
        if repo.bare {
            return Err(app_error!("files.disabled.bareRepository"));
        }
        execute(Path::new(&repo.path), &action, options)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn bisect_visualize(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(&path);
        let session = read_state(root)?
            .bisect
            .ok_or_else(|| app_error!("bisect.error.noneInProgress"))?;
        if !session.has_bad || !session.has_good {
            return Err(app_error!("bisect.invalidRange"));
        }
        let output = git(
            root,
            &[
                "--no-pager",
                "bisect",
                "visualize",
                "--format=%H %s",
                "--no-patch",
                "--max-count=501",
            ],
        )?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}
