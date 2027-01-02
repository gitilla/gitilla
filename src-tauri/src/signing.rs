//! Signing commits with the SSH key of the repository's account, and checking signatures.
//!
//! The choice is saved as Git's own options in the repository, so merges, rebases and Git outside
//! Gitilla sign too. Options the user already had are kept and come back when signing stops.
use crate::{
    git_identity::{agent_key, edit_config, local_value, repository_value, set_value, value},
    repository::{git, git_with_stdin, inspect_repository},
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

/// Options set for the key of the account. Their previous values are in `ORIGINAL`, whose presence
/// means that Gitilla manages the signing of the repository.
const OPTIONS: [&str; 4] = ["gpg.format", "user.signingKey", "gpg.ssh.program", "commit.gpgSign"];
const ORIGINAL: &str = "gitilla.signingOriginal";
/// The user's own signing setup was turned off from Gitilla, so turning it on goes back to it.
const PAUSED: &str = "gitilla.signingPaused";
const ALLOWED_SIGNERS: &str = "allowed_signers";
const MAX_COMMITS: usize = 200;
/// How long a key may take to sign when signing is turned on, and GnuPG to list a key.
const TRIAL: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Signing {
    pub enabled: bool,
    /// What signs, or would once enabled: "account" for the key of the account, "git" for the
    /// user's own Git configuration. `None` when there is no key to sign with.
    pub source: Option<&'static str>,
}

fn own_setup(root: &Path) -> Result<bool, String> {
    for option in ["user.signingKey", "gpg.ssh.defaultKeyCommand"] {
        if repository_value(root, option, false)?.is_some_and(|value| !value.is_empty()) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether Git signs new commits here. `commit-tree` ignores the option, so callers pass `-S`.
pub(crate) fn enabled(root: &Path) -> Result<bool, String> {
    Ok(git(root, &["config", "--type=bool", "--get", "commit.gpgSign"])?.stdout.starts_with(b"true"))
}

pub fn status(path: &Path) -> Result<Signing, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let enabled = enabled(root)?;
    let paused = !enabled && local_value(root, PAUSED)?.is_some();
    let account = if enabled {
        local_value(root, ORIGINAL)?.is_some()
    } else {
        !paused && local_value(root, "gitilla.accountSshKey")?.is_some()
    };
    let source = if account {
        Some("account")
    } else {
        // What was paused worked, also without a chosen key: GnuPG has a default one.
        (enabled || paused || own_setup(root)?).then_some("git")
    };
    Ok(Signing { enabled, source })
}

pub fn set_enabled(path: &Path, enable: bool, agent_keys: &Path) -> Result<Signing, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    crate::repository::ensure_idle(root)?;
    let current = status(root)?;
    if current.enabled == enable {
        return Ok(current);
    }
    if enable {
        check_format(root)?;
        match current.source {
            Some("account") => {
                let key = local_value(root, "gitilla.accountSshKey")?.unwrap_or_default();
                let agent = agent_key(root, Some(&key))?;
                let socket = match &agent {
                    Some(agent) => crate::ssh_agent::find(agent)?,
                    None => None,
                };
                if agent.is_none() {
                    check_key_file(&key)?;
                }
                let signer = Signer::new(&key, agent.as_deref(), socket.as_deref())?;
                trust(agent_keys, repository_value(root, "user.email", false)?.as_deref(), &key)?;
                edit_config(root, |scope| signer.apply(scope))?;
            }
            Some(_) => edit_config(root, |scope| {
                set_value(scope, PAUSED, None)?;
                set_value(scope, "commit.gpgSign", Some("true"))
            })?,
            None => return Err(app_error!("signing.error.noKey")),
        }
    } else {
        let managed = current.source == Some("account");
        if managed {
            edit_config(root, restore)?;
        }
        // Signing may also be on outside the repository.
        if !managed || enabled(root)? {
            edit_config(root, |scope| {
                set_value(scope, "commit.gpgSign", Some("false"))?;
                set_value(scope, PAUSED, (!managed).then_some("true"))
            })?;
        }
    }
    status(root)
}

/// Git refuses to sign while any of its files has a value of `gpg.format` it does not know, even
/// when the repository has a good one. Some Git clients leave it empty.
fn check_format(root: &Path) -> Result<(), String> {
    let output = git(root, &["config", "-z", "--show-origin", "--get-all", "gpg.format"])?;
    let text = String::from_utf8_lossy(&output.stdout);
    let values: Vec<&str> = text.split('\0').collect();
    match values.chunks_exact(2).find(|entry| !["openpgp", "x509", "ssh"].contains(&entry[1])) {
        Some(entry) => Err(app_error!("signing.error.invalidFormat", value = entry[1], file = entry[0].trim_start_matches("file:"))),
        None => Ok(()),
    }
}

/// Git has no terminal here to ask for a passphrase, so a key that needs one never signs.
fn check_key_file(key_file: &str) -> Result<(), String> {
    // A security key would wait for a touch.
    if crate::ssh_agent::public_key_of(Path::new(key_file)).is_some_and(|key| key.starts_with("sk-")) {
        return Ok(());
    }
    let Ok(folder) = tempfile::tempdir() else { return Ok(()) };
    let data = folder.path().join("data");
    if fs::write(&data, "").is_err() {
        return Ok(());
    }
    let mut command = Command::new("ssh-keygen");
    command.args(["-Y", "sign", "-n", "git", "-f", key_file]).arg(&data);
    command.env("SSH_ASKPASS", "false").env("SSH_ASKPASS_REQUIRE", "force");
    // A program that is missing or still waiting is left to Git, which explains it when it signs.
    match crate::ssh_agent::run(&mut command, TRIAL) {
        Ok(output) if !output.status.success() => {
            let details = String::from_utf8_lossy(&output.stderr);
            if details.contains(LOCKED) {
                return Err(app_error!("signing.error.keyLocked"));
            }
            if details.contains("Couldn't load public key") {
                return Err(app_error!("signing.error.noPublicKey", file = format!("{key_file}.pub")));
            }
            Err(failure(&details).unwrap_or_else(|| app_error!("signing.error.keyFailed", error = details.trim())))
        }
        _ => Ok(()),
    }
}

const LOCKED: &str = "incorrect passphrase supplied to decrypt private key";

/// A clear message for what Git says when the key cannot sign. `ssh` has the same problems while
/// it connects, also from a hook, but it says so in other words: those are not about signing.
pub(crate) fn failure(details: &str) -> Option<String> {
    details.split(['\n', '\r']).find_map(|line| {
        if line.contains("Couldn't sign message") && line.contains("agent refused operation") {
            Some(app_error!("signing.error.agentRefused"))
        // Git puts its own "error:", in the user's language, before what the signing program says.
        } else if line.contains(LOCKED) && !line.starts_with("Load key") {
            Some(app_error!("signing.error.keyLocked"))
        } else {
            None
        }
    })
}

/// The key that signs: a private key file or the public half of one held by an agent.
struct Signer {
    key_file: String,
    program: String,
}

impl Signer {
    fn new(key_file: &str, agent: Option<&str>, socket: Option<&str>) -> Result<Self, String> {
        let program = match agent {
            Some(key) => crate::ssh_agent::save_sign_program(Path::new(key_file), key, socket.unwrap_or_default())?,
            // Explicit, because the user's own program may know only the keys of one agent.
            None => "ssh-keygen".to_owned(),
        };
        Ok(Self { key_file: key_file.to_owned(), program })
    }

    fn apply(&self, scope: &[&str]) -> Result<(), String> {
        if value(scope, ORIGINAL)?.is_none() {
            let original = OPTIONS.iter().map(|option| value(scope, option)).collect::<Result<Vec<_>, _>>()?;
            let original = serde_json::to_string(&original).map_err(|error| error.to_string())?;
            set_value(scope, ORIGINAL, Some(&original))?;
        }
        for (option, value) in OPTIONS.iter().zip(["ssh", &self.key_file, &self.program, "true"]) {
            set_value(scope, option, Some(value))?;
        }
        set_value(scope, PAUSED, None)
    }
}

fn restore(scope: &[&str]) -> Result<(), String> {
    let Some(original) = value(scope, ORIGINAL)? else { return Ok(()) };
    let original: [Option<String>; 4] =
        serde_json::from_str(&original).map_err(|_| app_error!("identity.error.originalConfigInvalid"))?;
    for (option, value) in OPTIONS.iter().zip(&original) {
        set_value(scope, option, value.as_deref())?;
    }
    set_value(scope, ORIGINAL, None)
}

/// Signing follows the account: with its key, or off when it has none.
pub(crate) fn follow_account(
    scope: &[&str],
    email: Option<&str>,
    key: Option<&str>,
    agent: Option<&str>,
    socket: Option<&str>,
    agent_keys: &Path,
) -> Result<(), String> {
    if value(scope, ORIGINAL)?.is_none() {
        return Ok(());
    }
    let mut check = scope.to_vec();
    check.push("--type=bool");
    if value(&check, "commit.gpgSign")?.as_deref() != Some("true") {
        // Turned off outside Gitilla: it stays off.
        let off = value(scope, "commit.gpgSign")?;
        restore(scope)?;
        return set_value(scope, "commit.gpgSign", off.as_deref());
    }
    let Some(key) = key else { return restore(scope) };
    // The key in use is not tried again, so that its account can always be applied.
    if agent.is_none() && value(scope, "user.signingKey")?.as_deref() != Some(key) {
        check_key_file(key)?;
    }
    trust(agent_keys, email, key)?;
    Signer::new(key, agent, socket)?.apply(scope)
}

/// Before signing, follows a key that moved to another agent. A failure is left to Git, which
/// says why it cannot sign.
#[cfg(unix)]
pub(crate) fn prepare(root: &Path) {
    let prepare = || -> Result<(), String> {
        if local_value(root, ORIGINAL)?.is_none() || !enabled(root)? {
            return Ok(());
        }
        let Some(key_file) = local_value(root, "gitilla.accountSshKey")? else { return Ok(()) };
        let Some(key) = agent_key(root, Some(&key_file))? else { return Ok(()) };
        let last = local_value(root, "gitilla.accountSshAgentSocket")?.unwrap_or_default();
        let Some(socket) = crate::ssh_agent::find_from(&last, &key) else { return Ok(()) };
        crate::ssh_agent::save_sign_program(Path::new(&key_file), &key, &socket)?;
        if socket != last {
            crate::git_identity::remember_agent(root, &socket);
        }
        Ok(())
    };
    let _ = prepare();
}

#[cfg(not(unix))]
pub(crate) fn prepare(_: &Path) {}

/// Remembers the key as one of the user's, so that its signatures are verified and not just seen.
fn trust(agent_keys: &Path, email: Option<&str>, key_file: &str) -> Result<(), String> {
    // The address is a pattern in this file: one with special characters is not worth trusting.
    let Some(email) = email.filter(|email| {
        !email.is_empty() && email.chars().all(|c| c.is_alphanumeric() || "@._+-'=/".contains(c))
    }) else { return Ok(()) };
    let Some(key) = crate::ssh_agent::public_key_of(Path::new(key_file)) else { return Ok(()) };
    let line = format!("{email} namespaces=\"git\" {key}");
    let path = agent_keys.join(ALLOWED_SIGNERS);
    let failed = |error: std::io::Error| app_error!("identity.error.agentKeySaveFailed", error = error);
    // The keys already there stay, even next to something that is not text.
    let mut content = match fs::read(&path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(failed(error)),
    };
    if content.split(|byte| *byte == b'\n').any(|known| known == line.as_bytes()) {
        return Ok(());
    }
    if content.last().is_some_and(|byte| *byte != b'\n') {
        content.push(b'\n');
    }
    content.extend_from_slice(line.as_bytes());
    content.push(b'\n');
    crate::ssh_agent::replace_file(&path, &content, 0o600).map_err(failed)
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Signature {
    pub id: String,
    /// "verified", "other" (the key is trusted, but not for the author and the committer), "unknown"
    /// (valid, but the key is not a known one), "unchecked" (this computer cannot check it),
    /// "expired", "revoked" or "bad".
    pub status: &'static str,
    pub signer: String,
    pub key: String,
}

/// Signatures of `ids`; commits without one are left out.
pub fn signatures(path: &Path, ids: &[String], agent_keys: &Path) -> Result<Vec<Signature>, String> {
    if ids.len() > MAX_COMMITS || ids.iter().any(|id| !matches!(id.len(), 40 | 64) || !id.bytes().all(|b| b.is_ascii_hexdigit())) {
        return Err(app_error!("commitDetails.error.invalidSha"));
    }
    let failed = |output: &std::process::Output| app_error!("signing.error.readFailed", error = String::from_utf8_lossy(&output.stderr).trim());
    let output = git_with_stdin(path, &["cat-file", "--batch"], lines(ids).as_bytes())?;
    if !output.status.success() {
        return Err(failed(&output));
    }
    // Checking starts a program for each signature, so only for the commits that have one.
    let signed = signed_commits(&output.stdout);
    if signed.is_empty() {
        return Ok(Vec::new());
    }
    let signers = allowed_signers(path, agent_keys)?;
    let option = format!("gpg.ssh.allowedSignersFile={}", signers.path().to_string_lossy());
    let mut args = vec!["-c", &option];
    // Some Git clients leave the option empty, and then Git has no program to check with.
    if repository_value(path, "gpg.ssh.program", false)?.is_some_and(|program| program.is_empty()) {
        args.extend(["-c", "gpg.ssh.program=ssh-keygen"]);
    }
    args.extend(["log", "--no-walk", "--stdin", "-z", "--no-show-signature", "--format=%H%x00%G?%x00%GS%x00%GK%x00%ae%x00%ce%x00%GF%x00%GG", "--"]);
    let ids: Vec<String> = signed.iter().map(|(id, _)| id.clone()).collect();
    let output = git_with_stdin(path, &args, lines(&ids).as_bytes())?;
    if !output.status.success() {
        // A broken signing configuration must not hide which commits are signed.
        let unchecked = |id| Signature { id, status: "unchecked", signer: String::new(), key: String::new() };
        return Ok(ids.into_iter().map(unchecked).collect());
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let fields: Vec<&str> = text.split('\0').collect();
    let ssh: HashMap<String, bool> = signed.into_iter().collect();
    let trusted = fs::read(signers.path()).unwrap_or_default();
    let trusted = String::from_utf8_lossy(&trusted);
    let mut owners: HashMap<&str, Vec<String>> = HashMap::new();
    let mut found = Vec::new();
    for commit in fields.chunks_exact(8) {
        let [id, status, signer, key, author, committer, fingerprint, details] = commit else { continue };
        let ssh = ssh.get(*id).copied().unwrap_or_default();
        let status = match *status {
            "G" => {
                if !owners.contains_key(fingerprint) {
                    owners.insert(fingerprint, if ssh { ssh_owners(&trusted, fingerprint) } else { gpg_owners(path, fingerprint)? });
                }
                let owned = |email: &str| {
                    if ssh {
                        // Git names one owner of the key, which may have more.
                        owner_matches(signer, email) || owners[fingerprint].iter().any(|patterns| owner_matches(patterns, email))
                    } else {
                        // Here the name given by Git may be one that nobody certified.
                        !email.is_empty() && owners[fingerprint].iter().any(|owner| owner.eq_ignore_ascii_case(email))
                    }
                };
                if owned(author) && owned(committer) { "verified" } else { "other" }
            }
            "U" => "unknown",
            "X" | "Y" => "expired",
            "R" => "revoked",
            // Git also says so when the program that checks is missing or stops.
            "B" if ssh && !details.contains("Could not verify signature") => "unchecked",
            "B" => "bad",
            _ => "unchecked",
        };
        found.push(Signature { id: (*id).to_owned(), status, signer: (*signer).to_owned(), key: (*key).to_owned() });
    }
    Ok(found)
}

/// Whether `email` is in a list of patterns as those of the trusted keys: `*`, `?` and `!`.
fn owner_matches(patterns: &str, email: &str) -> bool {
    fn matches(pattern: &[u8], text: &[u8]) -> bool {
        match (pattern.first(), text.first()) {
            (None, None) => true,
            (Some(b'*'), _) => matches(&pattern[1..], text) || (!text.is_empty() && matches(pattern, &text[1..])),
            (Some(b'?'), Some(_)) => matches(&pattern[1..], &text[1..]),
            (Some(a), Some(b)) => a.eq_ignore_ascii_case(b) && matches(&pattern[1..], &text[1..]),
            _ => false,
        }
    }
    let mut found = false;
    for pattern in patterns.split(',') {
        match pattern.strip_prefix('!') {
            Some(pattern) if matches(pattern.as_bytes(), email.as_bytes()) => return false,
            Some(_) => (),
            None => found |= matches(pattern.as_bytes(), email.as_bytes()),
        }
    }
    found && !email.is_empty()
}

/// Everyone the list of trusted keys gives the key to.
fn ssh_owners(trusted: &str, fingerprint: &str) -> Vec<String> {
    trusted
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.starts_with('#') {
                return None;
            }
            let (owner, rest) = match line.strip_prefix('"') {
                Some(line) => line.split_once('"')?,
                None => line.split_once([' ', '\t'])?,
            };
            let words: Vec<&str> = rest.split_whitespace().collect();
            let key = words.windows(2).position(|pair| {
                crate::ssh_agent::is_public_key(&pair.join(" ")) && crate::ssh_agent::fingerprint(pair[1]) == fingerprint
            })?;
            // Only the checking program knows if a limited key was good for the commit.
            let options = words[..key].join(" ").to_ascii_lowercase();
            (options.is_empty() || options == "namespaces=\"git\"").then(|| owner.to_owned())
        })
        .collect()
}

/// Addresses of a GnuPG key that are trusted as much as Git asks for.
fn gpg_owners(root: &Path, key: &str) -> Result<Vec<String>, String> {
    let mut program = None;
    for option in ["gpg.openpgp.program", "gpg.program"] {
        program = program.or(repository_value(root, option, false)?.filter(|program| !program.is_empty()));
    }
    let mut command = Command::new(program.as_deref().unwrap_or("gpg"));
    command.args(["--batch", "--with-colons", "--list-keys", "--", key]);
    let Ok(output) = crate::ssh_agent::run(&mut command, TRIAL) else { return Ok(Vec::new()) };
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split(':').collect();
            if fields[0] != "uid" || !["m", "f", "u"].contains(fields.get(1)?) {
                return None;
            }
            let name = fields.get(9)?;
            Some(name.rsplit_once('<').map_or(*name, |(_, email)| email.trim_end_matches('>')).to_owned())
        })
        .collect())
}

