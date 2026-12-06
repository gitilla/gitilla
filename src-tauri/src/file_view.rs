use crate::repository::{git_command, inspect_repository};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Component, Path},
    process::Stdio,
};

const MAX_FILE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub content: Option<String>,
    pub data_url: Option<String>,
    pub binary: bool,
    pub too_large: bool,
    pub image: bool,
}

fn image_mime(path: &str) -> Option<&'static str> {
    match Path::new(path)
        .extension()?
        .to_str()?
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn bounded_git_blob(root: &Path, revision: &str) -> Result<(Vec<u8>, bool), String> {
    let mut command = git_command(root);
    command
        .args(["show", "--no-ext-diff", "--no-textconv", revision])
        .env("GIT_LITERAL_PATHSPECS", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let mut bytes = Vec::new();
    let read = child
        .stdout
        .take()
        .ok_or_else(|| app_error!("fileHistory.error.outputUnavailable"))?
        .take((MAX_FILE_BYTES + 1) as u64)
        .read_to_end(&mut bytes);
    let too_large = bytes.len() > MAX_FILE_BYTES;
    if too_large || read.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|error| error.to_string())?;
    read.map_err(|error| error.to_string())?;
    if !too_large && !status.success() {
        return Err(app_error!("fileView.error.contentUnavailableAtRef"));
    }
    if too_large {
        bytes.clear();
    }
    Ok((bytes, too_large))
}

fn worktree_file_path(root: &Path, file_path: &str) -> Result<std::path::PathBuf, String> {
    let components: Vec<_> = Path::new(file_path).components().collect();
    let mut current = root.to_path_buf();
    for component in components.iter().take(components.len().saturating_sub(1)) {
        current.push(component.as_os_str());
        let metadata = fs::symlink_metadata(&current).map_err(|error| error.to_string())?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(app_error!("fileView.error.unsafePath"));
        }
    }
    current.push(
        components
            .last()
            .ok_or_else(|| app_error!("files.error.invalidPath"))?
            .as_os_str(),
    );
    Ok(current)
}

pub fn read_file_content(
    path: &Path,
    file_path: &str,
    group: Option<&str>,
    commit_id: Option<&str>,
) -> Result<FileContent, String> {
    if file_path.is_empty()
        || Path::new(file_path)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(app_error!("files.error.invalidPath"));
    }
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let image = image_mime(file_path);
    let (bytes, too_large) = if let Some(commit) = commit_id {
        if !matches!(commit.len(), 40 | 64) || !commit.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(app_error!("commitDetails.error.invalidSha"));
        }
        bounded_git_blob(root, &format!("{commit}:{file_path}"))?
    } else if group == Some("staged") {
        match bounded_git_blob(root, &format!(":0:{file_path}")) {
            Ok(content) => content,
            Err(_) => bounded_git_blob(root, &format!("HEAD:{file_path}"))?,
        }
    } else {
        let absolute = worktree_file_path(root, file_path)?;
        let metadata = fs::symlink_metadata(&absolute)
            .map_err(|error| app_error!("filePreview.error.inaccessible", error = error))?;
        if metadata.file_type().is_symlink() {
            (
                fs::read_link(absolute)
                    .map_err(|error| error.to_string())?
                    .to_string_lossy()
                    .as_bytes()
                    .to_vec(),
                false,
            )
        } else if metadata.is_file() {
            let file = fs::File::open(absolute).map_err(|error| error.to_string())?;
            let mut bytes = Vec::new();
            file.take((MAX_FILE_BYTES + 1) as u64)
                .read_to_end(&mut bytes)
                .map_err(|error| error.to_string())?;
            let too_large = bytes.len() > MAX_FILE_BYTES;
            if too_large {
                bytes.clear();
            }
            (bytes, too_large)
        } else {
            return Err(app_error!("filePreview.error.unsupportedType"));
        }
    };
    if too_large {
        return Ok(FileContent {
            content: None,
            data_url: None,
            binary: false,
            too_large: true,
            image: image.is_some(),
        });
    }
    let binary = bytes.contains(&0) || std::str::from_utf8(&bytes).is_err();
    if !binary && bytes.iter().filter(|byte| **byte == b'\n').count() > 10_000 {
        return Ok(FileContent {
            content: None,
            data_url: None,
            binary: false,
            too_large: true,
            image: image.is_some(),
        });
    }
    let data_url = if image.is_some() && bytes.len() <= 2 * 1024 * 1024 {
        Some(format!(
            "data:{};base64,{}",
            image.unwrap(),
            STANDARD.encode(&bytes)
        ))
    } else {
        None
    };
    Ok(FileContent {
        content: (!binary).then(|| String::from_utf8(bytes.clone()).unwrap_or_default()),
        data_url,
        binary,
        too_large: false,
        image: image.is_some(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;
    use std::fs;

    #[test]
    fn reads_working_staged_and_historical_file_versions_and_limits_binary_previews() {
        let fixture = Fixture::new("file-view");
        fixture.write("page.html", "<h1>old</h1>\n");
        let old = fixture.commit("old");
        fixture.write("page.html", "<h1>new</h1>\n");
        let current = read_file_content(&fixture.0, "page.html", Some("unstaged"), None).unwrap();
        assert_eq!(current.content.as_deref(), Some("<h1>new</h1>\n"));
        assert_eq!(
            read_file_content(&fixture.0, "page.html", None, Some(&old))
                .unwrap()
                .content
                .as_deref(),
            Some("<h1>old</h1>\n")
        );
        fixture.run(&["add", "page.html"]);
        assert_eq!(
            read_file_content(&fixture.0, "page.html", Some("staged"), None)
                .unwrap()
                .content
                .as_deref(),
            Some("<h1>new</h1>\n")
        );
        fs::write(fixture.0.join("image.png"), [0, 1, 2]).unwrap();
        let image = read_file_content(&fixture.0, "image.png", Some("unstaged"), None).unwrap();
        assert!(image.binary && image.image);
        assert!(
            image
                .data_url
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        assert!(read_file_content(&fixture.0, "../outside", Some("unstaged"), None).is_err());
        fs::remove_dir_all(&fixture.0).unwrap();
    }
}
