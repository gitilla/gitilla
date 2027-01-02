export type GitLabUser = { name: string; username: string };
export type GitLabConnection = GitLabUser & { instance: string };
export type GitLabRemote = { name: string; host: string; project: string; instance: string | null };
export type GitLabTarget = { path: string; remote: string; instance: string };
export type GitLabProject = {
  id: number;
  name: string;
  path_with_namespace: string;
  web_url: string;
};
export type Pipeline = {
  id: number;
  iid: number | null;
  name: string | null;
  status: string;
  ref: string;
  sha: string;
  source: string | null;
  created_at: string;
  web_url: string;
  duration: number | null;
  user: GitLabUser | null;
  title?: string | null;
};
export type PushedRefs = {
  path: string;
  remote: string;
  startedAt: number;
  refs: Record<string, string>;
};

// GitLab filters by username server-side. List responses may omit the user object.
export function accountPushPipelines(items: Pipeline[], username: string, since: number) {
  return items.filter(
    (item) =>
      (item.source === "push" || item.source === "merge_request_event") &&
      (!item.user || item.user.username === username) &&
      Date.parse(item.created_at) >= since,
  );
}

export function pipelinesForPush(items: Pipeline[], push: PushedRefs) {
  return items.filter(
    (item) =>
      (item.source === "push" || item.source === "merge_request_event") &&
      Object.prototype.hasOwnProperty.call(push.refs, item.ref) &&
      push.refs[item.ref] === item.sha &&
      Date.parse(item.created_at) >= push.startedAt - 1000,
  );
}

