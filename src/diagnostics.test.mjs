import test from "node:test";
import assert from "node:assert/strict";
import { commandEntry, slowMs } from "./diagnostics.ts";

test("failed commands are always logged with their error", () => {
  assert.deepEqual(commandEntry("repository_pull", 12.4, "fatal: no upstream", false), {
    level: "error",
    category: "repository_pull",
    message: "fatal: no upstream",
    durationMs: 12,
  });
});

test("timings are logged when slow, or always with extended logging", () => {
  assert.equal(commandEntry("repository_history", slowMs - 1, undefined, false), null);
  assert.equal(commandEntry("repository_history", slowMs, undefined, false)?.level, "perf");
  assert.equal(commandEntry("repository_history", 3, undefined, true)?.durationMs, 3);
});

test("terminal input and the log commands themselves are never logged", () => {
  assert.equal(commandEntry("terminal_write", 5000, "closed", true), null);
  assert.equal(commandEntry("diagnostics_record", 5000, "failed", true), null);
  assert.equal(commandEntry("plugin:event|listen", 5000, undefined, true), null);
});
