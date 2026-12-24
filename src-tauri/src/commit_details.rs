use crate::{
    diff::{
        FileDiff, MAX_LARGE_PATCH_BYTES, MAX_PATCH_BYTES, bounded_diff_with_limit,
        finish_diff_with_options,
    },
    repository::{git, inspect_repository},
    worktree::ChangedFile,
};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetails {
    pub id: String,
    pub parents: Vec<String>,
    pub subject: String,
    pub message: String,
    pub author: String,
    pub author_email: String,
    pub timestamp: i64,
    pub committer: String,
    pub committer_email: String,
    pub committer_timestamp: i64,
    pub files: Vec<ChangedFile>,
}

fn output(path: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let result = git(path, args)?;
    if !result.status.success() {
        return Err(app_error!("commitDetails.error.readWithDetail", error = String::from_utf8_lossy(&result.stderr).trim()));
    }
    Ok(result.stdout)
}

pub fn read_commit_details(path: &Path, commit_id: &str) -> Result<CommitDetails, String> {
    if !matches!(commit_id.len(), 40 | 64) || !commit_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(app_error!("commitDetails.error.invalidSha"));
    }
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    if output(root, &["cat-file", "-t", commit_id])? != b"commit\n" {
        return Err(app_error!("commitDetails.error.notACommit"));
    }
    let bytes = output(
        root,
        &[
            "show",
            "--no-patch",
            "--no-show-signature",
            "--format=%H%x00%P%x00%s%x00%an%x00%ae%x00%at%x00%cn%x00%ce%x00%ct%x00%B",
            commit_id,
            "--",
        ],
    )?;
    let fields: Vec<_> = bytes.splitn(10, |b| *b == 0).collect();
    if fields.len() != 10 {
        return Err(app_error!("commitDetails.error.invalidMetadata"));
    }
    let value = |index| String::from_utf8_lossy(fields[index]).into_owned();
    let parents: Vec<String> = value(1).split_whitespace().map(str::to_owned).collect();
    // A merge is shown against its first parent, the branch before the merge.
    let mut args = vec![
        "diff-tree",
        "--no-commit-id",
        "--name-status",
        "--ignore-submodules=none",
        "-r",
        "-z",
        "--find-renames",
    ];
    if let Some(parent) = parents.first() {
        args.push(parent);
    } else {
        args.push("--root");
    }
    args.extend([commit_id, "--"]);
    let raw = output(root, &args)?;
    let mut fields = raw.split(|b| *b == 0);
    let mut files = Vec::new();
    while let Some(code) = fields.next().filter(|code| !code.is_empty()) {
        let first_path = fields
            .next()
            .filter(|v| !v.is_empty())
            .ok_or_else(|| app_error!("commitDetails.error.incompleteFileList"))?;
        let original_path = if matches!(code[0], b'R' | b'C') {
            Some(String::from_utf8_lossy(first_path).into_owned())
        } else {
            None
        };
        let name = if original_path.is_some() {
            fields
                .next()
                .filter(|v| !v.is_empty())
                .ok_or_else(|| app_error!("commitDetails.error.incompleteRename"))?
        } else {
            first_path
        };
        let status = match code[0] {
            b'A' => "added",
            b'M' => "modified",
            b'D' => "deleted",
            b'R' => "renamed",
            b'C' => "copied",
            b'T' => "typechanged",
            _ => return Err(app_error!("commitDetails.error.invalidFileStatus")),
        };
        files.push(ChangedFile {
            path: String::from_utf8_lossy(name).into_owned(),
            original_path,
            status: status.into(),
            index_status: char::from(code[0]).to_string(),
            worktree_status: " ".into(),
        });
    }
    Ok(CommitDetails {
        id: value(0),
        parents,
        subject: value(2),
        author: value(3),
        author_email: value(4),
        timestamp: value(5).parse().map_err(|_| app_error!("commitDetails.error.invalidAuthorDate"))?,
        committer: value(6),
        committer_email: value(7),
        committer_timestamp: value(8).parse().map_err(|_| app_error!("commitDetails.error.invalidCommitDate"))?,
        message: value(9).trim_end_matches('\n').into(),
        files,
    })
}

