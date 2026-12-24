use crate::{repository::inspect_repository, staging::IndexTransaction};
use std::{collections::HashSet, fs, path::Path};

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

struct SourceLine<'a> {
    index: usize,
    prefix: u8,
    content: &'a str,
    no_newline: Option<&'a str>,
}

struct EmittedLine<'a> {
    prefix: u8,
    content: &'a str,
    no_newline: Option<&'a str>,
}

fn parse_hunk_header(header: &str) -> Result<(usize, usize, usize, usize, &str), String> {
    let rest = header
        .strip_prefix("@@ -")
        .ok_or_else(|| app_error!("hunk.error.unavailable"))?;
    let (ranges, tail) = rest
        .split_once(" @@")
        .ok_or_else(|| app_error!("hunk.error.unavailable"))?;
    let (old_part, new_part) = ranges
        .split_once(" +")
        .ok_or_else(|| app_error!("hunk.error.unavailable"))?;
    let parse_range = |part: &str| -> Result<(usize, usize), String> {
        if let Some((start, count)) = part.split_once(',') {
            Ok((
                start
                    .parse()
                    .map_err(|_| app_error!("hunk.error.unavailable"))?,
                count
                    .parse()
                    .map_err(|_| app_error!("hunk.error.unavailable"))?,
            ))
        } else {
            Ok((
                part.parse()
                    .map_err(|_| app_error!("hunk.error.unavailable"))?,
                1,
            ))
        }
    };
    let (old_start, old_count) = parse_range(old_part)?;
    let (new_start, new_count) = parse_range(new_part)?;
    Ok((old_start, old_count, new_start, new_count, tail))
}

