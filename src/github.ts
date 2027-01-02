function normalizeGitHubInstance(raw: string): string {
  const url = new URL(raw.trim());
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.includes("%")
  ) {
    throw new Error("invalid_instance");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  return url.toString();
}

export type GitHubUser = { name: string; username: string };
export type GitHubConnection = GitHubUser & { instance: string };
export type GitHubRemote = { name: string; host: string; project: string; instance: string | null };
export type GitHubTarget = { path: string; remote: string; instance: string };
export type GitHubProject = {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  default_branch: string | null;
};

export type WorkflowInput = {
  name: string;
  description: string | null;
  required: boolean;
  default: string | null;
  inputType: "string" | "boolean" | "choice" | "environment" | "number" | string;
  options: string[];
};

export type GitHubWorkflow = {
  id: number;
  name: string;
  path: string;
  state: string;
  htmlUrl: string;
  canDispatch: boolean;
  inputs: WorkflowInput[];
};

export type GitHubRun = {
  id: number;
  run_number: number;
  workflow_id: number;
  workflow_name: string;
  workflow_path: string | null;
  title: string | null;
  status: string;
  conclusion: string | null;
  ref: string;
  sha: string;
  event: string | null;
  created_at: string;
  updated_at: string | null;
  run_started_at: string | null;
  html_url: string;
  actor: string | null;
};

export type GitHubStep = {
  name: string;
  number: number;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
};

export type GitHubJob = {
  id: number;
  name: string;
  stage: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
  started_at: string | null;
  completed_at: string | null;
  runner_name: string | null;
  steps: GitHubStep[];
};

export type GitHubRunDetail = {
  run: GitHubRun;
  jobs: GitHubJob[];
  stages: string[];
};

export type GitHubRunPage = {
  items: GitHubRun[];
  nextPage: number | null;
};

export type GitHubPreferences = {
  connections: GitHubConnection[];
  repositories: Record<string, { remote?: string; bindings: Record<string, string> }>;
};

export type GitHubError = { code: string; retryAfter?: number | null; reason?: string | null };

/** Maps GitHub's (status, conclusion) pair into Gitilla's shared semantic status tokens. */
export function normalizeGitHubStatus(
  status: string,
  conclusion: string | null | undefined,
): string {
  const s = (status || "").toLowerCase();
  const c = (conclusion || "").toLowerCase();
  if (s === "completed") {
    if (c === "success") return "success";
    if (c === "failure" || c === "timed_out" || c === "startup_failure") return "failed";
    if (c === "cancelled") return "canceled";
    if (c === "skipped" || c === "stale") return "skipped";
    if (c === "action_required") return "manual";
    if (c === "neutral") return "skipped";
    return "success";
  }
  if (s === "in_progress") return "running";
  if (s === "waiting") return "waiting_for_resource";
  if (s === "queued" || s === "pending" || s === "requested") return "pending";
  return s || "pending";
}

export function isGitHubActiveStatus(
  status: string,
  conclusion: string | null | undefined,
): boolean {
  const normalized = normalizeGitHubStatus(status, conclusion);
  return ["created", "waiting_for_resource", "preparing", "pending", "running"].includes(
    normalized,
  );
}

export function canCancelGitHubRun(status: string, conclusion: string | null | undefined): boolean {
  return isGitHubActiveStatus(status, conclusion);
}

export function canRerunGitHubRun(status: string, conclusion: string | null | undefined): boolean {
  return !isGitHubActiveStatus(status, conclusion);
}

export function canRerunFailedGitHubRun(
  status: string,
  conclusion: string | null | undefined,
): boolean {
  const normalized = normalizeGitHubStatus(status, conclusion);
  return normalized === "failed" || normalized === "canceled";
}

export function canRerunGitHubJob(status: string, conclusion: string | null | undefined): boolean {
  const normalized = normalizeGitHubStatus(status, conclusion);
  return normalized === "failed" || normalized === "canceled" || normalized === "success";
}

export function durationSeconds(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
): number | null {
  if (!startIso) return null;
  const start = Date.parse(startIso);
  if (!Number.isFinite(start)) return null;
  const end = endIso ? Date.parse(endIso) : Date.now();
  if (!Number.isFinite(end) || end < start) return null;
  return Math.round((end - start) / 1000);
}

export function gitHubError(error: unknown): GitHubError {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? (error as GitHubError)
    : { code: "internal" };
}

export function uncertainGitHubWrite(error: unknown): boolean {
  return ["network", "server", "invalid_response", "internal", "gh_failed", "gh_timeout"].includes(
    gitHubError(error).code,
  );
}

export function safeGitHubUrl(raw: string, instance: string): string | null {
  try {
    const url = new URL(raw);
    const base = new URL(instance);
    return url.protocol === "https:" &&
      url.origin === base.origin &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith(base.pathname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function readGitHubPreferences(raw: string | null): GitHubPreferences {
  const empty: GitHubPreferences = { connections: [], repositories: {} };
  try {
    const parsed = JSON.parse(raw ?? "null");
    if (!parsed || !Array.isArray(parsed.connections)) return empty;
    const connections: GitHubConnection[] = [];
    for (const item of parsed.connections) {
      if (
        typeof item?.instance !== "string" ||
        typeof item?.username !== "string" ||
        typeof item?.name !== "string"
      )
        continue;
      try {
        const instance = normalizeGitHubInstance(item.instance);
        if (!connections.some((c) => c.instance === instance)) {
          connections.push({ instance, username: item.username, name: item.name });
        }
      } catch {
        /* Ignore malformed saved metadata, never credentials. */
      }
    }
    const repositories: GitHubPreferences["repositories"] = {};
    for (const [path, value] of Object.entries(parsed.repositories ?? {})) {
      const entry = value as { remote?: unknown; bindings?: unknown } | null;
      if (!entry || typeof entry !== "object") continue;
      const bindings = Object.fromEntries(
        Object.entries(entry.bindings ?? {}).filter(
          (pair): pair is [string, string] =>
            typeof pair[1] === "string" && connections.some((c) => c.instance === pair[1]),
        ),
      );
      Object.defineProperty(repositories, path, {
        enumerable: true,
        configurable: true,
        writable: true,
        value: { remote: typeof entry.remote === "string" ? entry.remote : undefined, bindings },
      });
    }
    return { connections, repositories };
  } catch {
    return empty;
  }
}

export function canListGitHubPulls(instance: string, connected: boolean, hasGitLabTarget: boolean) {
  return connected || (!hasGitLabTarget && instance === "https://github.com/");
}

export function selectGitHubRemote(
  remotes: GitHubRemote[],
  saved: string | undefined,
  bindings: Record<string, string>,
): GitHubRemote | undefined {
  const supported = remotes.filter((r) => r.instance || typeof bindings[r.name] === "string");
  return (
    supported.find((r) => r.name === saved) ??
    supported.find((r) => r.name === "origin") ??
    (supported.length === 1 ? supported[0] : undefined)
  );
}

type PullRef = { ref: string; sha: string; repo: { id: number } | null };
export type GitHubPull = {
  number: number;
  title: string;
  draft: boolean | null;
  user: { login: string } | null;
  head: PullRef;
  base: PullRef;
};

export function githubPullRow(pull: GitHubPull) {
  return {
    iid: pull.number,
    title: pull.title,
    draft: !!pull.draft,
    sha: pull.head.sha,
    source_branch: pull.head.ref,
    target_branch: pull.base.ref,
    source_project_id: pull.head.repo?.id ?? null,
    target_project_id: pull.base.repo?.id ?? null,
    author: pull.user ? { name: pull.user.login } : null,
  };
}
