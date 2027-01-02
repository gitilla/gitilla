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

pub(crate) fn local_value(path: &Path, key: &str) -> Result<Option<String>, String> {
    repository_value(path, key, true)
}

pub(crate) fn repository_value(path: &Path, key: &str, local: bool) -> Result<Option<String>, String> {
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

pub(crate) fn set_value(scope: &[&str], key: &str, value: Option<&str>) -> Result<(), String> {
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

/// `key` is a private key file or, with `agent`, the public half of the chosen key, if any.
fn ssh_command(key: Option<&str>, agent: Option<&str>) -> String {
    let program = if agent.is_some() { crate::ssh_agent::program("ssh") } else { "ssh".to_owned() };
    let mut command = program;
    if let Some(path) = key {
        command += &format!(" -i {} -o IdentitiesOnly=yes", crate::ssh_agent::quote(path));
        if let Some(agent) = agent {
            // A shared connection may be open with another key, so as another account.
            command += " -o ControlPath=none";
            // Without a provider macOS's `ssh` skips hardware keys, even if the agent does the signing.
            if agent.starts_with("sk-") {
                command += " -o SecurityKeyProvider=internal";
            }
        }
    }
    command + " -o BatchMode=yes -o ConnectTimeout=30"
}

/// The chosen agent key, empty for any, when the account uses the agents. `key` is the value of
/// `accountSshKey`: earlier versions replace it with a private key file and leave the settings of
/// the agent, and an account can change while they are read. Then the key file is the account.
pub(crate) fn agent_key(path: &Path, key: Option<&str>) -> Result<Option<String>, String> {
    if local_value(path, "gitilla.accountSshAgent")?.as_deref() != Some("true") {
        return Ok(None);
    }
    let agent_key = local_value(path, "gitilla.accountSshAgentKey")?.unwrap_or_default();
    let consistent = key.map_or(agent_key.is_empty(), |file| crate::ssh_agent::is_key_file(Path::new(file), &agent_key));
    Ok(consistent.then_some(agent_key))
}

pub fn prepare_ssh_command(path: &Path, command: &mut Command) -> Result<(), String> {
    let key = local_value(path, "gitilla.accountSshKey")?;
    let agent = agent_key(path, key.as_deref())?;
    if key.is_none() && agent.is_none() {
        return Ok(());
    }
    let mut ssh = ssh_command(key.as_deref(), None);
    if let Some(agent_key) = agent {
        let socket = local_value(path, "gitilla.accountSshAgentSocket")?.unwrap_or_default();
        let connection = crate::ssh_agent::Connection {
            repository: &path.to_string_lossy(),
            key: &agent_key,
            key_file: key.as_deref().unwrap_or_default(),
            socket: &socket,
        };
        // The agent is chosen when Git connects, so never for remotes that do not use SSH.
        ssh = ssh_command(key.as_deref(), Some(&agent_key));
        ssh = crate::ssh_agent::connect_command(&connection, &ssh).unwrap_or_else(|| ssh + &crate::ssh_agent::terminal_option(&socket));
    }
    command.env("GIT_SSH_COMMAND", ssh).env("GIT_SSH_VARIANT", "ssh");
    if local_value(path, "gitilla.accountSshForHttps")?.as_deref() == Some("true") {
        for (ssh, https) in ssh_rewrites(&remote_urls(path)?) {
            crate::credentials::add_config(command, &format!("url.{ssh}.insteadOf"), &https);
        }
    }
    Ok(())
}

/// Saves where the chosen key was found, also for Git outside Gitilla. A failure is not worth
/// stopping a connection: the next one tries again.
#[cfg(unix)]
pub(crate) fn remember_agent(path: &Path, socket: &str) {
    let remember = || -> Result<(), String> {
        let scope = if worktree_config(path)? { "--worktree" } else { "--local" };
        let key = local_value(path, "gitilla.accountSshKey")?;
        let Some(agent_key) = agent_key(path, key.as_deref())? else { return Ok(()) };
        let base = ssh_command(key.as_deref(), Some(&agent_key));
        let option = crate::ssh_agent::terminal_option;
        let before = base.clone() + &option(&local_value(path, "gitilla.accountSshAgentSocket")?.unwrap_or_default());
        git(path, &["config", scope, "gitilla.accountSshAgentSocket", socket])?;
        // Options added by the user at the end stay; a command changed otherwise is left alone.
        if let Some(added) = local_value(path, "core.sshCommand")?.as_deref().and_then(|saved| saved.strip_prefix(&before)) {
            git(path, &["config", scope, "core.sshCommand", &(base + &option(socket) + added)])?;
        }
        Ok(())
    };
    let _ = remember();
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
    let key = local_value(root, "gitilla.accountSshKey")?;
    let agent_key = agent_key(root, key.as_deref())?;
    Ok(RepositoryGitAccount {
        id: local_value(root, "gitilla.accountId")?,
        name: repository_value(root, "user.name", false)?,
        email: repository_value(root, "user.email", false)?,
        ssh_key_path: if agent_key.is_some() { None } else { key },
        ssh_for_https: local_value(root, "gitilla.accountSshForHttps")?.as_deref() == Some("true"),
        ssh_agent: agent_key.is_some(),
        ssh_agent_key: agent_key.filter(|key| !key.is_empty()),
    })
}

fn validate_account(account: &GitAccount) -> Result<(), String> {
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
        return Err(app_error!("identity.error.selectPrivateKey"));
    }
    Ok(())
}

/// `agent_keys` is the folder for the public keys chosen among those of the SSH agent.
fn account_key(account: Option<&GitAccount>, agent_keys: &Path) -> Result<Option<String>, String> {
    Ok(match account {
        Some(account) if account.ssh_agent => (!account.ssh_agent_key.is_empty())
            .then(|| crate::ssh_agent::save_public_key(agent_keys, &account.ssh_agent_key))
            .transpose()?
            .map(|path| path.to_str().map(str::to_owned).ok_or_else(|| app_error!("identity.error.configPathNotUtf8")))
            .transpose()?,
        Some(account) => Some(account.ssh_key_path.clone()).filter(|key| !key.is_empty()),
        None => None,
    })
}

pub fn clone_ssh_command(account: &GitAccount, agent_keys: &Path) -> Result<Option<String>, String> {
    validate_account(account)?;
    let key = account_key(Some(account), agent_keys)?;
    if !account.ssh_agent {
        return Ok(key.as_deref().map(|file| ssh_command(Some(file), None)));
    }
    let ssh = ssh_command(key.as_deref(), Some(&account.ssh_agent_key));
    let connection = crate::ssh_agent::Connection {
        repository: "",
        key: &account.ssh_agent_key,
        key_file: key.as_deref().unwrap_or_default(),
        socket: "",
    };
    Ok(Some(crate::ssh_agent::connect_command(&connection, &ssh).unwrap_or(ssh)))
}

pub fn apply_account(path: &Path, account: Option<&GitAccount>, agent_keys: &Path) -> Result<(), String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    crate::repository::ensure_idle(root)?;
    if let Some(account) = account {
        validate_account(account)?;
    }
    // Best effort: when the key is not there now, the next connection looks for its agent again.
    let socket = account
        .filter(|account| account.ssh_agent && !account.ssh_agent_key.is_empty())
        .and_then(|account| {
            let same = local_value(root, "gitilla.accountSshAgentKey").ok()?.as_deref() == Some(account.ssh_agent_key.as_str());
            let last = local_value(root, "gitilla.accountSshAgentSocket").ok()?.filter(|_| same);
            crate::ssh_agent::find_or_keep(last.as_deref(), &account.ssh_agent_key)
        });
    let key = account_key(account, agent_keys)?;
    edit_config(root, |scope| {
        apply_config(scope, account, key.as_deref(), socket.as_deref())?;
        crate::signing::follow_account(
            scope,
            account.map(|account| account.email.trim()),
            key.as_deref(),
            account.filter(|account| account.ssh_agent).map(|account| account.ssh_agent_key.as_str()),
            socket.as_deref(),
            agent_keys,
        )
    })
}

