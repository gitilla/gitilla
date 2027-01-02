import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import {
  addLinkedFolder,
  moveLinkedFolder,
  normalizeFolderPath,
  readLinkedFolders,
  removeLinkedFolder,
  reorderLinkedFolders,
  searchStartRepositories,
  setLinkedFolderSort,
  shortenHomePath,
  sortProjectRepositories,
  toggleLinkedFolderCollapsed,
} from "./linkedFolders.ts";

test("linkedFolders store normalizes, adds, removes, collapses, moves and reorders folders safely", () => {
  assert.equal(normalizeFolderPath("/Users/ada/Work///"), "/Users/ada/Work");
  assert.equal(normalizeFolderPath("/"), "/");
  assert.equal(shortenHomePath("/Users/ada/Work"), "~/Work");
  assert.equal(shortenHomePath("/home/ada/oss/"), "~/oss");
  assert.equal(shortenHomePath("C:\\Users\\Ada\\dev\\work"), "~\\dev\\work");

  assert.deepEqual(readLinkedFolders("not-json"), []);
  assert.deepEqual(
    readLinkedFolders(
      JSON.stringify([
        { path: "/Users/ada/Work/", name: "Lavoro" },
        { path: "/Users/ada/Work", name: "Duplicate" },
        { path: "/Users/ada/OSS", collapsed: true },
        { path: "   " },
      ]),
    ),
    [
      { path: "/Users/ada/Work", name: "Lavoro" },
      { path: "/Users/ada/OSS", name: "OSS", collapsed: true },
    ],
  );

  let folders = addLinkedFolder([], "/Users/ada/Work/", "Lavoro");
  folders = addLinkedFolder(folders, "/Users/ada/OSS");
  folders = addLinkedFolder(folders, "/Users/ada/Clienti");
  assert.deepEqual(
    folders.map((f) => f.name),
    ["Lavoro", "OSS", "Clienti"],
  );

  // Re-adding an existing folder expands it and keeps its position.
  folders = toggleLinkedFolderCollapsed(folders, "/Users/ada/OSS");
  assert.equal(folders[1].collapsed, true);
  folders = addLinkedFolder(folders, "/Users/ada/OSS");
  assert.equal(folders[1].collapsed, undefined);

  // Move up/down and pointer reorder.
  folders = moveLinkedFolder(folders, "/Users/ada/Clienti", -1);
  assert.deepEqual(
    folders.map((f) => f.name),
    ["Lavoro", "Clienti", "OSS"],
  );
  folders = reorderLinkedFolders(folders, "/Users/ada/OSS", "/Users/ada/Work", "before");
  assert.deepEqual(
    folders.map((f) => f.name),
    ["OSS", "Lavoro", "Clienti"],
  );
  folders = reorderLinkedFolders(folders, "/Users/ada/OSS", "/Users/ada/Clienti", "after");
  assert.deepEqual(
    folders.map((f) => f.name),
    ["Lavoro", "Clienti", "OSS"],
  );

  folders = removeLinkedFolder(folders, "/Users/ada/Clienti");
  assert.deepEqual(
    folders.map((f) => f.name),
    ["Lavoro", "OSS"],
  );

  folders = setLinkedFolderSort(folders, "/Users/ada/Work", "lastPush");
  assert.equal(folders[0].sort, "lastPush");
  assert.deepEqual(readLinkedFolders(JSON.stringify(folders))[0].sort, "lastPush");
  folders = setLinkedFolderSort(folders, "/Users/ada/Work", "name");
  assert.equal(folders[0].sort, undefined);
});

test("sortProjectRepositories sorts by name, local changes, last commit and last push", () => {
  const repos = [
    { name: "alpha", path: "/w/alpha", relativePath: "alpha" },
    { name: "beta", path: "/w/beta", relativePath: "beta" },
    { name: "gamma", path: "/w/gamma", relativePath: "gamma" },
  ];
  const metrics = new Map([
    ["/w/alpha", { changes: 0, ahead: 0, behind: 0, lastCommitAt: 100, lastPushAt: 300 }],
    ["/w/beta", { changes: 5, ahead: 1, behind: 0, lastCommitAt: 500, lastPushAt: 200 }],
    ["/w/gamma", { changes: 2, ahead: 0, behind: 0, lastCommitAt: 400, lastPushAt: null }],
  ]);

  assert.deepEqual(
    sortProjectRepositories(repos, "name", (p) => metrics.get(p)).map((r) => r.name),
    ["alpha", "beta", "gamma"],
  );
  assert.deepEqual(
    sortProjectRepositories(repos, "changes", (p) => metrics.get(p)).map((r) => r.name),
    ["beta", "gamma", "alpha"],
  );
  assert.deepEqual(
    sortProjectRepositories(repos, "lastCommit", (p) => metrics.get(p)).map((r) => r.name),
    ["beta", "gamma", "alpha"],
  );
  assert.deepEqual(
    sortProjectRepositories(repos, "lastPush", (p) => metrics.get(p)).map((r) => r.name),
    ["alpha", "beta", "gamma"],
  );
});

