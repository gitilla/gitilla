use crate::repository::{Repository, git, git_command, inspect_repository};
use std::path::{Component, Path};
use std::process::Stdio;

pub fn clone_repository(url: &str, parent: &Path, name: &str) -> Result<Repository, String> {
    let url = url.trim();
    // Only standard transports: Git's ext/custom remote helpers can execute commands.
    let standard_url = ["https://", "http://", "ssh://", "git://", "file://"]
        .iter()
        .any(|prefix| url.starts_with(prefix));
    let local = Path::new(url).is_absolute();
    let scp = !url.contains("://")
        && !url.contains("::")
        && url.split_once(':').is_some_and(|(host, path)| {
            !host.is_empty() && !host.contains('/') && !path.is_empty()
        });
    if url.is_empty()
        || url.starts_with('-')
        || url.contains(['\0', '\r', '\n'])
        || !(standard_url || local || scp)
    {
        return Err(app_error!("clone.error.invalidUrl"));
    }
    let mut components = Path::new(name).components();
    if name.is_empty()
        || name.trim() != name
        || name.contains(['/', '\\', '\0'])
        || !matches!(components.next(), Some(Component::Normal(_)))
        || components.next().is_some()
    {
        return Err(app_error!("clone.error.invalidFolderName"));
    }
    let parent = crate::repository::canonical(parent)
        .map_err(|e| app_error!("clone.error.destinationInaccessible", error = e))?;
    if !parent.is_dir() {
        return Err(app_error!("clone.error.selectDestination"));
    }
    let destination = parent.join(name);
    // Reserve the folder; a failed clone is kept for inspection instead of deleting user data.
    std::fs::create_dir(&destination)
        .map_err(|e| app_error!("clone.error.destinationNotNew", error = e))?;
    let mut command = git_command(&parent);
    command
        .args([
            "-c",
            "protocol.ext.allow=never",
            "clone",
            "--no-recurse-submodules",
            "--",
            url,
        ])
        .arg(&destination)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .stdin(Stdio::null());
    if std::env::var_os("GIT_SSH_COMMAND").is_none()
        && std::env::var_os("GIT_SSH").is_none()
        && !git(&parent, &["config", "--get", "core.sshCommand"])?
            .status
            .success()
    {
        command.env("GIT_SSH_COMMAND", "ssh -oBatchMode=yes");
    }
    let output = crate::credentials::output(&destination, &mut command)
        .map_err(|e| app_error!("clone.error.cloneFailed", error = e))?;
    if !output.status.success() {
        // Git leaves the reserved folder empty: free the name so the retry with credentials can use it.
        if crate::credentials::needs_credentials(&output) {
            let _ = std::fs::remove_dir(&destination);
        }
        let detail = String::from_utf8_lossy(&output.stderr).replace(url, "[URL]");
        return Err(app_error!("clone.error.failed", detail = detail.trim()));
    }
    inspect_repository(&destination)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;
    #[test]
    fn clones_local_repository_and_never_overwrites_existing_destination() {
        let source = Fixture::new("clone-source");
        source.write("file", "contents");
        let head = source.commit("first");
        let parent = Fixture::new("clone-parent");
        let cloned = clone_repository(source.0.to_str().unwrap(), &parent.0, "progetto è").unwrap();
        assert_eq!(cloned.head.as_deref(), Some(head.as_str()));
        assert_eq!(
            std::fs::read_to_string(Path::new(&cloned.path).join("file")).unwrap(),
            "contents"
        );
        assert!(clone_repository(source.0.to_str().unwrap(), &parent.0, "progetto è").is_err());
        for name in ["", "..", "../escape", "/absolute", "dir/file"] {
            assert!(clone_repository(source.0.to_str().unwrap(), &parent.0, name).is_err());
        }
        for url in ["-option", "ext::sh -c true", "custom::url", "https://a\nb"] {
            assert!(clone_repository(url, &parent.0, "invalid").is_err());
        }
        assert!(!parent.0.join("invalid").exists());
        // `/nonexistent-gitilla-source` is not an absolute path on Windows, so the validation
        // rejects it before Git runs and no destination folder is created.
        let missing = if cfg!(windows) {
            "C:\\nonexistent-gitilla-source"
        } else {
            "/nonexistent-gitilla-source"
        };
        assert!(clone_repository(missing, &parent.0, "failed").is_err());
        assert!(parent.0.join("failed").is_dir());
    }
}
