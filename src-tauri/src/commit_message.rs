use crate::ai_secrets::{self, KeySlot};
use crate::repository::{git_command, inspect_repository};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, DirBuilder, File},
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

/// AI runs started from the commit form, keyed by repository, so a second
/// request or the cancel button can stop the one already running.
#[derive(Default)]
pub struct CommitMessages {
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

/// The AI provider, model and reasoning effort chosen in Gitilla's settings.
/// Empty model and reasoning keep the provider's own configuration.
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
            return Err(app_error!("commitMessage.error.invalidModel"));
        }
    }
    // Router slugs are `vendor/model`, so the slash is allowed only for those providers.
    if !choice.model.is_empty()
        && !if matches!(choice.provider.as_str(), "openrouter" | "trustedrouter") {
            valid_model_slug(&choice.model)
        } else {
            valid_name(&choice.model)
        }
    {
        return Err(app_error!("commitMessage.error.invalidModel"));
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
        return Err(app_error!("commitMessage.error.bare"));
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
        app_error!("commitMessage.error.providerEmptyReply", provider = provider_name(&choice.provider))
    })
}

pub(crate) fn provider_name(provider: &str) -> &'static str {
    match provider {
        "openrouter" => OPENROUTER.key.name,
        "trustedrouter" => TRUSTEDROUTER.key.name,
        "antigravity" => "Antigravity",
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
        .map_err(|error| app_error!("stash.error.gitRunFailed", error = error))?;
    if !output.status.success() {
        return Err(app_error!("commitMessage.error.readChanges", detail = String::from_utf8_lossy(&output.stderr).trim()));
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
        return Err(app_error!("commitMessage.error.noChanges"));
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

/// Apps opened from the Finder get a minimal PATH, so also check install directories
/// and finally ask the login shell.
fn cli_executable(name: &str, extra: &[PathBuf]) -> Option<PathBuf> {
    let filename = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let found = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .chain(extra.iter().cloned())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(&filename))
        .find(|candidate| candidate.is_file());
    if found.is_some() || cfg!(windows) {
        return found;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let output = Command::new(shell)
        .args(["-lc", "command -v \"$1\"", "--", name])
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
            ".gemini/bin",
            ".npm-global/bin",
            ".volta/bin",
            ".bun/bin",
        ] {
            dirs.push(home.join(dir));
        }
    }
    dirs
}

fn codex_missing() -> String {
    app_error!("commitMessage.error.codexMissing")
}

fn valid_name(value: &str) -> bool {
    value.len() <= 64
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.:".contains(&c))
}

/// Router model ids look like `anthropic/claude-sonnet-4.5`: one slash, no spaces, and
/// neither segment may be empty.
fn valid_model_slug(value: &str) -> bool {
    value.len() <= 128
        && value.split('/').count() == 2
        && value.split('/').all(|segment| !segment.is_empty())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.:/".contains(&c))
}

fn cli_command(name: &str) -> Option<Command> {
    let extra = search_dirs();
    let executable = cli_executable(name, &extra)?;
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
    crate::repository::hide_console_window(&mut command);
    command
        .env("PATH", std::env::join_paths(dirs).unwrap_or_default())
        .env("NO_COLOR", "1");
    Some(command)
}

fn codex_command() -> Result<Command, String> {
    cli_command("codex").ok_or_else(codex_missing)
}

fn antigravity_command() -> Result<Command, String> {
    cli_command("agy").ok_or_else(|| app_error!("commitMessage.error.antigravityMissing"))
}

fn unsupported(provider: &str) -> String {
    app_error!("commitMessage.error.unsupportedProvider", provider = provider)
}

pub(crate) fn run_provider(
    prompt: &str,
    choice: &AiChoice,
    cancelled: &AtomicBool,
) -> Result<String, String> {
    match choice.provider.as_str() {
        "" | "codex" => run_codex(prompt, choice, cancelled),
        "openrouter" => run_router(&OPENROUTER, prompt, choice, cancelled),
        "trustedrouter" => run_router(&TRUSTEDROUTER, prompt, choice, cancelled),
        "antigravity" => run_antigravity(prompt, choice, cancelled),
        other => Err(unsupported(other)),
    }
}

