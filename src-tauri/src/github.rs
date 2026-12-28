use crate::repository::git;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use url::Url;

// Shared across all repository tabs so a host's rate limit pauses polling everywhere.
#[derive(Default)]
pub struct GitHub {
    cooldowns: Mutex<HashMap<String, SystemTime>>,
    executable: Option<PathBuf>,
    auth_errors: Mutex<HashMap<String, ApiError>>,
    // gh's token per host, kept strictly in memory; None when gh cannot yield one.
    tokens: Mutex<HashMap<String, Option<String>>>,
    http: std::sync::OnceLock<ureq::Agent>,
    direct: bool,
}

impl GitHub {
    pub fn new() -> Self {
        Self {
            direct: true,
            ..Self::default()
        }
    }

    pub(crate) fn image_auth(&self, raw_instance: &str) -> (Option<Url>, Option<(&'static str, String)>) {
        let Ok(instance) = instance_url(raw_instance) else {
            return (None, None);
        };
        let header = token(self, &instance)
            .ok()
            .flatten()
            .map(|tok| ("Authorization", format!("Bearer {tok}")));
        (Some(instance), header)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiError {
    code: String,
    retry_after: Option<u64>,
    reason: Option<String>,
}

impl ApiError {
    fn new(code: &str) -> Self {
        Self {
            code: code.into(),
            retry_after: None,
            reason: None,
        }
    }
}

type Result<T> = std::result::Result<T, ApiError>;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Target {
    pub path: String,
    pub remote: String,
    pub instance: String,
}

#[derive(Debug, Serialize)]
pub struct Remote {
    name: String,
    host: String,
    project: String,
    instance: Option<String>,
    origin: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct User {
    #[serde(default)]
    pub name: Option<String>,
    pub login: String,
}

#[derive(Debug, Serialize)]
pub struct ConnectedUser {
    pub name: String,
    pub username: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Project {
    pub id: u64,
    pub name: String,
    pub full_name: String,
    pub html_url: String,
    pub default_branch: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowInput {
    pub name: String,
    pub description: Option<String>,
    pub required: bool,
    pub default: Option<String>,
    pub input_type: String,
    pub options: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct ApiWorkflow {
    id: u64,
    name: String,
    path: String,
    state: String,
    html_url: String,
}

#[derive(Debug, Deserialize)]
struct ApiWorkflowsResponse {
    workflows: Vec<ApiWorkflow>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workflow {
    pub id: u64,
    pub name: String,
    pub path: String,
    pub state: String,
    pub html_url: String,
    pub can_dispatch: bool,
    pub inputs: Vec<WorkflowInput>,
}

#[derive(Debug, Deserialize)]
struct ApiActor {
    login: String,
}

#[derive(Debug, Deserialize)]
struct ApiRun {
    id: u64,
    run_number: u64,
    name: Option<String>,
    display_title: Option<String>,
    workflow_id: u64,
    path: Option<String>,
    status: Option<String>,
    conclusion: Option<String>,
    head_branch: Option<String>,
    head_sha: String,
    event: Option<String>,
    created_at: String,
    updated_at: Option<String>,
    run_started_at: Option<String>,
    html_url: String,
    actor: Option<ApiActor>,
    triggering_actor: Option<ApiActor>,
}

#[derive(Debug, Deserialize)]
struct ApiRunsResponse {
    workflow_runs: Vec<ApiRun>,
}

#[derive(Debug, Serialize)]
pub struct WorkflowRun {
    pub id: u64,
    pub run_number: u64,
    pub workflow_id: u64,
    pub workflow_name: String,
    pub workflow_path: Option<String>,
    pub title: Option<String>,
    pub status: String,
    pub conclusion: Option<String>,
    #[serde(rename = "ref")]
    pub reference: String,
    pub sha: String,
    pub event: Option<String>,
    pub created_at: String,
    pub updated_at: Option<String>,
    pub run_started_at: Option<String>,
    pub html_url: String,
    pub actor: Option<String>,
}

impl From<ApiRun> for WorkflowRun {
    fn from(run: ApiRun) -> Self {
        let actor = run
            .triggering_actor
            .or(run.actor)
            .map(|a| a.login);
        let workflow_name = run
            .name
            .clone()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| {
                run.path
                    .as_deref()
                    .and_then(|p| p.rsplit('/').next())
                    .unwrap_or("Workflow")
                    .to_owned()
            });
        Self {
            id: run.id,
            run_number: run.run_number,
            workflow_id: run.workflow_id,
            workflow_name,
            workflow_path: run.path,
            title: run.display_title.filter(|t| !t.trim().is_empty()),
            status: run.status.unwrap_or_else(|| "queued".into()),
            conclusion: run.conclusion,
            reference: run.head_branch.unwrap_or_default(),
            sha: run.head_sha,
            event: run.event,
            created_at: run.created_at,
            updated_at: run.updated_at,
            run_started_at: run.run_started_at,
            html_url: run.html_url,
            actor,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub struct JobStep {
    pub name: String,
    pub number: u64,
    pub status: String,
    pub conclusion: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiJob {
    id: u64,
    name: String,
    status: String,
    conclusion: Option<String>,
    html_url: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
    runner_name: Option<String>,
    #[serde(default)]
    steps: Vec<JobStep>,
}

#[derive(Debug, Deserialize)]
struct ApiJobsResponse {
    jobs: Vec<ApiJob>,
}

#[derive(Debug, Serialize)]
pub struct WorkflowJob {
    pub id: u64,
    pub name: String,
    pub stage: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub html_url: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub runner_name: Option<String>,
    pub steps: Vec<JobStep>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub next_page: Option<u32>,
}

#[derive(Debug, Serialize)]
pub struct RunDetail {
    pub run: WorkflowRun,
    pub jobs: Vec<WorkflowJob>,
    pub stages: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct JobLog {
    pub text: String,
    pub truncated: bool,
}

const LOG_LIMIT: usize = 2 * 1024 * 1024;

#[derive(Debug)]
struct Response {
    status: u16,
    headers: HashMap<String, String>,
    body: Vec<u8>,
    truncated: bool,
}

#[derive(Debug)]
struct CliOutput {
    output: std::process::Output,
    truncated: bool,
}

fn instance_url(raw: &str) -> Result<Url> {
    let mut url = Url::parse(raw.trim()).map_err(|_| ApiError::new("invalid_instance"))?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url
            .path()
            .split('/')
            .any(|s| s == "." || s == ".." || s.contains('%'))
    {
        return Err(ApiError::new("invalid_instance"));
    }
    url.set_path(&format!("{}/", url.path().trim_end_matches('/')));
    Ok(url)
}

fn api_base_url(instance: &Url) -> Url {
    if instance.host_str() == Some("github.com")
        && instance.port().is_none()
        && instance.path() == "/"
    {
        Url::parse("https://api.github.com/").expect("valid static URL")
    } else {
        let mut url = instance.clone();
        url.path_segments_mut()
            .expect("HTTPS base URL")
            .pop_if_empty()
            .extend(["api", "v3"]);
        url
    }
}

fn endpoint(instance: &Url, segments: &[&str]) -> Url {
    let mut url = api_base_url(instance);
    url.path_segments_mut()
        .expect("HTTPS API base URL")
        .pop_if_empty()
        .extend(segments.iter().copied());
    url
}

fn read_bounded(mut reader: impl Read) -> std::io::Result<(Vec<u8>, bool)> {
    let mut prefix = Vec::new();
    let mut tail: VecDeque<u8> = VecDeque::new();
    let mut total = 0;
    let mut buffer = [0; 16384];
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        total += count;
        let head = count.min(65536usize.saturating_sub(prefix.len()));
        prefix.extend_from_slice(&buffer[..head]);
        tail.extend(&buffer[head..count]);
        if tail.len() > LOG_LIMIT {
            tail.drain(..tail.len() - LOG_LIMIT);
        }
    }
    let truncated = total > prefix.len() + tail.len();
    prefix.extend(tail);
    Ok((prefix, truncated))
}

fn gh_executable() -> PathBuf {
    let filename = if cfg!(windows) { "gh.exe" } else { "gh" };
    let mut dirs: Vec<PathBuf> =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    if cfg!(target_os = "macos") {
        dirs.extend([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ]);
    }
    if cfg!(windows) {
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            dirs.push(PathBuf::from(pf).join("GitHub CLI"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(local).join("Programs").join("GitHub CLI"));
        }
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            dirs.push(PathBuf::from(profile).join("scoop").join("shims"));
        }
    }
    dirs.into_iter()
        .filter(|p| p.is_absolute())
        .map(|p| p.join(filename))
        .find(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from(filename))
}

fn cli_command(
    executable: &Path,
    instance: &Url,
    url: &Url,
    method: &str,
    has_body: bool,
) -> Command {
    let mut command = Command::new(executable);
    crate::repository::hide_console_window(&mut command);
    command
        .args([
            "api",
            url.as_str(),
            "--hostname",
            instance.host_str().expect("validated instance host"),
            "--method",
            method,
            "--include",
            "-H",
            "Accept: application/vnd.github+json",
            "-H",
            "X-GitHub-Api-Version: 2022-11-28",
        ])
        .current_dir(std::env::temp_dir())
        .env("NO_COLOR", "1")
        .env("GH_PROMPT_DISABLED", "1")
        .env_remove("GH_DEBUG")
        .env_remove("DEBUG");
    if has_body {
        command.args(["--input", "-"]);
    }
    command
}

fn run_cli(
    command: &mut Command,
    body: Option<&serde_json::Value>,
    timeout: Duration,
) -> Result<CliOutput> {
    let input = body
        .map(serde_json::to_vec)
        .transpose()
        .map_err(|_| ApiError::new("invalid_request"))?;
    command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|e| {
        ApiError::new(if e.kind() == std::io::ErrorKind::NotFound {
            "gh_missing"
        } else {
            "gh_failed"
        })
    })?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| ApiError::new("internal"))?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| ApiError::new("internal"))?;
    let output_reader = thread::spawn(move || read_bounded(&mut stdout));
    let error_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        stderr.read_to_end(&mut bytes).map(|_| bytes)
    });
    let input_writer = input.map(|bytes| {
        let mut stdin = child.stdin.take().expect("piped stdin");
        thread::spawn(move || stdin.write_all(&bytes))
    });
    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < timeout => thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(ApiError::new("gh_timeout"));
            }
        }
    };
    if let Some(writer) = input_writer {
        let _ = writer.join();
    }
    let (stdout, truncated) = output_reader
        .join()
        .map_err(|_| ApiError::new("internal"))?
        .map_err(|_| ApiError::new("gh_failed"))?;
    let stderr = error_reader
        .join()
        .map_err(|_| ApiError::new("internal"))?
        .map_err(|_| ApiError::new("gh_failed"))?;
    Ok(CliOutput {
        output: std::process::Output {
            status,
            stdout,
            stderr,
        },
        truncated,
    })
}

fn parse_cli_response(captured: CliOutput) -> Result<Response> {
    let output = captured.output;
    let raw = String::from_utf8_lossy(&output.stdout);
    if let Some((headers, body)) = raw
        .split_once("\r\n\r\n")
        .or_else(|| raw.split_once("\n\n"))
    {
        let status = headers
            .lines()
            .next()
            .filter(|line| line.starts_with("HTTP/"))
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok());
        if let Some(status) = status {
            let headers = headers
                .lines()
                .skip(1)
                .filter_map(|line| {
                    line.split_once(':')
                        .map(|(key, value)| (key.to_ascii_lowercase(), value.trim().to_owned()))
                })
                .collect();
            return Ok(Response {
                status,
                headers,
                body: if captured.truncated {
                    output.stdout[output.stdout.len().saturating_sub(LOG_LIMIT)..].to_vec()
                } else {
                    body.as_bytes().to_vec()
                },
                truncated: captured.truncated,
            });
        }
    }
    let diagnostic = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    let code = if [
        "auth login",
        "not logged",
        "authenticate",
        "authentication",
        "keyring",
        "keychain",
        "credential",
        "authorization",
        "no oauth token",
    ]
    .iter()
    .any(|s| diagnostic.contains(s))
    {
        "gh_auth"
    } else if output.status.success() {
        "invalid_response"
    } else {
        "gh_failed"
    };
    Err(ApiError::new(code))
}

fn retry_seconds(headers: &HashMap<String, String>, now: SystemTime) -> u64 {
    if let Some(value) = headers.get("retry-after") {
        if let Ok(seconds) = value.parse::<u64>() {
            return seconds.max(1);
        }
        if let Ok(date) = httpdate::parse_http_date(value) {
            return date
                .duration_since(now)
                .unwrap_or_default()
                .as_secs()
                .saturating_add(1)
                .max(1);
        }
    }
    if let Some(reset) = headers
        .get("x-ratelimit-reset")
        .and_then(|s| s.parse::<u64>().ok())
    {
        let now_secs = now
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        if reset > now_secs {
            return (reset - now_secs).saturating_add(1).min(3600);
        }
    }
    60
}

fn validation_reason(body: &[u8]) -> Option<String> {
    let value: serde_json::Value = serde_json::from_slice(body).ok()?;
    let mut parts = Vec::new();
    if let Some(message) = value.get("message").and_then(|v| v.as_str()) {
        if !message.trim().is_empty() {
            parts.push(message.trim().to_owned());
        }
    }
    if let Some(errors) = value.get("errors").and_then(|v| v.as_array()) {
        for err in errors {
            if let Some(msg) = err.as_str() {
                parts.push(msg.to_owned());
            } else if let Some(msg) = err.get("message").and_then(|v| v.as_str()) {
                parts.push(msg.to_owned());
            }
        }
    }
    let reason: String = parts
        .join("\n")
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .take(2000)
        .collect();
    (!reason.is_empty()).then_some(reason)
}

fn check_response(response: Response, state: &GitHub, instance: &Url) -> Result<Response> {
    if (200..300).contains(&response.status) {
        return Ok(response);
    }
    let rate_limited = response.status == 429
        || (response.status == 403
            && (response
                .headers
                .get("x-ratelimit-remaining")
                .map(String::as_str)
                == Some("0")
                || response.headers.contains_key("retry-after")));
    let code = if rate_limited {
        "rate_limit"
    } else {
        match response.status {
            401 => "unauthorized",
            403 => "forbidden",
            404 => "not_found",
            409 => "conflict",
            400 | 422 => "invalid_request",
            300..=399 => "redirect",
            _ => "server",
        }
    };
    let mut error = ApiError::new(code);
    if code == "rate_limit" {
        let now = SystemTime::now();
        let seconds = retry_seconds(&response.headers, now);
        error.retry_after = Some(seconds);
        let until = now
            .checked_add(Duration::from_secs(seconds))
            .unwrap_or(now + Duration::from_secs(86400));
        state
            .cooldowns
            .lock()
            .map_err(|_| ApiError::new("internal"))?
            .insert(instance.to_string(), until);
    }
    if matches!(code, "invalid_request" | "forbidden") {
        error.reason = validation_reason(&response.body);
    }
    Err(error)
}

fn valid_token(token: &str) -> bool {
    token.len() >= 8 && token.bytes().all(|c| c.is_ascii_graphic())
}

fn read_gh_token(state: &GitHub, instance: &Url) -> Option<String> {
    let executable = state.executable.clone().unwrap_or_else(gh_executable);
    let host = instance.host_str()?;
    let mut command = Command::new(&executable);
    crate::repository::hide_console_window(&mut command);
    command
        .args(["auth", "token", "--hostname", host])
        .current_dir(std::env::temp_dir())
        .env("NO_COLOR", "1")
        .env("GH_PROMPT_DISABLED", "1");
    let captured = run_cli(&mut command, None, Duration::from_secs(30)).ok()?;
    if !captured.output.status.success() {
        return None;
    }
    let token = String::from_utf8_lossy(&captured.output.stdout)
        .trim()
        .to_owned();
    valid_token(&token).then_some(token)
}

fn token(state: &GitHub, instance: &Url) -> Result<Option<String>> {
    let mut tokens = state.tokens.lock().map_err(|_| ApiError::new("internal"))?;
    if let Some(token) = tokens.get(instance.as_str()) {
        return Ok(token.clone());
    }
    let token = read_gh_token(state, instance);
    tokens.insert(instance.to_string(), token.clone());
    Ok(token)
}

fn http_agent(state: &GitHub) -> &ureq::Agent {
    state.http.get_or_init(|| {
        ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(30)))
            .max_redirects(0)
            .http_status_as_error(false)
            .tls_config(
                ureq::tls::TlsConfig::builder()
                    .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                    .build(),
            )
            .build()
            .into()
    })
}

