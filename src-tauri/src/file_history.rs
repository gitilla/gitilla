use crate::{
    file_view::read_file_content,
    repository::{git, git_command, inspect_repository},
};
use serde::Serialize;
use std::{
    io::Read,
    path::{Component, Path},
    process::Stdio,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRevision {
    pub id: String,
    pub author: String,
    pub author_email: String,
    pub timestamp: i64,
    pub subject: String,
    pub path: String,
    pub original_path: Option<String>,
    pub deleted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHistory {
    pub anchor: Option<String>,
    pub revisions: Vec<FileRevision>,
    pub has_more: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameLine {
    pub commit_id: String,
    pub author: String,
    pub timestamp: i64,
    pub subject: String,
    pub line: usize,
    pub content: String,
}

#[derive(Debug, Serialize)]
pub struct FileBlame {
    pub lines: Vec<BlameLine>,
    pub message: Option<String>,
}

fn validate(file_path: &str, commit_id: Option<&str>) -> Result<(), String> {
    if file_path.is_empty()
        || file_path.contains('\0')
        || file_path
            .split('/')
            .any(|part| part == "." || part == ".." || part.is_empty())
        || Path::new(file_path)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(app_error!("files.error.invalidPath"));
    }
    if commit_id.is_some_and(|id| {
        !matches!(id.len(), 40 | 64) || !id.bytes().all(|b| b.is_ascii_hexdigit())
    }) {
        return Err(app_error!("commitDetails.error.invalidSha"));
    }
    Ok(())
}

// Bound metadata as well as content: pathological histories must not exhaust the desktop process.
fn read(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    const MAX_BYTES: u64 = 16 * 1024 * 1024;
    let mut child = git_command(root)
        .args(args)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    let result = child
        .stdout
        .take()
        .ok_or_else(|| app_error!("fileHistory.error.outputUnavailable"))?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes);
    if bytes.len() as u64 > MAX_BYTES || result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    result.map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(app_error!("fileHistory.error.tooLarge"));
    }
    if !status.success() {
        return Err(app_error!("history.error.fileHistoryUnreadable"));
    }
    Ok(bytes)
}

pub fn read_file_history(
    path: &Path,
    file_path: &str,
    commit_id: Option<&str>,
) -> Result<FileHistory, String> {
    validate(file_path, commit_id)?;
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let anchor = match commit_id {
        Some(id) => {
            if read(root, &["cat-file", "-t", id])? != b"commit\n" {
                return Err(app_error!("commitDetails.error.notACommit"));
            }
            Some(id.to_owned())
        }
        None => repository.head,
    };
    let Some(id) = anchor.as_deref() else {
        return Ok(FileHistory {
            anchor,
            revisions: vec![],
            has_more: false,
        });
    };
    let raw = read(
        root,
        &[
            "log",
            "--follow",
            "--find-renames",
            "--diff-merges=first-parent",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-show-signature",
            "--max-count=501",
            "--format=%x00%H%x00%an%x00%ae%x00%at%x00%s",
            "--name-status",
            "-z",
            id,
            "--",
            file_path,
        ],
    )?;
    let mut fields = raw.split(|b| *b == 0).peekable();
    let mut revisions = Vec::new();
    let mut current_path = file_path.to_owned();
    while fields.next().is_some() && fields.peek().is_some() {
        let mut next = || {
            fields
                .next()
                .and_then(|v| std::str::from_utf8(v).ok())
                .map(str::to_owned)
                .ok_or_else(|| app_error!("fileHistory.error.invalidResponse"))
        };
        let id = next()?;
        let author = next()?;
        let author_email = next()?;
        let timestamp = next()?
            .parse()
            .map_err(|_| app_error!("history.error.invalidCommitDate"))?;
        let subject = next()?;
        let mut original_path = None;
        let mut deleted = false;
        while fields.peek().is_some_and(|v| !v.is_empty()) {
            let code = std::str::from_utf8(fields.next().unwrap())
                .map_err(|_| app_error!("fileHistory.error.invalidResponse"))?
                .trim_start_matches('\n');
            let first = fields
                .next()
                .and_then(|v| std::str::from_utf8(v).ok())
                .ok_or_else(|| app_error!("fileHistory.error.invalidResponse"))?;
            if code.starts_with('R') || code.starts_with('C') {
                let new = fields
                    .next()
                    .and_then(|v| std::str::from_utf8(v).ok())
                    .ok_or_else(|| app_error!("fileHistory.error.invalidResponse"))?;
                if new == current_path {
                    original_path = Some(first.to_owned());
                }
            } else if first == current_path {
                deleted = code == "D";
            }
        }
        revisions.push(FileRevision {
            id,
            author,
            author_email,
            timestamp,
            subject,
            path: current_path.clone(),
            original_path: original_path.clone(),
            deleted,
        });
        if let Some(old) = original_path {
            current_path = old;
        }
    }
    let has_more = revisions.len() > 500;
    revisions.truncate(500);
    Ok(FileHistory {
        anchor,
        revisions,
        has_more,
    })
}

