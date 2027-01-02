import assert from "node:assert/strict";
import test from "node:test";
import { initialOverlayState, reduceOverlays } from "./workspaceOverlays.ts";

test("switching overlays retains visited panels and toggling closes the active one", () => {
  const issues = reduceOverlays(initialOverlayState, { type: "toggle", panel: "issues" });
  const switchPanel = { type: "toggle", panel: "pullRequests" };
  const pulls = reduceOverlays(issues, switchPanel);
  assert.equal(pulls.active, "pullRequests");
  assert.deepEqual([...pulls.visited], ["issues", "pullRequests"]);
  assert.deepEqual([...issues.visited], ["issues"]);
  assert.equal(reduceOverlays(pulls, switchPanel).active, null);
  assert.equal(initialOverlayState.visited.size, 0);
});

test("pipeline jumps stay open across repeat requests, preload and late closes", () => {
  const jump = { type: "open", panel: "pipelines" };
  const pipelines = reduceOverlays(initialOverlayState, jump);
  assert.equal(reduceOverlays(pipelines, jump).active, "pipelines");
  const ready = reduceOverlays(pipelines, { type: "preload" });
  assert.equal(ready.active, "pipelines");
  assert.deepEqual(ready.visited, new Set(["issues", "pullRequests", "workflows", "pipelines"]));
  assert.equal(reduceOverlays(ready, { type: "hide", panel: "issues" }).active, "pipelines");
  assert.equal(reduceOverlays(ready, { type: "hide", panel: "pipelines" }).active, null);
});

test("commit selection leaves workflows open while returning to the worktree closes everything", () => {
  for (const panel of ["issues", "pullRequests", "workflows", "pipelines"]) {
    const state = reduceOverlays(initialOverlayState, { type: "open", panel });
    assert.equal(
      reduceOverlays(state, { type: "selectCommit" }).active,
      panel === "workflows" ? panel : null,
    );
    assert.equal(reduceOverlays(state, { type: "hide" }).active, null);
  }
});
