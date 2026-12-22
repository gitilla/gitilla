//! Explanations already generated, kept on disk so reopening the dialog costs nothing.
//!
//! The key is the hash of the whole prompt plus the provider choice. The prompt contains
//! the instructions, the output rules and the commits with their diffs, so any change to
//! what the AI reads produces a different key and the old reply is simply never read.
//! A commit SHA identifies immutable content, so there is nothing to expire: entries only
//! leave when the cache is full or emptied on request.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fmt::Write as _,
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

// Bumped when the on-disk format or the prompt layout changes shape; older entries then
// stop matching instead of being parsed as something they are not.
const FORMAT: u32 = 1;
const MAX_ENTRIES: usize = 300;
const MAX_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    format: u32,
    key: String,
    created_at: u64,
    provider: String,
    model: String,
    commit_count: usize,
    text: String,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheInfo {
    pub entries: usize,
    pub bytes: u64,
}

/// A distinct prompt and provider choice get a distinct key, so a hit is always the same
/// answer that a new request would have produced.
pub fn key(provider: &str, model: &str, reasoning: &str, prompt: &str) -> String {
    let mut hash = Sha256::new();
    for part in [provider, model, reasoning, prompt] {
        hash.update(part.as_bytes());
        // A separator keeps "ab" + "c" apart from "a" + "bc".
        hash.update([0]);
    }
    let digest = hash.finalize();
    let bytes: &[u8] = digest.as_ref();
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// A missing, unreadable or outdated file is a miss: the caller then asks the provider.
pub fn read(dir: &Path, key: &str) -> Option<String> {
    let raw = fs::read_to_string(entry_path(dir, key)).ok()?;
    let entry: Entry = serde_json::from_str(&raw).ok()?;
    (entry.format == FORMAT && entry.key == key && !entry.text.trim().is_empty())
        .then_some(entry.text)
}

/// Best effort on purpose: a full disk or a read-only cache directory must not fail a
/// request the provider already answered.
pub fn write(dir: &Path, key: &str, text: &str, provider: &str, model: &str, commit_count: usize) {
    let entry = Entry {
        format: FORMAT,
        key: key.to_owned(),
        created_at: now(),
        provider: provider.to_owned(),
        model: model.to_owned(),
        commit_count,
        text: text.to_owned(),
    };
    let Ok(body) = serde_json::to_vec(&entry) else {
        return;
    };
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    // Written beside the target and renamed, so an interrupted write never leaves a
    // half entry that would be read back as a valid reply.
    let target = entry_path(dir, key);
    let staging = target.with_extension("json.tmp");
    let mut file = match fs::File::create(&staging) {
        Ok(file) => file,
        Err(_) => return,
    };
    if file.write_all(&body).is_err() || file.flush().is_err() {
        let _ = fs::remove_file(&staging);
        return;
    }
    drop(file);
    if fs::rename(&staging, &target).is_err() {
        let _ = fs::remove_file(&staging);
        return;
    }
    prune(dir);
}

pub fn info(dir: &Path) -> CacheInfo {
    let mut info = CacheInfo {
        entries: 0,
        bytes: 0,
    };
    for (_, bytes) in entries(dir) {
        info.entries += 1;
        info.bytes += bytes;
    }
    info
}

pub fn clear(dir: &Path) -> Result<usize, String> {
    let files: Vec<_> = entries(dir).into_iter().map(|(path, _)| path).collect();
    let mut removed = 0;
    for path in files {
        fs::remove_file(&path)
            .map_err(|error| app_error!("commitExplanation.error.cacheClearFailed", error = error))?;
        removed += 1;
    }
    Ok(removed)
}

/// Oldest entries go first, until both the entry count and the size fit again.
fn prune(dir: &Path) {
    let mut files = entries(dir);
    let mut bytes: u64 = files.iter().map(|(_, size)| size).sum();
    if files.len() <= MAX_ENTRIES && bytes <= MAX_BYTES {
        return;
    }
    files.sort_by_key(|(path, _)| modified(path));
    let mut removable = files.len().saturating_sub(MAX_ENTRIES);
    for (path, size) in files {
        if bytes <= MAX_BYTES && removable == 0 {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            bytes = bytes.saturating_sub(size);
            removable = removable.saturating_sub(1);
        }
    }
}

fn entries(dir: &Path) -> Vec<(PathBuf, u64)> {
    let Ok(listing) = fs::read_dir(dir) else {
        return Vec::new();
    };
    listing
        .flatten()
        .filter(|item| {
            item.path()
                .extension()
                .is_some_and(|extension| extension == "json")
        })
        .filter_map(|item| {
            let metadata = item.metadata().ok()?;
            metadata.is_file().then_some((item.path(), metadata.len()))
        })
        .collect()
}

fn modified(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |age| age.as_millis() as u64)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |age| age.as_millis() as u64)
}

