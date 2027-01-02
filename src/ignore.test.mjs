import { test } from "node:test";
import assert from "node:assert/strict";
import { ignorePatterns } from "./worktree.ts";

test("file patterns are anchored to the root and escape glob characters", () => {
  assert.deepEqual(ignorePatterns(["src/a.ts", "weird [1]*.txt"], "file"), [
    "/src/a.ts",
    "/weird \\[1]\\*.txt",
  ]);
  assert.deepEqual(ignorePatterns(["trailing "], "file"), ["/trailing\\ "]);
});

test("extension and folder patterns collapse duplicates and need every file to fit", () => {
  assert.deepEqual(ignorePatterns(["a/x.log", "b/y.log", "z.tmp"], "extension"), [
    "*.log",
    "*.tmp",
  ]);
  assert.deepEqual(ignorePatterns(["a/x.log", ".env"], "extension"), []);
  assert.deepEqual(ignorePatterns(["Makefile"], "extension"), []);
  assert.deepEqual(ignorePatterns(["build/out/a.o", "build/out/b.o"], "folder"), ["/build/out/"]);
  assert.deepEqual(ignorePatterns(["build/a.o", "root.o"], "folder"), []);
});
