import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readRepoGroups,
  visibleTabs,
  followActivePath,
  saveRepoGroup,
  deleteRepoGroup,
  groupTargetPath,
  groupShortcut,
} from "./repoGroups.ts";

const tab = (path) => ({
  repository: {
    path,
    name: path.split("/").pop(),
    gitDir: `${path}/.git`,
    branch: "main",
    head: null,
    bare: false,
  },
  revision: 0,
});
const shop = { id: "shop", name: "shop", paths: ["/w/cart", "/w/catalog"] };
const pay = { id: "pay", name: "pagamenti", paths: ["/w/ledger"] };

test("saved groups are validated and keep only known active ids", () => {
  assert.deepEqual(readRepoGroups(null), { groups: [], activeId: null });
  assert.deepEqual(readRepoGroups("{broken"), { groups: [], activeId: null });
  const saved = readRepoGroups(
    JSON.stringify({
      activeId: "missing",
      groups: [
        null,
        { id: "a", name: " A ", paths: ["/x", "/x", 3, " "], lastPath: "/y" },
        { id: "a", name: "dup", paths: ["/z"] },
        { id: "b", name: "B", paths: [] },
      ],
    }),
  );
  assert.deepEqual(saved, { groups: [{ id: "a", name: "A", paths: ["/x"] }], activeId: null });
  assert.equal(
    readRepoGroups(
      JSON.stringify({ activeId: "a", groups: [{ id: "a", name: "A", paths: ["/x"] }] }),
    ).activeId,
    "a",
  );
});

test("the bar shows the active group in its order, or the ungrouped tabs", () => {
  const tabs = ["/w/catalog", "/w/dotfiles", "/w/ledger", "/w/cart"].map(tab);
  const names = (state) => visibleTabs(tabs, state).map((entry) => entry.repository.name);
  assert.deepEqual(names({ groups: [shop, pay], activeId: "shop" }), ["cart", "catalog"]);
  assert.deepEqual(names({ groups: [shop, pay], activeId: "pay" }), ["ledger"]);
  assert.deepEqual(names({ groups: [shop, pay], activeId: null }), ["dotfiles"]);
});

test("activating a tab of another group switches group and remembers the tab", () => {
  const state = { groups: [shop, pay], activeId: "shop" };
  const moved = followActivePath(state, "/w/ledger");
  assert.equal(moved.activeId, "pay");
  assert.equal(moved.groups[1].lastPath, "/w/ledger");
  assert.equal(followActivePath(moved, "/w/ledger"), moved);
  assert.equal(followActivePath(moved, "/w/dotfiles").activeId, null);
  assert.equal(followActivePath(state, null), state);
  // A repository in two groups keeps the group already active.
  const shared = { groups: [shop, { ...pay, paths: ["/w/ledger", "/w/cart"] }], activeId: "pay" };
  assert.equal(followActivePath(shared, "/w/cart").activeId, "pay");
});

test("saving creates, edits and deletes groups without touching repositories", () => {
  const created = saveRepoGroup(
    { groups: [], activeId: null },
    { name: " shop ", paths: ["/a", "/a", "/b"] },
    () => "new",
  );
  assert.deepEqual(created, {
    activeId: "new",
    groups: [{ id: "new", name: "shop", paths: ["/a", "/b"] }],
  });
  assert.equal(saveRepoGroup(created, { name: " ", paths: ["/a"] }), created);
  assert.equal(saveRepoGroup(created, { name: "x", paths: [] }), created);
  const edited = saveRepoGroup(
    { ...created, groups: [{ ...created.groups[0], lastPath: "/b" }] },
    { id: "new", name: "negozio", paths: ["/a"] },
  );
  assert.equal(edited.groups[0].name, "negozio");
  assert.equal(edited.groups[0].lastPath, undefined);
  assert.deepEqual(deleteRepoGroup(created, "new"), { groups: [], activeId: null });
});

test("switching to a group shows its last tab, else its first open one", () => {
  const tabs = ["/w/catalog", "/w/dotfiles", "/w/notes"].map(tab);
  const state = { groups: [shop], activeId: "shop" };
  assert.equal(groupTargetPath(shop, state, tabs), "/w/catalog");
  assert.equal(
    groupTargetPath({ ...shop, lastPath: "/w/cart" }, state, [...tabs, tab("/w/cart")]),
    "/w/cart",
  );
  assert.equal(groupTargetPath(null, state, tabs), "/w/notes");
  assert.equal(groupTargetPath(pay, state, tabs), null);
});

test("Ctrl+1…9 pick groups and ignore other modifiers", () => {
  const key = (code, extra = {}) => ({
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    code,
    ...extra,
  });
  assert.equal(groupShortcut(key("Digit1")), 0);
  assert.equal(groupShortcut(key("Digit9")), 8);
  assert.equal(groupShortcut(key("Digit0")), null);
  assert.equal(groupShortcut(key("Digit2", { metaKey: true })), null);
  assert.equal(groupShortcut(key("Digit2", { ctrlKey: false })), null);
});

test("switching a grouped tab to a linked worktree keeps it inside its repository group", () => {
  const shop = { id: "shop", name: "Shop", paths: ["/w/catalog", "/w/cart"] };
  const switchedTab = {
    ...tab("/w/catalog.worktrees/fix"),
    rootPath: "/w/catalog",
    rootName: "catalog",
  };
  const tabs = [switchedTab, tab("/w/notes")];
  const state = { groups: [shop], activeId: "shop" };
  assert.deepEqual(
    visibleTabs(tabs, state).map((entry) => entry.repository.path),
    ["/w/catalog.worktrees/fix"],
  );
  assert.deepEqual(
    visibleTabs(tabs, { ...state, activeId: null }).map((entry) => entry.repository.path),
    ["/w/notes"],
  );
  assert.equal(groupTargetPath(shop, state, tabs), "/w/catalog.worktrees/fix");
});