fn direct_request(
    state: &GitHub,
    token: &str,
    method: &str,
    url: &Url,
    body: Option<&serde_json::Value>,
) -> Result<Response> {
    let agent = http_agent(state);
    let authorization = format!("Bearer {token}");
    let response = match (method, body) {
        ("GET", None) => agent
            .get(url.as_str())
            .header("Authorization", &authorization)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("User-Agent", "Gitilla")
            .call(),
        ("POST", Some(body)) => agent
            .post(url.as_str())
            .header("Authorization", &authorization)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("User-Agent", "Gitilla")
            .header("Content-Type", "application/json")
            .send(&serde_json::to_vec(body).map_err(|_| ApiError::new("invalid_request"))?[..]),
        ("POST", None) => agent
            .post(url.as_str())
            .header("Authorization", &authorization)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("User-Agent", "Gitilla")
            .send_empty(),
        _ => return Err(ApiError::new("invalid_request")),
    };
    let mut response = response.map_err(|_| ApiError::new("network"))?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(key, value)| {
            Some((
                key.as_str().to_ascii_lowercase(),
                value.to_str().ok()?.to_owned(),
            ))
        })
        .collect();
    let (body, truncated) =
        read_bounded(response.body_mut().as_reader()).map_err(|_| ApiError::new("network"))?;
    Ok(Response {
        status,
        headers,
        body,
        truncated,
    })
}

