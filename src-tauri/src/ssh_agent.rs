//! Keys held by the SSH agents running on this computer (ssh-agent, gpg-agent…). Private keys
//! never leave the agent: Gitilla only handles the public half, to tell `ssh` which one to use.
//!
//! `ssh` talks to a single agent per connection, and only the connection itself knows its host,
//! user and jump host. So for an account on the agents Git does not start `ssh` but this same
//! executable (see `connect_main`), which finds the agent with the chosen key and then runs `ssh`.
//! Git outside Gitilla uses `core.sshCommand`, which names the agent where the key was last found.
//! Without a chosen key the SSH configuration decides: trying the keys of other agents could sign
//! in as another account.
use base64::{Engine, engine::general_purpose};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};

/// How long an agent may take to answer, also because it waits for the user to unlock it.
const TIMEOUT: Duration = Duration::from_secs(10);
/// Once an agent offers keys, how much longer the others are waited for: for the first list in
/// the settings, and when only one known key is looked for.
const LAST_ANSWERS: Duration = Duration::from_secs(1);
const LAST_HOLDERS: Duration = Duration::from_millis(200);
const CONNECT_ARGUMENT: &str = "--ssh-agent-connect";

/// Socket of an agent. `None` is the default one: the socket in `SSH_AUTH_SOCK`, or the named
/// pipe shared by all agents on Windows.
type Agent = Option<PathBuf>;

/// `None` for an agent that has not answered yet.
type Answer = Option<Result<Vec<AgentKey>, String>>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentKey {
    /// `type base64`, without the comment. For a certificate, the key it certifies: the
    /// certificate changes at every renewal.
    pub public_key: String,
    #[serde(skip)]
    certificate: Option<String>,
    pub name: String,
    /// `SHA256:…`, to tell apart keys with the same name.
    pub fingerprint: String,
}

#[derive(Serialize)]
pub struct AgentKeys {
    pub keys: Vec<AgentKey>,
    /// Some agent did not answer in time, so its keys are missing.
    pub incomplete: bool,
}

fn windows_openssh_path(system_root: &str, name: &str) -> String {
    let root = system_root.replace('\\', "/");
    format!("{}/System32/OpenSSH/{name}.exe", root.trim_end_matches('/'))
}

/// OpenSSH program to run. On Windows the agent answers on a named pipe that only Microsoft's
/// OpenSSH uses, not the `ssh` bundled with Git.
pub(crate) fn program(name: &str) -> String {
    if cfg!(windows) {
        let root = std::env::var("SystemRoot")
            .or_else(|_| std::env::var("WINDIR"))
            .unwrap_or_else(|_| "C:/Windows".to_owned());
        let microsoft = windows_openssh_path(&root, name);
        if Path::new(&microsoft).is_file() {
            return microsoft;
        }
    }
    name.to_owned()
}

/// Runs a program that must not hang: without input, and stopped after `timeout`.
pub(crate) fn run(command: &mut Command, timeout: Duration) -> std::io::Result<Output> {
    // Files rather than pipes, which a surviving grandchild could keep open after the kill.
    let (mut stdout, mut stderr) = (tempfile::tempfile()?, tempfile::tempfile()?);
    crate::repository::hide_console_window(command);
    let mut child = command
        .stdin(Stdio::null())
        .stdout(stdout.try_clone()?)
        .stderr(stderr.try_clone()?)
        .spawn()?;
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < timeout => std::thread::sleep(Duration::from_millis(5)),
            result => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(result.err().unwrap_or_else(|| std::io::ErrorKind::TimedOut.into()));
            }
        }
    };
    let read = |file: &mut fs::File| {
        let mut bytes = Vec::new();
        file.seek(SeekFrom::Start(0))?;
        file.read_to_end(&mut bytes)?;
        std::io::Result::Ok(bytes)
    };
    Ok(Output { status, stdout: read(&mut stdout)?, stderr: read(&mut stderr)? })
}

/// What `ssh` does by itself to reach a host, also through `Include` and `Match`.
#[derive(Debug, PartialEq)]
struct HostSettings {
    /// `None` when the configuration turns agents off.
    agent: Option<Agent>,
    jump: Option<String>,
}

/// `arguments` are those of the connection, so that `Match` sees its user and port too.
fn host_settings(program: &str, arguments: &[String]) -> HostSettings {
    let output = run(Command::new(program).arg("-G").args(arguments), TIMEOUT);
    parse_host_settings(&output.map(|output| String::from_utf8_lossy(&output.stdout).into_owned()).unwrap_or_default())
}

