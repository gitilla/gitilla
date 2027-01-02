import test from "node:test";
import assert from "node:assert/strict";
import {
  accountPushPipelines,
  activeStatus,
  canCancelPipeline,
  canRetryPipeline,
  createGitLabQueue,
  formatPipelineDuration,
  gitlabNotificationPreferences,
  newPipelinePageUrl,
  normalizeInstance,
  pipelinesForPush,
  pollDelay,
  readGitLabPreferences,
  safeGitLabUrl,
  selectGitLabRemote,
  shouldNotifyPipelineStatus,
  uncertainWrite,
  validVariables,
} from "./gitlab.ts";

test("metadata strips secrets and accepts only HTTPS instances", () => {
  const prefs = readGitLabPreferences(
    JSON.stringify({
      connections: [
        { instance: "https://GITLAB.com", username: "alice", name: "Alice", token: "secret" },
        { instance: "https://gitlab.com/", username: "duplicate", name: "Duplicate" },
        { instance: "http://insecure.test", username: "bob", name: "Bob" },
      ],
      repositories: {
        "/repo": {
          remote: "origin",
          bindings: { origin: "https://gitlab.com/", bad: "http://insecure.test" },
          token: "secret",
        },
      },
    }),
  );
  assert.equal(prefs.connections.length, 1);
  assert.equal(prefs.connections[0].instance, "https://gitlab.com/");
  assert.deepEqual(prefs.repositories["/repo"].bindings, { origin: "https://gitlab.com/" });
  assert.ok(!JSON.stringify(prefs).includes("secret"));
  assert.deepEqual(readGitLabPreferences("malformed"), { connections: [], repositories: {} });
  assert.equal(normalizeInstance("https://company.test/gitlab/"), "https://company.test/gitlab/");
  for (const url of [
    "http://gitlab.com",
    "https://token@gitlab.com",
    "https://gitlab.com/?secret=1",
    "https://gitlab.com/#x",
  ])
    assert.throws(() => normalizeInstance(url));
});

test("remote selection prefers saved choice, origin, then the only supported remote", () => {
  const remote = (name, instance = "https://gitlab.com/") => ({
    name,
    instance,
    host: "gitlab.com",
    project: "team/project",
  });
  const remotes = [remote("upstream"), remote("origin"), remote("alias", null)];
  assert.equal(selectGitLabRemote(remotes, undefined, {}).name, "origin");
  assert.equal(selectGitLabRemote(remotes, "upstream", {}).name, "upstream");
  assert.equal(selectGitLabRemote([remote("upstream")], undefined, {}).name, "upstream");
  assert.equal(selectGitLabRemote([remote("a"), remote("b")], undefined, {}), undefined);
  assert.equal(
    selectGitLabRemote([remote("alias", null)], "alias", { alias: "https://company.test/" }).name,
    "alias",
  );
  assert.equal(selectGitLabRemote([remote("alias", null)], undefined, {}), undefined);
});

test("actions use meaningful pipeline states and validate unique variable names", () => {
  for (const status of ["running", "pending", "created", "manual"])
    assert.equal(canCancelPipeline(status), true);
  for (const status of ["success", "failed", "canceled", "unknown"])
    assert.equal(canCancelPipeline(status), false);
  for (const status of ["failed", "canceled"]) assert.equal(canRetryPipeline(status), true);
  assert.equal(canRetryPipeline("success"), false);
  assert.equal(validVariables([{ key: "ENV", value: "" }]), true);
  for (const variables of [
    [{ key: "", value: "" }],
    [{ key: "A-B", value: "secret" }],
    [
      { key: "A", value: "1" },
      { key: "A", value: "2" },
    ],
  ])
    assert.equal(validVariables(variables), false);
  assert.equal(uncertainWrite({ code: "network" }), true);
  assert.equal(uncertainWrite({ code: "glab_failed" }), true);
  assert.equal(uncertainWrite({ code: "glab_timeout" }), true);
  assert.equal(uncertainWrite({ code: "glab_missing" }), false);
  assert.equal(uncertainWrite({ code: "invalid_response" }), true);
  assert.equal(uncertainWrite({ code: "forbidden" }), false);
});

test("web links never forward to a different origin or an unsafe scheme", () => {
  assert.equal(
    safeGitLabUrl("https://company.test/gitlab/team/repo/-/jobs/1", "https://company.test/gitlab/"),
    "https://company.test/gitlab/team/repo/-/jobs/1",
  );
  for (const url of [
    "https://company.test.evil/gitlab/job",
    "http://company.test/gitlab/job",
    "javascript:alert(1)",
    "https://token@company.test/gitlab/job",
    "https://company.test/elsewhere",
  ])
    assert.equal(safeGitLabUrl(url, "https://company.test/gitlab/"), null);
});

