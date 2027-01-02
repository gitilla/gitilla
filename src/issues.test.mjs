import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collectIssueFacets,
  filterIssuesLocally,
  insertIssueReference,
  issueBranchPrefix,
  issuesCommandNames,
  safeIssueUrl,
  slugifyIssueBranch,
  UNASSIGNED_FILTER,
} from "./issues.ts";

test("chooses branch prefix from labels and generates clean git-safe slugs", () => {
  assert.equal(issueBranchPrefix([{ name: "Bug" }]), "fix");
  assert.equal(issueBranchPrefix([{ name: "enhancement" }]), "feat");
  assert.equal(issueBranchPrefix([{ name: "documentation" }]), "docs");
  assert.equal(issueBranchPrefix([{ name: "chore" }]), "chore");
  assert.equal(issueBranchPrefix([{ name: "ui" }]), "issue");

  assert.equal(
    slugifyIssueBranch({
      number: 142,
      title: "Sezione Issues: supporto GitHub, GitLab & Forgejo!",
      labels: [{ name: "enhancement", color: null, description: null }],
    }),
    "feat/142-sezione-issues-supporto-github-gitlab-forgejo",
  );
  assert.equal(
    slugifyIssueBranch({
      number: 7,
      title: "Crash su è/à/ù file vuoto",
      labels: [{ name: "bug", color: null, description: null }],
    }),
    "fix/7-crash-su-e-a-u-file-vuoto",
  );
  assert.equal(
    slugifyIssueBranch({
      number: 99,
      title: "   !!!   ",
      labels: [],
    }),
    "issue/99",
  );
});

test("inserts #N into commit summaries idempotently", () => {
  assert.equal(insertIssueReference("", 42), "#42 ");
  assert.equal(insertIssueReference("fix: handle empty diff", 42), "fix: handle empty diff #42");
  assert.equal(
    insertIssueReference("fix: handle empty diff #42", 42),
    "fix: handle empty diff #42",
  );
  assert.equal(
    insertIssueReference("fix: handle (#42) empty diff", 42),
    "fix: handle (#42) empty diff",
  );
  // #420 must not block inserting #42
  assert.equal(insertIssueReference("fix: relate #420", 42), "fix: relate #420 #42");
});

test("filters issues locally by search, label, assignee and unassigned", () => {
  const sample = [
    {
      number: 10,
      title: "Fix crash on startup",
      state: "open",
      stateReason: null,
      author: { username: "marco", name: null, avatarUrl: null },
      assignees: [{ username: "luca", name: null, avatarUrl: null }],
      labels: [{ name: "bug", color: "#ff6961", description: null }],
      milestone: "v1.0",
      commentsCount: 2,
      createdAt: "2026-12-20T10:00:00Z",
      updatedAt: null,
      webUrl: "https://github.com/gitilla/gitilla/issues/10",
    },
    {
      number: 11,
      title: "Add issues tab",
      state: "open",
      stateReason: null,
      author: { username: "sara", name: null, avatarUrl: null },
      assignees: [],
      labels: [{ name: "enhancement", color: "#0a84ff", description: null }],
      milestone: null,
      commentsCount: 0,
      createdAt: "2026-12-21T10:00:00Z",
      updatedAt: null,
      webUrl: "https://github.com/gitilla/gitilla/issues/11",
    },
  ];

  assert.equal(filterIssuesLocally(sample, { search: "#10", label: "", assignee: "" }).length, 1);
  assert.equal(filterIssuesLocally(sample, { search: "", label: "bug", assignee: "" }).length, 1);
  assert.equal(filterIssuesLocally(sample, { search: "", label: "", assignee: "luca" }).length, 1);
  assert.equal(
    filterIssuesLocally(sample, { search: "", label: "", assignee: UNASSIGNED_FILTER })[0].number,
    11,
  );

  const facets = collectIssueFacets(sample);
  assert.deepEqual(
    facets.labels.map((l) => l.name),
    ["bug", "enhancement"],
  );
  assert.deepEqual(facets.assignees, ["luca"]);
});

test("maps provider command names and validates safe issue URLs", () => {
  assert.deepEqual(issuesCommandNames("github"), {
    list: "github_issues",
    detail: "github_issue_detail",
  });
  assert.deepEqual(issuesCommandNames("gitlab"), {
    list: "gitlab_issues",
    detail: "gitlab_issue_detail",
  });
  assert.deepEqual(issuesCommandNames("forgejo"), {
    list: "forgejo_issues",
    detail: "forgejo_issue_detail",
  });

  assert.equal(
    safeIssueUrl("github", "https://github.com/gitilla/gitilla/issues/10", "https://github.com/"),
    "https://github.com/gitilla/gitilla/issues/10",
  );
  assert.equal(
    safeIssueUrl("github", "https://evil.example/issues/10", "https://github.com/"),
    null,
  );
  assert.equal(safeIssueUrl("gitlab", "javascript:alert(1)", "https://gitlab.com/"), null);
  // Subpath prefix bypass must be rejected when instance has no trailing slash.
  assert.equal(
    safeIssueUrl("forgejo", "https://example.com/git-evil/issues/1", "https://example.com/git"),
    null,
  );
  assert.equal(
    safeIssueUrl("forgejo", "https://example.com/git/org/repo/issues/1", "https://example.com/git"),
    "https://example.com/git/org/repo/issues/1",
  );
});
