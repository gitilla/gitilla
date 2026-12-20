use crate::{
    repository::{ensure_idle, git, inspect_repository},
    worktree::{ChangedFile, WorktreeChanges, read_worktree_changes},
};
use std::{
    collections::{BTreeSet, HashSet},
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::atomic::{AtomicU64, Ordering},
};

static NEXT: AtomicU64 = AtomicU64::new(0);

pub(crate) struct IndexTransaction {
    index: PathBuf,
    lock: PathBuf,
    temporary: PathBuf,
    file: Option<File>,
    published: bool,
}
impl Drop for IndexTransaction {
    fn drop(&mut self) {
        self.file.take();
        if !self.published {
            let _ = fs::remove_file(&self.lock);
        }
        let _ = fs::remove_file(&self.temporary);
        let _ = fs::remove_file(self.temporary.with_extension("lock"));
    }
}
impl IndexTransaction {
    pub(crate) fn new(root: &Path) -> Result<Self, String> {
        let output = git(
            root,
            &["rev-parse", "--path-format=absolute", "--git-path", "index"],
        )?;
        let index = PathBuf::from(
            String::from_utf8(output.stdout)
                .map_err(|_| app_error!("staging.error.indexPathNotUtf8"))?
                .trim_end_matches('\n'),
        );
        if !output.status.success() || !index.is_absolute() {
            return Err(app_error!("staging.error.indexNotFound"));
        }
        let lock = PathBuf::from(format!("{}.lock", index.display()));
        let file = OpenOptions::new().write(true).create_new(true).open(&lock)
            .map_err(|error| app_error!("stash.error.indexBusy", error = error))?;
        let temporary = index.with_file_name(format!(
            "gitilla-index-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let transaction = Self {
            index,
            lock,
            temporary,
            file: Some(file),
            published: false,
        };
        if transaction.index.exists() {
            let bytes = fs::read(&transaction.index)
                .map_err(|error| app_error!("stash.error.indexReadFailed", error = error))?;
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&transaction.temporary)
                .and_then(|mut file| file.write_all(&bytes))
                .map_err(|error| app_error!("stash.error.prepareIndexFailed", error = error))?;
        }
        Ok(transaction)
    }
    pub(crate) fn git(&self, root: &Path, args: &[&str], targets: &[&str]) -> Result<Output, String> {
        let mut input = Vec::new();
        for target in targets {
            input.extend_from_slice(target.as_bytes());
            input.push(0);
        }
        let mut args = args.to_vec();
        args.extend(["--pathspec-from-file=-", "--pathspec-file-nul"]);
        self.run(root, &args, &input)
    }
    pub(crate) fn run(&self, root: &Path, args: &[&str], input: &[u8]) -> Result<Output, String> {
        let mut command = Command::new("git");
        crate::repository::hide_console_window(&mut command);
        command
            .arg("-C")
            .arg(root)
            .args(args)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_LITERAL_PATHSPECS", "1");
        for key in [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_COMMON_DIR",
            "GIT_INDEX_FILE",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            "GIT_NAMESPACE",
        ] {
            command.env_remove(key);
        }
        command
            .env("GIT_INDEX_FILE", &self.temporary)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let activity = crate::activity::Capture::start(root, &mut command);
        let mut child = command
            .spawn()
            .map_err(|error| app_error!("stash.error.gitRunFailed", error = error))?;
        let written = child.stdin.take().unwrap().write_all(input);
        let output = child
            .wait_with_output()
            .map_err(|error| app_error!("staging.error.waitFailed", error = error))?;
        if let Some(activity) = activity { activity.finish(&output); }
        if output.status.success() {
            written.map_err(|error| app_error!("staging.error.sendPathsFailed", error = error))?;
        }
        if !output.status.success() {
            return Err(app_error!("hunk.error.stagingUpdateFailed", error = String::from_utf8_lossy(&output.stderr).trim()));
        }
        Ok(output)
    }
    pub(crate) fn publish(mut self) -> Result<(), String> {
        let bytes = fs::read(&self.temporary)
            .map_err(|error| app_error!("staging.error.readNewIndexFailed", error = error))?;
        let file = self.file.as_mut().unwrap();
        file.write_all(&bytes)
            .and_then(|_| file.sync_all())
            .map_err(|error| app_error!("staging.error.saveIndexFailed", error = error))?;
        self.file.take();
        fs::rename(&self.lock, &self.index)
            .map_err(|error| app_error!("staging.error.indexUpdateFailed", error = error))?;
        self.published = true;
        Ok(())
    }
}

