// `sshForHttps`: the key also reaches the HTTPS remotes, which go over SSH (see git_identity.rs).
// `sshAgent`: the keys come from the local SSH agent, and `sshAgentKey` is the public key to use (missing: any of them).
// `sshAgentKeyName` is only shown on the account card, which does not ask the agent.
export type GitAccount = {
  id: string;
  name: string;
  email: string;
  sshKeyPath: string;
  sshForHttps?: boolean;
  sshAgent?: boolean;
  sshAgentKey?: string;
  sshAgentKeyName?: string;
};
export type RepositoryGitAccount = {
  id: string | null;
  name: string | null;
  email: string | null;
  sshKeyPath: string | null;
  sshForHttps?: boolean;
  sshAgent?: boolean;
  sshAgentKey?: string | null;
};
// Mirrors `AgentKey` in src-tauri/src/ssh_agent.rs.
export type SshAgentKey = { publicKey: string; name: string; fingerprint: string };
export type SshAgentKeys = { keys: SshAgentKey[]; incomplete: boolean };

// Keys with the same name are told apart by their fingerprint.
export function sshAgentKeyLabel(key: SshAgentKey, keys: SshAgentKey[]) {
  return keys.some((other) => other.name === key.name && other.publicKey !== key.publicKey)
    ? `${key.name} (${key.fingerprint.slice(0, 19)}…)`
    : key.name;
}

export function isActiveGitAccount(account: GitAccount, current: RepositoryGitAccount | null) {
  return (
    !!current &&
    current.id === account.id &&
    current.name === account.name.trim() &&
    current.email === account.email.trim() &&
    !!current.sshAgent === !!account.sshAgent &&
    (account.sshAgent
      ? (current.sshAgentKey ?? "") === (account.sshAgentKey ?? "")
      : (current.sshKeyPath ?? "") === account.sshKeyPath) &&
    !!current.sshForHttps ===
      (!!account.sshForHttps && (!!account.sshAgent || !!account.sshKeyPath))
  );
}

export function readGitAccounts(raw: string | null): GitAccount[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (account): account is GitAccount =>
          !!account &&
          typeof account.id === "string" &&
          !!account.id &&
          typeof account.name === "string" &&
          typeof account.email === "string" &&
          typeof account.sshKeyPath === "string",
      )
      .map((account) => ({
        id: account.id,
        name: account.name,
        email: account.email,
        sshKeyPath: account.sshKeyPath,
        ...(account.sshForHttps === true ? { sshForHttps: true } : {}),
        ...(account.sshAgent === true
          ? {
              sshAgent: true,
              ...(typeof account.sshAgentKey === "string" && account.sshAgentKey
                ? {
                    sshAgentKey: account.sshAgentKey,
                    ...(typeof account.sshAgentKeyName === "string" && account.sshAgentKeyName
                      ? { sshAgentKeyName: account.sshAgentKeyName }
                      : {}),
                  }
                : {}),
            }
          : {}),
      }));
  } catch {
    return [];
  }
}
