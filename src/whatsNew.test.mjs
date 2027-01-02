import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  DEFAULT_SHOW_WHATS_NEW,
  compareSemver,
  evaluateUpdateWhatsNew,
  formatReleaseDate,
  parseChangelog,
  parseChangelogInline,
  parseIncomingReleaseNotes,
  parseShowWhatsNew,
  plainChangelogText,
  selectWhatsNewReleases,
  splitChangelogItem,
} from "./whatsNew.ts";

const SAMPLE_CHANGELOG = `# Changelog

## [Unreleased]

### Added
- Something not shipped yet

## [0.10.1] - 2026-12-24

### Added
- **Unified worktrees**: switch in place via \`⌘⇧W\` ([#24](https://github.com/gitilla/gitilla/pull/24)).
  - Copy ignored files such as \`.env\` from the main worktree.
  - Keep terminal sessions alive per worktree.

### Fixed
- **Notification click**: jump directly to the pipeline or failed job.

## [0.10.0] - 2026-12-23

### Added
- **Forgejo support**: direct REST API integration.
\`\`\`md
## [9.9.9] - 2099-01-01
- Fake heading inside a code fence
\`\`\`

## [0.9.0] - 2026-12-22

### Changed
- Dedicated push dialog.
`;

test("parseChangelog parses versions, sections, nested sub-bullets and skips Unreleased and fenced headings", () => {
  const releases = parseChangelog(SAMPLE_CHANGELOG.replace(/\n/g, "\r\n"));
  assert.deepEqual(
    releases.map((r) => [r.version, r.tag, r.date]),
    [
      ["0.10.1", "v0.10.1", "2026-12-24"],
      ["0.10.0", "v0.10.0", "2026-12-23"],
      ["0.9.0", "v0.9.0", "2026-12-22"],
    ],
  );
  assert.equal(releases[0].sections[0].kind, "added");
  assert.equal(releases[0].sections[0].items.length, 1);
  assert.deepEqual(releases[0].sections[0].items[0].subitems, [
    "Copy ignored files such as `.env` from the main worktree.",
    "Keep terminal sessions alive per worktree.",
  ]);
  assert.equal(releases[0].sections[1].kind, "fixed");
});

test("parseChangelog parses the repository CHANGELOG.md without losing releases", () => {
  const realMarkdown = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
  const releases = parseChangelog(realMarkdown);
  assert.ok(releases.length >= 10, `expected at least 10 releases, got ${releases.length}`);
  assert.equal(
    releases[0].version,
    JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version,
  );
  assert.ok(
    releases.every((r) => r.sections.length > 0 && r.sections.every((s) => s.items.length > 0)),
  );
});

test("parseChangelogInline tokenizes code, HTTPS links, bold and italic safely", () => {
  const tokens = parseChangelogInline(
    "**Bold** with `code **literal**`, *italic*, [PR #24](https://github.com/gitilla/gitilla/pull/24) and [bad](javascript:alert(1))",
  );
  assert.deepEqual(tokens, [
    { kind: "bold", text: "Bold" },
    { kind: "text", text: " with " },
    { kind: "code", text: "code **literal**" },
    { kind: "text", text: ", " },
    { kind: "italic", text: "italic" },
    { kind: "text", text: ", " },
    { kind: "link", text: "PR #24", url: "https://github.com/gitilla/gitilla/pull/24" },
    { kind: "text", text: " and [bad](javascript:alert(1))" },
  ]);
});

test("compareSemver orders stable and prerelease versions accurately", () => {
  assert.equal(compareSemver("0.10.1", "0.10.0"), 1);
  assert.equal(compareSemver("v0.9.0", "0.10.0"), -1);
  assert.equal(compareSemver("0.10.1", "v0.10.1"), 0);
  assert.equal(compareSemver("0.10.1", "0.10.1-rc.1"), 1);
  assert.equal(compareSemver("0.10.1-beta.2", "0.10.1-beta.10"), -1);
  assert.equal(compareSemver("dev", "0.10.1"), null);
});

