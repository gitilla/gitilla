import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readRepositorySession,
  readRecentRepositories,
  loadRepositoryPreferences,
  rememberRepository,
  activateRepositoryTab,
  addRepositoryTab,
  closeRepositoryTab,
  replaceRepositoryTab,
  restoreRepositoryTabs,
  findTabByWorktreeFamily,
  switchTabWorktree,
  updateTabBranch,
} from "./repositorySession.ts";

const repo = (path) => ({
  path,
  name: path.split("/").pop(),
  gitDir: `${path}/.git`,
  branch: "main",
  head: "a".repeat(40),
  bare: false,
});
const empty = () => ({ tabs: [], activePath: null });

test("session migrates the last repository but closing every tab prevents legacy reopening", () => {
  assert.deepEqual(readRepositorySession(null, "/last"), { paths: ["/last"], activePath: "/last" });
  assert.deepEqual(readRepositorySession('{"paths":[],"activePath":null}', "/last"), {
    paths: [],
    activePath: null,
  });
  assert.deepEqual(readRepositorySession("{broken", "/last"), { paths: [], activePath: null });
  assert.deepEqual(
    readRepositorySession(
      '{"paths":["/one",null,12,"/two","/one"," "],"activePath":"/missing"}',
      null,
    ),
    { paths: ["/one", "/two"], activePath: "/two" },
  );
  assert.deepEqual(readRepositorySession('{"paths":["/one","/two"],"activePath":"/one"}', null), {
    paths: ["/one", "/two"],
    activePath: "/one",
  });
});

test("recent repositories migrate, deduplicate and retain explicit removal with a bounded history", () => {
  assert.deepEqual(readRecentRepositories(null, "/old/repository"), [
    { path: "/old/repository", name: "repository" },
  ]);
  assert.deepEqual(readRecentRepositories("[]", "/old/repository"), []);
  const saved = readRecentRepositories(
    '[null,{},12,{"path":"/one","name":"One"},{"path":"/one","name":"Duplicate"},{"path":"/two","name":null}]',
    null,
  );
  assert.deepEqual(saved, [
    { path: "/one", name: "One" },
    { path: "/two", name: "two" },
  ]);
  const next = rememberRepository(saved, { path: "/two", name: "Updated name" });
  assert.deepEqual(
    next.map((entry) => entry.path),
    ["/two", "/one"],
  );
  assert.equal(next[0].name, "Updated name");
  assert.equal(saved[1].name, "two");
  const many = Array.from({ length: 25 }, (_, index) => repo(`/repo-${index}`));
  assert.equal(rememberRepository(many, repo("/new")).length, 20);
});

test("opening an existing canonical repository activates its tab and preserves other workspaces", () => {
  const one = repo("/one");
  let state = addRepositoryTab(empty(), one);
  state = addRepositoryTab(state, repo("/two"));
  const second = state.tabs[1];
  state = addRepositoryTab(state, { ...one, branch: "new-info" });
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activePath, "/one");
  assert.equal(state.tabs[0].repository, one);
  assert.equal(state.tabs[0].revision, 1);
  assert.equal(state.tabs[1], second);
  assert.equal(activateRepositoryTab(state, "/missing"), state);
  const closed = closeRepositoryTab(state, "/one");
  assert.equal(closed.activePath, "/two");
  assert.equal(closed.tabs[0], second);
  assert.deepEqual(closeRepositoryTab(closed, "/two"), empty());
  assert.equal(closeRepositoryTab(state, "/missing"), state);
});

test("closing a background tab keeps the active repository and closing the active tab chooses a neighbor", () => {
  let state = ["/one", "/two", "/three"].reduce(
    (current, path) => addRepositoryTab(current, repo(path)),
    empty(),
  );
  state = activateRepositoryTab(state, "/two");
  assert.equal(closeRepositoryTab(state, "/one").activePath, "/two");
  assert.equal(closeRepositoryTab(state, "/two").activePath, "/three");
  assert.equal(
    closeRepositoryTab(activateRepositoryTab(state, "/three"), "/three").activePath,
    "/two",
  );
});