fn parse_host_settings(config: &str) -> HostSettings {
    let value = |option: &str| config.lines().find_map(|line| line.strip_prefix(option)).map(str::trim);
    HostSettings {
        agent: match value("identityagent ").unwrap_or_default() {
            "none" => None,
            "" | "SSH_AUTH_SOCK" => Some(None),
            value => Some(match value.strip_prefix('$') {
                Some(variable) => std::env::var_os(variable.trim_matches(['{', '}'])).map(PathBuf::from),
                None => Some(PathBuf::from(value)),
            }),
        },
        jump: value("proxyjump ").filter(|jump| *jump != "none").map(str::to_owned),
    }
}

/// Every `IdentityAgent` written in the SSH configuration, whatever the host it applies to.
fn written_sockets(config: &str, home: &Path) -> Vec<PathBuf> {
    config
        .lines()
        .filter_map(|line| {
            let (option, value) = line.trim().split_once([' ', '\t', '='])?;
            let value = value.trim_matches([' ', '\t', '=', '"']);
            if !option.eq_ignore_ascii_case("IdentityAgent") {
                return None;
            }
            match value.strip_prefix("~/").or_else(|| value.strip_prefix("%d/")) {
                Some(path) => Some(home.join(path)),
                None => Some(PathBuf::from(value)).filter(|path| path.is_absolute()),
            }
        })
        .collect()
}

/// Sockets where common agents listen. The system keeps no list of its agents, so one that uses
/// another location is found only through the SSH configuration or `SSH_AUTH_SOCK`.
fn known_sockets(home: &Path, runtime: Option<&Path>, temporary: &Path) -> Vec<PathBuf> {
    let mut sockets: Vec<PathBuf> = [
        // 1Password (Linux, macOS)
        ".1password/agent.sock",
        "Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock",
        // Secretive
        "Library/Containers/com.maxgoedjen.Secretive.SecretAgent/Data/socket.ssh",
        // Bitwarden (download, App Store, Snap, Flatpak)
        ".bitwarden-ssh-agent.sock",
        "Library/Containers/com.bitwarden.desktop/Data/.bitwarden-ssh-agent.sock",
        "snap/bitwarden/current/.bitwarden-ssh-agent.sock",
        ".var/app/com.bitwarden.desktop/data/.bitwarden-ssh-agent.sock",
        // GnuPG
        ".gnupg/S.gpg-agent.ssh",
    ]
    .iter()
    .map(|path| home.join(path))
    .collect();
    if let Some(runtime) = runtime {
        // GnuPG, OpenSSH as a user service, GNOME
        for path in ["gnupg/S.gpg-agent.ssh", "ssh-agent.socket", "gcr/ssh", "gcr4/ssh", "keyring/ssh"] {
            sockets.push(runtime.join(path));
        }
    }
    // Agents started by hand: ~/.ssh/agent since OpenSSH 10.1, a temporary folder before.
    sockets.extend(entries(&home.join(".ssh/agent"), "s."));
    // Anyone can create the temporary ones, so the agents of other users are left out.
    for directory in entries(temporary, "ssh-") {
        if fs::symlink_metadata(&directory).is_ok_and(|folder| folder.is_dir() && same_owner(&folder, home)) {
            sockets.extend(entries(&directory, "agent."));
        }
    }
    sockets.retain(|socket| fs::metadata(socket).is_ok_and(|socket| same_owner(&socket, home)));
    sockets
}

#[cfg(unix)]
fn same_owner(metadata: &fs::Metadata, home: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(home).is_ok_and(|home| home.uid() == metadata.uid())
}

#[cfg(not(unix))]
fn same_owner(_: &fs::Metadata, _: &Path) -> bool {
    true
}

fn entries(directory: &Path, prefix: &str) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(directory) else { return Vec::new() };
    entries
        .filter_map(|entry| Some(entry.ok()?.path()))
        .filter(|path| path.file_name().is_some_and(|name| name.to_string_lossy().starts_with(prefix)))
        .collect()
}

/// The agents to ask, starting from `own`, the ones `ssh` uses by itself.
fn agents(own: &[Agent]) -> Vec<Agent> {
    #[cfg(test)]
    if let Some(agents) = tests::AGENTS.with_borrow(Clone::clone) {
        return agents;
    }
    let mut agents = own.to_vec();
    agents.push(None);
    if cfg!(unix) {
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            let config = fs::read_to_string(home.join(".ssh/config")).unwrap_or_default();
            agents.extend(written_sockets(&config, &home).into_iter().map(Some));
            let runtime = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
            agents.extend(known_sockets(&home, runtime.as_deref(), &std::env::temp_dir()).into_iter().map(Some));
        }
    }
    distinct(agents, std::env::var_os("SSH_AUTH_SOCK").map(PathBuf::from))
}

/// Drops repeated agents, also when reached through a link or `inherited` (`SSH_AUTH_SOCK`).
fn distinct(agents: Vec<Agent>, inherited: Agent) -> Vec<Agent> {
    let mut seen = Vec::new();
    agents
        .into_iter()
        .filter(|agent| {
            let socket = agent.clone().or_else(|| inherited.clone());
            let socket = socket.map(|socket| socket.canonicalize().unwrap_or(socket));
            let new = !seen.contains(&socket);
            seen.push(socket);
            new
        })
        .collect()
}

