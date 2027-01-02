import test from "node:test";
import assert from "node:assert/strict";
import {
  forgejoDurationSeconds,
  forgejoError,
  forgejoNotificationPreferences,
  forgejoPullRow,
  isForgejoActiveStatus,
  normalizeForgejoInstance,
  readForgejoPreferences,
  safeForgejoUrl,
  selectForgejoRemote,
} from "./forgejo.ts";

test("normalizes Forgejo instances with HTTPS, HTTP, custom ports, and sub-paths", () => {
  assert.equal(
    normalizeForgejoInstance("https://forgejo.example.com"),
    "https://forgejo.example.com/",
  );
  assert.equal(
    normalizeForgejoInstance("http://192.168.1.10:3000/git"),
    "http://192.168.1.10:3000/git/",
  );
  assert.equal(
    normalizeForgejoInstance("https://git.company.test:8443/sub/forgejo///"),
    "https://git.company.test:8443/sub/forgejo/",
  );
  assert.throws(() => normalizeForgejoInstance("ftp://example.com"));
  assert.throws(() => normalizeForgejoInstance("https://user:pass@example.com"));
  assert.throws(() => normalizeForgejoInstance("https://example.com/?a=1"));
  assert.throws(() => normalizeForgejoInstance("https://example.com/a/../b"));
});

test("Forgejo preferences sanitize secrets and preserve notifications", () => {
  const prefs = readForgejoPreferences(
    JSON.stringify({
      connections: [
        {
          instance: "https://GIT.example.com/forgejo",
          username: "alice",
          name: "Alice",
          token: "pat_secret",
        },
        { instance: "https://git.example.com/forgejo/", username: "dup", name: "Dup" },
        { instance: "http://10.0.0.5:3000", username: "bob", name: "Bob" },
      ],
      repositories: {
        "/repo": {
          remote: "origin",
          bindings: { origin: "https://git.example.com/forgejo/", stale: "https://other.invalid/" },
          token: "never-keep",
        },
      },
      notifications: { mode: "failed", os: false, autoWatch: true },
    }),
  );
  assert.equal(prefs.connections.length, 2);
  assert.equal(prefs.connections[0].instance, "https://git.example.com/forgejo/");
  assert.equal(prefs.connections[1].instance, "http://10.0.0.5:3000/");
  assert.deepEqual(prefs.repositories["/repo"].bindings, {
    origin: "https://git.example.com/forgejo/",
  });
  assert.deepEqual(forgejoNotificationPreferences(prefs), {
    mode: "failed",
    os: false,
    autoWatch: true,
  });
  assert.ok(!JSON.stringify(prefs).includes("secret"));
  assert.ok(!JSON.stringify(prefs).includes("never-keep"));
  assert.deepEqual(readForgejoPreferences("broken"), { connections: [], repositories: {} });
});

test("Forgejo remote selection and safe URL validation enforce origin and sub-path", () => {
  const remote = (name, instance = "https://git.example.com/forgejo/") => ({
    name,
    instance,
    host: "git.example.com",
    project: "team/app",
  });
  assert.equal(
    selectForgejoRemote([remote("upstream"), remote("origin")], undefined, {})?.name,
    "origin",
  );
  assert.equal(
    selectForgejoRemote([remote("upstream"), remote("origin")], "upstream", {})?.name,
    "upstream",
  );
  assert.equal(
    safeForgejoUrl(
      "https://git.example.com/forgejo/team/app/actions/runs/4",
      "https://git.example.com/forgejo/",
    ),
    "https://git.example.com/forgejo/team/app/actions/runs/4",
  );
  assert.equal(
    safeForgejoUrl("https://git.example.com/other/team/app", "https://git.example.com/forgejo/"),
    null,
  );
  assert.equal(
    safeForgejoUrl("http://10.0.0.5:3000/team/app/pulls/1", "http://10.0.0.5:3000/"),
    "http://10.0.0.5:3000/team/app/pulls/1",
  );
  assert.equal(
    safeForgejoUrl("https://evil.example.com/forgejo/team/app", "https://git.example.com/forgejo/"),
    null,
  );
});

test("Forgejo status, duration, errors, and pull row mapping", () => {
  assert.equal(isForgejoActiveStatus("running"), true);
  assert.equal(isForgejoActiveStatus("pending"), true);
  assert.equal(isForgejoActiveStatus("success"), false);
  assert.equal(isForgejoActiveStatus("failed"), false);
  assert.equal(forgejoDurationSeconds("2026-12-22T10:00:00Z", "2026-12-22T10:01:45Z"), 105);
  assert.deepEqual(forgejoError({ code: "unauthorized" }), { code: "unauthorized" });
  assert.deepEqual(forgejoError("boom"), { code: "internal" });

  const pull = {
    number: 19,
    title: "Add Forgejo support",
    draft: true,
    html_url: "https://git.example.com/team/app/pulls/19",
    user: { login: "babsevensix", full_name: "" },
    head: { ref: "feat/forgejo", sha: "abc123", repo: { id: 2 } },
    base: { ref: "main", sha: "def456", repo: { id: 1 } },
  };
  assert.deepEqual(forgejoPullRow(pull), {
    iid: 19,
    title: "Add Forgejo support",
    draft: true,
    sha: "abc123",
    html_url: "https://git.example.com/team/app/pulls/19",
    source_branch: "feat/forgejo",
    target_branch: "main",
    source_project_id: 2,
    target_project_id: 1,
    author: { name: "babsevensix" },
  });
});
