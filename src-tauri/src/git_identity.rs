use crate::repository::{git, inspect_repository};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitAccount {
    pub id: String,
    pub name: String,
    pub email: String,
    pub ssh_key_path: String,
    /// Reach the HTTPS remotes of the repository over SSH too, with the same key.
    #[serde(default)]
    pub ssh_for_https: bool,
    /// Sign in with the keys of the local SSH agent instead of `ssh_key_path`.
    #[serde(default)]
    pub ssh_agent: bool,
    /// Public key to use among those of the agent; empty to let `ssh` try them all.
    #[serde(default)]
    pub ssh_agent_key: String,
}

#[derive(Deserialize, Serialize)]
struct RepositoryIdentity {
    name: Option<String>,
    email: Option<String>,
    ssh_command: Option<String>,
}

fn local_value(path: &Path, key: &str) -> Result<Option<String>, String> {
    repository_value(path, key, true)
}

fn repository_value(path: &Path, key: &str, local: bool) -> Result<Option<String>, String> {
    // Same file apply_account writes: config.worktree only with the extension, as Git
    // rejects --worktree when linked worktrees exist without it.
    let scope = if !local {
        None
    } else if worktree_config(path)? {
        Some("--worktree")
    } else {
        Some("--local")
    };
    let mut args = vec!["config"];
    args.extend(scope);
    args.extend(["--get", key]);
    let output = git(path, &args)?;
    match output.status.code() {
        Some(0) => String::from_utf8(output.stdout)
            .map(|value| Some(value.trim_end_matches('\n').to_owned()))
            .map_err(|_| app_error!("identity.error.configNotUtf8")),
        Some(1) => Ok(None),
        _ => Err(app_error!("identity.error.configReadFailed", error = String::from_utf8_lossy(&output.stderr).trim())),
    }
}

fn set_value(scope: &[&str], key: &str, value: Option<&str>) -> Result<(), String> {
    let mut args = vec!["config"];
    args.extend_from_slice(scope);
    match value {
        Some(value) => args.extend(["--replace-all", key, value]),
        None => args.extend(["--unset-all", key]),
    }
    let output = config(&args)?;
    if output.status.success() || (value.is_none() && output.status.code() == Some(5)) {
        Ok(())
    } else {
        Err(app_error!("identity.error.configSaveFailed", error = String::from_utf8_lossy(&output.stderr).trim()))
    }
}

/// With the agent, `key` is the public half of the one to use, if any was chosen.
fn ssh_command(key: Option<&str>, agent: bool) -> String {
    let program = if agent { crate::ssh_agent::program("ssh") } else { "ssh".to_owned() };
    let identity = key.map_or_else(String::new, |path| {
        format!(" -i '{}' -o IdentitiesOnly=yes", path.replace('\'', "'\\''"))
    });
    format!("{program}{identity} -o BatchMode=yes -o ConnectTimeout=30")
}

pub fn prepare_ssh_command(path: &Path, command: &mut Command) -> Result<(), String> {
    let key = local_value(path, "gitilla.accountSshKey")?;
    let agent = local_value(path, "gitilla.accountSshAgent")?.as_deref() == Some("true");
    if key.is_some() || agent {
        command
            .env("GIT_SSH_COMMAND", ssh_command(key.as_deref(), agent))
            .env("GIT_SSH_VARIANT", "ssh");
        if agent {
            crate::ssh_agent::use_agent(command);
        }
        if local_value(path, "gitilla.accountSshForHttps")?.as_deref() == Some("true") {
            for (ssh, https) in ssh_rewrites(&remote_urls(path)?) {
                crate::credentials::add_config(command, &format!("url.{ssh}.insteadOf"), &https);
            }
        }
    }
    Ok(())
}

fn remote_urls(path: &Path) -> Result<Vec<String>, String> {
    let output = git(path, &["config", "--get-regexp", r"^remote\..*\.(url|pushurl)$"])?;
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| Some(line.split_once(' ')?.1.to_owned()))
        .collect())
}