// GitHub job logs redirect (302) to a short-lived pre-signed storage URL.
// Never forward the GitHub Authorization header to that external storage host.
fn fetch_unauthenticated(state: &GitHub, raw_location: &str) -> Result<Response> {
    let url = Url::parse(raw_location.trim()).map_err(|_| ApiError::new("invalid_response"))?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err(ApiError::new("invalid_response"));
    }
    let agent = http_agent(state);
    let mut response = agent
        .get(url.as_str())
        .header("User-Agent", "Gitilla")
        .call()
        .map_err(|_| ApiError::new("network"))?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(key, value)| {
            Some((
                key.as_str().to_ascii_lowercase(),
                value.to_str().ok()?.to_owned(),
            ))
        })
        .collect();
    let (body, truncated) =
        read_bounded(response.body_mut().as_reader()).map_err(|_| ApiError::new("network"))?;
    Ok(Response {
        status,
        headers,
        body,
        truncated,
    })
}

fn send_raw(
    state: &GitHub,
    instance: &Url,
    method: &str,
    url: &Url,
    body: Option<&serde_json::Value>,
) -> Result<Response> {
    if let Some(error) = state
        .auth_errors
        .lock()
        .map_err(|_| ApiError::new("internal"))?
        .get(instance.as_str())
    {
        return Err(error.clone());
    }
    if let Some(until) = state
        .cooldowns
        .lock()
        .map_err(|_| ApiError::new("internal"))?
        .get(instance.as_str())
    {
        if let Ok(left) = until.duration_since(SystemTime::now()) {
            return Err(ApiError {
                code: "rate_limit".into(),
                retry_after: Some(left.as_secs() + 1),
                reason: None,
            });
        }
    }
    let through_cli = || {
        let executable = state.executable.clone().unwrap_or_else(gh_executable);
        run_cli(
            &mut cli_command(&executable, instance, url, method, body.is_some()),
            body,
            Duration::from_secs(30),
        )
        .and_then(parse_cli_response)
    };
    let token = if state.direct {
        token(state, instance)?
    } else {
        None
    };
    let response = match token {
        Some(token) => match direct_request(state, &token, method, url, body) {
            Ok(response) if response.status == 401 => {
                state
                    .tokens
                    .lock()
                    .map_err(|_| ApiError::new("internal"))?
                    .remove(instance.as_str());
                through_cli()
            }
            response => response,
        },
        None => through_cli(),
    };
    if let Err(error) = &response {
        if matches!(
            error.code.as_str(),
            "gh_missing" | "gh_auth" | "gh_timeout"
        ) {
            state
                .auth_errors
                .lock()
                .map_err(|_| ApiError::new("internal"))?
                .insert(instance.to_string(), error.clone());
        }
    }
    response
}

fn send(
    state: &GitHub,
    instance: &Url,
    method: &str,
    url: &Url,
    body: Option<&serde_json::Value>,
) -> Result<Response> {
    let response = send_raw(state, instance, method, url, body)?;
    let result = check_response(response, state, instance);
    if let Err(error) = &result {
        if error.code == "unauthorized" {
            state
                .auth_errors
                .lock()
                .map_err(|_| ApiError::new("internal"))?
                .insert(instance.to_string(), error.clone());
        }
    }
    result
}

fn request(
    state: &GitHub,
    instance: &Url,
    method: &str,
    segments: &[&str],
    query: &[(&str, String)],
    body: Option<&serde_json::Value>,
) -> Result<Response> {
    let mut url = endpoint(instance, segments);
    if !query.is_empty() {
        url.query_pairs_mut()
            .extend_pairs(query.iter().map(|(key, value)| (*key, value.as_str())));
    }
    send(state, instance, method, &url, body)
}

fn decode<T: DeserializeOwned>(response: Response) -> Result<T> {
    if response.truncated {
        return Err(ApiError::new("invalid_response"));
    }
    serde_json::from_slice(&response.body).map_err(|_| ApiError::new("invalid_response"))
}

fn valid_repo(project: &str) -> bool {
    let mut parts = project.split('/');
    let (Some(owner), Some(repo), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    [owner, repo].into_iter().all(|s| {
        !s.is_empty()
            && s != "."
            && s != ".."
            && s.chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.'))
    })
}

fn parse_remote(raw: &str) -> Option<(String, String)> {
    let (host, path) = if raw.contains("://") {
        let url = Url::parse(raw).ok()?;
        if !matches!(url.scheme(), "https" | "ssh")
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return None;
        }
        (
            url.host_str()?.to_lowercase(),
            url.path().trim_start_matches('/').to_owned(),
        )
    } else {
        let (authority, path) = raw.split_once(':')?;
        if authority.contains('/') {
            return None;
        }
        let host = authority.rsplit('@').next()?;
        if host.is_empty()
            || !host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_'))
        {
            return None;
        }
        (host.to_lowercase(), path.to_owned())
    };
    let project = path
        .trim_end_matches('/')
        .strip_suffix(".git")
        .unwrap_or(path.trim_end_matches('/'))
        .to_owned();
    valid_repo(&project).then_some((host, project))
}

fn read_remotes(path: &str) -> Result<Vec<Remote>> {
    let output = git(
        Path::new(path),
        &["config", "--get-regexp", "^remote\\..*\\.url$"],
    )
    .map_err(|_| ApiError::new("repository"))?;
    if !output.status.success() && output.status.code() != Some(1) {
        return Err(ApiError::new("repository"));
    }
    let mut seen = HashSet::new();
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let (key, raw) = line.split_once(char::is_whitespace)?;
            let name = key.strip_prefix("remote.")?.strip_suffix(".url")?;
            if !seen.insert(name.to_owned()) {
                return None;
            }
            let (host, project) = parse_remote(raw.trim())?;
            let origin = Url::parse(raw.trim())
                .ok()
                .filter(|u| u.scheme() == "https")
                .map(|u| u.origin().ascii_serialization());
            Some(Remote {
                name: name.into(),
                host,
                project,
                instance: None,
                origin,
            })
        })
        .collect())
}

struct RepoApi<'a> {
    state: &'a GitHub,
    instance: Url,
    owner: String,
    repo: String,
}

impl<'a> RepoApi<'a> {
    fn new(state: &'a GitHub, target: &Target) -> Result<Self> {
        let instance = instance_url(&target.instance)?;
        let remote = read_remotes(&target.path)?
            .into_iter()
            .find(|r| r.name == target.remote)
            .ok_or_else(|| ApiError::new("remote_missing"))?;
        let (owner, repo) = remote
            .project
            .split_once('/')
            .filter(|_| valid_repo(&remote.project))
            .ok_or_else(|| ApiError::new("invalid_remote"))?;
        Ok(Self {
            state,
            instance,
            owner: owner.to_owned(),
            repo: repo.to_owned(),
        })
    }

    fn request(
        &self,
        method: &str,
        tail: &[&str],
        query: &[(&str, String)],
        body: Option<&serde_json::Value>,
    ) -> Result<Response> {
        let mut segments = vec!["repos", self.owner.as_str(), self.repo.as_str()];
        segments.extend_from_slice(tail);
        request(self.state, &self.instance, method, &segments, query, body)
    }

    fn request_raw(&self, method: &str, tail: &[&str]) -> Result<Response> {
        let mut segments = vec!["repos", self.owner.as_str(), self.repo.as_str()];
        segments.extend_from_slice(tail);
        let url = endpoint(&self.instance, &segments);
        send_raw(self.state, &self.instance, method, &url, None)
    }
}

