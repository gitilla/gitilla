import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildReleaseBody,
  extractReleaseNotes,
  parseChangelog,
  renderInlineMarkdown,
  renderRecentReleasesHtml,
} from "./changelog.mjs";
import {
  normalizeGitHubReleasePayload,
  updateHtmlWithRelease,
} from "./sync-website-release.mjs";

const SAMPLE_CHANGELOG = `# Changelog

## [Unreleased]

## [0.8.0] - 2026-12-25

### Added
- **New feature**: supports \`foo <script>alert(1)</script>\` and *emphasis*.

### Fixed
- Resolve edge case on Windows paths.

## [0.7.7] - 2026-12-18

### Fixed
- Sign the macOS app bundle with its bundle identifier.
`;

test("parseChangelog skips Unreleased and parses structured sections", () => {
  const releases = parseChangelog(SAMPLE_CHANGELOG);
  assert.equal(releases.length, 2);
  assert.equal(releases[0].version, "0.8.0");
  assert.equal(releases[0].tag, "v0.8.0");
  assert.equal(releases[0].date, "2026-12-25");
  assert.equal(releases[0].sections.length, 2);
  assert.equal(releases[0].sections[0].heading, "Added");
  assert.equal(releases[0].sections[1].heading, "Fixed");
});

test("renderInlineMarkdown escapes HTML before applying bold, italic, and code", () => {
  const html = renderInlineMarkdown("**Bold** and `<b>code</b>` with *italic* & <script>x</script>");
  assert.equal(
    html,
    "<strong>Bold</strong> and <code>&lt;b&gt;code&lt;/b&gt;</code> with <em>italic</em> &amp; &lt;script&gt;x&lt;/script&gt;",
  );
});

test("extractReleaseNotes and buildReleaseBody embed matching changelog entries and fall back cleanly", () => {
  const notes = extractReleaseNotes(SAMPLE_CHANGELOG, "v0.8.0");
  assert.ok(notes?.includes("### Added"));
  assert.equal(extractReleaseNotes(SAMPLE_CHANGELOG, "9.9.9"), null);

  const bodyFound = buildReleaseBody(SAMPLE_CHANGELOG, "0.8.0");
  assert.ok(bodyFound.includes("Resolve edge case on Windows paths."));
  assert.ok(bodyFound.includes("curl -fsSL https://raw.githubusercontent.com/gitilla/gitilla/main/install.sh | sh"));
  assert.ok(bodyFound.includes("Open Anyway"));

  const bodyMissing = buildReleaseBody(SAMPLE_CHANGELOG, "9.9.9");
  assert.ok(bodyMissing.includes("See [CHANGELOG.md]"));
});

test("updateHtmlWithRelease updates static version, localized asset sizes, missing asset fallback, and recent releases", () => {
  const enHtml = readFileSync("website/index.html", "utf8");
  const itHtml = readFileSync("website/it/index.html", "utf8");

  const payload = normalizeGitHubReleasePayload({
    tag_name: "v0.9.0",
    published_at: "2027-01-05T10:00:00Z",
    html_url: "https://github.com/gitilla/gitilla/releases/tag/v0.9.0",
    assets: [
      {
        name: "Gitilla_0.9.0_aarch64.dmg",
        browser_download_url: "https://github.com/gitilla/gitilla/releases/download/v0.9.0/Gitilla_0.9.0_aarch64.dmg",
        size: 5120000,
      },
      {
        name: "Gitilla_0.9.0_x64-setup.exe",
        browser_download_url: "https://github.com/gitilla/gitilla/releases/download/v0.9.0/Gitilla_0.9.0_x64-setup.exe",
        size: 4050000,
      },
    ],
  });

  const releases = parseChangelog(SAMPLE_CHANGELOG);
  const updatedEn = updateHtmlWithRelease(enHtml, payload, {
    locale: "en",
    recentReleasesHtml: renderRecentReleasesHtml(releases, { locale: "en", limit: 2 }),
  });
  const updatedIt = updateHtmlWithRelease(itHtml, payload, {
    locale: "it",
    recentReleasesHtml: renderRecentReleasesHtml(releases, { locale: "it", limit: 2 }),
  });

  assert.ok(updatedEn.includes(">v0.9.0<"));
  assert.ok(updatedEn.includes("Latest release: v0.9.0"));
  assert.ok(updatedEn.includes("Gitilla_0.9.0_aarch64.dmg"));
  assert.ok(updatedEn.includes(">5.1 MB<"));
  // Missing Intel macOS asset must point to the v0.9.0 release page, never stale v0.7.7 URL
  assert.ok(!updatedEn.includes("Gitilla_0.7.7_x64.dmg"));
  assert.ok(updatedEn.includes("View on GitHub Releases"));
  assert.ok(updatedEn.includes("Resolve edge case on Windows paths."));

  assert.ok(updatedIt.includes("Ultima release: v0.9.0"));
  assert.ok(updatedIt.includes(">5,1 MB<"));
  assert.ok(updatedIt.includes("Apri su GitHub Releases"));
  assert.ok(updatedIt.includes("Novità"));
});