/// `(git@host:, https://host/)` for each HTTPS remote host, so Git reaches it over SSH with
/// the account's key. Hosts with an explicit port are left alone: their SSH port is unknown.
fn ssh_rewrites(urls: &[String]) -> Vec<(String, String)> {
    let mut rewrites: Vec<(String, String)> = Vec::new();
    for url in urls {
        let Some(rest) = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")) else { continue };
        let authority = rest.split('/').next().unwrap_or_default();
        let host = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
        if host.is_empty() || host.contains(':') {
            continue;
        }
        let prefix = format!("{}{authority}/", &url[..url.len() - rest.len()]);
        let rewrite = (format!("git@{host}:"), prefix);
        if !rewrites.contains(&rewrite) {
            rewrites.push(rewrite);
        }
    }
    rewrites
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryGitAccount {
    pub id: Option<String>,
    pub name: Option<String>,
    pub email: Option<String>,
    pub ssh_key_path: Option<String>,
    pub ssh_for_https: bool,
    pub ssh_agent: bool,
    pub ssh_agent_key: Option<String>,
}

pub fn repository_account(path: &Path) -> Result<RepositoryGitAccount, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let ssh_agent = local_value(root, "gitilla.accountSshAgent")?.as_deref() == Some("true");
    Ok(RepositoryGitAccount {
        id: local_value(root, "gitilla.accountId")?,
        name: repository_value(root, "user.name", false)?,
        email: repository_value(root, "user.email", false)?,
        ssh_key_path: if ssh_agent { None } else { local_value(root, "gitilla.accountSshKey")? },
        ssh_for_https: local_value(root, "gitilla.accountSshForHttps")?.as_deref() == Some("true"),
        ssh_agent,
        ssh_agent_key: local_value(root, "gitilla.accountSshAgentKey")?,
    })
}

/// `agent_keys` is the folder for the public keys chosen among those of the SSH agent.
pub fn apply_account(path: &Path, account: Option<&GitAccount>, agent_keys: &Path) -> Result<(), String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    crate::repository::ensure_idle(root)?;
    if let Some(account) = account {
        if account.id.is_empty()
            || [account.name.as_str(), account.email.as_str()]
                .iter()
                .any(|value| {
                    value.trim().is_empty() || value.contains(['\n', '\r', '\0', '<', '>'])
                })
        {
            return Err(app_error!("identity.error.invalidNameEmail"));
        }
        let key = account.ssh_key_path.as_str();
        if account.ssh_agent {
            if !account.ssh_agent_key.is_empty() && !crate::ssh_agent::is_public_key(&account.ssh_agent_key) {
                return Err(app_error!("identity.error.agentKeyInvalid"));
            }
        } else if !key.is_empty()
            && (!Path::new(key).is_absolute()
                || !Path::new(key).is_file()
                || key.ends_with(".pub")
                || key.contains(['\n', '\r', '\0']))
        {
            return Err(
                app_error!("identity.error.selectPrivateKey"),
            );
        }
    }
    let filename = if worktree_config(root)? {
        "config.worktree"
    } else {
        "config"
    };
    let location = git(
        root,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            filename,
        ],
    )?;
    if !location.status.success() {
        return Err(app_error!("identity.error.repositoryConfigNotFound"));
    }
    let location = String::from_utf8(location.stdout)
        .map_err(|_| app_error!("identity.error.configPathNotUtf8"))?;
    let location = PathBuf::from(location.trim_end_matches('\n'));
    let location = match crate::repository::canonical(&location) {
        Ok(path) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => location,
        Err(error) => return Err(error.to_string()),
    };
    let mut lock_path = location.as_os_str().to_os_string();
    lock_path.push(".lock");
    let lock_path = PathBuf::from(lock_path);
    let file = fs::OpenOptions::new().write(true).create_new(true).open(&lock_path)
        .map_err(|error| app_error!("identity.error.configLocked", error = error))?;
    let lock = ConfigLock(lock_path);
    drop(file);
    match fs::read(&location) {
        Ok(bytes) => {
            fs::write(&lock.0, bytes).map_err(|error| error.to_string())?;
            fs::set_permissions(
                &lock.0,
                fs::metadata(&location)
                    .map_err(|error| error.to_string())?
                    .permissions(),
            )
            .map_err(|error| error.to_string())?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.to_string()),
    }
    // Edit a locked copy so name, email and key change together, or stay untouched.
    let scope = [
        "--file",
        lock.0
            .to_str()
            .ok_or_else(|| app_error!("identity.error.configPathNotUtf8"))?,
    ];
    let key = match account {
        Some(account) if account.ssh_agent => (!account.ssh_agent_key.is_empty())
            .then(|| crate::ssh_agent::save_public_key(agent_keys, &account.ssh_agent_key))
            .transpose()?
            .map(|path| path.to_str().map(str::to_owned).ok_or_else(|| app_error!("identity.error.configPathNotUtf8")))
            .transpose()?,
        Some(account) => Some(account.ssh_key_path.clone()).filter(|key| !key.is_empty()),
        None => None,
    };
    apply_config(&scope, account, key.as_deref())?;
    fs::rename(&lock.0, &location).map_err(|error| error.to_string())
}

