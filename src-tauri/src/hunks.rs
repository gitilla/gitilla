use crate::{diff::read_diff, repository::inspect_repository, staging::IndexTransaction};
use std::{fs, path::Path};

// Quote every non-ASCII byte too: Git's C-style paths are byte-oriented.
fn quoted_path(prefix: &str, path: &str) -> String {
    let mut result = String::from("\"");
    for byte in prefix.bytes().chain(path.bytes()) {
        match byte {
            b'"' => result.push_str("\\\""),
            b'\\' => result.push_str("\\\\"),
            32..=126 => result.push(char::from(byte)),
            _ => result.push_str(&format!("\\{byte:03o}")),
        }
    }
    result.push('"');
    result
}

pub fn update_hunk(
    path: &Path,
    file_path: &str,
    group: &str,
    index: usize,
    expected_patch: &str,
    action: &str,
) -> Result<(), String> {
    if !matches!(
        (group, action),
        ("unstaged", "stage" | "discard") | ("staged", "unstage")
    ) {
        return Err("Operazione sul blocco non valida.".into());
    }
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    // Hold the real index lock through validation and publish, including discard.
    let transaction = IndexTransaction::new(root)?;
    let diff = read_diff(root, file_path, group)?;
    if diff.patch != expected_patch {
        return Err("Il diff è cambiato. Aggiorna le modifiche e riprova.".into());
    }
    if diff.conflict || diff.binary || diff.truncated || diff.patch.contains('\u{fffd}') {
        return Err(
            "Operazione non disponibile per conflitti, diff binari, incompleti o non UTF-8.".into(),
        );
    }
    if diff.original_path.is_some()
        || !matches!(
            diff.status.as_str(),
            "modified" | "added" | "deleted" | "untracked"
        )
    {
        return Err(
            "Operazione sui blocchi non disponibile per rinominati, copie o cambi di tipo.".into(),
        );
    }
    // Refuse symlinks at every path component; never traverse a symlink to write.
    let mut current = root.to_path_buf();
    for component in Path::new(file_path).components() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(
                    "Operazione sui blocchi non disponibile per collegamenti simbolici.".into(),
                );
            }
            Ok(metadata) if current == root.join(file_path) && !metadata.is_file() => {
                return Err(
                    "Operazione sui blocchi non disponibile per questo tipo di file.".into(),
                );
            }
            Ok(_) => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => return Err(format!("File non accessibile: {error}")),
        }
    }
    let lines: Vec<&str> = diff.patch.split_inclusive('\n').collect();
    let starts: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter_map(|(i, line)| line.starts_with("@@ ").then_some(i))
        .collect();
    let start = *starts
        .get(index)
        .ok_or("Blocco non più disponibile. Aggiorna le modifiche.")?;
    let header = &lines[..starts[0]];
    if header.iter().any(|line| {
        line.split_whitespace()
            .any(|word| matches!(word, "120000" | "160000"))
            || line.starts_with("diff --cc ")
            || line.starts_with("diff --combined ")
    }) {
        return Err("Operazione sui blocchi non disponibile per symlink o submodule.".into());
    }
    let added = header
        .iter()
        .find_map(|line| line.strip_prefix("new file mode "));
    let deleted = header
        .iter()
        .find_map(|line| line.strip_prefix("deleted file mode "));
    if (added.is_some() || deleted.is_some()) && starts.len() != 1 {
        return Err("Per aggiungere o eliminare questo file seleziona il file intero.".into());
    }
    let old = quoted_path("a/", file_path);
    let new = quoted_path("b/", file_path);
    let mut patch = format!("diff --git {old} {new}\n");
    if let Some(mode) = added {
        patch.push_str(&format!("new file mode {mode}"));
    }
    if let Some(mode) = deleted {
        patch.push_str(&format!("deleted file mode {mode}"));
    }
    // Mode-only changes belong to the whole file, not a selected text hunk.
    patch.push_str(&format!(
        "--- {}\n+++ {}\n",
        if added.is_some() { "/dev/null" } else { &old },
        if deleted.is_some() { "/dev/null" } else { &new }
    ));
    let end = starts.get(index + 1).copied().unwrap_or(lines.len());
    patch.extend(lines[start..end].iter().copied());
    let mut args = vec!["apply", "--whitespace=nowarn"];
    if action != "discard" {
        args.push("--cached");
    }
    if action != "stage" {
        args.push("--reverse");
    }
    args.push("-");
    transaction
        .run(root, &args, patch.as_bytes())
        .map_err(|error| {
            format!(
                "Impossibile aggiornare il blocco: {}",
                error
                    .strip_prefix("Impossibile aggiornare lo stage: ")
                    .unwrap_or(&error)
            )
        })?;
    if action != "discard" {
        transaction.publish()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repository::git;
    use std::{
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "gitilla-hunks-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            let f = Self(path);
            f.run(&["init", "--initial-branch=main"]);
            for (key, value) in [
                ("user.name", "Fixture"),
                ("user.email", "fixture@example.invalid"),
                ("commit.gpgsign", "false"),
                ("core.hooksPath", "/dev/null"),
            ] {
                f.run(&["config", key, value]);
            }
            f
        }
        fn run(&self, args: &[&str]) -> Vec<u8> {
            let result = git(&self.0, args).unwrap();
            assert!(
                result.status.success(),
                "{args:?}: {}",
                String::from_utf8_lossy(&result.stderr)
            );
            result.stdout
        }
        fn write(&self, name: &str, contents: &str) {
            fs::write(self.0.join(name), contents).unwrap();
        }
        fn commit(&self) {
            self.run(&["add", "--all"]);
            self.run(&["commit", "-m", "fixture"]);
        }
        fn apply(&self, name: &str, group: &str, index: usize, action: &str) {
            let diff = read_diff(&self.0, name, group).unwrap();
            update_hunk(&self.0, name, group, index, &diff.patch, action).unwrap();
        }
        fn index(&self) -> Vec<u8> {
            fs::read(self.0.join(".git/index")).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn base() -> String {
        (1..=30).map(|n| format!("line {n}\n")).collect()
    }

    #[test]
    fn filtered_patch_cannot_apply_a_different_hunk() {
        let f = Fixture::new();
        let original = base();
        f.write("file", &original);
        f.commit();
        let changed = original
            .replace("line 1\n", "  line 1\n")
            .replace("line 25\n", "real change\n");
        f.write("file", &changed);
        for (group, action) in [
            ("unstaged", "stage"),
            ("unstaged", "discard"),
            ("staged", "unstage"),
        ] {
            if group == "staged" {
                f.run(&["add", "file"]);
            }
            let index = f.index();
            let patch = crate::diff::read_diff_with(&f.0, "file", group, true)
                .unwrap()
                .patch;
            assert!(patch.contains("+real change") && !patch.contains("+  line 1"));
            let error = update_hunk(&f.0, "file", group, 0, &patch, action).unwrap_err();
            assert!(error.contains("Il diff è cambiato"));
            assert_eq!(index, f.index());
            assert_eq!(changed, fs::read_to_string(f.0.join("file")).unwrap());
            assert!(!f.0.join(".git/index.lock").exists());
        }
    }

    #[test]
    fn selected_hunks_stage_unstage_and_discard_preserve_other_edits_and_index() {
        let f = Fixture::new();
        let base = base();
        f.write("file", &base);
        f.write("other", "base\n");
        f.commit();
        f.write("other", "already staged\n");
        f.run(&["add", "other"]);
        let edited = base
            .replace("line 2\n", "first edit\n")
            .replace("line 28\n", "last edit\n");
        f.write("file", &edited);
        f.apply("file", "unstaged", 0, "stage");
        let indexed = String::from_utf8(f.run(&["show", ":file"])).unwrap();
        assert!(indexed.contains("first edit") && !indexed.contains("last edit"));
        assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), edited);
        f.apply("file", "staged", 0, "unstage");
        assert_eq!(f.run(&["show", ":file"]), base.as_bytes());
        f.apply("file", "unstaged", 1, "stage");
        let indexed = f.index();
        f.apply("file", "unstaged", 0, "discard");
        assert_eq!(f.index(), indexed);
        assert_eq!(
            fs::read_to_string(f.0.join("file")).unwrap(),
            base.replace("line 28\n", "last edit\n")
        );
        assert_eq!(f.run(&["show", ":other"]), b"already staged\n");
    }

    #[test]
    fn stale_patch_invalid_index_and_operation_leave_data_untouched() {
        let f = Fixture::new();
        f.write("file", "one\n");
        f.commit();
        f.write("file", "two\n");
        let patch = read_diff(&f.0, "file", "unstaged").unwrap().patch;
        let index = f.index();
        for (group, hunk, expected, action) in [
            ("unstaged", 2, patch.as_str(), "discard"),
            ("unstaged", 0, "forged patch", "stage"),
            ("staged", 0, patch.as_str(), "discard"),
        ] {
            assert!(update_hunk(&f.0, "file", group, hunk, expected, action).is_err());
            assert_eq!(f.index(), index);
            assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), "two\n");
        }
        f.write("file", "three\n");
        assert!(
            update_hunk(&f.0, "file", "unstaged", 0, &patch, "discard")
                .unwrap_err()
                .contains("cambiato")
        );
        assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), "three\n");
        fs::write(f.0.join(".git/index.lock"), "external").unwrap();
        assert!(
            update_hunk(&f.0, "file", "unstaged", 0, &patch, "stage")
                .unwrap_err()
                .contains("occupato")
        );
    }

    #[test]
    fn new_deleted_and_literal_names_round_trip() {
        let f = Fixture::new();
        let names = ["space name", "line\nè", "\"quote\\name", ":(glob)*"]
            .map(crate::test_support::portable_name);
        for name in names {
            f.write(name, "added\n");
            f.apply(name, "unstaged", 0, "stage");
            assert_eq!(f.run(&["show", &format!(":{name}")]), b"added\n");
            f.apply(name, "staged", 0, "unstage");
            assert!(
                f.run(&["--literal-pathspecs", "ls-files", "--", name])
                    .is_empty(),
                "remaining index entry for {name:?}: {:?}",
                String::from_utf8_lossy(&f.run(&["ls-files", "--stage"]))
            );
            f.apply(name, "unstaged", 0, "stage");
        }
        f.commit();
        for name in ["space name", "line\nè"].map(crate::test_support::portable_name) {
            fs::remove_file(f.0.join(name)).unwrap();
            f.apply(name, "unstaged", 0, "stage");
            f.apply(name, "staged", 0, "unstage");
            assert_eq!(f.run(&["show", &format!(":{name}")]), b"added\n");
            let index = f.index();
            f.apply(name, "unstaged", 0, "discard");
            assert_eq!(f.index(), index);
            assert_eq!(fs::read_to_string(f.0.join(name)).unwrap(), "added\n");
        }
    }

    #[test]
    fn discard_new_file_preserves_unrelated_files_and_exact_real_index() {
        let f = Fixture::new();
        f.write("tracked", "base\n");
        f.commit();
        f.write("tracked", "staged\n");
        f.run(&["add", "tracked"]);
        f.write("tracked", "worktree\n");
        f.write("keep untracked", "keep me\n");
        f.write("discard new", "remove me");
        let index = f.index();
        f.apply("discard new", "unstaged", 0, "discard");
        assert!(!f.0.join("discard new").exists());
        assert_eq!(index, f.index());
        assert_eq!(fs::read(f.0.join("tracked")).unwrap(), b"worktree\n");
        assert_eq!(fs::read(f.0.join("keep untracked")).unwrap(), b"keep me\n");
    }

    #[test]
    fn no_final_newline_hunk_roundtrip_and_discard_preserve_bytes() {
        let f = Fixture::new();
        f.write("file", "old final line");
        f.commit();
        f.write("file", "new final line");
        f.apply("file", "unstaged", 0, "stage");
        assert_eq!(f.run(&["show", ":file"]), b"new final line");
        f.apply("file", "staged", 0, "unstage");
        assert_eq!(f.run(&["show", ":file"]), b"old final line");
        assert_eq!(fs::read(f.0.join("file")).unwrap(), b"new final line");
        let index = f.index();
        f.apply("file", "unstaged", 0, "discard");
        assert_eq!(index, f.index());
        assert_eq!(fs::read(f.0.join("file")).unwrap(), b"old final line");
    }

    #[test]
    fn stage_text_hunk_does_not_stage_executable_bit_change() {
        let f = Fixture::new();
        f.write("file", &base());
        f.commit();
        f.run(&["config", "core.filemode", "true"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(f.0.join("file"), fs::Permissions::from_mode(0o755)).unwrap();
        }
        f.write("file", &base().replace("line 2\n", "new line\n"));
        f.apply("file", "unstaged", 0, "stage");
        assert!(
            String::from_utf8(f.run(&["ls-files", "--stage", "file"]))
                .unwrap()
                .starts_with("100644")
        );
    }

    #[test]
    fn conflicts_binary_symlinks_and_renames_are_refused() {
        let f = Fixture::new();
        f.write("file", &base());
        f.commit();
        f.run(&["checkout", "-b", "other"]);
        f.write("file", "other\n");
        f.commit();
        f.run(&["checkout", "main"]);
        f.write("file", "main\n");
        f.commit();
        assert!(!git(&f.0, &["merge", "other"]).unwrap().status.success());
        let before = f.index();
        assert!(update_hunk(&f.0, "file", "conflicts", 0, "", "stage").is_err());
        assert_eq!(before, f.index());
        let f = Fixture::new();
        f.write("file", &base());
        f.commit();
        f.run(&["mv", "file", "renamed"]);
        let diff = read_diff(&f.0, "renamed", "staged").unwrap();
        assert!(update_hunk(&f.0, "renamed", "staged", 0, &diff.patch, "unstage").is_err());
        let head = String::from_utf8(f.run(&["rev-parse", "HEAD"])).unwrap();
        f.run(&[
            "update-index",
            "--add",
            "--cacheinfo",
            "160000",
            head.trim(),
            "sub",
        ]);
        let diff = read_diff(&f.0, "sub", "staged").unwrap();
        assert!(update_hunk(&f.0, "sub", "staged", 0, &diff.patch, "unstage").is_err());
        fs::write(f.0.join("binary"), b"hello\0binary").unwrap();
        let diff = read_diff(&f.0, "binary", "unstaged").unwrap();
        assert!(update_hunk(&f.0, "binary", "unstaged", 0, &diff.patch, "stage").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("renamed", f.0.join("link")).unwrap();
            let diff = read_diff(&f.0, "link", "unstaged").unwrap();
            assert!(update_hunk(&f.0, "link", "unstaged", 0, &diff.patch, "stage").is_err());
        }
    }
}