test("searchStartRepositories deduplicates recent, open tabs and linked folders by path", () => {
  const recent = [
    { name: "api-gateway", path: "/work/api-gateway", branch: "feat/oauth", openedAt: 100 },
    { name: "billing", path: "/work/billing", branch: "main", openedAt: 90 },
  ];
  const openTabs = [{ name: "api-gateway", path: "/work/api-gateway", branch: "feat/oauth" }];
  const linkedStates = [
    {
      folder: { path: "/work", name: "Lavoro" },
      loading: false,
      error: null,
      repositories: [
        { name: "api-gateway", path: "/work/api-gateway", relativePath: "api-gateway" },
        { name: "auth-service", path: "/work/auth-service", relativePath: "services/auth-service" },
      ],
    },
  ];

  const apiHits = searchStartRepositories("api", recent, openTabs, linkedStates);
  assert.equal(apiHits.length, 1);
  assert.equal(apiHits[0].path, "/work/api-gateway");
  assert.equal(apiHits[0].open, true);
  assert.equal(apiHits[0].sourceLabel, "Lavoro");

  const authHits = searchStartRepositories("auth-service", recent, openTabs, linkedStates);
  assert.equal(authHits.length, 1);
  assert.equal(authHits[0].path, "/work/auth-service");
  assert.equal(authHits[0].open, false);

  // Branch match works too ("oauth" matches api-gateway's feat/oauth branch).
  const branchHits = searchStartRepositories("oauth", recent, openTabs, linkedStates);
  assert.equal(branchHits.length, 1);
  assert.equal(branchHits[0].name, "api-gateway");
});

test("StartPage renders linked folders preview, collapsed state, reorder controls and expanded folder view", async () => {
  const server = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  try {
    const { default: StartPage } = await server.ssrLoadModule("/src/StartPage.tsx");
    const linkedFolders = [
      {
        folder: { path: "/Users/ada/Lavoro", name: "Lavoro" },
        loading: false,
        error: null,
        repositories: Array.from({ length: 8 }, (_, index) => ({
          name: `repo-${index + 1}`,
          path: `/Users/ada/Lavoro/repo-${index + 1}`,
          relativePath: `repo-${index + 1}`,
        })),
      },
      {
        folder: { path: "/Users/ada/OSS", name: "Open Source", collapsed: true },
        loading: false,
        error: null,
        repositories: [
          { name: "gitilla", path: "/Users/ada/OSS/gitilla", relativePath: "gitilla" },
        ],
      },
    ];

    const overviewHtml = renderToStaticMarkup(
      createElement(StartPage, {
        recent: [{ name: "solo-recent", path: "/Users/ada/solo-recent", branch: "main" }],
        tabs: [],
        linkedFolders,
        busy: false,
        desktop: true,
        onOpen() {},
        onActivate() {},
        onClone() {},
        onRemove() {},
        onLinkFolder() {},
        onOpenFolder() {},
        onToggleFolderCollapse() {},
        onMoveFolder() {},
        onReorderFolder() {},
      }),
    );

    assert.match(overviewHtml, /Repository recenti/);
    assert.match(overviewHtml, /Lavoro/);
    assert.match(overviewHtml, /repo-6/);
    assert.doesNotMatch(overviewHtml, /repo-7/);
    assert.match(overviewHtml, /Mostra tutti i 8 repository/);
    assert.match(overviewHtml, /Sposta su Open Source/);
    assert.doesNotMatch(overviewHtml, /\/Users\/ada\/OSS\/gitilla/);

    const expandedHtml = renderToStaticMarkup(
      createElement(StartPage, {
        recent: [],
        tabs: [],
        linkedFolders,
        expandedFolderPath: "/Users/ada/Lavoro",
        busy: false,
        desktop: true,
        onOpen() {},
        onActivate() {},
        onClone() {},
        onRemove() {},
      }),
    );

    assert.match(expandedHtml, /repo-8/);
    assert.match(expandedHtml, /Cerca in Lavoro/);
    assert.match(expandedHtml, /Con modifiche \(0\)/);
  } finally {
    await server.close();
  }
});