fn worktree_config(path: &Path) -> Result<bool, String> {
    let extension = git(
        path,
        &[
            "config",
            "--local",
            "--bool",
            "--get",
            "extensions.worktreeConfig",
        ],
    )?;
    if !extension.status.success() && extension.status.code() != Some(1) {
        return Err(app_error!("identity.error.worktreeConfigUnreadable"));
    }
    Ok(extension.stdout.starts_with(b"true"))
}

struct ConfigLock(PathBuf);
impl Drop for ConfigLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn apply_config(scope: &[&str], account: Option<&GitAccount>, key: Option<&str>) -> Result<(), String> {
    // Keep the original local settings so returning to Git's configuration is reversible.
    let original = value(scope, "gitilla.accountOriginal")?
        .map(|value| serde_json::from_str::<RepositoryIdentity>(&value))
        .transpose()
        .map_err(|_| app_error!("identity.error.originalConfigInvalid"))?;
    let Some(account) = account else {
        if let Some(original) = original {
            set_value(scope, "user.name", original.name.as_deref())?;
            set_value(scope, "user.email", original.email.as_deref())?;
            set_value(scope, "core.sshCommand", original.ssh_command.as_deref())?;
            set_value(scope, "gitilla.accountSshKey", None)?;
            set_value(scope, "gitilla.accountSshForHttps", None)?;
            set_value(scope, "gitilla.accountSshAgent", None)?;
            set_value(scope, "gitilla.accountSshAgentKey", None)?;
            set_value(scope, "gitilla.accountId", None)?;
            set_value(scope, "gitilla.accountOriginal", None)?;
        }
        return Ok(());
    };
    let agent = account.ssh_agent;
    let original = match original {
        Some(original) => original,
        None => {
            let original = RepositoryIdentity {
                name: value(scope, "user.name")?,
                email: value(scope, "user.email")?,
                ssh_command: value(scope, "core.sshCommand")?,
            };
            let saved = serde_json::to_string(&original).map_err(|error| error.to_string())?;
            set_value(scope, "gitilla.accountOriginal", Some(&saved))?;
            original
        }
    };
    set_value(scope, "user.name", Some(account.name.trim()))?;
    set_value(scope, "user.email", Some(account.email.trim()))?;
    let ssh = if key.is_some() || agent {
        Some(ssh_command(key, agent))
    } else {
        original.ssh_command
    };
    set_value(scope, "core.sshCommand", ssh.as_deref())?;
    set_value(scope, "gitilla.accountSshKey", key)?;
    set_value(scope, "gitilla.accountSshAgent", agent.then_some("true"))?;
    set_value(
        scope,
        "gitilla.accountSshAgentKey",
        (agent && key.is_some()).then_some(account.ssh_agent_key.as_str()),
    )?;
    set_value(
        scope,
        "gitilla.accountSshForHttps",
        ((key.is_some() || agent) && account.ssh_for_https).then_some("true"),
    )?;
    set_value(scope, "gitilla.accountId", Some(&account.id))
}

fn config(args: &[&str]) -> Result<std::process::Output, String> {
    let mut command = Command::new("git");
    crate::repository::hide_console_window(&mut command);
    command
        .args(args)
        .output()
        .map_err(|error| app_error!("stash.error.gitRunFailed", error = error))
}

