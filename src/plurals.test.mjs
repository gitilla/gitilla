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

test("counts pick the singular or plural wording of each language", async () => {
  const { translate } = await server.ssrLoadModule("/src/i18n.tsx");
  assert.equal(
    translate("en", "changes.conflictsToResolve", { count: 1 }),
    "1 conflict to resolve",
  );
  assert.equal(
    translate("en", "changes.conflictsToResolve", { count: 2 }),
    "2 conflicts to resolve",
  );
  assert.equal(
    translate("en", "changes.conflictsToResolve", { count: 0 }),
    "0 conflicts to resolve",
  );
  assert.equal(
    translate("it", "changes.conflictsToResolve", { count: 1 }),
    "1 conflitto da risolvere",
  );
  assert.equal(
    translate("it", "changes.conflictsToResolve", { count: 5 }),
    "5 conflitti da risolvere",
  );
  assert.equal(translate("en", "activity.count", { count: 1 }), "1 operation");
  assert.equal(translate("en", "activity.hookCount", { count: 1 }), "1 hook");
  assert.equal(translate("en", "filePicker.count", { count: 1 }), "1 file");
  assert.equal(translate("en", "graph.selectedCount", { count: "1" }), "1 commit selected");
  assert.equal(translate("it", "graph.selectedCount", { count: 1 }), "1 commit selezionato");
  // Keys without a singular form and calls without a count keep the general wording.
  assert.equal(translate("en", "conflicts.count", { count: 1 }), "Conflicts: 1");
  assert.equal(translate("en", "changes.conflictsToResolve"), "{count} conflicts to resolve");
});

test("plural variants exist in both languages and only next to their base key", async () => {
  const { catalogs } = await server.ssrLoadModule("/src/i18n.tsx");
  for (const language of ["it", "en"]) {
    for (const key of Object.keys(catalogs[language]).filter((name) =>
      /_(zero|one|two|few|many|other)$/.test(name),
    )) {
      const base = key.replace(/_[a-z]+$/, "");
      assert.equal(
        typeof catalogs[language][base],
        "string",
        `${language}: ${key} has no base key`,
      );
      assert.equal(
        typeof catalogs[language === "it" ? "en" : "it"][key],
        "string",
        `${key} is missing in one language`,
      );
    }
  }
});

test("English counted texts read correctly for one item", async () => {
  const { catalogs, translate } = await server.ssrLoadModule("/src/i18n.tsx");
  // Plural nouns right after the number would read "1 files"; such keys need a _one form.
  // These counts are fixed limits or always at least two, or already read well for one.
  const neverOne = new Set([
    "commitExplanation.error.tooMany",
    "graph.commitNotInGraph",
    "squash.done",
    "groups.withChangesCount",
  ]);
  const wrong = Object.keys(catalogs.en).filter(
    (key) =>
      !/_[a-z]+$/.test(key) &&
      !neverOne.has(key) &&
      /\{count\} (\w+ )?(operations|hooks|files|commits|conflicts|lines|revisions|changes|repositories|results|explanations|branches|stashes)\b/.test(
        catalogs.en[key],
      ) &&
      /\b1 (\w+ )?(operations|hooks|files|commits|conflicts|lines|revisions|changes|repositories|results|explanations|branches|stashes)\b/.test(
        translate("en", key, { count: 1 }),
      ),
  );
  assert.deepEqual(wrong, []);
});
