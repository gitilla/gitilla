// Shared by the isolated tour frame and the screenshot harness. Never install these mocks in the main window.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Commit, History } from "./HistoryGraph";
import type { ChangedFile, WorktreeChanges } from "./worktree";
import type { PreflightReport, WorkflowDefinition } from "./workflows";
import type { Pipeline, PipelineDetail } from "./gitlab";

const params = new URLSearchParams(location.search);
export const scene = params.get("scene") ?? "graph";

const isConflictScene = () =>
  scene === "conflict" || window.frameElement?.getAttribute("data-step") === "conflicts";

let demoUndone = false;

export const REPO_MAIN = "/demo/acme-commerce";

const sha = (n: number) =>
  (0x9a4f0000 + n * 7919).toString(16).padStart(8, "0") +
  (0x2c810000 + n * 3571).toString(16).padStart(8, "0") +
  (0x7e130000 + n * 104729).toString(16).padStart(8, "0") +
  (0x4b550000 + n * 6133).toString(16).padStart(8, "0") +
  (0x1f0a0000 + n * 2297).toString(16).padStart(8, "0");

const baseNow = Math.floor(Date.now() / 1000) - 900;
const authors = [
  { name: "Elena Chen", email: "elena@acme.example" },
  { name: "Marcus Weber", email: "marcus@acme.example" },
  { name: "Priya Nair", email: "priya@acme.example" },
  { name: "Tomasz Nowak", email: "tomasz@acme.example" },
];

const mkCommit = (
  idNum: number,
  parents: number[],
  subject: string,
  authorIdx: number,
  hoursAgo: number,
): Commit => ({
  id: sha(idNum),
  parents: parents.map(sha),
  subject,
  author: authors[authorIdx].name,
  authorEmail: authors[authorIdx].email,
  timestamp: baseNow - hoursAgo * 3600,
});

// Rich multi-lane commit history with main, release/2.4, feat/checkout-tax, fix/webhook-retry, and tags.
const commits: Commit[] = [
  mkCommit(20, [19], "feat(tax): add EU VAT exemption rule for B2B invoices", 0, 1),
  mkCommit(19, [16], "test(tax): cover multi-currency rounding edge cases", 0, 3),
  mkCommit(18, [17, 15], "Merge branch 'fix/webhook-retry' into main", 1, 2),
  mkCommit(17, [16], "chore(release): prepare v2.4.0 changelog and lockfile", 2, 4),
  mkCommit(16, [14, 12], "Merge branch 'feat/saved-carts' into main", 0, 6),
  mkCommit(15, [13], "fix(webhooks): cap exponential backoff at 60 seconds", 3, 5),
  mkCommit(14, [11], "perf(graph): stream order totals without extra clone", 1, 9),
  mkCommit(13, [11], "fix(webhooks): persist idempotency key across retries", 3, 11),
  mkCommit(12, [10], "feat(cart): restore expired coupons on session resume", 2, 13),
  mkCommit(11, [9, 8], "Merge branch 'release/2.4' into main", 0, 18),
  mkCommit(10, [9], "feat(cart): add local draft persistence adapter", 2, 22),
  mkCommit(9, [7], "refactor(pricing): extract currency precision helper", 1, 28),
  mkCommit(8, [6], "fix(release): backport Stripe API version header", 0, 31),
  mkCommit(7, [6], "docs(api): document checkout error codes", 3, 36),
  mkCommit(6, [5, 4], "Merge branch 'feat/apple-pay' into main", 1, 44),
  mkCommit(5, [3], "chore(deps): bump rustls and reqwest patch releases", 2, 52),
  mkCommit(4, [3], "feat(payments): validate Apple Pay merchant session", 0, 56),
  mkCommit(3, [2], "feat(ledger): emit structured audit events on refund", 3, 72),
  mkCommit(2, [1], "ci: split integration tests into parallel matrix jobs", 1, 88),
  mkCommit(1, [], "Initial commit: acme-commerce workspace", 0, 120),
];

const mkFile = (
  path: string,
  status: string,
  indexStatus = " ",
  worktreeStatus = " ",
  originalPath: string | null = null,
): ChangedFile => ({ path, status, indexStatus, worktreeStatus, originalPath });