/// Keys of all the agents found on this computer. Without `wait`, slow agents get only a moment
/// once another one has offered its keys, so that a stuck agent does not hold up the list.
pub fn keys(wait: bool) -> Result<AgentKeys, String> {
    merge(ask(&agents(&default_agent()), TIMEOUT, (!wait).then_some(LAST_ANSWERS), false, |keys| !keys.is_empty()))
}

fn default_agent() -> Vec<Agent> {
    host_settings(&program("ssh"), &["github.com".to_owned()]).agent.into_iter().collect()
}

/// Asks the agents together. After the first `wanted` answer the others get only `grace`, or
/// nothing when `first` is set and the answer comes from the first agent.
fn ask(agents: &[Agent], timeout: Duration, grace: Option<Duration>, first: bool, wanted: impl Fn(&[AgentKey]) -> bool) -> Vec<Answer> {
    let (sender, receiver) = mpsc::channel();
    let mut answers: Vec<Answer> = agents.iter().map(|_| None).collect();
    for (index, agent) in agents.iter().cloned().enumerate() {
        let sender = sender.clone();
        std::thread::spawn(move || {
            let _ = sender.send((index, list(agent.as_deref(), timeout)));
        });
    }
    drop(sender);
    let mut deadline = Instant::now() + timeout + LAST_ANSWERS;
    while let Ok((index, answer)) = receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        let found = answer.as_ref().is_ok_and(|keys| wanted(keys));
        answers[index] = Some(answer);
        if found {
            if first && index == 0 {
                break;
            }
            if let Some(grace) = grace {
                deadline = deadline.min(Instant::now() + grace);
            }
        }
    }
    answers
}

fn timed_out(answer: &Answer) -> bool {
    match answer {
        Some(Err(error)) => error.contains("identity.error.agentTimeout"),
        answer => answer.is_none(),
    }
}

/// Failures matter only when no agent offers a key: some sockets outlive their agent.
fn merge(answers: Vec<Answer>) -> Result<AgentKeys, String> {
    let incomplete = answers.iter().any(timed_out);
    let mut keys: Vec<AgentKey> = Vec::new();
    let (mut answered, mut failure) = (false, None);
    for answer in answers.into_iter().flatten() {
        match answer {
            Ok(found) => {
                answered = true;
                for key in found {
                    if !keys.iter().any(|known| known.public_key == key.public_key) {
                        keys.push(key);
                    }
                }
            }
            Err(error) => failure = failure.or(Some(error)),
        }
    }
    if keys.is_empty() {
        // A locked agent may hold the keys the others lack.
        if incomplete {
            return Err(app_error!("identity.error.agentTimeout"));
        }
        if let Some(error) = failure.filter(|_| !answered) {
            return Err(error);
        }
    }
    Ok(AgentKeys { keys, incomplete })
}

/// Socket of the agent that has `key` now, if it has one: on Windows it does not.
pub(crate) fn find(key: &str) -> Result<Option<String>, String> {
    holder(&agents(&default_agent()), key).map(|(agent, _)| socket_of(&agent))
}

/// As `find`, but when no agent has the key it keeps the one on the socket `last` if that is there
/// and offers no keys at all: it is locked, and has the key again once unlocked.
pub(crate) fn find_or_keep(last: Option<&str>, key: &str) -> Option<String> {
    let agents = agents(&default_agent());
    if let Ok((agent, _)) = holder(&agents, key) {
        return socket_of(&agent);
    }
    let last = last.filter(|last| !last.is_empty())?;
    let real = |socket: &str| fs::canonicalize(socket).ok();
    let agent = agents.iter().find(|agent| socket_of(agent).is_some_and(|socket| real(&socket).is_some() && real(&socket) == real(last)))?;
    match list(agent.as_deref(), LAST_ANSWERS) {
        Ok(keys) if !keys.is_empty() => None,
        _ => Some(last.to_owned()),
    }
}

/// As `find`, but asks the agent on the socket `last` alone first.
#[cfg(unix)]
pub(crate) fn find_from(last: &str, key: &str) -> Option<String> {
    let certified = certified_key(key).unwrap_or_else(|| key.to_owned());
    if !last.is_empty() && list(Some(Path::new(last)), LAST_ANSWERS).is_ok_and(|keys| holds(&keys, &certified)) {
        return Some(last.to_owned());
    }
    find(key).ok().flatten()
}

fn holds(keys: &[AgentKey], key: &str) -> bool {
    keys.iter().any(|entry| entry.public_key == key)
}

