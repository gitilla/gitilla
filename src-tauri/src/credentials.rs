//! HTTPS credentials for network commands. Git asks its credential helpers first (Keychain,
//! Credential Manager, …); when none has an answer it runs `GIT_ASKPASS`, which is this same
//! executable started in askpass mode (see `askpass_main`). The askpass answers with the
//! credentials typed in the app during this session or remembered in the system keychain, and
//! fails otherwise: Git then reports the missing credentials, `output` turns that into
//! `credentials.error.required`, and the frontend asks for them and retries the command.

use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    io,
    path::Path,
    process::{Command, Output},
    sync::Mutex,
};

const ASKPASS_ENV: &str = "GITILLA_ASKPASS";
const SESSION_ENV: &str = "GITILLA_ASKPASS_CREDENTIALS";
const SERVICE: &str = "gitilla";
const ACCOUNT_PREFIX: &str = "git-credential:";

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
struct Credential {
    username: String,
    password: String,
}

#[derive(Deserialize, Serialize)]
struct SessionCredential {
    origin: String,
    username: String,
    password: String,
}

struct Session {
    credential: Credential,
    /// Not remembered: Git's own helpers must not store it after a successful command.
    bypass_helpers: bool,
}

/// Credentials typed in the app, by origin, until the app quits.
static SESSION: Mutex<BTreeMap<String, Session>> = Mutex::new(BTreeMap::new());