const normalChanges: WorktreeChanges = {
  bare: false,
  staged: [
    mkFile("src/checkout/vatRules.ts", "added", "A", " "),
    mkFile("src/checkout/summary.ts", "modified", "M", " "),
  ],
  unstaged: [
    mkFile("src/checkout/tax.ts", "modified", " ", "M"),
    mkFile("src/webhooks/retryPolicy.ts", "modified", " ", "M"),
    mkFile("docs/checkout-tax.md", "untracked", "?", "?"),
  ],
  conflicts: [],
};

const conflictChanges: WorktreeChanges = {
  bare: false,
  staged: [mkFile("src/checkout/vatRules.ts", "added", "A", " ")],
  unstaged: [],
  conflicts: [
    mkFile("src/checkout/pricing.ts", "conflicted", "U", "U"),
    mkFile("src/checkout/tax.ts", "conflicted", "U", "U"),
  ],
};

const taxPatch = `diff --git a/src/checkout/tax.ts b/src/checkout/tax.ts
--- a/src/checkout/tax.ts
+++ b/src/checkout/tax.ts
@@ -12,15 +12,21 @@ export interface TaxContext {
   country: string;
   currency: string;
   vatId?: string;
+  reverseCharge?: boolean;
 }
 
 export function calculateLineTax(amountCents: number, ctx: TaxContext): number {
-  const rate = lookupRate(ctx.country);
-  return Math.round(amountCents * rate);
+  if (ctx.reverseCharge && isEuCountry(ctx.country) && validateVatId(ctx.vatId)) {
+    return 0;
+  }
+  const rate = lookupRate(ctx.country);
+  const precision = currencyPrecision(ctx.currency);
+  return roundHalfEven(amountCents * rate, precision);
 }
 
 export function formatTaxBreakdown(subtotal: number, tax: number): string {
-  return \`Subtotal: \${subtotal} · Tax: \${tax}\`;
+  const total = subtotal + tax;
+  return \`Subtotal: \${subtotal} · Tax: \${tax} · Total: \${total}\`;
 }
`;

const conflictOurs = `export interface CartLine {
  sku: string;
  unitPriceCents: number;
  quantity: number;
  taxExempt?: boolean;
}

export function calculateSubtotal(lines: CartLine[]): number {
  return lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
}

export function applyDiscount(subtotalCents: number, couponRate: number): number {
  const cappedRate = Math.min(couponRate, 0.35);
  return Math.max(0, Math.round(subtotalCents * (1 - cappedRate)));
}
`;

const conflictTheirs = `export interface CartLine {
  sku: string;
  unitPriceCents: number;
  quantity: number;
  taxExempt?: boolean;
}

export function calculateSubtotal(lines: CartLine[]): number {
  let subtotal = 0;
  for (const line of lines) {
    if (line.quantity <= 0) continue;
    subtotal += line.unitPriceCents * line.quantity;
  }
  return subtotal;
}

export function applyDiscount(subtotalCents: number, couponRate: number): number {
  if (couponRate <= 0) return subtotalCents;
  const discount = Math.floor(subtotalCents * Math.min(couponRate, 0.4));
  return Math.max(0, subtotalCents - discount);
}
`;

const conflictWorktree = `export interface CartLine {
  sku: string;
  unitPriceCents: number;
  quantity: number;
  taxExempt?: boolean;
}

<<<<<<< HEAD
export function calculateSubtotal(lines: CartLine[]): number {
  return lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
}
=======
export function calculateSubtotal(lines: CartLine[]): number {
  let subtotal = 0;
  for (const line of lines) {
    if (line.quantity <= 0) continue;
    subtotal += line.unitPriceCents * line.quantity;
  }
  return subtotal;
}
>>>>>>> feat/checkout-tax

export const DEFAULT_CURRENCY = "EUR";

<<<<<<< HEAD
export function applyDiscount(subtotalCents: number, couponRate: number): number {
  const cappedRate = Math.min(couponRate, 0.35);
  return Math.max(0, Math.round(subtotalCents * (1 - cappedRate)));
}
=======
export function applyDiscount(subtotalCents: number, couponRate: number): number {
  if (couponRate <= 0) return subtotalCents;
  const discount = Math.floor(subtotalCents * Math.min(couponRate, 0.4));
  return Math.max(0, subtotalCents - discount);
}
>>>>>>> feat/checkout-tax
`;

