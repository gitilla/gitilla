export const bitbucketInstance = "https://bitbucket.org/";
export type BitbucketUser = { name: string; username: string };
export type BitbucketRemote = { name: string; project: string };
export type BitbucketError = { code: string; retryAfter?: number | null; reason?: string | null };

export function bitbucketError(error: unknown): BitbucketError {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? (error as BitbucketError)
    : { code: "internal" };
}

/** Without a Bitbucket account, a mirror on another provider comes first: `gh` or `glab` may be signed in without a saved connection. */
export function usableRemotes<T extends { provider: string }>(
  remotes: T[],
  bitbucketConnected: boolean,
): T[] {
  if (bitbucketConnected) return remotes;
  const mirrors = remotes.filter((remote) => remote.provider !== "bitbucket");
  return mirrors.length ? mirrors : remotes;
}

let lastChange: Promise<unknown> = Promise.resolve();
/** Connects and disconnects one at a time, even when Settings is reopened meanwhile, so a late connect cannot undo a disconnect. */
export function inOrder<T>(change: () => Promise<T>): Promise<T> {
  const result = lastChange.then(change);
  lastChange = result.catch(() => {});
  return result;
}

/** Keeps only the account's display data, so a token can never end up in preferences. */
export function readBitbucketAccount(raw: string | null): BitbucketUser | null {
  try {
    const parsed = JSON.parse(raw ?? "null");
    return typeof parsed?.name === "string" && typeof parsed?.username === "string"
      ? { name: parsed.name, username: parsed.username }
      : null;
  } catch {
    return null;
  }
}