/// The models a provider offers in its own picker, for the settings menu.
pub fn list_models(provider: &str) -> Result<Vec<AiModel>, String> {
    match provider {
        "" | "codex" => list_codex_models(),
        "openrouter" => list_router_models(&OPENROUTER),
        "trustedrouter" => list_router_models(&TRUSTEDROUTER),
        "antigravity" => list_antigravity_models(),
        other => Err(unsupported(other)),
    }
}

fn list_codex_models() -> Result<Vec<AiModel>, String> {
    let output = codex_command()?
        .args(["debug", "models"])
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .output()
        .map_err(|error| cli_start_error("Codex", error))?;
    if !output.status.success() {
        return Err(app_error!(
            "commitMessage.error.modelsFailed",
            detail = String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    parse_models(&output.stdout)
        .ok_or_else(|| app_error!("commitMessage.error.codexModelsUnrecognized"))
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

fn cli_start_error(provider: &str, error: std::io::Error) -> String {
    app_error!(
        "commitMessage.error.startFailed",
        provider = provider,
        error = error
    )
}

fn with_cli_workspace<T>(
    provider: &str,
    run: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    static RUNS: AtomicU64 = AtomicU64::new(0);
    // The diff is passed in the prompt. Run outside the repository in a private directory.
    let workspace = std::env::temp_dir().join(format!(
        "gitilla-commit-message-{}-{}",
        std::process::id(),
        RUNS.fetch_add(1, Ordering::Relaxed)
    ));
    let builder = DirBuilder::new();
    #[cfg(unix)]
    let builder = {
        let mut builder = builder;
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder
    };
    builder
        .create(&workspace)
        .map_err(|error| cli_start_error(provider, error))?;
    let result = run(&workspace);
    let _ = fs::remove_dir_all(&workspace);
    result
}

fn run_codex(prompt: &str, choice: &AiChoice, cancelled: &AtomicBool) -> Result<String, String> {
    let command = codex_command()?;
    with_cli_workspace("Codex", |workspace| {
        run_codex_in(command, workspace, prompt, choice, cancelled)
    })
}

fn run_codex_in(
    mut command: Command,
    workspace: &Path,
    prompt: &str,
    choice: &AiChoice,
    cancelled: &AtomicBool,
) -> Result<String, String> {
    let reply = workspace.join("message.txt");
    let log = File::create(workspace.join("codex.log"))
        .map_err(|error| cli_start_error("Codex", error))?;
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
            codex_missing()
        } else {
            cli_start_error("Codex", error)
        }
    })?;
    let written = child
        .stdin
        .take()
        .map(|mut stdin| stdin.write_all(prompt.as_bytes()));
    let status = wait_for_cli(&mut child, "Codex", cancelled, TIMEOUT)?;
    if !status.success() {
        let log = fs::read_to_string(workspace.join("codex.log")).unwrap_or_default();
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
            .map(|line| line.chars().take(400).collect::<String>())
            .unwrap_or_else(|| app_error!("commitMessage.error.codexExecFailed"));
        return Err(app_error!("commitMessage.error.failed", detail = detail));
    }
    if let Some(Err(error)) = written {
        return Err(app_error!("commitMessage.error.sendFailed", error = error));
    }
    fs::read_to_string(&reply).map_err(|_| app_error!("commitMessage.error.emptyReply"))
}

fn wait_for_cli(
    child: &mut Child,
    provider: &str,
    cancelled: &AtomicBool,
    timeout: Duration,
) -> Result<ExitStatus, String> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {}
            Err(error) => {
                stop(child);
                return Err(app_error!(
                    "commitMessage.error.waitFailed",
                    provider = provider,
                    error = error
                ));
            }
        }
        let timed_out = started.elapsed() >= timeout;
        if cancelled.load(Ordering::SeqCst) || timed_out {
            stop(child);
            return Err(if timed_out {
                app_error!("commitMessage.error.timeout", provider = provider)
            } else {
                app_error!("commitMessage.error.cancelled")
            });
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn run_antigravity(
    prompt: &str,
    choice: &AiChoice,
    cancelled: &AtomicBool,
) -> Result<String, String> {
    let mut command = antigravity_command()?;
    command.args([
        "--sandbox",
        "--disable-slash-commands",
        "--settings",
        r#"{"permissions":{"deny":["*"]},"toolPermission":"strict"}"#,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--print",
        "",
    ]);
    if !choice.model.is_empty() {
        command.args(["--model", &choice.model]);
    }

    // Stream the diff through stdin so it stays out of argv and fits on Windows.
    let input = format!(
        "{}\n",
        serde_json::json!({"event": "user", "message": {"role": "user", "content": prompt}})
    );
    let output = antigravity_output(command, Some(input.as_bytes()), cancelled, TIMEOUT)?;
    parse_antigravity_reply(&output)
        .ok_or_else(|| app_error!("commitMessage.error.antigravityReplyUnrecognized"))
}

fn parse_antigravity_reply(output: &str) -> Option<String> {
    let event = output
        .lines()
        .rev()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .find(|event| event["event"].as_str() == Some("result"))?;
    let result = &event["result"];
    if result["status"].as_str()? != "SUCCESS" {
        return None;
    }
    Some(result["response"].as_str()?.to_owned())
}

fn list_antigravity_models() -> Result<Vec<AiModel>, String> {
    let mut command = antigravity_command()?;
    command.arg("models");
    let output = antigravity_output(
        command,
        None,
        &AtomicBool::new(false),
        Duration::from_secs(30),
    )?;
    Ok(parse_antigravity_models(&output))
}

fn parse_antigravity_models(output: &str) -> Vec<AiModel> {
    output
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .filter(|(id, name)| !id.is_empty() && valid_name(id) && !name.trim().is_empty())
        .map(|(id, name)| AiModel {
            slug: id.to_owned(),
            name: name.trim().to_owned(),
            description: String::new(),
            // The CLI lists each effort variant as a separate model ID.
            default_reasoning: String::new(),
            reasoning: Vec::new(),
        })
        .collect()
}

fn antigravity_output(
    mut command: Command,
    input: Option<&[u8]>,
    cancelled: &AtomicBool,
    timeout: Duration,
) -> Result<String, String> {
    const PROVIDER: &str = "Antigravity";
    with_cli_workspace(PROVIDER, |workspace| {
        let output = workspace.join("output");
        let log = workspace.join("stderr");
        let start_error = |error| cli_start_error(PROVIDER, error);
        command
            .current_dir(workspace)
            .stdout(File::create(&output).map_err(start_error)?)
            .stderr(File::create(&log).map_err(start_error)?);
        if let Some(input) = input {
            // File-backed stdin keeps timeout and cancellation responsive during CLI startup.
            let path = workspace.join("input");
            fs::write(&path, input).map_err(start_error)?;
            command.stdin(File::open(path).map_err(start_error)?);
        } else {
            command.stdin(Stdio::null());
        }
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let mut child = command.spawn().map_err(start_error)?;
        drop(command);
        let status = wait_for_cli(&mut child, PROVIDER, cancelled, timeout)?;
        if !status.success() {
            let log = fs::read_to_string(log).unwrap_or_default();
            let detail = log
                .lines()
                .rev()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .map(|line| line.chars().take(400).collect::<String>())
                .unwrap_or_else(|| status.to_string());
            return Err(app_error!(
                "commitMessage.error.antigravityFailed",
                detail = detail
            ));
        }
        fs::read_to_string(output)
            .map_err(|_| app_error!("commitMessage.error.antigravityReplyUnrecognized"))
    })
}

/// A router reached over HTTPS with the user's own key. Both take the same chat request and
/// list their models in the same shape.
struct Router {
    key: KeySlot,
    chat_url: &'static str,
    models_url: &'static str,
    default_model: &'static str,
    /// `None` leaves the temperature out of the request.
    temperature: Option<f64>,
}

const OPENROUTER: Router = Router {
    key: ai_secrets::OPENROUTER,
    chat_url: "https://openrouter.ai/api/v1/chat/completions",
    models_url: "https://openrouter.ai/api/v1/models",
    default_model: "openrouter/auto",
    temperature: Some(0.2),
};

const TRUSTEDROUTER: Router = Router {
    key: ai_secrets::TRUSTEDROUTER,
    chat_url: "https://api.trustedrouter.com/v1/chat/completions",
    models_url: "https://api.trustedrouter.com/v1/models",
    default_model: "trustedrouter/auto",
    // Most TrustedRouter models do not list temperature in their supported parameters.
    temperature: None,
};

fn router_missing_key(key: KeySlot) -> String {
    app_error!("commitMessage.error.openrouterMissingKey", provider = key.name, variable = key.env_var)
}

fn router_agent() -> ureq::Agent {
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
fn router_error(provider: &str, status: u16) -> String {
    match status {
        401 | 403 => app_error!("commitMessage.error.openrouterUnauthorized", provider = provider),
        402 => app_error!("commitMessage.error.openrouterCredit", provider = provider),
        429 => app_error!("commitMessage.error.openrouterRateLimited", provider = provider),
        404 => app_error!("commitMessage.error.openrouterUnknownModel", provider = provider),
        _ => app_error!("commitMessage.error.openrouterStatus", provider = provider, status = status),
    }
}

/// Runs a blocking HTTP call on a helper thread so the cancel button is honoured while the
/// request is in flight: `ureq` cannot be interrupted, but the caller stops waiting at once and
/// the detached thread ends on its own timeout.
fn with_cancellation<T, F>(provider: &str, cancelled: &AtomicBool, call: F) -> Result<T, String>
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
            return Err(app_error!("commitMessage.error.cancelled"));
        }
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(result) => return result,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                return Err(app_error!("commitMessage.error.openrouterNetwork", provider = provider));
            }
        }
    }
}

