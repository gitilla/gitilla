use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

// One plain-text file that survives restarts: app errors, panics, failed Git operations and
// slow commands always; every timing only with extended logging. It rotates into a single
// previous file so the two never take more than 2 × LIMIT on disk.
const LIMIT: u64 = 1024 * 1024;
const MESSAGE_LIMIT: usize = 4096;
/// Commands and Git operations at least this slow are recorded even without extended logging.
pub const SLOW_MS: u64 = 1000;
const FILE: &str = "gitilla.log";
const PREVIOUS: &str = "gitilla.1.log";
const SETTINGS: &str = "logging.json";

static EXTENDED: AtomicBool = AtomicBool::new(false);
static STATE: OnceLock<Mutex<State>> = OnceLock::new();

struct State {
    directory: PathBuf,
    settings: PathBuf,
}

#[derive(Default, Deserialize, Serialize)]
struct Settings {
    extended: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    extended: bool,
    path: String,
    bytes: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientEntry {
    level: String,
    category: String,
    message: String,
    duration_ms: Option<u64>,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Level {
    Error,
    Warn,
    Info,
    Perf,
    Debug,
}

impl Level {
    fn name(self) -> &'static str {
        match self {
            Level::Error => "ERROR",
            Level::Warn => "WARN",
            Level::Info => "INFO",
            Level::Perf => "PERF",
            Level::Debug => "DEBUG",
        }
    }
}

pub fn extended() -> bool {
    EXTENDED.load(Ordering::Relaxed)
}

/// Sets the log folder and reads the saved level, then marks the start of a session.
pub fn init(directory: PathBuf, config: PathBuf) {
    let settings = config.join(SETTINGS);
    let saved: Settings = fs::read(&settings)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    EXTENDED.store(saved.extended, Ordering::Relaxed);
    let _ = STATE.set(Mutex::new(State {
        directory,
        settings,
    }));
    write(
        Level::Info,
        "app",
        &format!(
            "Gitilla {} started on {} {}{}",
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS,
            std::env::consts::ARCH,
            if extended() { " (extended logging)" } else { "" }
        ),
        None,
    );
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|l| format!(" at {}:{}", l.file(), l.line()))
            .unwrap_or_default();
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "panic".into());
        write(Level::Error, "panic", &format!("{payload}{location}"), None);
        previous(info);
    }));
}

/// Whether an entry of this level and duration belongs in the log at the current setting.
fn wanted(level: Level, duration_ms: Option<u64>) -> bool {
    match level {
        Level::Error | Level::Warn | Level::Info => true,
        Level::Perf => extended() || duration_ms.is_some_and(|ms| ms >= SLOW_MS),
        Level::Debug => extended(),
    }
}

pub fn write(level: Level, category: &str, message: &str, duration_ms: Option<u64>) {
    if !wanted(level, duration_ms) {
        return;
    }
    let Some(state) = STATE.get() else {
        return;
    };
    let Ok(state) = state.lock() else {
        return;
    };
    let line = line(now_ms(), level, category, message, duration_ms);
    let _ = append(&state.directory, &line);
}

fn line(at: u64, level: Level, category: &str, message: &str, duration_ms: Option<u64>) -> String {
    let mut message = crate::activity::redact(message.trim());
    if message.len() > MESSAGE_LIMIT {
        let mut end = MESSAGE_LIMIT;
        while !message.is_char_boundary(end) {
            end -= 1;
        }
        message.truncate(end);
        message.push_str(" […]");
    }
    // Continuation lines are indented so each entry still starts with its timestamp.
    let message = message.replace("\r\n", "\n").replace('\n', "\n    ");
    let duration = duration_ms.map(|ms| format!(" ({ms} ms)")).unwrap_or_default();
    format!(
        "{} {:<5} [{}]{duration} {message}\n",
        timestamp(at),
        level.name(),
        category.replace(|c: char| c.is_whitespace() || c == ']', "_")
    )
}

fn append(directory: &Path, line: &str) -> io::Result<()> {
    fs::create_dir_all(directory)?;
    let path = directory.join(FILE);
    if fs::metadata(&path).is_ok_and(|m| m.len() + line.len() as u64 > LIMIT) {
        // Windows cannot rename over an existing file.
        let previous = directory.join(PREVIOUS);
        let _ = fs::remove_file(&previous);
        fs::rename(&path, &previous)?;
    }
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?
        .write_all(line.as_bytes())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// UTC ISO 8601 with milliseconds, without pulling in a date crate.
fn timestamp(ms: u64) -> String {
    let days = (ms / 86_400_000) as i64;
    let rest = ms % 86_400_000;
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rest / 3_600_000,
        rest / 60_000 % 60,
        rest / 1000 % 60,
        rest % 1000
    )
}