fn value(scope: &[&str], key: &str) -> Result<Option<String>, String> {
    let mut args = vec!["config"];
    args.extend_from_slice(scope);
    args.extend(["--get", key]);
    let output = config(&args)?;
    match output.status.code() {
        Some(0) => Ok(Some(
            String::from_utf8_lossy(&output.stdout)
                .trim_end_matches(['\r', '\n'])
                .to_owned(),
        )),
        Some(1) => Ok(None),
        _ => Err(app_error!("identity.error.keyReadFailed", key = key, error = String::from_utf8_lossy(&output.stderr).trim())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent_keys() -> PathBuf {
        std::env::temp_dir().join("gitilla-test-agent-keys")
    }

    fn apply(path: &Path, account: Option<&GitAccount>) -> Result<(), String> {
        apply_account(path, account, &agent_keys())
    }

    #[test]
    fn https_remotes_are_rewritten_to_ssh_per_host() {
        let urls = [
            "https://gitlab.example.org/team/app.git",
            "https://angelo@gitlab.example.org/team/other.git",
            "https://gitlab.example.org/team/third.git",
            "https://gitea.example.org:3000/repo.git",
            "git@github.com:me/repo.git",
        ]
        .map(str::to_owned);
        assert_eq!(
            ssh_rewrites(&urls),
            [
                ("git@gitlab.example.org:".to_owned(), "https://gitlab.example.org/".to_owned()),
                ("git@gitlab.example.org:".to_owned(), "https://angelo@gitlab.example.org/".to_owned()),
            ]
        );
    }
    use std::fs;

    #[test]
    fn accounts_are_local_and_switching_or_resetting_preserves_original_settings() {
        let personal = crate::test_support::Fixture::new("personal-account");
        let work = crate::test_support::Fixture::new("work-account");
        personal.run(&["config", "core.sshCommand", "original-ssh"]);
        personal.write("private-key", "dummy test key");
        let account = GitAccount {
            id: "personal".into(),
            name: "Angelo".into(),
            email: "personal@example.invalid".into(),
            ssh_key_path: personal.0.join("private-key").to_str().unwrap().into(),
            ssh_for_https: false,
            ..Default::default()
        };
        apply(&personal.0, Some(&account)).unwrap();
        assert_eq!(
            repository_account(&personal.0).unwrap().id.as_deref(),
            Some("personal")
        );
        assert_eq!(
            personal.run(&["config", "user.email"]),
            "personal@example.invalid"
        );
        assert_eq!(work.run(&["config", "user.email"]), "test@example.invalid");
        personal.write("file", "content");
        personal.run(&["add", "file"]);
        crate::commit::create_commit(&personal.0, "Profile commit", "", false).unwrap();
        assert_eq!(
            personal.run(&["log", "-1", "--format=%an <%ae>|%cn <%ce>"]),
            "Angelo <personal@example.invalid>|Angelo <personal@example.invalid>"
        );
        let corporate = GitAccount {
            id: "work".into(),
            name: "Company".into(),
            email: "work@example.invalid".into(),
            ssh_key_path: String::new(),
            ssh_for_https: false,
            ..Default::default()
        };
        apply(&personal.0, Some(&corporate)).unwrap();
        assert_eq!(personal.run(&["config", "core.sshCommand"]), "original-ssh");
        assert!(
            local_value(&personal.0, "gitilla.accountSshKey")
                .unwrap()
                .is_none()
        );
        apply(&personal.0, None).unwrap();
        assert_eq!(personal.run(&["config", "user.name"]), "Gitilla Test");
        assert_eq!(
            personal.run(&["config", "user.email"]),
            "test@example.invalid"
        );
        assert_eq!(personal.run(&["config", "core.sshCommand"]), "original-ssh");
        assert!(repository_account(&personal.0).unwrap().id.is_none());
        assert_eq!(personal.run(&["config", "core.hooksPath"]), ".git/hooks");
    }

    #[test]
    fn missing_keys_are_rejected_before_writes_and_reset_removes_only_app_overrides() {
        let f = crate::test_support::Fixture::new("account-validation");
        let mut account = GitAccount {
            id: "account".into(),
            name: "Name".into(),
            email: "email@example.invalid".into(),
            ssh_key_path: f.0.join("missing-key").to_str().unwrap().into(),
            ssh_for_https: false,
            ..Default::default()
        };
        assert!(apply(&f.0, Some(&account)).is_err());
        assert!(
            local_value(&f.0, "gitilla.accountOriginal")
                .unwrap()
                .is_none()
        );
        assert_eq!(f.run(&["config", "user.email"]), "test@example.invalid");
        f.run(&["config", "--unset", "user.name"]);
        f.run(&["config", "--unset", "user.email"]);
        account.ssh_key_path.clear();
        apply(&f.0, Some(&account)).unwrap();
        apply(&f.0, None).unwrap();
        for key in [
            "user.name",
            "user.email",
            "core.sshCommand",
            "gitilla.accountOriginal",
        ] {
            assert!(local_value(&f.0, key).unwrap().is_none());
        }
    }

    #[test]
    fn locked_or_invalid_configuration_never_partially_changes_the_identity() {
        let f = crate::test_support::Fixture::new("account-lock");
        let account = GitAccount {
            id: "account".into(),
            name: "Name".into(),
            email: "email@example.invalid".into(),
            ssh_key_path: String::new(),
            ssh_for_https: false,
            ..Default::default()
        };
        f.write(".git/config.lock", "another operation");
        let before = fs::read(f.0.join(".git/config")).unwrap();
        assert!(apply(&f.0, Some(&account)).is_err());
        assert_eq!(fs::read(f.0.join(".git/config")).unwrap(), before);
        fs::remove_file(f.0.join(".git/config.lock")).unwrap();
        f.run(&["config", "gitilla.accountOriginal", "invalid JSON"]);
        let before = fs::read(f.0.join(".git/config")).unwrap();
        assert!(apply(&f.0, Some(&account)).is_err());
        assert_eq!(fs::read(f.0.join(".git/config")).unwrap(), before);
        assert!(!f.0.join(".git/config.lock").exists());
    }

    #[test]
    fn linked_worktrees_without_worktree_config_read_the_shared_configuration() {
        let f = crate::test_support::Fixture::new("account-shared-worktree");
        f.commit("base");
        let linked = f.0.join("linked");
        f.run(&["worktree", "add", "-b", "linked", linked.to_str().unwrap()]);
        f.run(&["config", "gitilla.accountId", "work"]);
        assert_eq!(repository_account(&f.0).unwrap().id.as_deref(), Some("work"));
        assert_eq!(repository_account(&linked).unwrap().id.as_deref(), Some("work"));
        let mut command = Command::new("true");
        prepare_ssh_command(&linked, &mut command).unwrap();
    }

    #[test]
    fn worktree_configuration_keeps_linked_worktree_accounts_independent() {
        let f = crate::test_support::Fixture::new("account-worktree");
        f.commit("base");
        f.run(&["config", "extensions.worktreeConfig", "true"]);
        let linked = f.0.join("linked");
        f.run(&["worktree", "add", "-b", "linked", linked.to_str().unwrap()]);
        let account = GitAccount {
            id: "work".into(),
            name: "Work".into(),
            email: "work@example.invalid".into(),
            ssh_key_path: String::new(),
            ssh_for_https: false,
            ..Default::default()
        };
        apply(&linked, Some(&account)).unwrap();
        assert_eq!(
            crate::repository::git(&linked, &["config", "--get", "user.email"])
                .unwrap()
                .stdout,
            b"work@example.invalid\n"
        );
        assert_eq!(
            f.run(&["config", "--get", "user.email"]),
            "test@example.invalid"
        );
        assert_eq!(
            repository_account(&linked).unwrap().id.as_deref(),
            Some("work")
        );
        assert!(repository_account(&f.0).unwrap().id.is_none());
        apply(&linked, None).unwrap();
        assert!(local_value(&linked, "user.email").unwrap().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn selected_ssh_key_is_passed_literally_and_overrides_inherited_ssh_command() {
        use std::os::unix::fs::PermissionsExt;
        let f = crate::test_support::Fixture::new("account-ssh");
        let key = f.0.join("key ' $(touch injected)");
        fs::write(&key, "dummy test key").unwrap();
        let recorder = f.0.join("ssh");
        fs::write(
            &recorder,
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$GITILLA_SSH_ARGS\"\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(&recorder, fs::Permissions::from_mode(0o755)).unwrap();
        let account = GitAccount {
            id: "ssh".into(),
            name: "Name".into(),
            email: "email@example.invalid".into(),
            ssh_key_path: key.to_str().unwrap().into(),
            ssh_for_https: false,
            ..Default::default()
        };
        apply(&f.0, Some(&account)).unwrap();
        let captured = f.0.join("arguments");
        let mut command = crate::repository::git_command(&f.0);
        command
            .args(["ls-remote", "ssh://git@example.invalid/repository"])
            .env(
                "PATH",
                format!(
                    "{}:{}",
                    f.0.display(),
                    std::env::var("PATH").unwrap_or_default()
                ),
            )
            .env("GITILLA_SSH_ARGS", &captured)
            .env("GIT_SSH_COMMAND", "must-not-run");
        prepare_ssh_command(&f.0, &mut command).unwrap();
        assert!(!command.output().unwrap().status.success());
        let args = fs::read_to_string(captured).unwrap();
        assert_eq!(args.lines().nth(1), key.to_str());
        assert!(!f.0.join("injected").exists());
    }

    #[cfg(unix)]
    #[test]
    fn https_remotes_go_over_ssh_when_the_account_asks_for_it() {
        use std::os::unix::fs::PermissionsExt;
        let f = crate::test_support::Fixture::new("account-ssh-https");
        let key = f.0.join("key");
        fs::write(&key, "dummy test key").unwrap();
        let recorder = f.0.join("ssh");
        fs::write(&recorder, "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$GITILLA_SSH_ARGS\"\nexit 1\n").unwrap();
        fs::set_permissions(&recorder, fs::Permissions::from_mode(0o755)).unwrap();
        f.run(&["remote", "add", "origin", "https://example.invalid/team/repository.git"]);
        let mut account = GitAccount {
            id: "ssh".into(),
            name: "Name".into(),
            email: "email@example.invalid".into(),
            ssh_key_path: key.to_str().unwrap().into(),
            ssh_for_https: true,
            ..Default::default()
        };
        let run = |account: &GitAccount| {
            apply(&f.0, Some(account)).unwrap();
            let captured = f.0.join("arguments");
            let _ = fs::remove_file(&captured);
            let mut command = crate::repository::git_command(&f.0);
            command
                .args(["ls-remote", "origin"])
                .env("PATH", format!("{}:{}", f.0.display(), std::env::var("PATH").unwrap_or_default()))
                .env("GITILLA_SSH_ARGS", &captured)
                .env("GIT_TERMINAL_PROMPT", "0");
            prepare_ssh_command(&f.0, &mut command).unwrap();
            let _ = command.output().unwrap();
            fs::read_to_string(captured).ok()
        };
        let args = run(&account).expect("ssh runs for the HTTPS remote");
        assert!(args.lines().any(|line| line == "git@example.invalid"), "{args}");
        assert!(args.contains("team/repository.git"), "{args}");
        assert!(repository_account(&f.0).unwrap().ssh_for_https);
        account.ssh_for_https = false;
        assert_eq!(run(&account), None);
        assert!(!repository_account(&f.0).unwrap().ssh_for_https);
    }

    #[test]
    fn the_ssh_agent_replaces_the_key_file_and_switching_back_leaves_nothing_behind() {
        let f = crate::test_support::Fixture::new("account-agent");
        f.run(&["config", "core.sshCommand", "original-ssh"]);
        let public_key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGitillaTest";
        let mut account = GitAccount {
            id: "agent".into(),
            name: "Name".into(),
            email: "email@example.invalid".into(),
            // Ignored while the agent is on, even if it no longer exists.
            ssh_key_path: "/missing/key".into(),
            ssh_agent: true,
            ssh_agent_key: public_key.into(),
            ..Default::default()
        };
        let ssh_command = || {
            let mut command = crate::repository::git_command(&f.0);
            prepare_ssh_command(&f.0, &mut command).unwrap();
            command
                .get_envs()
                .find(|(key, _)| *key == "GIT_SSH_COMMAND")
                .and_then(|(_, value)| Some(value?.to_string_lossy().into_owned()))
        };
        apply(&f.0, Some(&account)).unwrap();
        let current = repository_account(&f.0).unwrap();
        assert!(current.ssh_agent && current.ssh_key_path.is_none());
        assert_eq!(current.ssh_agent_key.as_deref(), Some(public_key));
        let file = local_value(&f.0, "gitilla.accountSshKey").unwrap().unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), format!("{public_key}\n"));
        let command = ssh_command().unwrap();
        assert!(command.contains(&format!("-i '{file}' -o IdentitiesOnly=yes")), "{command}");
        assert_eq!(f.run(&["config", "core.sshCommand"]), command);

        // Without a chosen key, ssh offers every key of the agent.
        account.ssh_agent_key.clear();
        apply(&f.0, Some(&account)).unwrap();
        assert!(!ssh_command().unwrap().contains("IdentitiesOnly"));
        assert!(repository_account(&f.0).unwrap().ssh_agent_key.is_none());

        account.ssh_agent_key = "ssh-ed25519 AAAA\n-oProxyCommand=x".into();
        assert!(apply(&f.0, Some(&account)).is_err());

        apply(&f.0, None).unwrap();
        assert!(ssh_command().is_none());
        assert!(!repository_account(&f.0).unwrap().ssh_agent);
        assert_eq!(f.run(&["config", "core.sshCommand"]), "original-ssh");
    }
}
