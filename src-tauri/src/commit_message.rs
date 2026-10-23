use crate::repository::{git_command, inspect_repository};
use serde::{Deserialize, Serialize};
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

/// The AI provider, model and reasoning effort chosen in Gitilla's settings.
/// Codex is the only provider for now; others (Claude, OpenCode) get their own
/// arm in `run_provider` and `list_models`. Empty model and reasoning keep the
/// provider's own configuration: the choice is passed as flags, so files like
/// ~/.codex/config.toml are never changed.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChoice {
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub reasoning: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModel {
    slug: String,
    name: String,
    description: String,
    default_reasoning: String,
    reasoning: Vec<String>,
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
const OUTPUT_RULES: &str = "Your whole reply is used verbatim as the commit message: the summary on the first line, then a blank line and the description. Do not add code fences, quotes, notes about what you checked or skipped, risks or next steps. Do not run commands or edit files; everything you need is below.";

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
        choice: &AiChoice,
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
        let result = generate(Path::new(path), instructions, amend, choice, &cancelled);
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

/// Refuses a provider, model or reasoning value that could reach a command line or a
/// configuration override. Shared with the commit explanation, which runs the same providers.
pub(crate) fn validate_choice(choice: &AiChoice) -> Result<(), String> {
    for value in [&choice.provider, &choice.reasoning] {
        if !value.is_empty() && !valid_name(value) {
            return Err("Il modello AI scelto non è valido. Controlla le impostazioni.".into());
        }
    }
    // OpenRouter slugs are `vendor/model`, so the slash is allowed only for that provider.
    if !choice.model.is_empty()
        && !if choice.provider == "openrouter" {
            valid_model_slug(&choice.model)
        } else {
            valid_name(&choice.model)
        }
    {
        return Err("Il modello AI scelto non è valido. Controlla le impostazioni.".into());
    }
    Ok(())
}

fn generate(
    path: &Path,
    instructions: &str,
    amend: bool,
    choice: &AiChoice,
    cancelled: &AtomicBool,
) -> Result<GeneratedMessage, String> {
    validate_choice(choice)?;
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
    let reply = run_provider(&prompt, choice, cancelled)?;
    parse_message(&reply).ok_or_else(|| {
        format!(
            "{} non ha restituito un messaggio di commit.",
            provider_name(&choice.provider)
        )
    })
}

pub(crate) fn provider_name(provider: &str) -> &'static str {
    match provider {
        "openrouter" => "OpenRouter",
        _ => "Codex",
    }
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
    // Windows installs put the CLI in the npm prefix instead of a Unix bin directory.
    if cfg!(windows) {
        if let Some(app_data) = std::env::var_os("APPDATA").map(PathBuf::from) {
            dirs.push(app_data.join("npm"));
        }
    }
    if let Some(home) = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
    {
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

const CODEX_MISSING: &str = "Codex CLI non trovato. Installalo (ad esempio con brew install codex) ed esegui codex login, poi riprova.";

fn valid_name(value: &str) -> bool {
    value.len() <= 64
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.:".contains(&c))
}

/// OpenRouter model ids look like `anthropic/claude-sonnet-4.5`: one slash, no spaces, and
/// neither segment may be empty.
fn valid_model_slug(value: &str) -> bool {
    value.len() <= 128
        && value.split('/').count() == 2
        && value.split('/').all(|segment| !segment.is_empty())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.:/".contains(&c))
}

/// Codex with a PATH that also works for apps opened from the Finder.
fn codex_command() -> Result<Command, String> {
    let extra = search_dirs();
    let executable = codex_executable(&extra).ok_or_else(|| String::from(CODEX_MISSING))?;
    // Node-based installs need node, which usually sits next to codex.
    let mut dirs: Vec<PathBuf> = executable
        .parent()
        .map(Path::to_path_buf)
        .into_iter()
        .collect();
    dirs.extend(std::env::split_paths(
        &std::env::var_os("PATH").unwrap_or_default(),
    ));
    dirs.extend(extra);
    let mut command = Command::new(executable);
    command
        .env("PATH", std::env::join_paths(dirs).unwrap_or_default())
        .env("NO_COLOR", "1");
    Ok(command)
}

fn unsupported(provider: &str) -> String {
    format!("Provider AI non supportato: {provider}")
}

pub(crate) fn run_provider(
    prompt: &str,
    choice: &AiChoice,
    cancelled: &AtomicBool,
) -> Result<String, String> {
    match choice.provider.as_str() {
        "" | "codex" => run_codex(prompt, choice, cancelled),
        "openrouter" => run_openrouter(prompt, choice, cancelled),
        other => Err(unsupported(other)),
    }
}

/// The models a provider offers in its own picker, for the settings menu.
pub fn list_models(provider: &str) -> Result<Vec<AiModel>, String> {
    match provider {
        "" | "codex" => list_codex_models(),
        "openrouter" => list_openrouter_models(),
        other => Err(unsupported(other)),
    }
}

fn list_codex_models() -> Result<Vec<AiModel>, String> {
    let output = codex_command()?
        .args(["debug", "models"])
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("Impossibile avviare Codex: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "Impossibile leggere i modelli di Codex: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    parse_models(&output.stdout)
        .ok_or_else(|| "Impossibile leggere i modelli di Codex: risposta non riconosciuta".into())
}

fn parse_models(json: &[u8]) -> Option<Vec<AiModel>> {
    let catalog: serde_json::Value = serde_json::from_slice(json).ok()?;
    let text =
        |value: &serde_json::Value, key: &str| value[key].as_str().unwrap_or_default().to_owned();
    Some(
        catalog["models"]
            .as_array()?
            .iter()
            .filter(|model| model["visibility"].as_str() != Some("hide"))
            .filter(|model| model["slug"].as_str().is_some_and(valid_name))
            .map(|model| AiModel {
                slug: text(model, "slug"),
                name: model["display_name"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| text(model, "slug")),
                description: text(model, "description"),
                default_reasoning: text(model, "default_reasoning_level"),
                reasoning: model["supported_reasoning_levels"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|level| level["effort"].as_str())
                    .filter(|effort| valid_name(effort))
                    .map(str::to_owned)
                    .collect(),
            })
            .collect(),
    )
}

fn run_codex(prompt: &str, choice: &AiChoice, cancelled: &AtomicBool) -> Result<String, String> {
    static RUNS: AtomicU64 = AtomicU64::new(0);
    let command = codex_command()?;
    // An empty working folder keeps Codex from browsing the repository: the diff is in the prompt.
    let workspace = std::env::temp_dir().join(format!(
        "gitilla-commit-message-{}-{}",
        std::process::id(),
        RUNS.fetch_add(1, Ordering::SeqCst)
    ));
    std::fs::create_dir_all(&workspace)
        .map_err(|error| format!("Impossibile avviare Codex: {error}"))?;
    let result = run_in(command, &workspace, prompt, choice, cancelled);
    let _ = std::fs::remove_dir_all(&workspace);
    result
}

fn run_in(
    mut command: Command,
    workspace: &Path,
    prompt: &str,
    choice: &AiChoice,
    cancelled: &AtomicBool,
) -> Result<String, String> {
    let reply = workspace.join("message.txt");
    let log = std::fs::File::create(workspace.join("codex.log"))
        .map_err(|error| format!("Impossibile avviare Codex: {error}"))?;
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
        .arg(&reply);
    if !choice.model.is_empty() {
        command.args(["--model", &choice.model]);
    }
    if !choice.reasoning.is_empty() {
        command
            .arg("--config")
            .arg(format!("model_reasoning_effort=\"{}\"", choice.reasoning));
    }
    command
        .arg("-")
        .current_dir(workspace)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(log);
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            CODEX_MISSING.to_owned()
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

const OPENROUTER_MISSING: &str = "Chiave API OpenRouter non configurata. Inseriscila in Impostazioni → Git, oppure imposta OPENROUTER_API_KEY.";
const OPENROUTER_URL: &str = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_MODELS_URL: &str = "https://openrouter.ai/api/v1/models";
const OPENROUTER_DEFAULT_MODEL: &str = "openrouter/auto";

fn openrouter_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        .max_redirects(0)
        .http_status_as_error(false)
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .into()
}

/// Only the status and a short reason leave this function: the request body carries the
/// diff and the key travels in a header, so neither may end up in an error message.
fn openrouter_error(status: u16) -> String {
    match status {
        401 | 403 => "OpenRouter ha rifiutato la chiave API. Controllala nelle impostazioni.".into(),
        402 => "Il credito OpenRouter è esaurito.".into(),
        429 => "OpenRouter ha troppe richieste in corso. Riprova tra poco.".into(),
        404 => "Il modello scelto non esiste su OpenRouter. Scegline un altro.".into(),
        _ => format!("OpenRouter ha risposto con l’errore {status}."),
    }
}

/// Runs a blocking HTTP call on a helper thread so the cancel button is honoured while the
/// request is in flight: `ureq` cannot be interrupted, but the caller stops waiting at once and
/// the detached thread ends on its own timeout.
fn with_cancellation<T, F>(cancelled: &AtomicBool, call: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = sender.send(call());
    });
    loop {
        if cancelled.load(Ordering::SeqCst) {
            return Err("Generazione annullata.".into());
        }
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(result) => return result,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                return Err("Impossibile contattare OpenRouter. Controlla la connessione.".into());
            }
        }
    }
}

