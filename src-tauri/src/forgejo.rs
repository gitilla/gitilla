use crate::repository::git;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::Read,
    path::Path,
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use url::Url;

const KEYCHAIN_SERVICE: &str = "gitilla";
const KEYCHAIN_ACCOUNT_PREFIX: &str = "forgejo:";
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

// Shared across all repository tabs so an instance's rate limit pauses polling everywhere.
#[derive(Default)]
pub struct Forgejo {
    cooldowns: Mutex<HashMap<String, SystemTime>>,
    auth_errors: Mutex<HashMap<String, ApiError>>,
    // PAT per instance, read at most once from the OS keychain and kept only in memory so macOS
    // never shows repeated keychain prompts during polling or parallel requests.
    tokens: Mutex<HashMap<String, Option<String>>>,
    keychain_lock: Mutex<()>,
    http: std::sync::OnceLock<ureq::Agent>,
}

impl Forgejo {
    pub fn new() -> Self {
        Self::default()
    }

    pub(crate) fn image_auth(&self, raw_instance: &str) -> (Option<Url>, Option<(&'static str, String)>) {
        let Ok(instance) = instance_url(raw_instance) else {
            return (None, None);
        };
        let header = cached_token(self, &instance)
            .ok()
            .flatten()
            .map(|tok| ("Authorization", format!("token {tok}")));
        (Some(instance), header)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiError {
    pub code: String,
    pub retry_after: Option<u64>,
    pub reason: Option<String>,
}

impl ApiError {
    pub(crate) fn new(code: &str) -> Self {
        Self {
            code: code.into(),
            retry_after: None,
            reason: None,
        }
    }

    fn with_reason(code: &str, reason: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            retry_after: None,
            reason: Some(reason.into()),
        }
    }
}

pub(crate) type Result<T> = std::result::Result<T, ApiError>;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Target {
    pub path: String,
    pub remote: String,
    pub instance: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Remote {
    pub name: String,
    pub host: String,
    pub project: String,
    pub instance: Option<String>,
    // Scheme, host and port only: never credentials or a path.
    pub origin: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiUser {
    login: String,
    #[serde(default)]
    full_name: Option<String>,
    #[serde(default)]
    username: Option<String>,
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
    #[serde(default)]
    pub default_branch: Option<String>,
    #[serde(default = "default_true")]
    pub has_actions: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PullRepo {
    pub id: u64,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PullRef {
    #[serde(rename = "ref")]
    pub reference: String,
    pub sha: String,
    #[serde(default)]
    pub repo: Option<PullRepo>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PullUser {
    pub login: String,
    #[serde(default)]
    pub full_name: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    #[serde(default)]
    pub draft: bool,
    pub html_url: String,
    #[serde(default)]
    pub user: Option<PullUser>,
    pub head: PullRef,
    pub base: PullRef,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiRunPullHead {
    #[serde(default, rename = "ref")]
    reference: String,
}

#[derive(Debug, Deserialize)]
struct ApiRunPull {
    #[serde(default)]
    number: u64,
    #[serde(default)]
    head: Option<ApiRunPullHead>,
}

#[derive(Debug, Deserialize)]
struct ApiActionRun {
    id: u64,
    #[serde(default, alias = "run_number")]
    index_in_repo: u64,
    #[serde(default, alias = "display_title")]
    title: Option<String>,
    #[serde(default)]
    workflow_id: Option<serde_json::Value>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default, alias = "head_branch")]
    prettyref: Option<String>,
    #[serde(default, alias = "head_sha")]
    commit_sha: Option<String>,
    #[serde(default)]
    event: Option<String>,
    #[serde(default)]
    trigger_event: Option<String>,
    #[serde(default)]
    status: String,
    #[serde(default, alias = "started_at")]
    started: Option<String>,
    #[serde(default, alias = "completed_at")]
    stopped: Option<String>,
    #[serde(default, alias = "created_at")]
    created: Option<String>,
    #[serde(default, alias = "updated_at")]
    updated: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    pull_requests: Vec<ApiRunPull>,
}

#[derive(Debug, Deserialize)]
struct ApiRunsResponse {
    #[serde(default)]
    total_count: u64,
    #[serde(default)]
    workflow_runs: Vec<ApiActionRun>,
}

#[derive(Debug, Deserialize)]
struct ApiRunJob {
    id: u64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    status: String,
    #[serde(default, alias = "started_at")]
    started: Option<String>,
    #[serde(default, alias = "completed_at")]
    stopped: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum ApiRunJobsResponse {
    List(Vec<ApiRunJob>),
    Wrapped {
        #[serde(default)]
        jobs: Vec<ApiRunJob>,
    },
}

impl ApiRunJobsResponse {
    fn into_jobs(self) -> Vec<ApiRunJob> {
        match self {
            Self::List(jobs) => jobs,
            Self::Wrapped { jobs } => jobs,
        }
    }
}

#[derive(Debug, Deserialize)]
struct ApiActionTask {
    id: u64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    run_number: u64,
    #[serde(default)]
    workflow_id: Option<serde_json::Value>,
    #[serde(default)]
    head_branch: Option<String>,
    #[serde(default)]
    head_sha: Option<String>,
    #[serde(default)]
    display_title: Option<String>,
    #[serde(default)]
    event: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    run_started_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiTasksResponse {
    #[serde(default)]
    total_count: u64,
    #[serde(default)]
    workflow_runs: Vec<ApiActionTask>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ActionJob {
    pub id: u64,
    pub name: String,
    pub status: String,
    pub started_at: Option<String>,
    pub updated_at: Option<String>,
    pub html_url: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ActionRun {
    pub id: u64,
    pub run_number: u64,
    pub workflow_name: String,
    pub title: Option<String>,
    pub status: String,
    #[serde(rename = "ref")]
    pub reference: String,
    pub sha: String,
    pub event: Option<String>,
    pub created_at: String,
    pub updated_at: Option<String>,
    pub run_started_at: Option<String>,
    pub html_url: String,
    pub jobs: Vec<ActionJob>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub next_page: Option<u32>,
}

#[derive(Debug, Serialize)]
pub struct JobLog {
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug)]
pub(crate) struct Response {
    pub(crate) headers: HashMap<String, String>,
    pub(crate) body: Vec<u8>,
    pub(crate) truncated: bool,
}

// --- Keychain storage for Personal Access Tokens ---

pub(crate) fn valid_token(token: &str) -> bool {
    (8..=512).contains(&token.len())
        && token
            .bytes()
            .all(|c| c.is_ascii_graphic() && c != b'"' && c != b'\\')
}

fn keychain_account(instance: &Url) -> String {
    format!("{KEYCHAIN_ACCOUNT_PREFIX}{instance}")
}

fn keychain_entry(service: &str, account: &str) -> Result<keyring::Entry> {
    keyring::Entry::new(service, account)
        .map_err(|error| ApiError::with_reason("keychain", error.to_string()))
}

fn load_token(instance: &Url) -> Result<Option<String>> {
    load_token_in(KEYCHAIN_SERVICE, &keychain_account(instance))
}

pub(crate) fn load_token_in(service: &str, account: &str) -> Result<Option<String>> {
    match keychain_entry(service, account)?.get_password() {
        Ok(raw) => {
            let trimmed = raw.trim().to_owned();
            Ok((!trimmed.is_empty()).then_some(trimmed))
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(ApiError::with_reason("keychain", error.to_string())),
    }
}

fn save_token(instance: &Url, token: &str) -> Result<()> {
    save_token_in(KEYCHAIN_SERVICE, &keychain_account(instance), token)
}

pub(crate) fn save_token_in(service: &str, account: &str, token: &str) -> Result<()> {
    let token = token.trim();
    if token.is_empty() || !valid_token(token) {
        return Err(ApiError::new("invalid_token"));
    }
    keychain_entry(service, account)?
        .set_password(token)
        .map_err(|error| ApiError::with_reason("keychain", error.to_string()))
}

fn delete_token(instance: &Url) -> Result<()> {
    delete_token_in(KEYCHAIN_SERVICE, &keychain_account(instance))
}

pub(crate) fn delete_token_in(service: &str, account: &str) -> Result<()> {
    match keychain_entry(service, account)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(ApiError::with_reason("keychain", error.to_string())),
    }
}

// --- URL normalization & remote parsing ---

/// Normalizes a Forgejo instance URL. Allows both `https://` and `http://` (for LAN / local
/// self-hosted instances), preserves custom ports and sub-paths, and guarantees a trailing `/`.
pub(crate) fn instance_url(raw: &str) -> Result<Url> {
    let trimmed = raw.trim();
    if let Some(after_scheme) = trimmed.split_once("://").map(|(_, rest)| rest) {
        if let Some((_, raw_path)) = after_scheme.split_once('/') {
            if raw_path
                .split('/')
                .any(|s| s == "." || s == ".." || s.contains('%'))
            {
                return Err(ApiError::new("invalid_instance"));
            }
        }
    }
    let mut url = Url::parse(trimmed).map_err(|_| ApiError::new("invalid_instance"))?;
    if !matches!(url.scheme(), "https" | "http")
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
    let mut url = instance.clone();
    url.path_segments_mut()
        .expect("HTTP(S) base URL")
        .pop_if_empty()
        .extend(["api", "v1"]);
    url
}

fn endpoint(instance: &Url, segments: &[&str]) -> Url {
    let mut url = api_base_url(instance);
    url.path_segments_mut()
        .expect("HTTP(S) API base URL")
        .pop_if_empty()
        .extend(segments.iter().copied());
    url
}

fn valid_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && segment
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

pub(crate) fn valid_repo(project: &str) -> bool {
    let mut parts = project.split('/');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(owner), Some(repo), None) => valid_segment(owner) && valid_segment(repo),
        _ => false,
    }
}

#[derive(Debug, Clone)]
pub(crate) struct ParsedRemote {
    pub(crate) name: String,
    pub(crate) host: String,
    pub(crate) raw_path: String,
    pub(crate) origin: Option<String>,
}

pub(crate) fn parse_remote_raw(raw: &str) -> Option<(String, String, Option<String>)> {
    let trimmed = raw.trim();
    let (host, path, origin) = if trimmed.contains("://") {
        let url = Url::parse(trimmed).ok()?;
        if !matches!(url.scheme(), "https" | "http" | "ssh")
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return None;
        }
        let origin = matches!(url.scheme(), "https" | "http")
            .then(|| url.origin().ascii_serialization());
        (
            url.host_str()?.to_lowercase(),
            url.path().trim_start_matches('/').to_owned(),
            origin,
        )
    } else {
        let (authority, path) = trimmed.split_once(':')?;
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
        (host.to_lowercase(), path.trim_start_matches('/').to_owned(), None)
    };
    let clean = path
        .trim_end_matches('/')
        .strip_suffix(".git")
        .unwrap_or(path.trim_end_matches('/'))
        .to_owned();
    if clean.is_empty() {
        return None;
    }
    Some((host, clean, origin))
}

/// Extracts `owner/repo` from a remote path given an optional Forgejo instance sub-path.
/// For HTTP(S) remotes, a configured sub-path must match as a prefix.
/// For SSH remotes, Forgejo normally serves `owner/repo` at the root even when HTTP uses a
/// sub-path, so stripping the sub-path is attempted first and falls back to the root path.
fn project_for_instance(remote: &ParsedRemote, instance: &Url) -> Option<String> {
    let prefix = instance.path().trim_matches('/');
    if remote.origin.is_some() {
        if let Some(origin) = &remote.origin {
            if origin != &instance.origin().ascii_serialization() {
                return None;
            }
        }
        let candidate = if prefix.is_empty() {
            remote.raw_path.as_str()
        } else {
            remote
                .raw_path
                .strip_prefix(prefix)
                .and_then(|rest| rest.strip_prefix('/'))?
        };
        valid_repo(candidate).then(|| candidate.to_owned())
    } else {
        if instance.host_str().map(str::to_lowercase).as_deref() != Some(remote.host.as_str()) {
            return None;
        }
        if !prefix.is_empty() {
            if let Some(stripped) = remote
                .raw_path
                .strip_prefix(prefix)
                .and_then(|rest| rest.strip_prefix('/'))
            {
                if valid_repo(stripped) {
                    return Some(stripped.to_owned());
                }
            }
        }
        valid_repo(&remote.raw_path).then(|| remote.raw_path.clone())
    }
}

/// Extracts `owner/repo` when the user manually bound a remote (e.g. an SSH alias) to an instance.
fn project_for_bound_instance(remote: &ParsedRemote, instance: &Url) -> Option<String> {
    let prefix = instance.path().trim_matches('/');
    if !prefix.is_empty() {
        if let Some(stripped) = remote
            .raw_path
            .strip_prefix(prefix)
            .and_then(|rest| rest.strip_prefix('/'))
        {
            if valid_repo(stripped) {
                return Some(stripped.to_owned());
            }
        }
    }
    valid_repo(&remote.raw_path).then(|| remote.raw_path.clone())
}

pub(crate) fn read_raw_remotes(path: &str) -> Result<Vec<ParsedRemote>> {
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
            let (host, raw_path, origin) = parse_remote_raw(raw.trim())?;
            Some(ParsedRemote {
                name: name.into(),
                host,
                raw_path,
                origin,
            })
        })
        .collect())
}

// --- HTTP transport & error handling ---

fn http_agent(state: &Forgejo) -> &ureq::Agent {
    state.http.get_or_init(new_http_agent)
}

pub(crate) fn new_http_agent() -> ureq::Agent {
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
}

pub(crate) fn read_limited(mut reader: impl Read) -> std::io::Result<(Vec<u8>, bool)> {
    let mut out = Vec::new();
    let mut tail: std::collections::VecDeque<u8> = std::collections::VecDeque::new();
    let mut total = 0usize;
    let mut buf = [0u8; 16384];
    loop {
        let count = reader.read(&mut buf)?;
        if count == 0 {
            break;
        }
        total += count;
        let head = count.min(65536usize.saturating_sub(out.len()));
        out.extend_from_slice(&buf[..head]);
        tail.extend(&buf[head..count]);
        if tail.len() > MAX_RESPONSE_BYTES {
            tail.drain(..tail.len() - MAX_RESPONSE_BYTES);
        }
    }
    let truncated = total > out.len() + tail.len();
    out.extend(tail);
    Ok((out, truncated))
}

pub(crate) fn retry_after_seconds(headers: &HashMap<String, String>) -> Option<u64> {
    if let Some(value) = headers.get("retry-after") {
        let trimmed = value.trim();
        if let Ok(seconds) = trimmed.parse::<u64>() {
            return Some(seconds.max(1));
        }
        if let Ok(when) = httpdate::parse_http_date(trimmed) {
            if let Ok(delta) = when.duration_since(SystemTime::now()) {
                return Some(delta.as_secs().max(1));
            }
        }
    }
    if let Some(reset) = headers
        .get("x-ratelimit-reset")
        .and_then(|v| v.trim().parse::<u64>().ok())
    {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if reset > now {
            return Some((reset - now).min(600));
        }
    }
    None
}

fn extract_reason(body: &[u8]) -> Option<String> {
    let parsed: serde_json::Value = serde_json::from_slice(body).ok()?;
    let msg = parsed.get("message").and_then(|v| v.as_str())?;
    let trimmed = msg.trim();
    (!trimmed.is_empty()).then(|| trimmed.chars().take(240).collect())
}

fn send_with_token(
    state: &Forgejo,
    instance: &Url,
    token: &str,
    method: &str,
    url: &Url,
    body: Option<&serde_json::Value>,
) -> Result<Response> {
    {
        let cooldowns = state
            .cooldowns
            .lock()
            .map_err(|_| ApiError::new("internal"))?;
        if let Some(until) = cooldowns.get(instance.as_str()) {
            if let Ok(remaining) = until.duration_since(SystemTime::now()) {
                return Err(ApiError {
                    code: "rate_limit".into(),
                    retry_after: Some(remaining.as_secs().max(1)),
                    reason: None,
                });
            }
        }
    }

    let agent = http_agent(state);
    let authorization = format!("token {token}");
    let call = match (method, body) {
        ("GET", None) => agent
            .get(url.as_str())
            .header("Authorization", &authorization)
            .header("Accept", "application/json, text/plain;q=0.9, */*;q=0.8")
            .header("User-Agent", "Gitilla")
            .call(),
        ("POST", Some(body)) => agent
            .post(url.as_str())
            .header("Authorization", &authorization)
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .header("User-Agent", "Gitilla")
            .send(&serde_json::to_vec(body).map_err(|_| ApiError::new("invalid_request"))?[..]),
        ("POST", None) => agent
            .post(url.as_str())
            .header("Authorization", &authorization)
            .header("Accept", "application/json")
            .header("User-Agent", "Gitilla")
            .send_empty(),
        ("PATCH", Some(body)) => agent
            .patch(url.as_str())
            .header("Authorization", &authorization)
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .header("User-Agent", "Gitilla")
            .send(&serde_json::to_vec(body).map_err(|_| ApiError::new("invalid_request"))?[..]),
        ("PUT", Some(body)) => agent
            .put(url.as_str())
            .header("Authorization", &authorization)
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .header("User-Agent", "Gitilla")
            .send(&serde_json::to_vec(body).map_err(|_| ApiError::new("invalid_request"))?[..]),
        ("DELETE", None) => agent
            .delete(url.as_str())
            .header("Authorization", &authorization)
            .header("Accept", "application/json")
            .header("User-Agent", "Gitilla")
            .call(),
        _ => return Err(ApiError::new("invalid_request")),
    };

    let mut response = call.map_err(|_| ApiError::new("network"))?;
    let status = response.status().as_u16();
    let headers: HashMap<String, String> = response
        .headers()
        .iter()
        .filter_map(|(k, v)| {
            Some((
                k.as_str().to_ascii_lowercase(),
                v.to_str().ok()?.to_owned(),
            ))
        })
        .collect();
    let (body, truncated) = read_limited(response.body_mut().as_reader())
        .map_err(|_| ApiError::new("network"))?;

    if (200..300).contains(&status) {
        return Ok(Response {
            headers,
            body,
            truncated,
        });
    }

    let reason = extract_reason(&body);
    let err = match status {
        300..=399 => ApiError::new("redirect"),
        401 => {
            let err = ApiError {
                code: "unauthorized".into(),
                retry_after: None,
                reason,
            };
            if let Ok(mut map) = state.auth_errors.lock() {
                map.insert(instance.to_string(), err.clone());
            }
            err
        }
        403 => ApiError {
            code: "forbidden".into(),
            retry_after: None,
            reason,
        },
        404 => ApiError {
            code: "not_found".into(),
            retry_after: None,
            reason,
        },
        429 => {
            let retry_after = retry_after_seconds(&headers).unwrap_or(60);
            if let Ok(mut cooldowns) = state.cooldowns.lock() {
                cooldowns.insert(
                    instance.to_string(),
                    SystemTime::now() + Duration::from_secs(retry_after),
                );
            }
            ApiError {
                code: "rate_limit".into(),
                retry_after: Some(retry_after),
                reason,
            }
        }
        500..=599 => ApiError {
            code: "server".into(),
            retry_after: None,
            reason,
        },
        _ => ApiError {
            code: "invalid_request".into(),
            retry_after: None,
            reason,
        },
    };
    Err(err)
}

fn cached_token(state: &Forgejo, instance: &Url) -> Result<Option<String>> {
    if let Some(cached) = state
        .tokens
        .lock()
        .map_err(|_| ApiError::new("internal"))?
        .get(instance.as_str())
        .cloned()
    {
        return Ok(cached);
    }

    // Serialize keychain access so concurrent requests (e.g. project + runs) never open
    // multiple OS keychain dialogs at once.
    let _guard = state
        .keychain_lock
        .lock()
        .map_err(|_| ApiError::new("internal"))?;

    if let Some(cached) = state
        .tokens
        .lock()
        .map_err(|_| ApiError::new("internal"))?
        .get(instance.as_str())
        .cloned()
    {
        return Ok(cached);
    }

    match load_token(instance) {
        Ok(token) => {
            state
                .tokens
                .lock()
                .map_err(|_| ApiError::new("internal"))?
                .insert(instance.to_string(), token.clone());
            Ok(token)
        }
        Err(err) => {
            // Pause automatic polling if the user denied keychain access; clicking Verify or
            // Connect in Settings clears `auth_errors` and retries.
            if let Ok(mut map) = state.auth_errors.lock() {
                map.insert(instance.to_string(), err.clone());
            }
            Err(err)
        }
    }
}

fn request_with_body(
    state: &Forgejo,
    instance: &Url,
    method: &str,
    segments: &[&str],
    query: &[(&str, String)],
    override_token: Option<&str>,
    body: Option<&serde_json::Value>,
) -> Result<Response> {
    if override_token.is_none() {
        let auth_errors = state
            .auth_errors
            .lock()
            .map_err(|_| ApiError::new("internal"))?;
        if let Some(error) = auth_errors.get(instance.as_str()) {
            return Err(error.clone());
        }
    }

    let stored_token;
    let token = match override_token {
        Some(t) => t,
        None => {
            stored_token = cached_token(state, instance)?
                .ok_or_else(|| ApiError::new("not_connected"))?;
            stored_token.as_str()
        }
    };

    let mut url = endpoint(instance, segments);
    if !query.is_empty() {
        let mut pairs = url.query_pairs_mut();
        for (k, v) in query {
            pairs.append_pair(k, v);
        }
    }
    send_with_token(state, instance, token, method, &url, body)
}

fn request(
    state: &Forgejo,
    instance: &Url,
    method: &str,
    segments: &[&str],
    query: &[(&str, String)],
    override_token: Option<&str>,
) -> Result<Response> {
    request_with_body(state, instance, method, segments, query, override_token, None)
}

pub(crate) fn decode<T: DeserializeOwned>(response: Response) -> Result<T> {
    serde_json::from_slice(&response.body).map_err(|_| ApiError::new("invalid_response"))
}

struct RepoApi<'a> {
    state: &'a Forgejo,
    instance: Url,
    owner: String,
    repo: String,
}

impl<'a> RepoApi<'a> {
    fn new(state: &'a Forgejo, target: &Target) -> Result<Self> {
        let instance = instance_url(&target.instance)?;
        let remote = read_raw_remotes(&target.path)?
            .into_iter()
            .find(|r| r.name == target.remote)
            .ok_or_else(|| ApiError::new("remote_missing"))?;
        let project = project_for_instance(&remote, &instance)
            .or_else(|| project_for_bound_instance(&remote, &instance))
            .ok_or_else(|| ApiError::new("invalid_remote"))?;
        let (owner, repo) = project
            .split_once('/')
            .ok_or_else(|| ApiError::new("invalid_remote"))?;
        Ok(Self {
            state,
            instance,
            owner: owner.to_owned(),
            repo: repo.to_owned(),
        })
    }

    fn request(&self, method: &str, tail: &[&str], query: &[(&str, String)]) -> Result<Response> {
        self.request_json(method, tail, query, None)
    }

    fn request_json(
        &self,
        method: &str,
        tail: &[&str],
        query: &[(&str, String)],
        body: Option<&serde_json::Value>,
    ) -> Result<Response> {
        let mut segments = vec!["repos", self.owner.as_str(), self.repo.as_str()];
        segments.extend_from_slice(tail);
        request_with_body(self.state, &self.instance, method, &segments, query, None, body)
    }

    fn run_web_url(&self, run_number: u64) -> String {
        let mut url = self.instance.clone();
        url.path_segments_mut()
            .expect("HTTP(S) base URL")
            .pop_if_empty()
            .extend([
                self.owner.as_str(),
                self.repo.as_str(),
                "actions",
                "runs",
                &run_number.to_string(),
            ]);
        url.to_string()
    }
}

// --- Actions task normalization & aggregation ---

pub(crate) fn normalize_status(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "success" | "succeeded" | "passed" => "success",
        "failure" | "failed" | "error" | "timed_out" | "startup_failure" => "failed",
        "running" | "in_progress" => "running",
        "cancelled" | "canceled" => "canceled",
        "skipped" | "neutral" => "skipped",
        "waiting" | "queued" | "pending" | "blocked" | "unknown" | "" => "pending",
        _ => "pending",
    }
}

fn is_active_status(status: &str) -> bool {
    matches!(status, "running" | "pending")
}

fn aggregate_run_status(job_statuses: &[&str]) -> &'static str {
    if job_statuses.iter().any(|&s| s == "running") {
        "running"
    } else if job_statuses.iter().any(|&s| s == "pending") {
        "pending"
    } else if job_statuses.iter().any(|&s| s == "failed") {
        "failed"
    } else if job_statuses.iter().any(|&s| s == "canceled") {
        "canceled"
    } else if !job_statuses.is_empty() && job_statuses.iter().all(|&s| s == "skipped") {
        "skipped"
    } else if job_statuses.iter().any(|&s| s == "success") {
        "success"
    } else {
        "pending"
    }
}

