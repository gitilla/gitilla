use crate::{
    repository::inspect_repository,
    staging::IndexTransaction,
    worktree::{WorktreeChanges, read_worktree_changes},
};
use std::{fs, path::Path};

fn writable_root(path: &Path) -> Result<String, String> {
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err("Un repository bare non ha file da ignorare.".into());
    }
    Ok(repository.path)
}

fn tracked_paths(output: &[u8]) -> Result<Vec<String>, String> {
    output
        .split(|byte| *byte == 0)
        .filter(|value| !value.is_empty())
        .map(|value| {
            String::from_utf8(value.to_vec())
                .map_err(|_| "Nome file nell’indice non UTF-8.".to_string())
        })
        .collect()
}

/// Appends the missing patterns to the root `.gitignore`, keeping its line endings.
fn append_patterns(root: &Path, patterns: &[String]) -> Result<(), String> {
    let file = root.join(".gitignore");
    let current = match fs::read_to_string(&file) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(format!("Impossibile leggere .gitignore: {error}")),
    };
    let newline = if current.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut next = current.clone();
    for pattern in patterns {
        if next.lines().any(|line| line.trim_end() == pattern) {
            continue;
        }
        if !next.is_empty() && !next.ends_with('\n') {
            next.push_str(newline);
        }
        next.push_str(pattern);
        next.push_str(newline);
    }
    if next != current {
        fs::write(&file, next)
            .map_err(|error| format!("Impossibile scrivere .gitignore: {error}"))?;
    }
    Ok(())
}

/// Adds patterns to the root `.gitignore`; with `untrack`, tracked files matching them leave the index too.
pub fn ignore_files(
    path: &Path,
    patterns: &[String],
    untrack: bool,
) -> Result<WorktreeChanges, String> {
    if patterns.is_empty() {
        return Err("Indica almeno un modello da ignorare.".into());
    }
    if patterns
        .iter()
        .any(|pattern| pattern.trim().is_empty() || pattern.contains(['\n', '\r', '\0']))
    {
        return Err("Modello .gitignore non valido.".into());
    }
    let root = writable_root(path)?;
    let root = Path::new(&root);
    // The index stays locked until .gitignore is written, so both change together.
    let transaction = if untrack {
        Some(IndexTransaction::new(root)?)
    } else {
        None
    };
    if let Some(transaction) = &transaction {
        let mut args = vec![
            "ls-files".to_string(),
            "-z".into(),
            "--cached".into(),
            "--ignored".into(),
        ];
        args.extend(
            patterns
                .iter()
                .map(|pattern| format!("--exclude={pattern}")),
        );
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let tracked = tracked_paths(&transaction.run(root, &args, &[])?.stdout)?;
        if !tracked.is_empty() {
            let targets: Vec<&str> = tracked.iter().map(String::as_str).collect();
            transaction.git(root, &["rm", "--cached", "--quiet"], &targets)?;
        }
    }
    append_patterns(root, patterns)?;
    if let Some(transaction) = transaction {
        transaction.publish()?;
    }
    read_worktree_changes(root)
}

/// Removes files from the index (`git rm --cached`) and leaves them on disk.
pub fn untrack_files(path: &Path, paths: &[String]) -> Result<WorktreeChanges, String> {
    if paths.is_empty() {
        return Err("Seleziona almeno un file.".into());
    }
    let root = writable_root(path)?;
    let root = Path::new(&root);
    let transaction = IndexTransaction::new(root)?;
    let targets: Vec<&str> = paths.iter().map(String::as_str).collect();
    transaction.git(root, &["rm", "--cached", "--quiet"], &targets)?;
    transaction.publish()?;
    read_worktree_changes(root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn ignore_appends_missing_patterns_once() {
        let f = Fixture::new("ignore-append");
        f.write(".gitignore", "node_modules/");
        f.write("debug.log", "x");
        f.commit("base");
        f.write("new.tmp", "x");
        ignore_files(&f.0, &strings(&["*.tmp", "node_modules/"]), false).unwrap();
        ignore_files(&f.0, &strings(&["*.tmp"]), false).unwrap();
        assert_eq!(
            fs::read_to_string(f.0.join(".gitignore")).unwrap(),
            "node_modules/\n*.tmp\n"
        );
        let changes = read_worktree_changes(&f.0).unwrap();
        assert!(changes.unstaged.iter().all(|file| file.path != "new.tmp"));
        // Without untrack, tracked files stay in the index.
        ignore_files(&f.0, &strings(&["/debug.log"]), false).unwrap();
        assert_eq!(f.run(&["ls-files", "debug.log"]), "debug.log");
    }

    #[test]
    fn ignore_and_untrack_removes_only_matching_tracked_files() {
        let f = Fixture::new("ignore-untrack");
        fs::create_dir_all(f.0.join("build/out")).unwrap();
        f.write("build/out/a.o", "a");
        f.write("build/keep.txt", "k");
        f.write("main.c", "m");
        f.write("other.o", "o");
        f.commit("base");
        ignore_files(&f.0, &strings(&["/build/out/"]), true).unwrap();
        assert_eq!(f.run(&["ls-files"]), "build/keep.txt\nmain.c\nother.o");
        assert!(f.0.join("build/out/a.o").exists());
        assert_eq!(
            fs::read_to_string(f.0.join(".gitignore")).unwrap(),
            "/build/out/\n"
        );
        ignore_files(&f.0, &strings(&["*.o"]), true).unwrap();
        assert_eq!(f.run(&["ls-files"]), "build/keep.txt\nmain.c");
        let changes = read_worktree_changes(&f.0).unwrap();
        assert!(
            changes
                .staged
                .iter()
                .any(|file| file.path == "other.o" && file.status == "deleted")
        );
    }

    #[test]
    fn untrack_keeps_file_on_disk_and_rejects_bad_patterns() {
        let f = Fixture::new("untrack");
        f.write("secret.env", "s");
        f.write("weird [1].txt", "w");
        f.commit("base");
        untrack_files(&f.0, &strings(&["secret.env", "weird [1].txt"])).unwrap();
        assert_eq!(f.run(&["ls-files"]), "");
        assert!(f.0.join("secret.env").exists());
        assert!(ignore_files(&f.0, &strings(&["a\nb"]), false).is_err());
        assert!(ignore_files(&f.0, &[], false).is_err());
        assert!(!f.0.join(".gitignore").exists());
    }
}