fn run_openrouter(
    prompt: &str,
    choice: &AiChoice,
    cancelled: &AtomicBool,
) -> Result<String, String> {
    let key = crate::ai_secrets::openrouter_key()?.ok_or_else(|| String::from(OPENROUTER_MISSING))?;
    if cancelled.load(Ordering::SeqCst) {
        return Err("Generazione annullata.".into());
    }
    let model = if choice.model.is_empty() {
        OPENROUTER_DEFAULT_MODEL
    } else {
        choice.model.as_str()
    };
    let body = serde_json::json!({
        "model": model,
        "messages": [{ "role": "user", "content": prompt }],
        "temperature": 0.2,
    });
    let payload =
        serde_json::to_vec(&body).map_err(|_| "Richiesta OpenRouter non valida.".to_owned())?;
    let text = with_cancellation(cancelled, move || {
        let response = openrouter_agent()
            .post(OPENROUTER_URL)
            .header("Authorization", &format!("Bearer {key}"))
            .header("Content-Type", "application/json")
            .header("X-Title", "Gitilla")
            .send(&payload[..])
            .map_err(|_| "Impossibile contattare OpenRouter. Controlla la connessione.".to_owned())?;
        let status = response.status().as_u16();
        let text = response
            .into_body()
            .read_to_string()
            .map_err(|_| "Impossibile leggere la risposta di OpenRouter.".to_owned())?;
        if status != 200 {
            return Err(openrouter_error(status));
        }
        Ok(text)
    })?;
    let reply: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| "OpenRouter ha restituito una risposta non riconosciuta.".to_owned())?;
    reply["choices"][0]["message"]["content"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "OpenRouter non ha restituito un messaggio di commit.".into())
}

