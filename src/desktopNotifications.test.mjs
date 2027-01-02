import test from "node:test";
import assert from "node:assert/strict";
import { parseNotificationAction, serializeNotificationAction } from "./desktopNotifications.ts";

test("desktop notification action round-trips GitLab and Forgejo pipeline targets", () => {
  const gitlabPayload = serializeNotificationAction({
    kind: "pipeline",
    provider: "gitlab",
    repositoryPath: "/Users/dev/repo",
    remote: "origin",
    instance: "https://gitlab.example.com/",
    pipelineId: 421,
    jobId: 908,
  });
  assert.deepEqual(parseNotificationAction(gitlabPayload), {
    kind: "pipeline",
    provider: "gitlab",
    repositoryPath: "/Users/dev/repo",
    remote: "origin",
    instance: "https://gitlab.example.com/",
    pipelineId: 421,
    jobId: 908,
  });

  const forgejoPayload = serializeNotificationAction({
    kind: "pipeline",
    provider: "forgejo",
    repositoryPath: "/Users/dev/forgejo-repo",
    remote: "upstream",
    instance: "https://git.company.test/",
    pipelineId: 17,
    jobId: null,
  });
  assert.deepEqual(parseNotificationAction(forgejoPayload), {
    kind: "pipeline",
    provider: "forgejo",
    repositoryPath: "/Users/dev/forgejo-repo",
    remote: "upstream",
    instance: "https://git.company.test/",
    pipelineId: 17,
    jobId: null,
  });
});

test("parseNotificationAction rejects malformed, unknown, or unsafe payloads", () => {
  for (const invalid of [
    "",
    "not-json",
    "null",
    "{}",
    JSON.stringify({ kind: "other", provider: "gitlab", repositoryPath: "/repo", pipelineId: 1 }),
    JSON.stringify({
      kind: "pipeline",
      provider: "github",
      repositoryPath: "/repo",
      pipelineId: 1,
    }),
    JSON.stringify({ kind: "pipeline", provider: "gitlab", repositoryPath: "   ", pipelineId: 1 }),
    JSON.stringify({
      kind: "pipeline",
      provider: "gitlab",
      repositoryPath: "/repo",
      pipelineId: 0,
    }),
    JSON.stringify({
      kind: "pipeline",
      provider: "gitlab",
      repositoryPath: "/repo",
      pipelineId: -5,
    }),
    JSON.stringify({
      kind: "pipeline",
      provider: "gitlab",
      repositoryPath: "/repo",
      pipelineId: 1.5,
    }),
  ]) {
    assert.equal(parseNotificationAction(invalid), null, `expected null for ${invalid}`);
  }

  assert.deepEqual(
    parseNotificationAction(
      JSON.stringify({
        kind: "pipeline",
        provider: "gitlab",
        repositoryPath: "/repo",
        remote: "",
        instance: "   ",
        pipelineId: 99,
        jobId: -1,
      }),
    ),
    {
      kind: "pipeline",
      provider: "gitlab",
      repositoryPath: "/repo",
      remote: undefined,
      instance: undefined,
      pipelineId: 99,
      jobId: null,
    },
  );
});
