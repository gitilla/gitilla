import assert from "node:assert/strict";
import test from "node:test";
import {
  appendCommentToDetail,
  canManageComment,
  clearPrDraft,
  collectPullRequestFacets,
  countDiscussionComments,
  filterPullRequestsLocally,
  matchesBranchFilter,
  NO_REVIEWER_FILTER,
  prCommands,
  prDraftKey,
  prRefPrefix,
  readPrDraft,
  removeCommentFromDetail,
  safePullRequestUrl,
  updateCommentInDetail,
  writePrDraft,
} from "./pullRequests.ts";

const sampleItems = [
  {
    number: 142,
    title: "Add GitLab MR comments",
    state: "open",
    draft: false,
    sourceBranch: "feat/mr-comments",
    targetBranch: "main",
    sourceProjectId: 10,
    targetProjectId: 10,
    sha: "abc123",
    author: { username: "marco", name: "Marco", avatarUrl: null },
    reviewers: [{ username: "elena", name: "Elena", avatarUrl: null }],
    labels: [{ name: "feature", color: "#0a84ff", description: null }],
    commentsCount: 2,
    createdAt: "2026-12-20T10:00:00Z",
    updatedAt: "2026-12-21T10:00:00Z",
    webUrl: "https://gitlab.com/gitilla/gitilla/-/merge_requests/142",
  },
  {
    number: 139,
    title: "Fix upload images on self-hosted",
    state: "open",
    draft: true,
    sourceBranch: "fix/uploads",
    targetBranch: "release/0.11",
    sourceProjectId: 11,
    targetProjectId: 10,
    sha: "def456",
    author: { username: "elena", name: "Elena", avatarUrl: null },
    reviewers: [],
    labels: [{ name: "bug", color: "#ff6961", description: null }],
    commentsCount: 0,
    createdAt: "2026-12-19T10:00:00Z",
    updatedAt: null,
    webUrl: "https://gitlab.com/gitilla/gitilla/-/merge_requests/139",
  },
];

test("prRefPrefix and prCommands match each provider", () => {
  assert.equal(prRefPrefix("gitlab"), "!");
  assert.equal(prRefPrefix("github"), "#");
  assert.equal(prRefPrefix("forgejo"), "#");
  assert.equal(prRefPrefix("bitbucket"), "#");

  assert.equal(prCommands("gitlab").list, "gitlab_pr_list");
  assert.equal(prCommands("github").updateComment, "github_pr_comment_update");
  assert.equal(prCommands("forgejo").deleteComment, "forgejo_pr_comment_delete");
  assert.equal(prCommands("bitbucket").detail, "bitbucket_pr_detail");
});

test("filterPullRequestsLocally filters by search, author, reviewer, and branch", () => {
  assert.equal(
    filterPullRequestsLocally(sampleItems, { search: "!142", author: "", reviewer: "", branch: "" })
      .length,
    1,
  );
  assert.equal(
    filterPullRequestsLocally(sampleItems, {
      search: "fix/uploads",
      author: "",
      reviewer: "",
      branch: "",
    })[0]?.number,
    139,
  );
  assert.equal(
    filterPullRequestsLocally(sampleItems, {
      search: "",
      author: "ELENA",
      reviewer: "",
      branch: "",
    })[0]?.number,
    139,
  );
  assert.equal(
    filterPullRequestsLocally(sampleItems, {
      search: "",
      author: "",
      reviewer: "elena",
      branch: "",
    })[0]?.number,
    142,
  );
  assert.equal(
    filterPullRequestsLocally(sampleItems, {
      search: "",
      author: "",
      reviewer: NO_REVIEWER_FILTER,
      branch: "",
    })[0]?.number,
    139,
  );
  assert.equal(
    filterPullRequestsLocally(sampleItems, {
      search: "",
      author: "",
      reviewer: "",
      branch: "target:release/0.11",
    })[0]?.number,
    139,
  );
  assert.equal(matchesBranchFilter(sampleItems[0], "source:feat/mr-comments"), true);
  assert.equal(matchesBranchFilter(sampleItems[0], "source:main"), false);
});

test("collectPullRequestFacets gathers sorted unique authors, reviewers, and branches", () => {
  const facets = collectPullRequestFacets(sampleItems);
  assert.deepEqual(facets.authors, ["elena", "marco"]);
  assert.deepEqual(facets.reviewers, ["elena"]);
  assert.deepEqual(facets.sourceBranches, ["feat/mr-comments", "fix/uploads"]);
  assert.deepEqual(facets.targetBranches, ["main", "release/0.11"]);
});

