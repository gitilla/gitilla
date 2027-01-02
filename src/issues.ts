export type IssueProvider = "github" | "gitlab" | "forgejo";
export type IssueStateFilter = "open" | "closed" | "all";

export type IssueUser = {
  username: string;
  name: string | null;
  avatarUrl: string | null;
};

export type IssueLabel = {
  name: string;
  color: string | null;
  description: string | null;
};

export type IssueSummary = {
  number: number;
  title: string;
  state: "open" | "closed" | string;
  stateReason: string | null;
  author: IssueUser | null;
  assignees: IssueUser[];
  labels: IssueLabel[];
  milestone: string | null;
  commentsCount: number;
  createdAt: string;
  updatedAt: string | null;
  webUrl: string;
};

export type IssueComment = {
  id: number;
  author: IssueUser | null;
  authorAssociation: string | null;
  body: string;
  createdAt: string;
  updatedAt: string | null;
  webUrl: string | null;
};

export type IssueDetail = {
  issue: IssueSummary;
  body: string;
  comments: IssueComment[];
};

export type IssuePage = {
  items: IssueSummary[];
  nextPage: number | null;
};

export type IssueQuery = {
  state: IssueStateFilter;
  search: string;
  label: string;
  assignee: string;
  page: number;
};

export type IssueJumpTarget = {
  id: number;
  number: number;
  remote?: string;
  provider?: IssueProvider;
};

export type ForgeIssueError = {
  code: string;
  retryAfter?: number | null;
  reason?: string | null;
};

export const UNASSIGNED_FILTER = "__none__";

const BUG_LABELS = new Set(["bug", "defect", "hotfix", "regression", "crash", "fix"]);
const FEAT_LABELS = new Set(["enhancement", "feature", "feat"]);
const DOCS_LABELS = new Set(["documentation", "docs", "doc"]);
const CHORE_LABELS = new Set(["chore", "refactor", "maintenance", "dependencies"]);

/** Picks a conventional branch prefix from an issue's labels, falling back to `issue`. */
export function issueBranchPrefix(labels: readonly Pick<IssueLabel, "name">[]): string {
  const names = labels.map((label) => label.name.trim().toLowerCase());
  if (
    names.some(
      (name) => BUG_LABELS.has(name) || name.startsWith("type: bug") || name.startsWith("kind/bug"),
    )
  )
    return "fix";
  if (
    names.some(
      (name) =>
        FEAT_LABELS.has(name) || name.startsWith("type: feat") || name.startsWith("kind/feature"),
    )
  )
    return "feat";
  if (names.some((name) => DOCS_LABELS.has(name))) return "docs";
  if (names.some((name) => CHORE_LABELS.has(name))) return "chore";
  return "issue";
}

/** Generates a clean, Git-safe branch name suggestion from an issue (e.g. `fix/142-crash-on-empty-diff`). */
export function slugifyIssueBranch(
  issue: Pick<IssueSummary, "number" | "title" | "labels">,
  maxSlugLength = 48,
): string {
  const prefix = issueBranchPrefix(issue.labels);
  const normalized = issue.title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let slug = normalized;
  if (slug.length > maxSlugLength) {
    const cut = slug.slice(0, maxSlugLength);
    const lastDash = cut.lastIndexOf("-");
    slug = (lastDash >= 12 ? cut.slice(0, lastDash) : cut).replace(/-+$/g, "");
  }
  return slug ? `${prefix}/${issue.number}-${slug}` : `${prefix}/${issue.number}`;
}

/** Inserts `#N` into a commit summary without duplicating it if already referenced. */
export function insertIssueReference(summary: string, number: number): string {
  if (!Number.isInteger(number) || number <= 0) return summary;
  const ref = `#${number}`;
  const alreadyReferenced = new RegExp(`(?:^|[^\\w])#${number}(?!\\d)`).test(summary);
  if (alreadyReferenced) return summary;
  const trimmed = summary.trimEnd();
  if (!trimmed) return `${ref} `;
  return `${trimmed} ${ref}`;
}

/** Instant client-side filtering on the currently loaded issue list. */
export function filterIssuesLocally(
  items: readonly IssueSummary[],
  filters: { search: string; label: string; assignee: string },
): IssueSummary[] {
  const q = filters.search.trim().toLowerCase();
  const label = filters.label.trim().toLowerCase();
  const assignee = filters.assignee.trim().toLowerCase();
  return items.filter((issue) => {
    if (label && !issue.labels.some((entry) => entry.name.toLowerCase() === label)) return false;
    if (assignee === UNASSIGNED_FILTER && issue.assignees.length > 0) return false;
    if (
      assignee &&
      assignee !== UNASSIGNED_FILTER &&
      !issue.assignees.some((u) => u.username.toLowerCase() === assignee)
    )
      return false;
    if (q) {
      const hay = [
        `#${issue.number}`,
        String(issue.number),
        issue.title,
        issue.author?.username ?? "",
        issue.milestone ?? "",
        ...issue.labels.map((l) => l.name),
        ...issue.assignees.map((a) => a.username),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Collects sorted unique labels and assignees across loaded issues for filter dropdowns. */
export function collectIssueFacets(items: readonly IssueSummary[]): {
  labels: IssueLabel[];
  assignees: string[];
} {
  const labelMap = new Map<string, IssueLabel>();
  const assigneeSet = new Set<string>();
  for (const issue of items) {
    for (const label of issue.labels) {
      const key = label.name.toLowerCase();
      if (!labelMap.has(key)) labelMap.set(key, label);
    }
    for (const assignee of issue.assignees) {
      if (assignee.username) assigneeSet.add(assignee.username);
    }
  }
  const labels = [...labelMap.values()].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
  const assignees = [...assigneeSet].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
  return { labels, assignees };
}

export function safeIssueUrl(
  provider: IssueProvider,
  raw: string | null | undefined,
  instance: string,
): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const base = new URL(instance);
    const basePath = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
    const protocolOk =
      provider === "forgejo"
        ? url.protocol === "https:" || url.protocol === "http:"
        : url.protocol === "https:";
    return protocolOk &&
      url.origin === base.origin &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith(basePath)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function forgeIssueError(_provider: IssueProvider, error: unknown): ForgeIssueError {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? (error as ForgeIssueError)
    : { code: "internal" };
}

export function issuesCommandNames(provider: IssueProvider): { list: string; detail: string } {
  if (provider === "github") return { list: "github_issues", detail: "github_issue_detail" };
  if (provider === "forgejo") return { list: "forgejo_issues", detail: "forgejo_issue_detail" };
  return { list: "gitlab_issues", detail: "gitlab_issue_detail" };
}