/// The agent with `key`, and all its keys. Without it `ssh` could sign in with another key of its
/// configuration, so as another account: better to stop.
fn holder(agents: &[Agent], key: &str) -> Result<(Agent, Vec<AgentKey>), String> {
    let key = certified_key(key).unwrap_or_else(|| key.to_owned());
    ask(agents, TIMEOUT, Some(LAST_HOLDERS), true, |keys| holds(keys, &key))
        .into_iter()
        .zip(agents)
        .find_map(|(answer, agent)| Some((agent.clone(), answer?.ok().filter(|keys| holds(keys, &key))?)))
        .ok_or_else(|| app_error!("identity.error.agentKeyMissing"))
}

fn socket_of(agent: &Agent) -> Option<String> {
    #[cfg(test)]
    if tests::NO_SOCKET.get() {
        return None;
    }
    let socket = agent.clone().or_else(|| std::env::var_os("SSH_AUTH_SOCK").map(PathBuf::from))?;
    socket.into_os_string().into_string().ok().filter(|socket| !socket.is_empty())
}

/// `socket` as `IdentityAgent` reads it.
fn identity_agent(socket: &str) -> String {
    format!("\"{}\"", socket.replace('\\', "\\\\").replace('"', "\\\"").replace('%', "%%"))
}

pub(crate) fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// Option for `core.sshCommand`. Agents started at login change socket: when it is gone, the
/// agent of the terminal is the best guess until Gitilla connects again.
pub(crate) fn terminal_option(socket: &str) -> String {
    if cfg!(windows) || socket.is_empty() {
        return String::new();
    }
    format!(
        " -o \"IdentityAgent=$(if [ -S {} ]; then printf %s {}; else printf SSH_AUTH_SOCK; fi)\"",
        quote(socket),
        quote(&identity_agent(socket))
    )
}

/// Program for `gpg.ssh.program` that signs with `key`, whose public half is `key_file`. Git gives
/// it no way to name the agent, so it is a script next to the key, which works without Gitilla too.
/// When the socket is gone it leaves the agent of the environment. An empty `socket`, as when the
/// agent is locked, keeps the script made when it was known.
pub(crate) fn save_sign_program(key_file: &Path, key: &str, socket: &str) -> Result<String, String> {
    if cfg!(windows) {
        return Ok(program("ssh-keygen"));
    }
    let failed = |error: std::io::Error| app_error!("identity.error.agentKeySaveFailed", error = error);
    if !is_key_file(key_file, key) {
        return Err(failed(std::io::ErrorKind::InvalidInput.into()));
    }
    let path = key_file.with_extension("sign");
    let saved = || path.to_str().map(str::to_owned).ok_or_else(|| app_error!("identity.error.configPathNotUtf8"));
    if socket.is_empty() && path.is_file() {
        return saved();
    }
    let script = format!(
        "#!/bin/sh\n# Made by Gitilla to sign commits with the SSH agent that holds the key.\nsocket={}\nif [ -S \"$socket\" ]; then\n  SSH_AUTH_SOCK=$socket\n  export SSH_AUTH_SOCK\nfi\nexec ssh-keygen \"$@\"\n",
        quote(socket)
    );
    replace_file(&path, &script, 0o700).map_err(failed)?;
    saved()
}

/// Public half of a key file, which may be already the public one.
pub(crate) fn public_key_of(path: &Path) -> Option<String> {
    let parse = |text: &str| {
        let mut parts = text.split_whitespace();
        Some(format!("{} {}", parts.next()?, parts.next()?)).filter(|key| is_public_key(key))
    };
    if path.extension().is_some_and(|extension| extension == "pub") {
        return parse(&fs::read_to_string(path).ok()?);
    }
    // The file next to a key with a passphrase is the only way to know it without asking.
    let derived = run(Command::new("ssh-keygen").args(["-y", "-P", "", "-f"]).arg(path), LAST_ANSWERS).ok();
    derived.and_then(|output| parse(&String::from_utf8_lossy(&output.stdout))).or_else(|| {
        let mut public = path.as_os_str().to_owned();
        public.push(".pub");
        parse(&fs::read_to_string(public).ok()?)
    })
}

/// Writes `path` at once, since another process may be reading it, and only if it changes.
pub(crate) fn replace_file(path: &Path, content: impl AsRef<[u8]>, mode: u32) -> std::io::Result<()> {
    let content = content.as_ref();
    if fs::read(path).is_ok_and(|current| current == content) {
        return Ok(());
    }
    let directory = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(directory)?;
    // Only the user can read it: `ssh` also tries the public keys as private ones and complains otherwise.
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    std::io::Write::write_all(&mut file, content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.as_file().set_permissions(fs::Permissions::from_mode(mode))?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    file.persist(path).map(drop).map_err(|error| error.error)
}

/// What `connect_main` needs besides the `ssh` command.
pub(crate) struct Connection<'a> {
    pub repository: &'a str,
    /// Chosen key, or empty for any, and the file with its public half.
    pub key: &'a str,
    pub key_file: &'a str,
    /// Socket of the agent where the key was last found, or empty.
    pub socket: &'a str,
}

