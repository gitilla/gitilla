import type { IssueLabel, IssueProvider, IssueUser } from "./issues";

export type PullRequestProvider = IssueProvider | "bitbucket";
export type PullRequestStateFilter = "open" | "merged" | "closed" | "all";
export type PullRequestUser = IssueUser;
export type PullRequestLabel = IssueLabel;

export const NO_REVIEWER_FILTER = "__none__";

export type PullRequestSummary = {
  number: number;
  title: string;
  state: "open" | "merged" | "closed" | string;
  draft: boolean;
  sourceBranch: string;
  targetBranch: string;
  sourceProjectId: number | null;
  targetProjectId: number | null;
  sha: string | null;
  author: PullRequestUser | null;
  reviewers: PullRequestUser[];
  labels: PullRequestLabel[];
  commentsCount: number;
  createdAt: string;
  updatedAt: string | null;
  webUrl: string;
};

export type PullRequestComment = {
  id: number;
  discussionId: string | null;
  author: PullRequestUser | null;
  authorAssociation: string | null;
  body: string;
  createdAt: string;
  updatedAt: string | null;
  webUrl: string | null;
  system: boolean;
  resolvable: boolean;
  resolved: boolean;
  filePath?: string | null;
  line?: number | null;
  oldLine?: number | null;
};

export type PullRequestDiscussion = {
  id: string;
  individualNote: boolean;
  canReply: boolean;
  notes: PullRequestComment[];
};

export type PullRequestDetail = {
  pullRequest: PullRequestSummary;
  body: string;
  discussions: PullRequestDiscussion[];
};

export type PullRequestPage = {
  items: PullRequestSummary[];
  nextPage: number | null;
};

export type PullRequestQuery = {
  state: PullRequestStateFilter;
  search: string;
  author: string;
  reviewer: string;
  branch: string;
  page: number;
};

export type ForgePullRequestError = {
  code: string;
  retryAfter?: number | null;
  reason?: string | null;
};

export function prRefPrefix(provider: PullRequestProvider): "!" | "#" {
  return provider === "gitlab" ? "!" : "#";
}

export function prCommands(provider: PullRequestProvider): {
  list: string;
  detail: string;
  createComment: string;
  updateComment: string;
  deleteComment: string;
} {
  if (provider === "github") {
    return {
      list: "github_pr_list",
      detail: "github_pr_detail",
      createComment: "github_pr_comment_create",
      updateComment: "github_pr_comment_update",
      deleteComment: "github_pr_comment_delete",
    };
  }
  if (provider === "forgejo") {
    return {
      list: "forgejo_pr_list",
      detail: "forgejo_pr_detail",
      createComment: "forgejo_pr_comment_create",
      updateComment: "forgejo_pr_comment_update",
      deleteComment: "forgejo_pr_comment_delete",
    };
  }
  if (provider === "bitbucket") {
    // Read-only: the panel offers no way to write a comment.
    return {
      list: "bitbucket_pr_list",
      detail: "bitbucket_pr_detail",
      createComment: "",
      updateComment: "",
      deleteComment: "",
    };
  }
  return {
    list: "gitlab_pr_list",
    detail: "gitlab_pr_detail",
    createComment: "gitlab_pr_comment_create",
    updateComment: "gitlab_pr_comment_update",
    deleteComment: "gitlab_pr_comment_delete",
  };
}

export function matchesBranchFilter(
  item: Pick<PullRequestSummary, "sourceBranch" | "targetBranch">,
  rawBranch: string,
): boolean {
  const trimmed = rawBranch.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("source:")) {
    const name = trimmed.slice("source:".length).trim().toLowerCase();
    return !name || item.sourceBranch.toLowerCase() === name;
  }
  if (trimmed.startsWith("target:")) {
    const name = trimmed.slice("target:".length).trim().toLowerCase();
    return !name || item.targetBranch.toLowerCase() === name;
  }
  const needle = trimmed.toLowerCase();
  return item.sourceBranch.toLowerCase() === needle || item.targetBranch.toLowerCase() === needle;
}