fn strip_ref_prefix(raw: &str) -> String {
    raw.strip_prefix("refs/heads/")
        .or_else(|| raw.strip_prefix("refs/tags/"))
        .unwrap_or(raw)
        .to_owned()
}

fn workflow_label(workflow_id: Option<&serde_json::Value>, fallback_name: &str) -> String {
    if let Some(value) = workflow_id {
        let raw = match value {
            serde_json::Value::String(s) => s.trim().to_owned(),
            serde_json::Value::Number(n) => n.to_string(),
            _ => String::new(),
        };
        if !raw.is_empty() {
            let trimmed = raw
                .rsplit('/')
                .next()
                .unwrap_or(&raw)
                .trim();
            if !trimmed.is_empty() {
                return trimmed.to_owned();
            }
        }
    }
    if !fallback_name.trim().is_empty() {
        fallback_name.trim().to_owned()
    } else {
        "Workflow".into()
    }
}

pub(crate) fn commit_subject(repo_path: &str, sha: &str) -> Option<String> {
    if sha.len() < 7 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let output = git(Path::new(repo_path), &["log", "-1", "--format=%s", sha]).ok()?;
    if !output.status.success() {
        return None;
    }
    let subject = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!subject.is_empty()).then_some(subject)
}

fn non_zero_timestamp(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() || s.starts_with("0001-01-01") || s.starts_with("1970-01-01") {
        return None;
    }
    Some(s.to_owned())
}