export type PipelineJob = {
  id: number;
  name: string;
  stage: string;
  status: string;
  web_url: string | null;
  duration: number | null;
  allow_failure: boolean;
  downstream_pipeline: { id: number; status: string; web_url: string } | null;
};
export type PipelineDetail = {
  pipeline: Pipeline;
  jobs: PipelineJob[];
  triggers: PipelineJob[];
  stages: string[];
};
export type PipelinePage = { items: Pipeline[]; nextPage: number | null };
export type PipelineVariable = { key: string; value: string };
export type PipelineNotificationMode = "both" | "failed";
export type GitLabNotificationPreferences = {
  mode: PipelineNotificationMode;
  os: boolean;
  autoWatch: boolean;
};
export const defaultGitLabNotificationPreferences: GitLabNotificationPreferences = {
  mode: "both",
  os: true,
  autoWatch: true,
};
export type GitLabPreferences = {
  connections: GitLabConnection[];
  repositories: Record<string, { remote?: string; bindings: Record<string, string> }>;
  notifications?: GitLabNotificationPreferences;
};
export function gitlabNotificationPreferences(
  preferences: GitLabPreferences,
): GitLabNotificationPreferences {
  return {
    mode: preferences.notifications?.mode === "failed" ? "failed" : "both",
    os:
      typeof preferences.notifications?.os === "boolean"
        ? preferences.notifications.os
        : defaultGitLabNotificationPreferences.os,
    autoWatch:
      typeof preferences.notifications?.autoWatch === "boolean"
        ? preferences.notifications.autoWatch
        : defaultGitLabNotificationPreferences.autoWatch,
  };
}
export function shouldNotifyPipelineStatus(
  status: string,
  mode: PipelineNotificationMode,
): "success" | "failed" | null {
  if (status === "failed") return "failed";
  if (status === "success") return mode === "both" ? "success" : null;
  return null;
}
export function formatPipelineDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
export const pipelineStatuses = [
  "created",
  "waiting_for_resource",
  "preparing",
  "pending",
  "running",
  "success",
  "failed",
  "canceled",
  "skipped",
  "manual",
  "scheduled",
] as const;
export function canCancelPipeline(status: string) {
  return [
    "created",
    "waiting_for_resource",
    "preparing",
    "pending",
    "running",
    "manual",
    "scheduled",
  ].includes(status);
}
export function canRetryPipeline(status: string) {
  return status === "failed" || status === "canceled";
}
export type JobAction = "play" | "cancel" | "retry";
// The one action GitLab's pipeline graph offers next to a job in this status.
export function jobAction(status: string): JobAction | null {
  if (status === "manual" || status === "scheduled") return "play";
  if (["created", "waiting_for_resource", "preparing", "pending", "running"].includes(status))
    return "cancel";
  if (["success", "failed", "canceled"].includes(status)) return "retry";
  return null;
}
// Only these states can still change on their own; anything else is final and safe to cache.
export function activeStatus(status: string) {
  return ["created", "waiting_for_resource", "preparing", "pending", "running"].includes(status);
}
export function pollDelay(active: boolean) {
  return active ? 15000 : 60000;
}
export function pipelineStatusKey(status: string) {
  return `gitlab.status.${status}`;
}
export function validVariables(variables: PipelineVariable[]) {
  return (
    variables.every((v) => /^[A-Za-z0-9_]+$/.test(v.key)) &&
    new Set(variables.map((v) => v.key)).size === variables.length
  );
}
export function normalizeInstance(raw: string): string {
  const url = new URL(raw.trim());
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.includes("%")
  )
    throw new Error("invalid_instance");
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
      if (
        typeof item?.instance !== "string" ||
        typeof item?.username !== "string" ||
        typeof item?.name !== "string"
      )
        continue;
      try {
        const instance = normalizeInstance(item.instance);
        if (!connections.some((c) => c.instance === instance))
          connections.push({ instance, username: item.username, name: item.name });
      } catch {
        /* Ignore malformed saved metadata, never credentials. */
      }
    }
    const repositories: GitLabPreferences["repositories"] = {};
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
    const result: GitLabPreferences = { connections, repositories };
    if (parsed.notifications && typeof parsed.notifications === "object") {
      const n = parsed.notifications as { mode?: unknown; os?: unknown; autoWatch?: unknown };
      result.notifications = {
        mode: n.mode === "failed" ? "failed" : "both",
        os: typeof n.os === "boolean" ? n.os : defaultGitLabNotificationPreferences.os,
        autoWatch:
          typeof n.autoWatch === "boolean"
            ? n.autoWatch
            : defaultGitLabNotificationPreferences.autoWatch,
      };
    }
    return result;
  } catch {
    return empty;
  }
}
export function selectGitLabRemote(
  remotes: GitLabRemote[],
  saved: string | undefined,
  bindings: Record<string, string>,
): GitLabRemote | undefined {
  const supported = remotes.filter((r) => r.instance || typeof bindings[r.name] === "string");
  return (
    supported.find((r) => r.name === saved) ??
    supported.find((r) => r.name === "origin") ??
    (supported.length === 1 ? supported[0] : undefined)
  );
}
export type GitLabError = { code: string; retryAfter?: number | null; reason?: string | null };
export function gitLabError(error: unknown): GitLabError {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? (error as GitLabError)
    : { code: "internal" };
}
export function uncertainWrite(error: unknown) {
  return [
    "network",
    "server",
    "invalid_response",
    "internal",
    "glab_failed",
    "glab_timeout",
  ].includes(gitLabError(error).code);
}
export function safeGitLabUrl(raw: string, instance: string): string | null {
  try {
    const url = new URL(raw),
      base = new URL(instance);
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
// GitLab's own "Run pipeline" form, prefilled. It runs with the web source; variable values never go in the URL.
export function newPipelinePageUrl(
  projectUrl: string,
  instance: string,
  reference: string,
  keys: string[],
): string | null {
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
    invalidate() {
      revision++;
    },
    run<T>(
      work: (current: () => boolean) => Promise<T>,
      receive: (value: T) => void,
      fail: (error: unknown) => void,
    ) {
      const request = ++revision;
      const current = () => request === revision;
      tail = tail.then(async () => {
        if (!current()) return;
        try {
          const value = await work(current);
          if (current()) receive(value);
        } catch (error) {
          if (current()) fail(error);
        }
      });
      return tail;
    },
  };
}

export type JobLog = { text: string; truncated: boolean };
export type LogColor = number | string;
export type LogStyle = {
  fg?: LogColor;
  bg?: LogColor;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
};
export type LogSpan = { text: string; style: LogStyle | null };
export type LogSection = {
  id: number;
  name: string;
  start: number;
  end: number | null;
  collapsed: boolean;
};
// sections: enclosing section ids, outermost first. header: the section this line opens.
export type LogLine = { spans: LogSpan[]; sections: number[]; header?: LogSection };

const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CSI = /\x1b\[([0-?]*)([ -/]*)([@-~])/g;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const SECTION = /section_(start|end):(\d+):([^\r\n[]+?)(?:\[([^\]\r\n]*)\])?\r(?:\x1b\[0K)?/g;
const GH_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) (.*)$/;
const GH_GROUP = /^##\[group\](.*)$/;
const GH_ENDGROUP = /^##\[endgroup\]\s*$/;
const GH_ANNOTATION = /^(?:##\[(error|warning|notice|debug|command)\]|\[(command)\])(.*)$/;

function colorFrom256(index: number): LogColor {
  if (index < 16) return index;
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    return `rgb(${level},${level},${level})`;
  }
  const cube = index - 16,
    steps = [0, 95, 135, 175, 215, 255];
  return `rgb(${steps[Math.floor(cube / 36)]},${steps[Math.floor(cube / 6) % 6]},${steps[cube % 6]})`;
}

function applySgr(style: LogStyle, params: string): LogStyle {
  const codes = params === "" ? [0] : params.split(/[;:]/).map((value) => Number(value) || 0);
  let next = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    if (code === 0) next = {};
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 22) {
      delete next.bold;
      delete next.dim;
    } else if (code === 23) delete next.italic;
    else if (code === 24) delete next.underline;
    else if (code >= 30 && code <= 37) next.fg = code - 30;
    else if (code >= 90 && code <= 97) next.fg = code - 82;
    else if (code === 39) delete next.fg;
    else if (code >= 40 && code <= 47) next.bg = code - 40;
    else if (code >= 100 && code <= 107) next.bg = code - 92;
    else if (code === 49) delete next.bg;
    else if (code === 38 || code === 48) {
      const key = code === 38 ? "fg" : "bg";
      if (codes[i + 1] === 5) {
        next[key] = colorFrom256(Math.min(255, codes[i + 2] ?? 0));
        i += 2;
      } else if (codes[i + 1] === 2) {
        next[key] = `rgb(${codes
          .slice(i + 2, i + 5)
          .map((v) => Math.min(255, v ?? 0))
          .join(",")})`;
        i += 4;
      }
    }
  }
  return next;
}

