use crate::{repository::inspect_repository, worktree::read_worktree_changes};
use serde::Serialize;
use std::{
    io::Read,
    path::{Component, Path},
    process::{Command, Stdio},
};

pub(crate) const MAX_PATCH_BYTES: usize = 1024 * 1024;
pub(crate) const MAX_PATCH_LINES: usize = 10_000;
pub(crate) const MAX_LARGE_PATCH_BYTES: usize = 8 * 1024 * 1024;
pub(crate) const MAX_LARGE_PATCH_LINES: usize = 80_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub(crate) path: String,
    pub(crate) original_path: Option<String>,
    pub(crate) status: String,
    pub(crate) group: String,
    pub(crate) binary: bool,
    pub(crate) image: bool,
    pub(crate) truncated: bool,
    pub(crate) conflict: bool,
    pub(crate) patch: String,
    pub(crate) message: Option<String>,
    pub(crate) patch_bytes: usize,
    pub(crate) patch_lines: usize,
    pub(crate) can_load_large: bool,
}

pub(crate) fn is_image_path(path: &str) -> bool {
    matches!(
        Path::new(path)
            .extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "svg")
    )
}

fn conflict_is_binary(root: &Path, file_path: &str) -> Result<bool, String> {
    let output = crate::repository::git_command(root)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .args(["ls-files", "-u", "-z", "--", file_path])
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(app_error!("diff.error.conflictDataUnreadable"));
    }
    for entry in output
        .stdout
        .split(|byte| *byte == 0)
        .filter(|entry| !entry.is_empty())
    {
        let header = entry
            .split(|byte| *byte == b'\t')
            .next()
            .unwrap_or_default();
        let Some(oid) = std::str::from_utf8(header)
            .ok()
            .and_then(|header| header.split_whitespace().nth(1))
        else {
            continue;
        };
        let (bytes, truncated) = bounded_diff(root, &["cat-file", "blob", oid])?;
        if !truncated && (bytes.contains(&0) || std::str::from_utf8(&bytes).is_err()) {
            return Ok(true);
        }
    }
    Ok(false)
}

// Stop Git at the response limit rather than buffering an arbitrarily large patch.
pub(crate) fn bounded_diff(path: &Path, args: &[&str]) -> Result<(Vec<u8>, bool), String> {
    bounded_diff_with_limit(path, args, MAX_PATCH_BYTES)
}

pub(crate) fn bounded_diff_with_limit(
    path: &Path,
    args: &[&str],
    max_bytes: usize,
) -> Result<(Vec<u8>, bool), String> {
    let mut command = Command::new("git");
    crate::repository::hide_console_window(&mut command);
    command
        .arg("-C")
        .arg(path)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("LC_ALL", "C")
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
        "GIT_EXTERNAL_DIFF",
        "GIT_DIFF_OPTS",
    ] {
        command.env_remove(key);
    }
    let mut child = command
        .spawn()
        .map_err(|error| app_error!("stash.error.gitRunFailed", error = error))?;
    let mut bytes = Vec::new();
    let read = child
        .stdout
        .take()
        .ok_or_else(|| app_error!("fileHistory.error.outputUnavailable"))?
        .take((max_bytes + 1) as u64)
        .read_to_end(&mut bytes);
    let truncated = bytes.len() > max_bytes;
    if truncated || read.is_err() {
        let _ = child.kill();
    }
    let status = child
        .wait()
        .map_err(|error| app_error!("staging.error.waitFailed", error = error))?;
    read.map_err(|error| app_error!("diff.error.readWithDetail", error = error))?;
    // --no-index returns 1 when it finds differences.
    if !truncated && !matches!(status.code(), Some(0 | 1)) {
        return Err(app_error!("diff.error.readRefresh"));
    }
    if truncated {
        bytes.clear();
    }
    Ok((bytes, truncated))
}

#[cfg(test)]
pub fn read_diff(path: &Path, file_path: &str, group: &str) -> Result<FileDiff, String> {
    read_diff_with(path, file_path, group, false)
}

