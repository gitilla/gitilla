export type GitLabUser = { name: string; username: string };
export type GitLabConnection = GitLabUser & { instance: string };
export type GitLabRemote = { name: string; host: string; project: string; instance: string | null };
export type GitLabTarget = { path: string; remote: string; instance: string };
export type GitLabProject = { id: number; name: string; path_with_namespace: string; web_url: string };
export type Pipeline = {
  id: number; iid: number | null; name: string | null; status: string; ref: string; sha: string;
  source: string | null; created_at: string; web_url: string; duration: number | null; user: GitLabUser | null;
};
export type PipelineJob = {
  id: number; name: string; stage: string; status: string; web_url: string | null; duration: number | null; allow_failure: boolean;
  downstream_pipeline: { id: number; status: string; web_url: string } | null;
};
export type PipelineDetail = { pipeline: Pipeline; jobs: PipelineJob[]; triggers: PipelineJob[] };
export type PipelinePage = { items: Pipeline[]; nextPage: number | null };
export type PipelineVariable = { key: string; value: string };
export type GitLabPreferences = {
  connections: GitLabConnection[];
  repositories: Record<string, { remote?: string; bindings: Record<string, string> }>;
};
export const pipelineStatuses = ["created", "waiting_for_resource", "preparing", "pending", "running", "success", "failed", "canceled", "skipped", "manual", "scheduled"] as const;
export function canCancelPipeline(status: string) { return ["created", "waiting_for_resource", "preparing", "pending", "running", "manual", "scheduled"].includes(status); }
export function canRetryPipeline(status: string) { return status === "failed" || status === "canceled"; }
// Only these states can still change on their own; anything else is final and safe to cache.
export function activeStatus(status: string) { return ["created", "waiting_for_resource", "preparing", "pending", "running"].includes(status); }
export function pollDelay(active: boolean) { return active ? 15000 : 60000; }
export function pipelineStatusKey(status: string) { return `gitlab.status.${status}`; }
export function validVariables(variables: PipelineVariable[]) {
  return variables.every((v) => /^[A-Za-z0-9_]+$/.test(v.key)) && new Set(variables.map((v) => v.key)).size === variables.length;
}
export function normalizeInstance(raw: string): string {
  const url = new URL(raw.trim());
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname.includes("%")) throw new Error("invalid_instance");
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  return url.toString();
}
export function readGitLabPreferences(raw: string | null): GitLabPreferences {
  const empty = { connections: [], repositories: {} };
  try {
    const parsed = JSON.parse(raw ?? "null");
    if (!parsed || !Array.isArray(parsed.connections)) return empty;
    const connections: GitLabConnection[] = [];
    for (const item of parsed.connections) {
      if (typeof item?.instance !== "string" || typeof item?.username !== "string" || typeof item?.name !== "string") continue;
      try {
        const instance = normalizeInstance(item.instance);
        if (!connections.some((c) => c.instance === instance)) connections.push({ instance, username: item.username, name: item.name });
      } catch { /* Ignore malformed saved metadata, never credentials. */ }
    }
    const repositories: GitLabPreferences["repositories"] = {};
    for (const [path, value] of Object.entries(parsed.repositories ?? {})) {
      const entry = value as { remote?: unknown; bindings?: unknown } | null;
      if (!entry || typeof entry !== "object") continue;
      const bindings = Object.fromEntries(Object.entries(entry.bindings ?? {}).filter((pair): pair is [string, string] => typeof pair[1] === "string" && connections.some((c) => c.instance === pair[1])));
      Object.defineProperty(repositories, path, { enumerable: true, configurable: true, writable: true, value: { remote: typeof entry.remote === "string" ? entry.remote : undefined, bindings } });
    }
    return { connections, repositories };
  } catch { return empty; }
}
export function selectGitLabRemote(remotes: GitLabRemote[], saved: string | undefined, bindings: Record<string, string>): GitLabRemote | undefined {
  const supported = remotes.filter((r) => r.instance || typeof bindings[r.name] === "string");
  return supported.find((r) => r.name === saved) ?? supported.find((r) => r.name === "origin") ?? (supported.length === 1 ? supported[0] : undefined);
}
export type GitLabError = { code: string; retryAfter?: number | null; reason?: string | null };
export function gitLabError(error: unknown): GitLabError {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error as GitLabError : { code: "internal" };
}
export function uncertainWrite(error: unknown) { return ["network", "server", "invalid_response", "internal", "glab_failed", "glab_timeout"].includes(gitLabError(error).code); }
export function safeGitLabUrl(raw: string, instance: string): string | null {
  try {
    const url = new URL(raw), base = new URL(instance);
    return url.protocol === "https:" && url.origin === base.origin && !url.username && !url.password && url.pathname.startsWith(base.pathname) ? url.href : null;
  } catch { return null; }
}
// GitLab's own "Run pipeline" form, prefilled. It runs with the web source; variable values never go in the URL.
export function newPipelinePageUrl(projectUrl: string, instance: string, reference: string, keys: string[]): string | null {
  const project = safeGitLabUrl(projectUrl, instance);
  if (!project) return null;
  const url = new URL(`${project.replace(/\/+$/, "")}/-/pipelines/new`);
  url.searchParams.set("ref", reference);
  for (const key of keys) if (key) url.searchParams.append(`var[${key}]`, "");
  return url.href;
}

// Serial requests share one slot; an old response can never update a newer view.
export function createGitLabQueue() {
  let revision = 0;
  let tail = Promise.resolve();
  return {
    invalidate() { revision++; },
    run<T>(work: (current: () => boolean) => Promise<T>, receive: (value: T) => void, fail: (error: unknown) => void) {
      const request = ++revision;
      const current = () => request === revision;
      tail = tail.then(async () => {
        if (!current()) return;
        try { const value = await work(current); if (current()) receive(value); }
        catch (error) { if (current()) fail(error); }
      });
      return tail;
    },
  };
}

export type JobLog = { text: string; truncated: boolean };
export function cleanJobLog(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/section_(?:start|end):\d+:[^\r\n]*(?:\r|\n|$)/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}
