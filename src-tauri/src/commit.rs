use crate::{
    repository::{git, inspect_repository},
    worktree::read_worktree_changes,
};
use serde::Serialize;
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

#[derive(Debug, Serialize)]
pub struct CommitResult {
    pub id: String,
    pub summary: String,
}

/// Commit only the current index. Git owns its normal index/ref locks and runs
/// the repository's configured hooks and signing, unless `skip_hooks` passes
/// --no-verify; no path or -a flag is passed.
pub fn create_commit(
    path: &Path,
    summary: &str,
    description: &str,
    skip_hooks: bool,
) -> Result<CommitResult, String> {
    commit(path, summary, description, None, skip_hooks)
}

pub fn amend_commit(
    path: &Path,
    summary: &str,
    description: &str,
    expected_head: &str,
    skip_hooks: bool,
) -> Result<CommitResult, String> {
    crate::repository::ensure_idle(path)?;
    commit(path, summary, description, Some(expected_head), skip_hooks)
}

fn commit(
    path: &Path,
    summary: &str,
    description: &str,
    amend_head: Option<&str>,
    skip_hooks: bool,
) -> Result<CommitResult, String> {
    let summary = summary.trim();
    if summary.is_empty() || summary.contains(['\n', '\r', '\0']) {
        return Err(app_error!("commit.error.invalidSummary"));
    }
    if description.contains('\0') {
        return Err(app_error!("commit.error.invalidDescription"));
    }
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err(app_error!("commit.error.bareNoChanges"));
    }
    let root = Path::new(&repository.path);
    if let Some(expected) = amend_head {
        if repository.head.as_deref() != Some(expected) {
            return Err(
                app_error!("commitForm.error.headChanged"),
            );
        }
    }
    for state in [
        "rebase-merge",
        "rebase-apply",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "sequencer",
    ] {
        let output = git(
            root,
            &["rev-parse", "--path-format=absolute", "--git-path", state],
        )?;
        if !output.status.success() {
            return Err(app_error!("commit.error.checkOperationsFailed"));
        }
        let state_path =
            String::from_utf8(output.stdout).map_err(|_| app_error!("commit.error.statePathNotUtf8"))?;
        if Path::new(state_path.trim_end_matches('\n')).exists() {
            return Err(
                app_error!("commit.error.sequenceInProgress"),
            );
        }
    }
    let changes = read_worktree_changes(root)?;
    if !changes.conflicts.is_empty() {
        return Err(
            app_error!("commit.error.unresolvedConflicts"),
        );
    }
    let staged = git(root, &["diff", "--cached", "--quiet", "--exit-code"])?;
    match staged.status.code() {
        Some(0) if amend_head.is_some() => (),
        Some(0) => return Err(app_error!("commit.error.nothingStaged")),
        Some(1) => (),
        _ => {
            return Err(app_error!("commit.error.readStagingFailed", error = String::from_utf8_lossy(&staged.stderr).trim()));
        }
    }
    let description = description.trim();
    let message = if description.is_empty() {
        format!("{summary}\n")
    } else {
        format!("{summary}\n\n{description}\n")
    };
    crate::signing::prepare(root);
    let mut command = Command::new("git");
    crate::repository::hide_console_window(&mut command);
    if amend_head.is_some() {
        command
            .arg("-C")
            .arg(root)
            .args(["commit", "--amend", "--allow-empty"]);
    } else {
        command.arg("-C").arg(root).arg("commit");
    }
    if skip_hooks {
        command.arg("--no-verify");
    }
    command
        .args(["--cleanup=whitespace", "--file=-"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .env("GIT_EDITOR", ":")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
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
    let activity = crate::activity::Capture::start(root, &mut command);
    let mut child = command
        .spawn()
        .map_err(|error| app_error!("commit.error.runFailed", error = error))?;
    let written = child.stdin.take().unwrap().write_all(message.as_bytes());
    let output = child
        .wait_with_output()
        .map_err(|error| app_error!("commit.error.waitFailed", error = error))?;
    if let Some(activity) = activity { activity.finish(&output); }
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        if let Some(error) = crate::signing::failure(&stderr) {
            return Err(error);
        }
        return Err(app_error!("commit.error.notCreated", detail = if stderr.trim().is_empty() {
                stdout.trim()
            } else {
                stderr.trim()
            }));
    }
    written.map_err(|error| {
        app_error!("commit.error.messageSendFailed", error = error)
    })?;
    let head = git(root, &["log", "-1", "--format=%H%x00%s"])?;
    if !head.status.success() {
        return Err(app_error!("commit.error.detailsUnreadable"));
    }
    let text = String::from_utf8_lossy(&head.stdout);
    let (id, actual_summary) = text.trim_end_matches('\n').split_once('\0')
        .ok_or_else(|| app_error!("commit.error.invalidDetails"))?;
    Ok(CommitResult {
        id: id.into(),
        summary: actual_summary.into(),
    })
}

