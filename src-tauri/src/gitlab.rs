use crate::repository::git;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, SystemTime},
};
use url::Url;

// Shared by all repository tabs so an instance's rate limit also pauses other tabs.
#[derive(Default)]
pub struct GitLab {
    cooldowns: Mutex<HashMap<String, SystemTime>>,
    executable: Option<PathBuf>,
    auth_errors: Mutex<HashMap<String, ApiError>>,
    // glab's token per instance, read once and kept only in memory; None when glab cannot give one.
    tokens: Mutex<HashMap<String, Option<String>>>,
    http: std::sync::OnceLock<ureq::Agent>,
    direct: bool,
}
impl GitLab {
    // Starting glab costs about 0.4 s per request, so requests go straight to GitLab with its token.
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
            .map(|tok| ("PRIVATE-TOKEN", tok));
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
    // Scheme, host and port only: never credentials or a path.
    origin: Option<String>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct User {
    pub name: String,
    pub username: String,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Project {
    id: u64,
    name: String,
    path_with_namespace: String,
    web_url: String,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Namespace {
    path: String,
}
/// A project's clone URLs, for adding it as a remote.
#[derive(Debug, Deserialize, Serialize)]
pub struct ProjectRemote {
    id: u64,
    path_with_namespace: String,
    http_url_to_repo: String,
    ssh_url_to_repo: String,
    web_url: String,
    namespace: Namespace,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct MergeRequest {
    iid: u64,
    title: String,
    source_branch: String,
    target_branch: String,
    source_project_id: u64,
    target_project_id: u64,
    author: Option<User>,
    web_url: String,
    #[serde(default)]
    draft: bool,
    updated_at: Option<String>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Pipeline {
    id: u64,
    iid: Option<u64>,
    name: Option<String>,
    status: String,
    #[serde(rename = "ref")]
    reference: String,
    sha: String,
    source: Option<String>,
    created_at: String,
    web_url: String,
    duration: Option<f64>,
    user: Option<User>,
    // Subject of the triggering commit, read from the local repository when it has that commit.
    #[serde(default, skip_deserializing)]
    title: Option<String>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Downstream {
    id: u64,
    status: String,
    web_url: String,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Job {
    id: u64,
    name: String,
    stage: String,
    status: String,
    web_url: Option<String>,
    duration: Option<f64>,
    #[serde(default)]
    allow_failure: bool,
    downstream_pipeline: Option<Downstream>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    items: Vec<T>,
    next_page: Option<u32>,
}
#[derive(Debug, Serialize)]
pub struct Detail {
    pipeline: Pipeline,
    jobs: Vec<Job>,
    triggers: Vec<Job>,
    stages: Vec<String>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Variable {
    key: String,
    value: String,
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
#[derive(Debug)]
struct Response {
    status: u16,
    headers: HashMap<String, String>,
    body: Vec<u8>,
    truncated: bool,
}

const LOG_LIMIT: usize = 2 * 1024 * 1024;
#[derive(Debug)]
struct CliOutput {
    output: std::process::Output,
    truncated: bool,
}
fn read_cli_stdout(mut reader: impl Read) -> std::io::Result<(Vec<u8>, bool)> {
    // Keep HTTP headers plus the tail of large traces without retaining the whole download.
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
#[derive(Debug, Serialize)]
pub struct JobLog {
    text: String,
    truncated: bool,
}
fn glab_executable() -> PathBuf {
    let filename = if cfg!(windows) { "glab.exe" } else { "glab" };
    let mut dirs: Vec<PathBuf> =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    if cfg!(target_os = "macos") {
        dirs.extend([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ]);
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
        ])
        .current_dir(std::env::temp_dir())
        .env("NO_COLOR", "1")
        .env("GLAB_CHECK_UPDATE", "false")
        .env_remove("GLAB_DEBUG_HTTP")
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
            "glab_missing"
        } else {
            "glab_failed"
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
    let output_reader = thread::spawn(move || read_cli_stdout(&mut stdout));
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
                return Err(ApiError::new("glab_timeout"));
            }
        }
    };
    // A failed CLI may exit before reading stdin. Its HTTP response still explains the failure.
    if let Some(writer) = input_writer {
        let _ = writer.join();
    }
    let (stdout, truncated) = output_reader
        .join()
        .map_err(|_| ApiError::new("internal"))?
        .map_err(|_| ApiError::new("glab_failed"))?;
    let stderr = error_reader
        .join()
        .map_err(|_| ApiError::new("internal"))?
        .map_err(|_| ApiError::new("glab_failed"))?;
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
    ]
    .iter()
    .any(|s| diagnostic.contains(s))
    {
        "glab_auth"
    } else if output.status.success() {
        "invalid_response"
    } else {
        "glab_failed"
    };
    // Never expose CLI diagnostics, which can contain credentials or submitted variables.
    Err(ApiError::new(code))
}
fn endpoint(instance: &Url, segments: &[&str]) -> Url {
    let mut url = instance.clone();
    url.path_segments_mut()
        .expect("HTTPS base URL")
        .pop_if_empty()
        .extend(["api", "v4"])
        .extend(segments.iter().copied());
    url
}
fn retry_seconds(value: Option<&str>, now: SystemTime) -> u64 {
    value
        .and_then(|s| {
            s.parse::<u64>().ok().or_else(|| {
                httpdate::parse_http_date(s).ok().map(|date| {
                    date.duration_since(now)
                        .unwrap_or_default()
                        .as_secs()
                        .saturating_add(1)
                })
            })
        })
        .unwrap_or(60)
        .max(1)
}
fn validation_reason(body: &[u8], submitted: Option<&serde_json::Value>) -> Option<String> {
    fn messages(value: &serde_json::Value, output: &mut Vec<String>) {
        match value {
            serde_json::Value::String(s) => output.push(s.clone()),
            serde_json::Value::Array(items) => {
                for item in items {
                    messages(item, output);
                }
            }
            serde_json::Value::Object(fields) => {
                for (key, value) in fields {
                    if !matches!(key.as_str(), "variables" | "token" | "password") {
                        messages(value, output);
                    }
                }
            }
            _ => {}
        }
    }
    let value: serde_json::Value = serde_json::from_slice(body).ok()?;
    let message = value.get("message").or_else(|| value.get("error"))?;
    let mut lines = Vec::new();
    messages(message, &mut lines);
    let mut reason = lines.join("\n");
    if let Some(variables) = submitted
        .and_then(|b| b.get("variables"))
        .and_then(|v| v.as_array())
    {
        let mut values: Vec<_> = variables
            .iter()
            .filter_map(|v| v.get("value").and_then(|s| s.as_str()))
            .filter(|s| !s.is_empty())
            .collect();
        values.sort_by_key(|s| std::cmp::Reverse(s.len()));
        for value in values {
            reason = reason.replace(value, "[redacted]");
        }
    }
    // Structured API validation only; no stderr, header values or arbitrary response fields.
    let reason: String = reason
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .take(2000)
        .collect();
    (!reason.is_empty()).then_some(reason)
}
fn check_response(
    response: Response,
    state: &GitLab,
    instance: &Url,
    submitted: Option<&serde_json::Value>,
) -> Result<Response> {
    if (200..300).contains(&response.status) {
        return Ok(response);
    }
    let code = match response.status {
        401 => "unauthorized",
        403 => "forbidden",
        404 => "not_found",
        409 => "conflict",
        400 | 422 => "invalid_request",
        429 => "rate_limit",
        300..=399 => "redirect",
        _ => "server",
    };
    let mut error = ApiError::new(code);
    if code == "rate_limit" {
        let now = SystemTime::now();
        let seconds = retry_seconds(response.headers.get("retry-after").map(String::as_str), now);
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
    if code == "invalid_request" {
        error.reason = validation_reason(&response.body, submitted);
        if error.reason.as_deref().is_some_and(filtered_by_rules) {
            error.code = "workflow_rules".into();
        }
    }
    Err(error)
}
// GitLab answers 400 when workflow:rules (or every job's rules) exclude the API source.
fn filtered_by_rules(reason: &str) -> bool {
    let reason = reason.to_lowercase();
    reason.contains("workflow")
        || reason.contains("filtered out")
        || reason.contains("rules configuration prevented")
}
fn request(
    state: &GitLab,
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
fn token(state: &GitLab, instance: &Url) -> Result<Option<String>> {
    let mut tokens = state.tokens.lock().map_err(|_| ApiError::new("internal"))?;
    if let Some(token) = tokens.get(instance.as_str()) {
        return Ok(token.clone());
    }
    let token = read_glab_token(state, instance);
    tokens.insert(instance.to_string(), token.clone());
    Ok(token)
}
fn read_glab_token(state: &GitLab, instance: &Url) -> Option<String> {
    let executable = state.executable.clone().unwrap_or_else(glab_executable);
    let host = instance.host_str()?;
    let run = |args: &[&str]| {
        let mut command = Command::new(&executable);
        crate::repository::hide_console_window(&mut command);
        command
            .args(args)
            .current_dir(std::env::temp_dir())
            .env("NO_COLOR", "1")
            .env("GLAB_CHECK_UPDATE", "false");
        run_cli(&mut command, None, Duration::from_secs(30))
            .ok()
            .map(|captured| captured.output)
    };
    if let Some(output) = run(&["config", "get", "token", "--host", host]) {
        let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        if output.status.success() && valid_token(&token) {
            return Some(token);
        }
    }
    // Tokens kept in the system keychain are only printed by `auth status`.
    let output = run(&["auth", "status", "--hostname", host, "--show-token"])?;
    status_token(&format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    ))
}
fn status_token(text: &str) -> Option<String> {
    text.lines()
        .filter_map(|line| line.split_once("Token:"))
        .filter_map(|(_, rest)| rest.split_whitespace().next())
        .find(|token| valid_token(token))
        .map(str::to_owned)
}
fn valid_token(token: &str) -> bool {
    token.len() >= 8
        && token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}
fn direct_request(
    state: &GitLab,
    token: &str,
    method: &str,
    url: &Url,
    body: Option<&serde_json::Value>,
) -> Result<Response> {
    let agent = state.http.get_or_init(|| {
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
    });
    let authorization = format!("Bearer {token}");
    let response = match (method, body) {
        ("GET", None) => agent
            .get(url.as_str())
            .header("Authorization", &authorization)
            .call(),
        ("POST", Some(body)) => agent
            .post(url.as_str())
            .header("Authorization", &authorization)
            .header("Content-Type", "application/json")
            .send(&serde_json::to_vec(body).map_err(|_| ApiError::new("invalid_request"))?[..]),
        ("POST", None) => agent
            .post(url.as_str())
            .header("Authorization", &authorization)
            .send_empty(),
        _ => return Err(ApiError::new("invalid_request")),
    };
    // Transport errors may carry request details; only the code leaves this function.
    let mut response = response.map_err(|_| ApiError::new("network"))?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(key, value)| {
            Some((key.as_str().to_ascii_lowercase(), value.to_str().ok()?.to_owned()))
        })
        .collect();
    let (body, truncated) = read_cli_stdout(response.body_mut().as_reader())
        .map_err(|_| ApiError::new("network"))?;
    Ok(Response {
        status,
        headers,
        body,
        truncated,
    })
}
fn send(
    state: &GitLab,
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
        let executable = state.executable.clone().unwrap_or_else(glab_executable);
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
            // Expired or revoked (OAuth tokens rotate): glab refreshes it, so read it again next time.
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
    let result = response.and_then(|response| check_response(response, state, instance, body));
    if let Err(error) = &result {
        if matches!(
            error.code.as_str(),
            "glab_missing" | "glab_auth" | "glab_timeout" | "unauthorized"
        ) {
            // A denied CLI keychain request must never be repeated by background polling.
            state
                .auth_errors
                .lock()
                .map_err(|_| ApiError::new("internal"))?
                .insert(instance.to_string(), error.clone());
        }
    }
    result
}
fn decode<T: DeserializeOwned>(response: Response) -> Result<T> {
    if response.truncated {
        return Err(ApiError::new("invalid_response"));
    }
    serde_json::from_slice(&response.body).map_err(|_| ApiError::new("invalid_response"))
}
struct ProjectApi<'a> {
    state: &'a GitLab,
    instance: Url,
    project: String,
}
impl<'a> ProjectApi<'a> {
    fn new(state: &'a GitLab, target: &Target) -> Result<Self> {
        let instance = instance_url(&target.instance)?;
        let remote = read_remotes(&target.path)?
            .into_iter()
            .find(|r| r.name == target.remote)
            .ok_or_else(|| ApiError::new("remote_missing"))?;
        let project = project_for_instance(&remote, &instance)?;
        Ok(Self {
            state,
            instance,
            project,
        })
    }
    fn request(
        &self,
        method: &str,
        tail: &[&str],
        query: &[(&str, String)],
        body: Option<&serde_json::Value>,
    ) -> Result<Response> {
        let mut segments = vec!["projects", self.project.as_str()];
        segments.extend_from_slice(tail);
        request(self.state, &self.instance, method, &segments, query, body)
    }
    fn send(&self, method: &str, url: &Url, body: &serde_json::Value) -> Result<Response> {
        send(self.state, &self.instance, method, url, Some(body))
    }
}
fn project_for_instance(remote: &Remote, instance: &Url) -> Result<String> {
    let mut project = remote.project.as_str();
    // A GitLab installation can live below a URL prefix; SSH paths need not contain it.
    let prefix = instance.path().trim_matches('/');
    if remote.origin.is_some() && !prefix.is_empty() {
        project = project
            .strip_prefix(&format!("{prefix}/"))
            .ok_or_else(|| ApiError::new("invalid_remote"))?;
    }
    if !valid_project(project) {
        return Err(ApiError::new("invalid_remote"));
    }
    Ok(project.to_owned())
}
fn valid_project(project: &str) -> bool {
    project.contains('/')
        && project.split('/').all(|s| {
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
    valid_project(&project).then_some((host, project))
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
    let mut seen = std::collections::HashSet::new();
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
fn page<T: DeserializeOwned>(response: Response) -> Result<Page<T>> {
    let next_page = response
        .headers
        .get("x-next-page")
        .and_then(|s| s.parse().ok());
    Ok(Page {
        items: decode(response)?,
        next_page,
    })
}
fn all_jobs(api: &ProjectApi, pipeline: &str, kind: &str, include_retried: bool) -> Result<Vec<Job>> {
    let mut jobs = Vec::new();
    let mut current = 1;
    loop {
        let mut query = vec![("per_page", "100".into()), ("page", current.to_string())];
        if include_retried {
            query.push(("include_retried", "true".into()));
        }
        let result: Page<Job> = page(api.request("GET", &["pipelines", pipeline, kind], &query, None)?)?;
        jobs.extend(result.items);
        match result.next_page {
            Some(next) if next > current => current = next,
            _ => return Ok(jobs),
        }
    }
}

#[tauri::command]
pub async fn gitlab_connection(app: tauri::AppHandle, instance: String) -> Result<User> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        let instance = instance_url(&instance)?;
        state
            .auth_errors
            .lock()
            .map_err(|_| ApiError::new("internal"))?
            .remove(instance.as_str());
        // A new glab login may have replaced the token.
        state
            .tokens
            .lock()
            .map_err(|_| ApiError::new("internal"))?
            .remove(instance.as_str());
        decode(request(&state, &instance, "GET", &["user"], &[], None)?)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}
#[tauri::command]
pub async fn gitlab_remotes(path: String, instances: Vec<String>) -> Result<Vec<Remote>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut remotes = read_remotes(&path)?;
        let mut instances: Vec<Url> = instances
            .iter()
            .map(|s| instance_url(s))
            .collect::<Result<_>>()?;
        if !instances
            .iter()
            .any(|u| u.as_str() == "https://gitlab.com/")
        {
            instances.push(instance_url("https://gitlab.com")?);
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
#[tauri::command]
pub async fn gitlab_project(app: tauri::AppHandle, target: Target) -> Result<Project> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        decode(ProjectApi::new(&state, &target)?.request("GET", &[], &[], None)?)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}
fn open_merge_requests(api: &ProjectApi) -> Result<Vec<MergeRequest>> {
    let query = [
        ("state", "opened".to_owned()),
        ("per_page", "50".into()),
        ("order_by", "updated_at".into()),
        ("sort", "desc".into()),
    ];
    decode(api.request("GET", &["merge_requests"], &query, None)?)
}
fn project_by_id(api: &ProjectApi, project_id: u64) -> Result<ProjectRemote> {
    let id = project_id.to_string();
    decode(request(api.state, &api.instance, "GET", &["projects", &id], &[], None)?)
}
/// Forks the project into the user's namespace. A fork that already exists there is returned instead.
fn fork_project(api: &ProjectApi) -> Result<ProjectRemote> {
    match api.request("POST", &["fork"], &[], Some(&serde_json::json!({}))) {
        Ok(response) => decode(response),
        Err(error) if error.code == "conflict" || error.code == "invalid_request" => {
            let query = [("owned", "true".to_owned()), ("per_page", "100".into())];
            let forks: Vec<ProjectRemote> = decode(api.request("GET", &["forks"], &query, None)?)?;
            forks.into_iter().next().ok_or(error)
        }
        Err(error) => Err(error),
    }
}
#[tauri::command]
pub async fn gitlab_merge_requests(app: tauri::AppHandle, target: Target) -> Result<Vec<MergeRequest>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        open_merge_requests(&ProjectApi::new(&state, &target)?)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}
#[tauri::command]
pub async fn gitlab_project_remote(app: tauri::AppHandle, target: Target, project_id: u64) -> Result<ProjectRemote> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        project_by_id(&ProjectApi::new(&state, &target)?, project_id)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}
#[tauri::command]
pub async fn gitlab_fork(app: tauri::AppHandle, target: Target) -> Result<ProjectRemote> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        fork_project(&ProjectApi::new(&state, &target)?)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineDiscovery {
    username: String,
    created_after: String,
}

fn list_pipelines(
    api: &ProjectApi,
    page_number: u32,
    reference: String,
    status: String,
    discovery: Option<PipelineDiscovery>,
) -> Result<Page<Pipeline>> {
    if page_number == 0 {
        return Err(ApiError::new("invalid_request"));
    }
    let mut query = vec![
        ("per_page", "30".into()),
        ("page", page_number.to_string()),
        ("order_by", "id".into()),
        ("sort", "desc".into()),
    ];
    if !reference.is_empty() {
        query.push(("ref", reference));
    }
    if !status.is_empty() {
        query.push(("status", status));
    }
    if let Some(filter) = discovery {
        if filter.username.trim().is_empty() || filter.created_after.is_empty() {
            return Err(ApiError::new("invalid_request"));
        }
        query.push(("username", filter.username));
        query.push(("created_after", filter.created_after));
    }
    page(api.request("GET", &["pipelines"], &query, None)?)
}
fn pipeline_detail(api: &ProjectApi, pipeline_id: u64) -> Result<Detail> {
    let id = pipeline_id.to_string();
    // Each request starts a glab process; running the three together costs one round trip, not three.
    let (pipeline, jobs, triggers) = thread::scope(|scope| {
        let pipeline = scope.spawn(|| decode(api.request("GET", &["pipelines", &id], &[], None)?));
        let jobs = scope.spawn(|| all_jobs(api, &id, "jobs", true));
        let triggers = match all_jobs(api, &id, "trigger_jobs", false) {
            Err(e) if e.code == "not_found" => all_jobs(api, &id, "bridges", false),
            result => result,
        };
        let join = |_: Box<dyn std::any::Any + Send>| ApiError::new("internal");
        (
            pipeline.join().map_err(join).and_then(|r| r),
            jobs.join().map_err(join).and_then(|r| r),
            triggers,
        )
    });
    let (pipeline, jobs, triggers) = (pipeline?, jobs?, triggers?);
    let stages = stage_order(jobs.iter().chain(&triggers));
    Ok(Detail {
        pipeline,
        jobs: latest_attempts(jobs),
        triggers,
        stages,
    })
}
// The REST API has no stage index, but GitLab creates a pipeline's jobs stage by stage, so the
// lowest job id of each stage (retried attempts included) follows the .gitlab-ci.yml order.
fn stage_order<'a>(jobs: impl Iterator<Item = &'a Job>) -> Vec<String> {
    let mut first: Vec<(u64, &str)> = Vec::new();
    for job in jobs {
        match first.iter_mut().find(|(_, stage)| *stage == job.stage) {
            Some(entry) => entry.0 = entry.0.min(job.id),
            None => first.push((job.id, &job.stage)),
        }
    }
    first.sort_by_key(|(id, _)| *id);
    first.into_iter().map(|(_, stage)| stage.to_owned()).collect()
}
// include_retried also returns superseded attempts; keep only the newest attempt of each job.
fn latest_attempts(mut jobs: Vec<Job>) -> Vec<Job> {
    jobs.sort_by(|a, b| b.id.cmp(&a.id));
    let mut seen = std::collections::HashSet::new();
    jobs.retain(|job| seen.insert((job.stage.clone(), job.name.clone())));
    jobs
}
fn pipeline_action(
    api: &ProjectApi,
    action: String,
    pipeline_id: Option<u64>,
    reference: Option<String>,
    variables: Vec<Variable>,
) -> Result<Pipeline> {
    let creating = action == "create";
    let (tail, body);
    if creating {
        let reference = reference
            .filter(|r| !r.trim().is_empty() && !r.chars().any(char::is_control))
            .ok_or_else(|| ApiError::new("invalid_request"))?;
        let mut keys = std::collections::HashSet::new();
        if variables.iter().any(|v| {
            v.key.is_empty()
                || !v
                    .key
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_')
                || !keys.insert(&v.key)
        }) {
            return Err(ApiError::new("invalid_variables"));
        }
        tail = vec!["pipeline".to_string()];
        let mut payload = serde_json::json!({ "ref": reference });
        if !variables.is_empty() {
            payload["variables"] = serde_json::json!(variables);
        }
        body = Some(payload);
    } else if matches!(action.as_str(), "cancel" | "retry") {
        tail = vec![
            "pipelines".into(),
            pipeline_id
                .filter(|id| *id > 0)
                .ok_or_else(|| ApiError::new("invalid_request"))?
                .to_string(),
            action,
        ];
        body = None;
    } else {
        return Err(ApiError::new("invalid_request"));
    }
    if creating {
        let reference = body.as_ref().and_then(|b| b["ref"].as_str()).unwrap_or_default();
        if let Some(pipeline) = create_as_web(api, reference, &variables)? {
            return Ok(pipeline);
        }
    }
    let tail: Vec<_> = tail.iter().map(String::as_str).collect();
    decode(api.request("POST", &tail, &[], body.as_ref())?)
}
// The pipelines API has no commit message; one local `git log` names every commit already fetched.
fn add_commit_titles(path: &Path, pipelines: &mut [Pipeline]) {
    let mut args = vec!["log", "--no-walk=unsorted", "--ignore-missing", "--format=%H%x00%s"];
    args.extend(
        pipelines
            .iter()
            .map(|p| p.sha.as_str())
            .filter(|sha| sha.len() == 40 && sha.bytes().all(|c| c.is_ascii_hexdigit())),
    );
    if args.len() == 4 {
        return;
    }
    let Ok(output) = git(path, &args) else { return };
    if !output.status.success() {
        return;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let titles: HashMap<&str, &str> = text.lines().filter_map(|line| line.split_once('\0')).collect();
    for pipeline in pipelines {
        pipeline.title = titles.get(pipeline.sha.as_str()).map(|title| title.to_string());
    }
}
// play starts a manual or delayed job; retry answers with the new attempt, a different job.
fn job_action(api: &ProjectApi, action: String, job_id: u64) -> Result<Job> {
    if job_id == 0 || !matches!(action.as_str(), "play" | "cancel" | "retry") {
        return Err(ApiError::new("invalid_request"));
    }
    decode(api.request("POST", &["jobs", &job_id.to_string(), &action], &[], None)?)
}
// The website's Run pipeline form sends this operation name, and GitLab records those pipelines
// with the `web` source, so CI rules written for the website accept Gitilla too. Ok(None) means
// the instance has no such mutation and nothing was created: the caller uses REST (`api` source).
const WEB_CREATE: &str = "mutation internalPipelineCreate($input: PipelineCreateInput!) { pipelineCreate(input: $input) { pipeline { id } errors } }";
fn create_as_web(
    api: &ProjectApi,
    reference: &str,
    variables: &[Variable],
) -> Result<Option<Pipeline>> {
    let body = serde_json::json!({
        "operationName": "internalPipelineCreate",
        "query": WEB_CREATE,
        "variables": { "input": { "projectPath": api.project, "ref": reference, "variables": variables } },
    });
    let mut url = api.instance.clone();
    url.path_segments_mut()
        .expect("HTTPS base URL")
        .pop_if_empty()
        .extend(["api", "graphql"]);
    let response = match api.send("POST", &url, &body) {
        Err(error) if error.code == "not_found" => return Ok(None),
        response => response?,
    };
    let value: serde_json::Value = decode(response)?;
    let result = &value["data"]["pipelineCreate"];
    if result.is_null() {
        return if value.get("errors").is_some() {
            Ok(None)
        } else {
            Err(ApiError::new("invalid_response"))
        };
    }
    if let Some(errors) = result["errors"].as_array().filter(|e| !e.is_empty()) {
        let message = serde_json::to_vec(&serde_json::json!({ "message": errors }))
            .map_err(|_| ApiError::new("internal"))?;
        let mut error = ApiError::new("invalid_request");
        error.reason = validation_reason(&message, Some(&body["variables"]["input"]));
        if error.reason.as_deref().is_some_and(filtered_by_rules) {
            error.code = "workflow_rules".into();
        }
        return Err(error);
    }
    let id = result["pipeline"]["id"]
        .as_str()
        .and_then(|gid| gid.rsplit('/').next())
        .and_then(|id| id.parse::<u64>().ok())
        .ok_or_else(|| ApiError::new("invalid_response"))?;
    decode(api.request("GET", &["pipelines", &id.to_string()], &[], None)?).map(Some)
}
// shortcut: open traces are downloaded again on refresh; use incremental reads for large running-job logs.
fn job_log(api: &ProjectApi, job_id: u64) -> Result<JobLog> {
    if job_id == 0 {
        return Err(ApiError::new("invalid_request"));
    }
    let response = api
        .request("GET", &["jobs", &job_id.to_string(), "trace"], &[], None)
        .map_err(|error| {
            if error.code == "not_found" {
                ApiError::new("log_unavailable")
            } else {
                error
            }
        })?;
    let start = response.body.len().saturating_sub(LOG_LIMIT);
    Ok(JobLog {
        text: String::from_utf8_lossy(&response.body[start..]).into_owned(),
        truncated: response.truncated || start > 0,
    })
}
#[tauri::command]
pub async fn gitlab_job_log(app: tauri::AppHandle, target: Target, job_id: u64) -> Result<JobLog> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        job_log(&ProjectApi::new(&state, &target)?, job_id)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}
#[tauri::command]
pub async fn gitlab_pipelines(
    app: tauri::AppHandle,
    target: Target,
    page_number: u32,
    reference: String,
    status: String,
    discovery: Option<PipelineDiscovery>,
) -> Result<Page<Pipeline>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        let mut page = list_pipelines(
            &ProjectApi::new(&state, &target)?,
            page_number,
            reference,
            status,
            discovery,
        )?;
        add_commit_titles(Path::new(&target.path), &mut page.items);
        Ok(page)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}
#[tauri::command]
pub async fn gitlab_pipeline_detail(
    app: tauri::AppHandle,
    target: Target,
    pipeline_id: u64,
) -> Result<Detail> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        pipeline_detail(&ProjectApi::new(&state, &target)?, pipeline_id)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}
#[tauri::command]
pub async fn gitlab_pipeline_action(
    app: tauri::AppHandle,
    target: Target,
    action: String,
    pipeline_id: Option<u64>,
    reference: Option<String>,
    variables: Vec<Variable>,
) -> Result<Pipeline> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        pipeline_action(
            &ProjectApi::new(&state, &target)?,
            action,
            pipeline_id,
            reference,
            variables,
        )
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}
#[tauri::command]
pub async fn gitlab_job_action(
    app: tauri::AppHandle,
    target: Target,
    action: String,
    job_id: u64,
) -> Result<Job> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        job_action(&ProjectApi::new(&state, &target)?, action, job_id)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[derive(Debug, Deserialize)]
struct ApiGitLabIssueUser {
    username: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    avatar_url: Option<String>,
}