test("canManageComment checks non-system ownership case-insensitively", () => {
  const own = { author: { username: "Marco", name: null, avatarUrl: null }, system: false };
  const sys = { author: { username: "marco", name: null, avatarUrl: null }, system: true };
  assert.equal(canManageComment(own, "marco"), true);
  assert.equal(canManageComment(own, "elena"), false);
  assert.equal(canManageComment(own, null), false);
  assert.equal(canManageComment(sys, "marco"), false);
});

test("detail discussion mutations append, reply, update, and remove comments cleanly", () => {
  let detail = {
    pullRequest: { ...sampleItems[0], commentsCount: 1 },
    body: "Initial body",
    discussions: [
      {
        id: "disc-1",
        individualNote: false,
        canReply: true,
        notes: [
          {
            id: 100,
            discussionId: "disc-1",
            author: { username: "elena", name: "Elena", avatarUrl: null },
            authorAssociation: null,
            body: "First note",
            createdAt: "2026-12-20T11:00:00Z",
            updatedAt: null,
            webUrl: null,
            system: false,
            resolvable: false,
            resolved: false,
          },
        ],
      },
    ],
  };

  // Reply to existing GitLab discussion
  detail = appendCommentToDetail(
    detail,
    {
      id: 101,
      discussionId: "disc-1",
      author: { username: "marco", name: "Marco", avatarUrl: null },
      authorAssociation: null,
      body: "Reply text",
      createdAt: "2026-12-20T12:00:00Z",
      updatedAt: null,
      webUrl: null,
      system: false,
      resolvable: false,
      resolved: false,
    },
    "gitlab",
    "disc-1",
  );
  assert.equal(detail.discussions.length, 1);
  assert.equal(detail.discussions[0].notes.length, 2);
  assert.equal(countDiscussionComments(detail.discussions), 2);
  assert.equal(detail.pullRequest.commentsCount, 2);

  // Duplicate comment ID is a no-op and does not inflate commentsCount
  const afterDup = appendCommentToDetail(
    detail,
    detail.discussions[0].notes[1],
    "gitlab",
    "disc-1",
  );
  assert.equal(afterDup.pullRequest.commentsCount, 2);
  assert.equal(afterDup.discussions[0].notes.length, 2);

  // Edit comment
  detail = updateCommentInDetail(detail, {
    ...detail.discussions[0].notes[1],
    body: "Edited reply text",
    updatedAt: "2026-12-20T12:05:00Z",
  });
  assert.equal(detail.discussions[0].notes[1].body, "Edited reply text");

  // Delete reply
  detail = removeCommentFromDetail(detail, 101);
  assert.equal(detail.discussions[0].notes.length, 1);
  assert.equal(detail.pullRequest.commentsCount, 1);

  // Delete last note drops discussion
  detail = removeCommentFromDetail(detail, 100);
  assert.equal(detail.discussions.length, 0);
  assert.equal(detail.pullRequest.commentsCount, 0);
});

test("draft storage persists and clears drafts across retries", () => {
  const map = new Map();
  const fakeStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
  const key = prDraftKey("gitlab", "https://gitlab.com/", "origin", 142, "new");
  writePrDraft(key, "Unsent comment draft", fakeStorage);
  assert.equal(readPrDraft(key, fakeStorage), "Unsent comment draft");
  clearPrDraft(key, fakeStorage);
  assert.equal(readPrDraft(key, fakeStorage), "");
});

test("safePullRequestUrl enforces protocol and instance origin", () => {
  assert.equal(
    safePullRequestUrl(
      "gitlab",
      "https://gitlab.com/org/repo/-/merge_requests/1",
      "https://gitlab.com/",
    ),
    "https://gitlab.com/org/repo/-/merge_requests/1",
  );
  assert.equal(
    safePullRequestUrl(
      "gitlab",
      "https://evil.example/org/repo/-/merge_requests/1",
      "https://gitlab.com/",
    ),
    null,
  );
  assert.equal(
    safePullRequestUrl(
      "forgejo",
      "http://forgejo.local:3000/org/repo/pulls/1",
      "http://forgejo.local:3000/",
    ),
    "http://forgejo.local:3000/org/repo/pulls/1",
  );
  assert.equal(
    safePullRequestUrl("github", "http://github.com/org/repo/pull/1", "https://github.com/"),
    null,
  );
});
