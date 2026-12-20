use crate::repository::{Repository, git, git_command, inspect_repository};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneOptions {
    pub branch: Option<String>,
    pub depth: Option<u32>,
    #[serde(default)]
    pub recurse_submodules: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneProgress {
    pub phase: String,
    pub percent: Option<u8>,
    pub received: Option<String>,
    pub speed: Option<String>,
    pub detail: String,
    pub line: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneDestinationStatus {
    pub status: String,
    pub resolved_path: Option<String>,
}

struct ActiveCloneSlot {
    pid: Option<u32>,
    cancelled: Arc<AtomicBool>,
}

static ACTIVE_CLONES: OnceLock<Mutex<HashMap<String, ActiveCloneSlot>>> = OnceLock::new();

fn active_clones() -> &'static Mutex<HashMap<String, ActiveCloneSlot>> {
    ACTIVE_CLONES.get_or_init(Mutex::default)
}

struct ActiveCloneGuard {
    id: Option<String>,
}

impl Drop for ActiveCloneGuard {
    fn drop(&mut self) {
        if let Some(id) = self.id.take() {
            let mut map = active_clones().lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&id);
        }
    }
}

fn kill_process_tree(pid: u32) {
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &format!("-{pid}")])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = Command::new("kill")
            .args(["-KILL", &format!("-{pid}")])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill");
        crate::repository::hide_console_window(&mut command);
        let _ = command
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

pub fn cancel_clone(clone_id: &str) -> bool {
    let pid_to_kill = {
        let map = active_clones().lock().unwrap_or_else(|e| e.into_inner());
        match map.get(clone_id) {
            Some(slot) => {
                slot.cancelled.store(true, Ordering::SeqCst);
                slot.pid
            }
            None => return false,
        }
    };
    if let Some(pid) = pid_to_kill {
        kill_process_tree(pid);
    }
    true
}

fn is_valid_folder_name(name: &str) -> bool {
    let mut components = Path::new(name).components();
    !(name.is_empty()
        || name.trim() != name
        || name.contains(['/', '\\', '\0'])
        || !matches!(components.next(), Some(Component::Normal(_)))
        || components.next().is_some())
}

pub fn check_clone_destination(parent: &Path, name: &str) -> CloneDestinationStatus {
    if !is_valid_folder_name(name) {
        return CloneDestinationStatus {
            status: "invalidName".into(),
            resolved_path: None,
        };
    }
    let Ok(canonical_parent) = crate::repository::canonical(parent) else {
        return CloneDestinationStatus {
            status: "parentMissing".into(),
            resolved_path: None,
        };
    };
    if !canonical_parent.is_dir() {
        return CloneDestinationStatus {
            status: "parentMissing".into(),
            resolved_path: None,
        };
    }
    let target = canonical_parent.join(name);
    let resolved_path = Some(target.to_string_lossy().into_owned());
    if target.exists() {
        CloneDestinationStatus {
            status: "exists".into(),
            resolved_path,
        }
    } else {
        CloneDestinationStatus {
            status: "available".into(),
            resolved_path,
        }
    }
}

fn redact_url_credentials(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(scheme_pos) = rest.find("://") {
        let after_scheme = &rest[scheme_pos + 3..];
        let auth_end = after_scheme
            .find(['/', ' ', '\t', '\'', '"', ')'])
            .unwrap_or(after_scheme.len());
        let authority = &after_scheme[..auth_end];
        if let Some(at_pos) = authority.rfind('@') {
            let userinfo = &authority[..at_pos];
            if let Some(colon_pos) = userinfo.find(':') {
                result.push_str(&rest[..scheme_pos + 3]);
                result.push_str(&userinfo[..colon_pos]);
                result.push_str(":***@");
                result.push_str(&authority[at_pos + 1..]);
                rest = &after_scheme[auth_end..];
                continue;
            }
        }
        result.push_str(&rest[..scheme_pos + 3]);
        rest = after_scheme;
    }
    result.push_str(rest);
    result
}

fn parse_percent(text: &str) -> Option<u8> {
    let idx = text.find('%')?;
    let prefix = &text[..idx];
    let digits: String = prefix
        .chars()
        .rev()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    digits.parse::<u8>().ok().map(|v| v.min(100))
}