fn entry_path(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("{key}.json"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static FIXTURE_ID: AtomicU64 = AtomicU64::new(0);

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "gitilla-explanation-cache-{}-{}-{}",
                std::process::id(),
                now(),
                FIXTURE_ID.fetch_add(1, Ordering::Relaxed)
            ));
            Self(path.join("explanations"))
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.0.parent().unwrap());
        }
    }

    #[test]
    fn round_trips_an_entry() {
        let f = Fixture::new();
        let key = key("codex", "", "", "prompt");
        assert!(read(&f.0, &key).is_none());
        write(&f.0, &key, "Spiegazione.", "codex", "", 2);
        assert_eq!(read(&f.0, &key).as_deref(), Some("Spiegazione."));
        let info = info(&f.0);
        assert_eq!(info.entries, 1);
        assert!(info.bytes > 0);
        assert_eq!(clear(&f.0).unwrap(), 1);
        assert_eq!(self::info(&f.0).entries, 0);
    }

    #[test]
    fn the_key_covers_everything_that_changes_the_reply() {
        let base = key("codex", "", "", "prompt");
        assert_eq!(base, key("codex", "", "", "prompt"));
        for other in [
            key("openrouter", "", "", "prompt"),
            key("codex", "gpt-5", "", "prompt"),
            key("codex", "", "high", "prompt"),
            key("codex", "", "", "prompt 2"),
        ] {
            assert_ne!(base, other);
        }
        // Adjacent fields must not be able to swap into the same key.
        assert_ne!(key("ab", "c", "", ""), key("a", "bc", "", ""));
        assert_eq!(base.len(), 64);
    }

    #[test]
    fn entries_with_another_format_or_key_are_misses() {
        let f = Fixture::new();
        let key = key("codex", "", "", "prompt");
        fs::create_dir_all(&f.0).unwrap();
        let stale = Entry {
            format: FORMAT + 1,
            key: key.clone(),
            created_at: now(),
            provider: "codex".into(),
            model: String::new(),
            commit_count: 1,
            text: "vecchia".into(),
        };
        fs::write(entry_path(&f.0, &key), serde_json::to_vec(&stale).unwrap()).unwrap();
        assert!(read(&f.0, &key).is_none());
        fs::write(entry_path(&f.0, &key), b"not json").unwrap();
        assert!(read(&f.0, &key).is_none());
    }

    #[test]
    fn prune_stops_at_the_entry_limit_and_leaves_the_newest() {
        let f = Fixture::new();
        fs::create_dir_all(&f.0).unwrap();
        // Far more entries than the limit, written with increasing modification times.
        for index in 0..=MAX_ENTRIES {
            let key = format!("{index:064x}");
            write(&f.0, &key, "testo", "codex", "", 1);
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        let info = info(&f.0);
        assert!(info.entries <= MAX_ENTRIES, "{}", info.entries);
        assert!(info.bytes <= MAX_BYTES);
        let newest = format!("{MAX_ENTRIES:064x}");
        assert_eq!(read(&f.0, &newest).as_deref(), Some("testo"));
    }

    #[test]
    fn a_missing_directory_reads_as_empty_and_clears_as_nothing() {
        let f = Fixture::new();
        assert!(read(&f.0, "abc").is_none());
        assert_eq!(info(&f.0).entries, 0);
        assert_eq!(clear(&f.0).unwrap(), 0);
    }
}