const hasStyle = (style: LogStyle) => Object.keys(style).length > 0;

// Turns a raw GitLab or GitHub Actions trace into styled lines: ANSI colors become spans,
// collapsible section markers (`section_start`/`section_end` and `##[group]`/`##[endgroup]`)
// become headers. Text is never interpreted as markup.
export function parseJobLog(raw: string): LogLine[] {
  const lines: LogLine[] = [];
  const sections: LogSection[] = [];
  const open: LogSection[] = [];
  let style: LogStyle = {};
  let header: LogSection | undefined;
  const emit = (text: string) => {
    for (const piece of text.split("\r")) {
      const spans: LogSpan[] = [];
      let last = 0;
      const push = (value: string) => {
        const clean = value.replace(CONTROL, "");
        if (clean) spans.push({ text: clean, style: hasStyle(style) ? style : null });
      };
      for (const match of piece.matchAll(CSI)) {
        push(piece.slice(last, match.index));
        if (match[3] === "m" && !match[2]) style = applySgr(style, match[1]);
        last = match.index! + match[0].length;
      }
      push(piece.slice(last));
      if (header && !spans.length) spans.push({ text: header.name, style: null });
      lines.push({
        spans,
        sections: open.filter((section) => section !== header).map((section) => section.id),
        header,
      });
      header = undefined;
    }
  };
  for (const rawLine of raw
    .replace(/^\uFEFF/, "")
    .replace(OSC, "")
    .split(/\r?\n/)) {
    let line = rawLine;
    let ghEpoch: number | null = null;
    const tsMatch = GH_TIMESTAMP.exec(line);
    if (tsMatch) {
      const parsed = Date.parse(tsMatch[1]);
      if (Number.isFinite(parsed)) ghEpoch = Math.floor(parsed / 1000);
      line = tsMatch[2];
    }
    const groupMatch = GH_GROUP.exec(line);
    if (groupMatch) {
      if (header) emit("");
      const name = groupMatch[1].trim() || "Group";
      const section: LogSection = {
        id: sections.length,
        name,
        start: ghEpoch ?? 0,
        end: null,
        collapsed: false,
      };
      sections.push(section);
      open.push(section);
      header = section;
      emit(name);
      continue;
    }
    if (GH_ENDGROUP.test(line)) {
      const closed = open.pop();
      if (closed && ghEpoch !== null && closed.start > 0) closed.end = ghEpoch;
      continue;
    }
    const annMatch = GH_ANNOTATION.exec(line);
    if (annMatch) {
      const kind = annMatch[1] ?? annMatch[2];
      const rest = annMatch[3];
      const sgr =
        kind === "error"
          ? "1;31"
          : kind === "warning"
            ? "33"
            : kind === "debug"
              ? "2;90"
              : kind === "command"
                ? "1;36"
                : "34";
      emit(`\x1b[${sgr}m${rest}\x1b[0m`);
      continue;
    }
    let last = 0,
      pending = "",
      markers = false;
    for (const match of line.matchAll(SECTION)) {
      pending += line.slice(last, match.index);
      last = match.index! + match[0].length;
      markers = true;
      if (pending.replace(CSI, "").replace(CONTROL, "")) emit(pending);
      pending = "";
      if (header) emit("");
      const [, kind, time, name, options] = match;
      if (kind === "start") {
        const section = {
          id: sections.length,
          name,
          start: Number(time),
          end: null,
          collapsed: /(?:^|,)collapsed=true(?:,|$)/.test(options ?? ""),
        };
        sections.push(section);
        open.push(section);
        header = section;
      } else {
        let index = open.length - 1;
        while (index >= 0 && open[index].name !== name) index--;
        if (index >= 0) {
          open[index].end = Number(time);
          open.splice(index);
        }
      }
    }
    pending += line.slice(last);
    if (!markers || header || pending.replace(CSI, "").replace(CONTROL, "")) emit(pending);
  }
  if (header) emit("");
  while (lines.length && !lines[lines.length - 1].spans.length && !lines[lines.length - 1].header)
    lines.pop();
  return lines;
}

export const jobLogText = (lines: LogLine[]) =>
  lines.map((line) => line.spans.map((span) => span.text).join("")).join("\n");