fn workflow_from_path(path: Option<&str>) -> Option<&str> {
    let raw = path?.trim();
    if raw.is_empty() {
        return None;
    }
    let before_at = raw.split('@').next().unwrap_or(raw);
    let file = before_at.rsplit('/').next().unwrap_or(before_at).trim();
    (!file.is_empty()).then_some(file)
}

fn ref_from_run(r: &ApiActionRun) -> String {
    if let Some(pref) = r.prettyref.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return strip_ref_prefix(pref);
    }
    if let Some(pr) = r.pull_requests.first() {
        if let Some(head_ref) = pr.head.as_ref().map(|h| h.reference.trim()).filter(|s| !s.is_empty()) {
            return strip_ref_prefix(head_ref);
        }
        if pr.number > 0 {
            return format!("#{}", pr.number);
        }
    }
    if let Some(path) = r.path.as_deref() {
        if let Some((_, after_at)) = path.split_once('@') {
            return strip_ref_prefix(after_at.trim());
        }
    }
    String::new()
}

fn map_runs(
    items: Vec<ApiActionRun>,
    repo_path: Option<&str>,
    run_url_fn: impl Fn(u64) -> String,
) -> Vec<ActionRun> {
    let mut runs: Vec<ActionRun> = items
        .into_iter()
        .map(|r| {
            let run_number = if r.index_in_repo > 0 { r.index_in_repo } else { r.id };
            let workflow_name = workflow_label(
                r.workflow_id.as_ref(),
                workflow_from_path(r.path.as_deref()).unwrap_or(""),
            );
            let reference = ref_from_run(&r);
            let sha = r.commit_sha.unwrap_or_default();
            let title = r
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .or_else(|| repo_path.and_then(|p| commit_subject(p, &sha)));
            let event = r
                .trigger_event
                .or(r.event)
                .filter(|e| !e.trim().is_empty());
            let created_at = non_zero_timestamp(r.created.as_deref())
                .or_else(|| non_zero_timestamp(r.started.as_deref()))
                .or_else(|| non_zero_timestamp(r.updated.as_deref()))
                .unwrap_or_default();
            let run_started_at = non_zero_timestamp(r.started.as_deref());
            let updated_at = non_zero_timestamp(r.stopped.as_deref())
                .or_else(|| non_zero_timestamp(r.updated.as_deref()));
            let html_url = r
                .html_url
                .filter(|u| !u.trim().is_empty())
                .unwrap_or_else(|| run_url_fn(run_number));

            ActionRun {
                id: r.id,
                run_number,
                workflow_name,
                title,
                status: normalize_status(&r.status).to_owned(),
                reference,
                sha,
                event,
                created_at,
                updated_at,
                run_started_at,
                html_url,
                jobs: Vec::new(),
            }
        })
        .collect();
    runs.sort_by(|a, b| b.run_number.cmp(&a.run_number).then_with(|| b.id.cmp(&a.id)));
    runs
}

