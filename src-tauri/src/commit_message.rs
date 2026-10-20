use crate::repository::{git_command, inspect_repository};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

/// Codex runs started from the commit form, keyed by repository, so a second
/// request or the cancel button can stop the one already running.
#[derive(Default)]
pub struct CommitMessages {
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

#[derive(Debug, Serialize)]
pub struct GeneratedMessage {
    pub summary: String,
    pub description: String,
}

const DIFF_LIMIT: usize = 60_000;
const TIMEOUT: Duration = Duration::from_secs(180);
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// Appended after the editable instructions so the reply can always be parsed.
const OUTPUT_RULES: &str = "Reply with the commit message only: the summary on the first line, then a blank line and the optional description. No code fences, quotes or commentary. Do not run commands or edit files; everything you need is below.";

impl CommitMessages {
    pub fn cancel(&self, path: &str) {
        if let Some(flag) = self.running.lock().unwrap().remove(path) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    pub fn generate(
        &self,
        path: &str,
        instructions: &str,
        amend: bool,
    ) -> Result<GeneratedMessage, String> {
        let cancelled = Arc::new(AtomicBool::new(false));
        if let Some(previous) = self
            .running
            .lock()
            .unwrap()
            .insert(path.to_owned(), cancelled.clone())
        {
            previous.store(true, Ordering::SeqCst);
        }
        let result = generate(Path::new(path), instructions, amend, &cancelled);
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

fn generate(
    path: &Path,
    instructions: &str,
    amend: bool,
    cancelled: &AtomicBool,
) -> Result<GeneratedMessage, String> {
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err("Un repository bare non ha modifiche da descrivere.".into());
    }
    let root = Path::new(&repository.path);
    let changes = read_changes(root, amend)?;
    let subjects =
        read_git(root, &["log", "-10", "--no-merges", "--format=%s"]).unwrap_or_default();
    let mut prompt = String::new();
    prompt.push_str(instructions.trim());
    prompt.push_str("\n\n");
    prompt.push_str(OUTPUT_RULES);
    if let Some(branch) = &repository.branch {
        prompt.push_str(&format!("\n\nBranch: {branch}"));
    }
    if !subjects.trim().is_empty() {
        prompt.push_str(&format!(
            "\n\nRecent commit subjects:\n{}",
            subjects.trim_end()
        ));
    }
    prompt.push_str(&format!(
        "\n\n{}:\n<diff>\n{}\n</diff>\n",
        changes.label, changes.text
    ));
    let reply = run_codex(&prompt, cancelled)?;
    parse_message(&reply).ok_or_else(|| "Codex non ha restituito un messaggio di commit.".into())
}

struct Changes {
    label: &'static str,
    text: String,
}

fn read_git(root: &Path, args: &[&str]) -> Result<String, String> {
    let output = git_command(root)
        .args(args)
        .output()
        .map_err(|error| format!("Impossibile eseguire Git: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "Impossibile leggere le modifiche: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Describe what the commit form would commit: the staged changes (on top of
/// HEAD's parent when amending), or every change when nothing is staged, since
/// the form then offers to stage all.
fn read_changes(root: &Path, amend: bool) -> Result<Changes, String> {
    let diff = [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--find-renames",
        "--stat",
        "--patch",
    ];
    let parent;
    let mut staged: Vec<&str> = diff.to_vec();
    staged.push("--cached");
    if amend {
        parent = read_git(root, &["rev-parse", "--verify", "--quiet", "HEAD^"])
            .map(|id| id.trim().to_owned())
            .ok()
            .filter(|id| !id.is_empty())
            .unwrap_or_else(|| EMPTY_TREE.to_owned());
        staged.push(&parent);
    }
    let text = read_git(root, &staged)?;
    if !text.trim().is_empty() {
        return Ok(Changes {
            label: if amend {
                "Changes in the amended commit"
            } else {
                "Staged changes"
            },
            text: truncate(text),
        });
    }
    let mut text = read_git(root, &diff)?;
    let untracked = read_git(root, &["ls-files", "--others", "--exclude-standard"])?;
    if !untracked.trim().is_empty() {
        text.push_str("\nNew untracked files:\n");
        text.push_str(&untracked);
    }
    if text.trim().is_empty() {
        return Err("Non ci sono modifiche da descrivere.".into());
    }
    Ok(Changes {
        label: "Unstaged changes (all of them will be committed)",
        text: truncate(text),
    })
}

fn truncate(mut text: String) -> String {
    if text.len() > DIFF_LIMIT {
        let mut end = DIFF_LIMIT;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push_str("\n[diff truncated]");
    }
    text
}

/// Apps opened from the Finder get a minimal PATH, so also look where Homebrew,
/// npm and the Codex installer put the CLI, and finally ask the login shell.
fn codex_executable(extra: &[PathBuf]) -> Option<PathBuf> {
    let filename = if cfg!(windows) { "codex.exe" } else { "codex" };
    let found = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .chain(extra.iter().cloned())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(filename))
        .find(|candidate| candidate.is_file());
    if found.is_some() || cfg!(windows) {
        return found;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let output = Command::new(shell)
        .args(["-lc", "command -v codex"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let line = String::from_utf8_lossy(&output.stdout)
        .lines()
        .last()?
        .trim()
        .to_owned();
    let candidate = PathBuf::from(line);
    (candidate.is_absolute() && candidate.is_file()).then_some(candidate)
}

fn search_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        for dir in [
            ".local/bin",
            ".codex/bin",
            ".npm-global/bin",
            ".volta/bin",
            ".bun/bin",
        ] {
            dirs.push(home.join(dir));
        }
    }
    dirs
}

fn run_codex(prompt: &str, cancelled: &AtomicBool) -> Result<String, String> {
    static RUNS: AtomicU64 = AtomicU64::new(0);
    let extra = search_dirs();
    let executable = codex_executable(&extra).ok_or_else(|| {
        String::from("Codex CLI non trovato. Installalo (ad esempio con brew install codex) ed esegui codex login, poi riprova.")
    })?;
    // An empty working folder keeps Codex from browsing the repository: the diff is in the prompt.
    let workspace = std::env::temp_dir().join(format!(
        "gitilla-commit-message-{}-{}",
        std::process::id(),
        RUNS.fetch_add(1, Ordering::SeqCst)
    ));
    std::fs::create_dir_all(&workspace)
        .map_err(|error| format!("Impossibile avviare Codex: {error}"))?;
    let result = run_in(&executable, &extra, &workspace, prompt, cancelled);
    let _ = std::fs::remove_dir_all(&workspace);
    result
}

fn run_in(
    executable: &Path,
    extra: &[PathBuf],
    workspace: &Path,
    prompt: &str,
    cancelled: &AtomicBool,
) -> Result<String, String> {
    let reply = workspace.join("message.txt");
    let log = std::fs::File::create(workspace.join("codex.log"))
        .map_err(|error| format!("Impossibile avviare Codex: {error}"))?;
    // Node-based installs need node, which usually sits next to codex.
    let mut dirs: Vec<PathBuf> = executable
        .parent()
        .map(Path::to_path_buf)
        .into_iter()
        .collect();
    dirs.extend(std::env::split_paths(
        &std::env::var_os("PATH").unwrap_or_default(),
    ));
    dirs.extend(extra.iter().cloned());
    let mut command = Command::new(executable);
    command
        .args([
            "exec",
            "--ephemeral",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--color",
            "never",
            "--output-last-message",
        ])
        .arg(&reply)
        .arg("-")
        .current_dir(workspace)
        .env("PATH", std::env::join_paths(dirs).unwrap_or_default())
        .env("NO_COLOR", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(log);
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "Codex CLI non trovato. Installalo (ad esempio con brew install codex) ed esegui codex login, poi riprova.".to_owned()
        } else {
            format!("Impossibile avviare Codex: {error}")
        }
    })?;
    let written = child
        .stdin
        .take()
        .map(|mut stdin| stdin.write_all(prompt.as_bytes()));
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("Impossibile attendere Codex: {error}"))?
        {
            break status;
        }
        let timed_out = started.elapsed() > TIMEOUT;
        if cancelled.load(Ordering::SeqCst) || timed_out {
            stop(&mut child);
            return Err(if timed_out {
                "Codex non ha risposto in tempo. Riprova.".into()
            } else {
                "Generazione annullata.".into()
            });
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    if !status.success() {
        let log = std::fs::read_to_string(workspace.join("codex.log")).unwrap_or_default();
        let detail = log
            .lines()
            .rev()
            .map(str::trim)
            .find(|line| line.to_lowercase().contains("error"))
            .or_else(|| {
                log.lines()
                    .rev()
                    .map(str::trim)
                    .find(|line| !line.is_empty())
            })
            .unwrap_or("codex exec non è riuscito")
            .chars()
            .take(400)
            .collect::<String>();
        return Err(format!(
            "Codex non è riuscito a generare il messaggio: {detail}"
        ));
    }
    if let Some(Err(error)) = written {
        return Err(format!("Impossibile inviare le modifiche a Codex: {error}"));
    }
    std::fs::read_to_string(&reply)
        .map_err(|_| "Codex non ha restituito un messaggio di commit.".into())
}

fn stop(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        // Codex starts helper processes; stop the whole group it leads.
        let _ = Command::new("kill")
            .arg("-TERM")
            .arg(format!("-{}", child.id()))
            .status();
        std::thread::sleep(Duration::from_millis(200));
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn parse_message(reply: &str) -> Option<GeneratedMessage> {
    let lines: Vec<&str> = reply
        .trim()
        .lines()
        .filter(|line| !line.trim_start().starts_with("```"))
        .collect();
    let first = lines.iter().position(|line| !line.trim().is_empty())?;
    let summary = lines[first].trim().trim_matches('`').trim();
    let summary = summary
        .strip_prefix("Summary:")
        .or_else(|| summary.strip_prefix("summary:"))
        .unwrap_or(summary)
        .trim();
    if summary.is_empty() {
        return None;
    }
    let description = lines[first + 1..].join("\n");
    let description = description.trim();
    let description = description
        .strip_prefix("Description:")
        .unwrap_or(description)
        .trim();
    Some(GeneratedMessage {
        summary: summary.to_owned(),
        description: description.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_summary_and_description() {
        let message = parse_message("```\nAdd commit message generation\n\nRun Codex on the staged diff.\n- Fill both fields\n```\n").unwrap();
        assert_eq!(message.summary, "Add commit message generation");
        assert_eq!(
            message.description,
            "Run Codex on the staged diff.\n- Fill both fields"
        );
    }

    #[test]
    fn parses_summary_only_and_rejects_empty() {
        let message = parse_message("  Summary: Fix typo  \n").unwrap();
        assert_eq!(message.summary, "Fix typo");
        assert_eq!(message.description, "");
        assert!(parse_message("\n```\n```\n").is_none());
    }

    #[test]
    fn truncates_on_char_boundary() {
        let text = truncate("è".repeat(DIFF_LIMIT));
        assert!(text.ends_with("[diff truncated]"));
    }
}
