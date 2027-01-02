import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const server = await createServer({
  configFile: false,
  plugins: [react()],
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
});
after(() => server.close());

// Mirrors src-tauri/src/app_error.rs: the key and its parameters between \u0001 and \u0002.
const coded = (key, params = {}) => `\u0001${JSON.stringify({ key, params })}\u0002`;

test("coded backend messages follow the interface language", async () => {
  const { localizeMessage } = await server.ssrLoadModule("/src/i18n.tsx");
  const message = coded("commit.error.nothingStaged");
  assert.equal(localizeMessage("en", message), "Stage at least one change before committing.");
  assert.equal(
    localizeMessage("it", message),
    "Aggiungi almeno una modifica allo stage prima del commit.",
  );
  const inaccessible = coded("filePreview.error.inaccessible", {
    error: "No such file or directory (os error 2)",
  });
  assert.equal(
    localizeMessage("en", inaccessible),
    "File is no longer accessible: No such file or directory (os error 2)",
  );
});

test("nested, wrapped and parameterized messages are translated and keep Git output intact", async () => {
  const { localizeMessage, decodeMessage } = await server.ssrLoadModule("/src/i18n.tsx");
  const diagnostic = "fatal: Permission denied (publickey) <script>literal</script>";
  const nested = coded("pull.error.prepareFailed", { error: coded("pull.error.branchChanged") });
  assert.equal(
    localizeMessage("en", nested),
    "Could not prepare pull: The current branch changed. Reopen Pull and try again.",
  );
  const failed = coded("pull.error.failedFrom", {
    remote: "origin",
    target_branch: "feature/è",
    detail: diagnostic,
  });
  assert.equal(localizeMessage("en", failed), `Pull failed from origin/feature/è.\n${diagnostic}`);
  assert.equal(
    localizeMessage("en", `Error: ${coded("tag.error.exists", { name: "v1" })}`),
    "Error: A tag named v1 already exists.",
  );
  assert.equal(
    localizeMessage("it", `${coded("merge.error.dirtyWorkingTree")}\n.env.local, dist/app.js`),
    "Salva o metti in stash le modifiche locali prima del merge.\n.env.local, dist/app.js",
  );
  assert.equal(
    localizeMessage("en", `Terminal error: ${coded("terminal.limitReached")}`),
    "Terminal error: Limit of 32 terminals reached.",
  );
  assert.deepEqual(decodeMessage(coded("branch.error.unmerged", { names: "a, b" })), {
    key: "branch.error.unmerged",
    params: { names: "a, b" },
  });
  assert.equal(decodeMessage("plain text"), null);
});

test("every key the backend sends exists in both catalogs", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const catalogs = ["en", "it"].map((language) =>
    JSON.parse(readFileSync(new URL(`./locales/${language}.json`, import.meta.url), "utf8")),
  );
  const directory = new URL("../src-tauri/src/", import.meta.url);
  for (const file of readdirSync(directory).filter((name) => name.endsWith(".rs"))) {
    const source = readFileSync(new URL(file, directory), "utf8");
    for (const [, key] of source.matchAll(/app_error!\(\s*"([^"]+)"/g)) {
      for (const catalog of catalogs)
        assert.equal(typeof catalog[key], "string", `${file}: ${key}`);
    }
  }
});
