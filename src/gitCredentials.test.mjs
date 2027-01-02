import test from "node:test";
import assert from "node:assert/strict";
import { credentialRequest, setCredentialPrompt, withCredentials } from "./gitCredentials.ts";

// Mirrors src-tauri/src/app_error.rs: the key and its parameters between \u0001 and \u0002.
const coded = (key, params = {}) => `\u0001${JSON.stringify({ key, params })}\u0002`;
const required = coded("credentials.error.required", {
  origin: "https://gitea.example.org",
  username: "",
});

test("finds the credential request nested inside a command error", () => {
  assert.deepEqual(
    credentialRequest(coded("push.error.failedTo", { remote: "origin", detail: required })),
    { origin: "https://gitea.example.org", username: "", rejected: false },
  );
  assert.equal(
    credentialRequest(
      coded("credentials.error.rejected", { origin: "https://a.org", username: "angelo" }),
    )?.rejected,
    true,
  );
  assert.equal(
    credentialRequest(
      coded("push.error.failedTo", { remote: "origin", detail: "fatal: Could not resolve host" }),
    ),
    null,
  );
  assert.equal(credentialRequest("plain error"), null);
});

test("runs the command again after the user provides credentials, and stops on cancel", async () => {
  let calls = 0;
  const prompts = [];
  setCredentialPrompt(async (request) => {
    prompts.push(request.origin);
    return true;
  });
  assert.equal(
    await withCredentials(async () => {
      calls++;
      if (calls === 1) throw required;
      return "pushed";
    }),
    "pushed",
  );
  assert.deepEqual(prompts, ["https://gitea.example.org"]);
  setCredentialPrompt(async () => false);
  await assert.rejects(
    withCredentials(async () => {
      throw required;
    }),
    (error) => error === required,
  );
  setCredentialPrompt(null);
  await assert.rejects(
    withCredentials(async () => {
      throw required;
    }),
    (error) => error === required,
  );
});