#[cfg(test)]
pub fn read_commit_diff(path: &Path, commit_id: &str, file_path: &str) -> Result<FileDiff, String> {
    read_commit_diff_with(path, commit_id, file_path, false)
}

#[cfg(test)]
pub fn read_commit_diff_with(
    path: &Path,
    commit_id: &str,
    file_path: &str,
    ignore_whitespace: bool,
) -> Result<FileDiff, String> {
    read_commit_diff_options(path, commit_id, file_path, ignore_whitespace, false)
}

pub fn read_commit_diff_options(
    path: &Path,
    commit_id: &str,
    file_path: &str,
    ignore_whitespace: bool,
    allow_large: bool,
) -> Result<FileDiff, String> {
    let details = read_commit_details(path, commit_id)?;
    let file = details
        .files
        .into_iter()
        .find(|file| file.path == file_path)
        .ok_or_else(|| app_error!("commitDetails.error.fileNotInCommit"))?;
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let mut args = vec![
        "--literal-pathspecs",
        "-c",
        "diff.suppressBlankEmpty=false",
        if file.original_path.is_some() {
            "diff"
        } else {
            "diff-tree"
        },
        "--patch",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-relative",
        "--unified=3",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--submodule=short",
        "--ignore-submodules=none",
        "--find-renames",
    ];
    if ignore_whitespace {
        args.push("--ignore-all-space");
    }
    let old_blob;
    let new_blob;
    if let (Some(parent), Some(original)) = (details.parents.first(), file.original_path.as_deref())
    {
        // Compare only the selected pair; an old path can now contain unrelated children.
        old_blob = format!("{parent}:{original}");
        new_blob = format!("{commit_id}:{file_path}");
        args.extend([&old_blob, &new_blob, "--"]);
    } else {
        args.extend(["--no-commit-id", "-r"]);
        if let Some(parent) = details.parents.first() {
            args.push(parent);
        } else {
            args.push("--root");
        }
        // A removed file path may now name a directory: exclude its added children.
        args.extend([
            "--diff-filter",
            &file.index_status,
            commit_id,
            "--",
            file_path,
        ]);
    }
    let max_bytes = if allow_large {
        MAX_LARGE_PATCH_BYTES
    } else {
        MAX_PATCH_BYTES
    };
    let (bytes, truncated) = bounded_diff_with_limit(root, &args, max_bytes)?;
    let result = FileDiff {
        path: file.path,
        original_path: file.original_path,
        status: file.status,
        group: "commit".into(),
        binary: false,
        image: crate::diff::is_image_path(file_path),
        truncated: false,
        conflict: false,
        patch: String::new(),
        message: None,
        patch_bytes: 0,
        patch_lines: 0,
        can_load_large: false,
    };
    Ok(crate::diff::whitespace_notice(
        finish_diff_with_options(result, bytes, truncated, allow_large),
        ignore_whitespace,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };
    static FIXTURE_ID: AtomicU64 = AtomicU64::new(0);
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "gitilla-commit-details-{}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                FIXTURE_ID.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            let f = Self(path);
            f.run(&["init", "--initial-branch=main"]);
            for (key, value) in [
                ("user.name", "Gitilla Test"),
                ("user.email", "test@example.invalid"),
                ("commit.gpgsign", "false"),
                ("core.hooksPath", "/dev/null"),
            ] {
                f.run(&["config", key, value]);
            }
            f
        }
        fn run(&self, args: &[&str]) -> String {
            String::from_utf8(output(&self.0, args).unwrap())
                .unwrap()
                .trim()
                .into()
        }
        fn write(&self, path: &str, text: &str) {
            fs::write(self.0.join(path), text).unwrap();
        }
        fn commit(&self, message: &str) -> String {
            self.run(&["add", "--all"]);
            self.run(&["commit", "-m", message]);
            self.run(&["rev-parse", "HEAD"])
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn root_metadata_rename_binary_literal_and_read_only_history() {
        let f = Fixture::new();
        let old = crate::test_support::portable_name("old è\nname");
        let new = crate::test_support::portable_name("new è\nname");
        let literal = crate::test_support::portable_name(":(glob)*");
        f.write(old, &"base line\n".repeat(30));
        f.write(literal, "literal\n");
        f.write("deleted", "removed\n");
        let initial = f.commit("inizio è\n\ndescrizione completa");
        let details = read_commit_details(&f.0, &initial).unwrap();
        assert_eq!(details.subject, "inizio è");
        assert!(details.message.contains("descrizione completa"));
        assert_eq!(details.author, "Gitilla Test");
        assert_eq!(details.author_email, "test@example.invalid");
        assert!(details.parents.is_empty());
        assert_eq!(details.files.len(), 3);
        assert!(
            read_commit_diff(&f.0, &initial, literal)
                .unwrap()
                .patch
                .contains("+literal")
        );
        f.run(&["mv", old, new]);
        f.write(
            new,
            &format!("{}extra historical\n", "base line\n".repeat(30)),
        );
        fs::remove_file(f.0.join("deleted")).unwrap();
        fs::write(f.0.join("binary"), b"a\0b").unwrap();
        let next = f.commit("rename");
        f.write(new, "working content must not appear\n");
        let before = fs::read(f.0.join(".git/index")).unwrap();
        let details = read_commit_details(&f.0, &next).unwrap();
        assert_eq!(details.parents, vec![initial]);
        let renamed = details.files.iter().find(|file| file.path == new).unwrap();
        assert_eq!(renamed.original_path.as_deref(), Some(old));
        let diff = read_commit_diff(&f.0, &next, new).unwrap();
        assert!(diff.patch.contains("+extra historical"));
        assert!(
            read_commit_diff_with(&f.0, &next, new, true)
                .unwrap()
                .patch
                .contains("+extra historical")
        );
        assert!(!diff.patch.contains("working content"));
        assert_eq!(diff.group, "commit");
        assert!(read_commit_diff(&f.0, &next, "binary").unwrap().binary);
        assert!(
            read_commit_diff(&f.0, &next, "deleted")
                .unwrap()
                .patch
                .contains("-removed")
        );
        assert_eq!(before, fs::read(f.0.join(".git/index")).unwrap());
        for invalid in ["HEAD", "--all", "HEAD:path", "", "../etc/passwd"] {
            assert!(read_commit_details(&f.0, invalid).is_err());
        }
        assert!(read_commit_diff(&f.0, &next, "../etc/passwd").is_err());
        let blob = f.run(&["rev-parse", &format!("{next}:binary")]);
        assert!(read_commit_details(&f.0, &blob).is_err());
    }

    #[test]
    fn merge_uses_first_parent_empty_commit_and_bare_repository() {
        let f = Fixture::new();
        f.write("base", "base\n");
        f.commit("base");
        f.run(&["checkout", "-b", "feature"]);
        f.write("feature", "feature change\n");
        let feature = f.commit("feature");
        f.run(&["checkout", "main"]);
        f.write("main", "main change\n");
        let main = f.commit("main");
        f.run(&["merge", "--no-ff", "feature", "-m", "merge"]);
        let merge = f.run(&["rev-parse", "HEAD"]);
        let details = read_commit_details(&f.0, &merge).unwrap();
        assert_eq!(details.parents, vec![main, feature]);
        assert_eq!(details.files.len(), 1);
        assert_eq!(details.files[0].path, "feature");
        assert!(
            read_commit_diff(&f.0, &merge, "feature")
                .unwrap()
                .patch
                .contains("+feature change")
        );
        f.run(&["commit", "--allow-empty", "-m", "empty"]);
        let empty = f.run(&["rev-parse", "HEAD"]);
        assert!(read_commit_details(&f.0, &empty).unwrap().files.is_empty());
        let bare = f.0.join("bare.git");
        f.run(&["clone", "--bare", ".", bare.to_str().unwrap()]);
        assert_eq!(read_commit_details(&bare, &merge).unwrap().files.len(), 1);
        assert!(
            read_commit_diff(&bare, &merge, "feature")
                .unwrap()
                .patch
                .contains("+feature change")
        );
    }
    #[test]
    fn submodule_pointers_and_historical_patch_limits() {
        let f = Fixture::new();
        f.write("base", "base\n");
        let initial = f.commit("initial");
        f.run(&[
            "update-index",
            "--add",
            "--cacheinfo",
            &format!("160000,{initial},module"),
        ]);
        f.run(&["commit", "-m", "submodule pointer"]);
        let pointer = f.run(&["rev-parse", "HEAD"]);
        f.run(&["config", "diff.ignoreSubmodules", "all"]);
        let details = read_commit_details(&f.0, &pointer).unwrap();
        assert_eq!(details.files.len(), 1);
        assert_eq!(details.files[0].path, "module");
        assert!(
            read_commit_diff(&f.0, &pointer, "module")
                .unwrap()
                .patch
                .contains("+Subproject commit")
        );
        f.write("large", &"x\n".repeat(10_001));
        let large = f.commit("large");
        let diff = read_commit_diff(&f.0, &large, "large").unwrap();
        assert!(diff.truncated && diff.patch.is_empty());
    }
    #[test]
    fn renamed_diff_excludes_files_recreated_under_original_path_and_handles_pure_binary_renames() {
        let f = Fixture::new();
        f.write("old", &"base line\n".repeat(30));
        f.write("pure", "pure rename\n");
        f.write("removed", "deleted historical content\n");
        fs::write(f.0.join("binary"), b"a\0b").unwrap();
        f.commit("base");
        f.run(&["mv", "old", "new"]);
        f.write(
            "new",
            &format!("{}selected historical change\n", "base line\n".repeat(30)),
        );
        fs::create_dir(f.0.join("old")).unwrap();
        f.write("old/unrelated", "must not appear in selected rename\n");
        fs::remove_file(f.0.join("removed")).unwrap();
        fs::create_dir(f.0.join("removed")).unwrap();
        f.write("removed/unrelated", "new nested content must not appear\n");
        f.run(&["mv", "pure", "pure-renamed"]);
        f.run(&["mv", "binary", "binary-renamed"]);
        let commit = f.commit("renames and recreated directory");
        let selected = read_commit_diff(&f.0, &commit, "new").unwrap();
        assert_eq!(selected.status, "renamed");
        assert_eq!(selected.original_path.as_deref(), Some("old"));
        assert!(selected.patch.contains("+selected historical change"));
        assert!(!selected.patch.contains("must not appear"));
        assert!(!selected.patch.contains("old/unrelated"));
        let removed = read_commit_diff(&f.0, &commit, "removed").unwrap();
        assert_eq!(removed.status, "deleted");
        assert!(removed.patch.contains("-deleted historical content"));
        assert!(!removed.patch.contains("new nested content"));
        assert!(
            read_commit_diff(&f.0, &commit, "pure-renamed")
                .unwrap()
                .patch
                .is_empty()
        );
        assert!(
            read_commit_diff(&f.0, &commit, "binary-renamed")
                .unwrap()
                .patch
                .is_empty()
        );
        f.run(&["mv", "binary-renamed", "binary-next"]);
        fs::write(f.0.join("binary-next"), b"a\0changed").unwrap();
        let changed = f.commit("binary update");
        assert!(
            read_commit_diff(&f.0, &changed, "binary-next")
                .unwrap()
                .binary
        );
    }
}