fn next_page_from_link(link: Option<&str>) -> Option<u32> {
    let link = link?;
    for part in link.split(',') {
        let mut segments = part.split(';').map(str::trim);
        let url_part = segments.next()?;
        let is_next = segments.any(|s| s == r#"rel="next""# || s == "rel=next");
        if !is_next {
            continue;
        }
        let raw = url_part.strip_prefix('<')?.strip_suffix('>')?;
        let parsed = Url::parse(raw).ok()?;
        for (k, v) in parsed.query_pairs() {
            if k == "page" {
                if let Ok(num) = v.parse::<u32>() {
                    return Some(num);
                }
            }
        }
    }
    None
}

fn add_commit_titles(path: &Path, runs: &mut [WorkflowRun]) {
    let missing: Vec<&str> = runs
        .iter()
        .filter(|r| r.title.is_none())
        .map(|r| r.sha.as_str())
        .filter(|sha| sha.len() == 40 && sha.bytes().all(|c| c.is_ascii_hexdigit()))
        .collect();
    if missing.is_empty() {
        return;
    }
    let mut args = vec!["log", "--no-walk=unsorted", "--ignore-missing", "--format=%H%x00%s"];
    args.extend(missing);
    let Ok(output) = git(path, &args) else { return };
    if !output.status.success() {
        return;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let titles: HashMap<&str, &str> = text.lines().filter_map(|line| line.split_once('\0')).collect();
    for run in runs {
        if run.title.is_none() {
            run.title = titles.get(run.sha.as_str()).map(|t| (*t).to_owned());
        }
    }
}

fn read_workflow_yaml(repo_path: &Path, sha: Option<&str>, workflow_path: &str) -> Option<String> {
    let clean = workflow_path.trim().trim_start_matches('/');
    if clean.is_empty() || clean.contains("..") || clean.contains('\0') {
        return None;
    }
    if let Some(sha) = sha.filter(|s| s.len() >= 7 && s.bytes().all(|c| c.is_ascii_hexdigit())) {
        let spec = format!("{sha}:{clean}");
        if let Ok(output) = git(repo_path, &["show", &spec]) {
            if output.status.success() {
                return String::from_utf8(output.stdout).ok();
            }
        }
    }
    let full = repo_path.join(clean);
    std::fs::read_to_string(full).ok()
}

fn unquote_yaml(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        return trimmed[1..trimmed.len() - 1].to_owned();
    }
    // Strip trailing inline comments outside quotes.
    let mut in_single = false;
    let mut in_double = false;
    for (idx, ch) in trimmed.char_indices() {
        match ch {
            '\'' if !in_double => in_single = !in_single,
            '"' if !in_single => in_double = !in_double,
            '#' if !in_single && !in_double && (idx == 0 || trimmed[..idx].ends_with(char::is_whitespace)) => {
                return trimmed[..idx].trim().to_owned();
            }
            _ => {}
        }
    }
    trimmed.to_owned()
}

fn line_indent(line: &str) -> usize {
    line.bytes().take_while(|b| *b == b' ').count()
}

fn parse_inline_list(raw: &str) -> Option<Vec<String>> {
    let trimmed = raw.trim();
    let inner = trimmed.strip_prefix('[')?.strip_suffix(']')?;
    Some(
        inner
            .split(',')
            .map(unquote_yaml)
            .filter(|s| !s.is_empty())
            .collect(),
    )
}

#[derive(Clone, Debug, Default)]
struct YamlJobSpec {
    key: String,
    name: Option<String>,
    needs: Vec<String>,
}

fn parse_workflow_jobs(yaml: &str) -> Vec<YamlJobSpec> {
    let lines: Vec<&str> = yaml.lines().collect();
    let mut jobs = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();
        if line_indent(line) == 0 && trimmed == "jobs:" {
            i += 1;
            let mut job_indent: Option<usize> = None;
            while i < lines.len() {
                let l = lines[i];
                let t = l.trim();
                if t.is_empty() || t.starts_with('#') {
                    i += 1;
                    continue;
                }
                let ind = line_indent(l);
                if ind == 0 {
                    break;
                }
                let expected = *job_indent.get_or_insert(ind);
                if ind == expected {
                    if let Some((key_raw, rest)) = t.split_once(':') {
                        if rest.trim().is_empty() || rest.trim().starts_with('#') {
                            let key = unquote_yaml(key_raw);
                            let mut spec = YamlJobSpec {
                                key,
                                ..YamlJobSpec::default()
                            };
                            i += 1;
                            while i < lines.len() {
                                let jl = lines[i];
                                let jt = jl.trim();
                                if jt.is_empty() || jt.starts_with('#') {
                                    i += 1;
                                    continue;
                                }
                                let jind = line_indent(jl);
                                if jind <= expected {
                                    break;
                                }
                                // Only direct properties of the job (ignore deeply nested steps/strategy).
                                if let Some((prop, val)) = jt.split_once(':') {
                                    let prop = prop.trim();
                                    let val = val.trim();
                                    if prop == "name" && spec.name.is_none() && jind == expected + 2 {
                                        let parsed = unquote_yaml(val);
                                        if !parsed.is_empty() {
                                            spec.name = Some(parsed);
                                        }
                                    } else if prop == "needs" && jind == expected + 2 {
                                        if !val.is_empty() && !val.starts_with('#') {
                                            if let Some(items) = parse_inline_list(val) {
                                                spec.needs.extend(items);
                                            } else {
                                                let item = unquote_yaml(val);
                                                if !item.is_empty() {
                                                    spec.needs.push(item);
                                                }
                                            }
                                        } else {
                                            i += 1;
                                            while i < lines.len() {
                                                let nl = lines[i];
                                                let nt = nl.trim();
                                                if nt.is_empty() || nt.starts_with('#') {
                                                    i += 1;
                                                    continue;
                                                }
                                                if line_indent(nl) <= jind {
                                                    break;
                                                }
                                                if let Some(item) = nt.strip_prefix('-') {
                                                    let item = unquote_yaml(item);
                                                    if !item.is_empty() {
                                                        spec.needs.push(item);
                                                    }
                                                }
                                                i += 1;
                                            }
                                            continue;
                                        }
                                    }
                                }
                                i += 1;
                            }
                            if !spec.key.is_empty() {
                                jobs.push(spec);
                            }
                            continue;
                        }
                    }
                }
                i += 1;
            }
            break;
        }
        i += 1;
    }
    jobs
}

fn matches_template(template: &str, actual: &str) -> bool {
    if !template.contains("${{") {
        return template == actual;
    }
    let mut parts = Vec::new();
    let mut rest = template;
    while let Some(start) = rest.find("${{") {
        parts.push(&rest[..start]);
        if let Some(end) = rest[start..].find("}}") {
            rest = &rest[start + end + 2..];
        } else {
            return false;
        }
    }
    parts.push(rest);
    let mut cursor = actual;
    for (idx, part) in parts.iter().enumerate() {
        if part.is_empty() {
            continue;
        }
        if idx == 0 {
            let Some(after) = cursor.strip_prefix(part) else {
                return false;
            };
            cursor = after;
        } else if idx == parts.len() - 1 {
            return cursor.ends_with(part);
        } else {
            let Some(pos) = cursor.find(part) else {
                return false;
            };
            cursor = &cursor[pos + part.len()..];
        }
    }
    true
}

fn match_job_key<'a>(job_name: &str, specs: &'a [YamlJobSpec]) -> Option<&'a str> {
    // 1. Exact match on display name or job key.
    for spec in specs {
        if spec.key == job_name || spec.name.as_deref() == Some(job_name) {
            return Some(spec.key.as_str());
        }
    }
    // 2. Template match on display name with ${{ ... }} expressions.
    for spec in specs {
        if let Some(template) = &spec.name {
            if matches_template(template, job_name) {
                return Some(spec.key.as_str());
            }
        }
    }
    // 3. Matrix default format: "<job_key> (<matrix values>)".
    for spec in specs {
        if let Some(rest) = job_name.strip_prefix(&spec.key) {
            if rest.starts_with(" (") && rest.ends_with(')') {
                return Some(spec.key.as_str());
            }
        }
    }
    None
}

fn compute_job_levels(specs: &[YamlJobSpec]) -> HashMap<String, usize> {
    let by_key: HashMap<&str, &YamlJobSpec> = specs.iter().map(|s| (s.key.as_str(), s)).collect();
    let mut memo: HashMap<String, usize> = HashMap::new();

    fn resolve(
        key: &str,
        by_key: &HashMap<&str, &YamlJobSpec>,
        memo: &mut HashMap<String, usize>,
        visiting: &mut HashSet<String>,
    ) -> usize {
        if let Some(&level) = memo.get(key) {
            return level;
        }
        if !visiting.insert(key.to_owned()) {
            return 0;
        }
        let level = by_key
            .get(key)
            .map(|spec| {
                spec.needs
                    .iter()
                    .filter(|dep| by_key.contains_key(dep.as_str()))
                    .map(|dep| resolve(dep, by_key, memo, visiting) + 1)
                    .max()
                    .unwrap_or(0)
            })
            .unwrap_or(0);
        visiting.remove(key);
        memo.insert(key.to_owned(), level);
        level
    }

    let mut visiting = HashSet::new();
    for spec in specs {
        resolve(&spec.key, &by_key, &mut memo, &mut visiting);
    }
    memo
}

