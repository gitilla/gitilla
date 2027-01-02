import test from "node:test";
import assert from "node:assert/strict";
import { resolvePipelineRemotes } from "./pipelineRemotes.ts";
import {
  bindPipelineRemote,
  unbindPipelineRemote,
  selectPipelineRemote,
  connectPipelineAccount,
} from "./pipelinePreferences.ts";

const remote = (name, host) => ({ name, host, project: "team/repo", instance: "https://" + host });
const options = {
  remotes: [remote("origin", "lab.example"), remote("mirror", "second.example")],
  ghRemotes: [remote("origin", "hub.example")],
  fjRemotes: [remote("forge", "forge.example")],
  pickedRemote: null,
  jumpTarget: null,
};

test("pipeline jumps prefer the exact remote, then instance, before a manual selection", () => {
  const pickedRemote = { provider: "github", remote: "origin" };
  const jumpTarget = {
    provider: "gitlab",
    remote: "mirror",
    instance: "https://second.example",
    pipelineId: 7,
    id: 1,
  };
  const resolve = (jump) =>
    resolvePipelineRemotes({ ...options, pickedRemote, jumpTarget: jump }).activeRemote;
  assert.equal(resolve(jumpTarget).name, "mirror");
  assert.equal(resolve({ ...jumpTarget, remote: "origin" }).name, "mirror");
  assert.equal(resolve({ ...jumpTarget, instance: "https://unknown.example" }).name, "origin");
  assert.equal(resolve(null).provider, "github");
});

test("saved bindings override discovery without losing the raw remote for mapping", () => {
  const savedFj = { remote: "forge", bindings: { forge: "https://custom.example" } };
  const result = resolvePipelineRemotes({
    ...options,
    savedFj,
    savedGh: { remote: "origin", bindings: {} },
  });
  assert.equal(result.activeRemote.instance, "https://custom.example");
  assert.deepEqual(
    result.unifiedRemotes.map((r) => r.provider),
    ["github", "gitlab", "gitlab", "forgejo"],
  );
  assert.equal(result.allRawRemotes.find((r) => r.name === "origin").host, "lab.example");
  assert.equal(result.allRawRemotes.length, 3);
});

test("an ambiguous repository without origin needs a choice", () => {
  const sources = { ...options, ghRemotes: null, remotes: [remote("mirror", "lab.example")] };
  assert.equal(resolvePipelineRemotes(sources).activeRemote, undefined);
  assert.equal(resolvePipelineRemotes({ ...sources, fjRemotes: null }).activeRemote.name, "mirror");
});

test("selecting, binding and removing a remote preserve unrelated preferences", () => {
  const initial = {
    connections: [],
    repositories: { repo: { remote: "origin", bindings: { origin: "one" } } },
    notifications: { os: false },
  };
  const selected = selectPipelineRemote("repo", "mirror")(initial);
  const bound = bindPipelineRemote("repo", "mirror", "two")(selected);
  const cleared = unbindPipelineRemote("repo", "mirror")(bound);
  assert.deepEqual(bound.repositories.repo.bindings, { origin: "one", mirror: "two" });
  assert.deepEqual(cleared, selected);
  assert.equal(cleared.notifications, initial.notifications);
  assert.equal(initial.repositories.repo.remote, "origin");
  assert.equal(unbindPipelineRemote("missing", "mirror")(initial), initial);
});

test("reconnecting replaces the account and only binds a different instance", () => {
  const value = { connections: [{ instance: "one", username: "old" }], repositories: {} };
  const user = { username: "new", name: "New" };
  const same = connectPipelineAccount("repo", "origin", "one", "one", user)(value);
  assert.deepEqual(same.connections, [{ instance: "one", ...user }]);
  assert.deepEqual(same.repositories, {});
  const changed = connectPipelineAccount("repo", "origin", "one", "two", user)(same);
  assert.deepEqual(changed.repositories.repo, { remote: "origin", bindings: { origin: "two" } });
  assert.equal(changed.connections.length, 2);
});