fn lines(ids: &[String]) -> String {
    ids.iter().map(|id| format!("{id}\n")).collect()
}

/// Commits with a signature header in the output of `cat-file --batch`, and whether it is an SSH one.
fn signed_commits(mut batch: &[u8]) -> Vec<(String, bool)> {
    let mut signed = Vec::new();
    while let Some(end) = batch.iter().position(|byte| *byte == b'\n') {
        let header = String::from_utf8_lossy(&batch[..end]).into_owned();
        batch = &batch[end + 1..];
        let mut header = header.split(' ');
        let (id, kind) = (header.next().unwrap_or_default(), header.next());
        // A commit that is no longer there has no content.
        let Some(size) = header.next().and_then(|size| size.parse::<usize>().ok()) else { continue };
        let Some(content) = batch.get(..size) else { break };
        let mut headers = content.split(|byte| *byte == b'\n').take_while(|line| !line.is_empty());
        // Git checks only the header for the ids of the repository: the other may say anything.
        let header: &[u8] = if id.len() == 64 { b"gpgsig-sha256 " } else { b"gpgsig " };
        let signature = headers.find_map(|line| line.strip_prefix(header));
        if let Some(signature) = signature.filter(|_| kind == Some("commit")) {
            signed.push((id.to_owned(), signature.starts_with(b"-----BEGIN SSH SIGNATURE-----")));
        }
        batch = batch.get(size + 1..).unwrap_or_default();
    }
    signed
}