fn assign_stages(api_jobs: Vec<ApiJob>, yaml: Option<&str>) -> (Vec<WorkflowJob>, Vec<String>) {
    let specs = yaml.map(parse_workflow_jobs).unwrap_or_default();
    let levels = compute_job_levels(&specs);
    let max_level = levels.values().copied().max().unwrap_or(0);

    if max_level == 0 || specs.is_empty() {
        let stage = "Jobs".to_owned();
        let jobs = api_jobs
            .into_iter()
            .map(|j| WorkflowJob {
                id: j.id,
                name: j.name,
                stage: stage.clone(),
                status: j.status,
                conclusion: j.conclusion,
                html_url: j.html_url,
                started_at: j.started_at,
                completed_at: j.completed_at,
                runner_name: j.runner_name,
                steps: j.steps,
            })
            .collect();
        return (jobs, vec![stage]);
    }

    // Build readable labels per topological level using the YAML job keys present at each level.
    let mut keys_by_level: Vec<Vec<String>> = vec![Vec::new(); max_level + 1];
    for spec in &specs {
        let lvl = levels.get(&spec.key).copied().unwrap_or(0);
        if lvl < keys_by_level.len() {
            keys_by_level[lvl].push(spec.key.clone());
        }
    }
    let stage_names: Vec<String> = keys_by_level
        .iter()
        .enumerate()
        .map(|(idx, keys)| {
            if keys.len() == 1 {
                keys[0].clone()
            } else if keys.len() == 2 && keys[0].len() + keys[1].len() <= 22 {
                format!("{} · {}", keys[0], keys[1])
            } else {
                format!("Stage {}", idx + 1)
            }
        })
        .collect();

    let mut used_levels: HashSet<usize> = HashSet::new();
    let mut jobs: Vec<(usize, WorkflowJob)> = api_jobs
        .into_iter()
        .map(|j| {
            let lvl = match_job_key(&j.name, &specs)
                .and_then(|key| levels.get(key).copied())
                .unwrap_or(0);
            used_levels.insert(lvl);
            let stage = stage_names
                .get(lvl)
                .cloned()
                .unwrap_or_else(|| format!("Stage {}", lvl + 1));
            (
                lvl,
                WorkflowJob {
                    id: j.id,
                    name: j.name,
                    stage,
                    status: j.status,
                    conclusion: j.conclusion,
                    html_url: j.html_url,
                    started_at: j.started_at,
                    completed_at: j.completed_at,
                    runner_name: j.runner_name,
                    steps: j.steps,
                },
            )
        })
        .collect();

    jobs.sort_by_key(|(lvl, job)| (*lvl, job.id));
    let stages: Vec<String> = stage_names
        .into_iter()
        .enumerate()
        .filter(|(idx, _)| used_levels.contains(idx))
        .map(|(_, name)| name)
        .collect();
    (jobs.into_iter().map(|(_, j)| j).collect(), stages)
}

fn parse_workflow_dispatch(yaml: &str) -> (bool, Vec<WorkflowInput>) {
    let lines: Vec<&str> = yaml.lines().collect();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();
        if line_indent(line) == 0 && (trimmed.starts_with("on:") || trimmed.starts_with("\"on\":") || trimmed.starts_with("'on':")) {
            let after = trimmed.split_once(':').map(|(_, r)| r.trim()).unwrap_or("");
            if !after.is_empty() && !after.starts_with('#') {
                if let Some(items) = parse_inline_list(after) {
                    return (items.iter().any(|item| item == "workflow_dispatch"), Vec::new());
                }
                return (unquote_yaml(after) == "workflow_dispatch", Vec::new());
            }
            i += 1;
            let mut trigger_indent: Option<usize> = None;
            while i < lines.len() {
                let l = lines[i];
                let t = l.trim();
                if t.is_empty() || t.starts_with('#') {
                    i += 1;
                    continue;
                }
                let ind = line_indent(l);
                if ind == 0 {
                    break;
                }
                let expected = *trigger_indent.get_or_insert(ind);
                if ind == expected {
                    if let Some(item) = t.strip_prefix('-') {
                        if unquote_yaml(item) == "workflow_dispatch" {
                            return (true, Vec::new());
                        }
                    } else if t.starts_with("workflow_dispatch:") {
                        let inputs = parse_dispatch_inputs(&lines, i + 1, expected);
                        return (true, inputs);
                    }
                }
                i += 1;
            }
            return (false, Vec::new());
        }
        i += 1;
    }
    (false, Vec::new())
}

fn parse_dispatch_inputs(lines: &[&str], start: usize, dispatch_indent: usize) -> Vec<WorkflowInput> {
    let mut inputs = Vec::new();
    let mut i = start;
    while i < lines.len() {
        let l = lines[i];
        let t = l.trim();
        if t.is_empty() || t.starts_with('#') {
            i += 1;
            continue;
        }
        let ind = line_indent(l);
        if ind <= dispatch_indent {
            break;
        }
        if t == "inputs:" {
            let inputs_indent = ind;
            i += 1;
            let mut name_indent: Option<usize> = None;
            while i < lines.len() {
                let il = lines[i];
                let it = il.trim();
                if it.is_empty() || it.starts_with('#') {
                    i += 1;
                    continue;
                }
                let iind = line_indent(il);
                if iind <= inputs_indent {
                    break;
                }
                let expected = *name_indent.get_or_insert(iind);
                if iind == expected {
                    if let Some((raw_name, _)) = it.split_once(':') {
                        let name = unquote_yaml(raw_name);
                        let mut input = WorkflowInput {
                            name,
                            description: None,
                            required: false,
                            default: None,
                            input_type: "string".into(),
                            options: Vec::new(),
                        };
                        i += 1;
                        while i < lines.len() {
                            let pl = lines[i];
                            let pt = pl.trim();
                            if pt.is_empty() || pt.starts_with('#') {
                                i += 1;
                                continue;
                            }
                            let pind = line_indent(pl);
                            if pind <= expected {
                                break;
                            }
                            if let Some((prop, val)) = pt.split_once(':') {
                                let prop = prop.trim();
                                let val = val.trim();
                                match prop {
                                    "description" => {
                                        let d = unquote_yaml(val);
                                        if !d.is_empty() {
                                            input.description = Some(d);
                                        }
                                    }
                                    "required" => {
                                        input.required = unquote_yaml(val).eq_ignore_ascii_case("true");
                                    }
                                    "default" => {
                                        let d = unquote_yaml(val);
                                        input.default = Some(d);
                                    }
                                    "type" => {
                                        let kind = unquote_yaml(val).to_ascii_lowercase();
                                        if matches!(
                                            kind.as_str(),
                                            "string" | "boolean" | "choice" | "environment" | "number"
                                        ) {
                                            input.input_type = kind;
                                        }
                                    }
                                    "options" => {
                                        if let Some(items) = parse_inline_list(val) {
                                            input.options.extend(items);
                                        } else {
                                            i += 1;
                                            while i < lines.len() {
                                                let ol = lines[i];
                                                let ot = ol.trim();
                                                if ot.is_empty() || ot.starts_with('#') {
                                                    i += 1;
                                                    continue;
                                                }
                                                if line_indent(ol) <= pind {
                                                    break;
                                                }
                                                if let Some(opt) = ot.strip_prefix('-') {
                                                    let opt = unquote_yaml(opt);
                                                    if !opt.is_empty() {
                                                        input.options.push(opt);
                                                    }
                                                }
                                                i += 1;
                                            }
                                            continue;
                                        }
                                    }
                                    _ => {}
                                }
                            }
                            i += 1;
                        }
                        if !input.name.is_empty() {
                            inputs.push(input);
                        }
                        continue;
                    }
                }
                i += 1;
            }
            break;
        }
        i += 1;
    }
    inputs
}

fn all_run_jobs(api: &RepoApi, run_id: &str) -> Result<Vec<ApiJob>> {
    let mut jobs = Vec::new();
    let mut current = 1u32;
    loop {
        let query = vec![("per_page", "100".into()), ("page", current.to_string())];
        let response = api.request("GET", &["actions", "runs", run_id, "jobs"], &query, None)?;
        let next = next_page_from_link(response.headers.get("link").map(String::as_str));
        let parsed: ApiJobsResponse = decode(response)?;
        jobs.extend(parsed.jobs);
        match next {
            Some(n) if n > current && current < 10 => current = n,
            _ => return Ok(jobs),
        }
    }
}

#[tauri::command]
pub async fn github_connection(app: tauri::AppHandle, instance: String) -> Result<ConnectedUser> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitHub>();
        let instance = instance_url(&instance)?;
        state
            .auth_errors
            .lock()
            .map_err(|_| ApiError::new("internal"))?
            .remove(instance.as_str());
        state
            .tokens
            .lock()
            .map_err(|_| ApiError::new("internal"))?
            .remove(instance.as_str());
        let user: User = decode(request(&state, &instance, "GET", &["user"], &[], None)?)?;
        let name = user
            .name
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| user.login.clone());
        Ok(ConnectedUser {
            name,
            username: user.login,
        })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn github_remotes(path: String, instances: Vec<String>) -> Result<Vec<Remote>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut remotes = read_remotes(&path)?;
        let mut instances: Vec<Url> = instances
            .iter()
            .map(|s| instance_url(s))
            .collect::<Result<_>>()?;
        if !instances
            .iter()
            .any(|u| u.as_str() == "https://github.com/")
        {
            instances.push(instance_url("https://github.com")?);
        }
        for remote in &mut remotes {
            let matches: Vec<_> = instances
                .iter()
                .filter(|u| {
                    remote.origin.as_ref().map_or_else(
                        || u.host_str() == Some(remote.host.as_str()),
                        |origin| &u.origin().ascii_serialization() == origin,
                    )
                })
                .collect();
            if matches.len() == 1 {
                remote.instance = Some(matches[0].to_string());
            }
        }
        Ok(remotes)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[derive(Deserialize, Serialize)]
pub struct PullRequest {
    number: u64,
    title: String,
    draft: Option<bool>,
    user: Option<PullAuthor>,
    head: PullRef,
    base: PullRef,
}

#[derive(Deserialize, Serialize)]
struct PullAuthor {
    login: String,
}

#[derive(Deserialize, Serialize)]
struct PullRef {
    r#ref: String,
    sha: String,
    repo: Option<PullRepo>,
}

#[derive(Deserialize, Serialize)]
struct PullRepo {
    id: u64,
}

