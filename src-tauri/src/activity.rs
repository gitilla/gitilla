use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::{Instant, SystemTime, UNIX_EPOCH},
};

const LIMIT: usize = 500;
const TRACE_LIMIT: u64 = 2 * 1024 * 1024;
static NEXT: AtomicU64 = AtomicU64::new(1);
static LOG: OnceLock<Mutex<VecDeque<Entry>>> = OnceLock::new();
fn log() -> &'static Mutex<VecDeque<Entry>> {
    LOG.get_or_init(Mutex::default)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hook {
    name: String,
    exit_code: Option<i64>,
    duration_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    id: u64,
    path: String,
    operation: String,
    started_at: u64,
    duration_ms: Option<u64>,
    status: String,
    exit_code: Option<i32>,
    output: String,
    hooks: Vec<Hook>,
    hooks_available: bool,
    truncated: bool,
    #[serde(skip)]
    trace: Option<PathBuf>,
}

fn operation(command: &Command) -> Option<String> {
    let mut args = command.get_args();
    while let Some(arg) = args.next() {
        if arg == "-C" || arg == "-c" {
            args.next();
            continue;
        }
        let op = arg.to_str()?;
        if !matches!(
            op,
            "add"
                | "apply"
                | "branch"
                | "checkout"
                | "cherry-pick"
                | "clone"
                | "commit"
                | "fetch"
                | "merge"
                | "pull"
                | "push"
                | "rebase"
                | "reset"
                | "restore"
                | "revert"
                | "rm"
                | "stash"
                | "switch"
                | "tag"
                | "update-index"
                | "update-ref"
        ) {
            return None;
        }
        let rest: Vec<_> = args.collect();
        if (op == "stash" && rest.iter().any(|a| *a == "list" || *a == "show"))
            || ((op == "branch" || op == "tag")
                && (rest.is_empty()
                    || rest
                        .iter()
                        .any(|a| *a == "--list" || *a == "-l" || *a == "--show-current")))
        {
            return None;
        }
        return Some(format!("git {op}"));
    }
    None
}

fn hooks(path: &Path) -> (Vec<Hook>, bool, bool) {
    let Ok(file) = fs::File::open(path) else {
        return (vec![], false, false);
    };
    let mut bytes = Vec::new();
    if file.take(TRACE_LIMIT + 1).read_to_end(&mut bytes).is_err() {
        return (vec![], false, false);
    }
    let truncated = bytes.len() as u64 > TRACE_LIMIT;
    let mut result: Vec<Hook> = Vec::new();
    let mut children = HashMap::new();
    let mut available = false;
    for line in bytes.split(|b| *b == b'\n') {
        let Ok(event) = serde_json::from_slice::<serde_json::Value>(line) else {
            continue;
        };
        available = true;
        let key = (
            event["sid"].as_str().unwrap_or("").to_owned(),
            event["child_id"].as_u64().unwrap_or(u64::MAX),
        );
        if event["event"] == "child_start" && event["child_class"] == "hook" && result.len() < 128 {
            if let Some(name) = event["hook_name"].as_str() {
                children.insert(key, result.len());
                result.push(Hook {
                    name: name.into(),
                    exit_code: None,
                    duration_ms: None,
                });
            }
        } else if event["event"] == "child_exit" {
            if let Some(index) = children.get(&key) {
                let hook = &mut result[*index];
                hook.exit_code = event["code"].as_i64();
                hook.duration_ms = event["t_rel"]
                    .as_f64()
                    .map(|seconds| (seconds.max(0.0) * 1000.0) as u64);
            }
        }
    }
    (result, available, truncated)
}

fn diagnostics(bytes: &[u8]) -> String {
    redact(&String::from_utf8_lossy(&bytes[..bytes.len().min(8192)]))
}