/// `ignore_whitespace` is for reading only: hunk staging always works on the exact diff.
#[cfg(test)]
pub fn read_diff_with(
    path: &Path,
    file_path: &str,
    group: &str,
    ignore_whitespace: bool,
) -> Result<FileDiff, String> {
    read_diff_options(path, file_path, group, ignore_whitespace, false)
}

pub fn read_diff_options(
    path: &Path,
    file_path: &str,
    group: &str,
    ignore_whitespace: bool,
    allow_large: bool,
) -> Result<FileDiff, String> {
    if file_path.is_empty()
        || Path::new(file_path)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(app_error!("files.error.invalidPath"));
    }
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let changes = read_worktree_changes(root)?;
    let files = match group {
        "staged" => changes.staged,
        "unstaged" => changes.unstaged,
        "conflicts" => changes.conflicts,
        _ => return Err(app_error!("diff.error.invalidGroup")),
    };
    let file = files
        .into_iter()
        .find(|file| file.path == file_path)
        .ok_or_else(|| app_error!("diff.error.fileNotInGroup"))?;
    let mut result = FileDiff {
        path: file.path.clone(),
        original_path: file.original_path.clone(),
        status: file.status.clone(),
        group: group.into(),
        binary: false,
        image: is_image_path(file_path),
        truncated: false,
        conflict: group == "conflicts",
        patch: String::new(),
        message: None,
        patch_bytes: 0,
        patch_lines: 0,
        can_load_large: false,
    };
    if group == "conflicts" {
        result.binary = conflict_is_binary(root, file_path)?;
    }
    let mut args = vec![
        "-c",
        "diff.suppressBlankEmpty=false",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-relative",
        "--unified=3",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--submodule=short",
        "--ignore-submodules=none",
    ];
    if ignore_whitespace {
        args.push("--ignore-all-space");
    }
    let absolute;
    let old_blob;
    let new_blob;
    if file.status == "untracked" {
        // Git compares a symlink itself; it does not follow the link to its target.
        let metadata = std::fs::symlink_metadata(root.join(file_path))
            .map_err(|error| app_error!("filePreview.error.inaccessible", error = error))?;
        if !metadata.is_file() && !metadata.file_type().is_symlink() {
            result.message = Some(app_error!("filePreview.error.unsupportedType"));
            return Ok(result);
        }
        absolute = root.join(file_path);
        let absolute = absolute
            .to_str()
            .ok_or_else(|| app_error!("diff.error.pathNotUtf8"))?;
        args.extend(["--no-index", "--", "/dev/null", absolute]);
    } else if group == "staged"
        && matches!(file.status.as_str(), "renamed" | "copied")
        && file.original_path.is_some()
    {
        // Compare precisely this pair; including both pathspecs could select another change.
        old_blob = format!("HEAD:{}", file.original_path.as_deref().unwrap());
        new_blob = format!(":0:{file_path}");
        args.extend([&old_blob, &new_blob, "--"]);
    } else {
        if group == "staged" {
            args.push("--cached");
        }
        if group == "conflicts" {
            args.push("--ours");
        }
        args.extend(["--find-renames", "--", file_path]);
    }
    let max_bytes = if allow_large {
        MAX_LARGE_PATCH_BYTES
    } else {
        MAX_PATCH_BYTES
    };
    let (bytes, truncated) = bounded_diff_with_limit(root, &args, max_bytes)?;
    Ok(whitespace_notice(
        finish_diff_with_options(result, bytes, truncated, allow_large),
        ignore_whitespace,
    ))
}

pub(crate) fn whitespace_notice(mut result: FileDiff, ignore_whitespace: bool) -> FileDiff {
    let hunks = result.patch.starts_with("@@") || result.patch.contains("\n@@");
    if ignore_whitespace
        && result.message.is_none()
        && !hunks
        && !matches!(result.status.as_str(), "renamed" | "copied")
    {
        result.message = Some(app_error!("diff.noDifferencesIgnoringWhitespace"));
    }
    result
}