test("evaluateUpdateWhatsNew handles fresh installs, upgrades, multi-version jumps, downgrades and opt-out", () => {
  const releases = parseChangelog(SAMPLE_CHANGELOG);

  // Brand-new install: record version silently, do not pop up.
  const fresh = evaluateUpdateWhatsNew(releases, {
    currentVersion: "0.10.1",
    lastSeenVersion: null,
    hasPriorInstall: false,
    showOnUpdate: true,
  });
  assert.equal(fresh.shouldShow, false);
  assert.equal(fresh.nextLastSeenVersion, "0.10.1");

  // Upgrade from a pre-tracking Gitilla install: show current version once.
  const preTracking = evaluateUpdateWhatsNew(releases, {
    currentVersion: "0.10.1",
    lastSeenVersion: null,
    hasPriorInstall: true,
    showOnUpdate: true,
  });
  assert.equal(preTracking.shouldShow, true);
  assert.equal(preTracking.fromVersion, null);
  assert.deepEqual(
    preTracking.releases.map((r) => r.version),
    ["0.10.1"],
  );

  // Multi-version upgrade 0.9.0 -> 0.10.1 shows both 0.10.1 and 0.10.0.
  const multi = evaluateUpdateWhatsNew(releases, {
    currentVersion: "0.10.1",
    lastSeenVersion: "0.9.0",
    hasPriorInstall: true,
    showOnUpdate: true,
  });
  assert.equal(multi.shouldShow, true);
  assert.equal(multi.fromVersion, "0.9.0");
  assert.deepEqual(
    multi.releases.map((r) => r.version),
    ["0.10.1", "0.10.0"],
  );

  // Same version or downgrade never opens automatically.
  const same = evaluateUpdateWhatsNew(releases, {
    currentVersion: "0.10.1",
    lastSeenVersion: "0.10.1",
    hasPriorInstall: true,
    showOnUpdate: true,
  });
  assert.equal(same.shouldShow, false);

  const downgrade = evaluateUpdateWhatsNew(releases, {
    currentVersion: "0.9.0",
    lastSeenVersion: "0.10.1",
    hasPriorInstall: true,
    showOnUpdate: true,
  });
  assert.equal(downgrade.shouldShow, false);
  assert.equal(downgrade.nextLastSeenVersion, "0.9.0");

  // Opt-out preference records version silently without showing.
  const optedOut = evaluateUpdateWhatsNew(releases, {
    currentVersion: "0.10.1",
    lastSeenVersion: "0.9.0",
    hasPriorInstall: true,
    showOnUpdate: false,
  });
  assert.equal(optedOut.shouldShow, false);
  assert.equal(optedOut.nextLastSeenVersion, "0.10.1");

  // Unlisted version never opens an empty dialog.
  const unlisted = evaluateUpdateWhatsNew(releases, {
    currentVersion: "0.10.2",
    lastSeenVersion: "0.10.1",
    hasPriorInstall: true,
    showOnUpdate: true,
  });
  assert.equal(unlisted.shouldShow, false);
});

test("selectWhatsNewReleases hides future entries and partitions highlighted vs earlier releases", () => {
  const releases = parseChangelog(SAMPLE_CHANGELOG);
  const capped = selectWhatsNewReleases(releases, { currentVersion: "0.10.0" });
  assert.deepEqual(
    capped.highlighted.map((r) => r.version),
    ["0.10.0"],
  );
  assert.deepEqual(
    capped.earlier.map((r) => r.version),
    ["0.9.0"],
  );

  const upgraded = selectWhatsNewReleases(releases, {
    currentVersion: "0.10.1",
    fromVersion: "0.9.0",
  });
  assert.deepEqual(
    upgraded.highlighted.map((r) => r.version),
    ["0.10.1", "0.10.0"],
  );
  assert.deepEqual(
    upgraded.earlier.map((r) => r.version),
    ["0.9.0"],
  );
});

