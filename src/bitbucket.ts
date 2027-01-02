import { activeStatus } from "./gitlab.ts";

export const bitbucketInstance = "https://bitbucket.org/";
export type BitbucketUser = { name: string; username: string };
export type BitbucketRemote = { name: string; project: string };

export type BitbucketRun = {
  uuid: string;
  number: number;
  status: string;
  title: string | null;
  pipeline: string | null;
  ref: string;
  sha: string;
  trigger: string | null;
  created_at: string;
  duration: number | null;
  html_url: string;
};
export type BitbucketRunPage = { items: BitbucketRun[]; nextPage: number | null };
export type BitbucketStep = {
  uuid: string;
  name: string | null;
  status: string;
  started_at: string | null;
  duration: number | null;
  html_url: string;
};
export type BitbucketError = { code: string; retryAfter?: number | null; reason?: string | null };

export function bitbucketError(error: unknown): BitbucketError {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error as BitbucketError
    : { code: "internal" };
}

/** Without a Bitbucket account, a mirror on another provider comes first: `gh` or `glab` may be signed in without a saved connection. */
export function usableRemotes<T extends { provider: string }>(remotes: T[], bitbucketConnected: boolean): T[] {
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

/** Bitbucket reports the build time once finished; until then the time since the start is shown. */
export function bitbucketDuration(status: string, start: string | null, duration: number | null, now = Date.now()): number | null {
  if (duration !== null) return duration;
  const from = Date.parse(start ?? "");
  return activeStatus(status) && Number.isFinite(from) ? Math.max(0, Math.round((now - from) / 1000)) : null;
}

export function matchesBitbucketRun(run: BitbucketRun, search: string): boolean {
  const term = search.trim().toLowerCase();
  return [run.title, run.pipeline, run.ref, run.sha, `#${run.number}`].some((value) => value?.toLowerCase().includes(term));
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

/** Identifies a result that can no longer change, or null. The first minute after the end is left out: the last log lines can arrive late. */
export function bitbucketFinal(status: string, start: string | null, duration: number | null, now = Date.now()): string | null {
  const from = Date.parse(start ?? "");
  if (activeStatus(status) || status === "manual" || duration === null || !(now > from + (duration + 60) * 1000)) return null;
  // A rerun of the same step gets a new start or duration.
  return `${status}|${start}|${duration}`;
}

type CachedRead = { value: unknown; final: string | null; updated: Date };

/** Keeps recent responses in memory, never on disk, so reopened pipelines and logs show at once. */
export function createReadCache(maxEntries: number, maxChars: number) {
  const entries = new Map<string, CachedRead>();
  const size = ({ value }: CachedRead) => (value as { text?: string } | null)?.text?.length ?? 0;
  return {
    get: (key: string) => entries.get(key),
    set(key: string, entry: CachedRead) {
      entries.delete(key);
      entries.set(key, entry);
      let chars = 0;
      for (const item of entries.values()) chars += size(item);
      for (const [oldest, item] of entries) {
        if (oldest === key || (entries.size <= maxEntries && chars <= maxChars)) break;
        entries.delete(oldest);
        chars -= size(item);
      }
    },
    /** Has everything read again, while the old values stay on screen. */
    expire() { for (const entry of entries.values()) entry.final = null; },
    clear() { entries.clear(); },
  };
}
export const bitbucketReads = createReadCache(100, 16 * 1024 * 1024);
