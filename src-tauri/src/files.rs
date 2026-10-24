use crate::{
    repository::{ensure_idle, git, inspect_repository},
    staging::IndexTransaction,
};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

const MAX_BYTES: usize = 4 * 1024 * 1024;
static NEXT: AtomicU64 = AtomicU64::new(0);

fn checked_path(root: &Path, file: &str) -> Result<PathBuf, String> {
    if file.is_empty()
        || file.contains('\0')
        || file.contains('\\')
        || Path::new(file).components().any(|part| {
            !matches!(part, Component::Normal(_))
                || part
                    .as_os_str()
                    .to_string_lossy()
                    .eq_ignore_ascii_case(".git")
        })
    {
        return Err("Percorso del file non valido.".into());
    }
    let target = root.join(file);
    let mut current = root.to_path_buf();
    for part in Path::new(file).components() {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(m)
                if m.file_type().is_symlink()
                    || (current == target && !m.is_file())
                    || (current != target && (!m.is_dir() || current.join(".git").exists())) =>
            {
                return Err(
                    "Operazione non disponibile per symlink, directory, submodule o file speciali."
                        .into(),
                );
            }
            Ok(_) => (),
            Err(e) if current == target && e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(format!("File o cartella non accessibile: {e}")),
        }
    }
    Ok(target)
}

fn validate_text(text: &str) -> Result<(), String> {
    if text.len() > MAX_BYTES
        || text.contains('\0')
        || text.bytes().filter(|b| *b == b'\n').count() > 10_000
    {
        return Err("L’editor supporta solo testo UTF-8 fino a 4 MiB e 10.000 righe.".into());
    }
    Ok(())
}

