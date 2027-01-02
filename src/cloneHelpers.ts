export type CloneProtocolBadge = {
  protocol: "SSH" | "HTTPS" | "HTTP" | "Git" | "Local";
  host: string | null;
};

export type CloneProgressEvent = {
  phase: string;
  percent: number | null;
  received: string | null;
  speed: string | null;
  detail: string;
  line: string | null;
};

export type CloneStep = "connecting" | "counting" | "receiving" | "resolving";

export type ActiveCloneJob = {
  id: string;
  url: string;
  parent: string;
  name: string;
  destination: string;
  startedAt: number;
  phase: string;
  percent: number | null;
  received: string | null;
  speed: string | null;
  detail: string;
  logs: string[];
  reachedPhaseOrder: number;
  cancelling: boolean;
};

const PHASE_ORDER: Record<string, number> = {
  connecting: 0,
  enumerating: 1,
  counting: 1,
  compressing: 1,
  receiving: 2,
  resolving: 3,
  updating: 4,
  submodules: 4,
};

export function cloneName(url: string): string {
  return (
    url
      .trim()
      .replace(/[?#].*$/, "")
      .replace(/\/+$/, "")
      .split(/[/:]/)
      .pop()
      ?.replace(/\.git$/, "") ?? ""
  );
}

export function parseCloneUrlBadge(raw: string): CloneProtocolBadge | null {
  const url = raw.trim();
  if (!url) return null;
  const schemeMatch = url.match(/^(https?|ssh|git|file):\/\/([^/?#]+)/i);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    const authority = schemeMatch[2];
    const host = authority.includes("@")
      ? authority.slice(authority.lastIndexOf("@") + 1)
      : authority;
    if (scheme === "file") return { protocol: "Local", host: null };
    const protocol =
      scheme === "ssh" ? "SSH" : scheme === "https" ? "HTTPS" : scheme === "http" ? "HTTP" : "Git";
    return { protocol, host: host || null };
  }
  const scpMatch = url.match(/^[\w.-]+@([\w.-]+):(.+)$/);
  if (scpMatch) {
    return { protocol: "SSH", host: scpMatch[1] };
  }
  if (/^(\/|[a-z]:[\\/]|\\\\)/i.test(url)) {
    return { protocol: "Local", host: null };
  }
  return null;
}

export function extractParentPath(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index > 0 ? trimmed.slice(0, index) : "";
}

export function shortenHomePath(path: string): string {
  return path.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[a-z]:\\Users\\[^\\]+)(?=$|[\\/])/i, "~");
}

export function folderBasename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) || trimmed : trimmed;
}

export function recentParentFolders(
  recentPaths: string[],
  savedParent: string | null,
  limit = 4,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const add = (candidate: string | null | undefined) => {
    const clean = candidate?.trim().replace(/[\\/]+$/, "");
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    result.push(clean);
  };
  add(savedParent);
  for (const repoPath of recentPaths) {
    add(extractParentPath(repoPath));
    if (result.length >= limit) break;
  }
  return result.slice(0, limit);
}

export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function applyCloneProgress(job: ActiveCloneJob, event: CloneProgressEvent): ActiveCloneJob {
  const order = PHASE_ORDER[event.phase];
  const nextOrder =
    order !== undefined ? Math.max(job.reachedPhaseOrder, order) : job.reachedPhaseOrder;
  const phase = event.phase === "output" ? job.phase : event.phase;
  const percent =
    event.phase === "output"
      ? job.percent
      : event.phase !== job.phase
        ? event.percent
        : (event.percent ?? job.percent);
  const received =
    event.received ??
    (event.phase === "receiving" ? job.received : event.phase === "output" ? job.received : null);
  const speed =
    event.speed ??
    (event.phase === "receiving" ? job.speed : event.phase === "output" ? job.speed : null);
  const logs = event.line ? [...job.logs.slice(-79), event.line] : job.logs;
  return {
    ...job,
    phase,
    percent,
    received,
    speed,
    detail: event.detail || job.detail,
    logs,
    reachedPhaseOrder: nextOrder,
  };
}

export function stepState(job: ActiveCloneJob, step: CloneStep): "done" | "active" | "pending" {
  const stepOrder = PHASE_ORDER[step] ?? 0;
  if (job.reachedPhaseOrder > stepOrder) return "done";
  if (job.reachedPhaseOrder === stepOrder) return "active";
  return "pending";
}

export type RemoteRepository = {
  fullName: string;
  cloneUrl: string | null;
  sshUrl: string | null;
  visibility: string | null;
  private: boolean | null;
  internal: boolean | null;
  updatedAt: string | null;
};

export function repositoryVisibility(repo: RemoteRepository) {
  if (repo.visibility === "internal" || repo.internal) return "internal";
  if (repo.visibility === "private" || repo.private) return "private";
  if (repo.visibility === "public" || repo.private === false) return "public";
  return "unknown";
}

export function matchesRepository(repo: RemoteRepository, query: string, visibility: string) {
  return (
    (!visibility || visibility === repositoryVisibility(repo)) &&
    repo.fullName.toLowerCase().includes(query.trim().toLowerCase())
  );
}

export function filterRepositories(
  items: RemoteRepository[],
  query: string,
  visibility: string,
  recent: boolean,
) {
  return items
    .filter((repo) => matchesRepository(repo, query, visibility))
    .sort((a, b) => {
      if (recent) {
        const delta = (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0);
        if (delta) return delta;
      }
      return a.fullName.localeCompare(b.fullName);
    });
}

// A provider may advertise a separate SSH server or port. Never accept local paths or embedded secrets.
export function cloneProtocols(repo: RemoteRepository) {
  const urls: { label: string; url: string }[] = [];
  for (const [scheme, url] of [
    ["https:", repo.cloneUrl],
    ["ssh:", repo.sshUrl],
  ] as const) {
    if (!url || /[\s\\?#]/.test(url)) continue;
    if (scheme === "ssh:" && /^[\w.-]+@[\w.-]+:[^:]+$/.test(url)) {
      urls.push({ label: "SSH", url });
      continue;
    }
    if (!url.startsWith(scheme + "//")) continue;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    if (!parsed.hostname || parsed.password || (scheme === "https:" && parsed.username)) continue;
    urls.push({ label: scheme === "ssh:" ? "SSH" : "HTTPS", url });
  }
  return urls;
}
