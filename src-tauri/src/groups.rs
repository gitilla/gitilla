use crate::repository::git;
use serde::Serialize;
use std::path::Path;

/// Stato riassuntivo di un repository nella vista Gruppo: una sola chiamata `git status`.
#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GroupRepositoryStatus {
    pub path: String,
    pub branch: Option<String>,
    pub upstream: bool,
    pub ahead: u32,
    pub behind: u32,
    pub changes: u32,
    pub conflicts: u32,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FoundRepository {
    pub name: String,
    pub path: String,
}

fn parse_status(path: &str, text: &str) -> GroupRepositoryStatus {
    let mut status = GroupRepositoryStatus {
        path: path.to_owned(),
        ..Default::default()
    };
    for line in text.split('\0') {
        if let Some(head) = line.strip_prefix("# branch.head ") {
            status.branch = (head != "(detached)").then(|| head.to_owned());
        } else if line.starts_with("# branch.upstream ") {
            status.upstream = true;
        } else if let Some(counts) = line.strip_prefix("# branch.ab ") {
            for count in counts.split_whitespace() {
                if let Some(value) = count.strip_prefix('+') {
                    status.ahead = value.parse().unwrap_or(0);
                } else if let Some(value) = count.strip_prefix('-') {
                    status.behind = value.parse().unwrap_or(0);
                }
            }
        } else if line.starts_with("u ") {
            status.conflicts += 1;
            status.changes += 1;
        } else if line.starts_with("1 ") || line.starts_with("2 ") || line.starts_with("? ") {
            status.changes += 1;
        }
    }
    status
}

pub fn read_group_status(path: &str) -> GroupRepositoryStatus {
    let result = git(
        Path::new(path),
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=normal",
        ],
    );
    match result {
        Ok(output) if output.status.success() => {
            parse_status(path, &String::from_utf8_lossy(&output.stdout))
        }
        Ok(output) => GroupRepositoryStatus {
            path: path.to_owned(),
            error: Some(String::from_utf8_lossy(&output.stderr).trim().to_owned()),
            ..Default::default()
        },
        Err(error) => GroupRepositoryStatus {
            path: path.to_owned(),
            error: Some(error),
            ..Default::default()
        },
    }
}

/// Repository diretti in una cartella (anche la cartella stessa), ordinati per nome.
/// Non scende oltre il primo livello, così una cartella di microservizi si legge in un attimo.
pub fn find_repositories(folder: &Path) -> Result<Vec<FoundRepository>, String> {
    let folder = folder
        .canonicalize()
        .map_err(|error| format!("Cartella non accessibile: {}. {error}", folder.display()))?;
    let mut found = Vec::new();
    let mut add = |path: &Path| {
        if path.join(".git").exists() {
            found.push(FoundRepository {
                name: path
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_else(|| path.to_string_lossy().into_owned()),
                path: path.to_string_lossy().into_owned(),
            });
        }
    };
    add(&folder);
    let entries = std::fs::read_dir(&folder).map_err(|error| {
        format!(
            "Impossibile leggere la cartella {}. {error}",
            folder.display()
        )
    })?;
    let mut children: Vec<_> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_dir()
                && !path
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with('.'))
        })
        .collect();
    children.sort_by_key(|path| {
        path.file_name()
            .map(|name| name.to_string_lossy().to_lowercase())
    });
    for child in children {
        add(&child);
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    #[test]
    fn parses_branch_counts_and_changes() {
        let text = "# branch.oid abc\0# branch.head feat/x\0# branch.upstream origin/feat/x\0# branch.ab +2 -3\01 .M N... 100644 100644 100644 a b src/a.ts\0? nuovo.txt\0u UU N... 1 2 3 4 a b c conflitto.txt\0";
        let status = parse_status("/r", text);
        assert_eq!(status.branch.as_deref(), Some("feat/x"));
        assert!(status.upstream);
        assert_eq!((status.ahead, status.behind), (2, 3));
        assert_eq!((status.changes, status.conflicts), (3, 1));
        let detached = parse_status("/r", "# branch.oid abc\0# branch.head (detached)\0");
        assert_eq!(detached.branch, None);
        assert!(!detached.upstream);
    }

    #[test]
    fn reads_status_and_finds_child_repositories() {
        let parent = Fixture::new("groups");
        let child = parent.0.join("servizio-b");
        std::fs::create_dir(&child).unwrap();
        crate::repository::git(&child, &["init", "--initial-branch=main"]).unwrap();
        std::fs::create_dir(parent.0.join("non-repo")).unwrap();
        std::fs::create_dir(parent.0.join(".nascosta")).unwrap();
        std::fs::write(parent.0.join("file.txt"), "x").unwrap();
        let found = find_repositories(&parent.0).unwrap();
        assert_eq!(
            found
                .iter()
                .map(|repo| repo.name.as_str())
                .collect::<Vec<_>>()[1..],
            ["servizio-b"]
        );
        let status = read_group_status(&parent.0.to_string_lossy());
        assert_eq!(status.branch.as_deref(), Some("main"));
        assert_eq!(status.error, None);
        assert!(status.changes >= 1);
        assert!(read_group_status("/percorso/inesistente").error.is_some());
    }
}