fn aggregate_tasks(
    tasks: Vec<ApiActionTask>,
    repo_path: Option<&str>,
    run_url_fn: impl Fn(u64) -> String,
) -> Vec<ActionRun> {
    let mut grouped: BTreeMap<u64, Vec<ApiActionTask>> = BTreeMap::new();
    for task in tasks {
        let key = if task.run_number > 0 {
            task.run_number
        } else {
            task.id
        };
        grouped.entry(key).or_default().push(task);
    }

    let mut runs: Vec<ActionRun> = grouped
        .into_iter()
        .rev()
        .map(|(key, mut group)| {
            group.sort_by_key(|t| t.id);
            let first = &group[0];
            let run_number = if first.run_number > 0 {
                first.run_number
            } else {
                key
            };
            let workflow_name = workflow_label(first.workflow_id.as_ref(), &first.name);
            let reference = group
                .iter()
                .find_map(|t| t.head_branch.as_deref().filter(|b| !b.is_empty()))
                .map(strip_ref_prefix)
                .unwrap_or_default();
            let sha = group
                .iter()
                .find_map(|t| t.head_sha.as_deref().filter(|s| !s.is_empty()))
                .unwrap_or_default()
                .to_owned();
            let title = group
                .iter()
                .find_map(|t| t.display_title.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned))
                .or_else(|| repo_path.and_then(|p| commit_subject(p, &sha)));
            let event = group
                .iter()
                .find_map(|t| t.event.as_deref().filter(|e| !e.is_empty()).map(str::to_owned));
            let created_at = group
                .iter()
                .filter_map(|t| t.created_at.as_deref().or(t.run_started_at.as_deref()).or(t.updated_at.as_deref()))
                .min()
                .unwrap_or_default()
                .to_owned();
            let run_started_at = group
                .iter()
                .filter_map(|t| t.run_started_at.as_deref())
                .min()
                .map(str::to_owned);
            let updated_at = group
                .iter()
                .filter_map(|t| t.updated_at.as_deref())
                .max()
                .map(str::to_owned);
            let html_url = group
                .iter()
                .find_map(|t| t.html_url.as_deref().filter(|u| !u.is_empty()).map(str::to_owned))
                .unwrap_or_else(|| run_url_fn(run_number));

            let jobs: Vec<ActionJob> = group
                .into_iter()
                .map(|t| {
                    let status = normalize_status(&t.status).to_owned();
                    let name = if t.name.trim().is_empty() {
                        format!("Task #{}", t.id)
                    } else {
                        t.name
                    };
                    ActionJob {
                        id: t.id,
                        name,
                        status,
                        started_at: t.run_started_at,
                        updated_at: t.updated_at,
                        html_url: t.html_url,
                    }
                })
                .collect();

            let job_statuses: Vec<&str> = jobs.iter().map(|j| j.status.as_str()).collect();
            let status = aggregate_run_status(&job_statuses).to_owned();

            ActionRun {
                id: key,
                run_number,
                workflow_name,
                title,
                status,
                reference,
                sha,
                event,
                created_at,
                updated_at,
                run_started_at,
                html_url,
                jobs,
            }
        })
        .collect();

    runs.sort_by(|a, b| b.run_number.cmp(&a.run_number).then_with(|| b.id.cmp(&a.id)));
    runs
}

