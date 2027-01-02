export function normalizeForgejoInstance(raw: string): string {
  const trimmed = raw.trim();
  const afterScheme = trimmed.includes("://") ? trimmed.slice(trimmed.indexOf("://") + 3) : "";
  const slashIndex = afterScheme.indexOf("/");
  if (slashIndex !== -1) {
    const rawPath = afterScheme.slice(slashIndex + 1);
    if (
      rawPath
        .split("/")
        .some((segment) => segment === "." || segment === ".." || segment.includes("%"))
    ) {
      throw new Error("invalid_instance");
    }
  }
  const url = new URL(trimmed);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname
      .split("/")
      .some((segment) => segment === "." || segment === ".." || segment.includes("%"))
  ) {
    throw new Error("invalid_instance");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  return url.toString();
}

export type ForgejoUser = { name: string; username: string };
export type ForgejoConnection = ForgejoUser & { instance: string };
export type ForgejoRemote = {
  name: string;
  host: string;
  project: string;
  instance: string | null;
  origin?: string | null;
};
export type ForgejoTarget = { path: string; remote: string; instance: string };
export type ForgejoProject = {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  default_branch: string | null;
  has_actions: boolean;
};

export type ForgejoActionJob = {
  id: number;
  name: string;
  status: string;
  started_at: string | null;
  updated_at: string | null;
  html_url: string | null;
};

export type ForgejoActionRun = {
  id: number;
  run_number: number;
  workflow_name: string;
  title: string | null;
  status: string;
  ref: string;
  sha: string;
  event: string | null;
  created_at: string;
  updated_at: string | null;
  run_started_at: string | null;
  html_url: string;
  jobs: ForgejoActionJob[];
};

export type ForgejoRunPage = {
  items: ForgejoActionRun[];
  nextPage: number | null;
};

export type ForgejoNotificationPreferences = {
  mode: "both" | "failed";
  os: boolean;
  autoWatch: boolean;
};

export type ForgejoPreferences = {
  connections: ForgejoConnection[];
  repositories: Record<string, { remote?: string; bindings: Record<string, string> }>;
  notifications?: ForgejoNotificationPreferences;
};

export type ForgejoError = { code: string; retryAfter?: number | null; reason?: string | null };

export function forgejoNotificationPreferences(
  preferences: ForgejoPreferences,
): ForgejoNotificationPreferences {
  const saved = preferences.notifications;
  return {
    mode: saved?.mode === "failed" ? "failed" : "both",
    os: saved?.os ?? true,
    autoWatch: saved?.autoWatch ?? true,
  };
}

export function isForgejoActiveStatus(status: string): boolean {
  return ["created", "waiting_for_resource", "preparing", "pending", "running"].includes(status);
}

export function forgejoDurationSeconds(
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

export function forgejoError(error: unknown): ForgejoError {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? (error as ForgejoError)
    : { code: "internal" };
}

export function safeForgejoUrl(raw: string, instance: string): string | null {
  try {
    const url = new URL(raw);
    const base = new URL(instance);
    return (url.protocol === "https:" || url.protocol === "http:") &&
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

export function readForgejoPreferences(raw: string | null): ForgejoPreferences {
  const empty: ForgejoPreferences = { connections: [], repositories: {} };
  try {
    const parsed = JSON.parse(raw ?? "null");
    if (!parsed || !Array.isArray(parsed.connections)) return empty;
    const connections: ForgejoConnection[] = [];
    for (const item of parsed.connections) {
      if (
        typeof item?.instance !== "string" ||
        typeof item?.username !== "string" ||
        typeof item?.name !== "string"
      )
        continue;
      try {
        const instance = normalizeForgejoInstance(item.instance);
        if (!connections.some((c) => c.instance === instance)) {
          connections.push({ instance, username: item.username, name: item.name });
        }
      } catch {
        /* Ignore malformed saved metadata, never credentials. */
      }
    }
    const repositories: ForgejoPreferences["repositories"] = {};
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
    const notifications =
      parsed.notifications && typeof parsed.notifications === "object"
        ? {
            mode: parsed.notifications.mode === "failed" ? ("failed" as const) : ("both" as const),
            os: typeof parsed.notifications.os === "boolean" ? parsed.notifications.os : true,
            autoWatch:
              typeof parsed.notifications.autoWatch === "boolean"
                ? parsed.notifications.autoWatch
                : true,
          }
        : undefined;
    return notifications
      ? { connections, repositories, notifications }
      : { connections, repositories };
  } catch {
    return empty;
  }
}

export function selectForgejoRemote(
  remotes: ForgejoRemote[],
  saved: string | undefined,
  bindings: Record<string, string>,
): ForgejoRemote | undefined {
  const supported = remotes.filter((r) => r.instance || typeof bindings[r.name] === "string");
  return (
    supported.find((r) => r.name === saved) ??
    supported.find((r) => r.name === "origin") ??
    (supported.length === 1 ? supported[0] : undefined)
  );
}

type PullRef = { ref: string; sha: string; repo: { id: number } | null };
export type ForgejoPull = {
  number: number;
  title: string;
  draft: boolean;
  html_url: string;
  user: { login: string; full_name?: string | null } | null;
  head: PullRef;
  base: PullRef;
};

export function forgejoPullRow(pull: ForgejoPull) {
  return {
    iid: pull.number,
    title: pull.title,
    draft: !!pull.draft,
    sha: pull.head.sha,
    html_url: pull.html_url,
    source_branch: pull.head.ref,
    target_branch: pull.base.ref,
    source_project_id: pull.head.repo?.id ?? null,
    target_project_id: pull.base.repo?.id ?? null,
    author: pull.user ? { name: pull.user.full_name?.trim() || pull.user.login } : null,
  };
}