fn chat_request(router: &Router, prompt: &str, model: &str) -> serde_json::Value {
    let mut body = serde_json::json!({
        "model": if model.is_empty() { router.default_model } else { model },
        "messages": [{ "role": "user", "content": prompt }],
    });
    if let Some(temperature) = router.temperature {
        body["temperature"] = temperature.into();
    }
    body
}

fn run_router(
    router: &'static Router,
    prompt: &str,
    choice: &AiChoice,
    cancelled: &AtomicBool,
) -> Result<String, String> {
    let provider = router.key.name;
    let key = ai_secrets::api_key(router.key)?.ok_or_else(|| router_missing_key(router.key))?;
    if cancelled.load(Ordering::SeqCst) {
        return Err(app_error!("commitMessage.error.cancelled"));
    }
    let payload = serde_json::to_vec(&chat_request(router, prompt, &choice.model))
        .map_err(|_| app_error!("commitMessage.error.openrouterInvalidRequest", provider = provider))?;
    let text = with_cancellation(provider, cancelled, move || {
        let response = router_agent()
            .post(router.chat_url)
            .header("Authorization", &format!("Bearer {key}"))
            .header("Content-Type", "application/json")
            .header("X-Title", "Gitilla")
            .send(&payload[..])
            .map_err(|_| app_error!("commitMessage.error.openrouterNetwork", provider = provider))?;
        let status = response.status().as_u16();
        let text = response
            .into_body()
            .read_to_string()
            .map_err(|_| app_error!("commitMessage.error.openrouterRead", provider = provider))?;
        if status != 200 {
            return Err(router_error(provider, status));
        }
        Ok(text)
    })?;
    let reply: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| app_error!("commitMessage.error.openrouterUnrecognized", provider = provider))?;
    reply["choices"][0]["message"]["content"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| app_error!("commitMessage.error.openrouterEmptyReply", provider = provider))
}