fn parse_transfer_stats(text: &str) -> (Option<String>, Option<String>) {
    // e.g. "Receiving objects:  64% (2637/4120), 48.20 MiB | 6.40 MiB/s"
    let Some(after_paren) = text.split_once("), ") else {
        return (None, None);
    };
    let tail = after_paren.1.trim().trim_end_matches(", done.").trim();
    if tail.is_empty() {
        return (None, None);
    }
    if let Some((received, speed)) = tail.split_once('|') {
        let r = received.trim();
        let s = speed.trim();
        (
            (!r.is_empty()).then(|| r.to_owned()),
            (!s.is_empty()).then(|| s.to_owned()),
        )
    } else if tail.contains("/s") {
        (None, Some(tail.to_owned()))
    } else {
        (Some(tail.to_owned()), None)
    }
}

pub fn parse_progress_line(raw: &str, committed: bool) -> Option<CloneProgress> {
    let cleaned = redact_url_credentials(raw.trim());
    if cleaned.is_empty() {
        return None;
    }
    let normalized = cleaned
        .strip_prefix("remote:")
        .map(str::trim)
        .unwrap_or(&cleaned);
    let lower = normalized.to_ascii_lowercase();

    let (phase, percent, received, speed) = if lower.starts_with("cloning into") {
        ("connecting", None, None, None)
    } else if lower.starts_with("enumerating objects") {
        let pct = if lower.contains("done.") {
            Some(100)
        } else {
            parse_percent(normalized)
        };
        ("enumerating", pct, None, None)
    } else if lower.starts_with("counting objects") {
        ("counting", parse_percent(normalized), None, None)
    } else if lower.starts_with("compressing objects") {
        ("compressing", parse_percent(normalized), None, None)
    } else if lower.starts_with("receiving objects") {
        let (r, s) = parse_transfer_stats(normalized);
        ("receiving", parse_percent(normalized), r, s)
    } else if lower.starts_with("resolving deltas") {
        ("resolving", parse_percent(normalized), None, None)
    } else if lower.starts_with("updating files") || lower.starts_with("checking out files") {
        ("updating", parse_percent(normalized), None, None)
    } else if lower.starts_with("submodule") {
        ("submodules", parse_percent(normalized), None, None)
    } else {
        ("output", parse_percent(normalized), None, None)
    };

    Some(CloneProgress {
        phase: phase.into(),
        percent,
        received,
        speed,
        detail: cleaned.clone(),
        line: if committed { Some(cleaned) } else { None },
    })
}

#[cfg(test)]
pub fn clone_repository(url: &str, parent: &Path, name: &str) -> Result<Repository, String> {
    clone_repository_inner(url, parent, name, &CloneOptions::default(), None, |_| {})
}

pub fn clone_repository_streaming<F>(
    url: &str,
    parent: &Path,
    name: &str,
    options: &CloneOptions,
    clone_id: Option<String>,
    on_progress: F,
) -> Result<Repository, String>
where
    F: FnMut(CloneProgress),
{
    clone_repository_inner(url, parent, name, options, clone_id, on_progress)
}

