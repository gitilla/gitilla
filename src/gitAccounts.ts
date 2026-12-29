// `sshForHttps`: the key also reaches the HTTPS remotes, which go over SSH (see git_identity.rs).
// `sshAgent`: the keys come from the local SSH agent, and `sshAgentKey` is the public key to use (missing: any of them).
export type GitAccount = { id: string; name: string; email: string; sshKeyPath: string; sshForHttps?: boolean; sshAgent?: boolean; sshAgentKey?: string };
export type RepositoryGitAccount = { id: string | null; name: string | null; email: string | null; sshKeyPath: string | null; sshForHttps?: boolean; sshAgent?: boolean; sshAgentKey?: string | null };
// Mirrors `AgentKey` in src-tauri/src/ssh_agent.rs.
export type SshAgentKey = { publicKey: string; name: string };

export function isActiveGitAccount(account: GitAccount, current: RepositoryGitAccount | null) {
  return !!current && current.id === account.id && current.name === account.name.trim() && current.email === account.email.trim() && !!current.sshAgent === !!account.sshAgent
    && (account.sshAgent ? (current.sshAgentKey ?? "") === (account.sshAgentKey ?? "") : (current.sshKeyPath ?? "") === account.sshKeyPath)
    && !!current.sshForHttps === (!!account.sshForHttps && (!!account.sshAgent || !!account.sshKeyPath));
}

export function readGitAccounts(raw: string | null): GitAccount[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((account): account is GitAccount =>
      !!account && typeof account.id === "string" && !!account.id &&
      typeof account.name === "string" && typeof account.email === "string" &&
      typeof account.sshKeyPath === "string").map((account) => ({
        id: account.id, name: account.name, email: account.email, sshKeyPath: account.sshKeyPath, ...(account.sshForHttps === true ? { sshForHttps: true } : {}),
        ...(account.sshAgent === true ? { sshAgent: true, ...(typeof account.sshAgentKey === "string" && account.sshAgentKey ? { sshAgentKey: account.sshAgentKey } : {}) } : {}),
      }));
  } catch { return []; }
}