fn list_router_models(router: &Router) -> Result<Vec<AiModel>, String> {
    let provider = router.key.name;
    let key = ai_secrets::api_key(router.key)?.ok_or_else(|| router_missing_key(router.key))?;
    let response = router_agent()
        .get(router.models_url)
        .header("Authorization", &format!("Bearer {key}"))
        .call()
        .map_err(|_| app_error!("commitMessage.error.openrouterNetwork", provider = provider))?;
    let status = response.status().as_u16();
    let text = response
        .into_body()
        .read_to_string()
        .map_err(|_| app_error!("commitMessage.error.openrouterRead", provider = provider))?;
    if status != 200 {
        return Err(router_error(provider, status));
    }
    parse_router_models(text.as_bytes()).ok_or_else(|| {
        app_error!("commitMessage.error.openrouterModelsFailed", provider = provider)
    })
}

/// Whether a listed model can answer with text. TrustedRouter also lists image, audio and
/// embedding models, which cannot write a commit message.
fn writes_text(model: &serde_json::Value) -> bool {
    model["architecture"]["output_modalities"]
        .as_array()
        .is_none_or(|modalities| modalities.iter().any(|modality| modality == "text"))
}

fn parse_router_models(json: &[u8]) -> Option<Vec<AiModel>> {
    let catalog: serde_json::Value = serde_json::from_slice(json).ok()?;
    let text =
        |value: &serde_json::Value, key: &str| value[key].as_str().unwrap_or_default().to_owned();
    let mut models: Vec<AiModel> = catalog["data"]
        .as_array()?
        .iter()
        .filter(|model| model["id"].as_str().is_some_and(valid_model_slug) && writes_text(model))
        .map(|model| AiModel {
            slug: text(model, "id"),
            name: model["name"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| text(model, "id")),
            description: text(model, "description"),
            // Routers are not sent a reasoning effort, so the picker stays empty.
            default_reasoning: String::new(),
            reasoning: Vec::new(),
        })
        .collect();
    models.sort_by(|a, b| a.slug.cmp(&b.slug));
    Some(models)
}