pub fn update_stage(
    path: &Path,
    paths: Option<Vec<String>>,
    action: &str,
) -> Result<WorktreeChanges, String> {
    if !matches!(action, "stage" | "unstage") {
        return Err(app_error!("staging.error.invalidOperation"));
    }
    if paths.as_ref().is_some_and(Vec::is_empty) {
        return Err(app_error!("stash.error.selectFile"));
    }
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("staging.error.bareRepository"));
    }
    let root = Path::new(&repository.path);
    let transaction = IndexTransaction::new(root)?;
    // The real index lock is held before validating current status and HEAD.
    let changes = read_worktree_changes(root)?;
    let files = if action == "stage" {
        &changes.unstaged
    } else {
        &changes.staged
    };
    let selected: Vec<&ChangedFile> = match paths {
        None => files.iter().collect(),
        Some(paths) => {
            let mut selected = Vec::new();
            let mut seen = HashSet::new();
            for path in paths {
                if !seen.insert(path.clone()) {
                    continue;
                }
                let file = files.iter().find(|file| file.path == path).ok_or_else(|| {
                    app_error!("stash.error.fileNotInList", path = path)
                })?;
                selected.push(file);
            }
            selected
        }
    };
    if selected.is_empty() {
        return Ok(changes);
    }
    let mut targets = BTreeSet::new();
    let mut deletions = BTreeSet::new();
    for file in &selected {
        targets.insert(file.path.as_str());
        if action == "stage" && file.worktree_status == "D" {
            deletions.insert(file.path.as_str());
        }
        if (action == "unstage" && file.index_status == "R")
            || (action == "stage" && file.worktree_status == "R")
        {
            if let Some(original) = &file.original_path {
                targets.insert(original.as_str());
                if action == "stage" {
                    deletions.insert(original.as_str());
                }
            }
        }
    }
    // Git pathspecs include descendants even in literal mode. Build the desired
    // exact entry set first; partial directory/file transitions can otherwise
    // silently remove an unselected index entry.
    let indexed = transaction.run(root, &["ls-files", "--stage", "-z"], &[])?;
    let mut final_paths: BTreeSet<String> = BTreeSet::new();
    for record in indexed.stdout.split(|b| *b == 0).filter(|v| !v.is_empty()) {
        let (_, path) = record.split_at(
            record
                .iter()
                .position(|b| *b == b'\t')
                .ok_or_else(|| app_error!("staging.error.invalidIndex"))?
                + 1,
        );
        let path = std::str::from_utf8(path).map_err(|_| app_error!("staging.error.indexNameNotUtf8"))?;
        if !targets.contains(path) {
            final_paths.insert(path.to_string());
        }
    }
    let mut restore = Vec::new();
    if action == "stage" {
        for path in targets.difference(&deletions) {
            final_paths.insert((*path).to_string());
        }
    } else if let Some(head) = inspect_repository(root)?.head {
        let tree = transaction.run(root, &["ls-tree", "-r", "-z", "--full-tree", &head], &[])?;
        for record in tree.stdout.split(|b| *b == 0).filter(|v| !v.is_empty()) {
            let tab = record
                .iter()
                .position(|b| *b == b'\t')
                .ok_or_else(|| app_error!("staging.error.invalidTree"))?;
            let path = std::str::from_utf8(&record[tab + 1..])
                .map_err(|_| app_error!("staging.error.headNameNotUtf8"))?;
            if targets.contains(path) {
                final_paths.insert(path.to_string());
                let header =
                    std::str::from_utf8(&record[..tab]).map_err(|_| app_error!("staging.error.invalidTree"))?;
                let mut columns = header.split(' ');
                let mode = columns.next().ok_or_else(|| app_error!("staging.error.invalidTree"))?;
                columns.next();
                let hash = columns.next().ok_or_else(|| app_error!("staging.error.invalidTree"))?;
                restore.extend_from_slice(format!("{mode} {hash}\t{path}").as_bytes());
                restore.push(0);
            }
        }
    }
    for path in &final_paths {
        for (offset, _) in path.match_indices('/') {
            if final_paths.contains(&path[..offset]) {
                return Err(app_error!("stash.error.selectRelatedChanges", path = path));
            }
        }
    }
    let nul_paths = |paths: &BTreeSet<&str>| {
        let mut bytes = Vec::new();
        for path in paths {
            bytes.extend_from_slice(path.as_bytes());
            bytes.push(0);
        }
        bytes
    };
    if action == "stage" {
        if !deletions.is_empty() {
            transaction.run(
                root,
                &["update-index", "--force-remove", "-z", "--stdin"],
                &nul_paths(&deletions),
            )?;
        }
        let additions: Vec<&str> = targets.difference(&deletions).copied().collect();
        if !additions.is_empty() {
            transaction.git(root, &["add", "--all"], &additions)?;
        }
    } else {
        transaction.run(
            root,
            &["update-index", "--force-remove", "-z", "--stdin"],
            &nul_paths(&targets),
        )?;
        if !restore.is_empty() {
            transaction.run(root, &["update-index", "-z", "--index-info"], &restore)?;
        }
    }
    transaction.publish()?;
    read_worktree_changes(root)
}

