import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFileTree, folderFiles } from "./worktree.ts";
const file = (path, status = "modified") => ({
  path,
  status,
  originalPath: null,
  indexStatus: " ",
  worktreeStatus: "M",
});

test("tree keeps root files and shared nested directories", () => {
  const root = buildFileTree([
    file("README.md"),
    file("src/App.tsx"),
    file("src/components/File.tsx"),
  ]);
  assert.deepEqual(
    root.files.map((entry) => entry.path),
    ["README.md"],
  );
  assert.deepEqual(
    root.folders.get("src").files.map((entry) => entry.path),
    ["src/App.tsx"],
  );
  assert.equal(
    root.folders.get("src").folders.get("components").files[0].path,
    "src/components/File.tsx",
  );
});

test("preserves spaces, unicode, newline and literal backslash in file names", () => {
  const names = ["docs/guida è nuova.txt", "docs/nome\nnuovo.txt", "docs/un\\nome.txt"];
  const root = buildFileTree(names.map((path) => file(path)));
  assert.deepEqual(
    root.folders.get("docs").files.map((entry) => entry.path),
    names,
  );
});

test("folders with object prototype names and file-to-directory changes remain distinct", () => {
  const root = buildFileTree([
    file("__proto__/constructor/file.txt"),
    file("config", "deleted"),
    file("config/new", "untracked"),
  ]);
  assert.equal(root.folders.get("__proto__").folders.get("constructor").files.length, 1);
  assert.equal(root.files[0].path, "config");
  assert.equal(root.folders.get("config").files[0].status, "untracked");
});

test("folderFiles collects every file below a folder, subfolders included", () => {
  const root = buildFileTree([
    file("README.md"),
    file("src/App.tsx"),
    file("src/components/File.tsx"),
    file("src/components/deep/Other.tsx"),
  ]);
  assert.deepEqual(
    folderFiles(root.folders.get("src"))
      .map((entry) => entry.path)
      .sort(),
    ["src/App.tsx", "src/components/File.tsx", "src/components/deep/Other.tsx"],
  );
  assert.deepEqual(
    folderFiles(root.folders.get("src").folders.get("components"))
      .map((entry) => entry.path)
      .sort(),
    ["src/components/File.tsx", "src/components/deep/Other.tsx"],
  );
  assert.deepEqual(
    folderFiles(root)
      .map((entry) => entry.path)
      .sort(),
    ["README.md", "src/App.tsx", "src/components/File.tsx", "src/components/deep/Other.tsx"],
  );
});