fn build_partial_hunk(
    hunk_header: &str,
    body_lines: &[&str],
    selected_indices: &[usize],
    forward: bool,
) -> Result<(String, usize, usize), String> {
    if selected_indices.is_empty() {
        return Err(app_error!("hunk.error.invalidLineSelection"));
    }
    let mut selected = HashSet::with_capacity(selected_indices.len());
    for &idx in selected_indices {
        let Some(raw) = body_lines.get(idx) else {
            return Err(app_error!("hunk.error.invalidLineSelection"));
        };
        if !matches!(raw.as_bytes().first(), Some(b'+' | b'-')) {
            return Err(app_error!("hunk.error.invalidLineSelection"));
        }
        selected.insert(idx);
    }

    let (orig_old_start, orig_old_count, orig_new_start, orig_new_count, tail) =
        parse_hunk_header(hunk_header)?;

    let mut entries: Vec<SourceLine<'_>> = Vec::with_capacity(body_lines.len());
    for (index, raw) in body_lines.iter().enumerate() {
        if raw.starts_with('\\') {
            let previous = entries
                .last_mut()
                .ok_or_else(|| app_error!("hunk.error.unsupportedDiff"))?;
            previous.no_newline = Some(raw);
        } else if let Some(&prefix @ (b' ' | b'+' | b'-')) = raw.as_bytes().first() {
            entries.push(SourceLine {
                index,
                prefix,
                content: &raw[1..],
                no_newline: None,
            });
        } else {
            return Err(app_error!("hunk.error.unsupportedDiff"));
        }
    }

    let mut emitted: Vec<EmittedLine<'_>> = Vec::with_capacity(entries.len());
    for entry in entries {
        match entry.prefix {
            b' ' => emitted.push(EmittedLine {
                prefix: b' ',
                content: entry.content,
                no_newline: entry.no_newline,
            }),
            b'-' if forward => emitted.push(EmittedLine {
                prefix: if selected.contains(&entry.index) {
                    b'-'
                } else {
                    b' '
                },
                content: entry.content,
                no_newline: entry.no_newline,
            }),
            b'+' if forward => {
                if selected.contains(&entry.index) {
                    emitted.push(EmittedLine {
                        prefix: b'+',
                        content: entry.content,
                        no_newline: entry.no_newline,
                    });
                }
            }
            b'+' => emitted.push(EmittedLine {
                prefix: if selected.contains(&entry.index) {
                    b'+'
                } else {
                    b' '
                },
                content: entry.content,
                no_newline: entry.no_newline,
            }),
            b'-' => {
                if selected.contains(&entry.index) {
                    emitted.push(EmittedLine {
                        prefix: b'-',
                        content: entry.content,
                        no_newline: entry.no_newline,
                    });
                }
            }
            _ => unreachable!(),
        }
    }

    // Keep `\ No newline at end of file` valid when adding or restoring lines past EOF.
    let mut final_lines: Vec<EmittedLine<'_>> = Vec::with_capacity(emitted.len() + 1);
    for (i, line) in emitted.iter().enumerate() {
        let has_later_old = emitted[i + 1..]
            .iter()
            .any(|next| matches!(next.prefix, b' ' | b'-'));
        let has_later_new = emitted[i + 1..]
            .iter()
            .any(|next| matches!(next.prefix, b' ' | b'+'));
        match (line.prefix, line.no_newline) {
            (b' ', Some(marker)) if has_later_new && !has_later_old => {
                final_lines.push(EmittedLine {
                    prefix: b'-',
                    content: line.content,
                    no_newline: Some(marker),
                });
                final_lines.push(EmittedLine {
                    prefix: b'+',
                    content: line.content,
                    no_newline: None,
                });
            }
            (b' ', Some(marker)) if has_later_old && !has_later_new => {
                final_lines.push(EmittedLine {
                    prefix: b'-',
                    content: line.content,
                    no_newline: None,
                });
                final_lines.push(EmittedLine {
                    prefix: b'+',
                    content: line.content,
                    no_newline: Some(marker),
                });
            }
            (b'-', Some(_)) if has_later_old => final_lines.push(EmittedLine {
                prefix: b'-',
                content: line.content,
                no_newline: None,
            }),
            (b'+', Some(_)) if has_later_new => final_lines.push(EmittedLine {
                prefix: b'+',
                content: line.content,
                no_newline: None,
            }),
            _ => final_lines.push(EmittedLine {
                prefix: line.prefix,
                content: line.content,
                no_newline: line.no_newline,
            }),
        }
    }

    let old_count = final_lines
        .iter()
        .filter(|line| matches!(line.prefix, b' ' | b'-'))
        .count();
    let new_count = final_lines
        .iter()
        .filter(|line| matches!(line.prefix, b' ' | b'+'))
        .count();
    let old_start = if old_count == 0 {
        if orig_old_count > 0 {
            orig_old_start.saturating_sub(1)
        } else {
            orig_old_start
        }
    } else if orig_old_start == 0 {
        1
    } else {
        orig_old_start
    };
    let new_start = if new_count == 0 {
        if orig_new_count > 0 {
            orig_new_start.saturating_sub(1)
        } else {
            orig_new_start
        }
    } else if orig_new_start == 0 {
        1
    } else {
        orig_new_start
    };

    let mut body = format!("@@ -{old_start},{old_count} +{new_start},{new_count} @@{tail}");
    for line in final_lines {
        body.push(char::from(line.prefix));
        body.push_str(line.content);
        if let Some(marker) = line.no_newline {
            body.push_str(marker);
        }
    }
    Ok((body, old_count, new_count))
}

#[cfg(test)]
pub fn update_hunk(
    path: &Path,
    file_path: &str,
    group: &str,
    index: usize,
    expected_patch: &str,
    action: &str,
) -> Result<(), String> {
    update_hunk_lines(path, file_path, group, index, expected_patch, action, None)
}