/// `ssh`, but started through this executable. `None` on Windows, where all agents share one
/// pipe, and when the executable was replaced by an update while it runs.
pub(crate) fn connect_command(connection: &Connection, ssh: &str) -> Option<String> {
    let executable = std::env::current_exe().ok().filter(|path| cfg!(unix) && path.is_file())?;
    let Connection { repository, key, key_file, socket } = connection;
    let arguments = [executable.to_str()?, CONNECT_ARGUMENT, repository, key, key_file, socket].map(quote);
    Some(format!("{} {ssh}", arguments.join(" ")))
}

/// Entry point when Git starts this executable to connect: `Some(exit code)`, or `None` for a
/// normal app launch.
#[cfg(unix)]
pub fn connect_main() -> Option<i32> {
    let mut arguments = std::env::args().skip(1);
    if arguments.next()? != CONNECT_ARGUMENT {
        return None;
    }
    let mut next = || arguments.next().unwrap_or_default();
    let (repository, key, key_file, socket, program) = (next(), next(), next(), next(), next());
    let connection = Connection { repository: &repository, key: &key, key_file: &key_file, socket: &socket };
    let arguments: Vec<String> = arguments.collect();
    // `ssh` takes the place of this process, so there is only an error to report.
    let error = if key.is_empty() { connect_any(&program, &arguments) } else { connect_key(&connection, &program, &arguments) };
    // Git passes it on as the reason of the failure.
    eprintln!("{}", error.unwrap_or_else(|error| error));
    Some(255)
}

#[cfg(not(unix))]
pub fn connect_main() -> Option<i32> {
    None
}

#[cfg(unix)]
fn connect_key(connection: &Connection, program: &str, arguments: &[String]) -> Result<String, String> {
    let settings = host_settings(program, arguments);
    // The last agent alone first: the others are asked only when it no longer has the key.
    let last = (!connection.socket.is_empty()).then(|| Some(PathBuf::from(connection.socket)));
    let found = last.and_then(|agent| {
        let keys = list(agent.as_deref(), LAST_ANSWERS).ok()?;
        holds(&keys, &certified_key(connection.key).unwrap_or_else(|| connection.key.to_owned())).then_some((agent, keys))
    });
    let (agent, keys) = match found {
        Some(found) => found,
        None => holder(&agents(settings.agent.as_slice()), connection.key)?,
    };
    // Written again if it was deleted, or if the agent has a new certificate.
    write_public_key(Path::new(connection.key_file), connection.key, &keys)?;
    // During clone there is no repository configuration to update yet.
    if let Some(socket) = socket_of(&agent).filter(|socket| !connection.repository.is_empty() && socket != connection.socket) {
        crate::git_identity::remember_agent(Path::new(connection.repository), &socket);
    }
    Ok(replace_with(connect_with(&agent, &settings, program, arguments)))
}

/// Without a chosen key `ssh` does everything, but it would wait forever for a stuck agent.
#[cfg(unix)]
fn connect_any(program: &str, arguments: &[String]) -> Result<String, String> {
    if let Some(agent) = host_settings(program, arguments).agent
        && timed_out(&Some(list(agent.as_deref(), TIMEOUT)))
    {
        return Err(app_error!("identity.error.agentTimeout"));
    }
    let mut command = Command::new(program);
    command.args(arguments);
    Ok(replace_with(command))
}

/// `ssh` with `agent`, which is named only on its command line: Git shares the environment with
/// the tool that signs commits.
#[cfg(unix)]
fn connect_with(agent: &Agent, settings: &HostSettings, program: &str, arguments: &[String]) -> Command {
    let mut command = Command::new(program);
    if settings.agent.as_ref() != Some(agent) {
        let value = agent.as_ref().map_or("SSH_AUTH_SOCK".to_owned(), |socket| identity_agent(&socket.to_string_lossy()));
        command.args(["-o", &format!("IdentityAgent={value}")]);
        // `ssh` also hands the agent to the one it starts for `ProxyJump`, whose key may be elsewhere.
        if let Some(jump) = settings.jump.as_deref().filter(|_| agent.is_some()).and_then(jump_command) {
            command.args(["-o", &format!("ProxyCommand={jump}")]).env(JUMP_AGENT, std::env::var_os("SSH_AUTH_SOCK").unwrap_or_default());
        }
    }
    command.args(arguments);
    command
}

#[cfg(unix)]
fn replace_with(mut command: Command) -> String {
    use std::os::unix::process::CommandExt;
    command.exec().to_string()
}

#[cfg(unix)]
const JUMP_AGENT: &str = "GITILLA_JUMP_AGENT";