export function filterPullRequestsLocally(
  items: readonly PullRequestSummary[],
  filters: { search: string; author: string; reviewer: string; branch: string },
): PullRequestSummary[] {
  const q = filters.search.trim().toLowerCase();
  const author = filters.author.trim().toLowerCase();
  const reviewer = filters.reviewer.trim().toLowerCase();
  return items.filter((item) => {
    if (author && item.author?.username.toLowerCase() !== author) return false;
    if (reviewer === NO_REVIEWER_FILTER && item.reviewers.length > 0) return false;
    if (
      reviewer &&
      reviewer !== NO_REVIEWER_FILTER &&
      !item.reviewers.some((u) => u.username.toLowerCase() === reviewer)
    ) {
      return false;
    }
    if (!matchesBranchFilter(item, filters.branch)) return false;
    if (q) {
      const hay = [
        `!${item.number}`,
        `#${item.number}`,
        String(item.number),
        item.title,
        item.sourceBranch,
        item.targetBranch,
        item.author?.username ?? "",
        item.author?.name ?? "",
        ...item.reviewers.map((r) => r.username),
        ...item.labels.map((l) => l.name),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function collectPullRequestFacets(items: readonly PullRequestSummary[]): {
  authors: string[];
  reviewers: string[];
  sourceBranches: string[];
  targetBranches: string[];
} {
  const authors = new Set<string>();
  const reviewers = new Set<string>();
  const sourceBranches = new Set<string>();
  const targetBranches = new Set<string>();
  for (const item of items) {
    if (item.author?.username) authors.add(item.author.username);
    for (const r of item.reviewers) {
      if (r.username) reviewers.add(r.username);
    }
    if (item.sourceBranch) sourceBranches.add(item.sourceBranch);
    if (item.targetBranch) targetBranches.add(item.targetBranch);
  }
  const sortAlpha = (set: Set<string>) =>
    [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  return {
    authors: sortAlpha(authors),
    reviewers: sortAlpha(reviewers),
    sourceBranches: sortAlpha(sourceBranches),
    targetBranches: sortAlpha(targetBranches),
  };
}

export function canManageComment(
  comment: Pick<PullRequestComment, "author" | "system">,
  connectedUsername: string | null | undefined,
): boolean {
  if (comment.system || !connectedUsername?.trim() || !comment.author?.username) return false;
  return comment.author.username.trim().toLowerCase() === connectedUsername.trim().toLowerCase();
}

export function countDiscussionComments(discussions: readonly PullRequestDiscussion[]): number {
  let total = 0;
  for (const discussion of discussions) {
    for (const note of discussion.notes) {
      if (!note.system) total++;
    }
  }
  return total;
}

export function appendCommentToDetail(
  detail: PullRequestDetail,
  comment: PullRequestComment,
  provider: PullRequestProvider,
  targetDiscussionId?: string | null,
): PullRequestDetail {
  const discussionId = targetDiscussionId || comment.discussionId;
  const discussions = detail.discussions.map((d) => ({ ...d, notes: [...d.notes] }));
  if (discussionId) {
    const existing = discussions.find((d) => d.id === discussionId);
    if (existing) {
      if (existing.notes.some((n) => n.id === comment.id)) {
        return detail;
      }
      existing.notes.push(comment);
      return {
        ...detail,
        pullRequest: {
          ...detail.pullRequest,
          commentsCount: Math.max(
            detail.pullRequest.commentsCount + 1,
            countDiscussionComments(discussions),
          ),
        },
        discussions,
      };
    }
  }
  const newDiscussion: PullRequestDiscussion = {
    id: discussionId || String(comment.id),
    individualNote: provider !== "gitlab",
    canReply: provider === "gitlab" && Boolean(discussionId),
    notes: [comment],
  };
  discussions.push(newDiscussion);
  return {
    ...detail,
    pullRequest: {
      ...detail.pullRequest,
      commentsCount: Math.max(
        detail.pullRequest.commentsCount + 1,
        countDiscussionComments(discussions),
      ),
    },
    discussions,
  };
}

export function updateCommentInDetail(
  detail: PullRequestDetail,
  updated: PullRequestComment,
): PullRequestDetail {
  const discussions = detail.discussions.map((discussion) => ({
    ...discussion,
    notes: discussion.notes.map((note) =>
      note.id === updated.id
        ? {
            ...note,
            body: updated.body,
            updatedAt: updated.updatedAt ?? note.updatedAt,
          }
        : note,
    ),
  }));
  return { ...detail, discussions };
}

export function removeCommentFromDetail(
  detail: PullRequestDetail,
  commentId: number,
): PullRequestDetail {
  let removed = false;
  const discussions: PullRequestDiscussion[] = [];
  for (const discussion of detail.discussions) {
    const nextNotes = discussion.notes.filter((note) => {
      if (note.id === commentId) {
        removed = true;
        return false;
      }
      return true;
    });
    if (nextNotes.length > 0) {
      discussions.push({ ...discussion, notes: nextNotes });
    }
  }
  if (!removed) return detail;
  return {
    ...detail,
    pullRequest: {
      ...detail.pullRequest,
      commentsCount: Math.max(0, detail.pullRequest.commentsCount - 1),
    },
    discussions,
  };
}

export function safePullRequestUrl(
  provider: PullRequestProvider,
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

export function forgePullRequestError(error: unknown): ForgePullRequestError {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? (error as ForgePullRequestError)
    : { code: "internal" };
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const DRAFT_PREFIX = "gitilla.prDraft:";
const memoryDrafts = new Map<string, string>();

function defaultDraftStorage(): DraftStorage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function prDraftKey(
  provider: PullRequestProvider,
  instance: string,
  remote: string,
  number: number,
  scope: string,
): string {
  return `${DRAFT_PREFIX}${provider}|${instance}|${remote}|${number}|${scope}`;
}

export function readPrDraft(
  key: string,
  storage: DraftStorage | null = defaultDraftStorage(),
): string {
  if (memoryDrafts.has(key)) return memoryDrafts.get(key) ?? "";
  try {
    const saved = storage?.getItem(key);
    if (typeof saved === "string") {
      memoryDrafts.set(key, saved);
      return saved;
    }
  } catch {
    /* ignore storage restrictions */
  }
  return "";
}

export function writePrDraft(
  key: string,
  value: string,
  storage: DraftStorage | null = defaultDraftStorage(),
): void {
  if (!value) {
    clearPrDraft(key, storage);
    return;
  }
  memoryDrafts.set(key, value);
  try {
    storage?.setItem(key, value);
  } catch {
    /* ignore storage quota/restrictions */
  }
}

export function clearPrDraft(
  key: string,
  storage: DraftStorage | null = defaultDraftStorage(),
): void {
  memoryDrafts.delete(key);
  try {
    storage?.removeItem(key);
  } catch {
    /* ignore */
  }
}