fn list_openrouter_models() -> Result<Vec<AiModel>, String> {
    let key = crate::ai_secrets::openrouter_key()?.ok_or_else(|| String::from(OPENROUTER_MISSING))?;
    let response = openrouter_agent()
        .get(OPENROUTER_MODELS_URL)
        .header("Authorization", &format!("Bearer {key}"))
        .call()
        .map_err(|_| "Impossibile contattare OpenRouter. Controlla la connessione.".to_owned())?;
    let status = response.status().as_u16();
    let text = response
        .into_body()
        .read_to_string()
        .map_err(|_| "Impossibile leggere la risposta di OpenRouter.".to_owned())?;
    if status != 200 {
        return Err(openrouter_error(status));
    }
    parse_openrouter_models(text.as_bytes()).ok_or_else(|| {
        "Impossibile leggere i modelli di OpenRouter: risposta non riconosciuta".into()
    })
}

fn parse_openrouter_models(json: &[u8]) -> Option<Vec<AiModel>> {
    let catalog: serde_json::Value = serde_json::from_slice(json).ok()?;
    let text =
        |value: &serde_json::Value, key: &str| value[key].as_str().unwrap_or_default().to_owned();
    let mut models: Vec<AiModel> = catalog["data"]
        .as_array()?
        .iter()
        .filter(|model| model["id"].as_str().is_some_and(valid_model_slug))
        .map(|model| AiModel {
            slug: text(model, "id"),
            name: model["name"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| text(model, "id")),
            description: text(model, "description"),
            // OpenRouter has no reasoning-effort parameter, so the picker stays empty.
            default_reasoning: String::new(),
            reasoning: Vec::new(),
        })
        .collect();
    models.sort_by(|a, b| a.slug.cmp(&b.slug));
    Some(models)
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
    fn lists_visible_models_with_their_reasoning_levels() {
        let models = parse_models(br#"{"models":[
            {"slug":"gpt-a","display_name":"GPT A","description":"Fast","default_reasoning_level":"medium","supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}],"visibility":"list"},
            {"slug":"internal","visibility":"hide"},
            {"slug":"bad slug","visibility":"list"}
        ]}"#).unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(
            (
                models[0].slug.as_str(),
                models[0].name.as_str(),
                models[0].default_reasoning.as_str()
            ),
            ("gpt-a", "GPT A", "medium")
        );
        assert_eq!(models[0].reasoning, ["low", "high"]);
        assert!(parse_models(b"not json").is_none());
    }

    #[test]
    fn rejects_choices_that_could_change_other_settings() {
        assert!(valid_name("gpt-6.1-sol"));
        assert!(!valid_name("low\" sandbox_mode=\"danger-full-access"));
        assert!(!valid_name("a b"));
    }

    #[test]
    fn openrouter_slugs_allow_one_vendor_slash() {
        assert!(valid_model_slug("anthropic/claude-sonnet-4.5"));
        assert!(valid_model_slug("openrouter/auto"));
        assert!(valid_model_slug("deepseek/deepseek-v4-pro"));
        assert!(!valid_model_slug("no-slash"));
        assert!(!valid_model_slug("a/b/c"));
        assert!(!valid_model_slug("/model"));
        assert!(!valid_model_slug("model/"));
        assert!(!valid_model_slug("vendor/model name"));
        assert!(!valid_model_slug("vendor/model\""));
        assert!(!valid_model_slug(&format!("v/{}", "a".repeat(200))));
    }

    #[test]
    fn lists_openrouter_models_sorted_and_skips_invalid_ids() {
        let models = parse_openrouter_models(br#"{"data":[
            {"id":"openrouter/auto","name":"Auto","description":"Picks a model"},
            {"id":"anthropic/claude-sonnet-4.5","name":"Claude Sonnet 4.5","description":"Balanced"},
            {"id":"no-slash","name":"Broken"},
            {"id":"a/b/c","name":"Too many slashes"}
        ]}"#)
        .unwrap();
        assert_eq!(
            models.iter().map(|m| m.slug.as_str()).collect::<Vec<_>>(),
            ["anthropic/claude-sonnet-4.5", "openrouter/auto"]
        );
        assert_eq!(models[0].name, "Claude Sonnet 4.5");
        assert_eq!(models[0].description, "Balanced");
        // OpenRouter has no reasoning-effort parameter.
        assert!(models[0].reasoning.is_empty());
        assert!(models[0].default_reasoning.is_empty());
        assert!(parse_openrouter_models(b"not json").is_none());
    }

    #[test]
    fn openrouter_without_a_key_explains_how_to_configure_it() {
        let _guard = crate::ai_secrets::ENV_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        // SAFETY: the lock keeps other tests from reading the variable concurrently.
        unsafe { std::env::remove_var("OPENROUTER_API_KEY") };
        // Only the key lookup is exercised: a real request would need the network and a key.
        let error = match crate::ai_secrets::openrouter_key() {
            Ok(Some(_)) => return,
            Ok(None) => String::from(OPENROUTER_MISSING),
            Err(error) => error,
        };
        assert!(error.contains("OPENROUTER_API_KEY"), "{error}");
        assert!(error.contains("Impostazioni"), "{error}");
    }

    #[test]
    fn openrouter_errors_never_echo_the_key_or_the_body() {
        for status in [401, 402, 403, 404, 429, 500] {
            let message = openrouter_error(status);
            assert!(!message.contains("sk-or"), "{message}");
            assert!(!message.contains("Bearer"), "{message}");
        }
        assert!(openrouter_error(401).contains("chiave"));
        assert!(openrouter_error(429).contains("Riprova"));
    }

    #[test]
    fn cancellation_stops_waiting_for_a_slow_call() {
        let cancelled = std::sync::Arc::new(AtomicBool::new(false));
        let flag = cancelled.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            flag.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let error = with_cancellation(&cancelled, || {
            std::thread::sleep(Duration::from_secs(30));
            Ok(String::from("too late"))
        })
        .unwrap_err();
        assert_eq!(error, "Generazione annullata.");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn unknown_providers_are_refused() {
        assert_eq!(
            list_models("other").unwrap_err(),
            "Provider AI non supportato: other"
        );
    }

    #[test]
    fn truncates_on_char_boundary() {
        let text = truncate("è".repeat(DIFF_LIMIT));
        assert!(text.ends_with("[diff truncated]"));
    }
}