/// `ProxyJump` written as the command `ssh` would run, but with the agent of the environment.
#[cfg(unix)]
fn jump_command(jump: &str) -> Option<String> {
    if jump.starts_with('-') || !jump.chars().all(|c| c.is_ascii_alphanumeric() || "._-@:,/[]".contains(c)) {
        return None;
    }
    let (before, last) = jump.rsplit_once(',').map_or((String::new(), jump), |(before, last)| (format!(" -J {before}"), last));
    let last = if last.starts_with("ssh://") { last.to_owned() } else { format!("ssh://{last}") };
    Some(format!("env SSH_AUTH_SOCK=\"${JUMP_AGENT}\" ssh{before} -W '[%h]:%p' {last}"))
}

/// Keys of the agent on `socket`, or of the one in `SSH_AUTH_SOCK`.
fn list(socket: Option<&Path>, timeout: Duration) -> Result<Vec<AgentKey>, String> {
    let mut command = Command::new(program("ssh-add"));
    command.arg("-L");
    if let Some(socket) = socket {
        command.env("SSH_AUTH_SOCK", socket);
    }
    let output = run(&mut command, timeout).map_err(|error| {
        if error.kind() == std::io::ErrorKind::TimedOut {
            app_error!("identity.error.agentTimeout")
        } else {
            app_error!("identity.error.agentUnavailable", error = error)
        }
    })?;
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
            let entry = format!("{kind} {data}");
            is_public_key(&entry).then(|| {
                let certified = certified_key(&entry);
                let (public_key, certificate) = match certified {
                    Some(key) => (key, Some(entry)),
                    None => (entry, None),
                };
                AgentKey {
                    name: if name.is_empty() { kind } else { name }.to_owned(),
                    fingerprint: fingerprint(public_key.split_once(' ').map_or("", |(_, data)| data)),
                    public_key,
                    certificate,
                }
            })
        })
        .collect()
}

/// The key inside a certificate (PROTOCOL.certkeys), `None` for a plain key.
fn certified_key(entry: &str) -> Option<String> {
    let (kind, data) = entry.split_once(' ')?;
    let plain = kind.strip_suffix("-cert-v01@openssh.com")?;
    let (kind, fields) = match plain {
        "ssh-ed25519" => (plain.to_owned(), 1),
        "ssh-rsa" => (plain.to_owned(), 2),
        "sk-ssh-ed25519" => (format!("{plain}@openssh.com"), 2),
        "sk-ecdsa-sha2-nistp256" => (format!("{plain}@openssh.com"), 3),
        _ if plain.starts_with("ecdsa-sha2-") => (plain.to_owned(), 2),
        _ => return None,
    };
    let data = general_purpose::STANDARD.decode(data).ok()?;
    let mut rest = data.as_slice();
    let mut field = || {
        let size = 4 + u32::from_be_bytes(rest.get(..4)?.try_into().ok()?) as usize;
        let (field, left) = rest.split_at_checked(size)?;
        rest = left;
        Some(field)
    };
    // Type and nonce come before the key.
    (field()?, field()?);
    let mut key = [&(kind.len() as u32).to_be_bytes(), kind.as_bytes()].concat();
    for _ in 0..fields {
        key.extend(field()?);
    }
    Some(format!("{kind} {}", general_purpose::STANDARD.encode(key)))
}

/// As `ssh-keygen -l` writes it.
pub(crate) fn fingerprint(data: &str) -> String {
    let key = general_purpose::STANDARD.decode(data).unwrap_or_default();
    format!("SHA256:{}", general_purpose::STANDARD_NO_PAD.encode(Sha256::digest(key)))
}

pub(crate) fn is_public_key(key: &str) -> bool {
    key.split_once(' ').is_some_and(|(kind, data)| {
        ["ssh-", "ecdsa-", "sk-"].iter().any(|prefix| kind.starts_with(prefix))
            && kind.chars().all(|c| c.is_ascii_alphanumeric() || "-@.".contains(c))
            && !data.is_empty()
            && data.chars().all(|c| c.is_ascii_alphanumeric() || "+/=".contains(c))
    })
}

/// Folder of the public keys, in the one of the app's settings.
pub(crate) const KEY_FOLDER: &str = "ssh-agent-keys";

fn key_file_name(key: &str) -> String {
    let name: String = Sha256::digest(key.as_bytes())[..16].iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{name}.pub")
}

/// Whether `path` is the file Gitilla makes for `key`. The repository keeps it in the same setting
/// as the private key file of other accounts, which must never be written.
pub(crate) fn is_key_file(path: &Path, key: &str) -> bool {
    path.file_name().is_some_and(|name| name == key_file_name(key).as_str())
        && path.parent().and_then(Path::file_name).is_some_and(|folder| folder == KEY_FOLDER)
}

