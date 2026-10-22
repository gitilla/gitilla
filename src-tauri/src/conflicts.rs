use crate::{
    repository::{git, inspect_repository},
    staging::IndexTransaction,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path},
    sync::atomic::{AtomicU64, Ordering},
};

// Larger, binary or non-UTF-8 files open in whole-file mode: pick one side, no line editing.
const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_LINES: usize = 50_000;
static NEXT: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Version {
    pub id: String,
    pub mode: String,
    pub text: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConflictFile {
    pub path: String,
    pub head: Option<String>,
    pub entries: String,
    pub ours: Option<Version>,
    pub theirs: Option<Version>,
    pub worktree: Option<String>,
    pub file_mode: String,
    pub marker_size: usize,
    /// Too large or not text: versions carry no text and `worktree` holds a content hash.
    pub large: bool,
}

fn checked_path(root: &Path, file: &str) -> Result<std::path::PathBuf, String> {
    if file.is_empty()
        || file.contains('\0')
        || Path::new(file)
            .components()
            .any(|p| !matches!(p, Component::Normal(_)))
        || Path::new(file)
            .components()
            .any(|p| p.as_os_str().to_string_lossy().eq_ignore_ascii_case(".git"))
    {
        return Err("Percorso del file non valido.".into());
    }
    let mut path = root.to_path_buf();
    for component in Path::new(file).components() {
        path.push(component);
        match fs::symlink_metadata(&path) {
            Ok(m)
                if m.file_type().is_symlink()
                    || (path == root.join(file) && !m.is_file())
                    || (path != root.join(file) && !m.is_dir()) =>
            {
                return Err(
                    "Risoluzione non disponibile per symlink, directory o file speciali.".into(),
                );
            }
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(format!("File non accessibile: {e}")),
        }
    }
    Ok(path)
}

fn editable(bytes: &[u8]) -> bool {
    bytes.len() <= MAX_BYTES
        && !bytes.contains(&0)
        && bytes.iter().filter(|b| **b == b'\n').count() <= MAX_LINES
        && std::str::from_utf8(bytes).is_ok()
}

fn text(bytes: Vec<u8>) -> Result<String, String> {
    if !editable(&bytes) {
        return Err("L’editor dei conflitti supporta file di testo UTF-8 fino a 4 MiB e 50.000 righe. Per binari e file più grandi scegli una delle due versioni intere.".into());
    }
    String::from_utf8(bytes).map_err(|_| "L’editor dei conflitti supporta solo testo UTF-8.".into())
}

fn required(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let output = git(root, args)?;
    if !output.status.success() {
        return Err(format!(
            "Impossibile leggere il conflitto: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output.stdout)
}

pub fn read_conflict(path: &Path, file: &str) -> Result<ConflictFile, String> {
    let repo = inspect_repository(path)?;
    if repo.bare {
        return Err("Questa operazione richiede una directory di lavoro.".into());
    }
    let root = Path::new(&repo.path);
    let target = checked_path(root, file)?;
    let raw = required(
        root,
        &[
            "--literal-pathspecs",
            "ls-files",
            "--unmerged",
            "-z",
            "--",
            file,
        ],
    )?;
    if raw.is_empty() {
        return Err("Questo file non è più in conflitto. Aggiorna le modifiche.".into());
    }
    let entries = String::from_utf8(raw).map_err(|_| "Nome file nell’indice non UTF-8.")?;
    let mut large = false;
    let mut versions = Vec::new();
    for entry in entries.split('\0').filter(|e| !e.is_empty()) {
        let (header, name) = entry.split_once('\t').ok_or("Indice Git non valido.")?;
        if name != file {
            return Err("Indice Git non valido.".into());
        }
        let fields: Vec<_> = header.split_whitespace().collect();
        if fields.len() != 3 || !matches!(fields[0], "100644" | "100755") {
            return Err(
                "Risoluzione non disponibile per symlink, submodule o cambi di tipo.".into(),
            );
        }
        if matches!(fields[2], "2" | "3") {
            let size = required(root, &["cat-file", "-s", fields[1]])?;
            let size = String::from_utf8_lossy(&size)
                .trim()
                .parse::<usize>()
                .map_err(|_| "Oggetto Git non valido.")?;
            let bytes = if size > MAX_BYTES {
                Vec::new()
            } else {
                required(root, &["cat-file", "blob", fields[1]])?
            };
            large |= size > MAX_BYTES || !editable(&bytes);
            let version = Version {
                id: fields[1].into(),
                mode: fields[0].into(),
                text: String::new(),
            };
            versions.push((fields[2] == "2", version, bytes));
        }
    }
    let worktree = match fs::File::open(&target) {
        Ok(file) => {
            let mut bytes = Vec::new();
            file.take((MAX_BYTES + 1) as u64)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            large |= !editable(&bytes);
            Some(bytes)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("File non accessibile: {e}")),
    };
    let mut ours = None;
    let mut theirs = None;
    for (current, mut version, bytes) in versions {
        if !large {
            version.text = String::from_utf8(bytes).map_err(|_| "Oggetto Git non valido.")?;
        }
        if current {
            ours = Some(version);
        } else {
            theirs = Some(version);
        }
    }
    // Whole-file mode compares the working file by hash, so a change made meanwhile is still caught.
    let worktree = match worktree {
        Some(_) if large => {
            let id = required(root, &["hash-object", "--no-filters", "--", file])?;
            Some(format!("hash:{}", String::from_utf8_lossy(&id).trim()))
        }
        Some(bytes) => Some(String::from_utf8(bytes).map_err(|_| "Oggetto Git non valido.")?),
        None => None,
    };
    let mut file_mode = ours
        .as_ref()
        .or(theirs.as_ref())
        .map(|v| v.mode.clone())
        .ok_or("Indice Git non valido.")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(m) = fs::metadata(&target) {
            file_mode = if m.permissions().mode() & 0o111 != 0 {
                "100755"
            } else {
                "100644"
            }
            .into();
        }
    }
    let attr = required(
        root,
        &[
            "--literal-pathspecs",
            "check-attr",
            "-z",
            "conflict-marker-size",
            "--",
            file,
        ],
    )?;
    let attr = attr.split(|b| *b == 0).nth(2).unwrap_or(b"unspecified");
    let marker_size = std::str::from_utf8(attr)
        .unwrap_or("")
        .parse::<usize>()
        .ok()
        .filter(|n| *n > 0)
        .unwrap_or(7);
    if marker_size > 1024 {
        return Err("Dimensione dei marcatori di conflitto non supportata.".into());
    }
    Ok(ConflictFile {
        path: file.into(),
        head: repo.head,
        entries,
        ours,
        theirs,
        worktree,
        file_mode,
        marker_size,
        large,
    })
}

fn has_markers(text: &str, size: usize) -> bool {
    text.lines().any(|line| {
        let first = line.as_bytes().first().copied().unwrap_or(0);
        if !b"<>=|".contains(&first) {
            return false;
        }
        let count = line.bytes().take_while(|c| *c == first).count();
        count >= size && (line.len() == count || line.as_bytes()[count].is_ascii_whitespace())
    })
}

pub fn resolve_conflict(
    path: &Path,
    expected: &ConflictFile,
    choice: &str,
    content: &str,
) -> Result<(), String> {
    let repo = inspect_repository(path)?;
    let root = Path::new(&repo.path);
    let target = checked_path(root, &expected.path)?;
    let transaction = IndexTransaction::new(root)?;
    let current = read_conflict(root, &expected.path)?;
    if &current != expected {
        return Err("Il conflitto o il file è cambiato. Ricarica il file prima di salvare: le scelte non sono state applicate.".into());
    }
    let side = |version: &Option<Version>| -> Result<(Option<Vec<u8>>, String), String> {
        let mode = version.as_ref().map(|v| v.mode.clone()).unwrap_or("100644".into());
        let bytes = match version {
            // Whole-file mode never loaded the text: take the exact blob from the index stage.
            Some(v) if current.large => Some(required(root, &["cat-file", "blob", &v.id])?),
            Some(v) => Some(v.text.clone().into_bytes()),
            None => None,
        };
        Ok((bytes, mode))
    };
    let (result, mode) = match choice {
        "ours" => side(&current.ours)?,
        "theirs" => side(&current.theirs)?,
        "result" if !current.large => (Some(content.as_bytes().to_vec()), current.file_mode.clone()),
        _ => return Err("Scelta di risoluzione non valida.".into()),
    };
    let mode = mode.as_str();
    if let Some(result) = result.as_deref().filter(|_| !current.large) {
        let result = text(result.to_vec())?;
        if has_markers(&result, current.marker_size) {
            return Err(
                "Rimuovi tutti i marcatori di conflitto prima di segnare il file come risolto."
                    .into(),
            );
        }
    }
    let hash_len = current
        .ours
        .as_ref()
        .or(current.theirs.as_ref())
        .unwrap()
        .id
        .len();
    let mut index = format!("0 {}\t{}\0", "0".repeat(hash_len), current.path);
    if let Some(result) = result.as_deref() {
        let blob = transaction.run(
            root,
            &[
                "hash-object",
                "-w",
                &format!("--path={}", current.path),
                "--stdin",
            ],
            result,
        )?;
        let id = String::from_utf8(blob.stdout).map_err(|_| "Oggetto Git non valido.")?;
        let id = id.trim();
        if id.len() != hash_len || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("Oggetto Git non valido.".into());
        }
        index.push_str(&format!("{mode} {id}\t{}\0", current.path));
    }
    transaction.run(
        root,
        &["update-index", "-z", "--index-info"],
        index.as_bytes(),
    )?;
    // Filters can run while building the index; recheck the file before replacing it.
    if read_conflict(root, &current.path)? != current {
        return Err("Il conflitto o il file è cambiato. Ricarica il file prima di salvare: le scelte non sono state applicate.".into());
    }
    checked_path(root, &current.path)?;
    if let Some(result) = result.as_deref() {
        let parent = target.parent().ok_or("Percorso del file non valido.")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        checked_path(root, &current.path)?;
        let temp = parent.join(format!(
            ".gitilla-resolution-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|e| e.to_string())?;
        let saved = (|| -> Result<(), String> {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&temp, fs::Permissions::from_mode(0o600))
                    .map_err(|e| e.to_string())?;
            }
            file.write_all(result)
                .and_then(|_| file.sync_all())
                .map_err(|e| e.to_string())?;
            drop(file);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let permissions = fs::metadata(&target)
                    .ok()
                    .filter(|_| mode == current.file_mode)
                    .map(|m| m.permissions())
                    .unwrap_or_else(|| {
                        fs::Permissions::from_mode(if mode == "100755" { 0o755 } else { 0o644 })
                    });
                fs::set_permissions(&temp, permissions).map_err(|e| e.to_string())?;
            }
            fs::rename(&temp, &target).map_err(|e| e.to_string())
        })();
        if saved.is_err() {
            let _ = fs::remove_file(&temp);
        }
        saved?;
    } else if target.exists() {
        fs::remove_file(&target).map_err(|e| e.to_string())?;
    }
    let saved_error = |e| {
        format!(
            "Il risultato è stato salvato ma non aggiunto allo stage. Riapri il conflitto per riprovare. {e}"
        )
    };
    if result.is_some() {
        // Populate this file's stat cache too; reset --merge must recognize the saved result as clean.
        let mut name = current.path.as_bytes().to_vec();
        name.push(0);
        transaction
            .run(
                root,
                &["update-index", "--add", "--remove", "-z", "--stdin"],
                &name,
            )
            .map_err(&saved_error)?;
    }
    transaction.publish().map_err(saved_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    fn conflict(label: &str, operation: &str, file: &str) -> Fixture {
        let f = Fixture::new(label);
        f.write(file, "header\nbase\nfooter\n");
        f.commit("base");
        f.run(&["checkout", "-b", "incoming"]);
        f.write(file, "header\nincoming\nfooter\n");
        let source = f.commit("incoming");
        f.run(&["checkout", "main"]);
        f.write(file, "header\ncurrent\nfooter\n");
        f.commit("current");
        let output = if operation == "merge" {
            git(&f.0, &["merge", "incoming"]).unwrap()
        } else if operation == "rebase" {
            git(&f.0, &["rebase", "incoming"]).unwrap()
        } else {
            git(&f.0, &["cherry-pick", &source]).unwrap()
        };
        assert!(!output.status.success());
        f
    }

    #[test]
    fn resolves_custom_text_and_whole_versions_without_touching_other_staged_files() {
        for (operation, choice) in [
            ("merge", "result"),
            ("cherry", "ours"),
            ("rebase", "theirs"),
        ] {
            let f = conflict("resolve-text", operation, "file");
            f.write("unrelated", "keep staged\n");
            f.run(&["add", "unrelated"]);
            let before = f.run(&["rev-parse", ":unrelated"]);
            let snapshot = read_conflict(&f.0, "file").unwrap();
            let expected = match choice {
                "ours" => snapshot.ours.as_ref().unwrap().text.clone(),
                "theirs" => snapshot.theirs.as_ref().unwrap().text.clone(),
                _ => "header\ncombined è\nfooter".into(),
            };
            resolve_conflict(&f.0, &snapshot, choice, "header\ncombined è\nfooter").unwrap();
            assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), expected);
            assert_eq!(f.run(&["show", ":file"]), expected.trim_end_matches('\n'));
            assert_eq!(f.run(&["ls-files", "--unmerged"]), "");
            assert_eq!(f.run(&["rev-parse", ":unrelated"]), before);
            assert!(read_conflict(&f.0, "file").is_err());
        }
    }

    #[test]
    fn stale_files_head_index_markers_invalid_paths_and_locks_never_overwrite_work() {
        let f = conflict("resolve-safe", "merge", "file");
        let original = read_conflict(&f.0, "file").unwrap();
        let before = fs::read(f.0.join(".git/index")).unwrap();
        for choice in ["invalid", "result"] {
            assert!(
                resolve_conflict(
                    &f.0,
                    &original,
                    choice,
                    "<<<<<<< ours\nno\n=======\nyes\n>>>>>>> theirs\n"
                )
                .is_err()
            );
            assert_eq!(fs::read(f.0.join(".git/index")).unwrap(), before);
        }
        for path in ["../outside", "/tmp/file", ".git/config", "file/../file", ""] {
            assert!(read_conflict(&f.0, path).is_err());
        }
        f.write("file", "external edit\n");
        assert!(
            resolve_conflict(&f.0, &original, "ours", "")
                .unwrap_err()
                .contains("cambiato")
        );
        assert_eq!(
            fs::read_to_string(f.0.join("file")).unwrap(),
            "external edit\n"
        );
        let current = read_conflict(&f.0, "file").unwrap();
        f.write(".git/index.lock", "occupied");
        assert!(resolve_conflict(&f.0, &current, "ours", "").is_err());
        fs::remove_file(f.0.join(".git/index.lock")).unwrap();
        let mut stale = current.clone();
        stale.head = Some("a".repeat(40));
        assert!(resolve_conflict(&f.0, &stale, "ours", "").is_err());
        f.run(&["add", "file"]);
        assert!(resolve_conflict(&f.0, &current, "ours", "").is_err());
        assert_eq!(
            fs::read_to_string(f.0.join("file")).unwrap(),
            "external edit\n"
        );
    }

    #[test]
    fn modify_delete_can_keep_a_version_or_stage_the_deletion() {
        for choice in ["ours", "theirs"] {
            let f = Fixture::new("resolve-delete");
            f.write("file", "base");
            f.commit("base");
            f.run(&["checkout", "-b", "incoming"]);
            f.run(&["rm", "file"]);
            f.commit("delete");
            f.run(&["checkout", "main"]);
            f.write("file", "keep");
            f.commit("edit");
            assert!(!git(&f.0, &["merge", "incoming"]).unwrap().status.success());
            let snapshot = read_conflict(&f.0, "file").unwrap();
            assert!(snapshot.theirs.is_none());
            resolve_conflict(&f.0, &snapshot, choice, "").unwrap();
            assert_eq!(f.0.join("file").exists(), choice == "ours");
            assert_eq!(f.run(&["ls-files", "--unmerged"]), "");
        }
    }

    #[test]
    fn literal_paths_crlf_and_missing_final_newline_are_preserved() {
        let name = crate::test_support::portable_name(":(glob)* è.txt");
        let f = conflict("resolve-literal", "cherry", name);
        let snapshot = read_conflict(&f.0, name).unwrap();
        resolve_conflict(&f.0, &snapshot, "result", "prima\r\nseconda è").unwrap();
        assert_eq!(
            fs::read(f.0.join(name)).unwrap(),
            b"prima\r\nseconda \xc3\xa8"
        );
        assert_eq!(f.run(&["ls-files", "--unmerged"]), "");
        assert_eq!(
            f.run(&["show", &format!(":./{name}")]),
            "prima\r\nseconda è"
        );
    }

    #[test]
    fn custom_markers_and_failed_filters_are_safe_and_unrelated_files_survive() {
        let f = conflict("resolve-filter", "merge", "file");
        f.write(
            ".gitattributes",
            "file conflict-marker-size=9 filter=reject\n",
        );
        f.run(&["config", "filter.reject.clean", "false"]);
        f.run(&["config", "filter.reject.required", "true"]);
        let snapshot = read_conflict(&f.0, "file").unwrap();
        assert_eq!(snapshot.marker_size, 9);
        assert!(
            resolve_conflict(
                &f.0,
                &snapshot,
                "result",
                "<<<<<<<<< ours\nx\n=========\ny\n>>>>>>>>> theirs\n"
            )
            .is_err()
        );
        assert!(resolve_conflict(&f.0, &snapshot, "result", "resolved").is_err());
        assert_eq!(
            fs::read_to_string(f.0.join("file")).unwrap(),
            snapshot.worktree.unwrap()
        );
        assert!(!f.run(&["ls-files", "--unmerged"]).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_binary_large_files_and_permissions_are_handled_without_data_loss() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let f = conflict("resolve-types", "merge", "file");
        let before = read_conflict(&f.0, "file").unwrap();
        let outside = Fixture::new("outside");
        outside.write("keep", "do not touch");
        fs::remove_file(f.0.join("file")).unwrap();
        symlink(outside.0.join("keep"), f.0.join("file")).unwrap();
        assert!(read_conflict(&f.0, "file").is_err());
        assert!(resolve_conflict(&f.0, &before, "ours", "").is_err());
        assert_eq!(
            fs::read_to_string(outside.0.join("keep")).unwrap(),
            "do not touch"
        );
        fs::remove_file(f.0.join("file")).unwrap();
        fs::write(f.0.join("file"), b"binary\0data").unwrap();
        assert!(read_conflict(&f.0, "file").unwrap().large);
        f.write("file", &"x".repeat(MAX_BYTES + 1));
        assert!(read_conflict(&f.0, "file").unwrap().large);
        f.write("file", "manual\n");
        fs::set_permissions(f.0.join("file"), fs::Permissions::from_mode(0o600)).unwrap();
        let snapshot = read_conflict(&f.0, "file").unwrap();
        resolve_conflict(&f.0, &snapshot, "result", "manual\n").unwrap();
        assert_eq!(
            fs::metadata(f.0.join("file")).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn large_lockfiles_resolve_as_a_whole_version_and_refuse_edited_output() {
        let f = Fixture::new("resolve-large");
        let lock = |tag: &str| {
            (0..MAX_LINES + 10)
                .map(|n| format!("  pkg-{n}: {tag}\n"))
                .collect::<String>()
        };
        f.write("pnpm-lock.yaml", &lock("base"));
        f.commit("base");
        f.run(&["checkout", "-b", "incoming"]);
        f.write("pnpm-lock.yaml", &lock("incoming"));
        f.commit("incoming");
        f.run(&["checkout", "main"]);
        f.write("pnpm-lock.yaml", &lock("current"));
        f.commit("current");
        assert!(!git(&f.0, &["merge", "incoming"]).unwrap().status.success());
        let snapshot = read_conflict(&f.0, "pnpm-lock.yaml").unwrap();
        assert!(snapshot.large);
        assert_eq!(snapshot.ours.as_ref().unwrap().text, "");
        assert!(snapshot.worktree.as_ref().unwrap().starts_with("hash:"));
        assert!(resolve_conflict(&f.0, &snapshot, "result", "edited\n").is_err());
        f.write("pnpm-lock.yaml", "edited meanwhile\n");
        assert!(resolve_conflict(&f.0, &snapshot, "theirs", "").is_err());
        f.run(&["checkout", "-m", "--", "pnpm-lock.yaml"]);
        let snapshot = read_conflict(&f.0, "pnpm-lock.yaml").unwrap();
        resolve_conflict(&f.0, &snapshot, "theirs", "").unwrap();
        assert_eq!(
            fs::read_to_string(f.0.join("pnpm-lock.yaml")).unwrap(),
            lock("incoming")
        );
        assert_eq!(f.run(&["ls-files", "--unmerged"]), "");
        assert_eq!(f.run(&["diff-files", "--name-only"]), "");
    }

    #[test]
    fn linked_worktree_uses_its_own_index() {
        let f = Fixture::new("resolve-linked");
        f.write("file", "base");
        f.commit("base");
        f.run(&["checkout", "-b", "incoming"]);
        f.write("file", "incoming");
        f.commit("incoming");
        f.run(&["checkout", "main"]);
        f.run(&["worktree", "add", "-b", "linked", "linked", "main"]);
        let linked = f.0.join("linked");
        fs::write(linked.join("file"), "linked").unwrap();
        git(&linked, &["add", "file"]).unwrap();
        assert!(
            git(&linked, &["commit", "-m", "linked"])
                .unwrap()
                .status
                .success()
        );
        assert!(
            !git(&linked, &["merge", "incoming"])
                .unwrap()
                .status
                .success()
        );
        let before = fs::read(f.0.join(".git/index")).unwrap();
        let snapshot = read_conflict(&linked, "file").unwrap();
        resolve_conflict(&linked, &snapshot, "theirs", "").unwrap();
        assert_eq!(fs::read_to_string(linked.join("file")).unwrap(), "incoming");
        assert_eq!(fs::read(f.0.join(".git/index")).unwrap(), before);
        assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), "base");
    }
    #[test]
    fn saved_result_is_clean_for_git_merge_abort_without_a_separate_refresh() {
        let f = conflict("resolve-abort", "merge", "file");
        f.write("other", "unrelated");
        f.run(&["add", "other"]);
        let snapshot = read_conflict(&f.0, "file").unwrap();
        resolve_conflict(&f.0, &snapshot, "result", "resolved\n").unwrap();
        assert_eq!(f.run(&["diff-files", "--name-only", "--", "file"]), "");
        f.run(&["merge", "--abort"]);
        assert_eq!(
            fs::read_to_string(f.0.join("file")).unwrap(),
            "header\ncurrent\nfooter\n"
        );
    }
}