/// `scheme://host[:port]` in lower case plus the user name of an HTTP(S) URL, as Git writes it
/// in its prompts and errors. Other transports have no credentials to ask for here.
fn split_url(url: &str) -> Option<(String, Option<String>)> {
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    let (user, host) = match authority.rsplit_once('@') {
        Some((user, host)) => (Some(user.split(':').next().unwrap_or(user)), host),
        None => (None, authority),
    };
    if host.is_empty() {
        return None;
    }
    // Git percent-encodes the user name in its prompts, such as an email address's `@`.
    let user = user.filter(|user| !user.is_empty()).map(percent_decode);
    Some((format!("{scheme}://{}", host.to_ascii_lowercase()), user))
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let hex = bytes.get(index + 1..index + 3).and_then(|pair| std::str::from_utf8(pair).ok());
        match (bytes[index], hex.and_then(|pair| u8::from_str_radix(pair, 16).ok())) {
            (b'%', Some(byte)) => {
                decoded.push(byte);
                index += 3;
            }
            (byte, _) => {
                decoded.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

/// Runs a network command with the app's askpass, then reports missing or rejected HTTPS
/// credentials as a coded message in place of Git's error output.
pub fn output(root: &Path, command: &mut Command) -> io::Result<Output> {
    prepare(root, command);
    let mut output = crate::activity::output(root, command)?;
    if !output.status.success() {
        if let Some(coded) = map_auth_error(&String::from_utf8_lossy(&output.stderr)) {
            output.stderr = coded.into_bytes();
        }
    }
    Ok(output)
}

/// Configures `GIT_ASKPASS` and session credentials on `command` before spawning a network command.
pub(crate) fn prepare_command(root: &Path, command: &mut Command) {
    prepare(root, command);
}

/// Converts a Git stderr auth failure into the coded credential error expected by the frontend,
/// forgetting rejected credentials from the session cache.
pub(crate) fn map_auth_error(stderr: &str) -> Option<String> {
    let failure = auth_failure(stderr)?;
    if failure.rejected {
        forget(&failure.origin);
    }
    let username = failure.username.unwrap_or_default();
    Some(if failure.rejected {
        app_error!("credentials.error.rejected", origin = failure.origin, username = username)
    } else {
        app_error!("credentials.error.required", origin = failure.origin, username = username)
    })
}

/// Whether `output` failed only because of HTTPS credentials (see `output`).
pub fn needs_credentials(output: &Output) -> bool {
    String::from_utf8_lossy(&output.stderr).contains("\"key\":\"credentials.error.")
}

fn prepare(root: &Path, command: &mut Command) {
    // Replaces any inherited askpass too: editors export their own in their terminals, and it
    // cannot answer once the app runs outside them.
    if let Ok(executable) = std::env::current_exe() {
        command.env("GIT_ASKPASS", executable).env(ASKPASS_ENV, "1");
    }
    ignore_cli_helpers(root, command);
    let session = SESSION.lock().unwrap_or_else(|error| error.into_inner());
    if session.is_empty() {
        return;
    }
    let credentials: Vec<SessionCredential> = session
        .iter()
        .map(|(origin, entry)| SessionCredential {
            origin: origin.clone(),
            username: entry.credential.username.clone(),
            password: entry.credential.password.clone(),
        })
        .collect();
    if let Ok(json) = serde_json::to_string(&credentials) {
        command.env(SESSION_ENV, json);
    }
    // An empty helper resets Git's helper list for that URL, so nothing stores what the user
    // asked not to remember.
    for (origin, _) in session.iter().filter(|(_, entry)| entry.bypass_helpers) {
        add_config(command, &format!("credential.{origin}.helper"), "");
    }
}

/// Adds a configuration entry for this command only, through `GIT_CONFIG_COUNT`, after the
/// entries already set on `command` or inherited by the app. Environment entries keep the
/// command line untouched.
pub(crate) fn add_config(command: &mut Command, key: &str, value: &str) {
    let count = command
        .get_envs()
        .find(|(name, _)| *name == "GIT_CONFIG_COUNT")
        .and_then(|(_, value)| value?.to_str()?.parse().ok())
        .or_else(|| std::env::var("GIT_CONFIG_COUNT").ok()?.parse().ok())
        .unwrap_or(0usize);
    command
        .env(format!("GIT_CONFIG_KEY_{count}"), key)
        .env(format!("GIT_CONFIG_VALUE_{count}"), value)
        .env("GIT_CONFIG_COUNT", (count + 1).to_string());
}

/// `gh auth git-credential` and `glab auth git-credential`, which `gh auth login` and
/// `glab auth login` can register for their host. They answer with the CLI's own token, often
/// one made for the API that cannot push, and Git then copies it into the keychain.
fn is_cli_helper(value: &str) -> bool {
    value.contains("auth git-credential")
}

/// The `credential.<url>.helper` entries Git reads, in its order, as `(url, helper)`; the
/// url is empty for the plain `credential.helper`.
fn helper_entries(root: &Path) -> Vec<(String, String)> {
    let Ok(output) = crate::repository::git(root, &["config", "--get-regexp", r"^credential\..*helper$"]) else {
        return Vec::new();
    };
    String::from_utf8_lossy(&output.stdout).lines().filter_map(parse_helper_entry).collect()
}

fn parse_helper_entry(line: &str) -> Option<(String, String)> {
    let (key, value) = line.split_once(' ').unwrap_or((line, ""));
    let context = key.strip_prefix("credential.")?.strip_suffix("helper")?;
    Some((context.strip_suffix('.').unwrap_or(context).to_owned(), value.to_owned()))
}

/// The helpers Git would ask for `url`, leaving out the CLI helpers of `is_cli_helper` together
/// with the empty entry those CLIs write just before them to drop the others.
fn effective_helpers(entries: &[(String, String)], url: &str) -> Vec<String> {
    let applies = |context: &str| context.is_empty() || url.starts_with(context.trim_end_matches('/')) || context.starts_with(url);
    let entries: Vec<&(String, String)> = entries.iter().filter(|(context, _)| applies(context)).collect();
    let mut helpers = Vec::new();
    for (index, (context, value)) in entries.iter().enumerate() {
        if is_cli_helper(value) {
            continue;
        }
        if value.is_empty() {
            let cli_reset = entries.get(index + 1).is_some_and(|(next, helper)| next == context && is_cli_helper(helper));
            if !cli_reset {
                helpers.clear();
            }
            continue;
        }
        helpers.push(value.clone());
    }
    helpers
}

/// Leaves the `gh` and `glab` credential helpers out of Git's list for this command, so a CLI
/// token used for pipelines or pull requests never replaces the user's own login. The
/// configuration files stay as they are: Git in the terminal still asks those CLIs.
fn ignore_cli_helpers(root: &Path, command: &mut Command) {
    let entries = helper_entries(root);
    let mut contexts: Vec<&str> = entries
        .iter()
        .filter(|(_, value)| is_cli_helper(value))
        .map(|(context, _)| context.as_str())
        .collect();
    contexts.dedup();
    for context in contexts {
        let key = if context.is_empty() { "credential.helper".to_owned() } else { format!("credential.{context}.helper") };
        add_config(command, &key, "");
        for helper in effective_helpers(&entries, context) {
            add_config(command, &key, &helper);
        }
    }
}

#[derive(Debug, PartialEq)]
struct AuthFailure {
    origin: String,
    username: Option<String>,
    /// The server refused the credentials it got, rather than Git finding none to send.
    rejected: bool,
}

fn auth_failure(stderr: &str) -> Option<AuthFailure> {
    // Git translates the rejection message but not the prompt failure.
    const MARKERS: [(&str, bool); 4] = [
        ("Authentication failed for '", true),
        ("Autenticazione non riuscita per '", true),
        ("could not read Username for '", false),
        ("could not read Password for '", false),
    ];
    stderr.lines().find_map(|line| {
        MARKERS.iter().find_map(|(marker, rejected)| {
            let rest = &line[line.find(marker)? + marker.len()..];
            let (origin, username) = split_url(&rest[..rest.find('\'')?])?;
            Some(AuthFailure { origin, username, rejected: *rejected })
        })
    })
}

fn entry(origin: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, &format!("{ACCOUNT_PREFIX}{origin}"))
        .map_err(|error| app_error!("credentials.error.keychainUnavailable", error = error))
}

fn remembered(origin: &str) -> Option<Credential> {
    serde_json::from_str(&entry(origin).ok()?.get_password().ok()?).ok()
}

/// Drops credentials the server refused, so the next attempt asks again instead of failing.
fn forget(origin: &str) {
    SESSION
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .remove(origin);
    if let Ok(entry) = entry(origin) {
        let _ = entry.delete_credential();
    }
}

/// Whether Git has a credential helper for `origin`, such as the system keychain. The `gh`
/// and `glab` helpers do not count: the app leaves them out (see `ignore_cli_helpers`).
fn helper_configured(origin: &str) -> Result<bool, String> {
    Ok(!effective_helpers(&helper_entries(&std::env::temp_dir()), origin).is_empty())
}

/// Credentials typed in the app for `origin`. Remembered ones go to Git's credential helper
/// when one is configured (Git stores them after the first successful command), otherwise to
/// the system keychain; the others last until the app quits.
pub fn save(origin: &str, username: &str, password: &str, remember: bool) -> Result<(), String> {
    let (origin, _) = split_url(origin).ok_or_else(|| app_error!("credentials.error.invalidOrigin"))?;
    let valid = |value: &str| !value.is_empty() && !value.contains(['\r', '\n', '\0']);
    if !valid(username) || !valid(password) {
        return Err(app_error!("credentials.error.invalid"));
    }
    let credential = Credential { username: username.to_owned(), password: password.to_owned() };
    if remember && !helper_configured(&origin)? {
        let json = serde_json::to_string(&credential).map_err(|error| error.to_string())?;
        entry(&origin)?
            .set_password(&json)
            .map_err(|error| app_error!("credentials.error.keychainWrite", error = error))?;
    }
    SESSION
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(origin, Session { credential, bypass_helpers: !remember });
    Ok(())
}

/// Where the credentials for an origin come from, as shown in the settings.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CredentialStore {
    /// Git's credential helper, such as the macOS Keychain or Git Credential Manager.
    Helper,
    /// The system keychain entry the app keeps when Git has no helper.
    Keychain,
    /// Typed in the app and not remembered: gone when the app quits.
    Session,
    /// Nothing saved yet.
    Missing,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredCredential {
    origin: String,
    username: Option<String>,
    store: CredentialStore,
    /// The configured helper, such as `osxkeychain` or `manager`.
    helper: Option<String>,
    /// Names of the known repositories with a remote on this origin.
    repositories: Vec<String>,
}

fn helper_name(origin: &str) -> Option<String> {
    let helpers = effective_helpers(&helper_entries(&std::env::temp_dir()), origin);
    short_helper_name(helpers.last()?)
}

/// `osxkeychain` for `/usr/bin/git-credential-osxkeychain`, `store` for `store --file x`,
/// `gh` for `!gh auth git-credential`: the name people know the helper by.
fn short_helper_name(value: &str) -> Option<String> {
    let name = if let Some(index) = value.rfind("git-credential-") {
        value[index + "git-credential-".len()..].split_whitespace().next().unwrap_or_default()
    } else {
        let mut words = value.trim_start_matches('!').split_whitespace();
        let first = words.next().unwrap_or_default();
        let first = first.rsplit(['/', '\\']).next().unwrap_or(first);
        match (first, words.next()) {
            ("git" | "git.exe", Some(next)) => next.strip_prefix("credential-").unwrap_or(next),
            _ => first,
        }
    };
    let name = name.trim_end_matches(".exe");
    (!name.is_empty()).then(|| name.to_owned())
}

/// The `protocol`, `host` and optional `username` lines of Git's credential protocol.
fn credential_fields(origin: &str, username: Option<&str>, password: Option<&str>) -> String {
    let (protocol, host) = origin.split_once("://").unwrap_or(("https", origin));
    let mut fields = format!("protocol={protocol}\nhost={host}\n");
    if let Some(username) = username {
        fields.push_str(&format!("username={username}\n"));
    }
    if let Some(password) = password {
        fields.push_str(&format!("password={password}\n"));
    }
    fields.push('\n');
    fields
}

/// Runs `git credential <action>` without prompts. The output can hold a password, so it never
/// goes to the activity log.
fn credential_command(action: &str, fields: &str) -> Result<Output, String> {
    use std::io::Write;
    use std::process::Stdio;
    let mut command = crate::repository::git_command(&std::env::temp_dir());
    command
        .args(["-c", "core.askPass=", "-c", "credential.interactive=never", "credential", action])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "")
        .env("SSH_ASKPASS", "")
        .env("GCM_INTERACTIVE", "never")
        .env_remove(ASKPASS_ENV);
    ignore_cli_helpers(&std::env::temp_dir(), &mut command);
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|error| app_error!("credentials.error.helperFailed", error = error))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(fields.as_bytes())
            .map_err(|error| app_error!("credentials.error.helperFailed", error = error))?;
    }
    let output = child.wait_with_output().map_err(|error| app_error!("credentials.error.helperFailed", error = error))?;
    if action != "fill" && !output.status.success() {
        return Err(app_error!("credentials.error.helperFailed", error = String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(output)
}

/// The user name Git's helper has for `origin`, without reading its password where the
/// system allows it.
fn helper_username(origin: &str, helper: Option<&str>) -> Option<String> {
    #[cfg(target_os = "macos")]
    if helper == Some("osxkeychain") {
        // Reading only the attributes never asks to unlock items other apps created.
        let (scheme, host) = origin.split_once("://")?;
        let (host, port) = match host.rsplit_once(':') {
            Some((host, port)) if port.chars().all(|c| c.is_ascii_digit()) => (host, Some(port)),
            _ => (host, None),
        };
        let mut command = Command::new("security");
        command.args(["find-internet-password", "-s", host, "-r", if scheme == "https" { "htps" } else { "http" }]);
        if let Some(port) = port {
            command.args(["-P", port]);
        }
        let output = command.output().ok()?;
        return output.status.success().then(|| keychain_account(&String::from_utf8_lossy(&output.stdout))).flatten();
    }
    let _ = helper;
    let output = credential_command("fill", &credential_fields(origin, None, None)).ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .find_map(|line| line.strip_prefix("username="))
        .filter(|user| !user.is_empty())
        .map(str::to_owned)
}

/// The `acct` attribute of `security find-internet-password`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn keychain_account(text: &str) -> Option<String> {
    let line = text.lines().find(|line| line.trim_start().starts_with("\"acct\""))?;
    let value = line.split_once("=\"")?.1.strip_suffix('"')?;
    (!value.is_empty()).then(|| value.to_owned())
}

/// `(remote, url)` for every fetch and push URL of the repository at `path`.
fn remote_urls(path: &Path) -> Vec<(String, String)> {
    let Ok(output) = crate::repository::git(path, &["config", "--get-regexp", r"^remote\..*\.(url|pushurl)$"]) else { return Vec::new() };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let (key, url) = line.split_once(' ')?;
            let name = key.strip_prefix("remote.")?;
            let name = name.strip_suffix(".url").or_else(|| name.strip_suffix(".pushurl"))?;
            Some((name.to_owned(), url.to_owned()))
        })
        .collect()
}