/// Saves the public key for `ssh -i`, which then asks the agent for the matching private key.
pub(crate) fn save_public_key(directory: &Path, key: &str) -> Result<PathBuf, String> {
    let path = directory.join(key_file_name(key));
    write_public_key(&path, key, &[])?;
    Ok(path)
}

/// Writes `key` to `path`, and next to it, where `ssh` looks for it, its certificate among `keys`.
fn write_public_key(path: &Path, key: &str, keys: &[AgentKey]) -> Result<(), String> {
    let failed = |error: std::io::Error| app_error!("identity.error.agentKeySaveFailed", error = error);
    // Checked through links too, although writing replaces a link and not the file it leads to.
    let replaceable = match fs::read(path) {
        Ok(content) => content.is_empty() || std::str::from_utf8(&content).is_ok_and(|content| is_public_key(content.trim_end())),
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    };
    if !is_key_file(path, key) || !replaceable {
        return Err(failed(std::io::Error::other(format!("{} is not a file made by Gitilla", path.display()))));
    }
    let key = certified_key(key).unwrap_or_else(|| key.to_owned());
    let certificate = keys.iter().filter(|entry| entry.public_key == key).find_map(|entry| entry.certificate.as_ref());
    let mut certificate_path = path.as_os_str().to_owned();
    certificate_path.push("-cert.pub");
    let certificate_path = PathBuf::from(certificate_path);
    let write = |path: &Path, content: &str| replace_file(path, content, 0o600);
    let written = write(path, &format!("{key}\n")).and_then(|()| match certificate {
        Some(certificate) => write(&certificate_path, &format!("{certificate}\n")),
        None if certificate_path.exists() && !keys.is_empty() => fs::remove_file(&certificate_path),
        None => Ok(()),
    });
    written.map_err(failed)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    thread_local! {
        /// Agents to use in place of those of this computer.
        pub(crate) static AGENTS: std::cell::RefCell<Option<Vec<Agent>>> = const { std::cell::RefCell::new(None) };
        /// Agents have no socket, as on Windows.
        pub(crate) static NO_SOCKET: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    #[cfg(unix)]
    pub(crate) use crate::test_agent::{KEYS, fake_agent};

    fn settings(agent: Option<&str>, jump: Option<&str>) -> HostSettings {
        HostSettings { agent: agent.map(|path| Some(path.into())), jump: jump.map(str::to_owned) }
    }

    #[test]
    fn agent_keys_keep_names_with_spaces_and_skip_other_output() {
        let keys = parse_keys("ssh-ed25519 AAAAC3+/= Work laptop key\nssh-rsa AAAAB3\nThe agent has no identities.\n");
        let keys: Vec<_> = keys.iter().map(|key| (key.public_key.as_str(), key.name.as_str())).collect();
        assert_eq!(keys, [("ssh-ed25519 AAAAC3+/=", "Work laptop key"), ("ssh-rsa AAAAB3", "ssh-rsa")]);
        assert!(!is_public_key("ssh-ed25519 AAAA\nother"));
        assert!(!is_public_key("ssh-ed25519"));
    }

    #[test]
    fn agent_and_jump_host_are_read_from_the_ssh_configuration() {
        assert_eq!(parse_host_settings("user git\nidentityagent /a b/agent.sock\nproxyjump me@hop:22\n"), settings(Some("/a b/agent.sock"), Some("me@hop:22")));
        assert_eq!(parse_host_settings("identityagent none\n"), settings(None, None));
        for config in ["user git\n", "identityagent SSH_AUTH_SOCK\n"] {
            assert_eq!(parse_host_settings(config).agent, Some(None));
        }
    }

    #[cfg(unix)]
    #[test]
    fn agents_written_for_any_host_are_read_from_the_ssh_configuration() {
        let config = "Host work\n\tIdentityAgent \"~/My agent/a.sock\"\nHost *\n  identityagent=/run/b.sock\nIdentityAgent none\n#IdentityAgent /c\nIdentityAgent $VAR\n";
        assert_eq!(written_sockets(config, Path::new("/home/me")), [PathBuf::from("/home/me/My agent/a.sock"), PathBuf::from("/run/b.sock")]);
    }

    #[test]
    fn only_the_agents_that_exist_are_asked_and_each_one_once() {
        let root = tempfile::tempdir().unwrap();
        let (home, runtime, temporary) = (root.path().join("home"), root.path().join("run"), root.path().join("tmp"));
        let expected = [
            home.join(".bitwarden-ssh-agent.sock"),
            runtime.join("gcr/ssh"),
            home.join(".ssh/agent/s.one"),
            temporary.join("ssh-abc/agent.12"),
        ];
        for path in expected.iter().chain([&home.join(".ssh/agent/other"), &temporary.join("ssh-abc/log")]) {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "").unwrap();
        }
        assert_eq!(known_sockets(&home, Some(&runtime), &temporary), expected);
        let [a, b, ..] = expected;
        assert_eq!(distinct(vec![Some(a.clone()), None, Some(b.clone()), Some(a.clone())], Some(b)), [Some(a), None]);
    }

    #[test]
    fn keys_of_all_agents_are_listed_once_and_failures_do_not_hide_them() {
        let agent = |names: &[&str]| -> Answer {
            Some(Ok(names.iter().map(|name| AgentKey { public_key: format!("ssh-rsa {name}"), name: name.to_string(), fingerprint: String::new(), certificate: None }).collect()))
        };
        let failure = || Some(Err("unavailable".to_owned()));
        let timeout = || Some(Err(app_error!("identity.error.agentTimeout")));
        let found = merge(vec![failure(), agent(&["a", "b"]), agent(&["b", "c"])]).unwrap();
        assert_eq!(found.keys.iter().map(|key| key.name.as_str()).collect::<Vec<_>>(), ["a", "b", "c"]);
        assert!(!found.incomplete);
        assert!(merge(vec![agent(&["a"]), timeout()]).unwrap().incomplete);
        assert!(merge(vec![agent(&["a"]), None]).unwrap().incomplete);
        assert!(merge(vec![agent(&[]), failure()]).unwrap().keys.is_empty());
        assert!(merge(vec![agent(&[]), failure(), timeout()]).err().unwrap().contains("agentTimeout"));
        assert!(merge(vec![failure()]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn only_the_public_keys_made_by_gitilla_are_written() {
        const PRIVATE: &str = "-----BEGIN OPENSSH PRIVATE KEY-----\ntest\n";
        let directory = tempfile::tempdir().unwrap();
        let folder = directory.path().join(KEY_FOLDER);
        fs::create_dir(&folder).unwrap();
        let own = save_public_key(&folder, KEYS[0]).unwrap();
        save_public_key(&folder, KEYS[0]).unwrap();
        let private = directory.path().join("id_test");
        // Any other name or place, whatever the extension, and the file of another key.
        for path in [private.clone(), directory.path().join("id_test.pub"), folder.join("id_test.pub"), directory.path().join(own.file_name().unwrap()), folder.join(key_file_name(KEYS[1]))] {
            fs::write(&path, PRIVATE).unwrap();
            assert!(write_public_key(&path, KEYS[0], &[]).is_err(), "{}", path.display());
            assert_eq!(fs::read_to_string(&path).unwrap(), PRIVATE);
        }
        // Not even through a link in the right place, or with the right name.
        fs::remove_file(&own).unwrap();
        std::os::unix::fs::symlink(&private, &own).unwrap();
        assert!(write_public_key(&own, KEYS[0], &[]).is_err());
        assert_eq!(fs::read_to_string(&private).unwrap(), PRIVATE);
        fs::remove_file(&own).unwrap();
        fs::write(&own, PRIVATE).unwrap();
        assert!(save_public_key(&folder, KEYS[0]).is_err());
        assert_eq!(fs::read_to_string(&own).unwrap(), PRIVATE);
    }

    #[test]
    fn certificates_stand_for_the_key_they_certify() {
        // `ssh-keygen -s ca -I test key.pub`, twice.
        let certificates = include_str!("../tests/ssh-certificates.txt");
        let mut lines = certificates.lines();
        let plain = lines.next().unwrap();
        let keys: Vec<_> = lines.map(|line| parse_keys(line).remove(0)).collect();
        assert_eq!(keys.len(), 2);
        assert_ne!(keys[0].certificate, keys[1].certificate);
        let directory = tempfile::tempdir().unwrap();
        for key in &keys {
            assert_eq!(key.public_key, plain);
            let path = directory.path().join(KEY_FOLDER).join(key_file_name(plain));
            write_public_key(&path, plain, std::slice::from_ref(key)).unwrap();
            assert_eq!(fs::read_to_string(format!("{}-cert.pub", path.display())).unwrap().trim(), key.certificate.as_deref().unwrap());
        }
        assert!(certified_key("ssh-ed25519-cert-v01@openssh.com AAAA").is_none());
        assert!(certified_key(plain).is_none());
    }

    #[test]
    fn windows_openssh_path_normalizes_system_root() {
        assert_eq!(windows_openssh_path(r"C:\Windows\", "ssh"), "C:/Windows/System32/OpenSSH/ssh.exe");
        assert_eq!(windows_openssh_path(r"D:\Win", "ssh-add"), "D:/Win/System32/OpenSSH/ssh-add.exe");
    }

    #[cfg(unix)]
    #[test]
    fn a_stuck_agent_is_stopped_after_the_timeout() {
        // Accepts connections in the backlog and never answers, like a frozen agent.
        let directory = tempfile::tempdir().unwrap();
        let socket = directory.path().join("s");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let started = Instant::now();
        let error = list(Some(&socket), Duration::from_millis(300)).err().unwrap();
        assert!(error.contains("identity.error.agentTimeout"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
