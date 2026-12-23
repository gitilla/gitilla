use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

/// `canonicalize` returns verbatim paths (`\\?\C:\…`) on Windows, which Git rejects for many
/// operations (config locks, worktrees, clone destinations), so the prefix is dropped.
pub(crate) fn canonical(path: &Path) -> std::io::Result<PathBuf> {
    let path = path.canonicalize()?;
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        const PREFIX: &[u16] = &[b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
        const UNC: &[u16] = &[b'U' as u16, b'N' as u16, b'C' as u16, b'\\' as u16];
        let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        if let Some(rest) = wide.strip_prefix(PREFIX) {
            let mut plain = Vec::with_capacity(rest.len() + 2);
            if rest.starts_with(UNC) {
                plain.extend_from_slice(&[b'\\' as u16, b'\\' as u16]);
                plain.extend_from_slice(&rest[UNC.len()..]);
            } else {
                plain.extend_from_slice(rest);
            }
            return Ok(PathBuf::from(OsString::from_wide(&plain)));
        }
    }
    Ok(path)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    name: String,
    pub(crate) path: String,
    git_dir: String,
    pub(crate) branch: Option<String>,
    pub(crate) head: Option<String>,
    pub(crate) bare: bool,
}

/// Prevents Windows from flashing a console window when spawning non-interactive
/// CLI tools (`git`, `glab`, `cmd`, `taskkill`, etc.) from the GUI process.
#[cfg(windows)]
pub(crate) fn hide_console_window(command: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW)
}

#[cfg(not(windows))]
pub(crate) fn hide_console_window(command: &mut Command) -> &mut Command {
    command
}

pub(crate) fn git_command(path: &Path) -> Command {
    let mut command = Command::new("git");
    hide_console_window(&mut command);
    command.arg("-C").arg(path).env("GIT_OPTIONAL_LOCKS", "0");
    // The selected repository takes precedence over the parent process's Git variables.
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
}

fn map_git_error(error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::NotFound {
        app_error!("repository.error.gitUnavailable")
    } else {
        app_error!("stash.error.gitRunFailed", error = error)
    }
}

pub(crate) fn git(path: &Path, args: &[&str]) -> Result<Output, String> {
    crate::activity::output(path, git_command(path).args(args)).map_err(map_git_error)
}

pub(crate) fn git_with_stdin(path: &Path, args: &[&str], input: &[u8]) -> Result<Output, String> {
    let mut command = git_command(path);
    command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let capture = crate::activity::Capture::start(path, &mut command);
    let mut child = command.spawn().map_err(map_git_error)?;
    let mut stdin = child.stdin.take().expect("stdin is piped");
    let (written, output) = std::thread::scope(|scope| {
        let writer = scope.spawn(move || {
            let result = stdin.write_all(input);
            drop(stdin);
            result
        });
        let output = child.wait_with_output();
        let written = writer
            .join()
            .unwrap_or_else(|_| Err(std::io::Error::other("stdin writer panicked")));
        (written, output)
    });
    let output = output.map_err(map_git_error)?;
    if let Some(capture) = capture {
        capture.finish(&output);
    }
    if output.status.success() {
        written.map_err(map_git_error)?;
    }
    Ok(output)
}

pub(crate) fn ensure_idle(path: &Path) -> Result<(), String> {
    for state in [
        "MERGE_HEAD",
        "rebase-merge",
        "rebase-apply",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "sequencer",
        "BISECT_LOG",
    ] {
        let output = git(
            path,
            &["rev-parse", "--path-format=absolute", "--git-path", state],
        )?;
        if !output.status.success() {
            return Err(app_error!("commit.error.checkOperationsFailed"));
        }
        let state_path =
            String::from_utf8(output.stdout).map_err(|_| app_error!("commit.error.statePathNotUtf8"))?;
        if Path::new(state_path.trim_end_matches('\n')).exists() {
            return Err(app_error!("operation.error.inProgress"));
        }
    }
    Ok(())
}