fn read_text(target: &Path) -> Result<String, String> {
    let mut bytes = Vec::new();
    fs::File::open(target)
        .map_err(|e| e.to_string())?
        .take((MAX_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let text = String::from_utf8(bytes)
        .map_err(|_| "L’editor supporta solo testo UTF-8 fino a 4 MiB e 10.000 righe.")?;
    validate_text(&text)?;
    Ok(text)
}

/// Files reachable from `revision` (HEAD when empty), for the blame and history pickers: what the
/// revision contains plus every path its history touched, so a file deleted along the way can still
/// be blamed at an earlier commit. Read-only: it never touches the index or the working tree, so it
/// can run while another operation is busy.
pub fn tracked_files(path: &Path, revision: Option<&str>) -> Result<Vec<String>, String> {
    const LIMIT: usize = 50_000;
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err("Un repository bare non ha file da elencare.".into());
    }
    let root = Path::new(&repository.path);
    let revision = revision.map(str::trim).filter(|value| !value.is_empty());
    let revision = revision.unwrap_or("HEAD");
    // Only a commit or a ref that resolves to one: a path or an option must not reach Git.
    if revision.starts_with('-') || revision.contains(['\0', '\n', '\r']) {
        return Err("Revisione non valida.".into());
    }
    let kind = git(root, &["cat-file", "-t", revision])?;
    if !kind.status.success() || kind.stdout != b"commit\n" {
        return Err("La revisione scelta non è un commit.".into());
    }
    // ls-tree lists exactly what the revision contains, so a file deleted in the working tree
    // stays blamable and a file that only exists locally is not offered.
    let output = git(root, &["ls-tree", "-r", "--name-only", "-z", revision])?;
    if !output.status.success() {
        return Err(format!(
            "Impossibile elencare i file: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let mut files: Vec<String> = output
        .stdout
        .split(|byte| *byte == 0)
        .filter(|entry| !entry.is_empty())
        .map(|entry| String::from_utf8_lossy(entry).into_owned())
        .collect();
    // A file deleted before this revision is not in the tree, but its history is still reachable:
    // blame and history must be able to open it at the commit where it existed.
    let history = git(
        root,
        &[
            "log",
            "--format=",
            "--name-only",
            "--no-renames",
            "-z",
            revision,
            "--",
        ],
    )?;
    if history.status.success() {
        files.extend(
            history
                .stdout
                .split(|byte| *byte == 0)
                .filter(|entry| !entry.is_empty())
                .map(|entry| String::from_utf8_lossy(entry).into_owned()),
        );
    }
    files.sort();
    files.dedup();
    if files.len() > LIMIT {
        files.truncate(LIMIT);
    }
    Ok(files)
}

/// `mode hash` of the exact `file` blob in a NUL-separated `ls-files --stage` listing
/// (`mode hash stage`) or, with `tree`, an `ls-tree` listing (`mode type hash`).
fn entry_for(listing: &[u8], file: &str, tree: bool) -> Result<Option<String>, String> {
    for record in listing.split(|b| *b == 0).filter(|v| !v.is_empty()) {
        let tab = record
            .iter()
            .position(|b| *b == b'\t')
            .ok_or("Indice Git non valido.")?;
        if &record[tab + 1..] != file.as_bytes() {
            continue;
        }
        let header = std::str::from_utf8(&record[..tab]).map_err(|_| "Indice Git non valido.")?;
        let columns: Vec<&str> = header.split(' ').collect();
        return Ok(match (tree, columns.as_slice()) {
            (false, [mode, hash, _]) => Some(format!("{mode} {hash}")),
            (true, [mode, "blob", hash]) => Some(format!("{mode} {hash}")),
            _ => None,
        });
    }
    Ok(None)
}

/// Deletes the file and drops what is staged for it, so a deleted file never lingers in the
/// staged list: a file HEAD does not have leaves the index, and a tracked one goes back to
/// its HEAD entry, ending up as a plain unstaged deletion. A file already missing from disk
/// can still be deleted while the index holds staged content for it.
fn delete_file(root: &Path, file: &str, head: Option<&str>) -> Result<Option<String>, String> {
    let transaction = IndexTransaction::new(root)?;
    let staged = entry_for(
        &transaction.run(root, &["ls-files", "--stage", "-z", "--", file], &[])?.stdout,
        file,
        false,
    )?;
    let committed = match head {
        Some(head) => entry_for(
            &transaction.run(root, &["ls-tree", "-z", head, "--", file], &[])?.stdout,
            file,
            true,
        )?,
        None => None,
    };
    let target = checked_path(root, file)?;
    match fs::remove_file(&target) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && staged.is_some() && staged != committed => (),
        Err(e) => return Err(e.to_string()),
    }
    if staged == committed {
        return Ok(None);
    }
    transaction.run(root, &["update-index", "--force-remove", "-z", "--stdin"], format!("{file}\0").as_bytes())?;
    if let Some(entry) = committed {
        transaction.run(root, &["update-index", "-z", "--index-info"], format!("{entry}\t{file}\0").as_bytes())?;
    }
    transaction.publish()?;
    Ok(None)
}

pub fn file_action(
    path: &Path,
    file: &str,
    action: &str,
    content: Option<&str>,
    expected: Option<&str>,
    confirmed: bool,
) -> Result<Option<String>, String> {    if !matches!(action, "read" | "create" | "save" | "delete") {
        return Err("Operazione sul file non valida.".into());
    }
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err("Questa operazione richiede una directory di lavoro.".into());
    }
    let root = Path::new(&repository.path);
    let target = checked_path(root, file)?;
    if action == "read" {
        return read_text(&target).map(Some);
    }
    ensure_idle(root)?;
    let conflicts = git(root, &["ls-files", "--unmerged", "-z"])?;
    if !conflicts.status.success() || !conflicts.stdout.is_empty() {
        return Err("Risolvi i conflitti prima di modificare i file.".into());
    }
    if action == "delete" {
        if !confirmed {
            return Err("Conferma l’eliminazione definitiva del file.".into());
        }
        return delete_file(root, file, repository.head.as_deref());
    }
    let content = content.ok_or("Contenuto del file mancante.")?;
    validate_text(content)?;
    let permissions = if action == "save" {
        if read_text(&target)? != expected.ok_or("Versione originale del file mancante.")? {
            return Err("Il file è cambiato sul disco. Le modifiche non sono state salvate: riapri il file dopo aver copiato il tuo testo.".into());
        }
        Some(
            fs::metadata(&target)
                .map_err(|e| e.to_string())?
                .permissions(),
        )
    } else {
        if target.exists() {
            return Err("Esiste già un file con questo nome.".into());
        }
        None
    };
    let temp = target
        .parent()
        .ok_or("Percorso del file non valido.")?
        .join(format!(
            ".gitilla-file-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut output = options.open(&temp).map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        output
            .write_all(content.as_bytes())
            .and_then(|_| output.sync_all())
            .map_err(|e| e.to_string())?;
        drop(output);
        if let Some(permissions) = permissions {
            fs::set_permissions(&temp, permissions).map_err(|e| e.to_string())?;
        }
        checked_path(root, file)?;
        if action == "create" {
            // Publishing with a hard link refuses a target created while the editor was open.
            fs::hard_link(&temp, &target)
                .map_err(|e| format!("Impossibile creare il file senza sovrascrivere dati: {e}"))?;
        } else {
            if read_text(&target)? != expected.unwrap() {
                return Err("Il file è cambiato sul disco. Le modifiche non sono state salvate: riapri il file dopo aver copiato il tuo testo.".into());
            }
            fs::rename(&temp, &target).map_err(|e| e.to_string())?;
        }
        Ok(())
    })();
    let _ = fs::remove_file(&temp);
    result.map(|_| None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    #[test]
    fn lists_tracked_files_at_a_revision_without_touching_the_worktree() {
        let f = Fixture::new("tracked-files");
        f.write("b.txt", "b\n");
        fs::create_dir_all(f.0.join("dir")).unwrap();
        f.write("dir/a.txt", "a\n");
        f.commit("first");
        let first = f.run(&["rev-parse", "HEAD"]);
        f.write("c.txt", "c\n");
        f.commit("second");
        // A file that only exists locally must not be offered: blame needs a revision.
        f.write("untracked.txt", "u\n");
        let index = fs::read(f.0.join(".git/index")).unwrap();
        let head = tracked_files(&f.0, None).unwrap();
        assert_eq!(head, ["b.txt", "c.txt", "dir/a.txt"]);
        // An older revision lists what it contained, not the current tree.
        assert_eq!(tracked_files(&f.0, Some(&first)).unwrap(), ["b.txt", "dir/a.txt"]);
        // A file deleted in the working tree stays blamable because it is still in HEAD.
        fs::remove_file(f.0.join("b.txt")).unwrap();
        assert!(tracked_files(&f.0, None).unwrap().contains(&"b.txt".to_string()));
        assert_eq!(index, fs::read(f.0.join(".git/index")).unwrap());
    }

    #[test]
    fn lists_files_deleted_before_the_revision_so_their_history_stays_reachable() {
        let f = Fixture::new("tracked-files-deleted");
        f.write("keep.txt", "k\n");
        f.write("gone.txt", "g\n");
        f.commit("first");
        f.run(&["rm", "gone.txt"]);
        f.commit("second");
        // The tree no longer has it, but its history is reachable from HEAD.
        assert_eq!(tracked_files(&f.0, None).unwrap(), ["gone.txt", "keep.txt"]);
        // A revision before the deletion lists it too, and nothing from a later commit leaks in.
        let first = f.run(&["rev-parse", "HEAD~1"]);
        assert_eq!(tracked_files(&f.0, Some(&first)).unwrap(), ["gone.txt", "keep.txt"]);
        f.write("later.txt", "l\n");
        f.commit("third");
        assert!(!tracked_files(&f.0, Some(&first)).unwrap().contains(&"later.txt".to_string()));
    }

    #[test]
    fn rejects_bare_repositories_and_revisions_that_are_not_commits() {
        let f = Fixture::new("tracked-files-invalid");
        f.write("a.txt", "a\n");
        f.commit("first");
        // A trailing newline is trimmed, so it resolves to HEAD instead of being rejected.
        assert!(tracked_files(&f.0, Some("HEAD\n")).is_ok());
        for revision in ["--all", "a.txt", "missing", "HEAD:a.txt", "HEAD\0"] {
            assert!(
                tracked_files(&f.0, Some(revision)).is_err(),
                "accepted {revision:?}"
            );
        }
        let bare = Fixture::new("tracked-files-bare");
        let bare_path = bare.0.join("bare.git");
        bare.run(&["init", "--bare", bare_path.to_str().unwrap()]);
        assert!(tracked_files(&bare_path, None).is_err());
    }

    #[test]
    fn creates_edits_and_deletes_without_changing_index_or_overwriting_external_edits() {
        let f = Fixture::new("file-actions");
        f.write("tracked.txt", "original\r\n");
        f.commit("initial");
        let index = fs::read(f.0.join(".git/index")).unwrap();
        file_action(&f.0, "new.txt", "create", Some("new\n"), None, false).unwrap();
        assert!(file_action(&f.0, "new.txt", "create", Some("overwrite"), None, false).is_err());
        let original = file_action(&f.0, "tracked.txt", "read", None, None, false)
            .unwrap()
            .unwrap();
        file_action(
            &f.0,
            "tracked.txt",
            "save",
            Some("changed\r\n"),
            Some(&original),
            false,
        )
        .unwrap();
        assert!(
            file_action(
                &f.0,
                "tracked.txt",
                "save",
                Some("stale"),
                Some(&original),
                false
            )
            .is_err()
        );
        assert_eq!(
            fs::read_to_string(f.0.join("tracked.txt")).unwrap(),
            "changed\r\n"
        );
        assert!(file_action(&f.0, "new.txt", "delete", None, None, false).is_err());
        assert!(f.0.join("new.txt").exists());
        file_action(&f.0, "new.txt", "delete", None, None, true).unwrap();
        file_action(&f.0, "tracked.txt", "delete", None, None, true).unwrap();
        assert_eq!(fs::read(f.0.join(".git/index")).unwrap(), index);
        assert!(f.run(&["status", "--porcelain"]).contains(" D tracked.txt"));
    }

    #[test]
    fn deleting_a_staged_file_also_drops_what_is_staged_for_it() {
        let f = Fixture::new("file-delete-staged");
        f.write("modified.txt", "one\n");
        f.write("partial.txt", "one\n");
        f.write("clean.txt", "one\n");
        f.commit("initial");
        f.write("added.txt", "new\n");
        f.write("modified.txt", "two\n");
        f.write("partial.txt", "two\n");
        f.run(&["add", "--all"]);
        f.write("partial.txt", "three\n");
        for file in ["added.txt", "modified.txt", "partial.txt", "clean.txt"] {
            file_action(&f.0, file, "delete", None, None, true).unwrap();
            assert!(!f.0.join(file).exists(), "{file}");
        }
        // The new file leaves the index; tracked files become plain unstaged deletions.
        assert!(f.run(&["ls-files", "--", "added.txt"]).is_empty());
        let status = f.run(&["status", "--porcelain"]);
        for file in ["modified.txt", "partial.txt", "clean.txt"] {
            assert!(status.contains(&format!(" D {file}")), "{status}");
        }
        assert!(!status.contains("added.txt"), "{status}");
        // Nothing staged and nothing on disk is left to delete.
        assert!(file_action(&f.0, "added.txt", "delete", None, None, true).is_err());
        assert!(file_action(&f.0, "clean.txt", "delete", None, None, true).is_err());
    }

    #[test]
    fn deletes_a_staged_file_already_missing_from_disk_and_in_an_unborn_repository() {
        let f = Fixture::new("file-delete-missing");
        f.write("added.txt", "new\n");
        f.run(&["add", "added.txt"]);
        fs::remove_file(f.0.join("added.txt")).unwrap();
        file_action(&f.0, "added.txt", "delete", None, None, true).unwrap();
        assert!(f.run(&["status", "--porcelain"]).is_empty());
    }

    #[test]
    fn rejects_unsafe_paths_binary_text_and_git_operations() {
        let f = Fixture::new("file-safety");
        for path in [
            "",
            "../outside",
            "/absolute",
            ".git/config",
            ".GIT/config",
            "missing/file",
            "folder/../file",
        ] {
            assert!(
                file_action(&f.0, path, "create", Some("text"), None, false).is_err(),
                "{path}"
            );
        }
        f.write("binary", "\0");
        assert!(file_action(&f.0, "binary", "read", None, None, false).is_err());
        assert!(
            file_action(
                &f.0,
                "large",
                "create",
                Some(&"a".repeat(MAX_BYTES + 1)),
                None,
                false
            )
            .is_err()
        );
        assert!(
            file_action(
                &f.0,
                "lines",
                "create",
                Some(&"\n".repeat(10_001)),
                None,
                false
            )
            .is_err()
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(f.0.join("binary"), f.0.join("link")).unwrap();
            std::os::unix::fs::symlink(&f.0, f.0.join("linked-dir")).unwrap();
            for path in ["link", "linked-dir/new"] {
                assert!(file_action(&f.0, path, "delete", None, None, true).is_err());
                assert!(file_action(&f.0, path, "create", Some("text"), None, false).is_err());
            }
        }
        fs::create_dir(f.0.join("nested")).unwrap();
        fs::create_dir(f.0.join("nested/.git")).unwrap();
        assert!(file_action(&f.0, "nested/new", "create", Some("text"), None, false).is_err());
        f.write(".git/MERGE_HEAD", "in-progress");
        assert!(file_action(&f.0, "new", "create", Some("text"), None, false).is_err());
        assert!(file_action(&f.0, "binary", "delete", None, None, true).is_err());
        assert!(!f.0.join("new").exists());
    }

    #[cfg(unix)]
    #[test]
    fn saving_preserves_executable_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new("file-mode");
        f.write("script", "old");
        fs::set_permissions(f.0.join("script"), fs::Permissions::from_mode(0o755)).unwrap();
        file_action(&f.0, "script", "save", Some("new"), Some("old"), false).unwrap();
        assert_eq!(
            fs::metadata(f.0.join("script"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o755
        );
    }
}