fn stop(child: &mut Child) {
    #[cfg(unix)]
    {
        // The CLI can start helper processes. Stop its process group.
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
    fn antigravity_reads_model_variants_and_only_the_final_reply() {
        let models = parse_antigravity_models(
            "Fetching available models...\ngemini-4-neon-low\tGemini 4 Neon (Low)\n\tMissing ID\n",
        );
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].slug, "gemini-4-neon-low");
        assert_eq!(models[0].name, "Gemini 4 Neon (Low)");
        assert!(models[0].reasoning.is_empty());

        let output = r#"{"event":"step_update","step_update":{"text_delta":"Partial reply"}}
{"event":"result","result":{"status":"SUCCESS","response":"Add a feature\n\nExplain the change."}}"#;
        assert_eq!(
            parse_antigravity_reply(output).as_deref(),
            Some("Add a feature\n\nExplain the change.")
        );
        assert!(
            parse_antigravity_reply(
                r#"{"event":"result","result":{"status":"ERROR","response":"Partial reply"}}"#
            )
            .is_none()
        );
    }

    #[test]
    fn rejects_choices_that_could_change_other_settings() {
        assert!(valid_name("gpt-6.1-sol"));
        assert!(!valid_name("low\" sandbox_mode=\"danger-full-access"));
        assert!(!valid_name("a b"));
    }

    #[test]
    fn router_slugs_allow_one_vendor_slash() {
        assert!(valid_model_slug("anthropic/claude-sonnet-4.5"));
        assert!(valid_model_slug("openrouter/auto"));
        assert!(valid_model_slug("trustedrouter/auto"));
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
        let models = parse_router_models(br#"{"data":[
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
        // Routers are not sent a reasoning effort.
        assert!(models[0].reasoning.is_empty());
        assert!(models[0].default_reasoning.is_empty());
        assert!(parse_router_models(b"not json").is_none());
    }

    #[test]
    fn lists_only_the_router_models_that_write_text() {
        let models = parse_router_models(br#"{"data":[
            {"id":"trustedrouter/auto","name":"Auto","architecture":{"output_modalities":["text"]}},
            {"id":"vendor/draws-and-writes","architecture":{"output_modalities":["image","text"]}},
            {"id":"vendor/image","architecture":{"output_modalities":["image"]}},
            {"id":"vendor/embedding","architecture":{"output_modalities":["embeddings"]}},
            {"id":"vendor/unspecified"}
        ]}"#)
        .unwrap();
        assert_eq!(
            models.iter().map(|m| m.slug.as_str()).collect::<Vec<_>>(),
            ["trustedrouter/auto", "vendor/draws-and-writes", "vendor/unspecified"]
        );
    }

    #[test]
    fn router_requests_use_their_own_host_default_model_and_temperature() {
        let request = chat_request(&OPENROUTER, "prompt", "");
        assert_eq!(request["model"], "openrouter/auto");
        assert_eq!(request["temperature"], 0.2);
        assert!(OPENROUTER.chat_url.starts_with("https://openrouter.ai/"));
        assert!(OPENROUTER.models_url.starts_with("https://openrouter.ai/"));

        let request = chat_request(&TRUSTEDROUTER, "prompt", "");
        assert_eq!(request["model"], "trustedrouter/auto");
        assert_eq!(request["messages"][0]["content"], "prompt");
        assert!(request.get("temperature").is_none());
        assert!(TRUSTEDROUTER.chat_url.starts_with("https://api.trustedrouter.com/"));
        assert!(TRUSTEDROUTER.models_url.starts_with("https://api.trustedrouter.com/"));
        assert_eq!(TRUSTEDROUTER.key.env_var, "TRUSTEDROUTER_API_KEY");

        let request = chat_request(&TRUSTEDROUTER, "prompt", "vendor/model");
        assert_eq!(request["model"], "vendor/model");
    }

    #[test]
    fn only_routers_accept_a_model_with_a_slash() {
        let choice = |provider: &str| AiChoice {
            provider: provider.into(),
            model: "vendor/model".into(),
            ..AiChoice::default()
        };
        assert!(validate_choice(&choice("openrouter")).is_ok());
        assert!(validate_choice(&choice("trustedrouter")).is_ok());
        assert!(validate_choice(&choice("codex")).is_err());
        assert!(validate_choice(&choice("antigravity")).is_err());
    }

    #[test]
    fn openrouter_without_a_key_explains_how_to_configure_it() {
        let _guard = crate::ai_secrets::ENV_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        // SAFETY: the lock keeps other tests from reading the variable concurrently.
        unsafe { std::env::remove_var(OPENROUTER.key.env_var) };
        // Only the key lookup is exercised: a real request would need the network and a key.
        let error = match ai_secrets::api_key(OPENROUTER.key) {
            Ok(Some(_)) => return,
            Ok(None) => router_missing_key(OPENROUTER.key),
            Err(error) => error,
        };
        assert!(error.contains("commitMessage.error.openrouterMissingKey"), "{error}");
    }

    #[test]
    fn router_errors_never_echo_the_key_or_the_body() {
        for status in [401, 402, 403, 404, 429, 500] {
            let message = router_error("TrustedRouter", status);
            assert!(message.contains("TrustedRouter"), "{message}");
            assert!(!message.contains("sk-"), "{message}");
            assert!(!message.contains("Bearer"), "{message}");
        }
        assert!(router_error("OpenRouter", 401).contains("commitMessage.error.openrouterUnauthorized"));
        assert!(router_error("OpenRouter", 429).contains("commitMessage.error.openrouterRateLimited"));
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
        let error = with_cancellation("OpenRouter", &cancelled, || {
            std::thread::sleep(Duration::from_secs(30));
            Ok(String::from("too late"))
        })
        .unwrap_err();
        assert_eq!(error, app_error!("commitMessage.error.cancelled"));
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn unknown_providers_are_refused() {
        assert_eq!(
            list_models("other").unwrap_err(),
            app_error!("commitMessage.error.unsupportedProvider", provider = "other")
        );
    }

    #[test]
    fn truncates_on_char_boundary() {
        let text = truncate("è".repeat(DIFF_LIMIT));
        assert!(text.ends_with("[diff truncated]"));
    }
}