test("restoration validates paths afresh, preserves tab order and normalizes aliases without duplicates", async () => {
  const called = [];
  const { state, failures } = await restoreRepositoryTabs(
    { paths: ["/alias", "/second", "/canonical", "/missing"], activePath: "/alias" },
    async (path) => {
      called.push(path);
      if (path === "/missing") throw new Error("Folder removed");
      return repo(path === "/alias" ? "/canonical" : path);
    },
  );
  assert.deepEqual(called, ["/alias", "/second", "/canonical", "/missing"]);
  assert.deepEqual(
    state.tabs.map((tab) => tab.repository.path),
    ["/canonical", "/second"],
  );
  assert.equal(state.activePath, "/canonical");
  assert.deepEqual(failures, [{ path: "/missing", error: "Error: Folder removed" }]);
});

test("one synchronous restore failure or null result does not prevent opening the remaining repositories", async () => {
  const result = await restoreRepositoryTabs(
    { paths: ["/throws", "/works", "/cancel"], activePath: "/throws" },
    (path) => {
      if (path === "/throws") throw new Error("Unavailable");
      return Promise.resolve(path === "/cancel" ? null : repo(path));
    },
  );
  assert.equal(result.state.activePath, "/works");
  assert.deepEqual(
    result.failures.map((failure) => failure.path),
    ["/throws", "/cancel"],
  );
  assert.deepEqual(
    (
      await restoreRepositoryTabs({ paths: [], activePath: null }, async () => {
        throw new Error("Must not run");
      })
    ).state,
    empty(),
  );
});

test("unavailable storage does not prevent opening repositories", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("Storage denied");
      },
    });
    assert.deepEqual(loadRepositoryPreferences(), {
      session: { paths: [], activePath: null },
      recent: [],
      lastPath: "",
    });
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete globalThis.localStorage;
  }
});

test("a recent repository replaces the active tab in place, or activates the tab where it is already open", () => {
  const state = {
    tabs: [
      { repository: repo("/one"), revision: 2 },
      { repository: repo("/two"), revision: 0 },
      { repository: repo("/three"), revision: 1 },
    ],
    activePath: "/two",
  };
  const replaced = replaceRepositoryTab(state, "/two", repo("/four"));
  assert.deepEqual(
    replaced.tabs.map((tab) => tab.repository.path),
    ["/one", "/four", "/three"],
  );
  assert.equal(replaced.activePath, "/four");
  assert.equal(replaced.tabs[1].revision, 0);
  const existing = replaceRepositoryTab(state, "/two", repo("/three"));
  assert.deepEqual(
    existing.tabs.map((tab) => tab.repository.path),
    ["/one", "/two", "/three"],
  );
  assert.equal(existing.activePath, "/three");
  assert.deepEqual(replaceRepositoryTab(empty(), "/missing", repo("/one")), {
    tabs: [{ repository: repo("/one"), revision: 0 }],
    activePath: "/one",
  });
});

test("switching worktree in place preserves repository identity and updates branch labels", () => {
  const main = { ...repo("/app"), name: "app", gitDir: "/app/.git", branch: "main" };
  const linked = {
    ...repo("/app.worktrees/fix"),
    name: "fix",
    gitDir: "/app/.git/worktrees/fix",
    branch: "fix/bug",
  };
  const other = repo("/other");
  let state = addRepositoryTab(addRepositoryTab(empty(), main), other);
  state = activateRepositoryTab(state, "/app");

  assert.equal(findTabByWorktreeFamily(state, linked.gitDir)?.repository.path, "/app");
  const switched = switchTabWorktree(state, "/app", linked);
  assert.equal(switched.tabs.length, 2);
  assert.equal(switched.activePath, "/app.worktrees/fix");
  assert.equal(switched.tabs[0].rootPath, "/app");
  assert.equal(switched.tabs[0].rootName, "app");

  const renamed = updateTabBranch(switched, "/app.worktrees/fix", "fix/renamed");
  assert.equal(renamed.tabs[0].repository.branch, "fix/renamed");

  const backToMain = switchTabWorktree(renamed, "/app.worktrees/fix", main);
  assert.equal(backToMain.activePath, "/app");
  assert.equal(backToMain.tabs[0].rootPath, undefined);
});