fn next_page_from_response(
    headers: &HashMap<String, String>,
    current_page: u32,
    per_page: u32,
    total_count: u64,
    received: usize,
) -> Option<u32> {
    if let Some(link) = headers.get("link") {
        for part in link.split(',') {
            let mut segs = part.split(';').map(str::trim);
            let url_part = match segs.next() {
                Some(u) => u,
                None => continue,
            };
            if segs.any(|s| s == r#"rel="next""# || s == "rel=next") {
                if let Some(raw) = url_part.strip_prefix('<').and_then(|s| s.strip_suffix('>')) {
                    if let Ok(parsed) = Url::parse(raw) {
                        for (k, v) in parsed.query_pairs() {
                            if k == "page" {
                                if let Ok(num) = v.parse::<u32>() {
                                    if num > current_page {
                                        return Some(num);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if total_count > (current_page as u64) * (per_page as u64) && received > 0 {
        return Some(current_page + 1);
    }
    None
}

// --- Tauri commands ---

#[tauri::command]
pub async fn forgejo_repositories(
    app: tauri::AppHandle, instance: String, page: u32,
) -> Result<Page<crate::clone::RemoteRepository>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let query = [("limit", "50".into()), ("page", page.to_string())];
        let response = request(&app.state::<Forgejo>(), &instance_url(&instance)?, "GET", &["user", "repos"], &query, None)?;
        let headers = response.headers.clone();
        let total = headers.get("x-total-count").and_then(|v| v.parse().ok()).unwrap_or(0);
        let items: Vec<crate::clone::RemoteRepository> = decode(response)?;
        let next_page = next_page_from_response(&headers, page, 50, total, items.len());
        Ok(Page { items, next_page })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_connect(
    app: tauri::AppHandle,
    instance: String,
    token: String,
) -> Result<ConnectedUser> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
        let instance = instance_url(&instance)?;
        let token = token.trim().to_owned();
        if !valid_token(&token) {
            return Err(ApiError::new("invalid_token"));
        }
        state
            .auth_errors
            .lock()
            .map_err(|_| ApiError::new("internal"))?
            .remove(instance.as_str());
        let user: ApiUser = decode(request(
            &state,
            &instance,
            "GET",
            &["user"],
            &[],
            Some(&token),
        )?)?;
        // Persist to OS keychain only after the token has been verified against the instance,
        // and keep it in memory for this session so no follow-up keychain read is needed.
        save_token(&instance, &token)?;
        state
            .tokens
            .lock()
            .map_err(|_| ApiError::new("internal"))?
            .insert(instance.to_string(), Some(token));
        let username = if !user.login.is_empty() {
            user.login
        } else {
            user.username.unwrap_or_default()
        };
        let name = user
            .full_name
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| username.clone());
        Ok(ConnectedUser { name, username })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_verify(app: tauri::AppHandle, instance: String) -> Result<ConnectedUser> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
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
        let user: ApiUser = decode(request(&state, &instance, "GET", &["user"], &[], None)?)?;
        let username = if !user.login.is_empty() {
            user.login
        } else {
            user.username.unwrap_or_default()
        };
        let name = user
            .full_name
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| username.clone());
        Ok(ConnectedUser { name, username })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_disconnect(app: tauri::AppHandle, instance: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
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
        delete_token(&instance)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_remotes(path: String, instances: Vec<String>) -> Result<Vec<Remote>> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw_remotes = read_raw_remotes(&path)?;
        let parsed_instances: Vec<Url> = instances
            .iter()
            .filter_map(|s| instance_url(s).ok())
            .collect();

        Ok(raw_remotes
            .into_iter()
            .filter_map(|raw| {
                let matches: Vec<(&Url, String)> = parsed_instances
                    .iter()
                    .filter_map(|inst| {
                        project_for_instance(&raw, inst).map(|proj| (inst, proj))
                    })
                    .collect();

                if matches.len() == 1 {
                    let (inst, project) = &matches[0];
                    Some(Remote {
                        name: raw.name,
                        host: raw.host,
                        project: project.clone(),
                        instance: Some(inst.to_string()),
                        origin: raw.origin,
                    })
                } else if valid_repo(&raw.raw_path) {
                    Some(Remote {
                        name: raw.name,
                        host: raw.host,
                        project: raw.raw_path,
                        instance: None,
                        origin: raw.origin,
                    })
                } else {
                    None
                }
            })
            .collect())
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_project(app: tauri::AppHandle, target: Target) -> Result<Project> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        decode(api.request("GET", &[], &[])?)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_pull_requests(
    app: tauri::AppHandle,
    target: Target,
) -> Result<Vec<PullRequest>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let query = vec![
            ("state", "open".into()),
            ("page", "1".into()),
            ("limit", "50".into()),
        ];
        decode(api.request("GET", &["pulls"], &query)?)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_runs(
    app: tauri::AppHandle,
    target: Target,
    page_number: u32,
    reference: String,
    status: String,
) -> Result<Page<ActionRun>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let page = page_number.max(1);
        let per_page = 50u32;
        let query = vec![
            ("page", page.to_string()),
            ("limit", per_page.to_string()),
        ];

        // Prefer Forgejo's `/actions/runs` endpoint (Forgejo 11+), which includes waiting/queued
        // runs even before a runner claims them. Fall back to `/actions/tasks` for older Forgejo
        // or Gitea instances that only implement the tasks endpoint.
        let (mut runs, next_page) = match api.request("GET", &["actions", "runs"], &query) {
            Ok(resp) => {
                let headers = resp.headers.clone();
                let payload: ApiRunsResponse = decode(resp)?;
                let received = payload.workflow_runs.len();
                let next_page = next_page_from_response(
                    &headers,
                    page,
                    per_page,
                    payload.total_count,
                    received,
                );
                let items = map_runs(payload.workflow_runs, Some(&target.path), |num| {
                    api.run_web_url(num)
                });
                (items, next_page)
            }
            Err(err) if err.code == "not_found" => {
                let resp = match api.request("GET", &["actions", "tasks"], &query) {
                    Ok(resp) => resp,
                    Err(e) if e.code == "not_found" => {
                        return Err(ApiError::new("actions_unavailable"));
                    }
                    Err(e) => return Err(e),
                };
                let headers = resp.headers.clone();
                let payload: ApiTasksResponse = decode(resp)?;
                let received = payload.workflow_runs.len();
                let next_page = next_page_from_response(
                    &headers,
                    page,
                    per_page,
                    payload.total_count,
                    received,
                );
                let items = aggregate_tasks(payload.workflow_runs, Some(&target.path), |num| {
                    api.run_web_url(num)
                });
                (items, next_page)
            }
            Err(err) => return Err(err),
        };

        let trimmed_ref = reference.trim();
        if !trimmed_ref.is_empty() {
            runs.retain(|run| run.reference == trimmed_ref);
        }

        let trimmed_status = status.trim();
        if trimmed_status == "running" {
            runs.retain(|run| is_active_status(&run.status));
        } else if !trimmed_status.is_empty() {
            runs.retain(|run| run.status == trimmed_status);
        }

        Ok(Page {
            items: runs,
            next_page,
        })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_run_jobs(
    app: tauri::AppHandle,
    target: Target,
    run_id: u64,
) -> Result<Vec<ActionJob>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let id_str = run_id.to_string();
        let response = match api.request("GET", &["actions", "runs", &id_str, "jobs"], &[]) {
            Ok(resp) => resp,
            Err(err) if err.code == "not_found" => return Ok(Vec::new()),
            Err(err) => return Err(err),
        };
        let jobs = decode::<ApiRunJobsResponse>(response)?.into_jobs();
        Ok(jobs
            .into_iter()
            .map(|j| ActionJob {
                id: j.id,
                name: if j.name.trim().is_empty() {
                    format!("Job #{}", j.id)
                } else {
                    j.name
                },
                status: normalize_status(&j.status).to_owned(),
                started_at: non_zero_timestamp(j.started.as_deref()),
                updated_at: non_zero_timestamp(j.stopped.as_deref()),
                html_url: j.html_url,
            })
            .collect())
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_job_log(
    app: tauri::AppHandle,
    target: Target,
    job_id: u64,
) -> Result<JobLog> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let id_str = job_id.to_string();
        let response = match api.request("GET", &["actions", "jobs", &id_str, "logs"], &[]) {
            Ok(resp) => resp,
            Err(err) if err.code == "not_found" => {
                return Err(ApiError::new("log_unavailable"));
            }
            Err(err) => return Err(err),
        };
        Ok(JobLog {
            text: String::from_utf8_lossy(&response.body).into_owned(),
            truncated: response.truncated,
        })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_cancel_run(
    app: tauri::AppHandle,
    target: Target,
    run_id: u64,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let id_str = run_id.to_string();
        api.request("POST", &["actions", "runs", &id_str, "cancel"], &[])?;
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[derive(Debug, Deserialize)]
struct ApiForgejoIssueUser {
    login: String,
    #[serde(default)]
    full_name: Option<String>,
    #[serde(default)]
    avatar_url: Option<String>,
}

impl From<ApiForgejoIssueUser> for crate::issues::IssueUser {
    fn from(user: ApiForgejoIssueUser) -> Self {
        Self {
            username: user.login,
            name: crate::issues::non_empty(user.full_name),
            avatar_url: crate::issues::non_empty(user.avatar_url),
        }
    }
}

#[derive(Debug, Deserialize)]
struct ApiForgejoLabel {
    name: String,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    description: Option<String>,
}

impl From<ApiForgejoLabel> for crate::issues::IssueLabel {
    fn from(label: ApiForgejoLabel) -> Self {
        Self {
            name: label.name,
            color: crate::issues::normalize_hex_color(label.color.as_deref()),
            description: crate::issues::non_empty(label.description),
        }
    }
}

#[derive(Debug, Deserialize)]
struct ApiForgejoMilestone {
    title: String,
}

#[derive(Debug, Deserialize)]
struct ApiForgejoIssue {
    number: u64,
    title: String,
    state: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    user: Option<ApiForgejoIssueUser>,
    #[serde(default)]
    assignee: Option<ApiForgejoIssueUser>,
    #[serde(default)]
    assignees: Option<Vec<ApiForgejoIssueUser>>,
    #[serde(default)]
    labels: Option<Vec<ApiForgejoLabel>>,
    #[serde(default)]
    milestone: Option<ApiForgejoMilestone>,
    #[serde(default)]
    comments: u64,
    created_at: String,
    #[serde(default)]
    updated_at: Option<String>,
    html_url: String,
    #[serde(default)]
    pull_request: Option<serde_json::Value>,
}

impl ApiForgejoIssue {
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
            state_reason: None,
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
struct ApiForgejoComment {
    id: u64,
    #[serde(default)]
    user: Option<ApiForgejoIssueUser>,
    #[serde(default)]
    body: Option<String>,
    created_at: String,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
}

impl From<ApiForgejoComment> for crate::issues::IssueComment {
    fn from(comment: ApiForgejoComment) -> Self {
        Self {
            id: comment.id,
            author: comment.user.map(Into::into),
            author_association: None,
            body: comment.body.unwrap_or_default(),
            created_at: comment.created_at,
            updated_at: crate::issues::non_empty(comment.updated_at),
            web_url: crate::issues::non_empty(comment.html_url),
        }
    }
}

#[tauri::command]
pub async fn forgejo_issues(
    app: tauri::AppHandle,
    target: Target,
    query: crate::issues::IssueQuery,
) -> Result<crate::issues::IssuePage> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let page = query.page.max(1);
        let per_page = 30u32;
        let assignee_filter = query.assignee.trim().to_owned();
        let max_attempts = if assignee_filter == "__none__" { 3 } else { 1 };
        let mut items: Vec<crate::issues::IssueSummary> = Vec::new();
        let mut current_page = page;
        let mut next_page = None;
        for _ in 0..max_attempts {
            let mut params = vec![
                ("type", "issues".into()),
                (
                    "state",
                    crate::issues::normalize_query_state(&query.state).into(),
                ),
                ("page", current_page.to_string()),
                ("limit", per_page.to_string()),
            ];
            if !query.search.trim().is_empty() {
                params.push(("q", query.search.trim().to_owned()));
            }
            if !query.label.trim().is_empty() {
                params.push(("labels", query.label.trim().to_owned()));
            }
            if !assignee_filter.is_empty() && assignee_filter != "__none__" {
                params.push(("assigned_by", assignee_filter.clone()));
            }
            let response = api.request("GET", &["issues"], &params)?;
            let headers = response.headers.clone();
            let total_count = headers
                .get("x-total-count")
                .and_then(|v| v.trim().parse::<u64>().ok())
                .unwrap_or(0);
            let parsed: Vec<ApiForgejoIssue> = decode(response)?;
            let received = parsed.len();
            next_page =
                next_page_from_response(&headers, current_page, per_page, total_count, received);
            let mut batch: Vec<crate::issues::IssueSummary> = parsed
                .into_iter()
                .filter(|item| item.pull_request.is_none())
                .map(|item| item.into_summary_and_body().0)
                .collect();
            if assignee_filter == "__none__" {
                batch.retain(|issue| issue.assignees.is_empty());
            } else if !assignee_filter.is_empty() {
                batch.retain(|issue| {
                    issue
                        .assignees
                        .iter()
                        .any(|u| u.username.eq_ignore_ascii_case(&assignee_filter))
                });
            }
            items.extend(batch);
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
pub async fn forgejo_issue_detail(
    app: tauri::AppHandle,
    target: Target,
    number: u64,
) -> Result<crate::issues::IssueDetail> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if number == 0 {
            return Err(ApiError::new("invalid_request"));
        }
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let num = number.to_string();
        let (issue_res, comments_res) = std::thread::scope(|scope| {
            let issue = scope.spawn(|| {
                decode::<ApiForgejoIssue>(api.request("GET", &["issues", &num], &[])?)
            });
            let comments = scope.spawn(|| {
                let mut all = Vec::new();
                let per_page = 50u32;
                let mut page = 1u32;
                loop {
                    let query = vec![
                        ("page", page.to_string()),
                        ("limit", per_page.to_string()),
                    ];
                    let resp = api.request("GET", &["issues", &num, "comments"], &query)?;
                    let headers = resp.headers.clone();
                    let total = headers
                        .get("x-total-count")
                        .and_then(|v| v.trim().parse::<u64>().ok())
                        .unwrap_or(0);
                    let batch: Vec<ApiForgejoComment> = decode(resp)?;
                    let received = batch.len();
                    all.extend(batch.into_iter().map(Into::into));
                    let next = next_page_from_response(&headers, page, per_page, total, received);
                    match next {
                        Some(n) if n > page && n <= 6 => page = n,
                        _ => return Ok(all),
                    }
                }
            });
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

#[derive(Debug, Deserialize)]
struct ApiForgejoPullFull {
    number: u64,
    title: String,
    state: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    merged: bool,
    #[serde(default)]
    merged_at: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    user: Option<ApiForgejoIssueUser>,
    #[serde(default)]
    requested_reviewers: Option<Vec<ApiForgejoIssueUser>>,
    #[serde(default)]
    labels: Option<Vec<ApiForgejoLabel>>,
    #[serde(default)]
    comments: u64,
    head: PullRef,
    base: PullRef,
    created_at: String,
    #[serde(default)]
    updated_at: Option<String>,
    html_url: String,
}

impl ApiForgejoPullFull {
    fn into_summary_and_body(self) -> (crate::pull_requests::PullRequestSummary, String) {
        let merged = self.merged
            || self
                .merged_at
                .as_deref()
                .is_some_and(|v| !v.trim().is_empty());
        let body = self.body.unwrap_or_default();
        let summary = crate::pull_requests::PullRequestSummary {
            number: self.number,
            title: self.title,
            state: crate::pull_requests::normalize_pr_state(&self.state, merged),
            draft: self.draft,
            source_branch: self.head.reference,
            target_branch: self.base.reference,
            source_project_id: self.head.repo.map(|r| r.id),
            target_project_id: self.base.repo.map(|r| r.id),
            sha: crate::issues::non_empty(Some(self.head.sha)),
            author: self.user.map(Into::into),
            reviewers: self
                .requested_reviewers
                .unwrap_or_default()
                .into_iter()
                .map(Into::into)
                .collect(),
            labels: self
                .labels
                .unwrap_or_default()
                .into_iter()
                .map(Into::into)
                .collect(),
            comments_count: self.comments,
            created_at: self.created_at,
            updated_at: crate::issues::non_empty(self.updated_at),
            web_url: self.html_url,
        };
        (summary, body)
    }
}

fn forgejo_comment_to_pr_comment(
    comment: ApiForgejoComment,
) -> crate::pull_requests::PullRequestComment {
    let converted: crate::issues::IssueComment = comment.into();
    crate::pull_requests::PullRequestComment {
        id: converted.id,
        discussion_id: None,
        author: converted.author,
        author_association: converted.author_association,
        body: converted.body,
        created_at: converted.created_at,
        updated_at: converted.updated_at,
        web_url: converted.web_url,
        system: false,
        resolvable: false,
        resolved: false,
        file_path: None,
        line: None,
        old_line: None,
    }
}

#[tauri::command]
pub async fn forgejo_pr_list(
    app: tauri::AppHandle,
    target: Target,
    query: crate::pull_requests::PullRequestQuery,
) -> Result<crate::pull_requests::PullRequestPage> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let page = query.page.max(1);
        let per_page = 30u32;
        let normalized_state = crate::pull_requests::normalize_pr_query_state(&query.state);
        let fj_state = match normalized_state {
            "open" => "open",
            "merged" | "closed" => "closed",
            _ => "all",
        };
        let needs_local_filter = matches!(normalized_state, "merged" | "closed")
            || crate::pull_requests::has_local_filter(&query);
        let max_attempts = if needs_local_filter { 3 } else { 1 };

        let mut items = Vec::new();
        let mut current_page = page;
        let mut next_page = None;
        for _ in 0..max_attempts {
            let params = vec![
                ("state", fj_state.into()),
                ("sort", "recentupdate".into()),
                ("page", current_page.to_string()),
                ("limit", per_page.to_string()),
            ];
            let response = api.request("GET", &["pulls"], &params)?;
            let headers = response.headers.clone();
            let total_count = headers
                .get("x-total-count")
                .and_then(|v| v.trim().parse::<u64>().ok())
                .unwrap_or(0);
            let parsed: Vec<ApiForgejoPullFull> = decode(response)?;
            let received = parsed.len();
            next_page =
                next_page_from_response(&headers, current_page, per_page, total_count, received);
            items.extend(
                parsed
                    .into_iter()
                    .map(|item| item.into_summary_and_body().0)
                    .filter(|item| {
                        if normalized_state != "all" && item.state != normalized_state {
                            return false;
                        }
                        crate::pull_requests::matches_query(item, &query)
                    }),
            );
            if items.len() >= 20 {
                break;
            }
            match next_page {
                Some(n) if n > current_page => current_page = n,
                _ => break,
            }
        }
        Ok(crate::pull_requests::PullRequestPage { items, next_page })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_pr_detail(
    app: tauri::AppHandle,
    target: Target,
    number: u64,
) -> Result<crate::pull_requests::PullRequestDetail> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if number == 0 {
            return Err(ApiError::new("invalid_request"));
        }
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let num = number.to_string();
        let (pr_res, comments_res) = std::thread::scope(|scope| {
            let pr = scope.spawn(|| {
                decode::<ApiForgejoPullFull>(api.request("GET", &["pulls", &num], &[])?)
            });
            let comments = scope.spawn(|| {
                let mut all = Vec::new();
                let per_page = 50u32;
                let mut page = 1u32;
                loop {
                    let query = vec![("page", page.to_string()), ("limit", per_page.to_string())];
                    let resp = api.request("GET", &["issues", &num, "comments"], &query)?;
                    let headers = resp.headers.clone();
                    let total = headers
                        .get("x-total-count")
                        .and_then(|v| v.trim().parse::<u64>().ok())
                        .unwrap_or(0);
                    let batch: Vec<ApiForgejoComment> = decode(resp)?;
                    let received = batch.len();
                    all.extend(batch.into_iter().map(forgejo_comment_to_pr_comment));
                    let next = next_page_from_response(&headers, page, per_page, total, received);
                    match next {
                        Some(n) if n > page && n <= 6 => page = n,
                        _ => return Ok(all),
                    }
                }
            });
            let join = |_: Box<dyn std::any::Any + Send>| ApiError::new("internal");
            (
                pr.join().map_err(join).and_then(|r| r),
                comments.join().map_err(join).and_then(|r| r),
            )
        });
        let (pull_request, body) = pr_res?.into_summary_and_body();
        let discussions = crate::pull_requests::flat_comments_to_discussions(comments_res?);
        Ok(crate::pull_requests::PullRequestDetail {
            pull_request,
            body,
            discussions,
        })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_pr_comment_create(
    app: tauri::AppHandle,
    target: Target,
    number: u64,
    body: String,
    _discussion_id: Option<String>,
) -> Result<crate::pull_requests::PullRequestComment> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if number == 0 {
            return Err(ApiError::new("invalid_request"));
        }
        let Some(body) = crate::pull_requests::validate_comment_body(&body) else {
            return Err(ApiError::new("invalid_request"));
        };
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let num = number.to_string();
        let payload = serde_json::json!({ "body": body });
        let comment: ApiForgejoComment = decode(api.request_json(
            "POST",
            &["issues", &num, "comments"],
            &[],
            Some(&payload),
        )?)?;
        Ok(forgejo_comment_to_pr_comment(comment))
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_pr_comment_update(
    app: tauri::AppHandle,
    target: Target,
    _number: u64,
    comment_id: u64,
    body: String,
) -> Result<crate::pull_requests::PullRequestComment> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if comment_id == 0 {
            return Err(ApiError::new("invalid_request"));
        }
        let Some(body) = crate::pull_requests::validate_comment_body(&body) else {
            return Err(ApiError::new("invalid_request"));
        };
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let cid = comment_id.to_string();
        let payload = serde_json::json!({ "body": body });
        let comment: ApiForgejoComment = decode(api.request_json(
            "PATCH",
            &["issues", "comments", &cid],
            &[],
            Some(&payload),
        )?)?;
        Ok(forgejo_comment_to_pr_comment(comment))
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn forgejo_pr_comment_delete(
    app: tauri::AppHandle,
    target: Target,
    _number: u64,
    comment_id: u64,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        if comment_id == 0 {
            return Err(ApiError::new("invalid_request"));
        }
        let state = app.state::<Forgejo>();
        let api = RepoApi::new(&state, &target)?;
        let cid = comment_id.to_string();
        api.request_json("DELETE", &["issues", "comments", &cid], &[], None)?;
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn forgejo_issues_and_comments_normalize_correctly() {
        let raw_issue = serde_json::json!({
            "number": 7,
            "title": "Fix worktree path on Linux",
            "state": "open",
            "body": "Steps to reproduce",
            "user": { "login": "sara", "full_name": "Sara" },
            "assignees": [{ "login": "luca" }],
            "labels": [{ "name": "bug", "color": "ee0701" }],
            "milestone": { "title": "v0.11" },
            "comments": 1,
            "created_at": "2026-12-20T09:00:00Z",
            "updated_at": "2026-12-20T10:00:00Z",
            "html_url": "https://codeberg.org/gitilla/gitilla/issues/7"
        });
        let parsed: ApiForgejoIssue = serde_json::from_value(raw_issue).unwrap();
        let (summary, body) = parsed.into_summary_and_body();
        assert_eq!(summary.number, 7);
        assert_eq!(summary.state, "open");
        assert_eq!(body, "Steps to reproduce");
        assert_eq!(summary.labels[0].color.as_deref(), Some("#ee0701"));
        assert_eq!(summary.assignees[0].username, "luca");
    }

    #[test]
    fn instance_url_accepts_https_http_ports_and_subpaths() {
        assert_eq!(
            instance_url("https://forgejo.example.com").unwrap().as_str(),
            "https://forgejo.example.com/"
        );
        assert_eq!(
            instance_url("http://192.168.1.20:3000/git").unwrap().as_str(),
            "http://192.168.1.20:3000/git/"
        );
        assert_eq!(
            instance_url("https://example.com:8443/sub/forgejo///")
                .unwrap()
                .as_str(),
            "https://example.com:8443/sub/forgejo/"
        );
        assert!(instance_url("ftp://example.com").is_err());
        assert!(instance_url("https://user:pass@example.com").is_err());
        assert!(instance_url("https://example.com/?foo=1").is_err());
        assert!(instance_url("https://example.com/a/../b").is_err());
    }

    #[test]
    fn remote_matching_handles_https_http_custom_ports_subpaths_and_ssh() {
        let inst_sub = instance_url("https://git.example.com:8443/forgejo").unwrap();
        let (h, p, o) = parse_remote_raw("https://git.example.com:8443/forgejo/acme/app.git").unwrap();
        let r_https = ParsedRemote { name: "origin".into(), host: h, raw_path: p, origin: o };
        assert_eq!(project_for_instance(&r_https, &inst_sub).as_deref(), Some("acme/app"));

        // Different port must not match
        let (h2, p2, o2) = parse_remote_raw("https://git.example.com/forgejo/acme/app.git").unwrap();
        let r_other_port = ParsedRemote { name: "origin".into(), host: h2, raw_path: p2, origin: o2 };
        assert_eq!(project_for_instance(&r_other_port, &inst_sub), None);

        // SSH remote against sub-path instance (Forgejo SSH has no HTTP sub-path)
        let (hs, ps, os) = parse_remote_raw("git@git.example.com:acme/app.git").unwrap();
        let r_ssh = ParsedRemote { name: "origin".into(), host: hs, raw_path: ps, origin: os };
        assert_eq!(project_for_instance(&r_ssh, &inst_sub).as_deref(), Some("acme/app"));

        // ssh:// with custom SSH port
        let (hs2, ps2, os2) = parse_remote_raw("ssh://git@git.example.com:2222/acme/app.git").unwrap();
        let r_ssh2 = ParsedRemote { name: "origin".into(), host: hs2, raw_path: ps2, origin: os2 };
        assert_eq!(project_for_instance(&r_ssh2, &inst_sub).as_deref(), Some("acme/app"));

        // Plain HTTP LAN instance
        let inst_http = instance_url("http://10.0.0.5:3000").unwrap();
        let (hh, ph, oh) = parse_remote_raw("http://10.0.0.5:3000/dev/tool.git").unwrap();
        let r_http = ParsedRemote { name: "origin".into(), host: hh, raw_path: ph, origin: oh };
        assert_eq!(project_for_instance(&r_http, &inst_http).as_deref(), Some("dev/tool"));
    }

    #[test]
    fn aggregates_tasks_into_runs_with_priority_status() {
        let tasks = vec![
            ApiActionTask {
                id: 101,
                name: "build".into(),
                status: "success".into(),
                run_number: 12,
                workflow_id: Some(serde_json::json!(".forgejo/workflows/ci.yml")),
                head_branch: Some("refs/heads/main".into()),
                head_sha: Some("abcdef1234567".into()),
                display_title: Some("feat: add forgejo".into()),
                event: Some("push".into()),
                created_at: Some("2026-12-22T10:00:00Z".into()),
                updated_at: Some("2026-12-22T10:01:00Z".into()),
                run_started_at: Some("2026-12-22T10:00:05Z".into()),
                html_url: None,
            },
            ApiActionTask {
                id: 102,
                name: "test".into(),
                status: "running".into(),
                run_number: 12,
                workflow_id: Some(serde_json::json!(".forgejo/workflows/ci.yml")),
                head_branch: Some("main".into()),
                head_sha: Some("abcdef1234567".into()),
                display_title: Some("feat: add forgejo".into()),
                event: Some("push".into()),
                created_at: Some("2026-12-22T10:00:00Z".into()),
                updated_at: Some("2026-12-22T10:02:00Z".into()),
                run_started_at: Some("2026-12-22T10:00:10Z".into()),
                html_url: None,
            },
            ApiActionTask {
                id: 99,
                name: "lint".into(),
                status: "failure".into(),
                run_number: 11,
                workflow_id: Some(serde_json::json!(7)),
                head_branch: Some("feat/x".into()),
                head_sha: Some("1234567890abc".into()),
                display_title: None,
                event: None,
                created_at: Some("2026-12-22T09:00:00Z".into()),
                updated_at: Some("2026-12-22T09:01:00Z".into()),
                run_started_at: None,
                html_url: None,
            },
        ];

        let runs = aggregate_tasks(tasks, None, |n| {
            format!("https://git.example.com/acme/app/actions/runs/{n}")
        });
        assert_eq!(runs.len(), 2);
        assert_eq!(runs[0].run_number, 12);
        assert_eq!(runs[0].status, "running");
        assert_eq!(runs[0].reference, "main");
        assert_eq!(runs[0].workflow_name, "ci.yml");
        assert_eq!(runs[0].jobs.len(), 2);
        assert_eq!(runs[0].html_url, "https://git.example.com/acme/app/actions/runs/12");

        assert_eq!(runs[1].run_number, 11);
        assert_eq!(runs[1].status, "failed");
        assert_eq!(runs[1].workflow_name, "7");
    }

    #[test]
    fn direct_http_client_sends_token_header_and_decodes_user() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 2048];
            let n = stream.read(&mut buf).unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req.starts_with("GET /sub/api/v1/user HTTP/1.1"));
            assert!(req.to_ascii_lowercase().contains("authorization: token test-token-12345"));
            let body = r#"{"login":"babsevensix","full_name":"Forgejo User"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(resp.as_bytes()).unwrap();
        });

        let state = Forgejo::new();
        let instance = instance_url(&format!("http://{addr}/sub")).unwrap();
        let response = request(&state, &instance, "GET", &["user"], &[], Some("test-token-12345")).unwrap();
        let user: ApiUser = decode(response).unwrap();
        assert_eq!(user.login, "babsevensix");
        assert_eq!(user.full_name.as_deref(), Some("Forgejo User"));
        handle.join().unwrap();
    }

    #[test]
    fn maps_forgejo_runs_and_filters_epoch_zero_timestamps() {
        let items = vec![ApiActionRun {
            id: 3,
            index_in_repo: 3,
            title: Some("Update README".into()),
            workflow_id: Some(serde_json::json!("ci.yml")),
            path: None,
            prettyref: Some("feat/test-pr".into()),
            commit_sha: Some("d8401a3dd8c0".into()),
            event: Some("push".into()),
            trigger_event: Some("push".into()),
            status: "waiting".into(),
            started: Some("1970-01-01T01:00:00+01:00".into()),
            stopped: Some("1970-01-01T01:00:00+01:00".into()),
            created: Some("2026-12-23T08:55:31+01:00".into()),
            updated: Some("2026-12-23T08:55:31+01:00".into()),
            html_url: Some("https://forgejo.example.com/team/app/actions/runs/3".into()),
            pull_requests: Vec::new(),
        }];
        let runs = map_runs(items, None, |n| format!("https://forgejo.example.com/team/app/actions/runs/{n}"));
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].run_number, 3);
        assert_eq!(runs[0].status, "pending");
        assert_eq!(runs[0].reference, "feat/test-pr");
        assert_eq!(runs[0].run_started_at, None);
        assert_eq!(runs[0].created_at, "2026-12-23T08:55:31+01:00");
        assert_eq!(runs[0].updated_at.as_deref(), Some("2026-12-23T08:55:31+01:00"));
    }

    #[test]
    fn decodes_gitea_runs_and_wrapped_jobs_payloads() {
        let runs_json = r#"{
            "workflow_runs": [{
                "id": 3,
                "run_number": 3,
                "display_title": "Update README.md",
                "path": "ci.yml@refs/pull/1/head",
                "event": "pull_request",
                "head_sha": "47dd24e4516a",
                "status": "queued",
                "pull_requests": [{"number": 1, "head": {"ref": "feat/test-pr"}}],
                "started_at": "1970-01-01T00:00:00Z",
                "completed_at": "1970-01-01T00:00:00Z",
                "html_url": "https://gitea.example.com/team/app/actions/runs/3"
            }],
            "total_count": 1
        }"#;
        let parsed: ApiRunsResponse = serde_json::from_str(runs_json).unwrap();
        let runs = map_runs(parsed.workflow_runs, None, |n| format!("https://gitea.example.com/team/app/actions/runs/{n}"));
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].run_number, 3);
        assert_eq!(runs[0].workflow_name, "ci.yml");
        assert_eq!(runs[0].title.as_deref(), Some("Update README.md"));
        assert_eq!(runs[0].reference, "feat/test-pr");
        assert_eq!(runs[0].sha, "47dd24e4516a");
        assert_eq!(runs[0].status, "pending");
        assert_eq!(runs[0].run_started_at, None);

        let wrapped_jobs = r#"{"jobs":[{"id":1,"name":"test","status":"queued","started_at":"1970-01-01T00:00:00Z","completed_at":"1970-01-01T00:00:00Z","html_url":"https://gitea.example.com/team/app/actions/runs/1/jobs/1"}],"total_count":1}"#;
        let jobs = serde_json::from_str::<ApiRunJobsResponse>(wrapped_jobs).unwrap().into_jobs();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].name, "test");

        let bare_jobs = r#"[{"id":1,"name":"test","status":"success"}]"#;
        let jobs2 = serde_json::from_str::<ApiRunJobsResponse>(bare_jobs).unwrap().into_jobs();
        assert_eq!(jobs2.len(), 1);
        assert_eq!(jobs2[0].status, "success");
    }

    #[test]
    fn forgejo_pull_request_normalizes_state_and_reviewers() {
        let raw_pr = serde_json::json!({
            "number": 89,
            "title": "Forgejo PR comments",
            "state": "closed",
            "draft": false,
            "merged": true,
            "body": "PR description",
            "user": { "login": "marco", "full_name": "Marco" },
            "requested_reviewers": [{ "login": "elena" }],
            "labels": [{ "name": "ui", "color": "63c97b" }],
            "comments": 1,
            "head": { "ref": "feat/pr", "sha": "abc123", "repo": { "id": 1 } },
            "base": { "ref": "main", "sha": "def456", "repo": { "id": 1 } },
            "created_at": "2026-12-20T10:00:00Z",
            "updated_at": "2026-12-21T10:00:00Z",
            "html_url": "https://codeberg.org/gitilla/gitilla/pulls/89"
        });
        let pr: ApiForgejoPullFull = serde_json::from_value(raw_pr).unwrap();
        let (summary, body) = pr.into_summary_and_body();
        assert_eq!(summary.number, 89);
        assert_eq!(summary.state, "merged");
        assert_eq!(summary.reviewers[0].username, "elena");
        assert_eq!(body, "PR description");
    }

    #[test]
    fn rejects_header_breaking_tokens() {
        assert!(valid_token("0123456789abcdef0123456789abcdef"));
        assert!(!valid_token("short"));
        assert!(!valid_token("token with spaces"));
        assert!(!valid_token("token\nnewline"));
        assert!(!valid_token("token\"quote"));
    }

    #[test]
    #[ignore]
    fn live_forgejo_instance_smoke_test() {
        let raw_url = std::env::var("FORGEJO_TEST_URL").expect("FORGEJO_TEST_URL required");
        let token = std::env::var("FORGEJO_TEST_TOKEN").expect("FORGEJO_TEST_TOKEN required");
        let owner = std::env::var("FORGEJO_TEST_OWNER").unwrap_or_else(|_| "gitilla".into());
        let repo = std::env::var("FORGEJO_TEST_REPO").unwrap_or_else(|_| "demo".into());

        let state = Forgejo::new();
        let instance = instance_url(&raw_url).expect("valid instance url");

        let user: ApiUser = decode(
            request(&state, &instance, "GET", &["user"], &[], Some(&token)).expect("GET /user"),
        )
        .expect("decode user");
        assert!(!user.login.is_empty());

        let project: Project = decode(
            request(
                &state,
                &instance,
                "GET",
                &["repos", &owner, &repo],
                &[],
                Some(&token),
            )
            .expect("GET /repos"),
        )
        .expect("decode project");
        assert_eq!(project.full_name, format!("{owner}/{repo}"));
        assert!(project.has_actions);

        let pulls: Vec<PullRequest> = decode(
            request(
                &state,
                &instance,
                "GET",
                &["repos", &owner, &repo, "pulls"],
                &[("state", "open".into()), ("page", "1".into()), ("limit", "50".into())],
                Some(&token),
            )
            .expect("GET /pulls"),
        )
        .expect("decode pulls");
        assert!(!pulls.is_empty(), "expected at least one open PR");
        assert!(pulls[0].html_url.starts_with(instance.as_str()));

        let runs_payload: ApiRunsResponse = decode(
            request(
                &state,
                &instance,
                "GET",
                &["repos", &owner, &repo, "actions", "runs"],
                &[("page", "1".into()), ("limit", "50".into())],
                Some(&token),
            )
            .expect("GET /actions/runs"),
        )
        .expect("decode runs");
        let runs = map_runs(runs_payload.workflow_runs, None, |n| {
            format!("{}{owner}/{repo}/actions/runs/{n}", instance)
        });
        assert!(!runs.is_empty(), "expected at least one Actions run");
        assert!(runs.iter().any(|r| r.reference == "main"));
        assert!(runs.iter().any(|r| r.reference == "feat/test-pr"));
        assert!(runs.iter().all(|r| r.run_started_at.as_deref().map_or(true, |s| !s.starts_with("1970"))));

        let run_id = runs[0].id.to_string();
        let jobs = decode::<ApiRunJobsResponse>(
            request(
                &state,
                &instance,
                "GET",
                &["repos", &owner, &repo, "actions", "runs", &run_id, "jobs"],
                &[],
                Some(&token),
            )
            .expect("GET /actions/runs/{id}/jobs"),
        )
        .expect("decode jobs")
        .into_jobs();
        assert!(!jobs.is_empty(), "expected at least one job in run");

        let expected_log = std::env::var("FORGEJO_TEST_LOG_SUBSTR").unwrap_or_else(|_| "hello from".into());
        let job_id = jobs[0].id.to_string();
        let log_resp = request(
            &state,
            &instance,
            "GET",
            &["repos", &owner, &repo, "actions", "jobs", &job_id, "logs"],
            &[],
            Some(&token),
        )
        .expect("GET /actions/jobs/{id}/logs");
        let log_text = String::from_utf8_lossy(&log_resp.body);
        assert!(log_text.contains(&expected_log), "unexpected log: {log_text}");
    }
}