/// The HTTPS origins of the remotes of `paths`, with the repositories that use each, plus the
/// origins typed in the app during this session.
fn known_origins(paths: &[String]) -> BTreeMap<String, Vec<String>> {
    let mut origins: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for path in paths {
        let name = Path::new(path).file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| path.clone());
        for (_, url) in remote_urls(Path::new(path)) {
            let Some((origin, _)) = split_url(&url) else { continue };
            let repositories = origins.entry(origin).or_default();
            if !repositories.contains(&name) {
                repositories.push(name.clone());
            }
        }
    }
    for origin in SESSION.lock().unwrap_or_else(|error| error.into_inner()).keys() {
        origins.entry(origin.clone()).or_default();
    }
    origins
}

/// The saved credentials of every known origin. Passwords never leave the backend.
pub fn list(paths: &[String]) -> Vec<StoredCredential> {
    known_origins(paths)
        .into_iter()
        .map(|(origin, repositories)| {
            let helper = helper_name(&origin);
            let session = SESSION
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .get(&origin)
                .filter(|entry| entry.bypass_helpers)
                .map(|entry| entry.credential.username.clone());
            let (store, username) = if let Some(username) = session {
                (CredentialStore::Session, Some(username))
            } else if let Some(username) = helper.as_deref().and_then(|name| helper_username(&origin, Some(name))) {
                (CredentialStore::Helper, Some(username))
            } else if let Some(credential) = remembered(&origin) {
                (CredentialStore::Keychain, Some(credential.username))
            } else {
                (CredentialStore::Missing, None)
            };
            StoredCredential { origin, username, store, helper, repositories }
        })
        .collect()
}