/// Hides the credentials of every `scheme://user:secret@host` in `text`.
pub fn redact(text: &str) -> String {
    let mut text = text.to_owned();
    let mut offset = 0;
    while let Some(scheme) = text[offset..].find("://") {
        let start = offset + scheme + 3;
        let end = text[start..]
            .find(|c: char| c.is_whitespace() || matches!(c, '/' | '?' | '#' | '\'' | '"'))
            .map(|end| start + end)
            .unwrap_or(text.len());
        if let Some(at) = text[start..end].rfind('@') {
            text.replace_range(start..start + at, "[redacted]");
            offset = start + "[redacted]@".len();
        } else {
            offset = end;
        }
    }
    text
}

pub struct Capture {
    id: u64,
    operation: String,
    path: String,
    started: Instant,
    directory: Option<PathBuf>,
    finished: bool,
}

impl Capture {
    pub fn start(path: &Path, command: &mut Command) -> Option<Self> {
        let operation = operation(command)?;
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let started_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let directory = std::env::temp_dir().join(format!(
            "gitilla-activity-{}-{started_at}-{id}",
            std::process::id()
        ));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        let directory = if std::env::var_os("GIT_TRACE2_EVENT").is_none() {
            builder.create(&directory).ok().map(|_| directory)
        } else {
            None
        };
        let trace = directory.as_ref().map(|p| p.join("trace.json"));
        if let Some(trace) = &trace {
            command.env("GIT_TRACE2_EVENT", trace);
        }
        let path = crate::repository::canonical(path)
            .unwrap_or_else(|_| path.into())
            .to_string_lossy()
            .into_owned();
        if let Ok(mut entries) = log().lock() {
            entries.push_back(Entry {
                id,
                path: path.clone(),
                operation: operation.clone(),
                started_at,
                duration_ms: None,
                status: "running".into(),
                exit_code: None,
                output: String::new(),
                hooks: vec![],
                hooks_available: false,
                truncated: false,
                trace,
            });
            while entries.len() > LIMIT {
                entries.pop_front();
            }
        }
        Some(Self {
            id,
            operation,
            path,
            started: Instant::now(),
            directory,
            finished: false,
        })
    }

    pub fn finish(mut self, output: &Output) {
        // Keep diagnostics, not diffs, commit messages, argument values or raw Trace2 events.
        let stderr = diagnostics(&output.stderr);
        self.complete(
            if output.status.success() {
                "success"
            } else {
                "error"
            },
            output.status.code(),
            &stderr,
            output.stderr.len() > 8192,
        );
    }

    fn complete(&mut self, status: &str, code: Option<i32>, output: &str, truncated: bool) {
        let duration = self.started.elapsed().as_millis() as u64;
        // The diagnostics log keeps failures and slow operations past a restart; the panel
        // above only lives for this session.
        let level = if status == "success" {
            crate::diagnostics::Level::Perf
        } else {
            crate::diagnostics::Level::Error
        };
        let exit = code.map(|c| format!(", exit code {c}")).unwrap_or_default();
        let detail = if status == "success" || output.is_empty() {
            String::new()
        } else {
            format!("\n{output}")
        };
        crate::diagnostics::write(
            level,
            &self.operation,
            &format!("{status}{exit} in {}{detail}", self.path),
            Some(duration),
        );
        let trace = self
            .directory
            .as_ref()
            .map(|p| hooks(&p.join("trace.json")));
        if let Ok(mut entries) = log().lock() {
            if let Some(entry) = entries.iter_mut().find(|entry| entry.id == self.id) {
                entry.status = status.into();
                entry.exit_code = code;
                entry.output = output.into();
                entry.duration_ms = Some(duration);
                entry.truncated = truncated;
                if let Some((hooks, available, truncated)) = trace {
                    entry.hooks = hooks;
                    entry.hooks_available = available;
                    entry.truncated |= truncated;
                }
                entry.trace = None;
            }
        }
        self.finished = true;
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        if !self.finished {
            self.complete(
                "error",
                None,
                "Operazione Git interrotta prima di ricevere un esito.",
                false,
            );
        }
        if let Some(directory) = &self.directory {
            let _ = fs::remove_dir_all(directory);
        }
    }
}