test("parseShowWhatsNew and formatReleaseDate handle defaults and invalid inputs cleanly", () => {
  assert.equal(DEFAULT_SHOW_WHATS_NEW, true);
  assert.equal(parseShowWhatsNew("false"), false);
  assert.equal(parseShowWhatsNew("true"), true);
  assert.equal(parseShowWhatsNew("invalid"), true);
  assert.equal(parseShowWhatsNew(null), true);
  assert.equal(formatReleaseDate(null, "en-US"), "");
  assert.ok(formatReleaseDate("2026-12-24", "en-US").includes("2026"));
});

const server = await createServer({
  configFile: false,
  plugins: [react()],
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
});
after(() => server.close());

test("splitChangelogItem extracts bold headlines, PR refs, multi-sentence items and plain previews", () => {
  const boldWithRefs = splitChangelogItem({
    text: "**AppImage `.zsync` updates** ([#24](https://github.com/gitilla/gitilla/pull/24)): delta updates on Linux.",
    subitems: [],
  });
  assert.equal(boldWithRefs.title, "AppImage `.zsync` updates");
  assert.equal(
    boldWithRefs.body,
    "Delta updates on Linux. ([#24](https://github.com/gitilla/gitilla/pull/24))",
  );
  assert.equal(boldWithRefs.preview, "Delta updates on Linux.");
  assert.equal(boldWithRefs.expandable, true);

  const shortSingle = splitChangelogItem({ text: "Dedicated push dialog.", subitems: [] });
  assert.equal(shortSingle.title, "Dedicated push dialog.");
  assert.equal(shortSingle.body, "");
  assert.equal(shortSingle.expandable, false);

  const multiSentence = splitChangelogItem({
    text: "First sentence explains the fix. Second sentence adds detail.",
    subitems: [],
  });
  assert.equal(multiSentence.title, "First sentence explains the fix.");
  assert.equal(multiSentence.body, "Second sentence adds detail.");
  assert.equal(multiSentence.expandable, true);

  assert.equal(
    plainChangelogText("Copy `.env` from [PR #24](https://github.com/gitilla/gitilla/pull/24)"),
    "Copy .env from PR #24",
  );
});

test("parseIncomingReleaseNotes parses GitHub release Markdown and plain paragraph fallbacks", () => {
  const structured = parseIncomingReleaseNotes(
    "v0.12.0",
    "## [0.12.0]\n### Added\n- **Pull Requests**: native review panel.\n### Fixed\n* **Overlay flicker**: instant first open.\n",
  );
  assert.ok(structured);
  assert.equal(structured.version, "0.12.0");
  assert.equal(structured.tag, "v0.12.0");
  assert.equal(structured.sections.length, 2);
  assert.equal(structured.sections[0].kind, "added");
  assert.equal(structured.sections[1].kind, "fixed");

  const plain = parseIncomingReleaseNotes("0.12.1", "Quick hotfix for Windows signing.");
  assert.ok(plain);
  assert.equal(plain.sections.length, 1);
  assert.equal(plain.sections[0].items[0].text, "Quick hotfix for Windows signing.");

  const empty = parseIncomingReleaseNotes("0.12.2", "");
  assert.ok(empty);
  assert.equal(empty.sections.length, 0);
});