/// Replaces the saved credentials of `origin`, in Git's helper when one is configured and in
/// the system keychain otherwise. `previous` is the user name to replace, if any.
pub fn update(origin: &str, previous: Option<&str>, username: &str, password: &str) -> Result<(), String> {
    let (origin, _) = split_url(origin).ok_or_else(|| app_error!("credentials.error.invalidOrigin"))?;
    let valid = |value: &str| !value.is_empty() && !value.contains(['\r', '\n', '\0']);
    if !valid(username) || !valid(password) {
        return Err(app_error!("credentials.error.invalid"));
    }
    if helper_configured(&origin)? {
        if let Some(previous) = previous.filter(|previous| valid(previous)) {
            credential_command("reject", &credential_fields(&origin, Some(previous), None))?;
        }
        credential_command("approve", &credential_fields(&origin, Some(username), Some(password)))?;
        if let Ok(entry) = entry(&origin) {
            let _ = entry.delete_credential();
        }
    } else {
        let credential = Credential { username: username.to_owned(), password: password.to_owned() };
        let json = serde_json::to_string(&credential).map_err(|error| error.to_string())?;
        entry(&origin)?
            .set_password(&json)
            .map_err(|error| app_error!("credentials.error.keychainWrite", error = error))?;
    }
    SESSION.lock().unwrap_or_else(|error| error.into_inner()).remove(&origin);
    Ok(())
}