const workflowList: WorkflowDefinition[] = [
  {
    id: "wf-release-train",
    name: "Release train (dev → staging → main + Tag)",
    description: "Promote tested commits across environments and push a signed SemVer release tag.",
    scope: "shared",
    repoPath: REPO_MAIN,
    favorite: true,
    steps: [
      { type: "fetch", remote: "origin", prune: true },
      {
        type: "promote",
        source: "dev",
        target: "staging",
        strategy: "fast-forward",
        pullBefore: true,
        pushAfter: true,
        remote: "origin",
      },
      {
        type: "promote",
        source: "staging",
        target: "main",
        strategy: "no-ff",
        pullBefore: true,
        pushAfter: true,
        remote: "origin",
      },
      {
        type: "createTag",
        name: "v2.5.0",
        message: "Release {{tag}}",
        push: true,
        remote: "origin",
        promptName: true,
      },
    ],
    guardrails: { autoStash: true, restoreBranch: true },
    lastRunAt: Date.now() - 86400_000 * 2,
    lastRunStatus: "completed",
  },
  {
    id: "wf-hotfix-sync",
    name: "Hotfix backport (main → release/2.4)",
    description: "Bring latest production fixes back to the active maintenance branch.",
    scope: "repo",
    repoPath: REPO_MAIN,
    favorite: true,
    steps: [
      { type: "fetch", remote: "origin", prune: true },
      {
        type: "promote",
        source: "main",
        target: "release/2.4",
        strategy: "auto",
        pullBefore: true,
        pushAfter: true,
        remote: "origin",
      },
    ],
    guardrails: { autoStash: true, restoreBranch: true },
    lastRunAt: Date.now() - 86400_000 * 6,
    lastRunStatus: "completed",
  },
  {
    id: "wf-quick-tag",
    name: "Tag & publish release",
    description: "Create an annotated SemVer tag on the current branch and push to origin.",
    scope: "global",
    repoPath: null,
    favorite: false,
    steps: [
      {
        type: "createTag",
        name: "v2.5.0",
        message: "Release {{tag}}",
        push: true,
        remote: "origin",
        promptName: true,
      },
    ],
    guardrails: { autoStash: false, restoreBranch: false },
    lastRunAt: null,
    lastRunStatus: null,
  },
];

const preflightReport: PreflightReport = {
  workflowId: "wf-release-train",
  workflowName: "Release train (dev → staging → main + Tag)",
  scope: "shared",
  currentBranch: "main",
  workingTreeClean: false,
  dirtyCount: 5,
  willAutoStash: true,
  latestTag: "v2.4.0",
  suggestedPatch: "v2.4.1",
  suggestedMinor: "v2.5.0",
  suggestedMajor: "v3.0.0",
  needsTagInput: true,
  defaultTag: "v2.5.0",
  untrustedCommands: [],
  stepPreviews: [
    {
      index: 0,
      summary: "Fetch origin (--prune)",
      detail: "Sync remote-tracking branches before checking fast-forward eligibility.",
      commitsCount: null,
      fastForward: null,
      warning: null,
      commandPreview: "git fetch origin --prune",
    },
    {
      index: 1,
      summary: "Promote dev → staging",
      detail: "Fast-forward staging and push to origin/staging.",
      commitsCount: 4,
      fastForward: true,
      warning: null,
      commandPreview: "git merge --ff-only dev && git push origin staging",
    },
    {
      index: 2,
      summary: "Promote staging → main",
      detail: "Create merge commit on main and push to origin/main.",
      commitsCount: 6,
      fastForward: false,
      warning: null,
      commandPreview: "git merge --no-ff staging && git push origin main",
    },
    {
      index: 3,
      summary: "Create & push tag v2.5.0",
      detail: "Annotated tag on main pushed to origin.",
      commitsCount: null,
      fastForward: null,
      warning: null,
      commandPreview: "git tag -a v2.5.0 -m 'Release v2.5.0' && git push origin v2.5.0",
    },
  ],
};