fn open_pulls(api: &RepoApi) -> Result<Vec<PullRequest>> {
    let anonymous = api.instance.as_str() == "https://github.com/"
        && token(api.state, &api.instance)?.is_none();
    let mut pulls = Vec::new();
    let mut page = 1;
    loop {
        let query = [("state", "open".to_owned()), ("per_page", "30".to_owned()), ("page", page.to_string())];
        let response = if anonymous {
            let mut url = endpoint(&api.instance, &["repos", &api.owner, &api.repo, "pulls"]);
            url.query_pairs_mut().extend_pairs(query);
            let response = fetch_unauthenticated(api.state, url.as_str())?;
            check_response(response, api.state, &api.instance)?
        } else {
            api.request("GET", &["pulls"], &query, None)?
        };
        let next = next_page_from_link(response.headers.get("link").map(String::as_str));
        pulls.extend(decode::<Vec<PullRequest>>(response)?);
        match next {
            Some(n) if n > page => page = n,
            _ => return Ok(pulls),
        }
    }
}

#[tauri::command]
pub async fn github_pull_requests(app: tauri::AppHandle, target: Target) -> Result<Vec<PullRequest>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitHub>();
        open_pulls(&RepoApi::new(&state, &target)?)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn github_project(app: tauri::AppHandle, target: Target) -> Result<Project> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitHub>();
        decode(RepoApi::new(&state, &target)?.request("GET", &[], &[], None)?)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn github_workflows(app: tauri::AppHandle, target: Target) -> Result<Vec<Workflow>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitHub>();
        let api = RepoApi::new(&state, &target)?;
        let query = vec![("per_page", "100".into())];
        let parsed: ApiWorkflowsResponse =
            decode(api.request("GET", &["actions", "workflows"], &query, None)?)?;
        let repo_path = Path::new(&target.path);
        Ok(parsed
            .workflows
            .into_iter()
            .filter(|w| w.state == "active" && !w.path.is_empty())
            .map(|w| {
                let (can_dispatch, inputs) = read_workflow_yaml(repo_path, None, &w.path)
                    .map(|yaml| parse_workflow_dispatch(&yaml))
                    .unwrap_or((false, Vec::new()));
                Workflow {
                    id: w.id,
                    name: w.name,
                    path: w.path,
                    state: w.state,
                    html_url: w.html_url,
                    can_dispatch,
                    inputs,
                }
            })
            .collect())
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn github_runs(
    app: tauri::AppHandle,
    target: Target,
    page_number: u32,
    branch: String,
    status: String,
    workflow_id: Option<u64>,
) -> Result<Page<WorkflowRun>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if page_number == 0 {
            return Err(ApiError::new("invalid_request"));
        }
        let state = app.state::<GitHub>();
        let api = RepoApi::new(&state, &target)?;
        let mut query = vec![("per_page", "30".into()), ("page", page_number.to_string())];
        if !branch.is_empty() {
            query.push(("branch", branch));
        }
        if !status.is_empty() {
            let mapped = match status.as_str() {
                "running" => "in_progress",
                "failed" => "failure",
                other => other,
            };
            query.push(("status", mapped.into()));
        }
        let response = if let Some(wf_id) = workflow_id.filter(|id| *id > 0) {
            let wf_id_str = wf_id.to_string();
            api.request(
                "GET",
                &["actions", "workflows", &wf_id_str, "runs"],
                &query,
                None,
            )?
        } else {
            api.request("GET", &["actions", "runs"], &query, None)?
        };
        let next_page = next_page_from_link(response.headers.get("link").map(String::as_str));
        let parsed: ApiRunsResponse = decode(response)?;
        let mut items: Vec<WorkflowRun> = parsed.workflow_runs.into_iter().map(Into::into).collect();
        add_commit_titles(Path::new(&target.path), &mut items);
        Ok(Page { items, next_page })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn github_run_detail(
    app: tauri::AppHandle,
    target: Target,
    run_id: u64,
) -> Result<RunDetail> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if run_id == 0 {
            return Err(ApiError::new("invalid_request"));
        }
        let state = app.state::<GitHub>();
        let api = RepoApi::new(&state, &target)?;
        let id = run_id.to_string();
        let (run_res, jobs_res) = thread::scope(|scope| {
            let run = scope.spawn(|| {
                decode::<ApiRun>(api.request("GET", &["actions", "runs", &id], &[], None)?)
            });
            let jobs = scope.spawn(|| all_run_jobs(&api, &id));
            let join = |_: Box<dyn std::any::Any + Send>| ApiError::new("internal");
            (
                run.join().map_err(join).and_then(|r| r),
                jobs.join().map_err(join).and_then(|r| r),
            )
        });
        let run: WorkflowRun = run_res?.into();
        let api_jobs = jobs_res?;
        let yaml = run
            .workflow_path
            .as_deref()
            .and_then(|wf| read_workflow_yaml(Path::new(&target.path), Some(&run.sha), wf));
        let (jobs, stages) = assign_stages(api_jobs, yaml.as_deref());
        Ok(RunDetail { run, jobs, stages })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn github_job_log(
    app: tauri::AppHandle,
    target: Target,
    job_id: u64,
) -> Result<JobLog> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if job_id == 0 {
            return Err(ApiError::new("invalid_request"));
        }
        let state = app.state::<GitHub>();
        let api = RepoApi::new(&state, &target)?;
        let id = job_id.to_string();
        let initial = api.request_raw("GET", &["actions", "jobs", &id, "logs"])?;
        let response = if matches!(initial.status, 301 | 302 | 303 | 307 | 308) {
            let location = initial
                .headers
                .get("location")
                .ok_or_else(|| ApiError::new("log_unavailable"))?;
            fetch_unauthenticated(&state, location)?
        } else {
            initial
        };
        if matches!(response.status, 404 | 410 | 422) {
            return Err(ApiError::new("log_unavailable"));
        }
        let response = check_response(response, &state, &api.instance)?;
        let start = response.body.len().saturating_sub(LOG_LIMIT);
        Ok(JobLog {
            text: String::from_utf8_lossy(&response.body[start..]).into_owned(),
            truncated: response.truncated || start > 0,
        })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn github_run_action(
    app: tauri::AppHandle,
    target: Target,
    action: String,
    run_id: Option<u64>,
    workflow_id: Option<u64>,
    reference: Option<String>,
    inputs: Option<HashMap<String, String>>,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitHub>();
        let api = RepoApi::new(&state, &target)?;
        match action.as_str() {
            "cancel" => {
                let id = run_id
                    .filter(|id| *id > 0)
                    .ok_or_else(|| ApiError::new("invalid_request"))?
                    .to_string();
                api.request("POST", &["actions", "runs", &id, "cancel"], &[], None)?;
                Ok(())
            }
            "rerun" => {
                let id = run_id
                    .filter(|id| *id > 0)
                    .ok_or_else(|| ApiError::new("invalid_request"))?
                    .to_string();
                api.request("POST", &["actions", "runs", &id, "rerun"], &[], None)?;
                Ok(())
            }
            "rerun_failed" => {
                let id = run_id
                    .filter(|id| *id > 0)
                    .ok_or_else(|| ApiError::new("invalid_request"))?
                    .to_string();
                api.request(
                    "POST",
                    &["actions", "runs", &id, "rerun-failed-jobs"],
                    &[],
                    None,
                )?;
                Ok(())
            }
            "dispatch" => {
                let wf_id = workflow_id
                    .filter(|id| *id > 0)
                    .ok_or_else(|| ApiError::new("invalid_request"))?
                    .to_string();
                let reference = reference
                    .filter(|r| !r.trim().is_empty() && !r.chars().any(char::is_control))
                    .ok_or_else(|| ApiError::new("invalid_request"))?;
                let mut payload = serde_json::json!({ "ref": reference });
                if let Some(map) = inputs.filter(|m| !m.is_empty()) {
                    payload["inputs"] = serde_json::json!(map);
                }
                api.request(
                    "POST",
                    &["actions", "workflows", &wf_id, "dispatches"],
                    &[],
                    Some(&payload),
                )?;
                Ok(())
            }
            _ => Err(ApiError::new("invalid_request")),
        }
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn github_job_action(
    app: tauri::AppHandle,
    target: Target,
    action: String,
    job_id: u64,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if job_id == 0 || action != "rerun" {
            return Err(ApiError::new("invalid_request"));
        }
        let state = app.state::<GitHub>();
        let api = RepoApi::new(&state, &target)?;
        let id = job_id.to_string();
        api.request("POST", &["actions", "jobs", &id, "rerun"], &[], None)?;
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[derive(Debug, Deserialize)]
struct ApiIssueUser {
    login: String,
    #[serde(default)]
    avatar_url: Option<String>,
}

impl From<ApiIssueUser> for crate::issues::IssueUser {
    fn from(user: ApiIssueUser) -> Self {
        Self {
            username: user.login,
            name: None,
            avatar_url: crate::issues::non_empty(user.avatar_url),
        }
    }
}

#[derive(Debug, Deserialize)]
struct ApiIssueLabel {
    name: String,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    description: Option<String>,
}

impl From<ApiIssueLabel> for crate::issues::IssueLabel {
    fn from(label: ApiIssueLabel) -> Self {
        Self {
            name: label.name,
            color: crate::issues::normalize_hex_color(label.color.as_deref()),
            description: crate::issues::non_empty(label.description),
        }
    }
}

#[derive(Debug, Deserialize)]
struct ApiIssueMilestone {
    title: String,
}

#[derive(Debug, Deserialize)]
struct ApiIssue {
    number: u64,
    title: String,
    state: String,
    #[serde(default)]
    state_reason: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    user: Option<ApiIssueUser>,
    #[serde(default)]
    assignee: Option<ApiIssueUser>,
    #[serde(default)]
    assignees: Option<Vec<ApiIssueUser>>,
    #[serde(default)]
    labels: Option<Vec<ApiIssueLabel>>,
    #[serde(default)]
    milestone: Option<ApiIssueMilestone>,
    #[serde(default)]
    comments: u64,
    created_at: String,
    #[serde(default)]
    updated_at: Option<String>,
    html_url: String,
    #[serde(default)]
    repository_url: Option<String>,
    #[serde(default)]
    pull_request: Option<serde_json::Value>,
}

impl ApiIssue {
    fn belongs_to_repo(&self, owner: &str, repo: &str) -> bool {
        let expected_repo_path = format!("/repos/{owner}/{repo}").to_ascii_lowercase();
        if let Some(repo_url) = self.repository_url.as_deref() {
            if let Ok(parsed) = Url::parse(repo_url) {
                let path = parsed.path().trim_end_matches('/').to_ascii_lowercase();
                return path == expected_repo_path || path.ends_with(&expected_repo_path);
            }
            return false;
        }
        if let Ok(parsed) = Url::parse(&self.html_url) {
            let expected_issue_prefix = format!("/{owner}/{repo}/issues/").to_ascii_lowercase();
            return parsed.path().to_ascii_lowercase().starts_with(&expected_issue_prefix);
        }
        false
    }

    fn into_summary_and_body(self) -> (crate::issues::IssueSummary, String) {
        let mut assignees: Vec<crate::issues::IssueUser> = self
            .assignees
            .unwrap_or_default()
            .into_iter()
            .map(Into::into)
            .collect();
        if assignees.is_empty() {
            if let Some(single) = self.assignee {
                assignees.push(single.into());
            }
        }
        let body = self.body.unwrap_or_default();
        let summary = crate::issues::IssueSummary {
            number: self.number,
            title: self.title,
            state: crate::issues::normalize_state(&self.state),
            state_reason: crate::issues::non_empty(self.state_reason),
            author: self.user.map(Into::into),
            assignees,
            labels: self
                .labels
                .unwrap_or_default()
                .into_iter()
                .map(Into::into)
                .collect(),
            milestone: self
                .milestone
                .map(|m| m.title)
                .filter(|t| !t.trim().is_empty()),
            comments_count: self.comments,
            created_at: self.created_at,
            updated_at: crate::issues::non_empty(self.updated_at),
            web_url: self.html_url,
        };
        (summary, body)
    }
}

#[derive(Debug, Deserialize)]
struct ApiIssueSearchResponse {
    #[serde(default)]
    items: Vec<ApiIssue>,
}

#[derive(Debug, Deserialize)]
struct ApiIssueComment {
    id: u64,
    #[serde(default)]
    user: Option<ApiIssueUser>,
    #[serde(default)]
    author_association: Option<String>,
    #[serde(default)]
    body: Option<String>,
    created_at: String,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
}

impl From<ApiIssueComment> for crate::issues::IssueComment {
    fn from(comment: ApiIssueComment) -> Self {
        let association = crate::issues::non_empty(comment.author_association)
            .filter(|a| !a.eq_ignore_ascii_case("NONE"));
        Self {
            id: comment.id,
            author: comment.user.map(Into::into),
            author_association: association,
            body: comment.body.unwrap_or_default(),
            created_at: comment.created_at,
            updated_at: crate::issues::non_empty(comment.updated_at),
            web_url: crate::issues::non_empty(comment.html_url),
        }
    }
}

fn build_github_issue_search_query(
    owner: &str,
    repo: &str,
    query: &crate::issues::IssueQuery,
) -> String {
    let mut parts = vec![format!("repo:{owner}/{repo}"), "is:issue".to_owned()];
    match crate::issues::normalize_query_state(&query.state) {
        "open" => parts.push("is:open".to_owned()),
        "closed" => parts.push("is:closed".to_owned()),
        _ => {}
    }
    let label = query.label.trim();
    if !label.is_empty() {
        let escaped = label.replace('"', "");
        parts.push(format!("label:\"{escaped}\""));
    }
    let assignee = query.assignee.trim();
    if assignee == "__none__" {
        parts.push("no:assignee".to_owned());
    } else if !assignee.is_empty() {
        parts.push(format!("assignee:{assignee}"));
    }
    let search = query.search.trim();
    if !search.is_empty() {
        parts.push(search.to_owned());
    }
    parts.join(" ")
}

fn list_issue_comments(api: &RepoApi, number: u64) -> Result<Vec<crate::issues::IssueComment>> {
    let num = number.to_string();
    let mut comments = Vec::new();
    let mut page = 1u32;
    loop {
        let query = vec![("per_page", "50".into()), ("page", page.to_string())];
        let response = api.request("GET", &["issues", &num, "comments"], &query, None)?;
        let next = next_page_from_link(response.headers.get("link").map(String::as_str));
        let batch: Vec<ApiIssueComment> = decode(response)?;
        comments.extend(batch.into_iter().map(Into::into));
        match next {
            Some(n) if n > page && n <= 6 => page = n,
            _ => return Ok(comments),
        }
    }
}

#[tauri::command]
pub async fn github_issues(
    app: tauri::AppHandle,
    target: Target,
    query: crate::issues::IssueQuery,
) -> Result<crate::issues::IssuePage> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let page = query.page.max(1);
        let state = app.state::<GitHub>();
        let api = RepoApi::new(&state, &target)?;
        if !query.search.trim().is_empty() {
            let q = build_github_issue_search_query(&api.owner, &api.repo, &query);
            let params = vec![
                ("q", q),
                ("sort", "updated".into()),
                ("order", "desc".into()),
                ("per_page", "30".into()),
                ("page", page.to_string()),
            ];
            let response = request(
                api.state,
                &api.instance,
                "GET",
                &["search", "issues"],
                &params,
                None,
            )?;
            let next_page = next_page_from_link(response.headers.get("link").map(String::as_str));
            let parsed: ApiIssueSearchResponse = decode(response)?;
            let items = parsed
                .items
                .into_iter()
                .filter(|item| {
                    item.pull_request.is_none() && item.belongs_to_repo(&api.owner, &api.repo)
                })
                .map(|item| item.into_summary_and_body().0)
                .collect();
            return Ok(crate::issues::IssuePage { items, next_page });
        }

        // GitHub's /issues endpoint includes pull requests; fetch up to 3 pages when PRs
        // dominate so the first screen isn't left sparse or empty, while staying under 2 MB/req.
        let mut items = Vec::new();
        let mut current_page = page;
        let mut next_page = None;
        for _ in 0..3 {
            let mut params = vec![
                (
                    "state",
                    crate::issues::normalize_query_state(&query.state).into(),
                ),
                ("sort", "updated".into()),
                ("direction", "desc".into()),
                ("per_page", "30".into()),
                ("page", current_page.to_string()),
            ];
            if !query.label.trim().is_empty() {
                params.push(("labels", query.label.trim().to_owned()));
            }
            let assignee = query.assignee.trim();
            if assignee == "__none__" {
                params.push(("assignee", "none".into()));
            } else if !assignee.is_empty() {
                params.push(("assignee", assignee.to_owned()));
            }
            let response = api.request("GET", &["issues"], &params, None)?;
            next_page = next_page_from_link(response.headers.get("link").map(String::as_str));
            let parsed: Vec<ApiIssue> = decode(response)?;
            items.extend(
                parsed
                    .into_iter()
                    .filter(|item| item.pull_request.is_none())
                    .map(|item| item.into_summary_and_body().0),
            );
            if items.len() >= 20 {
                break;
            }
            match next_page {
                Some(n) if n > current_page => current_page = n,
                _ => break,
            }
        }
        Ok(crate::issues::IssuePage { items, next_page })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn github_issue_detail(
    app: tauri::AppHandle,
    target: Target,
    number: u64,
) -> Result<crate::issues::IssueDetail> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if number == 0 {
            return Err(ApiError::new("invalid_request"));
        }
        let state = app.state::<GitHub>();
        let api = RepoApi::new(&state, &target)?;
        let num = number.to_string();
        let (issue_res, comments_res) = thread::scope(|scope| {
            let issue = scope.spawn(|| {
                decode::<ApiIssue>(api.request("GET", &["issues", &num], &[], None)?)
            });
            let comments = scope.spawn(|| list_issue_comments(&api, number));
            let join = |_: Box<dyn std::any::Any + Send>| ApiError::new("internal");
            (
                issue.join().map_err(join).and_then(|r| r),
                comments.join().map_err(join).and_then(|r| r),
            )
        });
        let (issue, body) = issue_res?.into_summary_and_body();
        let comments = comments_res?;
        Ok(crate::issues::IssueDetail {
            issue,
            body,
            comments,
        })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_issues_exclude_pull_requests_and_normalize_fields() {
        let raw = serde_json::json!([
            {
                "number": 42,
                "title": "Add issues view",
                "state": "open",
                "body": "Details here",
                "user": { "login": "alice", "avatar_url": "https://avatars.githubusercontent.com/u/1" },
                "assignees": [{ "login": "bob" }],
                "labels": [{ "name": "enhancement", "color": "0a84ff", "description": "New feature" }],
                "milestone": { "title": "v0.11.0" },
                "comments": 3,
                "created_at": "2026-12-20T10:00:00Z",
                "updated_at": "2026-12-21T12:00:00Z",
                "html_url": "https://github.com/gitilla/gitilla/issues/42"
            },
            {
                "number": 43,
                "title": "PR disguised as issue",
                "state": "open",
                "created_at": "2026-12-20T11:00:00Z",
                "html_url": "https://github.com/gitilla/gitilla/pull/43",
                "pull_request": { "url": "https://api.github.com/repos/gitilla/gitilla/pulls/43" }
            }
        ]);
        let parsed: Vec<ApiIssue> = serde_json::from_value(raw).unwrap();
        let issues: Vec<_> = parsed
            .into_iter()
            .filter(|item| item.pull_request.is_none())
            .map(|item| item.into_summary_and_body().0)
            .collect();
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].number, 42);
        assert_eq!(issues[0].labels[0].color.as_deref(), Some("#0a84ff"));
        assert_eq!(issues[0].milestone.as_deref(), Some("v0.11.0"));
        assert_eq!(issues[0].assignees[0].username, "bob");

        let q = build_github_issue_search_query(
            "gitilla",
            "gitilla",
            &crate::issues::IssueQuery {
                state: "open".into(),
                search: "crash".into(),
                label: "bug".into(),
                assignee: "__none__".into(),
                page: 1,
            },
        );
        assert_eq!(
            q,
            "repo:gitilla/gitilla is:issue is:open label:\"bug\" no:assignee crash"
        );
    }

    #[test]
    fn instance_and_api_base_urls_validate_strictly() {
        let gh = instance_url("https://github.com").unwrap();
        assert_eq!(gh.as_str(), "https://github.com/");
        assert_eq!(api_base_url(&gh).as_str(), "https://api.github.com/");

        let ghes = instance_url("https://github.acme.internal/").unwrap();
        assert_eq!(
            api_base_url(&ghes).as_str(),
            "https://github.acme.internal/api/v3"
        );
        assert_eq!(
            endpoint(&ghes, &["repos", "org", "app", "actions", "runs"]).as_str(),
            "https://github.acme.internal/api/v3/repos/org/app/actions/runs"
        );

        for bad in [
            "http://github.com",
            "https://user:pass@github.com",
            "https://github.com/?x=1",
            "https://github.com/#frag",
        ] {
            assert!(instance_url(bad).is_err(), "{bad} should be rejected");
        }
    }

    #[test]
    fn remote_parser_accepts_owner_repo_only() {
        assert_eq!(
            parse_remote("https://github.com/gitilla/gitilla.git"),
            Some(("github.com".into(), "gitilla/gitilla".into()))
        );
        assert_eq!(
            parse_remote("git@github.com:gitilla/gitilla.git"),
            Some(("github.com".into(), "gitilla/gitilla".into()))
        );
        assert_eq!(
            parse_remote("ssh://git@github.acme.io/team/app"),
            Some(("github.acme.io".into(), "team/app".into()))
        );
        // GitLab nested subgroups are not valid GitHub owner/repo pairs.
        assert_eq!(
            parse_remote("https://gitlab.com/group/subgroup/project.git"),
            None
        );
    }

    #[test]
    fn pull_request_keeps_branch_names_when_fork_is_deleted() {
        let pull: PullRequest = serde_json::from_value(serde_json::json!({
            "number": 18, "title": "Bisect", "user": null,
            "head": { "ref": "feat/bisect", "sha": "abc", "repo": null },
            "base": { "ref": "main", "sha": "def", "repo": { "id": 1 } }
        })).unwrap();
        let row = serde_json::to_value(pull).unwrap();
        assert_eq!(row["head"]["ref"], "feat/bisect");
        assert_eq!(row["base"]["repo"]["id"], 1);
    }

    #[test]
    fn parses_next_page_from_github_link_header() {
        let link = r#"<https://api.github.com/repos/a/b/actions/runs?per_page=30&page=3>; rel="next", <https://api.github.com/repos/a/b/actions/runs?per_page=30&page=9>; rel="last""#;
        assert_eq!(next_page_from_link(Some(link)), Some(3));
        assert_eq!(
            next_page_from_link(Some(
                r#"<https://api.github.com/repos/a/b/actions/runs?page=1>; rel="prev""#
            )),
            None
        );
    }

    #[test]
    fn builds_topological_stages_from_workflow_needs() {
        let yaml = r#"
name: Build
on: [push]
jobs:
  lint:
    runs-on: ubuntu-latest
  test:
    name: Build & Test (${{ matrix.os }})
    needs: lint
    runs-on: ${{ matrix.os }}
  package:
    needs:
      - test
    runs-on: ubuntu-latest
"#;
        let job = |id: u64, name: &str| ApiJob {
            id,
            name: name.into(),
            status: "completed".into(),
            conclusion: Some("success".into()),
            html_url: None,
            started_at: None,
            completed_at: None,
            runner_name: None,
            steps: vec![],
        };
        let (jobs, stages) = assign_stages(
            vec![
                job(1, "lint"),
                job(2, "Build & Test (macos-latest)"),
                job(3, "Build & Test (windows-latest)"),
                job(4, "package"),
            ],
            Some(yaml),
        );
        assert_eq!(stages, vec!["lint", "test", "package"]);
        assert_eq!(jobs[0].stage, "lint");
        assert_eq!(jobs[1].stage, "test");
        assert_eq!(jobs[2].stage, "test");
        assert_eq!(jobs[3].stage, "package");
    }

    #[test]
    fn single_level_matrix_workflow_stays_in_one_stage() {
        let yaml = r#"
name: CI
on:
  push:
    branches: [main]
jobs:
  verify:
    name: Build & Test (${{ matrix.os }})
    runs-on: ${{ matrix.os }}
"#;
        let job = |id: u64, name: &str| ApiJob {
            id,
            name: name.into(),
            status: "completed".into(),
            conclusion: Some("success".into()),
            html_url: None,
            started_at: None,
            completed_at: None,
            runner_name: None,
            steps: vec![],
        };
        let (jobs, stages) = assign_stages(
            vec![
                job(1, "Build & Test (macos-latest)"),
                job(2, "Build & Test (windows-latest)"),
            ],
            Some(yaml),
        );
        assert_eq!(stages, vec!["Jobs"]);
        assert_eq!(jobs.len(), 2);
    }

    #[test]
    fn parses_workflow_dispatch_and_typed_inputs() {
        let release_yaml = r#"
name: Release
on:
  push:
    tags:
      - "v*"
  workflow_dispatch:
jobs:
  publish:
    runs-on: ubuntu-latest
"#;
        assert_eq!(parse_workflow_dispatch(release_yaml), (true, vec![]));

        let custom_yaml = r#"
name: Deploy
on:
  workflow_dispatch:
    inputs:
      target:
        description: 'Target platform'
        required: true
        type: choice
        default: macos
        options:
          - macos
          - windows
          - linux
      dry_run:
        description: Dry run only
        type: boolean
        default: 'true'
"#;
        let (can_dispatch, inputs) = parse_workflow_dispatch(custom_yaml);
        assert!(can_dispatch);
        assert_eq!(inputs.len(), 2);
        assert_eq!(inputs[0].name, "target");
        assert_eq!(inputs[0].input_type, "choice");
        assert!(inputs[0].required);
        assert_eq!(inputs[0].default.as_deref(), Some("macos"));
        assert_eq!(inputs[0].options, vec!["macos", "windows", "linux"]);
        assert_eq!(inputs[1].name, "dry_run");
        assert_eq!(inputs[1].input_type, "boolean");
        assert_eq!(inputs[1].default.as_deref(), Some("true"));
    }

    #[test]
    fn rate_limit_403_with_zero_remaining_sets_cooldown() {
        let state = GitHub::default();
        let instance = instance_url("https://github.com").unwrap();
        let mut headers = HashMap::new();
        headers.insert("x-ratelimit-remaining".into(), "0".into());
        headers.insert("retry-after".into(), "42".into());
        let response = Response {
            status: 403,
            headers,
            body: Vec::new(),
            truncated: false,
        };
        let err = check_response(response, &state, &instance).unwrap_err();
        assert_eq!(err.code, "rate_limit");
        assert_eq!(err.retry_after, Some(42));
    }
}