test("WhatsNewDialog renders 2-column release book for post-update and incoming updates in Italian and English", async () => {
  const { I18nProvider } = await server.ssrLoadModule("/src/i18n.tsx");
  const { default: WhatsNewDialog } = await server.ssrLoadModule("/src/WhatsNewDialog.tsx");
  const releases = parseChangelog(SAMPLE_CHANGELOG);

  const htmlIt = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { initialLanguage: "it" },
      React.createElement(WhatsNewDialog, {
        currentVersion: "0.10.1",
        fromVersion: "0.9.0",
        afterUpdate: true,
        releases,
        onClose: () => {},
      }),
    ),
  );
  assert.match(htmlIt, /Gitilla 0\.10\.1/);
  assert.match(htmlIt, /Aggiornato da v0\.9\.0 a v0\.10\.1 \(2 nuove versioni\)/);
  assert.match(htmlIt, /Unified worktrees/);
  assert.match(htmlIt, /Copy ignored files/);
  assert.match(htmlIt, /Novità/);
  assert.match(htmlIt, /Fix/);
  assert.match(htmlIt, /v0\.10\.1/);
  assert.match(htmlIt, /v0\.10\.0/);
  assert.match(htmlIt, /Chiudi/);

  const htmlEn = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { initialLanguage: "en" },
      React.createElement(WhatsNewDialog, {
        currentVersion: "0.10.1",
        initialFocus: "update",
        updateState: {
          phase: "available",
          version: "0.11.0",
          notes: "### Added\n- **Pull Requests**: review PRs in-app.",
          percent: null,
          error: null,
        },
        onDownloadUpdate: () => {},
        releases,
        onClose: () => {},
      }),
    ),
  );
  assert.match(htmlEn, /Gitilla 0\.11\.0/);
  assert.match(htmlEn, /Update from v0\.10\.1 · ready to install/);
  assert.match(htmlEn, /Pull Requests/);
  assert.match(htmlEn, /Download and install/);
  assert.match(htmlEn, /Available/);
});

test("UpdateStatusControl renders Mock B callouts for available/post-update and Mock A cells for downloading/ready", async () => {
  const { I18nProvider } = await server.ssrLoadModule("/src/i18n.tsx");
  const { default: UpdateStatusControl } = await server.ssrLoadModule(
    "/src/UpdateStatusControl.tsx",
  );

  const renderControl = (props) =>
    renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { initialLanguage: "it" },
        React.createElement(UpdateStatusControl, {
          postUpdateNotice: null,
          updateCalloutDismissed: false,
          onOpenReleaseNotes: () => {},
          onDownloadUpdate: () => {},
          onRestartUpdate: () => {},
          onDismissUpdateCallout: () => {},
          onDismissPostUpdate: () => {},
          ...props,
        }),
      ),
    );

  // Available -> Mock B callout + clearly highlighted accent cell
  const avail = renderControl({
    updateState: { phase: "available", currentVersion: "0.11.1", version: "0.12.0", percent: null },
  });
  assert.match(avail, /status-update-callout/);
  assert.match(avail, /Nuova versione/);
  assert.match(avail, /v0\.12\.0/);
  assert.match(avail, /status-version is-available/);
  assert.match(avail, /Aggiorna · v0\.12\.0/);

  // Downloading -> Mock A tinted cell with progress, NO callout
  const dl = renderControl({
    updateState: { phase: "downloading", currentVersion: "0.11.1", version: "0.12.0", percent: 68 },
  });
  assert.doesNotMatch(dl, /status-update-callout/);
  assert.match(dl, /status-version is-downloading/);
  assert.match(dl, /--update-progress:68%/);
  assert.match(dl, /68%/);

  // Ready -> Mock A green cell, NO callout
  const ready = renderControl({
    updateState: { phase: "ready", currentVersion: "0.11.1", version: "0.12.0", percent: 100 },
  });
  assert.doesNotMatch(ready, /status-update-callout/);
  assert.match(ready, /status-version is-ready/);
  assert.match(ready, /Riavvia · v0\.12\.0/);

  // Post-update -> Mock B callout + green dot on version
  const post = renderControl({
    updateState: { phase: "idle", currentVersion: "0.11.1", version: null, percent: null },
    postUpdateNotice: { fromVersion: "0.11.0", dismissed: false },
  });
  assert.match(post, /status-update-callout/);
  assert.match(post, /Aggiornato a/);
  assert.match(post, /Vedi novità/);
  assert.match(post, /status-version is-post-update/);
});