const nowIso = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString();

const pipelines: Pipeline[] = [
  {
    id: 48219,
    iid: 914,
    name: "feat(tax): add EU VAT exemption rule for B2B invoices",
    title: "feat(tax): add EU VAT exemption rule for B2B invoices",
    status: "failed",
    ref: "feat/checkout-tax",
    sha: sha(20),
    source: "push",
    created_at: nowIso(4),
    web_url: "https://gitlab.example/acme/acme-commerce/-/pipelines/48219",
    duration: 142,
    user: { name: "Elena Chen", username: "elena" },
  },
  {
    id: 48215,
    iid: 913,
    name: "Merge branch 'fix/webhook-retry' into main",
    title: "Merge branch 'fix/webhook-retry' into main",
    status: "running",
    ref: "main",
    sha: sha(18),
    source: "push",
    created_at: nowIso(12),
    web_url: "https://gitlab.example/acme/acme-commerce/-/pipelines/48215",
    duration: 86,
    user: { name: "Marcus Weber", username: "marcus" },
  },
  {
    id: 48204,
    iid: 912,
    name: "chore(release): prepare v2.4.0 changelog and lockfile",
    title: "chore(release): prepare v2.4.0 changelog and lockfile",
    status: "success",
    ref: "v2.4.0",
    sha: sha(17),
    source: "push",
    created_at: nowIso(75),
    web_url: "https://gitlab.example/acme/acme-commerce/-/pipelines/48204",
    duration: 214,
    user: { name: "Priya Nair", username: "priya" },
  },
  {
    id: 48190,
    iid: 911,
    name: "Merge branch 'feat/saved-carts' into main",
    title: "Merge branch 'feat/saved-carts' into main",
    status: "success",
    ref: "main",
    sha: sha(16),
    source: "merge_request_event",
    created_at: nowIso(185),
    web_url: "https://gitlab.example/acme/acme-commerce/-/pipelines/48190",
    duration: 198,
    user: { name: "Elena Chen", username: "elena" },
  },
];

const pipelineDetailMap: Record<number, PipelineDetail> = {
  48219: {
    pipeline: pipelines[0],
    stages: ["build", "test", "security", "deploy"],
    triggers: [],
    jobs: [
      {
        id: 901,
        name: "typecheck",
        stage: "build",
        status: "success",
        web_url: "https://gitlab.example/acme/acme-commerce/-/jobs/901",
        duration: 24,
        allow_failure: false,
        downstream_pipeline: null,
      },
      {
        id: 902,
        name: "bundle-assets",
        stage: "build",
        status: "success",
        web_url: "https://gitlab.example/acme/acme-commerce/-/jobs/902",
        duration: 31,
        allow_failure: false,
        downstream_pipeline: null,
      },
      {
        id: 903,
        name: "unit-tests",
        stage: "test",
        status: "success",
        web_url: "https://gitlab.example/acme/acme-commerce/-/jobs/903",
        duration: 48,
        allow_failure: false,
        downstream_pipeline: null,
      },
      {
        id: 904,
        name: "integration-tests",
        stage: "test",
        status: "failed",
        web_url: "https://gitlab.example/acme/acme-commerce/-/jobs/904",
        duration: 63,
        allow_failure: false,
        downstream_pipeline: null,
      },
      {
        id: 905,
        name: "dependency-audit",
        stage: "security",
        status: "success",
        web_url: "https://gitlab.example/acme/acme-commerce/-/jobs/905",
        duration: 19,
        allow_failure: true,
        downstream_pipeline: null,
      },
      {
        id: 906,
        name: "deploy-staging",
        stage: "deploy",
        status: "manual",
        web_url: "https://gitlab.example/acme/acme-commerce/-/jobs/906",
        duration: null,
        allow_failure: false,
        downstream_pipeline: null,
      },
    ],
  },
  48215: {
    pipeline: pipelines[1],
    stages: ["build", "test", "deploy"],
    triggers: [],
    jobs: [
      {
        id: 911,
        name: "typecheck",
        stage: "build",
        status: "success",
        web_url: "https://gitlab.example/acme/acme-commerce/-/jobs/911",
        duration: 22,
        allow_failure: false,
        downstream_pipeline: null,
      },
      {
        id: 912,
        name: "unit-tests",
        stage: "test",
        status: "running",
        web_url: "https://gitlab.example/acme/acme-commerce/-/jobs/912",
        duration: 41,
        allow_failure: false,
        downstream_pipeline: null,
      },
      {
        id: 913,
        name: "deploy-prod",
        stage: "deploy",
        status: "created",
        web_url: "https://gitlab.example/acme/acme-commerce/-/jobs/913",
        duration: null,
        allow_failure: false,
        downstream_pipeline: null,
      },
    ],
  },
};

