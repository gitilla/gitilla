use crate::repository::{git, inspect_repository};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeChanges {
    pub bare: bool,
    pub staged: Vec<ChangedFile>,
    pub unstaged: Vec<ChangedFile>,
    pub conflicts: Vec<ChangedFile>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    pub original_path: Option<String>,
    pub status: String,
    pub index_status: String,
    pub worktree_status: String,
}

fn status_name(code: u8) -> Result<&'static str, String> {
    match code {
        b'A' => Ok("added"),
        b'M' => Ok("modified"),
        b'D' => Ok("deleted"),
        b'R' => Ok("renamed"),
        b'C' => Ok("copied"),
        b'T' => Ok("typechanged"),
        b'?' => Ok("untracked"),
        _ => Err("Stato Git non riconosciuto.".into()),
    }
}

fn parse_status(bytes: &[u8]) -> Result<WorktreeChanges, String> {
    let mut changes = WorktreeChanges::default();
    if bytes.is_empty() {
        return Ok(changes);
    }
    if bytes.last() != Some(&0) {
        return Err("Risposta Git status incompleta.".into());
    }
    let mut records = bytes[..bytes.len() - 1].split(|byte| *byte == 0);
    while let Some(record) = records.next() {
        if record.len() < 4 || record[2] != b' ' {
            return Err("Risposta Git status non valida.".into());
        }
        let (x, y) = (record[0], record[1]);
        let original_path = if matches!(x, b'R' | b'C') || matches!(y, b'R' | b'C') {
            let name = records
                .next()
                .filter(|name| !name.is_empty())
                .ok_or("Risposta Git status incompleta per un file rinominato.")?;
            Some(String::from_utf8_lossy(name).into_owned())
        } else {
            None
        };
        let mut file = ChangedFile {
            path: String::from_utf8_lossy(&record[3..]).into_owned(),
            original_path,
            status: String::new(),
            index_status: char::from(x).to_string(),
            worktree_status: char::from(y).to_string(),
        };
        if matches!(
            (x, y),
            (b'D', b'D')
                | (b'A', b'A')
                | (b'A', b'U')
                | (b'U', b'D')
                | (b'U', b'A')
                | (b'D', b'U')
                | (b'U', b'U')
        ) {
            file.status = "conflicted".into();
            changes.conflicts.push(file);
        } else if (x, y) == (b'?', b'?') {
            file.status = "untracked".into();
            changes.unstaged.push(file);
        } else {
            if x != b' ' {
                file.status = status_name(x)?.into();
                changes.staged.push(file.clone());
            }
            if y != b' ' {
                file.status = status_name(y)?.into();
                changes.unstaged.push(file);
            }
        }
    }
    Ok(changes)
}

// The internal caller has already validated the repository and root path.
pub(crate) fn read_worktree(path: &Path, bare: bool) -> Result<WorktreeChanges, String> {
    if bare {
        return Ok(WorktreeChanges {
            bare: true,
            ..Default::default()
        });
    }
    let result = git(
        path,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
    )?;
    if !result.status.success() {
        return Err(format!(
            "Impossibile leggere i file modificati: {}",
            String::from_utf8_lossy(&result.stderr).trim()
        ));
    }
    parse_status(&result.stdout)
}