fn required_git(path: &Path, args: &[&str]) -> Result<String, String> {
    let output = git(path, args)?;
    if !output.status.success() {
        return Err(app_error!("repository.error.openAtPathFailed", path = path.display(), error = String::from_utf8_lossy(&output.stderr).trim()));
    }
    String::from_utf8(output.stdout)
        .map(|value| value.trim_end_matches(['\r', '\n']).to_owned())
        .map_err(|_| app_error!("repository.error.notUtf8"))
}

pub fn inspect_repository(path: &Path) -> Result<Repository, String> {
    if path.as_os_str().is_empty() {
        return Err(app_error!("repository.error.enterPath"));
    }
    let path = canonical(path).map_err(|error| {
        app_error!("repository.error.invalidPath", path = path.display(), error = error)
    })?;
    if !path.is_dir() {
        return Err(app_error!("repository.error.fileSelected"));
    }
    // Almost every command inspects the repository first: a single Git process covers the
    // usual case of a work tree with a commit checked out.
    if let Some(repository) = inspect_work_tree(&path) {
        return Ok(repository);
    }
    let git_dir = required_git(&path, &["rev-parse", "--absolute-git-dir"])?;
    let bare = required_git(&path, &["rev-parse", "--is-bare-repository"])? == "true";
    let root = if bare {
        git_dir.clone()
    } else {
        required_git(&path, &["rev-parse", "--show-toplevel"])?
    };
    let branch_output = git(&path, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
    let branch = match branch_output.status.code() {
        Some(0) => Some(
            String::from_utf8_lossy(&branch_output.stdout)
                .trim()
                .to_owned(),
        ),
        Some(1) => None,
        _ => {
            return Err(app_error!("repository.error.branchUnreadable", error = String::from_utf8_lossy(&branch_output.stderr)));
        }
    };
    let head_output = git(
        &path,
        &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    )?;
    let head = if head_output.status.success() {
        Some(
            String::from_utf8_lossy(&head_output.stdout)
                .trim()
                .to_owned(),
        )
    } else if branch.is_some() && head_output.status.code() == Some(1) {
        None
    } else {
        return Err(app_error!("repository.error.headUnreadable"));
    };
    Ok(repository(root, git_dir, branch, head, bare))
}

/// Reads Git dir, work tree root, HEAD commit and current branch in one call; `None` for bare
/// repositories, unborn branches and anything else the step-by-step inspection handles.
fn inspect_work_tree(path: &Path) -> Option<Repository> {
    let output = git(
        path,
        &[
            "rev-parse",
            "--is-bare-repository",
            "--absolute-git-dir",
            "--show-toplevel",
            "HEAD",
            "--abbrev-ref",
            "HEAD",
            "--",
        ],
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    let lines: Vec<_> = text.lines().collect();
    let ["false", git_dir, root, head, branch, "--"] = lines.as_slice() else {
        return None;
    };
    // A detached HEAD abbreviates to "HEAD"; Git does not allow a branch with that name.
    let branch = (*branch != "HEAD").then(|| branch.to_string());
    Some(repository(
        root.to_string(),
        git_dir.to_string(),
        branch,
        Some(head.to_string()),
        false,
    ))
}

fn repository(
    root: String,
    git_dir: String,
    branch: Option<String>,
    head: Option<String>,
    bare: bool,
) -> Repository {
    // Git prints paths with forward slashes; the UI and the saved session use native ones.
    let root = native_separators(root);
    Repository {
        name: Path::new(&root)
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        path: root,
        git_dir: native_separators(git_dir),
        branch,
        head,
        bare,
    }
}

fn native_separators(path: String) -> String {
    if cfg!(windows) {
        path.replace('/', "\\")
    } else {
        path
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
                "gitilla-repository-test-{}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(canonical(&path).unwrap())
        }

        fn run(&self, args: &[&str]) -> String {
            required_git(&self.0, args).unwrap()
        }

        fn init(&self) {
            self.run(&["init", "--initial-branch=main"]);
        }

        fn commit(&self) {
            self.run(&[
                "-c",
                "user.name=Gitilla Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=/dev/null",
                "commit",
                "--allow-empty",
                "-m",
                "Initial commit",
            ]);
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn rejects_invalid_paths_and_non_repositories() {
        let fixture = Fixture::new();
        assert!(inspect_repository(Path::new("")).is_err());
        assert!(inspect_repository(&fixture.0.join("missing")).is_err());
        assert!(inspect_repository(&fixture.0).is_err());
        fs::write(fixture.0.join("file"), "test").unwrap();
        assert!(
            inspect_repository(&fixture.0.join("file"))
                .unwrap_err()
                .contains("repository.error.fileSelected")
        );
    }

    #[test]
    fn opens_unborn_and_committed_repository_without_changing_files() {
        let fixture = Fixture::new();
        fixture.init();
        let empty = inspect_repository(&fixture.0).unwrap();
        assert_eq!(empty.branch.as_deref(), Some("main"));
        assert!(empty.head.is_none());
        fixture.commit();
        fs::create_dir(fixture.0.join("cartella con spazi è")).unwrap();
        fs::write(fixture.0.join("untracked.txt"), "keep me").unwrap();
        let before = fixture.run(&["status", "--porcelain"]);
        let repo = inspect_repository(&fixture.0.join("cartella con spazi è")).unwrap();
        assert_eq!(repo.path, fixture.0.to_str().unwrap());
        assert_eq!(repo.head.unwrap(), fixture.run(&["rev-parse", "HEAD"]));
        assert!(!repo.bare);
        assert_eq!(fixture.run(&["status", "--porcelain"]), before);
        assert_eq!(
            fs::read_to_string(fixture.0.join("untracked.txt")).unwrap(),
            "keep me"
        );
    }

    #[test]
    fn opens_detached_head_and_linked_worktree() {
        let fixture = Fixture::new();
        fixture.init();
        fixture.commit();
        fixture.run(&["checkout", "--detach"]);
        let detached = inspect_repository(&fixture.0).unwrap();
        assert!(detached.branch.is_none());
        assert!(detached.head.is_some());
        fixture.run(&["worktree", "add", "-b", "feature", "linked worktree"]);
        let worktree = fixture.0.join("linked worktree");
        assert!(worktree.join(".git").is_file());
        let repo = inspect_repository(&worktree).unwrap();
        assert_eq!(repo.branch.as_deref(), Some("feature"));
        assert_eq!(repo.path, worktree.to_str().unwrap());
        assert_ne!(repo.git_dir, fixture.0.join(".git").to_str().unwrap());
    }

    #[test]
    fn one_call_inspection_matches_symbolic_ref_and_head() {
        let fixture = Fixture::new();
        fixture.init();
        fixture.commit();
        // A tag named like the branch and a file named HEAD must not confuse the single call.
        fixture.run(&["tag", "main"]);
        fs::write(fixture.0.join("HEAD"), "file").unwrap();
        let repo = inspect_work_tree(&fixture.0).unwrap();
        assert_eq!(
            repo.branch.as_deref(),
            Some(fixture.run(&["symbolic-ref", "--short", "HEAD"]).as_str())
        );
        assert_eq!(
            repo.head,
            Some(fixture.run(&["rev-parse", "HEAD^{commit}"]))
        );
        assert_eq!(
            repo.git_dir,
            native_separators(fixture.run(&["rev-parse", "--absolute-git-dir"]))
        );
        assert_eq!(repo.path, fixture.0.to_str().unwrap());
        fixture.run(&["checkout", "-q", "--detach"]);
        assert!(inspect_work_tree(&fixture.0).unwrap().branch.is_none());
    }

    #[test]
    fn opens_bare_repository() {
        let fixture = Fixture::new();
        fixture.run(&["init", "--bare", "--initial-branch=main"]);
        let repo = inspect_repository(&fixture.0).unwrap();
        assert!(repo.bare);
        assert_eq!(repo.path, fixture.0.to_str().unwrap());
        assert!(repo.head.is_none());
    }

}