#[cfg(test)]
mod amend_tests {
    use super::*;
    use crate::test_support::Fixture;
    #[test]
    fn amends_message_and_index_preserving_parent_author_and_unstaged_files() {
        let f = Fixture::new("amend");
        f.write("file", "base");
        let root = f.commit("base");
        f.write("file", "next");
        let head = f.commit("next");
        f.write("untracked", "keep");
        let author = f.run(&["show", "-s", "--format=%an <%ae> %at", "HEAD"]);
        let amended = amend_commit(&f.0, "renamed", "new body", &head, false).unwrap();
        assert_ne!(amended.id, head);
        assert_eq!(f.run(&["rev-parse", "HEAD^"]), root);
        assert_eq!(
            f.run(&["show", "-s", "--format=%an <%ae> %at", "HEAD"]),
            author
        );
        assert_eq!(f.run(&["log", "-1", "--format=%B"]), "renamed\n\nnew body");
        f.write("file", "staged");
        f.run(&["add", "file"]);
        f.write("file", "unstaged");
        let updated = amend_commit(&f.0, "updated", "", &amended.id, false).unwrap();
        assert_eq!(f.run(&["show", "HEAD:file"]), "staged");
        assert_eq!(
            std::fs::read_to_string(f.0.join("file")).unwrap(),
            "unstaged"
        );
        assert_eq!(
            std::fs::read_to_string(f.0.join("untracked")).unwrap(),
            "keep"
        );
        assert!(amend_commit(&f.0, "stale", "", &head, false).is_err());
        f.write(".git/MERGE_HEAD", &root);
        assert!(amend_commit(&f.0, "merge", "", &updated.id, false).is_err());
        assert_eq!(f.run(&["rev-parse", "HEAD"]), updated.id);
    }
    #[test]
    fn root_amend_and_hook_rejection() {
        let f = Fixture::new("amend-hook");
        assert!(amend_commit(&f.0, "none", "", "", false).is_err());
        let head = f.commit("root");
        let amended = amend_commit(&f.0, "root changed", "", &head, false).unwrap();
        assert_ne!(amended.id, head);
        assert_eq!(f.run(&["rev-list", "--count", "HEAD"]), "1");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            f.write(".git/hooks/pre-commit", "#!/bin/sh\nexit 1\n");
            std::fs::set_permissions(
                f.0.join(".git/hooks/pre-commit"),
                std::fs::Permissions::from_mode(0o755),
            )
            .unwrap();
            assert!(amend_commit(&f.0, "rejected", "", &amended.id, false).is_err());
            assert_eq!(f.run(&["rev-parse", "HEAD"]), amended.id);
        }
    }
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
                "gitilla-commit-test-{}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            let f = Self(path);
            f.run(&["init", "--initial-branch=main"]);
            f.run(&["config", "user.name", "Gitilla Test"]);
            f.run(&["config", "user.email", "test@gitilla.invalid"]);
            f.run(&["config", "commit.gpgsign", "false"]);
            f.run(&["config", "core.hooksPath", ".git/hooks"]);
            f
        }
        fn run(&self, args: &[&str]) -> String {
            let output = git(&self.0, args).unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8(output.stdout).unwrap()
        }
        fn write(&self, path: &str, content: &str) {
            fs::write(self.0.join(path), content).unwrap();
        }
        fn staged(&self) {
            self.write("file.txt", "initial\n");
            self.run(&["add", "file.txt"]);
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

    #[test]
    fn initial_commit_preserves_unicode_body_and_only_commits_staged_content() {
        let f = Fixture::new();
        f.staged();
        f.write("file.txt", "not staged\n");
        f.write("untracked.txt", "untouched\n");
        let result = create_commit(
            &f.0,
            "  Primo è commit  ",
            "Descrizione è\nseconda riga\n\n# resta testo",
            false,
        )
        .unwrap();
        assert_eq!(result.summary, "Primo è commit");
        assert_eq!(result.id, f.run(&["rev-parse", "HEAD"]).trim());
        assert_eq!(f.run(&["show", "HEAD:file.txt"]), "initial\n");
        assert_eq!(
            f.run(&["log", "-1", "--format=%B"]),
            "Primo è commit\n\nDescrizione è\nseconda riga\n\n# resta testo\n\n"
        );
        assert_eq!(
            fs::read_to_string(f.0.join("file.txt")).unwrap(),
            "not staged\n"
        );
        assert_eq!(
            f.run(&["status", "--porcelain"]),
            " M file.txt\n?? untracked.txt\n"
        );
        f.run(&["add", "file.txt"]);
        create_commit(&f.0, "Secondo", "", false).unwrap();
        assert_eq!(f.run(&["rev-list", "--count", "HEAD"]).trim(), "2");
    }

    #[test]
    fn invalid_message_no_stage_bare_and_active_operations_do_not_change_index() {
        let f = Fixture::new();
        assert!(
            create_commit(&f.0, "Valid", "", false)
                .unwrap_err()
                .contains("commit.error.nothingStaged")
        );
        f.staged();
        let before = f.index();
        for (summary, body) in [
            ("  ", ""),
            ("one\ntwo", ""),
            ("one\rtwo", ""),
            ("bad\0", ""),
            ("valid", "bad\0"),
        ] {
            assert!(create_commit(&f.0, summary, body, false).is_err());
        }
        fs::create_dir(f.0.join(".git/rebase-merge")).unwrap();
        assert!(
            create_commit(&f.0, "Valid", "", false)
                .unwrap_err()
                .contains("commit.error.sequenceInProgress")
        );
        assert_eq!(f.index(), before);
        assert!(inspect_repository(&f.0).unwrap().head.is_none());
        let bare = f.0.join("bare.git");
        f.run(&["init", "--bare", bare.to_str().unwrap()]);
        assert!(
            create_commit(&bare, "Valid", "", false)
                .unwrap_err()
                .contains("bare")
        );
    }

    #[test]
    fn conflicts_are_rejected_without_changing_index_or_head() {
        let f = Fixture::new();
        f.staged();
        create_commit(&f.0, "Initial", "", false).unwrap();
        f.run(&["checkout", "-b", "other"]);
        f.write("file.txt", "other\n");
        f.run(&["add", "file.txt"]);
        create_commit(&f.0, "Other", "", false).unwrap();
        f.run(&["checkout", "main"]);
        f.write("file.txt", "main\n");
        f.run(&["add", "file.txt"]);
        create_commit(&f.0, "Main", "", false).unwrap();
        assert!(!git(&f.0, &["merge", "other"]).unwrap().status.success());
        let before = f.index();
        let head = f.run(&["rev-parse", "HEAD"]);
        assert!(
            create_commit(&f.0, "Resolve", "", false)
                .unwrap_err()
                .contains("commit.error.unresolvedConflicts")
        );
        assert_eq!(before, f.index());
        assert_eq!(head, f.run(&["rev-parse", "HEAD"]));
        f.write("file.txt", "resolved\n");
        f.run(&["add", "file.txt"]);
        create_commit(&f.0, "Resolve merge", "", false).unwrap();
        assert_eq!(
            f.run(&["rev-list", "--parents", "-n", "1", "HEAD"])
                .split_whitespace()
                .count(),
            3
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejecting_hook_runs_and_preserves_staged_changes_and_head() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new();
        f.staged();
        create_commit(&f.0, "Initial", "", false).unwrap();
        f.write("file.txt", "second\n");
        f.run(&["add", "file.txt"]);
        let before = f.run(&["ls-files", "--stage", "-z"]);
        let head = f.run(&["rev-parse", "HEAD"]);
        let hook = f.0.join(".git/hooks/pre-commit");
        fs::write(
            &hook,
            "#!/bin/sh\necho 'Hook refuses this commit' >&2\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(
            create_commit(&f.0, "Rejected", "Body", false)
                .unwrap_err()
                .contains("Hook refuses this commit")
        );
        // Git may refresh cache-tree metadata even when a hook rejects the
        // commit. Compare entries, rather than requiring byte-identical cache.
        assert_eq!(before, f.run(&["ls-files", "--stage", "-z"]));
        assert_eq!(head, f.run(&["rev-parse", "HEAD"]));
        assert_eq!(f.run(&["show", ":file.txt"]), "second\n");
        // With hooks skipped the same commit goes through.
        let skipped = create_commit(&f.0, "Skipped", "", true).unwrap();
        assert_eq!(skipped.id, f.run(&["rev-parse", "HEAD"]).trim());
        assert_eq!(f.run(&["show", "HEAD:file.txt"]), "second\n");
    }
}
