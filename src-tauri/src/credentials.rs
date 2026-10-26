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
    prepare(command);
    let mut output = crate::activity::output(root, command)?;
    if !output.status.success() {
        if let Some(failure) = auth_failure(&String::from_utf8_lossy(&output.stderr)) {
            if failure.rejected {
                forget(&failure.origin);
            }
            let username = failure.username.unwrap_or_default();
            output.stderr = if failure.rejected {
                app_error!("credentials.error.rejected", origin = failure.origin, username = username)
            } else {
                app_error!("credentials.error.required", origin = failure.origin, username = username)
            }
            .into_bytes();
        }
    }
    Ok(output)
}

/// Whether `output` failed only because of HTTPS credentials (see `output`).
pub fn needs_credentials(output: &Output) -> bool {
    String::from_utf8_lossy(&output.stderr).contains("\"key\":\"credentials.error.")
}

fn prepare(command: &mut Command) {
    // Replaces any inherited askpass too: editors export their own in their terminals, and it
    // cannot answer once the app runs outside them.
    if let Ok(executable) = std::env::current_exe() {
        command.env("GIT_ASKPASS", executable).env(ASKPASS_ENV, "1");
    }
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
    // asked not to remember. Environment entries keep the command line untouched.
    let mut count: usize = std::env::var("GIT_CONFIG_COUNT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    for (origin, _) in session.iter().filter(|(_, entry)| entry.bypass_helpers) {
        command
            .env(format!("GIT_CONFIG_KEY_{count}"), format!("credential.{origin}.helper"))
            .env(format!("GIT_CONFIG_VALUE_{count}"), "");
        count += 1;
    }
    command.env("GIT_CONFIG_COUNT", count.to_string());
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

/// Whether Git has a credential helper for `origin`, such as the system keychain.
fn helper_configured(origin: &str) -> Result<bool, String> {
    let output = crate::repository::git(
        &std::env::temp_dir(),
        &["config", "--get-urlmatch", "credential.helper", origin],
    )?;
    Ok(output.status.success() && !String::from_utf8_lossy(&output.stdout).trim().is_empty())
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
        prepare(&mut command);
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
}