pub fn update_hunk_lines(
    path: &Path,
    file_path: &str,
    group: &str,
    index: usize,
    expected_patch: &str,
    action: &str,
    selected_lines: Option<&[usize]>,
) -> Result<(), String> {
    if !matches!(
        (group, action),
        ("unstaged", "stage" | "discard") | ("staged", "unstage")
    ) {
        return Err(app_error!("hunk.error.invalidOperation"));
    }
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    // Hold the real index lock through validation and publish, including discard.
    let transaction = IndexTransaction::new(root)?;
    let allow_large = expected_patch.len() > crate::diff::MAX_PATCH_BYTES
        || expected_patch.as_bytes().iter().filter(|&&b| b == b'\n').count()
            > crate::diff::MAX_PATCH_LINES;
    let diff = crate::diff::read_diff_options(root, file_path, group, false, allow_large)?;
    if diff.patch != expected_patch {
        return Err(app_error!("hunk.error.diffChanged"));
    }
    if diff.conflict || diff.binary || diff.truncated || diff.patch.contains('\u{fffd}') {
        return Err(
            app_error!("hunk.error.unsupportedDiff"),
        );
    }
    if diff.original_path.is_some()
        || !matches!(
            diff.status.as_str(),
            "modified" | "added" | "deleted" | "untracked"
        )
    {
        return Err(
            app_error!("hunk.error.renameOrTypeChange"),
        );
    }
    // Refuse symlinks at every path component; never traverse a symlink to write.
    let mut current = root.to_path_buf();
    for component in Path::new(file_path).components() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(
                    app_error!("hunk.error.symlink"),
                );
            }
            Ok(metadata) if current == root.join(file_path) && !metadata.is_file() => {
                return Err(
                    app_error!("hunk.error.fileType"),
                );
            }
            Ok(_) => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => return Err(app_error!("hunk.error.fileInaccessible", error = error)),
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
        .ok_or_else(|| app_error!("hunk.error.unavailable"))?;
    let header = &lines[..starts[0]];
    if header.iter().any(|line| {
        line.split_whitespace()
            .any(|word| matches!(word, "120000" | "160000"))
            || line.starts_with("diff --cc ")
            || line.starts_with("diff --combined ")
    }) {
        return Err(app_error!("hunk.error.symlinkOrSubmodule"));
    }
    let added = header
        .iter()
        .find_map(|line| line.strip_prefix("new file mode "));
    let deleted = header
        .iter()
        .find_map(|line| line.strip_prefix("deleted file mode "));
    if (added.is_some() || deleted.is_some()) && starts.len() != 1 {
        return Err(app_error!("hunk.error.selectWholeFile"));
    }
    let end = starts.get(index + 1).copied().unwrap_or(lines.len());
    let (hunk_patch, keep_added, keep_deleted) = match selected_lines {
        Some(selected) => {
            let (body, old_count, new_count) =
                build_partial_hunk(lines[start], &lines[start + 1..end], selected, action == "stage")?;
            (
                body,
                added.filter(|_| old_count == 0),
                deleted.filter(|_| new_count == 0),
            )
        }
        None => (
            lines[start..end].concat(),
            added,
            deleted,
        ),
    };
    let old = quoted_path("a/", file_path);
    let new = quoted_path("b/", file_path);
    let mut patch = format!("diff --git {old} {new}\n");
    if let Some(mode) = keep_added {
        patch.push_str(&format!("new file mode {mode}"));
    }
    if let Some(mode) = keep_deleted {
        patch.push_str(&format!("deleted file mode {mode}"));
    }
    // Mode-only changes belong to the whole file, not a selected text hunk.
    patch.push_str(&format!(
        "--- {}\n+++ {}\n",
        if keep_added.is_some() {
            "/dev/null"
        } else {
            &old
        },
        if keep_deleted.is_some() {
            "/dev/null"
        } else {
            &new
        }
    ));
    patch.push_str(&hunk_patch);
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
            let detail = crate::app_error::param(&error, "hunk.error.stagingUpdateFailed", "error")
                .unwrap_or(error);
            app_error!("hunk.error.updateFailed", error = detail)
        })?;
    if action != "discard" {
        transaction.publish()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{diff::read_diff, repository::git};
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
        fn apply_lines(
            &self,
            name: &str,
            group: &str,
            index: usize,
            action: &str,
            lines: &[usize],
        ) {
            let diff = read_diff(&self.0, name, group).unwrap();
            update_hunk_lines(&self.0, name, group, index, &diff.patch, action, Some(lines))
                .unwrap();
        }
        fn hunk_body(&self, name: &str, group: &str, index: usize) -> Vec<String> {
            let diff = read_diff(&self.0, name, group).unwrap();
            let lines: Vec<&str> = diff.patch.split_inclusive('\n').collect();
            let starts: Vec<usize> = lines
                .iter()
                .enumerate()
                .filter_map(|(i, line)| line.starts_with("@@ ").then_some(i))
                .collect();
            let start = starts[index];
            let end = starts.get(index + 1).copied().unwrap_or(lines.len());
            lines[start + 1..end]
                .iter()
                .map(|line| (*line).to_string())
                .collect()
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
            assert!(error.contains("hunk.error.diffChanged"));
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
                .contains("hunk.error.diffChanged")
        );
        assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), "three\n");
        fs::write(f.0.join(".git/index.lock"), "external").unwrap();
        assert!(
            update_hunk(&f.0, "file", "unstaged", 0, &patch, "stage")
                .unwrap_err()
                .contains("stash.error.indexBusy")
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

    #[test]
    fn selected_lines_stage_unstage_and_discard_in_mixed_and_multi_hunk_diffs() {
        let f = Fixture::new();
        let original = base();
        f.write("file", &original);
        f.commit();
        let edited = original
            .replace("line 2\nline 3\n", "alpha\nbeta\ngamma\n")
            .replace("line 27\nline 28\n", "tail-a\ntail-b\n");
        f.write("file", &edited);

        // Stage only `-line 2` and `+beta` from hunk 0 (leaving `-line 3`, `+alpha`, `+gamma` unstaged).
        let body = f.hunk_body("file", "unstaged", 0);
        let del2 = body.iter().position(|l| l == "-line 2\n").unwrap();
        let add_beta = body.iter().position(|l| l == "+beta\n").unwrap();
        f.apply_lines("file", "unstaged", 0, "stage", &[del2, add_beta]);
        assert_eq!(
            String::from_utf8(f.run(&["show", ":file"])).unwrap(),
            original.replace("line 2\nline 3\n", "line 3\nbeta\n")
        );
        assert_eq!(fs::read_to_string(f.0.join("file")).unwrap(), edited);

        // Unstage only `+beta` from staged hunk 0, keeping `-line 2` staged.
        let staged_body = f.hunk_body("file", "staged", 0);
        let staged_beta = staged_body.iter().position(|l| l == "+beta\n").unwrap();
        f.apply_lines("file", "staged", 0, "unstage", &[staged_beta]);
        assert_eq!(
            String::from_utf8(f.run(&["show", ":file"])).unwrap(),
            original.replace("line 2\n", "")
        );

        // Discard only `+tail-a` from hunk 1 (where line offsets shifted after hunk 0).
        let index_before = f.index();
        let body1 = f.hunk_body("file", "unstaged", 1);
        let add_tail_a = body1.iter().position(|l| l == "+tail-a\n").unwrap();
        f.apply_lines("file", "unstaged", 1, "discard", &[add_tail_a]);
        assert_eq!(f.index(), index_before);
        assert_eq!(
            fs::read_to_string(f.0.join("file")).unwrap(),
            edited.replace("tail-a\n", "")
        );

        // Discard only `-line 27` from hunk 1 to restore `line 27` while keeping `tail-b` and `-line 28`.
        let body1 = f.hunk_body("file", "unstaged", 1);
        let del27 = body1.iter().position(|l| l == "-line 27\n").unwrap();
        f.apply_lines("file", "unstaged", 1, "discard", &[del27]);
        assert_eq!(
            fs::read_to_string(f.0.join("file")).unwrap(),
            edited.replace("tail-a\n", "line 27\n")
        );
    }

    #[test]
    fn partial_line_actions_handle_untracked_added_and_deleted_files() {
        let f = Fixture::new();
        f.write("gone", "first\nsecond\nthird\n");
        f.commit();

        // Untracked file: stage 1 line, unstage 1 of 2 staged lines, partial discard vs full discard.
        f.write("new.txt", "one\ntwo\nthree\n");
        f.apply_lines("new.txt", "unstaged", 0, "stage", &[1]);
        assert_eq!(f.run(&["show", ":new.txt"]), b"two\n");
        assert_eq!(
            fs::read_to_string(f.0.join("new.txt")).unwrap(),
            "one\ntwo\nthree\n"
        );
        // Stage another line (`+one`), then unstage only `+two` from the newly added staged file.
        let body = f.hunk_body("new.txt", "unstaged", 0);
        let add_one = body.iter().position(|l| l == "+one\n").unwrap();
        f.apply_lines("new.txt", "unstaged", 0, "stage", &[add_one]);
        assert_eq!(f.run(&["show", ":new.txt"]), b"one\ntwo\n");
        let staged_body = f.hunk_body("new.txt", "staged", 0);
        let staged_two = staged_body.iter().position(|l| l == "+two\n").unwrap();
        f.apply_lines("new.txt", "staged", 0, "unstage", &[staged_two]);
        assert_eq!(f.run(&["show", ":new.txt"]), b"one\n");

        // Partial discard on an untracked file edits the file without deleting it.
        f.write("draft.txt", "a\nb\nc\n");
        let index_before = f.index();
        f.apply_lines("draft.txt", "unstaged", 0, "discard", &[1]);
        assert_eq!(f.index(), index_before);
        assert_eq!(fs::read_to_string(f.0.join("draft.txt")).unwrap(), "a\nc\n");
        // Discarding all remaining lines deletes the untracked file.
        f.apply_lines("draft.txt", "unstaged", 0, "discard", &[0, 1]);
        assert!(!f.0.join("draft.txt").exists());

        // Deleted file: partial stage removes only the chosen line from the index;
        // partial discard recreates the file with only the chosen line.
        fs::remove_file(f.0.join("gone")).unwrap();
        f.apply_lines("gone", "unstaged", 0, "stage", &[1]);
        assert_eq!(f.run(&["show", ":gone"]), b"first\nthird\n");
        assert!(!f.0.join("gone").exists());
        let index_before = f.index();
        f.apply_lines("gone", "unstaged", 0, "discard", &[0]);
        assert_eq!(f.index(), index_before);
        assert_eq!(fs::read_to_string(f.0.join("gone")).unwrap(), "first\n");
    }

    #[test]
    fn partial_line_actions_handle_missing_final_newline_transitions() {
        // Case 1: OLD lacks final newline; NEW adds newline + extra line.
        let f = Fixture::new();
        f.write("eof", "head\nold");
        f.commit();
        f.write("eof", "head\nnew\nextra\n");
        let body = f.hunk_body("eof", "unstaged", 0);
        let add_extra = body.iter().position(|l| l == "+extra\n").unwrap();
        f.apply_lines("eof", "unstaged", 0, "stage", &[add_extra]);
        assert_eq!(f.run(&["show", ":eof"]), b"head\nold\nextra\n");

        // Reverse only `-old` on a fresh fixture where NEW has lines after it.
        let f = Fixture::new();
        f.write("eof", "head\nold");
        f.commit();
        f.write("eof", "head\nnew\nextra\n");
        let body = f.hunk_body("eof", "unstaged", 0);
        let del_old = body.iter().position(|l| l == "-old\n").unwrap();
        f.apply_lines("eof", "unstaged", 0, "discard", &[del_old]);
        assert_eq!(fs::read(f.0.join("eof")).unwrap(), b"head\nold\nnew\nextra\n");

        // Case 2: Both OLD and NEW lack final newline; stage only `+new`.
        let f = Fixture::new();
        f.write("eof", "head\nold");
        f.commit();
        f.write("eof", "head\nnew");
        let body = f.hunk_body("eof", "unstaged", 0);
        let add_new = body.iter().position(|l| l == "+new\n").unwrap();
        f.apply_lines("eof", "unstaged", 0, "stage", &[add_new]);
        assert_eq!(f.run(&["show", ":eof"]), b"head\nold\nnew");
    }

    #[test]
    fn invalid_line_selections_leave_index_and_worktree_untouched() {
        let f = Fixture::new();
        f.write("file", "ctx\nold");
        f.commit();
        f.write("file", "ctx\nnew");
        let patch = read_diff(&f.0, "file", "unstaged").unwrap().patch;
        let body = f.hunk_body("file", "unstaged", 0);
        let ctx_idx = body.iter().position(|l| l.starts_with(' ')).unwrap();
        let note_idx = body.iter().position(|l| l.starts_with('\\')).unwrap();
        let index = f.index();
        for invalid in [
            vec![],
            vec![ctx_idx],
            vec![note_idx],
            vec![body.len() + 5],
        ] {
            let error = update_hunk_lines(
                &f.0,
                "file",
                "unstaged",
                0,
                &patch,
                "stage",
                Some(&invalid),
            )
            .unwrap_err();
            assert!(error.contains("hunk.error.invalidLineSelection"));
            assert_eq!(f.index(), index);
            assert_eq!(fs::read(f.0.join("file")).unwrap(), b"ctx\nnew");
            assert!(!f.0.join(".git/index.lock").exists());
        }
    }
}