fn directory() -> Result<PathBuf, String> {
    STATE
        .get()
        .and_then(|state| state.lock().ok())
        .map(|state| state.directory.clone())
        .ok_or_else(|| app_error!("diagnostics.error.unavailable"))
}

/// The current log file, created if nothing was written yet so it can always be opened.
pub fn path() -> Result<PathBuf, String> {
    let directory = directory()?;
    let path = directory.join(FILE);
    if !path.exists() {
        fs::create_dir_all(&directory)
            .and_then(|_| fs::File::create(&path).map(|_| ()))
            .map_err(|e| app_error!("diagnostics.error.createFailed", error = e))?;
    }
    Ok(path)
}

pub fn info() -> Result<Info, String> {
    let directory = directory()?;
    let size = |name| fs::metadata(directory.join(name)).map_or(0, |m| m.len());
    Ok(Info {
        extended: extended(),
        path: directory.join(FILE).to_string_lossy().into_owned(),
        bytes: size(PREVIOUS) + size(FILE),
    })
}

pub fn set_extended(value: bool) -> Result<(), String> {
    let settings = STATE
        .get()
        .and_then(|state| state.lock().ok())
        .map(|state| state.settings.clone())
        .ok_or_else(|| app_error!("diagnostics.error.unavailable"))?;
    if let Some(parent) = settings.parent() {
        fs::create_dir_all(parent).map_err(|e| app_error!("diagnostics.error.saveLevelFailed", error = e))?;
    }
    fs::write(&settings, serde_json::to_vec(&Settings { extended: value }).unwrap_or_default())
        .map_err(|e| app_error!("diagnostics.error.saveLevelFailed", error = e))?;
    EXTENDED.store(value, Ordering::Relaxed);
    write(
        Level::Info,
        "app",
        if value { "Extended logging enabled" } else { "Extended logging disabled" },
        None,
    );
    Ok(())
}

pub fn record(entries: Vec<ClientEntry>) {
    for entry in entries.into_iter().take(200) {
        let level = match entry.level.as_str() {
            "error" => Level::Error,
            "warn" => Level::Warn,
            "perf" => Level::Perf,
            "debug" => Level::Debug,
            _ => Level::Info,
        };
        write(level, &entry.category, &entry.message, entry.duration_ms);
    }
}

/// Copies the previous and the current file, oldest first, into one file at `target`.
pub fn export(target: &Path) -> Result<(), String> {
    let directory = directory()?;
    let mut bytes = Vec::new();
    for name in [PREVIOUS, FILE] {
        if let Ok(content) = fs::read(directory.join(name)) {
            bytes.extend(content);
        }
    }
    fs::write(target, bytes).map_err(|e| app_error!("diagnostics.error.exportFailed", error = e))
}

/// Suggested export name, e.g. `gitilla-log-20261024-073000.log`.
pub fn export_name() -> String {
    let stamp = timestamp(now_ms());
    format!(
        "gitilla-log-{}-{}.log",
        stamp[..10].replace('-', ""),
        stamp[11..19].replace(':', "")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_utc_timestamps_and_multiline_redacted_messages() {
        assert_eq!(timestamp(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(timestamp(1_792_830_600_123), "2026-10-24T08:30:00.123Z");
        assert_eq!(timestamp(951_782_400_000), "2000-02-29T00:00:00.000Z");
        let text = line(
            0,
            Level::Error,
            "git push",
            "fatal: https://user:secret@example.test/repo\r\nsecond",
            Some(12),
        );
        assert_eq!(
            text,
            "1970-01-01T00:00:00.000Z ERROR [git_push] (12 ms) fatal: https://[redacted]@example.test/repo\n    second\n"
        );
        let long = line(0, Level::Debug, "x", &"è".repeat(MESSAGE_LIMIT), None);
        assert!(long.len() < MESSAGE_LIMIT + 64);
    }

    #[test]
    fn rotates_into_one_previous_file() {
        let f = crate::test_support::Fixture::new("diagnostics-rotate");
        let big = "x".repeat(LIMIT as usize - 5);
        append(&f.0, &big).unwrap();
        append(&f.0, "next line\n").unwrap();
        append(&f.0, "last line\n").unwrap();
        assert!(fs::read_to_string(f.0.join(PREVIOUS)).unwrap() == big);
        assert_eq!(
            fs::read_to_string(f.0.join(FILE)).unwrap(),
            "next line\nlast line\n"
        );
    }

    #[test]
    fn normal_level_keeps_errors_and_slow_timings_only() {
        EXTENDED.store(false, Ordering::Relaxed);
        assert!(wanted(Level::Error, None));
        assert!(wanted(Level::Perf, Some(SLOW_MS)));
        assert!(!wanted(Level::Perf, Some(SLOW_MS - 1)));
        assert!(!wanted(Level::Debug, None));
    }
}