/// Removes the credentials of `origin` from Git's helper, the system keychain and this session,
/// so the next network command asks for them again.
pub fn remove(origin: &str, username: Option<&str>) -> Result<(), String> {
    let (origin, _) = split_url(origin).ok_or_else(|| app_error!("credentials.error.invalidOrigin"))?;
    if helper_configured(&origin)? {
        let username = username.filter(|user| !user.is_empty() && !user.contains(['\r', '\n', '\0']));
        credential_command("reject", &credential_fields(&origin, username, None))?;
    }
    forget(&origin);
    Ok(())
}

/// Checks the credentials of `origin` by listing the branches of the first remote on it in
/// `paths`. Missing or refused credentials come back as `credentials.error.*`.
pub fn verify(origin: &str, paths: &[String]) -> Result<(), String> {
    let (origin, _) = split_url(origin).ok_or_else(|| app_error!("credentials.error.invalidOrigin"))?;
    for path in paths {
        let root = Path::new(path);
        let Some((remote, _)) = remote_urls(root).into_iter().find(|(_, url)| split_url(url).is_some_and(|(found, _)| found == origin)) else { continue };
        let mut command = crate::repository::git_command(root);
        command.args(["ls-remote", "--heads", &remote]).env("GIT_TERMINAL_PROMPT", "0");
        let output = output(root, &mut command).map_err(|error| app_error!("credentials.error.verifyFailed", error = error))?;
        if output.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(if needs_credentials(&output) { stderr } else { app_error!("credentials.error.verifyFailed", error = stderr) });
    }
    Err(app_error!("credentials.error.noRemote", origin = origin))
}

/// Entry point of askpass mode: `Some(exit code)` when Git started this executable as its
/// `GIT_ASKPASS`, `None` for a normal app launch.
pub fn askpass_main() -> Option<i32> {
    std::env::var_os(ASKPASS_ENV)?;
    let prompt = std::env::args().nth(1).unwrap_or_default();
    let session = std::env::var(SESSION_ENV).ok();
    Some(match answer(&prompt, session.as_deref(), remembered) {
        Some(value) => {
            println!("{value}");
            0
        }
        // No output: Git reports that it could not read the credentials.
        None => 1,
    })
}