/// Edits a locked copy of the repository's configuration, so that related options change together
/// or stay untouched. `edit` receives the arguments of `git config` for the copy.
pub(crate) fn edit_config(root: &Path, edit: impl FnOnce(&[&str]) -> Result<(), String>) -> Result<(), String> {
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
    let scope = [
        "--file",
        lock.0
            .to_str()
            .ok_or_else(|| app_error!("identity.error.configPathNotUtf8"))?,
    ];
    edit(&scope)?;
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

fn apply_config(scope: &[&str], account: Option<&GitAccount>, key: Option<&str>, socket: Option<&str>) -> Result<(), String> {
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
            set_value(scope, "gitilla.accountSshAgentSocket", None)?;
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
        Some(ssh_command(key, agent.then_some(account.ssh_agent_key.as_str())) + &crate::ssh_agent::terminal_option(socket.unwrap_or_default()))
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
    set_value(scope, "gitilla.accountSshAgentSocket", socket)?;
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

pub(crate) fn value(scope: &[&str], key: &str) -> Result<Option<String>, String> {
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
        std::env::temp_dir().join("gitilla-test").join(crate::ssh_agent::KEY_FOLDER)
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
        let clone_ssh = clone_ssh_command(&account, &agent_keys()).unwrap().unwrap();
        assert!(command.get_envs().any(|(name, value)| {
            name == "GIT_SSH_COMMAND" && value == Some(std::ffi::OsStr::new(&clone_ssh))
        }));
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
    fn a_key_file_left_with_the_settings_of_the_agent_is_used_as_a_key_file() {
        let f = crate::test_support::Fixture::new("account-agent-mixed");
        // The state after an earlier version applies a key file over an agent account, and what a
        // connection reads while the account changes from a key file to the agent.
        for agent_key in ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB", ""] {
            for file in ["id_test", "id_test.pub"] {
                let private = f.0.join(file).to_str().unwrap().to_owned();
                fs::write(&private, "private test key").unwrap();
                f.run(&["config", "gitilla.accountSshKey", &private]);
                f.run(&["config", "gitilla.accountSshAgent", "true"]);
                f.run(&["config", "gitilla.accountSshAgentKey", agent_key]);
                let mut command = crate::repository::git_command(&f.0);
                prepare_ssh_command(&f.0, &mut command).unwrap();
                let ssh = command.get_envs().find(|(key, _)| *key == "GIT_SSH_COMMAND").unwrap().1.unwrap().to_str().unwrap().to_owned();
                assert_eq!(ssh, format!("ssh -i '{private}' -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=30"));
                let account = repository_account(&f.0).unwrap();
                assert_eq!((account.ssh_key_path.as_deref(), account.ssh_agent, account.ssh_agent_key), (Some(private.as_str()), false, None));
                assert_eq!(fs::read_to_string(&private).unwrap(), "private test key");
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_ssh_agent_replaces_the_key_file_and_switching_back_leaves_nothing_behind() {
        let f = crate::test_support::Fixture::new("account-agent");
        f.run(&["config", "core.sshCommand", "original-ssh"]);
        use crate::ssh_agent::tests::{AGENTS, KEYS, fake_agent};
        use std::time::Duration;
        let public_key = KEYS[0];
        let sockets = tempfile::tempdir().unwrap();
        let [first, second, stopped] = ["first", "second", "stopped"].map(|name| sockets.path().join(name));
        fake_agent(&first, &[public_key], Duration::ZERO);
        fake_agent(&second, &[public_key], Duration::ZERO);
        AGENTS.set(Some(vec![Some(stopped.clone()), Some(first.clone())]));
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
            prepare_ssh_command(&f.0, &mut command)?;
            // Signing a commit in the same command needs the agent of the environment.
            assert!(command.get_envs().all(|(key, _)| key != "SSH_AUTH_SOCK"));
            Ok::<_, String>(command
                .get_envs()
                .find(|(key, _)| *key == "GIT_SSH_COMMAND")
                .and_then(|(_, value)| Some(value?.to_string_lossy().into_owned())))
        };
        apply(&f.0, Some(&account)).unwrap();
        let current = repository_account(&f.0).unwrap();
        assert!(current.ssh_agent && current.ssh_key_path.is_none());
        assert_eq!(current.ssh_agent_key.as_deref(), Some(public_key));
        let file = local_value(&f.0, "gitilla.accountSshKey").unwrap().unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), format!("{public_key}\n"));
        assert!(f.run(&["config", "core.sshCommand"]).contains(first.to_str().unwrap()));
        let saved = f.run(&["config", "core.sshCommand"]);
        assert!(saved.contains(&format!("-i '{file}' -o IdentitiesOnly=yes -o ControlPath=none")), "{saved}");
        // In Gitilla the agent is chosen while connecting: preparing never fails for a missing key.
        AGENTS.set(Some(vec![Some(stopped)]));
        let command = ssh_command().unwrap().unwrap();
        assert!(command.contains(&format!("'{public_key}' '{file}' '{}' ssh -i", first.display())), "{command}");
        // The key moves to another agent: Git outside Gitilla follows it too.
        remember_agent(&f.0, second.to_str().unwrap());
        assert!(f.run(&["config", "core.sshCommand"]).contains(second.to_str().unwrap()));
        assert!(ssh_command().unwrap().unwrap().contains(second.to_str().unwrap()));
        // Options added by the user stay, and a command of their own is left alone.
        let saved = f.run(&["config", "core.sshCommand"]);
        f.run(&["config", "core.sshCommand", &format!("{saved} -v")]);
        remember_agent(&f.0, first.to_str().unwrap());
        let moved = f.run(&["config", "core.sshCommand"]);
        assert!(moved.contains(first.to_str().unwrap()) && !moved.contains(second.to_str().unwrap()) && moved.ends_with(" -v"), "{moved}");
        f.run(&["config", "core.sshCommand", "mine"]);
        remember_agent(&f.0, first.to_str().unwrap());
        assert_eq!(f.run(&["config", "core.sshCommand"]), "mine");
        // A locked agent offers no keys: applying the account again still names it.
        let locked = sockets.path().join("locked");
        fake_agent(&locked, &[], Duration::ZERO);
        remember_agent(&f.0, locked.to_str().unwrap());
        AGENTS.set(Some(vec![Some(locked.clone())]));
        apply(&f.0, Some(&account)).unwrap();
        assert!(f.run(&["config", "core.sshCommand"]).contains(locked.to_str().unwrap()));
        AGENTS.set(Some(vec![Some(second.clone())]));
        apply(&f.0, Some(&account)).unwrap();
        assert!(f.run(&["config", "core.sshCommand"]).contains(second.to_str().unwrap()));
        AGENTS.set(Some(vec![Some(sockets.path().join("stopped"))]));
        // Without the key the account can still be applied.
        apply(&f.0, Some(&account)).unwrap();
        assert!(!f.run(&["config", "core.sshCommand"]).contains("IdentityAgent"));

        // Without a chosen key, ssh offers every key of the agent.
        account.ssh_agent_key.clear();
        apply(&f.0, Some(&account)).unwrap();
        assert!(!ssh_command().unwrap().unwrap().contains("IdentitiesOnly"));
        assert!(repository_account(&f.0).unwrap().ssh_agent_key.is_none());
        assert!(!f.run(&["config", "core.sshCommand"]).contains("IdentityAgent"));

        account.ssh_agent_key = "ssh-ed25519 AAAA\n-oProxyCommand=x".into();
        assert!(apply(&f.0, Some(&account)).is_err());

        apply(&f.0, None).unwrap();
        assert!(ssh_command().unwrap().is_none());
        assert!(local_value(&f.0, "gitilla.accountSshAgentSocket").unwrap().is_none());
        assert!(!repository_account(&f.0).unwrap().ssh_agent);
        assert_eq!(f.run(&["config", "core.sshCommand"]), "original-ssh");
    }
}