// Only the embedded tour begins with #914 in progress. The screenshot fixture shows its failure.
function demoPipeline() {
  const detail = pipelineDetailMap[48219];
  if (window.frameElement?.getAttribute("data-changed") !== "false") return detail;
  return {
    ...detail,
    pipeline: { ...detail.pipeline, status: "running" },
    jobs: detail.jobs.map((job) => (job.status === "failed" ? { ...job, status: "running" } : job)),
  };
}

const failedJobLogText = [
  "\x1b[32;1m$ npm run test:integration -- --filter=checkout-tax\x1b[0m",
  "RUN  v2.1.4 /builds/acme/acme-commerce",
  " \x1b[32m✓\x1b[0m tests/checkout/vatRules.spec.ts (6 tests) 142ms",
  " \x1b[32m✓\x1b[0m tests/checkout/rounding.spec.ts (11 tests) 218ms",
  " \x1b[31m×\x1b[0m tests/checkout/reverseCharge.spec.ts (4 tests | \x1b[31m1 failed\x1b[0m) 309ms",
  "",
  "\x1b[31;1mFAIL\x1b[0m  reverseCharge > applies 0% VAT for valid DE company VAT ID",
  "  AssertionError: expected \x1b[31m1900\x1b[0m to be \x1b[32m0\x1b[0m",
  "  \x1b[2m❯ src/checkout/tax.ts:20:10\x1b[0m",
  "    19|   if (ctx.reverseCharge && isEuCountry(ctx.country) && validateVatId(ctx.vatId)) {",
  "    20|     return 0;",
  "",
  "\x1b[31;1mERROR: Job failed: exit code 1\x1b[0m",
].join("\n");

const demoIssues = [
  {
    issue: {
      number: 42,
      title: "Checkout timeout on second payment retry",
      state: "open",
      stateReason: null,
      author: { username: "elena", name: "Elena Chen", avatarUrl: null },
      assignees: [{ username: "marcus", name: "Marcus Weber", avatarUrl: null }],
      labels: [
        { name: "bug", color: "ce4242", description: null },
        { name: "checkout", color: "3b82f6", description: null },
      ],
      milestone: "v2.5",
      commentsCount: 1,
      createdAt: nowIso(30),
      updatedAt: nowIso(10),
      webUrl: "https://gitlab.example/acme/acme-commerce/-/issues/42",
    },
    body: [
      "When the payment gateway returns `504` on the first attempt, `retryPolicy.ts` waits past the client timeout before retrying.",
      "",
      "- [x] Reproduce with `retryDelay = 1000`",
      "- [ ] Cap exponential backoff under the 30s checkout budget",
      "- [ ] Add regression test in `tests/webhooks/retryPolicy.spec.ts`",
    ].join("\n"),
    comments: [
      {
        id: 1001,
        author: { username: "marcus", name: "Marcus Weber", avatarUrl: null },
        authorAssociation: null,
        body: "Confirmed on staging — capping backoff at `60s` isn't enough for interactive checkout requests, we need a separate `8s` cap.",
        createdAt: nowIso(14),
        updatedAt: null,
        webUrl: null,
      },
    ],
  },
  {
    issue: {
      number: 39,
      title: "Support EU B2B reverse-charge VAT exemption",
      state: "open",
      stateReason: null,
      author: { username: "priya", name: "Priya Nair", avatarUrl: null },
      assignees: [{ username: "elena", name: "Elena Chen", avatarUrl: null }],
      labels: [{ name: "enhancement", color: "2da44e", description: null }],
      milestone: "v2.5",
      commentsCount: 0,
      createdAt: nowIso(180),
      updatedAt: nowIso(45),
      webUrl: "https://gitlab.example/acme/acme-commerce/-/issues/39",
    },
    body: "Apply `0%` VAT when `reverseCharge` is enabled for a validated EU company VAT ID.",
    comments: [],
  },
  {
    issue: {
      number: 35,
      title: "Fix multi-currency half-even tax rounding",
      state: "closed",
      stateReason: "completed",
      author: { username: "tomasz", name: "Tomasz Nowak", avatarUrl: null },
      assignees: [],
      labels: [{ name: "bug", color: "ce4242", description: null }],
      milestone: "v2.4",
      commentsCount: 0,
      createdAt: nowIso(620),
      updatedAt: nowIso(240),
      webUrl: "https://gitlab.example/acme/acme-commerce/-/issues/35",
    },
    body: "Switch `calculateLineTax` to `roundHalfEven` with currency precision.",
    comments: [],
  },
];