/// The repository root, once discarding is allowed there.
pub fn discard_all_check(path: &Path) -> Result<PathBuf, String> {
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("changes.error.bareNothingToDiscard"));
    }
    let root = PathBuf::from(&repository.path);
    ensure_idle(&root)?;
    Ok(root)
}

pub fn discard_all(path: &Path) -> Result<WorktreeChanges, String> {
    let repository = inspect_repository(path)?;
    let root = discard_all_check(path)?;
    let root = root.as_path();
    // Untracked files are removed too; ignored files stay.
    let reset: &[&str] = if repository.head.is_some() {
        &["reset", "--hard", "--quiet", "HEAD", "--"]
    } else {
        &["read-tree", "--empty"]
    };
    for args in [reset, &["clean", "-fdq", "--"]] {
        let output = git(root, args)?;
        if !output.status.success() {
            return Err(app_error!("changes.error.discardFailed", error = String::from_utf8_lossy(&output.stderr).trim()));
        }
    }
    read_worktree_changes(root)
}

/// Brings the chosen files back to HEAD, staged and unstaged; new files leave the disk. They are
/// stashed alone and the entry dropped at once, so its dangling commit is what undo applies;
/// `None` without a first commit, where there is nothing to stash and the files are just removed.
pub fn discard_files(path: &Path, paths: &[String]) -> Result<(Option<String>, WorktreeChanges), String> {
    let repository = inspect_repository(path)?;
    let root = discard_all_check(path)?;
    let root = root.as_path();
    if paths.is_empty() {
        return Err(app_error!("restore.error.noFilesSelected"));
    }
    let failed = |output: Output| app_error!("changes.error.discardFailed", error = String::from_utf8_lossy(&output.stderr).trim());
    if repository.head.is_none() {
        for command in [&["--literal-pathspecs", "rm", "--cached", "-r", "-q", "--ignore-unmatch", "--"][..], &["--literal-pathspecs", "clean", "-fdq", "--"]] {
            let mut args = command.to_vec();
            args.extend(paths.iter().map(String::as_str));
            let output = git(root, &args)?;
            if !output.status.success() {
                return Err(failed(output));
            }
        }
        return Ok((None, read_worktree_changes(root)?));
    }
    let before = git(root, &["rev-parse", "-q", "--verify", "refs/stash"])?.stdout;
    crate::stash::create_stash(root, "gitilla: discard", Some(paths.to_vec()))?;
    let saved = git(root, &["rev-parse", "-q", "--verify", "refs/stash"])?;
    let saved = (saved.status.success() && saved.stdout != before).then(|| String::from_utf8_lossy(&saved.stdout).trim().to_owned());
    if saved.is_some() {
        let output = git(root, &["stash", "drop", "-q", "stash@{0}"])?;
        if !output.status.success() {
            return Err(failed(output));
        }
    }
    Ok((saved, read_worktree_changes(root)?))
}