/// The user's own list of trusted keys, if any, together with the keys used from Gitilla.
fn allowed_signers(root: &Path, agent_keys: &Path) -> Result<tempfile::NamedTempFile, String> {
    let own = git(root, &["config", "--type=path", "--get", "gpg.ssh.allowedSignersFile"])?;
    let own = String::from_utf8_lossy(&own.stdout).trim_end_matches('\n').to_owned();
    let mut files: HashSet<PathBuf> = HashSet::from([agent_keys.join(ALLOWED_SIGNERS)]);
    if !own.is_empty() {
        files.insert(root.join(own));
    }
    let write = || {
        let mut merged = tempfile::NamedTempFile::new()?;
        for file in &files {
            merged.write_all(&fs::read(file).unwrap_or_default())?;
            merged.write_all(b"\n")?;
        }
        merged.flush()?;
        std::io::Result::Ok(merged)
    };
    write().map_err(|error| app_error!("signing.error.readFailed", error = error))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::{
        git_identity::{GitAccount, apply_account},
        ssh_agent::{KEY_FOLDER, tests::{AGENTS, NO_SOCKET}},
        test_support::Fixture,
    };
    use std::process::{Child, Command, Stdio};

    struct Lab {
        f: Fixture,
        folder: tempfile::TempDir,
    }

    impl Lab {
        fn new(label: &str) -> Self {
            let f = Fixture::new(label);
            // Whatever the computer that runs the tests has in its own configuration.
            for option in ["user.signingKey", "gpg.ssh.allowedSignersFile", "gpg.ssh.defaultKeyCommand"] {
                f.run(&["config", option, ""]);
            }
            Self { f, folder: tempfile::tempdir().unwrap() }
        }

        fn keys(&self) -> PathBuf {
            self.folder.path().join("with space").join(KEY_FOLDER)
        }

        fn key(&self, name: &str) -> String {
            let path = self.folder.path().join(name);
            let made = Command::new("ssh-keygen").args(["-q", "-t", "ed25519", "-N", "", "-C", name, "-f"]).arg(&path).status().unwrap();
            assert!(made.success());
            path.to_str().unwrap().to_owned()
        }

        fn apply(&self, account: Option<&GitAccount>) {
            apply_account(&self.f.0, account, &self.keys()).unwrap();
        }

        fn set(&self, enabled: bool) -> Signing {
            set_enabled(&self.f.0, enabled, &self.keys()).unwrap()
        }

        fn commit(&self, name: &str) -> String {
            self.f.write(name, name);
            self.f.run(&["add", name]);
            crate::commit::create_commit(&self.f.0, name, "", false).unwrap().id
        }

        fn signature(&self, id: &str) -> Option<Signature> {
            signatures(&self.f.0, &[id.to_owned()], &self.keys()).unwrap().pop()
        }

        fn option(&self, name: &str) -> Option<String> {
            local_value(&self.f.0, name).unwrap()
        }
    }

    fn account(key: &str) -> GitAccount {
        GitAccount { id: "me".into(), name: "Me".into(), email: "me@example.invalid".into(), ssh_key_path: key.into(), ..Default::default() }
    }

    fn signing(enabled: bool, source: Option<&'static str>) -> Signing {
        Signing { enabled, source }
    }

    struct Agent(Child, PathBuf);
    impl Agent {
        fn start(socket: PathBuf, key: &str) -> Self {
            Self::start_with(socket, &["-q", key])
        }

        fn start_with(socket: PathBuf, add: &[&str]) -> Self {
            // Nobody approves the keys that ask for it.
            let child = Command::new("ssh-agent").env("SSH_ASKPASS", "false").env("SSH_ASKPASS_REQUIRE", "force").arg("-D").arg("-a").arg(&socket).stdout(Stdio::null()).spawn().unwrap();
            let agent = Self(child, socket);
            for _ in 0..200 {
                if agent.1.exists() { break; }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let added = Command::new("ssh-add").args(add).stderr(Stdio::null()).env("SSH_AUTH_SOCK", &agent.1).status().unwrap();
            assert!(added.success());
            agent
        }
    }
    impl Drop for Agent {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    fn the_key_of_the_account_signs_and_turning_it_off_restores_the_options() {
        let lab = Lab::new("sign-file");
        assert_eq!(status(&lab.f.0).unwrap(), signing(false, None));
        assert!(set_enabled(&lab.f.0, true, &lab.keys()).unwrap_err().contains("signing.error.noKey"));
        lab.f.run(&["config", "gpg.format", "openpgp"]);
        let key = lab.key("first");
        lab.apply(Some(&account(&key)));
        let plain = lab.commit("plain");
        assert_eq!(lab.signature(&plain), None);

        assert_eq!(lab.set(true), signing(true, Some("account")));
        let signed = lab.commit("signed");
        let signature = lab.signature(&signed).unwrap();
        assert_eq!((signature.status, signature.signer.as_str()), ("verified", "me@example.invalid"));
        assert!(signature.key.starts_with("SHA256:"), "{signature:?}");
        assert_eq!(signatures(&lab.f.0, &[plain, signed.clone()], &lab.keys()).unwrap().len(), 1);

        // Another account signs with its own key, and the first one stays trusted.
        let second = lab.key("second");
        lab.apply(Some(&account(&second)));
        assert_eq!(lab.option("user.signingKey").as_deref(), Some(second.as_str()));
        let other = lab.commit("other");
        assert_eq!(lab.signature(&other).unwrap().status, "verified");
        assert_eq!(lab.signature(&signed).unwrap().status, "verified");
        // Elsewhere nobody knows the key.
        let elsewhere = signatures(&lab.f.0, &[other], lab.folder.path()).unwrap();
        assert_eq!(elsewhere[0].status, "unknown");

        assert_eq!(lab.set(false), signing(false, Some("account")));
        assert_eq!(lab.option("gpg.format").as_deref(), Some("openpgp"));
        assert_eq!(lab.option("user.signingKey").as_deref(), Some(""));
        assert_eq!(lab.option("gpg.ssh.program"), None);
        assert_eq!(lab.option(ORIGINAL), None);
        lab.f.run(&["config", "gpg.ssh.program", ""]);
        assert_eq!(lab.signature(&signed).unwrap().status, "verified");
        // A program that cannot check says nothing about the signature.
        lab.f.run(&["config", "gpg.ssh.program", "false"]);
        assert_eq!(lab.signature(&signed).unwrap().status, "unchecked");
        let unsigned = lab.commit("unsigned");
        assert_eq!(lab.signature(&unsigned), None);
    }

    #[test]
    fn signing_stops_with_an_account_without_a_key_or_without_an_account() {
        let lab = Lab::new("sign-accounts");
        let key = lab.key("key");
        for next in [Some(account("")), None] {
            lab.apply(Some(&account(&key)));
            lab.set(true);
            lab.apply(next.as_ref());
            assert_eq!(status(&lab.f.0).unwrap(), signing(false, None));
            assert_eq!(lab.option("gpg.format"), None);
        }
    }

    #[test]
    fn the_users_own_setup_is_paused_and_resumed_as_it_was() {
        let lab = Lab::new("sign-own");
        let (own, key) = (lab.key("own"), lab.key("key"));
        for (option, value) in [("gpg.format", "ssh"), ("user.signingKey", own.as_str()), ("gpg.ssh.program", "ssh-keygen"), ("commit.gpgSign", "yes")] {
            lab.f.run(&["config", option, value]);
        }
        lab.apply(Some(&account(&key)));
        assert_eq!(status(&lab.f.0).unwrap(), signing(true, Some("git")));
        assert_eq!(lab.set(false), signing(false, Some("git")));
        assert_eq!(lab.set(true), signing(true, Some("git")));
        assert_eq!(lab.option("user.signingKey").as_deref(), Some(own.as_str()));
        assert_eq!(lab.option(PAUSED), None);
        let id = lab.commit("own");
        assert_eq!(lab.signature(&id).unwrap().status, "unknown");
        // The user's list of trusted keys counts too.
        let public = fs::read_to_string(format!("{own}.pub")).unwrap();
        let list = lab.folder.path().join("signers");
        fs::write(&list, format!("colleague@example.invalid {public}")).unwrap();
        lab.f.run(&["config", "gpg.ssh.allowedSignersFile", list.to_str().unwrap()]);
        let signature = lab.signature(&id).unwrap();
        assert_eq!((signature.status, signature.signer.as_str()), ("other", "colleague@example.invalid"));
        // The same key can belong to the author too, on another line.
        let mut lines = fs::read_to_string(&list).unwrap();
        lines.push_str(&format!("\n\"!you@example.invalid,*@Example.invalid\" namespaces=\"git\" {public}"));
        fs::write(&list, lines).unwrap();
        assert_eq!(lab.signature(&id).unwrap().status, "verified");
        // The author and who made the commit both count.
        lab.f.run(&["commit", "-q", "--allow-empty", "-m", "foreign", "--author", "You <you@example.invalid>"]);
        let foreign = lab.f.run(&["rev-parse", "HEAD"]);
        assert_eq!(lab.signature(&foreign).unwrap().status, "other");
    }

    #[test]
    fn owners_of_a_trusted_key_follow_the_patterns_of_ssh() {
        for (patterns, email, expected) in [
            ("me@x.it", "ME@X.it", true),
            ("you@x.it,me@x.it", "me@x.it", true),
            ("*@x.it", "me@x.it", true),
            ("m?@x.it", "me@x.it", true),
            ("*@x.it,!me@x.it", "me@x.it", false),
            ("me@x.it", "me@x.ita", false),
            ("*", "", false),
        ] {
            assert_eq!(owner_matches(patterns, email), expected, "{patterns} {email}");
        }
    }

    #[test]
    fn commented_lines_trust_nobody() {
        let data = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
        let list = format!("#old@x.it,you@x.it ssh-ed25519 {data}\n  # you@x.it ssh-ed25519 {data}\nme@x.it ssh-ed25519 {data}\n");
        assert_eq!(ssh_owners(&list, &crate::ssh_agent::fingerprint(data)), ["me@x.it"]);
    }

    #[test]
    fn an_agent_without_a_socket_signs_too() {
        // As on Windows, where all agents share a named pipe.
        let lab = Lab::new("sign-no-socket");
        let sockets = tempfile::Builder::new().prefix("gs").tempdir_in("/tmp").unwrap();
        let key = lab.key("key");
        let agent = Agent::start(sockets.path().join("a"), &key);
        AGENTS.set(Some(vec![Some(agent.1.clone())]));
        NO_SOCKET.set(true);
        let public = crate::ssh_agent::public_key_of(Path::new(&key)).unwrap();
        lab.apply(Some(&GitAccount { ssh_agent: true, ssh_agent_key: public, ..account("") }));
        assert_eq!(lab.set(true), signing(true, Some("account")));
        lab.set(false);
        AGENTS.set(Some(Vec::new()));
        assert!(set_enabled(&lab.f.0, true, &lab.keys()).unwrap_err().contains("identity.error.agentKeyMissing"));
    }

    #[test]
    fn signing_without_a_chosen_key_can_be_turned_on_again() {
        let lab = Lab::new("sign-default-key");
        lab.f.run(&["config", "commit.gpgSign", "true"]);
        assert_eq!(lab.set(false), signing(false, Some("git")));
        assert_eq!(lab.set(true), signing(true, Some("git")));
    }

    #[test]
    fn signing_turned_off_in_the_terminal_stays_off_with_another_account() {
        let lab = Lab::new("sign-terminal-off");
        lab.apply(Some(&account(&lab.key("first"))));
        lab.set(true);
        lab.f.run(&["config", "commit.gpgSign", "no"]);
        lab.apply(Some(&account(&lab.key("second"))));
        assert_eq!(status(&lab.f.0).unwrap(), signing(false, Some("account")));
        assert_eq!(lab.option("gpg.format"), None);
        assert_eq!(lab.set(true), signing(true, Some("account")));
    }

    #[test]
    fn a_key_with_a_passphrase_is_refused_before_it_stops_every_commit() {
        let lab = Lab::new("sign-passphrase");
        let key = lab.key("key");
        let locked = Command::new("ssh-keygen").args(["-q", "-p", "-P", "", "-N", "secret", "-f", &key]).stdout(Stdio::null()).status().unwrap();
        assert!(locked.success());
        lab.apply(Some(&account(&key)));
        let error = set_enabled(&lab.f.0, true, &lab.keys()).unwrap_err();
        assert!(error.contains("signing.error.keyLocked"), "{error}");
        assert_eq!(status(&lab.f.0).unwrap(), signing(false, Some("account")));
    }

    #[test]
    fn only_signing_failures_are_explained_as_such() {
        assert!(failure("error: Signing file x\nCouldn't sign message (signer): agent refused operation?\r\n").unwrap().contains("agentRefused"));
        assert!(failure("errore: Load key \"k\": incorrect passphrase supplied to decrypt private key?").unwrap().contains("keyLocked"));
        for connection in [
            "sign_and_send_pubkey: signing failed for ED25519 \"k\" from agent: agent refused operation\ngit@example.invalid: Permission denied (publickey).",
            "Load key \"k\": incorrect passphrase supplied to decrypt private key\r\nPermission denied (publickey).",
        ] {
            assert_eq!(failure(connection), None);
        }
    }

    #[test]
    fn an_account_whose_key_has_a_passphrase_is_refused_while_signing() {
        let lab = Lab::new("sign-switch-passphrase");
        let (first, second) = (lab.key("first"), lab.key("second"));
        lab.apply(Some(&account(&first)));
        lab.set(true);
        for key in [&first, &second] {
            assert!(Command::new("ssh-keygen").args(["-q", "-p", "-P", "", "-N", "secret", "-f", key]).stdout(Stdio::null()).status().unwrap().success());
        }
        let error = apply_account(&lab.f.0, Some(&account(&second)), &lab.keys()).unwrap_err();
        assert!(error.contains("signing.error.keyLocked"), "{error}");
        assert_eq!(lab.option("gitilla.accountSshKey").as_deref(), Some(first.as_str()));
        assert_eq!(lab.option("user.signingKey").as_deref(), Some(first.as_str()));
        lab.apply(Some(&account(&first)));
    }

    #[test]
    fn trusting_a_key_keeps_a_list_that_is_not_text() {
        let lab = Lab::new("sign-list");
        let list = lab.keys().join(ALLOWED_SIGNERS);
        fs::create_dir_all(lab.keys()).unwrap();
        fs::write(&list, b"# caff\xe8\nold@example.invalid ssh-ed25519 AAAA").unwrap();
        lab.apply(Some(&account(&lab.key("key"))));
        lab.set(true);
        assert!(fs::read(&list).unwrap().starts_with(b"# caff\xe8\nold@example.invalid ssh-ed25519 AAAA\nme@example.invalid "));
        let id = lab.commit("signed");
        assert_eq!(lab.signature(&id).unwrap().status, "verified");
    }

    #[test]
    fn a_squash_stopped_by_a_refused_signature_still_squashes() {
        let lab = Lab::new("sign-squash");
        lab.apply(Some(&account(&lab.key("key"))));
        lab.set(true);
        let base = lab.commit("base");
        let ids: Vec<String> = ["one", "two", "three", "four"].iter().map(|name| lab.commit(name)).collect();
        let head = ids[3].clone();
        let counter = lab.folder.path().join("left");
        let program = lab.folder.path().join("limited");
        // Signs as many times as the file says, then refuses.
        fs::write(&program, format!("#!/bin/sh\ncase \"$*\" in *\"-Y sign\"*)\n  left=$(cat '{0}')\n  if [ \"$left\" = 0 ]; then echo \"Couldn't sign message (signer): agent refused operation\" >&2; exit 1; fi\n  echo $((left - 1)) > '{0}';;\nesac\nexec ssh-keygen \"$@\"\n", counter.display())).unwrap();
        fs::set_permissions(&program, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
        lab.f.run(&["config", "gpg.ssh.program", program.to_str().unwrap()]);
        let rebase = |action: &str, actions: &[&str]| {
            let actions: Vec<String> = actions.iter().map(|action| (*action).to_owned()).collect();
            crate::sequencer::run_rebase(&lab.f.0, action, &base, &ids, &head, "main", true, &actions).unwrap()
        };
        let result = || lab.f.run(&["log", "--format=%T %B", &format!("{base}..HEAD")]);
        for actions in [["pick", "squash", "pick", "pick"], ["pick", "squash", "squash", "pick"], ["pick", "pick", "squash", "squash"]] {
            fs::write(&counter, "99").unwrap();
            assert!(!rebase("start", &actions).active);
            let expected = result();
            for signatures in 0..3 {
                lab.f.run(&["reset", "-q", "--hard", &head]);
                fs::write(&counter, signatures.to_string()).unwrap();
                let mut state = rebase("start", &actions);
                // Refused again, then allowed once at a time.
                if state.active {
                    state = rebase("continue", &[]);
                    assert!(state.active && state.detail.contains("signing.error.agentRefused"), "{state:?}");
                }
                for _ in 0..8 {
                    if !state.active { break; }
                    fs::write(&counter, "1").unwrap();
                    state = rebase("continue", &[]);
                }
                assert!(!state.active, "{state:?}");
                assert_eq!(result(), expected, "{actions:?} after {signatures}");
            }
            lab.f.run(&["reset", "-q", "--hard", &head]);
        }
    }

    #[test]
    fn a_gnupg_key_speaks_only_for_its_certified_addresses() {
        // A stand-in for GnuPG: the key names first an address that nobody certified.
        let lab = Lab::new("sign-gpg");
        let program = lab.folder.path().join("gpg");
        let print = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        fs::write(&program, format!("#!/bin/sh\ncase \"$*\" in\n*--list-keys*) printf 'uid:-::::::::*:\\nuid:-::::::::V <victim@example.invalid>:\\nuid:f::::::::Me <me@example.invalid>:\\n';;\n*--verify*) printf '[GNUPG:] GOODSIG AAAAAAAAAAAAAAAA *\\n[GNUPG:] VALIDSIG {print} 2027-01-01 1 0 4 0 22 10 00 {print}\\n[GNUPG:] TRUST_FULLY 0 pgp\\n';;\n*) cat > /dev/null; printf '\\n[GNUPG:] SIG_CREATED D\\n' >&2; printf -- '-----BEGIN PGP SIGNATURE-----\\n\\nAAAA\\n-----END PGP SIGNATURE-----\\n';;\nesac\n")).unwrap();
        fs::set_permissions(&program, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
        for (option, value) in [("gpg.format", "openpgp"), ("gpg.program", program.to_str().unwrap()), ("user.signingKey", "A"), ("commit.gpgSign", "true")] {
            lab.f.run(&["config", option, value]);
        }
        for (email, expected) in [("me@example.invalid", "verified"), ("victim@example.invalid", "other"), ("else@example.invalid", "other")] {
            lab.f.run(&["config", "user.email", email]);
            let id = lab.commit(email);
            assert_eq!(lab.signature(&id).unwrap().status, expected, "{email}");
            // An SSH signature for the other kind of repository, which Git ignores, changes nothing.
            let raw = String::from_utf8(git(&lab.f.0, &["cat-file", "commit", &id]).unwrap().stdout).unwrap();
            let forged = raw.replacen("gpgsig ", "gpgsig-sha256 -----BEGIN SSH SIGNATURE-----\n -----END SSH SIGNATURE-----\ngpgsig ", 1);
            let output = git_with_stdin(&lab.f.0, &["hash-object", "-t", "commit", "-w", "--stdin"], forged.as_bytes()).unwrap();
            let forged = String::from_utf8(output.stdout).unwrap().trim().to_owned();
            assert_eq!(lab.signature(&forged).unwrap().status, expected, "{email}");
        }
    }

    #[test]
    fn a_key_that_cannot_sign_without_its_public_half_is_refused() {
        let lab = Lab::new("sign-pem");
        let key = lab.folder.path().join("key.pem").to_str().unwrap().to_owned();
        assert!(Command::new("ssh-keygen").args(["-q", "-t", "ecdsa", "-m", "PEM", "-N", "", "-f", &key]).status().unwrap().success());
        let (public, saved) = (format!("{key}.pub"), format!("{key}.saved"));
        fs::rename(&public, &saved).unwrap();
        lab.apply(Some(&account(&key)));
        let error = set_enabled(&lab.f.0, true, &lab.keys()).unwrap_err();
        assert!(error.contains("signing.error.noPublicKey") && error.contains("key.pem.pub"), "{error}");
        assert_eq!(status(&lab.f.0).unwrap(), signing(false, Some("account")));
        fs::rename(&saved, &public).unwrap();
        lab.set(true);
        let id = lab.commit("signed");
        assert_eq!(lab.signature(&id).unwrap().status, "verified");
    }

    #[test]
    fn a_rebase_stopped_by_a_refused_signature_keeps_a_recreated_ignored_file() {
        let lab = Lab::new("sign-rebase-ignored");
        lab.apply(Some(&account(&lab.key("key"))));
        lab.set(true);
        let base = lab.commit(".env");
        lab.f.run(&["rm", "-q", "--cached", ".env"]);
        lab.f.write(".gitignore", ".env\n");
        lab.f.run(&["add", ".gitignore"]);
        lab.f.run(&["commit", "-q", "-m", "ignore"]);
        let head = lab.f.run(&["rev-parse", "HEAD"]);
        fs::remove_file(lab.f.0.join(".env")).unwrap();
        lab.f.run(&["switch", "-q", "-c", "onto", &base]);
        let onto = lab.commit("onto");
        lab.f.run(&["switch", "-q", "main"]);
        let rebase = |action: &str| crate::sequencer::run_rebase(&lab.f.0, action, &onto, &[], &head, "main", false, &[]);
        lab.f.run(&["config", "gpg.ssh.program", "false"]);
        assert!(rebase("start").unwrap().active);
        lab.f.run(&["config", "gpg.ssh.program", "ssh-keygen"]);
        lab.f.write(".env", "mine");
        // Since Git 2.56 the commit is not in the list again: continuing makes it from what is staged.
        let todo = fs::read_to_string(lab.f.0.join(".git/rebase-merge/git-rebase-todo")).unwrap();
        if todo.starts_with("pick ") {
            let error = rebase("continue").map(|state| state.detail).unwrap_err();
            assert!(error.contains("rebase.error.recreatedFile") && error.contains(".env"), "{error}");
            assert_eq!(fs::read_to_string(lab.f.0.join(".env")).unwrap(), "mine");
            // Out of the way, the rebase goes on.
            let aside = lab.folder.path().join(".env");
            fs::rename(lab.f.0.join(".env"), &aside).unwrap();
            assert!(!rebase("continue").unwrap().active);
            fs::rename(&aside, lab.f.0.join(".env")).unwrap();
        } else {
            assert!(!rebase("continue").unwrap().active);
        }
        assert_eq!(fs::read_to_string(lab.f.0.join(".env")).unwrap(), "mine");
        assert_eq!(lab.signature(&lab.f.run(&["rev-parse", "HEAD"])).unwrap().status, "verified");
        assert_eq!(lab.f.run(&["log", "--format=%s", "-2"]), "ignore\nonto");
    }

    #[test]
    fn a_rebase_stopped_by_a_refused_signature_continues_without_losing_changes() {
        let lab = Lab::new("sign-rebase");
        lab.apply(Some(&account(&lab.key("key"))));
        lab.set(true);
        let base = lab.commit("base");
        lab.commit("one");
        let head = lab.commit("two");
        lab.f.run(&["switch", "-q", "-c", "onto", &base]);
        let onto = lab.commit("onto");
        lab.f.run(&["switch", "-q", "main"]);
        let rebase = |action: &str| crate::sequencer::run_rebase(&lab.f.0, action, &onto, &[], &head, "main", false, &[]).unwrap();
        let refuse = lab.folder.path().join("refuse");
        fs::write(&refuse, "#!/bin/sh\necho \"Couldn't sign message (signer): agent refused operation\" >&2\nexit 1\n").unwrap();
        fs::set_permissions(&refuse, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
        lab.f.run(&["config", "gpg.ssh.program", refuse.to_str().unwrap()]);
        let state = rebase("start");
        assert!(state.active && state.detail.contains("signing.error.agentRefused"), "{state:?}");
        assert!(rebase("continue").detail.contains("signing.error.agentRefused"));
        lab.f.run(&["config", "gpg.ssh.program", "ssh-keygen"]);
        // Other changes are never dropped.
        lab.f.write("one", "mine");
        assert!(rebase("continue").active);
        assert_eq!(fs::read_to_string(lab.f.0.join("one")).unwrap(), "mine");
        lab.f.write("one", "one");
        assert!(!rebase("continue").active);
        assert_eq!(lab.f.run(&["log", "--format=%s", "-3"]), "two\none\nonto");
        for commit in ["HEAD", "HEAD~1"] {
            assert_eq!(lab.signature(&lab.f.run(&["rev-parse", commit])).unwrap().status, "verified");
        }
    }

    #[test]
    fn a_key_held_by_an_agent_signs_and_is_followed_to_another_agent() {
        let lab = Lab::new("sign-agent");
        // Sockets have short paths.
        let sockets = tempfile::Builder::new().prefix("gs").tempdir_in("/tmp").unwrap();
        let key = lab.key("key");
        let public = crate::ssh_agent::public_key_of(Path::new(&key)).unwrap();
        let first = Agent::start(sockets.path().join("a"), &key);
        AGENTS.set(Some(vec![Some(first.1.clone())]));
        let account = GitAccount { ssh_agent: true, ssh_agent_key: public, ..account("") };
        lab.apply(Some(&account));
        lab.set(true);
        // Only the agent can sign now.
        fs::remove_file(&key).unwrap();
        let signed = lab.commit("signed");
        assert_eq!(lab.signature(&signed).unwrap().status, "verified");
        // Git outside Gitilla signs with the same options.
        lab.f.commit("terminal");
        let terminal = lab.f.run(&["rev-parse", "HEAD"]);
        assert_eq!(lab.signature(&terminal).unwrap().status, "verified");

        let moved = lab.key("moved");
        drop(first);
        let second = Agent::start(sockets.path().join("b"), &moved);
        AGENTS.set(Some(vec![Some(second.1.clone())]));
        lab.f.write("missing", "");
        lab.f.run(&["add", "missing"]);
        assert!(crate::commit::create_commit(&lab.f.0, "missing", "", false).is_err());
        let public = crate::ssh_agent::public_key_of(Path::new(&moved)).unwrap();
        let account = GitAccount { ssh_agent_key: public, ..account };
        lab.apply(Some(&account));
        drop(second);
        let third = Agent::start(sockets.path().join("c"), &moved);
        AGENTS.set(Some(vec![Some(third.1.clone())]));
        let followed = lab.commit("followed");
        assert_eq!(lab.signature(&followed).unwrap().status, "verified");
        assert_eq!(lab.option("gitilla.accountSshAgentSocket").as_deref(), third.1.to_str());
        // Rewriting looks for the agent too.
        drop(third);
        let fourth = Agent::start(sockets.path().join("d"), &moved);
        AGENTS.set(Some(vec![Some(fourth.1.clone())]));
        let result = crate::reword::reword_commit(&lab.f.0, &followed, "renamed", "", &followed, true).unwrap();
        assert_eq!(lab.signature(&result.id).unwrap().status, "verified");
        // While the agent is locked, applying the account keeps the program that names it.
        let program = lab.option("gpg.ssh.program").unwrap();
        let script = fs::read_to_string(&program).unwrap();
        AGENTS.set(Some(Vec::new()));
        lab.apply(Some(&account));
        assert_eq!(fs::read_to_string(&program).unwrap(), script);
    }

    #[test]
    fn a_signature_that_is_not_approved_says_so() {
        let lab = Lab::new("sign-refused");
        let sockets = tempfile::Builder::new().prefix("gs").tempdir_in("/tmp").unwrap();
        let key = lab.key("key");
        let agent = Agent::start_with(sockets.path().join("a"), &["-c", &key]);
        AGENTS.set(Some(vec![Some(agent.1.clone())]));
        let public = crate::ssh_agent::public_key_of(Path::new(&key)).unwrap();
        fs::remove_file(&key).unwrap();
        lab.apply(Some(&GitAccount { ssh_agent: true, ssh_agent_key: public, ..account("") }));
        lab.set(true);
        lab.f.write("file", "");
        lab.f.run(&["add", "file"]);
        let error = crate::commit::create_commit(&lab.f.0, "refused", "", false).unwrap_err();
        assert!(error.contains("signing.error.agentRefused"), "{error}");
    }

    #[test]
    fn a_format_git_does_not_know_is_reported_and_signed_commits_still_show() {
        let lab = Lab::new("sign-format");
        lab.apply(Some(&account(&lab.key("key"))));
        lab.set(true);
        let id = lab.commit("signed");
        lab.set(false);
        lab.f.run(&["config", "gpg.format", ""]);
        let error = set_enabled(&lab.f.0, true, &lab.keys()).unwrap_err();
        assert!(error.contains("signing.error.invalidFormat") && error.contains(".git/config"), "{error}");
        assert_eq!(status(&lab.f.0).unwrap(), signing(false, Some("account")));
        assert_eq!(lab.signature(&id).unwrap().status, "unchecked");
    }

    #[test]
    fn rewriting_commits_signs_them_again_and_a_changed_commit_is_bad() {
        let lab = Lab::new("sign-rewrite");
        lab.apply(Some(&account(&lab.key("key"))));
        lab.set(true);
        lab.commit("base");
        let target = lab.commit("target");
        let head = lab.commit("head");
        let preview = crate::reword::preview_reword(&lab.f.0, &target).unwrap();
        let result = crate::reword::reword_commit(&lab.f.0, &target, "renamed", "", &preview.head, true).unwrap();
        assert_ne!(result.head, head);
        for id in [&result.id, &result.head] {
            assert_eq!(lab.signature(id).unwrap().status, "verified");
        }
        let raw = git(&lab.f.0, &["cat-file", "commit", &result.head]).unwrap().stdout;
        let forged = String::from_utf8(raw).unwrap().replace("\n\nhead", "\n\nforged");
        let output = git_with_stdin(&lab.f.0, &["hash-object", "-t", "commit", "-w", "--stdin"], forged.as_bytes()).unwrap();
        let forged = String::from_utf8(output.stdout).unwrap().trim().to_owned();
        assert_eq!(lab.signature(&forged).unwrap().status, "bad");
        let missing = "0".repeat(40);
        assert_eq!(signatures(&lab.f.0, &[missing, target], &lab.keys()).unwrap().len(), 1);
        assert!(signatures(&lab.f.0, &["--all".into()], &lab.keys()).is_err());
    }
}