fn clone_repository_inner<F>(
    url: &str,
    parent: &Path,
    name: &str,
    options: &CloneOptions,
    clone_id: Option<String>,
    mut on_progress: F,
) -> Result<Repository, String>
where
    F: FnMut(CloneProgress),
{
    let url = url.trim();
    // Only standard transports: Git's ext/custom remote helpers can execute commands.
    let standard_url = ["https://", "http://", "ssh://", "git://", "file://"]
        .iter()
        .any(|prefix| url.starts_with(prefix));
    let local = Path::new(url).is_absolute();
    let scp = !url.contains("://")
        && !url.contains("::")
        && url.split_once(':').is_some_and(|(host, path)| {
            !host.is_empty() && !host.contains('/') && !path.is_empty()
        });
    if url.is_empty()
        || url.starts_with('-')
        || url.contains(['\0', '\r', '\n'])
        || !(standard_url || local || scp)
    {
        return Err(app_error!("clone.error.invalidUrl"));
    }
    if !is_valid_folder_name(name) {
        return Err(app_error!("clone.error.invalidFolderName"));
    }
    let branch = options
        .branch
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty());
    if let Some(b) = branch {
        if b.starts_with('-') || b.contains(['\0', '\r', '\n']) {
            return Err(app_error!("clone.error.invalidBranch"));
        }
    }
    let depth = options.depth.filter(|d| *d > 0);
    let parent = crate::repository::canonical(parent)
        .map_err(|e| app_error!("clone.error.destinationInaccessible", error = e))?;
    if !parent.is_dir() {
        return Err(app_error!("clone.error.selectDestination"));
    }
    let destination = parent.join(name);
    // Reserve the folder; a failed clone is kept for inspection instead of deleting user data.
    std::fs::create_dir(&destination)
        .map_err(|e| app_error!("clone.error.destinationNotNew", error = e))?;

    let cancelled = Arc::new(AtomicBool::new(false));
    if let Some(ref id) = clone_id {
        let mut map = active_clones().lock().unwrap_or_else(|e| e.into_inner());
        map.insert(
            id.clone(),
            ActiveCloneSlot {
                pid: None,
                cancelled: cancelled.clone(),
            },
        );
    }
    let _guard = ActiveCloneGuard {
        id: clone_id.clone(),
    };

    let mut command = git_command(&parent);
    command.args(["-c", "protocol.ext.allow=never", "clone", "--progress"]);
    if options.recurse_submodules {
        command.arg("--recurse-submodules");
    } else {
        command.arg("--no-recurse-submodules");
    }
    if let Some(b) = branch {
        command.args(["--branch", b]);
    }
    if let Some(d) = depth {
        command.args(["--depth", &d.to_string()]);
    }
    command
        .args(["--", url])
        .arg(&destination)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    if std::env::var_os("GIT_SSH_COMMAND").is_none()
        && std::env::var_os("GIT_SSH").is_none()
        && !git(&parent, &["config", "--get", "core.sshCommand"])?
            .status
            .success()
    {
        command.env("GIT_SSH_COMMAND", "ssh -oBatchMode=yes");
    }
    crate::credentials::prepare_command(&destination, &mut command);

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }

    on_progress(CloneProgress {
        phase: "connecting".into(),
        percent: None,
        received: None,
        speed: None,
        detail: String::new(),
        line: None,
    });

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => {
            let _ = std::fs::remove_dir(&destination);
            return Err(app_error!("clone.error.cloneFailed", error = e));
        }
    };

    let pid = child.id();
    if let Some(ref id) = clone_id {
        let should_kill = {
            let mut map = active_clones().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(slot) = map.get_mut(id) {
                slot.pid = Some(pid);
                slot.cancelled.load(Ordering::SeqCst)
            } else {
                false
            }
        };
        if should_kill {
            kill_process_tree(pid);
        }
    }

    let mut stderr_accum = Vec::new();
    if let Some(mut stderr) = child.stderr.take() {
        let mut buf = [0u8; 2048];
        let mut pending = Vec::new();
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut last_phase = String::from("connecting");
        let mut last_percent: Option<u8> = None;

        while let Ok(n) = stderr.read(&mut buf) {
            if n == 0 {
                break;
            }
            stderr_accum.extend_from_slice(&buf[..n]);
            for &byte in &buf[..n] {
                if byte == b'\r' || byte == b'\n' {
                    if !pending.is_empty() {
                        let committed = byte == b'\n';
                        let segment = String::from_utf8_lossy(&pending);
                        if let Some(progress) = parse_progress_line(&segment, committed) {
                            let important = committed
                                || progress.phase != last_phase
                                || progress.percent != last_percent
                                || last_emit.elapsed() >= Duration::from_millis(80);
                            if important {
                                last_phase = progress.phase.clone();
                                last_percent = progress.percent;
                                last_emit = Instant::now();
                                on_progress(progress);
                            }
                        }
                        pending.clear();
                    }
                } else {
                    pending.push(byte);
                }
            }
        }
        if !pending.is_empty() {
            let segment = String::from_utf8_lossy(&pending);
            if let Some(progress) = parse_progress_line(&segment, true) {
                on_progress(progress);
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| app_error!("clone.error.cloneFailed", error = e))?;

    if cancelled.load(Ordering::SeqCst) {
        let _ = std::fs::remove_dir_all(&destination);
        return Err(app_error!("clone.error.cancelled"));
    }

    if !status.success() {
        let stderr_text = String::from_utf8_lossy(&stderr_accum);
        if let Some(auth_err) = crate::credentials::map_auth_error(&stderr_text) {
            // Git leaves the reserved folder empty: free the name so the retry with credentials can use it.
            let _ = std::fs::remove_dir(&destination);
            return Err(auth_err);
        }
        // In interactive UI clones, free an empty folder (e.g. unreachable host / bad SSH key)
        // so the user can fix the URL and retry without manual cleanup; non-empty folders stay intact.
        if clone_id.is_some() {
            let _ = std::fs::remove_dir(&destination);
        }
        let detail = stderr_text.replace(url, "[URL]");
        return Err(app_error!("clone.error.failed", detail = detail.trim()));
    }

    inspect_repository(&destination)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    #[test]
    fn clones_local_repository_and_never_overwrites_existing_destination() {
        let source = Fixture::new("clone-source");
        source.write("file", "contents");
        let head = source.commit("first");
        let parent = Fixture::new("clone-parent");
        let cloned = clone_repository(source.0.to_str().unwrap(), &parent.0, "progetto è").unwrap();
        assert_eq!(cloned.head.as_deref(), Some(head.as_str()));
        assert_eq!(
            std::fs::read_to_string(Path::new(&cloned.path).join("file")).unwrap(),
            "contents"
        );
        assert!(clone_repository(source.0.to_str().unwrap(), &parent.0, "progetto è").is_err());
        for name in ["", "..", "../escape", "/absolute", "dir/file"] {
            assert!(clone_repository(source.0.to_str().unwrap(), &parent.0, name).is_err());
        }
        for url in ["-option", "ext::sh -c true", "custom::url", "https://a\nb"] {
            assert!(clone_repository(url, &parent.0, "invalid").is_err());
        }
        assert!(!parent.0.join("invalid").exists());
        // `/nonexistent-gitilla-source` is not an absolute path on Windows, so the validation
        // rejects it before Git runs and no destination folder is created.
        let missing = if cfg!(windows) {
            "C:\\nonexistent-gitilla-source"
        } else {
            "/nonexistent-gitilla-source"
        };
        assert!(clone_repository(missing, &parent.0, "failed").is_err());
        assert!(parent.0.join("failed").is_dir());
    }

    #[test]
    fn parses_git_clone_progress_lines_and_redacts_passwords() {
        let receiving = parse_progress_line(
            "Receiving objects:  64% (2637/4120), 48.20 MiB | 6.40 MiB/s",
            false,
        )
        .unwrap();
        assert_eq!(receiving.phase, "receiving");
        assert_eq!(receiving.percent, Some(64));
        assert_eq!(receiving.received.as_deref(), Some("48.20 MiB"));
        assert_eq!(receiving.speed.as_deref(), Some("6.40 MiB/s"));
        assert_eq!(receiving.line, None);

        let counting = parse_progress_line("remote: Counting objects: 100% (4120/4120), done.", true).unwrap();
        assert_eq!(counting.phase, "counting");
        assert_eq!(counting.percent, Some(100));
        assert!(counting.line.is_some());

        let resolving = parse_progress_line("Resolving deltas:  85% (1200/1411)", false).unwrap();
        assert_eq!(resolving.phase, "resolving");
        assert_eq!(resolving.percent, Some(85));

        let redacted = parse_progress_line(
            "fatal: repository 'https://alice:s3cr3t@example.com/repo.git/' not found",
            true,
        )
        .unwrap();
        assert!(!redacted.detail.contains("s3cr3t"));
        assert!(redacted.detail.contains("alice:***@example.com"));
    }

    #[test]
    fn streams_progress_and_checks_destination_status() {
        let source = Fixture::new("clone-stream-source");
        source.write("README.md", "hello");
        source.commit("init");
        let parent = Fixture::new("clone-stream-parent");

        let available = check_clone_destination(&parent.0, "fresh");
        assert_eq!(available.status, "available");
        assert_eq!(check_clone_destination(&parent.0, "../bad").status, "invalidName");

        let mut events = Vec::new();
        let cloned = clone_repository_streaming(
            source.0.to_str().unwrap(),
            &parent.0,
            "fresh",
            &CloneOptions {
                branch: None,
                depth: Some(1),
                recurse_submodules: false,
            },
            Some("test-stream-1".into()),
            |event| events.push(event),
        )
        .unwrap();
        assert_eq!(
            Path::new(&cloned.path).file_name().and_then(|s| s.to_str()),
            Some("fresh")
        );
        assert!(events.iter().any(|e| e.phase == "connecting"));
        assert_eq!(check_clone_destination(&parent.0, "fresh").status, "exists");
    }
}
