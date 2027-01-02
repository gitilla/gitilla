import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (file) => readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));

test("the app, package managers and public pages agree on the software license", () => {
  assert.match(read("LICENSE"), /Apache License\s+Version 2\.0, January 2004/);
  assert.equal(json("package.json").license, "Apache-2.0");
  assert.equal(json("package-lock.json").packages[""].license, "Apache-2.0");
  assert.match(read("src-tauri/Cargo.toml"), /^license = "Apache-2\.0"$/m);
  for (const locale of ["en", "it"]) {
    assert.match(json(`src/locales/${locale}.json`)["settings.about.license"], /Apache.*2\.0/);
    const root = locale === "it" ? "website/it" : "website";
    const home = read(`${root}/index.html`);
    assert.match(home, /BRANDING\.md/);
    const data = [...home.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    assert.ok(
      data.some(([, body]) =>
        JSON.stringify(JSON.parse(body)).includes("apache.org/licenses/LICENSE-2.0"),
      ),
    );
    assert.match(read(`${root}/compare/index.html`), /Apache 2\.0/);
  }
});

test("desktop builds package software, branding, font and dependency notices", () => {
  const { build, bundle } = json("src-tauri/tauri.conf.json");
  assert.match(build.beforeBuildCommand, /third-party-notices\.mjs/);
  for (const name of ["LICENSE", "BRANDING.md", "inter-OFL.txt", "jetbrains-mono-OFL.txt"]) {
    assert.ok(Object.values(bundle.resources).includes(`licenses/${name}`));
  }
  assert.equal(bundle.resources["../licenses/"], "licenses/");
});