test("only changing pipelines are polled quickly; finished ones stay cached", () => {
  for (const status of ["created", "pending", "running"]) assert.equal(activeStatus(status), true);
  for (const status of ["success", "failed", "canceled", "skipped", "manual"])
    assert.equal(activeStatus(status), false);
  assert.equal(pollDelay(true), 15000);
  assert.equal(pollDelay(false), 60000);
});

test("the web fallback opens the prefilled GitLab form without variable values", () => {
  const url = new URL(
    newPipelinePageUrl(
      "https://company.test/gitlab/team/repo",
      "https://company.test/gitlab/",
      "feature/x",
      ["DEPLOY", ""],
    ),
  );
  assert.equal(url.pathname, "/gitlab/team/repo/-/pipelines/new");
  assert.equal(url.searchParams.get("ref"), "feature/x");
  assert.deepEqual([...url.searchParams.keys()], ["ref", "var[DEPLOY]"]);
  assert.equal(url.searchParams.get("var[DEPLOY]"), "");
  assert.equal(
    newPipelinePageUrl("https://evil.test/team/repo", "https://company.test/gitlab/", "main", []),
    null,
  );
});

test("requests remain serial and an old repository response cannot overwrite the current one", async () => {
  const queue = createGitLabQueue();
  let release;
  const started = [];
  const received = [];
  const errors = [];
  const old = queue.run(
    () => {
      started.push("old");
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    (value) => received.push(value),
    (error) => errors.push(error),
  );
  await Promise.resolve();
  const next = queue.run(
    async () => {
      started.push("next");
      return "new repository";
    },
    (value) => received.push(value),
    (error) => errors.push(error),
  );
  assert.deepEqual(started, ["old"]);
  release("old repository");
  await Promise.all([old, next]);
  assert.deepEqual(started, ["old", "next"]);
  assert.deepEqual(received, ["new repository"]);
  assert.deepEqual(errors, []);
});

test("hiding a view invalidates queued polling and suppresses late failures", async () => {
  const queue = createGitLabQueue();
  let reject;
  const received = [];
  const first = queue.run(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
    (value) => received.push(value),
    (error) => received.push(error),
  );
  await Promise.resolve();
  const next = queue.run(
    async () => {
      assert.fail("hidden queued request must not start");
    },
    () => {},
    () => {},
  );
  queue.invalidate();
  reject(new Error("late network error"));
  await Promise.all([first, next]);
  assert.deepEqual(received, []);
});

test("job logs remove terminal control sequences and section metadata without interpreting content", async () => {
  const { parseJobLog, jobLogText } = await import("./gitlab.ts");
  const text =
    "\x1b[32mBuild OK\x1b[0m\r\n\x1b[0Ksection_start:123:build\r\x1b[0KCompile\n\x1b]8;;https://evil.test\x07link\x1b]8;;\x07\n<script>alert(1)</script>\x00";
  assert.equal(jobLogText(parseJobLog(text)), "Build OK\nCompile\nlink\n<script>alert(1)</script>");
});

test("job logs keep ANSI styles as spans across lines", async () => {
  const { parseJobLog } = await import("./gitlab.ts");
  const lines = parseJobLog(
    "\x1b[1;32mok\nstill\x1b[0m plain\n\x1b[38;5;196mred\x1b[38;2;1;2;3m rgb\x1b[39;44m bg",
  );
  assert.deepEqual(
    lines.map((line) => line.spans),
    [
      [{ text: "ok", style: { bold: true, fg: 2 } }],
      [
        { text: "still", style: { bold: true, fg: 2 } },
        { text: " plain", style: null },
      ],
      [
        { text: "red", style: { fg: "rgb(255,0,0)" } },
        { text: " rgb", style: { fg: "rgb(1,2,3)" } },
        { text: " bg", style: { bg: 4 } },
      ],
    ],
  );
});

test("GitHub Actions job logs style [command], ##[...] annotations and strip leading BOM timestamps", async () => {
  const { parseJobLog } = await import("./gitlab.ts");
  const raw = [
    "\uFEFF2026-12-30T07:00:00.0000000Z ##[group]Run checkout",
    '2026-12-30T07:00:01.0000000Z [command]"C:\\Program Files\\Git\\bin\\git.exe" status',
    "2026-12-30T07:00:02.0000000Z ##[command]npm test",
    "2026-12-30T07:00:03.0000000Z ##[warning]Deprecated API",
    "2026-12-30T07:00:04.0000000Z ##[error]Build failed",
    "2026-12-30T07:00:05.0000000Z ##[debug]Verbose trace",
    "2026-12-30T07:00:06.0000000Z ##[endgroup]",
  ].join("\n");
  const lines = parseJobLog(raw);
  assert.equal(lines[0].header?.name, "Run checkout");
  assert.equal(lines[0].header?.end, lines[0].header.start + 6);
  assert.deepEqual(
    lines.slice(1).map((line) => line.spans),
    [
      [{ text: '"C:\\Program Files\\Git\\bin\\git.exe" status', style: { bold: true, fg: 6 } }],
      [{ text: "npm test", style: { bold: true, fg: 6 } }],
      [{ text: "Deprecated API", style: { fg: 3 } }],
      [{ text: "Build failed", style: { bold: true, fg: 1 } }],
      [{ text: "Verbose trace", style: { dim: true, fg: 8 } }],
    ],
  );
});

test("job log sections become nested collapsible headers with durations", async () => {
  const { parseJobLog } = await import("./gitlab.ts");
  const text =
    "start\nsection_start:100:outer[collapsed=true]\r\x1b[0K\x1b[36mOuter\x1b[0m\nsection_start:101:inner\r\x1b[0K\nline\nsection_end:104:inner\r\x1b[0Ksection_end:160:outer\r\x1b[0K\nend\n";
  const lines = parseJobLog(text);
  assert.deepEqual(
    lines.map((line) => [
      line.spans.map((span) => span.text).join(""),
      line.sections,
      line.header && [line.header.name, line.header.end - line.header.start, line.header.collapsed],
    ]),
    [
      ["start", [], undefined],
      ["Outer", [], ["outer", 60, true]],
      ["inner", [0], ["inner", 3, false]],
      ["line", [0, 1], undefined],
      ["end", [], undefined],
    ],
  );
});

test("each job status offers the action GitLab shows next to it", async () => {
  const { jobAction } = await import("./gitlab.ts");
  assert.deepEqual(
    ["manual", "scheduled", "running", "pending", "success", "failed", "canceled", "skipped"].map(
      jobAction,
    ),
    ["play", "play", "cancel", "cancel", "retry", "retry", "retry", null],
  );
});

test("pipeline notification preferences sanitize values and decide outcomes per mode", () => {
  assert.deepEqual(gitlabNotificationPreferences(readGitLabPreferences(null)), {
    mode: "both",
    os: true,
    autoWatch: true,
  });
  const parsed = readGitLabPreferences(
    JSON.stringify({
      connections: [],
      repositories: {},
      notifications: { mode: "failed", os: false, autoWatch: false, extra: "ignored" },
    }),
  );
  assert.deepEqual(parsed.notifications, { mode: "failed", os: false, autoWatch: false });
  assert.deepEqual(gitlabNotificationPreferences(parsed), {
    mode: "failed",
    os: false,
    autoWatch: false,
  });
  const fallback = readGitLabPreferences(
    JSON.stringify({
      connections: [],
      repositories: {},
      notifications: { mode: "invalid", os: "yes", autoWatch: 1 },
    }),
  );
  assert.deepEqual(fallback.notifications, { mode: "both", os: true, autoWatch: true });

  assert.equal(shouldNotifyPipelineStatus("success", "both"), "success");
  assert.equal(shouldNotifyPipelineStatus("failed", "both"), "failed");
  assert.equal(shouldNotifyPipelineStatus("canceled", "both"), null);
  assert.equal(shouldNotifyPipelineStatus("running", "both"), null);
  assert.equal(shouldNotifyPipelineStatus("success", "failed"), null);
  assert.equal(shouldNotifyPipelineStatus("failed", "failed"), "failed");
  assert.equal(formatPipelineDuration(125.4), "2:05");
  assert.equal(formatPipelineDuration(-3), "0:00");
});

test("push discovery matches the destination and commit, including fast completions", () => {
  const push = {
    startedAt: Date.parse("2026-12-18T12:00:00Z"),
    refs: { release: "abc", v1: "def" },
  };
  const pipeline = {
    id: 1,
    ref: "release",
    sha: "abc",
    source: "push",
    status: "success",
    created_at: "2026-12-18T12:00:01Z",
  };
  const tag = { ...pipeline, id: 2, ref: "v1", sha: "def", status: "running" };
  const mr = { ...pipeline, id: 3, source: "merge_request_event" };
  assert.deepEqual(
    pipelinesForPush(
      [
        pipeline,
        tag,
        mr,
        { ...pipeline, ref: "main" },
        { ...pipeline, sha: "other" },
        { ...pipeline, source: "web" },
        { ...pipeline, source: "schedule" },
        { ...pipeline, created_at: "2026-12-17T12:00:00Z" },
      ],
      push,
    ),
    [pipeline, tag, mr],
  );
});

test("external pushes include only recent push and MR pipelines for the linked user", () => {
  const since = Date.parse("2026-12-18T12:00:00Z");
  const push = { source: "push", created_at: "2026-12-18T12:01:00Z", user: { username: "alice" } };
  const mr = { ...push, source: "merge_request_event", user: null };
  assert.deepEqual(
    accountPushPipelines(
      [
        push,
        mr,
        { ...push, user: { username: "bob" } },
        { ...push, source: "schedule" },
        { ...push, source: "web" },
        { ...push, created_at: "2026-12-18T11:59:59Z" },
      ],
      "alice",
      since,
    ),
    [push, mr],
  );
});