pub fn read_file_blame(path: &Path, file_path: &str, commit_id: &str) -> Result<FileBlame, String> {
    validate(file_path, Some(commit_id))?;
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    if read(root, &["cat-file", "-t", commit_id])? != b"commit\n" {
        return Err(app_error!("commitDetails.error.notACommit"));
    }
    let exists = git(
        root,
        &["cat-file", "-e", &format!("{commit_id}:{file_path}")],
    )?;
    if !exists.status.success() {
        return Ok(FileBlame {
            lines: vec![],
            message: Some(
                app_error!("fileHistory.error.missingAtRevision"),
            ),
        });
    }
    if read(
        root,
        &["cat-file", "-t", &format!("{commit_id}:{file_path}")],
    )? != b"blob\n"
    {
        return Ok(FileBlame {
            lines: vec![],
            message: Some(app_error!("blame.error.unsupportedObject")),
        });
    }
    let file = read_file_content(root, file_path, None, Some(commit_id))?;
    let reason = if file.too_large
        || file
            .content
            .as_ref()
            .is_some_and(|content| content.lines().count() > 10_000)
    {
        Some(app_error!("blame.error.fileTooLarge"))
    } else if file.binary {
        Some(app_error!("blame.error.binaryOrNotUtf8"))
    } else if file.content.as_deref() == Some("") {
        Some(app_error!("fileHistory.emptyAtRevision"))
    } else {
        None
    };
    if let Some(reason) = reason {
        return Ok(FileBlame {
            lines: vec![],
            message: Some(reason.into()),
        });
    }
    let raw = read(
        root,
        &[
            "-c",
            "blame.ignoreRevsFile=",
            "blame",
            "--line-porcelain",
            "--no-textconv",
            "--encoding=UTF-8",
            commit_id,
            "--",
            file_path,
        ],
    )?;
    parse_blame(&raw)
}