impl From<ApiGitLabIssueUser> for crate::issues::IssueUser {
    fn from(user: ApiGitLabIssueUser) -> Self {
        Self {
            username: user.username,
            name: crate::issues::non_empty(user.name),
            avatar_url: crate::issues::non_empty(user.avatar_url),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum ApiGitLabLabel {
    Detailed {
        name: String,
        #[serde(default)]
        color: Option<String>,
        #[serde(default)]
        description: Option<String>,
    },
    Name(String),
}

impl From<ApiGitLabLabel> for crate::issues::IssueLabel {
    fn from(label: ApiGitLabLabel) -> Self {
        match label {
            ApiGitLabLabel::Detailed {
                name,
                color,
                description,
            } => Self {
                name,
                color: crate::issues::normalize_hex_color(color.as_deref()),
                description: crate::issues::non_empty(description),
            },
            ApiGitLabLabel::Name(name) => Self {
                name,
                color: None,
                description: None,
            },
        }
    }
}

#[derive(Debug, Deserialize)]
struct ApiGitLabMilestone {
    title: String,
}

#[derive(Debug, Deserialize)]
struct ApiGitLabIssue {
    iid: u64,
    title: String,
    state: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    author: Option<ApiGitLabIssueUser>,
    #[serde(default)]
    assignee: Option<ApiGitLabIssueUser>,
    #[serde(default)]
    assignees: Option<Vec<ApiGitLabIssueUser>>,
    #[serde(default)]
    labels: Option<Vec<ApiGitLabLabel>>,
    #[serde(default)]
    milestone: Option<ApiGitLabMilestone>,
    #[serde(default)]
    user_notes_count: u64,
    created_at: String,
    #[serde(default)]
    updated_at: Option<String>,
    web_url: String,
}

impl ApiGitLabIssue {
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
        let body = self.description.unwrap_or_default();
        let summary = crate::issues::IssueSummary {
            number: self.iid,
            title: self.title,
            state: crate::issues::normalize_state(&self.state),
            state_reason: None,
            author: self.author.map(Into::into),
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
            comments_count: self.user_notes_count,
            created_at: self.created_at,
            updated_at: crate::issues::non_empty(self.updated_at),
            web_url: self.web_url,
        };
        (summary, body)
    }
}

#[derive(Debug, Deserialize)]
struct ApiGitLabNote {
    id: u64,
    #[serde(default)]
    author: Option<ApiGitLabIssueUser>,
    #[serde(default)]
    body: Option<String>,
    created_at: String,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    system: bool,
}

impl From<ApiGitLabNote> for crate::issues::IssueComment {
    fn from(note: ApiGitLabNote) -> Self {
        Self {
            id: note.id,
            author: note.author.map(Into::into),
            author_association: None,
            body: note.body.unwrap_or_default(),
            created_at: note.created_at,
            updated_at: crate::issues::non_empty(note.updated_at),
            web_url: None,
        }
    }
}

fn list_gitlab_issue_notes(
    api: &ProjectApi,
    iid: u64,
) -> Result<Vec<crate::issues::IssueComment>> {
    let iid_str = iid.to_string();
    let mut comments = Vec::new();
    let mut page_num = 1u32;
    loop {
        let query = vec![
            ("per_page", "50".into()),
            ("page", page_num.to_string()),
            ("sort", "asc".into()),
            ("order_by", "created_at".into()),
        ];
        let response = api.request("GET", &["issues", &iid_str, "notes"], &query, None)?;
        let next = response
            .headers
            .get("x-next-page")
            .and_then(|v| v.trim().parse::<u32>().ok())
            .filter(|n| *n > page_num);
        let notes: Vec<ApiGitLabNote> = decode(response)?;
        comments.extend(notes.into_iter().filter(|n| !n.system).map(Into::into));
        match next {
            Some(n) if n <= 6 => page_num = n,
            _ => return Ok(comments),
        }
    }
}

#[tauri::command]
pub async fn gitlab_issues(
    app: tauri::AppHandle,
    target: Target,
    query: crate::issues::IssueQuery,
) -> Result<crate::issues::IssuePage> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<GitLab>();
        let api = ProjectApi::new(&state, &target)?;
        let page_num = query.page.max(1);
        let gl_state = match crate::issues::normalize_query_state(&query.state) {
            "open" => "opened",
            other => other,
        };
        let mut params = vec![
            ("state", gl_state.into()),
            ("with_labels_details", "true".into()),
            ("order_by", "updated_at".into()),
            ("sort", "desc".into()),
            ("per_page", "30".into()),
            ("page", page_num.to_string()),
        ];
        if !query.search.trim().is_empty() {
            params.push(("search", query.search.trim().to_owned()));
        }
        if !query.label.trim().is_empty() {
            params.push(("labels", query.label.trim().to_owned()));
        }
        let assignee = query.assignee.trim();
        if assignee == "__none__" {
            params.push(("assignee_id", "None".into()));
        } else if !assignee.is_empty() {
            params.push(("assignee_username", assignee.to_owned()));
        }
        let response = api.request("GET", &["issues"], &params, None)?;
        let next_page = response
            .headers
            .get("x-next-page")
            .and_then(|v| v.trim().parse::<u32>().ok())
            .filter(|n| *n > 0);
        let parsed: Vec<ApiGitLabIssue> = decode(response)?;
        let items = parsed
            .into_iter()
            .map(|item| item.into_summary_and_body().0)
            .collect();
        Ok(crate::issues::IssuePage { items, next_page })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn gitlab_issue_detail(
    app: tauri::AppHandle,
    target: Target,
    number: u64,
) -> Result<crate::issues::IssueDetail> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if number == 0 {
            return Err(ApiError::new("invalid_request"));
        }
        let state = app.state::<GitLab>();
        let api = ProjectApi::new(&state, &target)?;
        let iid = number.to_string();
        let (issue_res, comments_res) = thread::scope(|scope| {
            let issue = scope.spawn(|| {
                let query = vec![("with_labels_details", "true".into())];
                decode::<ApiGitLabIssue>(api.request("GET", &["issues", &iid], &query, None)?)
            });
            let comments = scope.spawn(|| list_gitlab_issue_notes(&api, number));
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
    fn gitlab_issues_and_notes_normalize_correctly() {
        let raw_issue = serde_json::json!({
            "iid": 19,
            "title": "Support issue sidebar",
            "state": "opened",
            "description": "Body markdown",
            "author": { "username": "marco", "name": "Marco" },
            "assignees": [{ "username": "elena" }],
            "labels": [
                { "name": "bug", "color": "#ff6961", "description": "Defect" },
                "ui"
            ],
            "milestone": { "title": "v1.0" },
            "user_notes_count": 2,
            "created_at": "2026-12-20T10:00:00Z",
            "updated_at": "2026-12-21T10:00:00Z",
            "web_url": "https://gitlab.example/team/project/-/issues/19"
        });
        let parsed: ApiGitLabIssue = serde_json::from_value(raw_issue).unwrap();
        let (summary, body) = parsed.into_summary_and_body();
        assert_eq!(summary.number, 19);
        assert_eq!(summary.state, "open");
        assert_eq!(body, "Body markdown");
        assert_eq!(summary.labels.len(), 2);
        assert_eq!(summary.labels[0].color.as_deref(), Some("#ff6961"));
        assert_eq!(summary.labels[1].name, "ui");

        let raw_notes = serde_json::json!([
            { "id": 1, "author": { "username": "marco" }, "body": "added ~bug label", "created_at": "2026-12-20T10:01:00Z", "system": true },
            { "id": 2, "author": { "username": "elena" }, "body": "Working on it", "created_at": "2026-12-20T10:05:00Z", "system": false }
        ]);
        let notes: Vec<ApiGitLabNote> = serde_json::from_value(raw_notes).unwrap();
        let comments: Vec<crate::issues::IssueComment> =
            notes.into_iter().filter(|n| !n.system).map(Into::into).collect();
        assert_eq!(comments.len(), 1);
        assert_eq!(comments[0].body, "Working on it");
    }

    fn pipeline() -> serde_json::Value {
        serde_json::json!({"id":42,"iid":7,"status":"running","ref":"feature/test","sha":"abcd1234","source":"push","created_at":"2026-10-19T10:00:00Z","web_url":"https://gitlab.example/team/project/-/pipelines/42"})
    }
    fn job(id: u64, stage: &str) -> serde_json::Value {
        serde_json::json!({"id":id,"name":format!("job-{id}"),"stage":stage,"status":"success","web_url":"https://gitlab.example/jobs/1","duration":2.5})
    }
    #[test]
    fn remote_paths_and_instance_isolation() {
        for raw in [
            "https://gitlab.com/team/sub/project.git",
            "git@gitlab.com:team/sub/project.git",
            "ssh://git@company-alias:2222/team/sub/project.git/",
            "git@company_alias:team/sub/project.git",
        ] {
            assert_eq!(parse_remote(raw).unwrap().1, "team/sub/project");
        }
        for raw in [
            "/tmp/repo",
            "file:///tmp/repo",
            "ext::danger",
            "git@host:../secret",
            "https://host/team/repo?token=secret",
            "git@host:team/repo%2Fsecret",
            "git@host:team//repo",
        ] {
            assert!(parse_remote(raw).is_none(), "{raw}");
        }
        assert_eq!(
            instance_url("https://GITLAB.com").unwrap().as_str(),
            "https://gitlab.com/"
        );
        for raw in [
            "http://gitlab.com",
            "https://token@gitlab.com",
            "https://gitlab.com/?token=secret",
            "https://gitlab.com/#fragment",
        ] {
            assert!(instance_url(raw).is_err());
        }
        let a = instance_url("https://gitlab.com").unwrap();
        let b = instance_url("https://gitlab.com.evil.test").unwrap();
        assert_ne!(a.as_str(), b.as_str());
        assert_eq!(
            endpoint(&a, &["projects", "team/sub/project", "pipelines"]).as_str(),
            "https://gitlab.com/api/v4/projects/team%2Fsub%2Fproject/pipelines"
        );
        let prefix = instance_url("https://company.test/gitlab").unwrap();
        let mut remote = Remote {
            name: "origin".into(),
            host: "company.test".into(),
            project: "gitlab/team/repo".into(),
            instance: None,
            origin: Some("https://company.test".into()),
        };
        assert_eq!(project_for_instance(&remote, &prefix).unwrap(), "team/repo");
        remote.origin = None;
        assert_eq!(
            project_for_instance(&remote, &prefix).unwrap(),
            "gitlab/team/repo"
        );
    }
    #[test]
    fn reads_repository_remotes_without_exposing_embedded_credentials() {
        let f = crate::test_support::Fixture::new("gitlab-remotes");
        f.run(&[
            "remote",
            "add",
            "origin",
            "https://secret@gitlab.com/team/sub/repo.git",
        ]);
        f.run(&[
            "remote",
            "add",
            "company",
            "git@company-alias:team/project.git",
        ]);
        let remotes = read_remotes(f.0.to_str().unwrap()).unwrap();
        assert_eq!(remotes.len(), 2);
        assert!(!serde_json::to_string(&remotes).unwrap().contains("secret"));
        assert!(remotes.iter().any(|r| r.host == "company-alias"));
    }
    #[test]
    fn rejects_invalid_action_and_variable_names_before_network() {
        let state = GitLab::default();
        let api = ProjectApi {
            state: &state,
            instance: instance_url("https://gitlab.example").unwrap(),
            project: "team/project".into(),
        };
        assert_eq!(
            pipeline_action(&api, "delete".into(), Some(42), None, vec![])
                .unwrap_err()
                .code,
            "invalid_request"
        );
        assert_eq!(
            pipeline_action(
                &api,
                "create".into(),
                None,
                Some("main".into()),
                vec![Variable {
                    key: "A-B".into(),
                    value: "secret".into()
                }]
            )
            .unwrap_err()
            .code,
            "invalid_variables"
        );
        assert_eq!(
            pipeline_action(
                &api,
                "create".into(),
                None,
                Some("main".into()),
                vec![
                    Variable {
                        key: "A".into(),
                        value: "1".into()
                    },
                    Variable {
                        key: "A".into(),
                        value: "2".into()
                    }
                ]
            )
            .unwrap_err()
            .code,
            "invalid_variables"
        );
    }
    #[cfg(unix)]
    fn mock_cli(responses: Vec<(u16, &str, String)>) -> (crate::test_support::Fixture, GitLab) {
        use std::{fs, os::unix::fs::PermissionsExt};
        let fixture = crate::test_support::Fixture::new("glab");
        fixture.write("count", "0");
        for (index, (status, headers, body)) in responses.into_iter().enumerate() {
            fixture.write(
                &format!("response-{}", index + 1),
                &format!("HTTP/2.0 {status} Mock\r\n{headers}\r\n{body}"),
            );
            fixture.write(
                &format!("exit-{}", index + 1),
                if status < 400 { "0" } else { "1" },
            );
        }
        fixture.write(
            "glab",
            r#"#!/bin/sh
root="${0%/*}"
n=$(cat "$root/count")
n=$((n + 1))
printf '%s' "$n" > "$root/count"
printf '%s\n' "$@" > "$root/args-$n"
cat > "$root/input-$n"
cat "$root/response-$n"
printf '%s' 'secret-cli-diagnostic' >&2
exit "$(cat "$root/exit-$n")"
"#,
        );
        let executable = fixture.0.join("glab");
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        (
            fixture,
            GitLab {
                executable: Some(executable),
                ..GitLab::default()
            },
        )
    }
    fn without_web_create() -> String {
        serde_json::json!({"errors":[{"message":"Field 'pipelineCreate' doesn't exist on type 'Mutation'"}]}).to_string()
    }
    #[cfg(unix)]
    #[test]
    fn creates_through_the_website_operation_so_gitlab_records_a_web_pipeline() {
        let created = serde_json::json!({"data":{"pipelineCreate":{"pipeline":{"id":"gid://gitlab/Ci::Pipeline/42"},"errors":[]}}});
        let (fixture, state) = mock_cli(vec![
            (200, "", created.to_string()),
            (200, "", pipeline().to_string()),
        ]);
        let result = pipeline_action(
            &api(&state),
            "create".into(),
            None,
            Some("feature/test".into()),
            vec![Variable {
                key: "ENV".into(),
                value: "secret-value".into(),
            }],
        )
        .unwrap();
        assert_eq!(result.id, 42);
        let args = std::fs::read_to_string(fixture.0.join("args-1")).unwrap();
        assert!(args.contains("https://gitlab.example/api/graphql\n"));
        assert!(args.contains("--method\nPOST"));
        assert!(!args.contains("secret-value"));
        let body: serde_json::Value =
            serde_json::from_slice(&std::fs::read(fixture.0.join("input-1")).unwrap()).unwrap();
        assert_eq!(body["operationName"], "internalPipelineCreate");
        assert!(body["query"].as_str().unwrap().starts_with("mutation internalPipelineCreate("));
        let input = &body["variables"]["input"];
        assert_eq!(input["projectPath"], "team/sub/project");
        assert_eq!(input["ref"], "feature/test");
        assert_eq!(input["variables"][0]["value"], "secret-value");
        let args = std::fs::read_to_string(fixture.0.join("args-2")).unwrap();
        assert!(args.contains("/pipelines/42\n"));
        assert!(args.contains("--method\nGET"));
        assert_eq!(std::fs::read_to_string(fixture.0.join("count")).unwrap(), "2");
    }
    #[cfg(unix)]
    #[test]
    fn web_creation_rejected_by_rules_is_not_retried_through_rest() {
        let rejected = serde_json::json!({"data":{"pipelineCreate":{"pipeline":null,"errors":["Pipeline filtered out by workflow rules; secret-value"]}}});
        let (fixture, state) = mock_cli(vec![(200, "", rejected.to_string())]);
        let error = pipeline_action(
            &api(&state),
            "create".into(),
            None,
            Some("main".into()),
            vec![Variable {
                key: "ENV".into(),
                value: "secret-value".into(),
            }],
        )
        .unwrap_err();
        assert_eq!(error.code, "workflow_rules");
        let reason = error.reason.unwrap();
        assert!(reason.contains("workflow rules"));
        assert!(!reason.contains("secret-value"));
        assert_eq!(std::fs::read_to_string(fixture.0.join("count")).unwrap(), "1");
    }
    #[test]
    fn reads_the_token_glab_prints_and_ignores_masked_values() {
        let status = "gitlab.example\n  ✓ Logged in to gitlab.example as marco\n  ✓ Token: glpat-AbC_123.xyz\n";
        assert_eq!(status_token(status).as_deref(), Some("glpat-AbC_123.xyz"));
        assert_eq!(status_token("  ✓ Token: **************"), None);
        assert_eq!(status_token("no token here"), None);
    }
    #[test]
    fn direct_requests_send_the_token_only_as_a_header_and_keep_the_response() {
        use std::io::{BufRead, BufReader};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request = String::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                request.push_str(&line);
            }
            let body = r#"[{"id":1}]"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nX-Next-Page: 2\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            request
        });
        let url = Url::parse(&format!("http://{address}/api/v4/projects/a%2Fb/pipelines?page=1")).unwrap();
        let response = direct_request(&GitLab::new(), "glpat-secret-token", "GET", &url, None).unwrap();
        let request = server.join().unwrap();
        assert!(request.starts_with("GET /api/v4/projects/a%2Fb/pipelines?page=1 "));
        assert!(request.to_ascii_lowercase().contains("authorization: bearer glpat-secret-token"));
        assert_eq!(response.status, 200);
        assert_eq!(response.headers.get("x-next-page").map(String::as_str), Some("2"));
        assert_eq!(response.body, br#"[{"id":1}]"#);
        let closed = Url::parse(&format!("http://{address}/api/v4/user")).unwrap();
        let error = direct_request(&GitLab::new(), "glpat-secret-token", "GET", &closed, None).unwrap_err();
        assert_eq!(error.code, "network");
        assert!(!serde_json::to_string(&error).unwrap().contains("secret"));
    }
    #[cfg(unix)]
    fn mock_routes(
        routes: Vec<(&str, u16, &str, String)>,
    ) -> (crate::test_support::Fixture, GitLab) {
        use std::{fs, os::unix::fs::PermissionsExt};
        let fixture = crate::test_support::Fixture::new("glab");
        for (index, (pattern, status, headers, body)) in routes.into_iter().enumerate() {
            fixture.write(&format!("pattern-{index}"), pattern);
            fixture.write(
                &format!("response-{index}"),
                &format!("HTTP/2.0 {status} Mock\r\n{headers}\r\n{body}"),
            );
            fixture.write(
                &format!("exit-{index}"),
                if status < 400 { "0" } else { "1" },
            );
        }
        fixture.write(
            "glab",
            r#"#!/bin/sh
root="${0%/*}"
args="$* "
for file in "$root"/pattern-*; do
  n="${file##*-}"
  case "$args" in *"$(cat "$file")"*) cat "$root/response-$n"; exit "$(cat "$root/exit-$n")";; esac
done
exit 2
"#,
        );
        let executable = fixture.0.join("glab");
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        (
            fixture,
            GitLab {
                executable: Some(executable),
                ..GitLab::default()
            },
        )
    }
    #[cfg(unix)]
    fn project_remote(id: u64, path: &str) -> serde_json::Value {
        serde_json::json!({"id":id,"path_with_namespace":path,"http_url_to_repo":format!("https://gitlab.example/{path}.git"),"ssh_url_to_repo":format!("git@gitlab.example:{path}.git"),"web_url":format!("https://gitlab.example/{path}"),"namespace":{"path":path.split('/').next().unwrap()}})
    }
    #[cfg(unix)]
    #[test]
    fn forks_or_finds_the_existing_fork_and_lists_open_merge_requests() {
        let (fixture, state) = mock_cli(vec![
            (201, "", project_remote(9, "me/project").to_string()),
            (409, "", serde_json::json!({"message":{"name":["has already been taken"]}}).to_string()),
            (200, "", serde_json::json!([project_remote(9, "me/project")]).to_string()),
            (200, "", serde_json::json!([{"iid":7,"title":"Add login","source_branch":"feature/login","target_branch":"main","source_project_id":9,"target_project_id":1,"author":{"name":"Me","username":"me"},"web_url":"https://gitlab.example/team/sub/project/-/merge_requests/7","draft":true}]).to_string()),
            (200, "", project_remote(9, "me/project").to_string()),
        ]);
        let api = api(&state);
        assert_eq!(fork_project(&api).unwrap().path_with_namespace, "me/project");
        let args = std::fs::read_to_string(fixture.0.join("args-1")).unwrap();
        assert!(args.contains("projects/team%2Fsub%2Fproject/fork"), "{args}");
        assert!(args.contains("--method\nPOST"), "{args}");
        let existing = fork_project(&api).unwrap();
        assert_eq!(existing.ssh_url_to_repo, "git@gitlab.example:me/project.git");
        assert!(std::fs::read_to_string(fixture.0.join("args-3")).unwrap().contains("owned=true"));
        let requests = open_merge_requests(&api).unwrap();
        assert_eq!((requests[0].iid, requests[0].source_project_id, requests[0].draft), (7, 9, true));
        assert!(std::fs::read_to_string(fixture.0.join("args-4")).unwrap().contains("state=opened"));
        assert_eq!(project_by_id(&api, 9).unwrap().namespace.path, "me");
        assert!(std::fs::read_to_string(fixture.0.join("args-5")).unwrap().contains("api/v4/projects/9"));
    }
    fn api(state: &GitLab) -> ProjectApi<'_> {
        ProjectApi {
            state,
            instance: instance_url("https://gitlab.example").unwrap(),
            project: "team/sub/project".into(),
        }
    }
    #[cfg(unix)]
    #[test]
    fn discovery_limits_pipelines_to_the_connected_account_and_time_window() {
        let (fixture, state) = mock_cli(vec![(200, "", "[]".into())]);
        let filter = PipelineDiscovery {
            username: "alice".into(),
            created_after: "2026-12-18T12:00:00Z".into(),
        };
        list_pipelines(&api(&state), 1, "".into(), "".into(), Some(filter)).unwrap();
        let args = std::fs::read_to_string(fixture.0.join("args-1")).unwrap();
        assert!(args.contains("username=alice"));
        assert!(args.contains("created_after=2026-12-18T12%3A00%3A00Z"));
    }

    #[cfg(unix)]
    #[test]
    fn cli_preserves_filters_and_pagination() {
        let (fixture, state) = mock_cli(vec![(
            200,
            "X-Next-Page: 3\r\n",
            serde_json::json!([pipeline()]).to_string(),
        )]);
        let result =
            list_pipelines(&api(&state), 2, "feature/test".into(), "running".into(), None).unwrap();
        assert_eq!(result.next_page, Some(3));
        assert_eq!(result.items[0].id, 42);
        let args = std::fs::read_to_string(fixture.0.join("args-1")).unwrap();
        assert!(
            args.contains("https://gitlab.example/api/v4/projects/team%2Fsub%2Fproject/pipelines?")
        );
        for value in [
            "per_page=30",
            "page=2",
            "ref=feature%2Ftest",
            "status=running",
            "sort=desc",
            "--hostname\ngitlab.example",
            "--method\nGET",
            "--include",
        ] {
            assert!(args.contains(value), "{value}");
        }
        assert!(!args.contains("--input"));
    }
    #[cfg(unix)]
    #[test]
    fn cli_creates_using_stdin_and_cancels_and_retries_once() {
        let (fixture, state) = mock_cli(vec![
            (200, "", without_web_create()),
            (201, "", pipeline().to_string()),
            (200, "", pipeline().to_string()),
            (200, "", pipeline().to_string()),
        ]);
        pipeline_action(
            &api(&state),
            "create".into(),
            None,
            Some("feature/test".into()),
            vec![Variable {
                key: "ENV".into(),
                value: "secret-value".into(),
            }],
        )
        .unwrap();
        for action in ["cancel", "retry"] {
            pipeline_action(&api(&state), action.into(), Some(42), None, vec![]).unwrap();
        }
        let args = std::fs::read_to_string(fixture.0.join("args-2")).unwrap();
        assert!(args.contains("/pipeline\n"));
        assert!(args.contains("--input\n-"));
        assert!(!args.contains("secret-value"));
        let body: serde_json::Value =
            serde_json::from_slice(&std::fs::read(fixture.0.join("input-2")).unwrap()).unwrap();
        assert_eq!(body["variables"][0]["value"], "secret-value");
        assert_eq!(body["ref"], "feature/test");
        for (index, action) in [(3, "cancel"), (4, "retry")] {
            let args = std::fs::read_to_string(fixture.0.join(format!("args-{index}"))).unwrap();
            assert!(args.contains(&format!("/pipelines/42/{action}\n")));
            assert!(!args.contains("secret-value"));
        }
        assert_eq!(
            std::fs::read_to_string(fixture.0.join("count")).unwrap(),
            "4"
        );
    }
    #[cfg(unix)]
    #[test]
    fn cli_details_include_paginated_jobs_and_legacy_bridges() {
        let mut trigger = job(3, "deploy");
        trigger["downstream_pipeline"] = serde_json::json!({"id":99,"status":"running","web_url":"https://gitlab.example/downstream/99"});
        // The three detail requests run concurrently, so responses are matched by URL.
        let (_fixture, state) = mock_routes(vec![
            ("/pipelines/42 ", 200, "", pipeline().to_string()),
            (
                "/jobs?per_page=100&page=1&include_retried=true ",
                200,
                "X-Next-Page: 2\r\n",
                serde_json::json!([job(1, "build")]).to_string(),
            ),
            (
                "/jobs?per_page=100&page=2&include_retried=true ",
                200,
                "",
                serde_json::json!([job(2, "test")]).to_string(),
            ),
            ("/trigger_jobs?", 404, "", "{}".into()),
            ("/bridges?", 200, "", serde_json::json!([trigger]).to_string()),
        ]);
        // Keep the fixture alive until the subprocesses finish.
        let detail = pipeline_detail(&api(&state), 42).unwrap();
        assert_eq!(detail.jobs.len(), 2);
        assert_eq!(detail.stages, ["build", "test", "deploy"]);
        assert_eq!(
            detail.triggers[0].downstream_pipeline.as_ref().unwrap().id,
            99
        );
    }
    #[test]
    fn stages_follow_creation_order_even_when_early_jobs_are_retried() {
        let mut retried = job(9, "build");
        retried["name"] = "job-1".into();
        // GitLab lists the newest jobs first.
        let jobs: Vec<Job> = serde_json::from_value(serde_json::json!([job(3, "deploy_int"), retried, job(2, "build"), job(1, "build")])).unwrap();
        assert_eq!(stage_order(jobs.iter()), ["build", "deploy_int"]);
        let latest: Vec<u64> = latest_attempts(jobs).iter().map(|job| job.id).collect();
        assert_eq!(latest, [9, 3, 2]);
    }
    #[cfg(unix)]
    #[test]
    fn cli_errors_redact_output_and_hold_rate_limits() {
        for (status, code) in [
            (401, "unauthorized"),
            (403, "forbidden"),
            (404, "not_found"),
            (409, "conflict"),
            (422, "invalid_request"),
            (500, "server"),
        ] {
            let (_fixture, state) =
                mock_cli(vec![(status, "", "secret-value secret-token".into())]);
            let error =
                pipeline_action(&api(&state), "retry".into(), Some(42), None, vec![]).unwrap_err();
            assert_eq!(error.code, code);
            assert!(!serde_json::to_string(&error).unwrap().contains("secret"));
        }
        let (fixture, state) = mock_cli(vec![(429, "Retry-After: 120\r\n", "{}".into())]);
        let error = list_pipelines(&api(&state), 1, "".into(), "".into(), None).unwrap_err();
        assert_eq!(error.retry_after, Some(120));
        assert_eq!(
            pipeline_action(&api(&state), "retry".into(), Some(42), None, vec![])
                .unwrap_err()
                .code,
            "rate_limit"
        );
        assert_eq!(
            std::fs::read_to_string(fixture.0.join("count")).unwrap(),
            "1"
        );
    }
    #[cfg(unix)]
    #[test]
    fn cli_auth_failures_do_not_prompt_again_during_polling() {
        let (fixture, state) = mock_cli(vec![
            (401, "", "{}".into()),
            (200, "", pipeline().to_string()),
        ]);
        for _ in 0..3 {
            assert_eq!(
                list_pipelines(&api(&state), 1, "".into(), "".into(), None)
                    .unwrap_err()
                    .code,
                "unauthorized"
            );
        }
        assert_eq!(
            std::fs::read_to_string(fixture.0.join("count")).unwrap(),
            "1"
        );
        state.auth_errors.lock().unwrap().clear();
        assert_eq!(
            pipeline_action(&api(&state), "retry".into(), Some(42), None, vec![])
                .unwrap()
                .id,
            42
        );
        assert_eq!(
            std::fs::read_to_string(fixture.0.join("count")).unwrap(),
            "2"
        );
        use std::os::unix::process::ExitStatusExt;
        let output = std::process::Output {
            status: std::process::ExitStatus::from_raw(256),
            stdout: vec![],
            stderr: b"failed to retrieve credential from keyring: secret".to_vec(),
        };
        let error = parse_cli_response(CliOutput {
            output,
            truncated: false,
        })
        .unwrap_err();
        assert_eq!(error.code, "glab_auth");
        assert!(!serde_json::to_string(&error).unwrap().contains("secret"));
    }
    #[test]
    fn missing_cli_is_actionable_and_command_has_no_secret_arguments() {
        let instance = instance_url("https://gitlab.example:8443/gitlab").unwrap();
        let endpoint = endpoint(&instance, &["user"]);
        let mut command = cli_command(
            Path::new("/nonexistent/gitilla/glab"),
            &instance,
            &endpoint,
            "GET",
            false,
        );
        assert_eq!(
            run_cli(&mut command, None, Duration::from_secs(30))
                .unwrap_err()
                .code,
            "glab_missing"
        );
        let args: Vec<_> = command
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        assert!(args.contains(&"gitlab.example".to_string()));
        assert!(
            !args
                .iter()
                .any(|a| a.contains("PRIVATE-TOKEN") || a.contains("Authorization"))
        );
    }
    #[cfg(unix)]
    #[test]
    fn cli_timeout_kills_the_child_and_returns_an_actionable_error() {
        let mut command = Command::new("/bin/sleep");
        command.arg("5");
        let started = std::time::Instant::now();
        assert_eq!(
            run_cli(&mut command, None, Duration::from_millis(10))
                .unwrap_err()
                .code,
            "glab_timeout"
        );
        assert!(started.elapsed() < Duration::from_secs(2));
    }
    #[test]
    fn validation_errors_explain_workflow_rules_without_echoing_variables() {
        let submitted =
            serde_json::json!({"variables":[{"key":"SECRET","value":"sensitive-value"}]});
        let reason=validation_reason(br#"{"message":{"base":["Pipeline filtered out by workflow rules; sensitive-value rejected"]},"token":"do-not-return"}"#,Some(&submitted)).unwrap();
        assert!(reason.contains("workflow rules"));
        assert!(reason.contains("[redacted]"));
        assert!(!reason.contains("sensitive-value"));
        assert!(!reason.contains("do-not-return"));
        assert!(validation_reason(b"<html>secret</html>", None).is_none());
    }
    #[test]
    fn workflow_rule_rejections_get_their_own_code() {
        assert!(filtered_by_rules(
            "The pipeline did not run. Review the workflow:rules configuration for the pipeline."
        ));
        assert!(filtered_by_rules("Pipeline filtered out by workflow rules."));
        assert!(filtered_by_rules("Pipeline will not run for the selected trigger. The rules configuration prevented any jobs from being added to the pipeline."));
        assert!(!filtered_by_rules("Reference not found"));
    }
    #[cfg(unix)]
    #[test]
    fn cli_returns_job_trace_as_text_and_maps_missing_logs() {
        let (_fixture, state) = mock_cli(vec![
            (200, "", "\u{1b}[32mbuild ok\u{1b}[0m\n".into()),
            (404, "", "{}".into()),
        ]);
        let log = job_log(&api(&state), 123).unwrap();
        assert!(log.text.contains("build ok"));
        assert!(!log.truncated);
        assert_eq!(
            job_log(&api(&state), 124).unwrap_err().code,
            "log_unavailable"
        );
    }
    #[cfg(unix)]
    #[test]
    fn large_cli_traces_are_bounded_and_keep_the_tail() {
        use std::os::unix::process::ExitStatusExt;
        let mut raw = b"HTTP/2.0 200 OK\r\nContent-Type: text/plain\r\n\r\n".to_vec();
        raw.extend(vec![b'x'; LOG_LIMIT * 3]);
        raw.extend_from_slice(b"\nlast failure\n");
        let (stdout, truncated) = read_cli_stdout(raw.as_slice()).unwrap();
        assert!(truncated);
        assert!(stdout.len() <= LOG_LIMIT + 65536);
        let response = parse_cli_response(CliOutput {
            output: std::process::Output {
                status: std::process::ExitStatus::from_raw(0),
                stdout,
                stderr: vec![],
            },
            truncated,
        })
        .unwrap();
        assert!(response.truncated);
        assert_eq!(response.body.len(), LOG_LIMIT);
        assert!(response.body.ends_with(b"last failure\n"));
    }
    #[test]
    fn pipelines_show_the_subject_of_local_commits() {
        let repo = crate::test_support::Fixture::new("pipeline-titles");
        let sha = repo.commit("Send the DSU e-mail\n\nLonger body");
        let mut pipelines: Vec<Pipeline> = [sha, "f".repeat(40)]
            .into_iter()
            .map(|sha| {
                let mut value = pipeline();
                value["sha"] = sha.into();
                serde_json::from_value(value).unwrap()
            })
            .collect();
        add_commit_titles(&repo.0, &mut pipelines);
        assert_eq!(pipelines[0].title.as_deref(), Some("Send the DSU e-mail"));
        assert_eq!(pipelines[1].title, None);
    }
    #[cfg(unix)]
    #[test]
    fn cli_plays_cancels_and_retries_single_jobs() {
        let (fixture, state) = mock_cli(vec![
            (200, "", job(7, "deploy").to_string()),
            (200, "", job(7, "deploy").to_string()),
            (201, "", job(8, "deploy").to_string()),
        ]);
        for action in ["play", "cancel", "retry"] {
            job_action(&api(&state), action.into(), 7).unwrap();
        }
        for (index, action) in [(1, "play"), (2, "cancel"), (3, "retry")] {
            let args = std::fs::read_to_string(fixture.0.join(format!("args-{index}"))).unwrap();
            assert!(args.contains(&format!("/jobs/7/{action}\n")));
            assert!(args.contains("--method\nPOST"));
        }
        assert_eq!(
            job_action(&api(&state), "erase".into(), 7).unwrap_err().code,
            "invalid_request"
        );
        assert_eq!(std::fs::read_to_string(fixture.0.join("count")).unwrap(), "3");
    }
    #[cfg(unix)]
    #[test]
    fn create_without_variables_omits_the_override_parameter() {
        let (fixture, state) = mock_cli(vec![
            (200, "", without_web_create()),
            (201, "", pipeline().to_string()),
        ]);
        pipeline_action(
            &api(&state),
            "create".into(),
            None,
            Some("main".into()),
            vec![],
        )
        .unwrap();
        let body: serde_json::Value =
            serde_json::from_slice(&std::fs::read(fixture.0.join("input-2")).unwrap()).unwrap();
        assert_eq!(body["ref"], "main");
        assert!(body.get("variables").is_none());
    }
}