pub(crate) fn finish_diff_with_options(
    mut result: FileDiff,
    bytes: Vec<u8>,
    truncated_bytes: bool,
    allow_large: bool,
) -> FileDiff {
    let max_bytes = if allow_large {
        MAX_LARGE_PATCH_BYTES
    } else {
        MAX_PATCH_BYTES
    };
    let max_lines = if allow_large {
        MAX_LARGE_PATCH_LINES
    } else {
        MAX_PATCH_LINES
    };
    let line_count = bytes.iter().filter(|byte| **byte == b'\n').count();
    result.patch_bytes = if truncated_bytes {
        max_bytes
    } else {
        bytes.len()
    };
    result.patch_lines = line_count;
    result.truncated = truncated_bytes || line_count > max_lines;
    if result.truncated {
        result.can_load_large = !allow_large
            && (truncated_bytes || line_count <= MAX_LARGE_PATCH_LINES);
        result.message = Some(
            if allow_large {
                app_error!("diff.error.tooLargeHard")
            } else if truncated_bytes {
                app_error!("diff.error.tooLargeBytes")
            } else {
                app_error!("diff.error.tooManyLines")
            }
            .into(),
        );
        return result;
    }
    result.patch = String::from_utf8_lossy(&bytes).into_owned();
    result.binary |= result
        .patch
        .lines()
        .any(|line| line.starts_with("Binary files ") || line == "GIT binary patch");
    if result.binary {
        result.message = Some(app_error!("diff.binaryFile"));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repository::git;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "gitilla-diff-{}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).unwrap();
            let fixture = Self(root);
            fixture.run(&["init", "--initial-branch=main"]);
            fixture.run(&["config", "user.name", "Gitilla Test"]);
            fixture.run(&["config", "user.email", "test@example.invalid"]);
            fixture.run(&["config", "commit.gpgsign", "false"]);
            fixture.run(&["config", "core.hooksPath", "/dev/null"]);
            fixture
        }
        fn run(&self, args: &[&str]) {
            let output = git(&self.0, args).unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
        fn write(&self, file: &str, text: &str) {
            fs::write(self.0.join(file), text).unwrap();
        }
        fn commit(&self) {
            self.run(&["add", "--all"]);
            self.run(&["commit", "-m", "fixture"]);
        }
        fn diff(&self, file: &str, group: &str) -> FileDiff {
            read_diff(&self.0, file, group).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn whitespace_filter_handles_staged_unstaged_historical_and_literal_paths_read_only() {
        let f = Fixture::new();
        let name = crate::test_support::portable_name(":(glob)* spazio è 名.txt");
        let base = "alpha beta\n\tindented\ntrailing\nlast\n";
        let spaces = "alphabeta\n    indented\ntrailing \t\nlast\n";
        f.write(name, base);
        f.commit();
        f.write(name, spaces);
        for group in ["unstaged", "staged"] {
            if group == "staged" {
                f.run(&["add", "--", name]);
            }
            let index = fs::read(f.0.join(".git/index")).unwrap();
            let head = git(&f.0, &["rev-parse", "HEAD"]).unwrap().stdout;
            let refs = git(&f.0, &["show-ref"]).unwrap().stdout;
            assert!(f.diff(name, group).patch.contains("+alphabeta"));
            let filtered = read_diff_with(&f.0, name, group, true).unwrap();
            assert!(filtered.patch.is_empty());
            assert_eq!(filtered.status, "modified");
            assert_eq!(index, fs::read(f.0.join(".git/index")).unwrap());
            assert_eq!(head, git(&f.0, &["rev-parse", "HEAD"]).unwrap().stdout);
            assert_eq!(refs, git(&f.0, &["show-ref"]).unwrap().stdout);
            assert_eq!(spaces, fs::read_to_string(f.0.join(name)).unwrap());
        }
        f.commit();
        let id = String::from_utf8(git(&f.0, &["rev-parse", "HEAD"]).unwrap().stdout).unwrap();
        let historical = crate::commit_details::read_commit_diff_with;
        assert!(
            historical(&f.0, id.trim(), name, true)
                .unwrap()
                .patch
                .is_empty()
        );
        assert!(
            historical(&f.0, id.trim(), name, false)
                .unwrap()
                .patch
                .contains("+alphabeta")
        );
        f.write(name, "unrelated local content\n");
        assert!(
            historical(&f.0, id.trim(), name, true)
                .unwrap()
                .patch
                .is_empty()
        );
        assert_eq!(
            fs::read_to_string(f.0.join(name)).unwrap(),
            "unrelated local content\n"
        );
    }

    #[test]
    fn whitespace_filter_keeps_real_changes_renames_binary_and_line_boundaries() {
        let f = Fixture::new();
        let base = (1..=30).map(|n| format!("line {n}\n")).collect::<String>();
        f.write("old", &base);
        f.commit();
        f.run(&["mv", "old", "renamed"]);
        let changed = base
            .replace("line 1\n", "  line 1 \t\n")
            .replace("line 25\n", "real change\n");
        f.write("renamed", &changed);
        f.run(&["add", "--", "renamed"]);
        let filtered = read_diff_with(&f.0, "renamed", "staged", true).unwrap();
        assert_eq!(filtered.original_path.as_deref(), Some("old"));
        assert!(filtered.patch.contains("+real change"));
        assert!(!filtered.patch.contains("+  line 1"));
        f.commit();
        let id = String::from_utf8(git(&f.0, &["rev-parse", "HEAD"]).unwrap().stdout).unwrap();
        let historical =
            crate::commit_details::read_commit_diff_with(&f.0, id.trim(), "renamed", true).unwrap();
        assert!(historical.patch.contains("+real change"));
        assert!(!historical.patch.contains("+  line 1"));
        assert_eq!(historical.original_path.as_deref(), Some("old"));
        f.write("renamed", &(changed.clone() + "\n"));
        assert!(
            read_diff_with(&f.0, "renamed", "unstaged", true)
                .unwrap()
                .patch
                .contains("\n+\n")
        );
        f.write("renamed", changed.trim_end_matches('\n'));
        // Git -w also suppresses a missing final newline; the unfiltered diff keeps it visible.
        assert!(
            read_diff_with(&f.0, "renamed", "unstaged", true)
                .unwrap()
                .patch
                .is_empty()
        );
        assert!(
            f.diff("renamed", "unstaged")
                .patch
                .contains("No newline at end of file")
        );
        fs::write(f.0.join("binary"), b"a\0b").unwrap();
        assert!(
            read_diff_with(&f.0, "binary", "unstaged", true)
                .unwrap()
                .binary
        );
        f.write("added", "  new\tfile\n");
        assert!(
            read_diff_with(&f.0, "added", "unstaged", true)
                .unwrap()
                .patch
                .contains("+  new\tfile")
        );
        fs::remove_file(f.0.join("renamed")).unwrap();
        assert!(
            read_diff_with(&f.0, "renamed", "unstaged", true)
                .unwrap()
                .patch
                .contains("-real change")
        );
    }

    #[test]
    fn staged_unstaged_unborn_renamed_deleted_and_literal_paths() {
        let f = Fixture::new();
        let old = crate::test_support::portable_name("old è\nname");
        let new = crate::test_support::portable_name("new è\nname");
        let literal = crate::test_support::portable_name(":(glob)*");
        f.write("dual", "base\n");
        f.run(&["add", "dual"]);
        assert!(f.diff("dual", "staged").patch.contains("+base"));
        f.write(old, "keep\n");
        f.write("deleted", "remove\n");
        f.commit();
        f.write("dual", "staged\n");
        f.run(&["add", "dual"]);
        f.write("dual", "working\n");
        f.run(&["mv", old, new]);
        fs::remove_file(f.0.join("deleted")).unwrap();
        f.write(literal, "literal\n");
        let index = fs::read(f.0.join(".git/index")).unwrap();
        let staged = f.diff("dual", "staged").patch;
        assert!(
            staged.contains("-base") && staged.contains("+staged") && !staged.contains("working")
        );
        let unstaged = f.diff("dual", "unstaged").patch;
        assert!(unstaged.contains("-staged") && unstaged.contains("+working"));
        let renamed = f.diff(new, "staged");
        assert!(renamed.patch.is_empty());
        assert_eq!(renamed.original_path.as_deref(), Some(old));
        assert!(f.diff("deleted", "unstaged").patch.contains("-remove"));
        assert!(f.diff(literal, "unstaged").patch.contains("+literal"));
        assert_eq!(index, fs::read(f.0.join(".git/index")).unwrap());
        for path in ["../dual", "/etc/passwd", "absent"] {
            assert!(read_diff(&f.0, path, "unstaged").is_err());
        }
        assert!(read_diff(&f.0, "dual", "wrong").is_err());
    }

    #[test]
    fn ignoring_whitespace_hides_space_only_changes_but_keeps_real_ones() {
        let f = Fixture::new();
        f.write("spaces", "a b\nkeep\n");
        f.write("mixed", "one\ntwo\n");
        f.commit();
        f.write("spaces", "a    b\n\tkeep  \n");
        f.write("mixed", "  one\nchanged\n");
        f.write("new", "  added\n");
        let exact = f.diff("spaces", "unstaged");
        assert!(exact.patch.contains("+a    b") && exact.message.is_none());
        let spaces = read_diff_with(&f.0, "spaces", "unstaged", true).unwrap();
        assert!(!spaces.patch.contains("@@"));
        assert_eq!(
            spaces.message.as_deref(),
            Some(app_error!("diff.noDifferencesIgnoringWhitespace").as_str())
        );
        let mixed = read_diff_with(&f.0, "mixed", "unstaged", true).unwrap();
        assert!(mixed.patch.contains("+changed") && !mixed.patch.contains("+  one"));
        assert!(mixed.message.is_none());
        assert!(
            read_diff_with(&f.0, "new", "unstaged", true)
                .unwrap()
                .patch
                .contains("+  added")
        );
        f.run(&["add", "spaces"]);
        let staged = read_diff_with(&f.0, "spaces", "staged", true).unwrap();
        assert!(staged.message.is_some());
    }

    #[test]
    fn modified_rename_and_recreated_source_only_compare_the_selected_file() {
        let f = Fixture::new();
        // A colon cannot appear in an NTFS file name, and Git for Windows reads `0:` as a drive.
        let renamed_path = crate::test_support::portable_name("0:renamed");
        let base = "original content\n".repeat(20);
        f.write("old", &base);
        f.commit();
        f.run(&["mv", "old", renamed_path]);
        f.write(renamed_path, &format!("{base}renamed change\n"));
        f.run(&["add", "--", renamed_path]);
        let renamed = f.diff(renamed_path, "staged");
        assert_eq!(renamed.status, "renamed");
        assert_eq!(renamed.original_path.as_deref(), Some("old"));
        assert!(renamed.patch.contains("+renamed change"));
        assert!(!renamed.patch.contains("-original content"));
        f.write("old", "separate recreated source\n");
        f.run(&["add", "old"]);
        let index = fs::read(f.0.join(".git/index")).unwrap();
        let selected = f.diff(renamed_path, "staged");
        // Git now classifies the destination as added, since the source exists in the index.
        assert_eq!(selected.status, "added");
        assert!(selected.patch.contains("+renamed change"));
        assert!(!selected.patch.contains("separate recreated source"));
        assert!(
            f.diff("old", "staged")
                .patch
                .contains("+separate recreated source")
        );
        assert_eq!(index, fs::read(f.0.join(".git/index")).unwrap());
    }

    #[test]
    fn binary_empty_no_newline_and_bounded_output() {
        let f = Fixture::new();
        fs::write(f.0.join("binary"), b"a\0b").unwrap();
        assert!(f.diff("binary", "unstaged").binary);
        f.write("empty", "");
        let empty = f.diff("empty", "unstaged");
        assert!(!empty.binary && !empty.truncated);
        f.write("no-newline", "last line");
        assert!(
            f.diff("no-newline", "unstaged")
                .patch
                .contains("\\ No newline at end of file")
        );
        f.write("large", &"line\n".repeat(MAX_PATCH_BYTES));
        let large = f.diff("large", "unstaged");
        assert!(large.truncated && large.patch.is_empty() && large.message.is_some());
        f.write("many-lines", &"x\n".repeat(MAX_PATCH_LINES + 1));
        let lines = f.diff("many-lines", "unstaged");
        assert!(lines.truncated && lines.patch.is_empty());
        assert!(lines.can_load_large && lines.patch_lines > MAX_PATCH_LINES);
        assert!(lines.message.unwrap().contains("diff.error.tooManyLines"));
        let loaded = read_diff_options(&f.0, "many-lines", "unstaged", false, true).unwrap();
        assert!(!loaded.truncated && loaded.patch.contains("+x"));
        assert!(loaded.patch_lines > MAX_PATCH_LINES);
        f.write("too-many-hard", &"y\n".repeat(MAX_LARGE_PATCH_LINES + 1));
        let hard = read_diff_options(&f.0, "too-many-hard", "unstaged", false, true).unwrap();
        assert!(hard.truncated && !hard.can_load_large && hard.patch.is_empty());
        assert!(hard.message.unwrap().contains("diff.error.tooLargeHard"));
    }

    #[test]
    fn blank_context_is_preserved_and_external_diff_is_not_executed() {
        let f = Fixture::new();
        f.write("blank", "first\n\nlast\n");
        f.commit();
        f.write("blank", "changed\n\nlast\n");
        f.run(&["config", "diff.suppressBlankEmpty", "true"]);
        f.run(&[
            "config",
            "diff.external",
            "/nonexistent/gitilla-external-diff",
        ]);
        f.write(
            ".gitattributes",
            "blank diff=custom\nuntracked diff=custom\n",
        );
        f.run(&[
            "config",
            "diff.custom.command",
            "/nonexistent/gitilla-diff-driver",
        ]);
        f.run(&[
            "config",
            "diff.custom.textconv",
            "/nonexistent/gitilla-textconv",
        ]);
        let patch = f.diff("blank", "unstaged").patch;
        assert!(patch.contains("\n \n") && patch.contains("+changed"));
        f.write("untracked", "new\n");
        assert!(f.diff("untracked", "unstaged").patch.contains("+new"));
    }

    #[test]
    fn conflicted_file_compares_ours_without_writing_or_resolving() {
        let f = Fixture::new();
        f.write("conflict", "base\n");
        f.commit();
        f.run(&["checkout", "-b", "feature"]);
        f.write("conflict", "feature\n");
        f.commit();
        f.run(&["checkout", "main"]);
        f.write("conflict", "main\n");
        f.commit();
        assert!(!git(&f.0, &["merge", "feature"]).unwrap().status.success());
        let index = fs::read(f.0.join(".git/index")).unwrap();
        let working = fs::read(f.0.join("conflict")).unwrap();
        let diff = f.diff("conflict", "conflicts");
        assert!(
            diff.conflict
                && diff.patch.contains("+<<<<<<< HEAD")
                && diff.patch.contains("+>>>>>>> feature")
        );
        assert_eq!(index, fs::read(f.0.join(".git/index")).unwrap());
        assert_eq!(working, fs::read(f.0.join("conflict")).unwrap());
    }

    #[test]
    fn binary_image_conflict_is_flagged_for_external_resolution() {
        let f = Fixture::new();
        fs::write(f.0.join("image.png"), [0, 1, 2]).unwrap();
        f.commit();
        f.run(&["checkout", "-b", "feature"]);
        fs::write(f.0.join("image.png"), [0, 3, 4]).unwrap();
        f.commit();
        f.run(&["checkout", "main"]);
        fs::write(f.0.join("image.png"), [0, 5, 6]).unwrap();
        f.commit();
        assert!(!git(&f.0, &["merge", "feature"]).unwrap().status.success());
        let diff = f.diff("image.png", "conflicts");
        assert!(diff.conflict && diff.binary && diff.image);
    }

    #[cfg(unix)]
    #[test]
    fn untracked_symlink_displays_link_without_following_target() {
        let f = Fixture::new();
        std::os::unix::fs::symlink("/etc/passwd", f.0.join("link")).unwrap();
        let diff = f.diff("link", "unstaged");
        assert!(diff.patch.contains("+/etc/passwd"));
        assert!(!diff.patch.contains("root:"));
    }
}