fn parse_blame(raw: &[u8]) -> Result<FileBlame, String> {
    let text = std::str::from_utf8(raw).map_err(|_| app_error!("blame.error.notUtf8"))?;
    let mut records = text.split_terminator('\n');
    let mut lines = Vec::new();
    while let Some(header) = records.next() {
        let fields: Vec<_> = header.split_whitespace().collect();
        if fields.len() < 3
            || !matches!(fields[0].len(), 40 | 64)
            || !fields[0].bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(app_error!("blame.error.invalidResponse"));
        }
        let mut line = BlameLine {
            commit_id: fields[0].into(),
            line: fields[2]
                .parse()
                .map_err(|_| app_error!("blame.error.invalidResponse"))?,
            author: String::new(),
            timestamp: 0,
            subject: String::new(),
            content: String::new(),
        };
        let mut complete = false;
        for field in records.by_ref() {
            if let Some(content) = field.strip_prefix('\t') {
                line.content = content.into();
                complete = true;
                break;
            }
            if let Some(author) = field.strip_prefix("author ") {
                line.author = author.into();
            }
            if let Some(time) = field.strip_prefix("author-time ") {
                line.timestamp = time
                    .parse()
                    .map_err(|_| app_error!("history.error.invalidCommitDate"))?;
            }
            if let Some(subject) = field.strip_prefix("summary ") {
                line.subject = subject.into();
            }
        }
        if !complete {
            return Err(app_error!("blame.error.invalidResponse"));
        }
        lines.push(line);
    }
    Ok(FileBlame {
        lines,
        message: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;
    use std::fs;

    #[test]
    fn follows_renames_at_historical_revisions_and_preserves_repository() {
        let f = Fixture::new("file-history");
        let old = crate::test_support::portable_name(":(glob)* è [old].txt");
        let new = crate::test_support::portable_name("new 名 \t\n-file.txt");
        f.write(old, "first\nsecond\n");
        let initial = f.commit("initial file");
        f.run(&["mv", "--", old, new]);
        let renamed = f.commit("rename file");
        f.write(new, "first\nchanged\n");
        f.run(&[
            "-c",
            "user.name=Other Author",
            "commit",
            "-am",
            "change second",
        ]);
        let changed = f.run(&["rev-parse", "HEAD"]);
        f.write(new, "local change\n");
        f.run(&["add", "--", new]);
        f.write("untracked", "untracked\n");
        let head = f.run(&["symbolic-ref", "HEAD"]);
        let status = f.run(&["status", "--porcelain=v1", "-z"]);
        let index = fs::read(f.0.join(".git/index")).unwrap();
        let refs = f.run(&["show-ref"]);
        let history = read_file_history(&f.0, new, None).unwrap();
        assert_eq!(history.anchor.as_deref(), Some(changed.as_str()));
        assert_eq!(
            history
                .revisions
                .iter()
                .map(|r| r.id.as_str())
                .collect::<Vec<_>>(),
            [&changed, &renamed, &initial]
        );
        assert_eq!(history.revisions[1].original_path.as_deref(), Some(old));
        assert_eq!(history.revisions[2].path, old);
        for revision in &history.revisions {
            crate::commit_details::read_commit_diff(&f.0, &revision.id, &revision.path).unwrap();
        }
        let past = read_file_history(&f.0, new, Some(&renamed)).unwrap();
        assert_eq!(past.revisions.len(), 2);
        let blame = read_file_blame(&f.0, new, &changed).unwrap();
        assert_eq!(blame.lines.len(), 2);
        assert_eq!(blame.lines[0].commit_id, initial);
        assert_eq!(blame.lines[1].commit_id, changed);
        assert_eq!(blame.lines[1].author, "Other Author");
        assert_eq!(blame.lines[1].subject, "change second");
        assert_eq!(blame.lines[1].content, "changed");
        assert_eq!(blame.lines[1].line, 2);
        assert_eq!(
            read_file_blame(&f.0, new, &renamed).unwrap().lines[1].content,
            "second"
        );
        assert!(
            read_file_history(&f.0, "untracked", None)
                .unwrap()
                .revisions
                .is_empty()
        );
        assert_eq!(f.run(&["symbolic-ref", "HEAD"]), head);
        assert_eq!(f.run(&["status", "--porcelain=v1", "-z"]), status);
        assert_eq!(f.run(&["show-ref"]), refs);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), changed);
        assert_eq!(fs::read(f.0.join(".git/index")).unwrap(), index);
        assert_eq!(fs::read_to_string(f.0.join(new)).unwrap(), "local change\n");
    }

    #[test]
    fn added_deleted_empty_binary_large_and_unborn_files_are_explicit() {
        let f = Fixture::new("file-history-limits");
        assert!(
            read_file_history(&f.0, "absent", None)
                .unwrap()
                .anchor
                .is_none()
        );
        f.write("empty", "");
        f.write("file", "a\r\nb");
        fs::write(f.0.join("binary"), [0, 255]).unwrap();
        f.write("large", &"a".repeat(4 * 1024 * 1024 + 1));
        f.write("lines", &"\n".repeat(10_001));
        f.write("last-line", &("\n".repeat(10_000) + "last"));
        let initial = f.commit("add files");
        assert_eq!(
            read_file_history(&f.0, "file", None).unwrap().revisions[0].id,
            initial
        );
        let blame = read_file_blame(&f.0, "file", &initial).unwrap();
        assert_eq!(blame.lines[0].content, "a\r");
        assert_eq!(blame.lines[1].content, "b");
        for name in ["empty", "binary", "large", "lines", "last-line"] {
            assert!(
                read_file_blame(&f.0, name, &initial)
                    .unwrap()
                    .message
                    .is_some(),
                "{name}"
            );
        }
        f.run(&["rm", "file"]);
        let deleted = f.commit("delete file");
        let history = read_file_history(&f.0, "file", None).unwrap();
        assert_eq!(history.revisions.len(), 2);
        assert!(history.revisions[0].deleted);
        assert_eq!(history.revisions[0].id, deleted);
        assert!(
            read_file_blame(&f.0, "file", &deleted)
                .unwrap()
                .message
                .unwrap()
                .contains("fileHistory.error.missingAtRevision")
        );
        assert_eq!(
            read_file_blame(&f.0, "file", &initial).unwrap().lines.len(),
            2
        );
        for name in ["../file", "/file", "file\0", "./file", "a/../file"] {
            assert!(read_file_history(&f.0, name, None).is_err());
            assert!(read_file_blame(&f.0, name, &initial).is_err());
        }
        for id in ["HEAD", "--all", "bad"] {
            assert!(read_file_history(&f.0, "empty", Some(id)).is_err());
        }
        let blob = f.run(&["rev-parse", "HEAD:empty"]);
        assert!(read_file_history(&f.0, "empty", Some(&blob)).is_err());
        assert!(read_file_blame(&f.0, "empty", &blob).is_err());
        assert!(parse_blame(b"invalid").is_err());
    }

    #[test]
    fn never_executes_repository_textconv_drivers() {
        let f = Fixture::new("file-history-textconv");
        f.write("file.txt", "original\n");
        f.write(".gitattributes", "*.txt diff=custom\n");
        f.write("convert.sh", "printf changed\\n\nprintf invoked > marker\n");
        let id = f.commit("original content");
        f.run(&["config", "diff.custom.textconv", "sh convert.sh"]);
        let index = fs::read(f.0.join(".git/index")).unwrap();
        let history = read_file_history(&f.0, "file.txt", None).unwrap();
        assert_eq!(history.revisions[0].id, id);
        let blame = read_file_blame(&f.0, "file.txt", &id).unwrap();
        assert_eq!(blame.lines[0].content, "original");
        assert!(!f.0.join("marker").exists());
        assert_eq!(fs::read(f.0.join(".git/index")).unwrap(), index);
    }

    #[test]
    fn merge_history_and_other_branches_respect_the_anchor() {
        let f = Fixture::new("file-history-merge");
        f.write("file", "base\n");
        let base = f.commit("base");
        f.run(&["checkout", "-b", "side"]);
        f.write("file", "side\n");
        let side = f.commit("side change");
        f.run(&["checkout", "main"]);
        f.write("other", "other\n");
        f.commit("unrelated");
        assert_eq!(
            read_file_history(&f.0, "file", None)
                .unwrap()
                .revisions
                .len(),
            1
        );
        f.run(&["merge", "--no-ff", "side", "-m", "merge side"]);
        let merge = f.run(&["rev-parse", "HEAD"]);
        let history = read_file_history(&f.0, "file", None).unwrap();
        assert!(history.revisions.iter().any(|r| r.id == merge));
        assert_eq!(
            read_file_blame(&f.0, "file", &merge).unwrap().lines[0].commit_id,
            side
        );
        assert_eq!(
            read_file_history(&f.0, "file", Some(&base))
                .unwrap()
                .revisions
                .len(),
            1
        );
    }
}