mockWindows("main");
Object.defineProperty(globalThis, "isTauri", { value: true, configurable: true });

mockIPC(
  async (command, args) => {
    const values = (args ?? {}) as Record<string, unknown>;
    const path = String(values.path ?? REPO_MAIN);

    if (command === "plugin:app|version") return "0.7.7";
    if (command === "plugin:updater|check") return null;
    if (command === "plugin:webview|set_webview_zoom") return;
    if (command === "request_notification_permission" || command === "send_desktop_notification")
      return null;
    if (command.startsWith("plugin:menu|") || command.startsWith("plugin:window|")) return;

    if (
      command === "github_remotes" ||
      command === "forgejo_remotes" ||
      command === "bitbucket_remotes" ||
      command === "repository_worktree_copy_candidates"
    )
      return [];
    if (command === "repository_worktree_suggestion")
      return REPO_MAIN + ".worktrees/" + String(values.name).split("/").join("-");
    if (command === "gitlab_issues") {
      const q = (values.query ?? {}) as { state?: string; search?: string };
      const stateFilter = String(q.state ?? "open");
      const term = String(q.search ?? "")
        .trim()
        .toLowerCase();
      const items = demoIssues
        .map((entry) => entry.issue)
        .filter(
          (item) =>
            (stateFilter === "all" || item.state === stateFilter) &&
            (!term ||
              item.title.toLowerCase().includes(term) ||
              String(item.number).includes(term)),
        );
      return { items, nextPage: null };
    }
    if (command === "gitlab_issue_detail") {
      const num = Number(values.number ?? 42);
      return demoIssues.find((entry) => entry.issue.number === num) ?? demoIssues[0];
    }
    if (command === "repository_search_commits") {
      const filters = values.filters as { path?: string; code?: string } | null;
      const changes = [
        { commit: commits[5], path: "src/webhooks/retryPolicy.ts", line: "+ retryDelay = 1000" },
        { commit: commits[7], path: "src/webhooks/idempotency.ts", line: "- retryDelay = 200" },
        { commit: commits[12], path: "src/checkout/stripeClient.ts", line: "+ retryDelay = 500" },
      ];
      if (filters)
        return changes
          .filter(
            (row) =>
              (!filters.path || row.path.includes(filters.path)) &&
              row.line.includes(filters.code ?? ""),
          )
          .map((row) => row.commit);
      return commits.filter((commit) =>
        commit.subject.toLowerCase().includes(String(values.query).toLowerCase()),
      );
    }

    if (command === "open_repository") {
      const name = path.split("/").pop() ?? "acme-commerce";
      return {
        name,
        path,
        gitDir: `${path}/.git`,
        branch: "main",
        head: sha(18),
        bare: false,
      };
    }

    if (command === "repository_history") {
      const conflictMode = isConflictScene();
      const changes = conflictMode ? conflictChanges : normalChanges;
      const headSha = demoUndone ? sha(17) : sha(18);
      const visibleCommits = demoUndone ? commits.filter((c) => c.id !== sha(18)) : commits;
      const result: History = {
        githubRepository: "acme/acme-commerce",
        commits: visibleCommits,
        hasMore: false,
        refs: [
          { name: "main", kind: "local", target: headSha, current: true, upstream: "origin/main" },
          {
            name: "feat/checkout-tax",
            kind: "local",
            target: sha(20),
            current: false,
            upstream: "origin/feat/checkout-tax",
          },
          { name: "fix/webhook-retry", kind: "local", target: sha(15), current: false },
          {
            name: "release/2.4",
            kind: "local",
            target: sha(8),
            current: false,
            upstream: "origin/release/2.4",
          },
          { name: "origin/main", kind: "remote", target: sha(17), current: false },
          { name: "origin/feat/checkout-tax", kind: "remote", target: sha(20), current: false },
          { name: "origin/release/2.4", kind: "remote", target: sha(8), current: false },
          { name: "v2.4.0", kind: "tag", target: sha(17), current: false, annotated: true },
          { name: "v2.3.2", kind: "tag", target: sha(6), current: false, annotated: true },
          { name: "HEAD", kind: "head", target: headSha, current: true },
        ],
        wip: {
          staged: changes.staged.length,
          unstaged: changes.unstaged.filter((e) => e.status !== "untracked").length,
          untracked: changes.unstaged.filter((e) => e.status === "untracked").length,
          conflicts: changes.conflicts.length,
          files: new Set(
            [...changes.staged, ...changes.unstaged, ...changes.conflicts].map((e) => e.path),
          ).size,
          parent: headSha,
        },
      };
      return result;
    }

    if (command === "repository_changes") {
      return isConflictScene() ? conflictChanges : normalChanges;
    }

    if (command === "repository_sync_status") {
      return { ahead: 1, behind: 0, published: 1 };
    }

    if (command === "repository_git_account") {
      return {
        id: "elena",
        name: "Elena Chen",
        email: window.frameElement ? "" : "elena@acme.example",
        sshKeyPath: null,
      };
    }

    if (command === "repository_remotes") {
      return [
        {
          name: "origin",
          fetchUrl: "https://gitlab.example/acme/acme-commerce.git",
          pushUrl: null,
        },
      ];
    }

    if (command === "repository_stashes") {
      return [
        {
          id: sha(501),
          message: "WIP on feat/checkout-tax: draft Swiss VAT table",
          selector: "stash@{0}",
        },
      ];
    }

    if (command === "repository_worktrees") {
      return [
        {
          path: REPO_MAIN,
          head: sha(18),
          branch: "main",
          main: true,
          current: true,
          bare: false,
          locked: null,
          prunable: false,
          changes: 5,
        },
        {
          path: `${REPO_MAIN}.worktrees/release-2.4`,
          head: sha(8),
          branch: "release/2.4",
          main: false,
          current: false,
          bare: false,
          locked: null,
          prunable: false,
          changes: 0,
        },
      ];
    }

    if (command === "repository_group_status") {
      return (values.paths as string[]).map((p, index) => ({
        path: p,
        branch: p.endsWith("payments")
          ? "feat/idempotency"
          : p.endsWith("storefront")
            ? "release/2.4"
            : "main",
        upstream: true,
        ahead: p.endsWith("commerce") ? 1 : 0,
        behind: p.endsWith("payments") ? 2 : 0,
        changes: p.endsWith("commerce") ? 5 : 1,
        conflicts: 0,
        error: null,
        index,
      }));
    }

    if (command === "repository_commit_operation") {
      if (isConflictScene()) {
        return {
          kind: "merge",
          active: true,
          conflicts: 2,
          detail: "",
          source: "feat/checkout-tax",
          target: "main",
        };
      }
      return { kind: null, active: false, conflicts: 0, detail: "" };
    }

    if (command === "repository_cherry_pick") {
      return { active: false, conflicts: 0, detail: "" };
    }

    if (command === "repository_diff") {
      const filePath = String(values.filePath ?? "src/checkout/tax.ts");
      return {
        path: filePath,
        originalPath: null,
        status: "modified",
        group: String(values.group ?? "unstaged"),
        conflict: values.group === "conflicts",
        binary: false,
        image: false,
        truncated: false,
        patch: taxPatch,
        message: null,
      };
    }

    if (command === "repository_conflict") {
      return {
        path: String(values.filePath ?? "src/checkout/pricing.ts"),
        head: sha(18),
        branch: "feat/checkout-tax",
        entries: "",
        ours: { id: sha(18), mode: "100644", text: conflictOurs },
        theirs: { id: sha(20), mode: "100644", text: conflictTheirs },
        worktree: conflictWorktree,
        fileMode: "100644",
        markerSize: 7,
        large: false,
      };
    }

    if (command === "repository_commit_details") {
      const target = commits.find((c) => c.id === values.commitId) ?? commits[2];
      return {
        ...target,
        message: `${target.subject}\n\nIncludes backoff cap and idempotency key persistence for webhook delivery retries.`,
        committer: target.author,
        committerEmail: target.authorEmail,
        committerTimestamp: target.timestamp,
        files: [
          mkFile("src/webhooks/retryPolicy.ts", "modified"),
          mkFile("src/webhooks/idempotencyStore.ts", "added"),
          mkFile("tests/webhooks/retryPolicy.spec.ts", "modified"),
        ],
      };
    }

    if (command === "repository_activity") {
      return [
        {
          id: 2,
          operation: "git fetch origin --prune",
          startedAt: Date.now() - 45_000,
          durationMs: 312,
          status: "success",
          exitCode: 0,
          output: "",
          hooksAvailable: false,
          truncated: false,
          hooks: [],
        },
        {
          id: 1,
          operation: "git merge --no-ff fix/webhook-retry",
          startedAt: Date.now() - 180_000,
          durationMs: 94,
          status: "success",
          exitCode: 0,
          output: "",
          hooksAvailable: true,
          truncated: false,
          hooks: [{ name: "post-merge", exitCode: 0, durationMs: 28 }],
        },
      ];
    }

    if (command === "workflows_list") return workflowList;
    if (command === "workflows_active_run") return null;
    if (command === "workflows_preflight") return preflightReport;
    if (command === "workflows_clear_run") return null;

    if (command === "gitlab_remotes") {
      return [
        {
          name: "origin",
          host: "gitlab.example",
          project: "acme/acme-commerce",
          instance: "https://gitlab.example/",
        },
      ];
    }
    if (command === "gitlab_project") {
      return {
        id: 101,
        name: "acme-commerce",
        path_with_namespace: "acme/acme-commerce",
        web_url: "https://gitlab.example/acme/acme-commerce",
      };
    }
    if (command === "gitlab_pipelines") {
      return { items: [demoPipeline().pipeline, ...pipelines.slice(1)], nextPage: null };
    }
    if (command === "gitlab_pipeline_detail") {
      const id = Number(values.pipelineId ?? 48219);
      return id === 48219 ? demoPipeline() : (pipelineDetailMap[id] ?? demoPipeline());
    }
    if (command === "gitlab_job_log") {
      return { text: failedJobLogText, truncated: false };
    }

    const undoMergeStep = {
      id: 1,
      kind: "merge",
      name: "fix/webhook-retry",
      detail: "Merge branch 'fix/webhook-retry' into main",
      changes: [{ kind: "move", name: "main", from: sha(17), to: sha(18) }],
      blocked: null,
      pushed: [],
      note: null,
    };

    if (command === "repository_undo_state") {
      if (window.frameElement?.getAttribute("data-step") !== "undo") {
        demoUndone = false;
      }
      return demoUndone ? { undo: null, redo: undoMergeStep } : { undo: undoMergeStep, redo: null };
    }

    if (command === "repository_undo") {
      demoUndone = values.direction === "undo";
      return demoUndone ? { undo: null, redo: undoMergeStep } : { undo: undoMergeStep, redo: null };
    }

    if (command === "repository_fetch") {
      return { status: "completed", message: "Fetched origin." };
    }

    if (window.frameElement) {
      return null;
    }

    throw new Error(`Unmocked command in showcase fixture: ${command}`);
  },
  { shouldMockEvents: true },
);
