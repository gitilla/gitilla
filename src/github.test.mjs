import test from "node:test";
import assert from "node:assert/strict";
import {
  canCancelGitHubRun,
  canListGitHubPulls,
  canRerunFailedGitHubRun,
  canRerunGitHubJob,
  canRerunGitHubRun,
  durationSeconds,
  githubPullRow,
  isGitHubActiveStatus,
  normalizeGitHubStatus,
  readGitHubPreferences,
  safeGitHubUrl,
  selectGitHubRemote,
  uncertainGitHubWrite,
} from "./github.ts";
import { jobLogText, parseJobLog } from "./gitlab.ts";

test("normalizes GitHub status and conclusion pairs to shared semantic states", () => {
  assert.equal(normalizeGitHubStatus("queued", null), "pending");
  assert.equal(normalizeGitHubStatus("in_progress", null), "running");
  assert.equal(normalizeGitHubStatus("waiting", null), "waiting_for_resource");
  assert.equal(normalizeGitHubStatus("completed", "success"), "success");
  assert.equal(normalizeGitHubStatus("completed", "failure"), "failed");
  assert.equal(normalizeGitHubStatus("completed", "timed_out"), "failed");
  assert.equal(normalizeGitHubStatus("completed", "startup_failure"), "failed");
  assert.equal(normalizeGitHubStatus("completed", "cancelled"), "canceled");
  assert.equal(normalizeGitHubStatus("completed", "skipped"), "skipped");
  assert.equal(normalizeGitHubStatus("completed", "action_required"), "manual");
});

test("GitHub action capabilities match run and job lifecycle", () => {
  assert.equal(isGitHubActiveStatus("in_progress", null), true);
  assert.equal(canCancelGitHubRun("queued", null), true);
  assert.equal(canRerunGitHubRun("in_progress", null), false);
  assert.equal(canRerunGitHubRun("completed", "success"), true);
  assert.equal(canRerunFailedGitHubRun("completed", "failure"), true);
  assert.equal(canRerunFailedGitHubRun("completed", "success"), false);
  assert.equal(canRerunGitHubJob("completed", "failure"), true);
  assert.equal(canRerunGitHubJob("completed", "skipped"), false);
  assert.equal(durationSeconds("2026-12-21T10:00:00Z", "2026-12-21T10:02:15Z"), 135);
});

test("GitHub preferences sanitize secrets and enforce HTTPS", () => {
  const prefs = readGitHubPreferences(
    JSON.stringify({
      connections: [
        { instance: "https://GITHUB.com", username: "marco", name: "Marco", token: "gho_secret" },
        { instance: "https://github.com/", username: "dup", name: "Dup" },
        { instance: "http://insecure.local", username: "bob", name: "Bob" },
      ],
      repositories: {
        "/repo": {
          remote: "origin",
          bindings: { origin: "https://github.com/", bad: "http://insecure.local" },
          token: "secret",
        },
      },
    }),
  );
  assert.equal(prefs.connections.length, 1);
  assert.equal(prefs.connections[0].instance, "https://github.com/");
  assert.deepEqual(prefs.repositories["/repo"].bindings, { origin: "https://github.com/" });
  assert.ok(!JSON.stringify(prefs).includes("secret"));
  assert.deepEqual(readGitHubPreferences("broken"), { connections: [], repositories: {} });
});

test("anonymous github.com pulls are available when GitLab has no matching target", () => {
  assert.equal(canListGitHubPulls("https://github.com/", false, false), true);
  assert.equal(canListGitHubPulls("https://github.com/", false, true), false);
  assert.equal(canListGitHubPulls("https://github.example.org/", false, false), false);
  assert.equal(canListGitHubPulls("https://github.example.org/", true, true), true);
});

test("GitHub remote selection and safe URL checks work strictly", () => {
  const remote = (name, instance = "https://github.com/") => ({
    name,
    instance,
    host: "github.com",
    project: "org/repo",
  });
  assert.equal(
    selectGitHubRemote([remote("upstream"), remote("origin")], undefined, {})?.name,
    "origin",
  );
  assert.equal(
    selectGitHubRemote([remote("upstream"), remote("origin")], "upstream", {})?.name,
    "upstream",
  );
  assert.equal(
    safeGitHubUrl("https://github.com/org/repo/actions/runs/1", "https://github.com/"),
    "https://github.com/org/repo/actions/runs/1",
  );
  assert.equal(safeGitHubUrl("https://github.com.evil/org/repo", "https://github.com/"), null);
  assert.equal(uncertainGitHubWrite({ code: "gh_timeout" }), true);
  assert.equal(uncertainGitHubWrite({ code: "gh_missing" }), false);
});

test("parseJobLog parses GitHub Actions timestamps, collapsible groups, and annotations", () => {
  const raw = [
    "2026-12-21T10:00:00.0000000Z ##[group]Run npm test",
    "2026-12-21T10:00:02.1234567Z ##[command]npm test",
    "2026-12-21T10:00:05.0000000Z ##[warning]Deprecated API",
    "2026-12-21T10:00:10.0000000Z ##[error]Process exited with code 1",
    "2026-12-21T10:00:12.0000000Z ##[endgroup]",
  ].join("\n");
  const lines = parseJobLog(raw);
  assert.equal(
    jobLogText(lines),
    "Run npm test\nnpm test\nDeprecated API\nProcess exited with code 1",
  );
  assert.equal(lines[0].header?.name, "Run npm test");
  assert.equal((lines[0].header?.end ?? 0) - (lines[0].header?.start ?? 0), 12);
  assert.deepEqual(lines[1].sections, [0]);
  assert.equal(lines[1].spans[0].style?.fg, 6);
  assert.equal(lines[1].spans[0].style?.bold, true);
  assert.equal(lines[2].spans[0].style?.fg, 3);
  assert.equal(lines[3].spans[0].style?.fg, 1);
});

test("GitHub pull rows preserve fork identity, commit and deleted authors", () => {
  const pull = {
    number: 18,
    title: "Bisect",
    user: { login: "author" },
    draft: true,
    head: { ref: "feat/bisect", sha: "abc", repo: { id: 2 } },
    base: { ref: "main", sha: "def", repo: { id: 1 } },
  };
  assert.deepEqual(githubPullRow(pull), {
    iid: 18,
    title: "Bisect",
    draft: true,
    author: { name: "author" },
    source_branch: "feat/bisect",
    target_branch: "main",
    source_project_id: 2,
    target_project_id: 1,
    sha: "abc",
  });
  assert.equal(githubPullRow({ ...pull, user: null }).author, null);
});