pub fn read_worktree_changes(path: &Path) -> Result<WorktreeChanges, String> {
    let repository = inspect_repository(path)?;
    read_worktree(Path::new(&repository.path), repository.bare)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "gitilla-worktree-{}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(crate::repository::canonical(&path).unwrap())
        }
        fn run(&self, args: &[&str]) {
            let result = git(&self.0, args).unwrap();
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
        }
        fn init(&self) {
            self.run(&["init", "--initial-branch=main"]);
            for (key, value) in [
                ("user.name", "Gitilla Test"),
                ("user.email", "test@example.invalid"),
                ("commit.gpgsign", "false"),
                ("core.hooksPath", "/dev/null"),
            ] {
                self.run(&["config", key, value]);
            }
        }
        fn write(&self, path: &str, contents: &str) {
            fs::write(self.0.join(path), contents).unwrap();
        }
        fn commit(&self) {
            self.run(&["add", "--all"]);
            self.run(&["commit", "--allow-empty", "-m", "fixture"]);
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn reads_mixed_statuses_rename_and_dual_status_without_changing_index() {
        let fixture = Fixture::new();
        fixture.init();
        let old = crate::test_support::portable_name("old è\nname");
        let new = crate::test_support::portable_name("new è\nname");
        let untracked = crate::test_support::portable_name("untracked è\nname");
        for name in ["dual", old, "delete", "staged-delete", "modified"] {
            fixture.write(name, "initial\n");
        }
        fixture.commit();
        fixture.run(&["mv", old, new]);
        fixture.write(new, "modified after rename\n");
        fixture.write("dual", "staged version\n");
        fixture.run(&["add", "dual"]);
        fixture.write("dual", "unstaged version\n");
        fixture.write("added", "added\n");
        fixture.run(&["add", "added"]);
        fixture.run(&["rm", "staged-delete"]);
        fs::remove_file(fixture.0.join("delete")).unwrap();
        fixture.write("modified", "modified\n");
        fixture.write(untracked, "untracked\n");
        let index_before = fs::read(fixture.0.join(".git/index")).unwrap();
        let changes = read_worktree_changes(&fixture.0).unwrap();
        assert!(!changes.bare);
        assert!(changes.conflicts.is_empty());
        assert_eq!(changes.staged.len(), 4);
        assert_eq!(changes.unstaged.len(), 5);
        for (name, status) in [
            ("added", "added"),
            ("staged-delete", "deleted"),
            ("dual", "modified"),
            (new, "renamed"),
        ] {
            assert!(
                changes
                    .staged
                    .iter()
                    .any(|f| f.path == name && f.status == status)
            );
        }
        for (name, status) in [
            ("dual", "modified"),
            ("delete", "deleted"),
            ("modified", "modified"),
            (new, "modified"),
            (untracked, "untracked"),
        ] {
            assert!(
                changes
                    .unstaged
                    .iter()
                    .any(|f| f.path == name && f.status == status)
            );
        }
        let renamed = changes
            .staged
            .iter()
            .find(|f| f.status == "renamed")
            .unwrap();
        assert_eq!(renamed.original_path.as_deref(), Some(old));
        assert_eq!(
            (&*renamed.index_status, &*renamed.worktree_status),
            ("R", "M")
        );
        let counts = crate::history::read_history(&fixture.0, 20)
            .unwrap()
            .wip
            .unwrap();
        assert_eq!(
            (
                counts.staged,
                counts.unstaged,
                counts.untracked,
                counts.conflicts
            ),
            (4, 4, 1, 0)
        );
        assert_eq!(
            index_before,
            fs::read(fixture.0.join(".git/index")).unwrap()
        );
    }

    #[test]
    fn clean_unborn_bare_invalid_and_linked_worktree() {
        let fixture = Fixture::new();
        assert!(read_worktree_changes(&fixture.0).is_err());
        assert!(read_worktree_changes(Path::new("")).is_err());
        assert!(read_worktree_changes(&fixture.0.join("missing")).is_err());
        fixture.init();
        let clean = read_worktree_changes(&fixture.0).unwrap();
        assert!(!clean.bare);
        assert!(clean.staged.is_empty());
        assert!(clean.unstaged.is_empty());
        fixture.write("new", "new");
        let unborn = read_worktree_changes(&fixture.0).unwrap();
        assert_eq!(unborn.unstaged[0].status, "untracked");
        fixture.run(&["add", "new"]);
        assert_eq!(
            read_worktree_changes(&fixture.0).unwrap().staged[0].status,
            "added"
        );
        fixture.commit();
        assert!(
            read_worktree_changes(&fixture.0)
                .unwrap()
                .unstaged
                .is_empty()
        );
        fixture.run(&["worktree", "add", "-b", "linked", "linked"]);
        fs::write(fixture.0.join("linked/new"), "changed").unwrap();
        let linked = read_worktree_changes(&fixture.0.join("linked")).unwrap();
        assert_eq!(linked.unstaged[0].path, "new");
        assert_eq!(linked.unstaged[0].status, "modified");
        let bare = Fixture::new();
        bare.run(&["init", "--bare", "--initial-branch=main"]);
        let bare = read_worktree_changes(&bare.0).unwrap();
        assert!(bare.bare);
        assert!(bare.staged.is_empty());
        assert!(bare.unstaged.is_empty());
        assert!(bare.conflicts.is_empty());
    }

    #[test]
    fn merge_conflicts_are_only_in_conflicts_and_preserve_files() {
        let fixture = Fixture::new();
        fixture.init();
        fixture.write("conflict", "base\n");
        fixture.commit();
        fixture.run(&["checkout", "-b", "feature"]);
        fixture.write("conflict", "feature\n");
        fixture.commit();
        fixture.run(&["checkout", "main"]);
        fixture.write("conflict", "main\n");
        fixture.commit();
        assert!(
            !git(&fixture.0, &["merge", "feature"])
                .unwrap()
                .status
                .success()
        );
        let before = fs::read(fixture.0.join("conflict")).unwrap();
        let changes = read_worktree_changes(&fixture.0).unwrap();
        assert!(changes.staged.is_empty());
        assert!(changes.unstaged.is_empty());
        assert_eq!(changes.conflicts.len(), 1);
        assert_eq!(changes.conflicts[0].path, "conflict");
        assert_eq!(changes.conflicts[0].status, "conflicted");
        assert_eq!(changes.conflicts[0].index_status, "U");
        assert_eq!(changes.conflicts[0].worktree_status, "U");
        assert_eq!(before, fs::read(fixture.0.join("conflict")).unwrap());
    }

    #[test]
    fn parser_covers_all_conflict_codes_types_copies_and_malformed_records() {
        let conflicts = parse_status(b"DD both-deleted\0AU added-us\0UD deleted-them\0UA added-them\0DU deleted-us\0AA both-added\0UU both-modified\0").unwrap();
        assert_eq!(conflicts.conflicts.len(), 7);
        assert!(conflicts.staged.is_empty());
        assert!(conflicts.unstaged.is_empty());
        let changes = parse_status(b"T  type\0 C copied\0original\0").unwrap();
        assert_eq!(changes.staged[0].status, "typechanged");
        assert_eq!(changes.unstaged[0].status, "copied");
        assert_eq!(
            changes.unstaged[0].original_path.as_deref(),
            Some("original")
        );
        for raw in [
            &b"M  truncated"[..],
            &b"broken\0"[..],
            &b"R  renamed\0"[..],
            &b"R  renamed\0\0"[..],
            &b"Z  unknown\0"[..],
        ] {
            assert!(parse_status(raw).is_err());
        }
    }
}