pub fn output(path: &Path, command: &mut Command) -> io::Result<Output> {
    let capture = Capture::start(path, command);
    let result = command.output();
    if let (Some(capture), Ok(output)) = (capture, &result) {
        capture.finish(output);
    }
    result
}

pub fn read(path: &Path) -> Result<Vec<Entry>, String> {
    let path = crate::repository::canonical(path)
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .into_owned();
    let mut entries: Vec<_> = log()
        .lock()
        .map_err(|e| e.to_string())?
        .iter()
        .rev()
        .filter(|entry| entry.path == path)
        .cloned()
        .collect();
    for entry in &mut entries {
        if let Some(trace) = &entry.trace {
            let (hooks, available, truncated) = hooks(trace);
            entry.hooks = hooks;
            entry.hooks_available = available;
            entry.truncated = truncated;
        }
    }
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trace_matches_hook_children_by_session_and_bounds_diagnostics() {
        let f = crate::test_support::Fixture::new("activity-trace");
        let path = f.0.join("trace.json");
        fs::write(&path, concat!(
            "not json\n",
            r#"{"event":"child_start","sid":"parent","child_id":0,"child_class":"hook","hook_name":"pre-commit"}"#, "\n",
            r#"{"event":"child_start","sid":"nested","child_id":0,"child_class":"hook","hook_name":"post-commit"}"#, "\n",
            r#"{"event":"child_exit","sid":"nested","child_id":0,"code":0,"t_rel":0.02}"#, "\n",
            r#"{"event":"child_exit","sid":"parent","child_id":0,"code":1,"t_rel":0.03}"#, "\n"
        )).unwrap();
        let (hooks, available, truncated) = hooks(&path);
        assert!(available);
        assert!(!truncated);
        assert_eq!(hooks[0].exit_code, Some(1));
        assert_eq!(hooks[0].duration_ms, Some(30));
        assert_eq!(hooks[1].exit_code, Some(0));
        assert!(!diagnostics(b"fatal: https://user:secret@example.test/repo").contains("secret"));
        assert_eq!(diagnostics(&vec![b'x'; 9000]).len(), 8192);
    }

    #[test]
    #[cfg(unix)]
    fn records_real_successful_and_failed_hooks_without_changing_hooks_or_logging_arguments() {
        use std::os::unix::fs::PermissionsExt;
        let f = crate::test_support::Fixture::new("activity");
        f.write("file", "base");
        f.run(&["add", "file"]);
        let hook = f.0.join(".git/hooks/pre-commit");
        fs::write(
            &hook,
            "#!/bin/sh\nprintf 'hook diagnostic\\n' >&2\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).unwrap();
        let before = fs::read(&hook).unwrap();
        let result = crate::commit::create_commit(&f.0, "private message", "secret description", false);
        assert!(result.is_err());
        let entries = read(&f.0).unwrap();
        let entry = entries
            .iter()
            .find(|e| e.operation == "git commit")
            .unwrap();
        assert_eq!(entry.status, "error");
        assert!(entry.output.contains("hook diagnostic"));
        assert!(
            entry
                .hooks
                .iter()
                .any(|h| h.name == "pre-commit" && h.exit_code == Some(1))
        );
        assert_eq!(fs::read(&hook).unwrap(), before);
        assert!(
            !serde_json::to_string(entry)
                .unwrap()
                .contains("secret description")
        );
        fs::write(&hook, "#!/bin/sh\nexit 0\n").unwrap();
        crate::commit::create_commit(&f.0, "success", "", false).unwrap();
        let entries = read(&f.0).unwrap();
        let entry = entries
            .iter()
            .find(|e| e.operation == "git commit")
            .unwrap();
        assert_eq!(entry.status, "success");
        assert!(entry.hooks.iter().any(|h| h.exit_code == Some(0)));
        assert!(entry.trace.is_none());
        assert!(
            !read(&crate::test_support::Fixture::new("activity-other").0)
                .unwrap()
                .iter()
                .any(|e| e.id == entry.id)
        );
    }
}