/// Undoes `discard_files`: puts back the index entries and working files kept in `saved`, path by
/// path, because `git stash apply` refuses while other files have staged changes.
pub fn restore_discarded_files(root: &Path, saved: &str) -> Result<(), String> {
    let names = |args: &[&str]| -> Result<BTreeSet<String>, String> {
        let output = git(root, args)?;
        if !output.status.success() {
            return Err(app_error!("reword.error.gitFailed", error = String::from_utf8_lossy(&output.stderr).trim()));
        }
        Ok(output.stdout.split(|byte| *byte == 0).filter(|name| !name.is_empty()).map(|name| String::from_utf8_lossy(name).into_owned()).collect())
    };
    let (base, index, untracked) = (format!("{saved}^1"), format!("{saved}^2"), format!("{saved}^3"));
    let has_untracked = git(root, &["rev-parse", "-q", "--verify", &format!("{untracked}^{{commit}}")])?.status.success();
    // The stash holds only the discarded files, so what it changes is exactly what comes back.
    let mut targets = names(&["diff", "--no-renames", "--name-only", "-z", &base, saved])?;
    targets.extend(names(&["diff", "--no-renames", "--name-only", "-z", &base, &index])?);
    let new_files = if has_untracked { names(&["ls-tree", "-r", "--name-only", "-z", &untracked])? } else { BTreeSet::new() };
    // Restore only accepts paths it finds in the source or in the index.
    let present = |tree: Option<&str>| -> Result<BTreeSet<String>, String> {
        let mut args = match tree {
            Some(tree) => vec!["--literal-pathspecs", "ls-tree", "-r", "--name-only", "-z", tree, "--"],
            None => vec!["--literal-pathspecs", "ls-files", "-z", "--"],
        };
        args.extend(targets.iter().map(String::as_str));
        names(&args)
    };
    let indexed = present(None)?;
    let worktree: BTreeSet<_> = present(Some(saved))?.union(&indexed).cloned().collect();
    let staged: BTreeSet<_> = present(Some(&index))?.union(&indexed).cloned().collect();
    for (source, area, paths) in [(saved, "--worktree", &worktree), (untracked.as_str(), "--worktree", &new_files), (index.as_str(), "--staged", &staged)] {
        if paths.is_empty() {
            continue;
        }
        let source = format!("--source={source}");
        let mut args = vec!["--literal-pathspecs", "restore", "-q", source.as_str(), area, "--"];
        args.extend(paths.iter().map(String::as_str));
        let output = git(root, &args)?;
        if !output.status.success() {
            return Err(app_error!("reword.error.gitFailed", error = String::from_utf8_lossy(&output.stderr).trim()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "gitilla-stage-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            let result = Self(crate::repository::canonical(&path).unwrap());
            result.run(&["init", "--initial-branch=main"]);
            for (key, value) in [
                ("user.name", "Fixture"),
                ("user.email", "test@example.invalid"),
                ("commit.gpgsign", "false"),
                ("core.hooksPath", "/dev/null"),
            ] {
                result.run(&["config", key, value]);
            }
            result
        }
        fn run(&self, args: &[&str]) -> Vec<u8> {
            let output = git(&self.0, args).unwrap();
            assert!(
                output.status.success(),
                "{:?}: {}",
                args,
                String::from_utf8_lossy(&output.stderr)
            );
            output.stdout
        }
        fn write(&self, path: &str, value: &str) {
            fs::write(self.0.join(path), value).unwrap();
        }
        fn commit(&self) {
            self.run(&["add", "--all"]);
            self.run(&["commit", "--allow-empty", "-m", "fixture"]);
        }
        fn apply(&self, action: &str, paths: &[&str]) -> WorktreeChanges {
            update_stage(
                &self.0,
                Some(paths.iter().map(|v| v.to_string()).collect()),
                action,
            )
            .unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn selected_and_all_preserve_worktree_head_and_unselected_index() {
        let f = Fixture::new();
        f.write("dual", "base");
        f.write("other", "base");
        f.commit();
        let head = f.run(&["rev-parse", "HEAD"]);
        f.write("other", "staged-other");
        f.run(&["add", "other"]);
        f.write("dual", "stage-one");
        f.apply("stage", &["dual"]);
        f.write("dual", "worktree-two");
        assert_eq!(read_worktree_changes(&f.0).unwrap().unstaged.len(), 1);
        f.apply("unstage", &["dual"]);
        assert_eq!(f.run(&["show", ":other"]), b"staged-other");
        assert_eq!(fs::read(f.0.join("dual")).unwrap(), b"worktree-two");
        let staged = update_stage(&f.0, None, "stage").unwrap();
        assert_eq!(staged.staged.len(), 2);
        assert!(staged.unstaged.is_empty());
        let unstaged = update_stage(&f.0, None, "unstage").unwrap();
        assert!(unstaged.staged.is_empty());
        assert_eq!(unstaged.unstaged.len(), 2);
        assert_eq!(head, f.run(&["rev-parse", "HEAD"]));
        assert_eq!(fs::read(f.0.join("dual")).unwrap(), b"worktree-two");
    }

    #[test]
    fn literal_names_unborn_and_symlinks() {
        let f = Fixture::new();
        let names = [":(glob)*", "line\nè", "--option"].map(crate::test_support::portable_name);
        for name in names {
            f.write(name, "hello");
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink("line\nè", f.0.join("link")).unwrap();
        let staged = update_stage(&f.0, None, "stage").unwrap();
        assert!(staged.unstaged.is_empty());
        let changed = crate::test_support::portable_name("line\nè");
        f.write(changed, "changed after stage");
        f.apply("unstage", &[changed]);
        assert_eq!(fs::read(f.0.join(changed)).unwrap(), b"changed after stage");
        let result = update_stage(&f.0, None, "unstage").unwrap();
        assert!(result.staged.is_empty());
        assert!(f.0.join(crate::test_support::portable_name(":(glob)*")).exists());
        #[cfg(unix)]
        assert!(
            fs::symlink_metadata(f.0.join("link"))
                .unwrap()
                .file_type()
                .is_symlink()
        );
    }

    #[test]
    fn rename_restore_and_staging_rename_destination_does_not_touch_recreated_source() {
        let f = Fixture::new();
        f.write("old", "original");
        f.write("delete", "deleted");
        f.commit();
        f.run(&["mv", "old", "new"]);
        f.write("old", "recreated");
        f.write("new", "modified renamed");
        f.apply("stage", &["new"]);
        assert!(f.run(&["ls-files", "--", "old"]).is_empty());
        assert_eq!(fs::read(f.0.join("old")).unwrap(), b"recreated");
        // Restore an actual detected rename with its original contents.
        f.write("new", "original");
        f.apply("stage", &["new"]);
        let state = f.apply("unstage", &["new"]);
        assert!(state.staged.is_empty());
        assert_eq!(f.run(&["show", ":old"]), b"original");
        assert!(f.run(&["ls-files", "--", "new"]).is_empty());
        assert_eq!(fs::read(f.0.join("old")).unwrap(), b"recreated");
        fs::remove_file(f.0.join("delete")).unwrap();
        f.apply("stage", &["delete"]);
        f.apply("unstage", &["delete"]);
        assert!(!f.0.join("delete").exists());
        assert_eq!(f.run(&["show", ":delete"]), b"deleted");
    }

    #[test]
    fn rejects_invalid_selections_and_lock_without_partial_changes() {
        let f = Fixture::new();
        f.write("file", "one");
        f.commit();
        f.write("file", "two");
        let before = fs::read(f.0.join(".git/index")).unwrap();
        for paths in [
            vec![],
            vec!["file".to_string(), "../file".to_string()],
            vec!["/file".to_string()],
            vec!["missing".to_string()],
        ] {
            assert!(update_stage(&f.0, Some(paths), "stage").is_err());
            assert_eq!(before, fs::read(f.0.join(".git/index")).unwrap());
        }
        fs::write(f.0.join(".git/index.lock"), "external lock").unwrap();
        assert!(
            update_stage(&f.0, None, "stage")
                .unwrap_err()
                .contains("stash.error.indexBusy")
        );
        assert_eq!(
            fs::read(f.0.join(".git/index.lock")).unwrap(),
            b"external lock"
        );
        assert_eq!(before, fs::read(f.0.join(".git/index")).unwrap());
    }

    #[test]
    fn conflicts_refused_and_stage_all_skips_conflicts() {
        let f = Fixture::new();
        f.write("conflict", "base");
        f.commit();
        f.run(&["checkout", "-b", "other"]);
        f.write("conflict", "other");
        f.commit();
        f.run(&["checkout", "main"]);
        f.write("conflict", "main");
        f.commit();
        assert!(!git(&f.0, &["merge", "other"]).unwrap().status.success());
        f.write("normal", "new");
        let unmerged = f.run(&["ls-files", "--unmerged", "-z"]);
        assert!(update_stage(&f.0, Some(vec!["conflict".into()]), "stage").is_err());
        let changes = update_stage(&f.0, None, "stage").unwrap();
        assert_eq!(changes.conflicts.len(), 1);
        assert_eq!(changes.staged.len(), 1);
        assert_eq!(unmerged, f.run(&["ls-files", "--unmerged", "-z"]));
        update_stage(&f.0, None, "unstage").unwrap();
        assert_eq!(unmerged, f.run(&["ls-files", "--unmerged", "-z"]));
    }
    #[test]
    fn uses_linked_worktree_index_and_handles_submodule_pointer_only() {
        let f = Fixture::new();
        f.write("file", "base");
        f.commit();
        let primary_index = fs::read(f.0.join(".git/index")).unwrap();
        let linked = f.0.join("linked");
        f.run(&["worktree", "add", "-b", "linked", linked.to_str().unwrap()]);
        fs::write(linked.join("file"), "linked change").unwrap();
        let changes = update_stage(&linked, None, "stage").unwrap();
        assert_eq!(changes.staged.len(), 1);
        assert_eq!(primary_index, fs::read(f.0.join(".git/index")).unwrap());
        update_stage(&linked, None, "unstage").unwrap();
        assert_eq!(fs::read(linked.join("file")).unwrap(), b"linked change");

        let child = Fixture::new();
        child.write("child", "one");
        child.commit();
        f.run(&[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            child.0.to_str().unwrap(),
            "sub",
        ]);
        f.commit();
        let sub = Fixture(f.0.join("sub"));
        sub.run(&["config", "user.name", "Fixture"]);
        sub.run(&["config", "user.email", "test@example.invalid"]);
        sub.run(&["config", "commit.gpgsign", "false"]);
        sub.run(&["config", "core.hooksPath", "/dev/null"]);
        sub.write("child", "two");
        sub.commit();
        let sub_head = sub.run(&["rev-parse", "HEAD"]);
        f.apply("stage", &["sub"]);
        assert_eq!(
            read_worktree_changes(&f.0)
                .unwrap()
                .staged
                .iter()
                .filter(|v| v.path == "sub")
                .count(),
            1
        );
        f.apply("unstage", &["sub"]);
        assert_eq!(sub_head, sub.run(&["rev-parse", "HEAD"]));
        sub.write("child", "dirty worktree");
        f.apply("stage", &["sub"]);
        assert_eq!(fs::read(sub.0.join("child")).unwrap(), b"dirty worktree");
    }
    #[test]
    fn directory_file_transitions_do_not_stage_or_unstage_unselected_descendants() {
        let f = Fixture::new();
        f.write("config", "old file");
        f.commit();
        fs::remove_file(f.0.join("config")).unwrap();
        fs::create_dir(f.0.join("config")).unwrap();
        f.write("config/new", "new child");
        let state = f.apply("stage", &["config"]);
        assert_eq!(state.staged.len(), 1);
        assert_eq!(state.staged[0].path, "config");
        assert_eq!(state.unstaged.len(), 1);
        assert_eq!(state.unstaged[0].path, "config/new");
        f.apply("unstage", &["config"]);
        assert_eq!(f.run(&["show", ":config"]), b"old file");
        let unchanged = fs::read(f.0.join(".git/index")).unwrap();
        assert!(
            update_stage(&f.0, Some(vec!["config/new".into()]), "stage")
                .unwrap_err()
                .contains("stash.error.selectRelatedChanges")
        );
        assert_eq!(unchanged, fs::read(f.0.join(".git/index")).unwrap());
        update_stage(&f.0, None, "stage").unwrap();
        let unchanged = fs::read(f.0.join(".git/index")).unwrap();
        assert!(
            update_stage(&f.0, Some(vec!["config".into()]), "unstage")
                .unwrap_err()
                .contains("stash.error.selectRelatedChanges")
        );
        assert_eq!(unchanged, fs::read(f.0.join(".git/index")).unwrap());
        f.apply("unstage", &["config/new"]);
        assert!(f.run(&["ls-files", "--", "config"]).is_empty());
        assert_eq!(fs::read(f.0.join("config/new")).unwrap(), b"new child");
        f.apply("unstage", &["config"]);
        assert_eq!(f.run(&["show", ":config"]), b"old file");

        let inverse = Fixture::new();
        fs::create_dir(inverse.0.join("config")).unwrap();
        inverse.write("config/old", "old child");
        inverse.commit();
        fs::remove_file(inverse.0.join("config/old")).unwrap();
        fs::remove_dir(inverse.0.join("config")).unwrap();
        inverse.write("config", "new file");
        let before = fs::read(inverse.0.join(".git/index")).unwrap();
        assert!(
            update_stage(&inverse.0, Some(vec!["config".into()]), "stage")
                .unwrap_err()
                .contains("stash.error.selectRelatedChanges")
        );
        assert_eq!(before, fs::read(inverse.0.join(".git/index")).unwrap());
        inverse.apply("stage", &["config/old"]);
        inverse.apply("stage", &["config"]);
        let before = fs::read(inverse.0.join(".git/index")).unwrap();
        assert!(
            update_stage(&inverse.0, Some(vec!["config/old".into()]), "unstage")
                .unwrap_err()
                .contains("stash.error.selectRelatedChanges")
        );
        assert_eq!(before, fs::read(inverse.0.join(".git/index")).unwrap());
        update_stage(&inverse.0, None, "unstage").unwrap();
        assert_eq!(inverse.run(&["show", ":config/old"]), b"old child");
        assert_eq!(fs::read(inverse.0.join("config")).unwrap(), b"new file");
    }

    #[test]
    fn staging_every_file_of_a_folder_in_one_call_leaves_siblings_alone() {
        let f = Fixture::new();
        for folder in ["src/components/deep", "docs"] {
            fs::create_dir_all(f.0.join(folder)).unwrap();
        }
        f.write("src/App.tsx", "base");
        f.write("src/components/File.tsx", "base");
        f.write("src/components/deep/Other.tsx", "base");
        f.write("docs/guida.md", "base");
        f.commit();
        f.write("src/App.tsx", "changed");
        f.write("src/components/File.tsx", "changed");
        f.write("src/components/deep/Other.tsx", "changed");
        f.write("docs/guida.md", "changed");
        // The tree view sends every path below the folder, subfolders included.
        let folder = ["src/App.tsx", "src/components/File.tsx", "src/components/deep/Other.tsx"];
        let staged = f.apply("stage", &folder);
        assert_eq!(staged.staged.len(), 3);
        assert_eq!(staged.unstaged.len(), 1);
        assert_eq!(staged.unstaged[0].path, "docs/guida.md");
        assert_eq!(f.run(&["show", ":src/components/deep/Other.tsx"]), b"changed");
        let unstaged = f.apply("unstage", &folder);
        assert!(unstaged.staged.is_empty());
        assert_eq!(unstaged.unstaged.len(), 4);
        assert_eq!(fs::read(f.0.join("src/App.tsx")).unwrap(), b"changed");
    }

    #[test]
    fn discard_all_restores_head_and_removes_untracked_but_keeps_ignored() {
        let f = Fixture::new();
        f.write(".gitignore", "ignored\n");
        f.write("tracked", "base");
        f.commit();
        f.write("tracked", "changed");
        f.write("staged", "new");
        f.run(&["add", "staged"]);
        fs::create_dir(f.0.join("dir")).unwrap();
        f.write("dir/untracked", "new");
        f.write("ignored", "keep");
        let changes = discard_all(&f.0).unwrap();
        assert!(changes.staged.is_empty() && changes.unstaged.is_empty());
        assert_eq!(fs::read(f.0.join("tracked")).unwrap(), b"base");
        assert!(!f.0.join("staged").exists() && !f.0.join("dir").exists());
        assert_eq!(fs::read(f.0.join("ignored")).unwrap(), b"keep");
    }
}
