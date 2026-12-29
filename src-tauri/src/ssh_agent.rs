//! Keys held by the SSH agent running on this computer (ssh-agent, 1Password…). Private keys
//! never leave the agent: Gitilla only handles the public half, to tell `ssh` which one to use.
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentKey {
    /// `type base64`, without the comment.
    pub public_key: String,
    pub name: String,
}

/// OpenSSH program to run. On Windows the agent answers on a named pipe that only Microsoft's
/// OpenSSH uses, not the `ssh` bundled with Git.
pub(crate) fn program(name: &str) -> String {
    let microsoft = format!("C:/Windows/System32/OpenSSH/{name}.exe");
    if cfg!(windows) && Path::new(&microsoft).is_file() {
        microsoft
    } else {
        name.to_owned()
    }
}

/// 1Password's agent, when it is running. An app opened from the Finder or a launcher does not
/// inherit the `SSH_AUTH_SOCK` exported by the shell, so its fixed location is tried as well.
#[cfg(unix)]
fn one_password_socket() -> Option<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME")?);
    let socket = home.join(if cfg!(target_os = "macos") {
        "Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"
    } else {
        ".1password/agent.sock"
    });
    std::os::unix::net::UnixStream::connect(&socket).ok()?;
    Some(socket)
}

#[cfg(not(unix))]
fn one_password_socket() -> Option<PathBuf> {
    None
}

/// Points a command at the agent. `IdentityAgent` in the user's SSH configuration still wins,
/// because `ssh` prefers it to `SSH_AUTH_SOCK`.
pub(crate) fn use_agent(command: &mut Command) {
    if let Some(socket) = one_password_socket() {
        command.env("SSH_AUTH_SOCK", socket);
    }
}

/// Socket set with `IdentityAgent` in the SSH configuration, which `ssh-add` does not read.
fn configured_socket() -> Option<String> {
    let mut command = Command::new(program("ssh"));
    crate::repository::hide_console_window(&mut command);
    let output = command.args(["-G", "github.com"]).output().ok()?;
    parse_identity_agent(&String::from_utf8_lossy(&output.stdout))
}

fn parse_identity_agent(config: &str) -> Option<String> {
    let value = config.lines().find_map(|line| line.strip_prefix("identityagent "))?.trim();
    match value {
        "" | "none" | "SSH_AUTH_SOCK" => None,
        value => match value.strip_prefix('$') {
            Some(variable) => std::env::var(variable.trim_matches(['{', '}'])).ok(),
            None => Some(value.to_owned()),
        },
    }
}

pub fn keys() -> Result<Vec<AgentKey>, String> {
    let mut command = Command::new(program("ssh-add"));
    crate::repository::hide_console_window(&mut command);
    command.arg("-L");
    match configured_socket() {
        Some(socket) => {
            command.env("SSH_AUTH_SOCK", socket);
        }
        None => use_agent(&mut command),
    }
    let output = command
        .output()
        .map_err(|error| app_error!("identity.error.agentUnavailable", error = error))?;
    match output.status.code() {
        Some(0) => Ok(parse_keys(&String::from_utf8_lossy(&output.stdout))),
        // The agent answered, but it holds no keys.
        Some(1) => Ok(Vec::new()),
        _ => Err(app_error!("identity.error.agentUnavailable", error = String::from_utf8_lossy(&output.stderr).trim())),
    }
}

fn parse_keys(text: &str) -> Vec<AgentKey> {
    text.lines()
        .filter_map(|line| {
            let mut parts = line.trim().splitn(3, ' ');
            let (kind, data) = (parts.next()?, parts.next()?);
            let name = parts.next().unwrap_or_default().trim();
            let public_key = format!("{kind} {data}");
            is_public_key(&public_key).then(|| AgentKey {
                name: if name.is_empty() { kind } else { name }.to_owned(),
                public_key,
            })
        })
        .collect()
}

pub(crate) fn is_public_key(key: &str) -> bool {
    key.split_once(' ').is_some_and(|(kind, data)| {
        ["ssh-", "ecdsa-", "sk-"].iter().any(|prefix| kind.starts_with(prefix))
            && kind.chars().all(|c| c.is_ascii_alphanumeric() || "-@.".contains(c))
            && !data.is_empty()
            && data.chars().all(|c| c.is_ascii_alphanumeric() || "+/=".contains(c))
    })
}

/// Saves the public key for `ssh -i`, which then asks the agent for the matching private key.
pub(crate) fn save_public_key(directory: &Path, key: &str) -> Result<PathBuf, String> {
    let failed = |error: std::io::Error| app_error!("identity.error.agentKeySaveFailed", error = error);
    let name: String = Sha256::digest(key.as_bytes())[..16].iter().map(|byte| format!("{byte:02x}")).collect();
    let path = directory.join(format!("{name}.pub"));
    fs::create_dir_all(directory).map_err(failed)?;
    fs::write(&path, format!("{key}\n")).map_err(failed)?;
    // `ssh` also tries the file as a private key and complains when others can read it.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).map_err(failed)?;
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_keys_keep_names_with_spaces_and_skip_other_output() {
        let keys = parse_keys("ssh-ed25519 AAAAC3+/= Work laptop key\nssh-rsa AAAAB3\nThe agent has no identities.\n");
        let keys: Vec<_> = keys.iter().map(|key| (key.public_key.as_str(), key.name.as_str())).collect();
        assert_eq!(keys, [("ssh-ed25519 AAAAC3+/=", "Work laptop key"), ("ssh-rsa AAAAB3", "ssh-rsa")]);
        assert!(!is_public_key("ssh-ed25519 AAAA\nother"));
        assert!(!is_public_key("ssh-ed25519"));
    }

    #[test]
    fn identity_agent_is_read_from_the_ssh_configuration() {
        assert_eq!(parse_identity_agent("user git\nidentityagent /a b/agent.sock\n").as_deref(), Some("/a b/agent.sock"));
        for config in ["user git\n", "identityagent none\n", "identityagent SSH_AUTH_SOCK\n"] {
            assert_eq!(parse_identity_agent(config), None);
        }
    }
}