fn answer(
    prompt: &str,
    session: Option<&str>,
    remembered: impl Fn(&str) -> Option<Credential>,
) -> Option<String> {
    let (password, rest) = if let Some(rest) = prompt.strip_prefix("Username for '") {
        (false, rest)
    } else if let Some(rest) = prompt.strip_prefix("Password for '") {
        (true, rest)
    } else {
        return None;
    };
    let (origin, user) = split_url(&rest[..rest.rfind('\'')?])?;
    let credential = session
        .and_then(|json| serde_json::from_str::<Vec<SessionCredential>>(json).ok())
        .and_then(|list| list.into_iter().find(|entry| entry.origin == origin))
        .map(|entry| Credential { username: entry.username, password: entry.password })
        .or_else(|| remembered(&origin))?;
    // A URL with a different user name asks for that user's password, not the stored one.
    if user.is_some_and(|user| user != credential.username) {
        return None;
    }
    Some(if password { credential.password } else { credential.username })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins_keep_scheme_host_and_port_only() {
        assert_eq!(
            split_url("https://Gitea.Example.org:3000/team/repo.git"),
            Some(("https://gitea.example.org:3000".into(), None))
        );
        assert_eq!(
            split_url("https://angelo:secret@example.org/repo"),
            Some(("https://example.org".into(), Some("angelo".into())))
        );
        assert_eq!(
            split_url("https://pi.rossi%40example.edu@github.com"),
            Some(("https://github.com".into(), Some("pi.rossi@example.edu".into())))
        );
        for url in ["ssh://git@example.org/repo", "git@example.org:repo", "https://"] {
            assert_eq!(split_url(url), None);
        }
    }

    #[test]
    fn detects_missing_and_rejected_credentials() {
        assert_eq!(
            auth_failure("error: unable to read askpass response\nfatal: could not read Username for 'https://gitea.example.org': terminal prompts disabled"),
            Some(AuthFailure { origin: "https://gitea.example.org".into(), username: None, rejected: false })
        );
        assert_eq!(
            auth_failure("fatal: could not read Password for 'https://angelo@gitea.example.org': terminal prompts disabled"),
            Some(AuthFailure { origin: "https://gitea.example.org".into(), username: Some("angelo".into()), rejected: false })
        );
        assert_eq!(
            auth_failure("remote: Unauthorized\nfatal: Authentication failed for 'https://gitea.example.org/team/repo.git/'"),
            Some(AuthFailure { origin: "https://gitea.example.org".into(), username: None, rejected: true })
        );
        assert_eq!(auth_failure("fatal: unable to access 'https://example.org/': Could not resolve host"), None);
    }

    #[test]
    fn askpass_answers_from_the_session_then_the_keychain() {
        let session = serde_json::to_string(&[SessionCredential {
            origin: "https://gitea.example.org".into(),
            username: "angelo".into(),
            password: "token".into(),
        }])
        .unwrap();
        let none = |_: &str| None;
        assert_eq!(answer("Username for 'https://gitea.example.org': ", Some(&session), none).as_deref(), Some("angelo"));
        assert_eq!(answer("Password for 'https://angelo@gitea.example.org': ", Some(&session), none).as_deref(), Some("token"));
        assert_eq!(answer("Password for 'https://other@gitea.example.org': ", Some(&session), none), None);
        assert_eq!(answer("Username for 'https://elsewhere.org': ", Some(&session), none), None);
        assert_eq!(answer("Enter passphrase for key '/home/a/.ssh/id': ", Some(&session), none), None);
        let keychain = |origin: &str| {
            (origin == "https://elsewhere.org").then(|| Credential { username: "a".into(), password: "b".into() })
        };
        assert_eq!(answer("Password for 'https://a@elsewhere.org': ", None, keychain).as_deref(), Some("b"));
    }

    #[test]
    fn unremembered_credentials_disable_helpers_for_their_origin_only() {
        SESSION.lock().unwrap().insert(
            "https://session.example.org".into(),
            Session { credential: Credential { username: "u".into(), password: "p".into() }, bypass_helpers: true },
        );
        let mut command = Command::new("git");
        prepare(Path::new("."), &mut command);
        SESSION.lock().unwrap().remove("https://session.example.org");
        let env: BTreeMap<String, String> = command
            .get_envs()
            .filter_map(|(key, value)| Some((key.to_str()?.to_owned(), value?.to_str()?.to_owned())))
            .collect();
        let index = env.iter().find(|(_, value)| *value == "credential.https://session.example.org.helper").unwrap().0;
        assert_eq!(env[&index.replace("KEY", "VALUE")], "");
        assert!(env[SESSION_ENV].contains("\"username\":\"u\""));
        assert_eq!(env[ASKPASS_ENV], "1");
    }

    #[test]
    fn rejects_credentials_that_could_break_the_askpass_reply() {
        assert!(save("https://example.org", "user\nname", "p", false).is_err());
        assert!(save("https://example.org", "user", "", false).is_err());
        assert!(save("ssh://example.org", "user", "p", false).is_err());
    }

    #[test]
    fn credential_fields_follow_the_git_protocol() {
        assert_eq!(credential_fields("https://gitea.example.org:3000", Some("angelo"), None), "protocol=https\nhost=gitea.example.org:3000\nusername=angelo\n\n");
        assert_eq!(credential_fields("http://example.org", None, Some("p")), "protocol=http\nhost=example.org\npassword=p\n\n");
    }

    #[test]
    fn reads_the_account_of_a_keychain_item() {
        let text = "keychain: \"/Users/a/Library/Keychains/login.keychain-db\"\nattributes:\n    \"acct\"<blob>=\"angelo\"\n    \"srvr\"<blob>=\"github.com\"\n";
        assert_eq!(keychain_account(text).as_deref(), Some("angelo"));
        assert_eq!(keychain_account("    \"acct\"<blob>=<NULL>\n"), None);
    }

    #[test]
    fn helpers_show_by_their_short_name() {
        for (value, name) in [
            ("osxkeychain", "osxkeychain"),
            ("manager", "manager"),
            ("store --file /home/a/.creds", "store"),
            ("/usr/local/bin/git-credential-manager", "manager"),
            ("C:/Program\\ Files/Git/mingw64/bin/git-credential-manager.exe", "manager"),
            ("!git credential-manager", "manager"),
            ("!/usr/bin/gh auth git-credential", "gh"),
        ] {
            assert_eq!(short_helper_name(value).as_deref(), Some(name), "{value}");
        }
        assert_eq!(short_helper_name(""), None);
    }

    #[test]
    fn cli_helpers_and_their_reset_are_left_out() {
        let entries: Vec<(String, String)> = [
            "credential.helper osxkeychain",
            "credential.https://gitlab.example.org.helper",
            "credential.https://gitlab.example.org.helper !/opt/homebrew/bin/glab auth git-credential",
            "credential.https://github.com.helper !gh auth git-credential",
            "credential.https://work.example.org.helper",
            "credential.https://work.example.org.helper store",
        ]
        .into_iter()
        .filter_map(parse_helper_entry)
        .collect();
        assert_eq!(entries[1], ("https://gitlab.example.org".to_owned(), String::new()));
        assert_eq!(effective_helpers(&entries, "https://gitlab.example.org"), ["osxkeychain"]);
        assert_eq!(effective_helpers(&entries, "https://github.com"), ["osxkeychain"]);
        // An empty entry the user wrote still drops the helpers before it.
        assert_eq!(effective_helpers(&entries, "https://work.example.org"), ["store"]);
        assert_eq!(effective_helpers(&entries[3..4], "https://github.com"), Vec::<String>::new());
    }

    #[test]
    fn config_entries_follow_the_ones_already_on_the_command() {
        let mut command = Command::new("git");
        command.env("GIT_CONFIG_COUNT", "2");
        add_config(&mut command, "a.b", "c");
        add_config(&mut command, "d.e", "");
        let env: BTreeMap<String, String> = command
            .get_envs()
            .filter_map(|(key, value)| Some((key.to_str()?.to_owned(), value?.to_str()?.to_owned())))
            .collect();
        assert_eq!(env["GIT_CONFIG_COUNT"], "4");
        assert_eq!((env["GIT_CONFIG_KEY_2"].as_str(), env["GIT_CONFIG_VALUE_2"].as_str()), ("a.b", "c"));
        assert_eq!((env["GIT_CONFIG_KEY_3"].as_str(), env["GIT_CONFIG_VALUE_3"].as_str()), ("d.e", ""));
    }
}
