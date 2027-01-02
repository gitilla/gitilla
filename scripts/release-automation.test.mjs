import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  buildReleaseBody,
  compareSemver,
  extractReleaseNotes,
  filterPublishedReleases,
  isPrereleaseVersion,
  parseChangelog,
  renderInlineMarkdown,
  renderRecentReleasesHtml,
} from "./changelog.mjs";
import {
  buildUpdateInformation,
  expectedAppImageFilename,
  expectedZsyncFilename,
  parseDesktopEntry,
  parseZsyncHeader,
  readAppImageUpdateInfo,
  readElf64Section,
  sha1File,
  validateAppImageDesktopEntry,
  validateZsyncFile,
} from "./appimage-metadata.mjs";
import {
  CHECKSUM_FILENAME,
  COSIGN_BUNDLE_FILENAME,
  LATEST_JSON_FILENAME,
  buildLatestJson,
  generateChecksums,
  generateChecksumsFromPaths,
  mergeChecksums,
  normalizeReleaseAssetName,
  parseChecksums,
  sha256File,
  shouldIncludeInChecksums,
  validateLatestJson,
  verifyChecksums,
} from "./release-checksums.mjs";
import {
  normalizeGitHubReleasePayload,
  renderLegacyRedirectHtml,
  sanitizeGitHubUrl,
  syncWebsite,
  updateHtmlWithRelease,
  updateLlmsTxtWithRelease,
} from "./sync-website-release.mjs";

const SAMPLE_CHANGELOG = `# Changelog\r\n\r\n## [Unreleased]\r\n\r\n## [0.8.0] - 2026-12-25\r\n\r\n### Added\r\n- **New feature**: supports \`foo <script>alert(1)</script>\`, [docs](https://gitilla.github.io/gitilla/) and *emphasis*.\r\n  - Nested sub-bullet kept in raw release notes.\r\n\r\n### Fixed\r\n- Resolve edge case on Windows paths.\r\n\r\n\`\`\`md\r\n## [9.9.9] - 2099-01-01\r\n- Example heading inside a fenced code block.\r\n\`\`\`\r\n\r\n## [0.8.0-rc.1] - 2026-12-22\r\n\r\n### Added\r\n- Release candidate preview.\r\n\r\n## [0.7.8] - 2026-12-20\r\n\r\n### Changed\r\n\r\n## [0.7.7] - 2026-12-18\r\n\r\n### Fixed\r\n- Sign the macOS app bundle with its bundle identifier.\r\n`;

function makeFullAssets(version) {
  const base = `https://github.com/gitilla/gitilla/releases/download/v${version}`;
  return [
    {
      name: `Gitilla_${version}_aarch64.dmg`,
      browser_download_url: `${base}/Gitilla_${version}_aarch64.dmg`,
      size: 5120000,
    },
    {
      name: `Gitilla_${version}_x64.dmg`,
      browser_download_url: `${base}/Gitilla_${version}_x64.dmg`,
      size: 5510000,
    },
    {
      name: `Gitilla_${version}_x64-setup.exe`,
      browser_download_url: `${base}/Gitilla_${version}_x64-setup.exe`,
      size: 4050000,
    },
    {
      name: `Gitilla_${version}_x64_en-US.msi`,
      browser_download_url: `${base}/Gitilla_${version}_x64_en-US.msi`,
      size: 5410000,
    },
    {
      name: `Gitilla_${version}_amd64.deb`,
      browser_download_url: `${base}/Gitilla_${version}_amd64.deb`,
      size: 6120000,
    },
    {
      name: `Gitilla-${version}-1.x86_64.rpm`,
      browser_download_url: `${base}/Gitilla-${version}-1.x86_64.rpm`,
      size: 6150000,
    },
    {
      name: `Gitilla_${version}_amd64.AppImage`,
      browser_download_url: `${base}/Gitilla_${version}_amd64.AppImage`,
      size: 84500000,
    },
  ];
}

test("parseChangelog handles CRLF, skips Unreleased, ignores fenced headings, and parses prereleases", () => {
  const releases = parseChangelog(SAMPLE_CHANGELOG);
  assert.deepEqual(
    releases.map((r) => r.version),
    ["0.8.0", "0.8.0-rc.1", "0.7.8", "0.7.7"],
  );
  assert.equal(releases[0].date, "2026-12-25");
  assert.ok(releases[0].rawBody.includes("Nested sub-bullet kept in raw release notes."));
  // Top-level bullets only in card sections
  assert.equal(releases[0].sections[0].items.length, 1);
  // Heading-only release (0.7.8) has 0 populated sections and is skipped by card renderer
  assert.equal(releases[2].sections.length, 0);
  const cardsHtml = renderRecentReleasesHtml(releases, { locale: "en", limit: 4 });
  assert.ok(!cardsHtml.includes(">v0.7.8<"));
});

test("compareSemver, isPrereleaseVersion, and filterPublishedReleases exclude unpublished entries", () => {
  assert.equal(compareSemver("0.8.0-rc.1", "0.8.0"), -1);
  assert.equal(compareSemver("0.8.0", "0.8.0-rc.1"), 1);
  assert.equal(compareSemver("0.7.7", "0.7.7"), 0);
  assert.equal(isPrereleaseVersion("0.8.0-rc.1"), true);
  assert.equal(isPrereleaseVersion("0.8.0"), false);

  const releases = parseChangelog(SAMPLE_CHANGELOG);
  const publishedAt077 = filterPublishedReleases(releases, "0.7.7");
  assert.deepEqual(
    publishedAt077.map((r) => r.version),
    ["0.7.7"],
  );

  const publishedAtRc = filterPublishedReleases(releases, "0.8.0-rc.1");
  assert.deepEqual(
    publishedAtRc.map((r) => r.version),
    ["0.8.0-rc.1", "0.7.8", "0.7.7"],
  );
});

test("renderInlineMarkdown escapes HTML and renders safe HTTPS links, code, bold, and italic", () => {
  const html = renderInlineMarkdown(
    "**Bold** and `<b>code</b>` with [site](https://gitilla.github.io/gitilla/) and [bad](javascript:alert(1)) & *italic* <script>x</script>",
  );
  assert.ok(html.includes("<strong>Bold</strong>"));
  assert.ok(html.includes("<code>&lt;b&gt;code&lt;/b&gt;</code>"));
  assert.ok(html.includes('<a href="https://gitilla.github.io/gitilla/" rel="noopener">site</a>'));
  assert.ok(!html.includes('javascript:alert(1)"'));
  assert.ok(html.includes("<em>italic</em>"));
  assert.ok(html.includes("&lt;script&gt;x&lt;/script&gt;"));
});

test("extractReleaseNotes and buildReleaseBody embed matching changelog entries and fall back cleanly", () => {
  const notes = extractReleaseNotes(SAMPLE_CHANGELOG, "v0.8.0");
  assert.ok(notes?.includes("### Added"));
  assert.equal(extractReleaseNotes(SAMPLE_CHANGELOG, "9.9.9"), null);

  const bodyFound = buildReleaseBody(SAMPLE_CHANGELOG, "0.8.0");
  assert.ok(bodyFound.includes("Resolve edge case on Windows paths."));
  assert.ok(bodyFound.includes("Nested sub-bullet kept in raw release notes."));
  assert.ok(bodyFound.includes("SHA256SUMS.txt"));
  assert.ok(bodyFound.includes("SHA256SUMS.txt.sigstore.json"));
  assert.ok(bodyFound.includes("gh attestation verify"));
  assert.ok(bodyFound.includes("--signer-workflow gitilla/gitilla/.github/workflows/release.yml"));
  assert.ok(bodyFound.includes("--ignore-missing -c SHA256SUMS.txt"));
  assert.ok(bodyFound.includes("release.yml@refs/tags/v0.8.0"));
  assert.ok(bodyFound.indexOf("cosign verify-blob") < bodyFound.indexOf("shasum -a 256"));
  assert.ok(bodyFound.includes("Open Anyway"));

  const bodyMissing = buildReleaseBody(SAMPLE_CHANGELOG, "9.9.9");
  assert.ok(bodyMissing.includes("See [CHANGELOG.md]"));
});

test("updateHtmlWithRelease resists $& / $1 / HTML metacharacters and rejects non-GitHub URLs", () => {
  const enHtml = readFileSync("website/index.html", "utf8");
  const tricky = normalizeGitHubReleasePayload({
    tag_name: "v1.0.0-$&-$1-<img src=x>",
    html_url: "javascript:alert(1)",
    assets: [],
  });
  assert.equal(
    sanitizeGitHubUrl("https://evil.example/a.dmg"),
    "https://github.com/gitilla/gitilla/releases/latest",
  );

  const once = updateHtmlWithRelease(enHtml, tricky, { locale: "en", recentReleasesHtml: "" });
  const twice = updateHtmlWithRelease(once, tricky, { locale: "en", recentReleasesHtml: "" });
  assert.equal(once, twice);
  assert.ok(!once.includes("<img src=x>"));
  assert.ok(!once.includes("javascript:alert(1)"));
  assert.ok(once.includes("v1.0.0-$&amp;-$1-&lt;img src=x&gt;"));
  // Intentionally empty recentReleasesHtml clears stale cards
  assert.ok(!once.includes('class="release-card"'));
});

test("updateHtmlWithRelease updates all 7 installers, localized labels/sizes, and is byte-identical across repeated syncs", () => {
  const enHtml = readFileSync("website/index.html", "utf8");
  const itHtml = readFileSync("website/it/index.html", "utf8");
  const payload = normalizeGitHubReleasePayload({
    tag_name: "v0.9.0",
    published_at: "2027-01-05T10:00:00Z",
    html_url: "https://github.com/gitilla/gitilla/releases/tag/v0.9.0",
    assets: makeFullAssets("0.9.0"),
  });
  assert.equal(payload.matched, 7);

  const releases = filterPublishedReleases(parseChangelog(SAMPLE_CHANGELOG), "0.9.0");
  const enCards = renderRecentReleasesHtml(releases, { locale: "en", limit: 4 });
  const itCards = renderRecentReleasesHtml(releases, { locale: "it", limit: 4 });

  const en1 = updateHtmlWithRelease(enHtml, payload, { locale: "en", recentReleasesHtml: enCards });
  const en2 = updateHtmlWithRelease(en1, payload, { locale: "en", recentReleasesHtml: enCards });
  assert.equal(en1, en2);
  // Everything outside the changelog history section should reference v0.9.0, with zero stale v0.7.7 strings
  assert.ok(!en1.split('id="changelog"')[0].includes("0.7.7"));
  assert.ok(en1.includes("Gitilla_0.9.0_aarch64.dmg"));
  assert.ok(en1.includes("Gitilla_0.9.0_x64.dmg"));
  assert.ok(en1.includes("Gitilla_0.9.0_x64-setup.exe"));
  assert.ok(en1.includes("Gitilla_0.9.0_x64_en-US.msi"));
  assert.ok(en1.includes("Gitilla_0.9.0_amd64.deb"));
  assert.ok(en1.includes("Gitilla-0.9.0-1.x86_64.rpm"));
  assert.ok(en1.includes("Gitilla_0.9.0_amd64.AppImage"));
  assert.ok(en1.includes(">84.5 MB<"));

  const it1 = updateHtmlWithRelease(itHtml, payload, { locale: "it", recentReleasesHtml: itCards });
  const it2 = updateHtmlWithRelease(it1, payload, { locale: "it", recentReleasesHtml: itCards });
  assert.equal(it1, it2);
  assert.ok(it1.includes(">84,5 MB<"));
  assert.ok(it1.includes('<span lang="en">'));
});

test("updateHtmlWithRelease throws on missing or reversed recent-release markers", () => {
  const payload = normalizeGitHubReleasePayload({
    tag_name: "v0.9.0",
    html_url: "https://github.com/gitilla/gitilla/releases/tag/v0.9.0",
    assets: [],
  });
  assert.throws(() =>
    updateHtmlWithRelease("<div>no markers</div>", payload, {
      locale: "en",
      recentReleasesHtml: "",
    }),
  );
  assert.throws(() =>
    updateHtmlWithRelease(
      "<!-- AUTO:RECENT_RELEASES:END --><!-- AUTO:RECENT_RELEASES:START -->",
      payload,
      { locale: "en", recentReleasesHtml: "" },
    ),
  );
});

test("syncWebsite handles 0, 1, and 7 assets, filters unpublished changelog entries, and rewrites custom base URLs", () => {
  const tmp = mkdtempSync(join(tmpdir(), "gitilla-sync-test-"));
  try {
    cpSync("website", join(tmp, "website"), { recursive: true });
    writeFileSync(join(tmp, "CHANGELOG.md"), SAMPLE_CHANGELOG, "utf8");

    // 1. Zero matching assets keeps existing v0.7.7 fallback and filters out unpublished 0.8.0 from cards
    const r0 = syncWebsite({
      rootDir: tmp,
      releasePayload: {
        tag_name: "v0.9.0",
        html_url: "https://github.com/gitilla/gitilla/releases/tag/v0.9.0",
        assets: [],
      },
    });
    assert.equal(r0.release.tag, "v0.7.7");
    const htmlAfter0 = readFileSync(join(tmp, "website", "index.html"), "utf8");
    assert.ok(!htmlAfter0.includes(">v0.8.0<"));
    assert.ok(htmlAfter0.includes(">v0.7.7<"));

    // 2. One matching asset updates fallback, directs the other 6 to release page, and rewrites custom base URL
    const r1 = syncWebsite({
      rootDir: tmp,
      releasePayload: {
        tag_name: "v0.8.0",
        html_url: "https://github.com/gitilla/gitilla/releases/tag/v0.8.0",
        assets: [makeFullAssets("0.8.0")[0]],
      },
      baseUrl: "https://gitilla.app/",
    });
    assert.equal(r1.release.matched, 1);
    assert.equal(r1.release.missingKeys.length, 6);
    const enCustom = readFileSync(join(tmp, "website", "index.html"), "utf8");
    const itCustom = readFileSync(join(tmp, "website", "it", "index.html"), "utf8");
    const robots = readFileSync(join(tmp, "website", "robots.txt"), "utf8");
    const sitemap = readFileSync(join(tmp, "website", "sitemap.xml"), "utf8");
    assert.ok(enCustom.includes('href="https://gitilla.app/"'));
    assert.ok(itCustom.includes('href="https://gitilla.app/it/"'));
    assert.ok(robots.includes("https://gitilla.app/sitemap.xml"));
    assert.ok(sitemap.includes("https://gitilla.app/it/"));
    assert.ok(enCustom.includes("View on GitHub Releases"));
    assert.ok(enCustom.includes(">v0.8.0<"));

    // 3. Full 7 assets marks every card as available
    const r7 = syncWebsite({
      rootDir: tmp,
      releasePayload: {
        tag_name: "v0.8.0",
        published_at: "2027-02-01T12:00:00Z",
        html_url: "https://github.com/gitilla/gitilla/releases/tag/v0.8.0",
        assets: makeFullAssets("0.8.0"),
      },
    });
    assert.equal(r7.release.matched, 7);
    assert.equal(r7.release.missingKeys.length, 0);
    assert.equal(r7.legacyRedirectsEmitted, 0);
    const enFull = readFileSync(join(tmp, "website", "index.html"), "utf8");
    assert.ok(!enFull.includes("View on GitHub Releases"));
    assert.ok(enFull.includes('"softwareVersion": "0.8.0"'));
    assert.ok(enFull.includes('"dateModified": "2027-02-01"'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("syncWebsite deploys cleanly to org root https://gitilla.github.io with legacy /gitilla/ redirects", () => {
  const tmp = mkdtempSync(join(tmpdir(), "gitilla-root-sync-test-"));
  try {
    cpSync("website", join(tmp, "website"), { recursive: true });
    writeFileSync(join(tmp, "CHANGELOG.md"), SAMPLE_CHANGELOG, "utf8");

    const result = syncWebsite({
      rootDir: tmp,
      releasePayload: {
        tag_name: "v0.8.0",
        published_at: "2027-02-01T12:00:00Z",
        html_url: "https://github.com/gitilla/gitilla/releases/tag/v0.8.0",
        assets: makeFullAssets("0.8.0"),
      },
      baseUrl: "https://gitilla.github.io/",
      emitLegacyRedirects: true,
    });

    assert.equal(result.release.matched, 7);
    assert.equal(result.legacyRedirectsEmitted, 4);

    const enFull = readFileSync(join(tmp, "website", "index.html"), "utf8");
    const compareEn = readFileSync(join(tmp, "website", "compare", "index.html"), "utf8");
    const compareIt = readFileSync(join(tmp, "website", "it", "compare", "index.html"), "utf8");
    const llms = readFileSync(join(tmp, "website", "llms.txt"), "utf8");
    const robots = readFileSync(join(tmp, "website", "robots.txt"), "utf8");
    const sitemapRoot = readFileSync(join(tmp, "website", "sitemap.xml"), "utf8");
    const legacyEn = readFileSync(join(tmp, "website", "gitilla", "index.html"), "utf8");
    const legacyIt = readFileSync(join(tmp, "website", "gitilla", "it", "index.html"), "utf8");
    const legacyCompare = readFileSync(
      join(tmp, "website", "gitilla", "compare", "index.html"),
      "utf8",
    );

    assert.ok(enFull.includes('<link rel="canonical" href="https://gitilla.github.io/" />'));
    assert.ok(!enFull.includes("https://gitilla.github.io/gitilla"));
    assert.ok(enFull.includes('"softwareVersion": "0.8.0"'));
    assert.ok(enFull.includes('"dateModified": "2027-02-01"'));
    assert.ok(
      compareEn.includes('<link rel="canonical" href="https://gitilla.github.io/compare/" />'),
    );
    assert.ok(compareEn.includes(">v0.8.0<"));
    assert.ok(
      compareIt.includes('<link rel="canonical" href="https://gitilla.github.io/it/compare/" />'),
    );
    assert.ok(llms.includes("v0.8.0 (2027-02-01)"));
    assert.ok(llms.includes("Gitilla_0.8.0_aarch64.dmg"));
    assert.ok(llms.includes("https://gitilla.github.io/compare/"));
    assert.ok(!llms.includes("https://gitilla.github.io/gitilla"));
    assert.ok(robots.includes("Sitemap: https://gitilla.github.io/sitemap.xml"));
    assert.ok(sitemapRoot.includes("<lastmod>2027-02-01</lastmod>"));
    assert.ok(sitemapRoot.includes("<loc>https://gitilla.github.io/compare/</loc>"));
    assert.ok(legacyEn.includes('<meta name="robots" content="noindex, follow" />'));
    assert.ok(legacyEn.includes('<link rel="canonical" href="https://gitilla.github.io/" />'));
    assert.ok(legacyEn.includes("window.location.search + window.location.hash"));
    assert.ok(legacyIt.includes('<link rel="canonical" href="https://gitilla.github.io/it/" />'));
    assert.ok(
      legacyCompare.includes('<link rel="canonical" href="https://gitilla.github.io/compare/" />'),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("website HTML pages contain valid JSON-LD and no duplicate hero-showcase-panel IDs", () => {
  for (const path of [
    "website/index.html",
    "website/it/index.html",
    "website/compare/index.html",
    "website/it/compare/index.html",
  ]) {
    const html = readFileSync(path, "utf8");
    const heroPanelMatches = html.match(/id="hero-showcase-panel"/g) ?? [];
    assert.ok(heroPanelMatches.length <= 1, `${path} has duplicate id="hero-showcase-panel"`);

    const ldMatches = [
      ...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    ];
    assert.equal(ldMatches.length, 1, `${path} should include one JSON-LD block`);
    const parsed = JSON.parse(ldMatches[0][1]);
    assert.equal(parsed["@context"], "https://schema.org");
    assert.ok(Array.isArray(parsed["@graph"]) && parsed["@graph"].length >= 2);
  }
});

test("updateLlmsTxtWithRelease and renderLegacyRedirectHtml are idempotent and escape safely", () => {
  const llms = readFileSync("website/llms.txt", "utf8");
  const payload = normalizeGitHubReleasePayload({
    tag_name: "v0.9.1",
    published_at: "2027-03-10T09:00:00Z",
    html_url: "https://github.com/gitilla/gitilla/releases/tag/v0.9.1",
    assets: makeFullAssets("0.9.1"),
  });
  const once = updateLlmsTxtWithRelease(llms, payload);
  const twice = updateLlmsTxtWithRelease(once, payload);
  assert.equal(once, twice);
  assert.ok(once.includes("v0.9.1 (2027-03-10)"));
  assert.ok(once.includes("Gitilla_0.9.1_amd64.AppImage (84.5 MB)"));

  const redirect = renderLegacyRedirectHtml({
    targetUrl: "https://gitilla.github.io/",
    lang: "en",
  });
  assert.ok(redirect.includes('http-equiv="refresh" content="0; url=https://gitilla.github.io/"'));
});

test("shouldIncludeInChecksums keeps release artifacts and excludes checksum/attestation manifests", () => {
  assert.equal(shouldIncludeInChecksums("Gitilla_0.9.0_aarch64.dmg"), true);
  assert.equal(shouldIncludeInChecksums("Gitilla_aarch64.app.tar.gz"), true);
  assert.equal(shouldIncludeInChecksums("Gitilla_aarch64.app.tar.gz.sig"), true);
  assert.equal(shouldIncludeInChecksums("Gitilla_0.9.0_amd64.AppImage"), true);
  assert.equal(shouldIncludeInChecksums("latest.json"), true);

  assert.equal(shouldIncludeInChecksums(CHECKSUM_FILENAME), false);
  assert.equal(shouldIncludeInChecksums(COSIGN_BUNDLE_FILENAME), false);
  assert.equal(shouldIncludeInChecksums("SHA256SUMS.txt.sig"), false);
  assert.equal(shouldIncludeInChecksums("SHA256SUMS.txt.pem"), false);
  assert.equal(shouldIncludeInChecksums("provenance.intoto.jsonl"), false);
  assert.equal(shouldIncludeInChecksums("artifact.sigstore.json"), false);
  assert.equal(shouldIncludeInChecksums(".DS_Store"), false);
  assert.equal(shouldIncludeInChecksums("../escape.dmg"), false);
  assert.equal(shouldIncludeInChecksums("dir/nested.dmg"), false);
  assert.equal(shouldIncludeInChecksums("evil:stream.dmg"), false);
  assert.equal(shouldIncludeInChecksums("ansi\x1b[31m.dmg"), false);
  assert.equal(shouldIncludeInChecksums(" leading-space.dmg"), false);
});

test("generateChecksums, parseChecksums, and verifyChecksums detect valid, missing, tampered, symlink, directory, and 0-byte files", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "gitilla-checksums-test-"));
  try {
    writeFileSync(join(tmp, "Gitilla_0.10.0_x64.dmg"), "dmg-x64-bytes", "utf8");
    writeFileSync(join(tmp, "Gitilla_0.10.0_aarch64.dmg"), "dmg-arm64-bytes", "utf8");
    writeFileSync(join(tmp, "latest.json"), '{"version":"0.10.0"}', "utf8");
    // Pre-existing manifest/bundle files must be ignored so re-runs are idempotent
    writeFileSync(join(tmp, CHECKSUM_FILENAME), "stale", "utf8");
    writeFileSync(join(tmp, COSIGN_BUNDLE_FILENAME), "{}", "utf8");

    const { content, entries } = await generateChecksums(tmp);
    assert.deepEqual(
      entries.map((e) => e.filename),
      ["Gitilla_0.10.0_aarch64.dmg", "Gitilla_0.10.0_x64.dmg", "latest.json"],
    );
    assert.ok(content.endsWith("\n"));
    for (const entry of entries) {
      assert.match(entry.sha256, /^[0-9a-f]{64}$/);
      assert.ok(content.includes(`${entry.sha256}  ${entry.filename}\n`));
    }

    const sumsPath = join(tmp, CHECKSUM_FILENAME);
    writeFileSync(sumsPath, content, "utf8");

    const parsed = parseChecksums(content);
    assert.equal(parsed.size, 3);
    assert.equal(parsed.get("latest.json"), await sha256File(join(tmp, "latest.json")));

    const valid = await verifyChecksums(tmp, sumsPath);
    assert.equal(valid.ok, true);
    assert.equal(valid.verified.length, 3);
    assert.deepEqual(valid.missing, []);
    assert.deepEqual(valid.mismatched, []);
    assert.deepEqual(valid.invalid, []);

    // Tamper with one file
    writeFileSync(join(tmp, "latest.json"), '{"version":"0.10.0","tampered":true}', "utf8");
    const tampered = await verifyChecksums(tmp, sumsPath);
    assert.equal(tampered.ok, false);
    assert.equal(tampered.mismatched.length, 1);
    assert.equal(tampered.mismatched[0].filename, "latest.json");

    // Replace entry with a directory (must report invalid, never throw EISDIR)
    rmSync(join(tmp, "latest.json"));
    mkdirSync(join(tmp, "latest.json"));
    const dirCheck = await verifyChecksums(tmp, sumsPath);
    assert.equal(dirCheck.ok, false);
    assert.equal(dirCheck.invalid.length, 1);
    assert.equal(dirCheck.invalid[0].filename, "latest.json");
    rmSync(join(tmp, "latest.json"), { recursive: true });

    // Replace entry with a symlink (must reject symlinks even if target matches digest)
    if (process.platform !== "win32") {
      const outside = join(tmp, "outside-target.json");
      writeFileSync(outside, '{"version":"0.10.0"}', "utf8");
      symlinkSync(outside, join(tmp, "latest.json"));
      const symCheck = await verifyChecksums(tmp, sumsPath);
      assert.equal(symCheck.ok, false);
      assert.equal(symCheck.invalid.length, 1);
      assert.equal(symCheck.invalid[0].reason, "symlink");
      rmSync(join(tmp, "latest.json"));
      rmSync(outside);
    }

    // Missing file: strict fails, ignore-missing passes
    const missingStrict = await verifyChecksums(tmp, sumsPath, { requireAllPresent: true });
    assert.equal(missingStrict.ok, false);
    assert.deepEqual(missingStrict.missing, ["latest.json"]);

    const missingIgnored = await verifyChecksums(tmp, sumsPath, { requireAllPresent: false });
    assert.equal(missingIgnored.ok, true);
    assert.equal(missingIgnored.verified.length, 2);

    // Reject 0-byte release assets by default
    const emptyDir = join(tmp, "empty-asset-dir");
    mkdirSync(emptyDir);
    writeFileSync(join(emptyDir, "Gitilla_0.10.0_x64.dmg"), "", "utf8");
    await assert.rejects(() => generateChecksums(emptyDir), /0-byte/);

    // Reject malformed and duplicate entries
    assert.throws(() => parseChecksums("not-a-valid-line\n"));
    assert.throws(() => parseChecksums(`${entries[0].sha256}  ../evil.dmg\n`));
    assert.throws(() =>
      parseChecksums(`${entries[0].sha256}  a.dmg\n${entries[0].sha256}  a.dmg\n`),
    );
    assert.throws(() => parseChecksums("\n\n"));

    // CLI generate + verify round-trip + strict CLI error handling
    const cliOut = join(tmp, "out", CHECKSUM_FILENAME);
    const gen = spawnSync(
      process.execPath,
      ["scripts/release-checksums.mjs", "generate", tmp, "--output", cliOut],
      { encoding: "utf8" },
    );
    assert.equal(gen.status, 0, gen.stderr);
    const ver = spawnSync(
      process.execPath,
      ["scripts/release-checksums.mjs", "verify", tmp, "--checksums", cliOut],
      { encoding: "utf8" },
    );
    assert.equal(ver.status, 0, ver.stderr);

    const badCliMissingVal = spawnSync(
      process.execPath,
      ["scripts/release-checksums.mjs", "generate", tmp, "--output"],
      { encoding: "utf8" },
    );
    assert.notEqual(badCliMissingVal.status, 0);
    assert.ok(badCliMissingVal.stderr.includes("Missing value for --output"));

    const badCliFlagAsVal = spawnSync(
      process.execPath,
      ["scripts/release-checksums.mjs", "generate", tmp, "--output", "--allow-empty"],
      { encoding: "utf8" },
    );
    assert.notEqual(badCliFlagAsVal.status, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("normalizeReleaseAssetName, generateChecksumsFromPaths, mergeChecksums, and validateLatestJson enforce provenance invariants", async () => {
  assert.equal(
    normalizeReleaseAssetName(
      "/tmp/bundle/macos/Gitilla.app.tar.gz",
      "aarch64-apple-darwin",
      "v0.10.0",
    ),
    "Gitilla_0.10.0_aarch64.app.tar.gz",
  );
  assert.equal(
    normalizeReleaseAssetName(
      "/tmp/bundle/macos/Gitilla.app.tar.gz.sig",
      "x86_64-apple-darwin",
      "0.10.0",
    ),
    "Gitilla_0.10.0_x64.app.tar.gz.sig",
  );
  assert.equal(
    normalizeReleaseAssetName(
      "/tmp/bundle/macos/Gitilla.app.tar.gz",
      "aarch64-apple-darwin",
      "v0.10.0-rc.1",
    ),
    "Gitilla_0.10.0-rc.1_aarch64.app.tar.gz",
  );
  assert.equal(
    normalizeReleaseAssetName(
      "/tmp/bundle/macos/Gitilla_0.10.0_aarch64.app.tar.gz",
      "aarch64-apple-darwin",
      "v0.10.0",
    ),
    "Gitilla_0.10.0_aarch64.app.tar.gz",
  );
  assert.throws(
    () => normalizeReleaseAssetName("/tmp/bundle/macos/Gitilla.app.tar.gz", "aarch64-apple-darwin"),
    /Cannot determine macOS updater version/,
  );
  assert.equal(
    normalizeReleaseAssetName(
      "/tmp/bundle/dmg/Gitilla_0.10.0_aarch64.dmg",
      "aarch64-apple-darwin",
      "v0.10.0",
    ),
    "Gitilla_0.10.0_aarch64.dmg",
  );

  const tmp = mkdtempSync(join(tmpdir(), "gitilla-from-paths-test-"));
  try {
    const macArmAppDir = join(tmp, "arm", "Gitilla.app");
    const macArmTar = join(tmp, "arm", "Gitilla.app.tar.gz");
    const macArmSig = join(tmp, "arm", "Gitilla.app.tar.gz.sig");
    const macX64Tar = join(tmp, "x64", "Gitilla.app.tar.gz");
    const macX64Sig = join(tmp, "x64", "Gitilla.app.tar.gz.sig");
    const winMsi = join(tmp, "win", "Gitilla_0.10.0_x64_en-US.msi");
    const winSig = join(tmp, "win", "Gitilla_0.10.0_x64_en-US.msi.sig");
    const linuxApp = join(tmp, "linux", "Gitilla_0.10.0_amd64.AppImage");
    const linuxSig = join(tmp, "linux", "Gitilla_0.10.0_amd64.AppImage.sig");
    mkdirSync(macArmAppDir, { recursive: true });
    mkdirSync(join(tmp, "x64"), { recursive: true });
    mkdirSync(join(tmp, "win"), { recursive: true });
    mkdirSync(join(tmp, "linux"), { recursive: true });
    writeFileSync(macArmTar, "mac-arm-bytes", "utf8");
    writeFileSync(macArmSig, "sig-arm\n", "utf8");
    writeFileSync(macX64Tar, "mac-x64-bytes", "utf8");
    writeFileSync(macX64Sig, "sig-x64\n", "utf8");
    writeFileSync(winMsi, "win-msi-bytes", "utf8");
    writeFileSync(winSig, "sig-win\n", "utf8");
    writeFileSync(linuxApp, "linux-appimage-bytes", "utf8");
    writeFileSync(linuxSig, "sig-linux\n", "utf8");

    // macOS .app bundle directory emitted by tauri-action must be skipped cleanly
    const armManifest = await generateChecksumsFromPaths([macArmAppDir, macArmTar, macArmSig], {
      target: "aarch64-apple-darwin",
      version: "v0.10.0",
    });
    assert.deepEqual(
      armManifest.entries.map((e) => e.filename),
      ["Gitilla_0.10.0_aarch64.app.tar.gz", "Gitilla_0.10.0_aarch64.app.tar.gz.sig"],
    );

    // Non-.app directories must still be rejected
    const bogusDir = join(tmp, "arm", "Gitilla_0.10.0_aarch64.dmg");
    mkdirSync(bogusDir);
    await assert.rejects(
      () =>
        generateChecksumsFromPaths([bogusDir], {
          target: "aarch64-apple-darwin",
          version: "v0.10.0",
        }),
      /not a regular file/,
    );

    // CLI --paths-env works cleanly without command-line JSON quoting
    const envOut = join(tmp, "env-out.txt");
    const envCli = spawnSync(
      process.execPath,
      [
        "scripts/release-checksums.mjs",
        "from-paths",
        "--paths-env",
        "TEST_PATHS",
        "--target",
        "aarch64-apple-darwin",
        "--version",
        "v0.10.0",
        "--output",
        envOut,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, TEST_PATHS: JSON.stringify([macArmAppDir, macArmTar, macArmSig]) },
      },
    );
    assert.equal(envCli.status, 0, envCli.stderr);
    assert.equal(readFileSync(envOut, "utf8"), armManifest.content);

    // CLI --paths-env + --extra-path includes external release artifacts such as .AppImage.zsync
    const linuxZsync = join(tmp, "linux", "Gitilla_0.10.0_amd64.AppImage.zsync");
    writeFileSync(linuxZsync, "zsync: 0.6.2\n\npayload", "utf8");
    const extraOut = join(tmp, "linux-extra.txt");
    const extraCli = spawnSync(
      process.execPath,
      [
        "scripts/release-checksums.mjs",
        "from-paths",
        "--paths-env",
        "TEST_LINUX_PATHS",
        "--extra-path",
        linuxZsync,
        "--target",
        "x86_64-unknown-linux-gnu",
        "--version",
        "v0.10.0",
        "--output",
        extraOut,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, TEST_LINUX_PATHS: JSON.stringify([linuxApp, linuxSig]) },
      },
    );
    assert.equal(extraCli.status, 0, extraCli.stderr);
    const extraParsed = parseChecksums(readFileSync(extraOut, "utf8"));
    assert.deepEqual(
      [...extraParsed.keys()],
      [
        "Gitilla_0.10.0_amd64.AppImage",
        "Gitilla_0.10.0_amd64.AppImage.sig",
        "Gitilla_0.10.0_amd64.AppImage.zsync",
      ],
    );

    const x64Manifest = await generateChecksumsFromPaths([macX64Tar, macX64Sig], {
      target: "x86_64-apple-darwin",
      version: "v0.10.0",
    });
    const winManifest = await generateChecksumsFromPaths([winMsi, winSig], {
      target: "x86_64-pc-windows-msvc",
      version: "v0.10.0",
    });
    const appImageManifest = await generateChecksumsFromPaths([linuxApp, linuxSig, linuxZsync], {
      target: "x86_64-unknown-linux-gnu",
      version: "v0.10.0",
    });
    const deb = "Gitilla_0.10.0_amd64.deb";
    const rpm = "Gitilla-0.10.0-1.x86_64.rpm";
    const nativePaths = [deb, rpm].flatMap((name) => {
      const file = join(tmp, "linux", name);
      writeFileSync(file, "native-package");
      writeFileSync(`${file}.sig`, `sig-${name}\n`);
      return [file, `${file}.sig`];
    });
    const nativeManifest = await generateChecksumsFromPaths(nativePaths, {
      target: "x86_64-unknown-linux-gnu",
      version: "v0.10.0",
    });

    const merged = mergeChecksums([
      armManifest.content,
      x64Manifest.content,
      winManifest.content,
      nativeManifest.content,
      appImageManifest.content,
    ]);
    assert.equal(merged.size, 13);
    assert.ok(merged.has("Gitilla_0.10.0_amd64.AppImage.zsync"));

    // Reject conflicting duplicate across targets
    assert.throws(
      () => mergeChecksums([armManifest.content, armManifest.content]),
      /Duplicate artifact/,
    );

    // Stage verified .sig files in an assets dir to test full signature cross-verification
    const verifiedAssetsDir = join(tmp, "verified-assets");
    mkdirSync(verifiedAssetsDir);
    writeFileSync(
      join(verifiedAssetsDir, "Gitilla_0.10.0_aarch64.app.tar.gz.sig"),
      "sig-arm\n",
      "utf8",
    );
    writeFileSync(
      join(verifiedAssetsDir, "Gitilla_0.10.0_x64.app.tar.gz.sig"),
      "sig-x64\n",
      "utf8",
    );
    writeFileSync(join(verifiedAssetsDir, "Gitilla_0.10.0_x64_en-US.msi.sig"), "sig-win\n", "utf8");
    writeFileSync(
      join(verifiedAssetsDir, "Gitilla_0.10.0_amd64.AppImage.sig"),
      "sig-linux\n",
      "utf8",
    );
    for (const name of [deb, rpm]) {
      writeFileSync(join(verifiedAssetsDir, `${name}.sig`), `sig-${name}\n`);
    }

    const requiredPlatforms = ["darwin-aarch64", "darwin-x86_64", "windows-x86_64", "linux-x86_64"];
    const base = "https://github.com/gitilla/gitilla/releases/download/v0.10.0";

    // buildLatestJson produces canonical GitHub download URLs for all platforms and validates them
    const builtLatest = buildLatestJson({
      owner: "gitilla",
      repo: "gitilla",
      tag: "v0.10.0",
      expectedAssets: new Set(merged.keys()),
      assetsDir: verifiedAssetsDir,
      pubDate: "2026-12-23T15:00:00.000Z",
    });
    const builtLatestParsed = JSON.parse(builtLatest);
    assert.equal(builtLatestParsed.version, "0.10.0");
    assert.equal(builtLatestParsed.pub_date, "2026-12-23T15:00:00.000Z");
    assert.equal(
      builtLatestParsed.platforms["darwin-aarch64"].url,
      `${base}/Gitilla_0.10.0_aarch64.app.tar.gz`,
    );
    assert.equal(
      builtLatestParsed.platforms["darwin-aarch64-app"].url,
      `${base}/Gitilla_0.10.0_aarch64.app.tar.gz`,
    );
    assert.equal(
      builtLatestParsed.platforms["darwin-x86_64"].url,
      `${base}/Gitilla_0.10.0_x64.app.tar.gz`,
    );
    assert.equal(
      builtLatestParsed.platforms["darwin-x86_64-app"].url,
      `${base}/Gitilla_0.10.0_x64.app.tar.gz`,
    );
    assert.equal(
      builtLatestParsed.platforms["windows-x86_64"].url,
      `${base}/Gitilla_0.10.0_x64_en-US.msi`,
    );
    assert.equal(
      builtLatestParsed.platforms["windows-x86_64-msi"].url,
      `${base}/Gitilla_0.10.0_x64_en-US.msi`,
    );
    assert.equal(
      builtLatestParsed.platforms["linux-x86_64"].url,
      `${base}/Gitilla_0.10.0_amd64.AppImage`,
    );
    assert.equal(
      builtLatestParsed.platforms["linux-x86_64-appimage"].url,
      `${base}/Gitilla_0.10.0_amd64.AppImage`,
    );
    assert.equal(builtLatestParsed.platforms["linux-x86_64-deb"].url, `${base}/${deb}`);
    assert.equal(builtLatestParsed.platforms["linux-x86_64-rpm"].url, `${base}/${rpm}`);
    assert.equal(LATEST_JSON_FILENAME, "latest.json");

    const validLatest = JSON.stringify({
      version: "0.10.0",
      platforms: {
        "darwin-aarch64": {
          signature: "sig-arm",
          url: `${base}/Gitilla_0.10.0_aarch64.app.tar.gz`,
        },
        "darwin-x86_64": { signature: "sig-x64", url: `${base}/Gitilla_0.10.0_x64.app.tar.gz` },
        "windows-x86_64": { signature: "sig-win", url: `${base}/Gitilla_0.10.0_x64_en-US.msi` },
        "linux-x86_64": { signature: "sig-linux", url: `${base}/Gitilla_0.10.0_amd64.AppImage` },
      },
    });
    validateLatestJson(validLatest, {
      owner: "gitilla",
      repo: "gitilla",
      tag: "v0.10.0",
      expectedAssets: new Set(merged.keys()),
      assetsDir: verifiedAssetsDir,
      requiredPlatforms,
    });

    // Reject missing required platform (catches tauri-action parallel merge race)
    const droppedPlatform = JSON.stringify({
      version: "0.10.0",
      platforms: {
        "darwin-aarch64": {
          signature: "sig-arm",
          url: `${base}/Gitilla_0.10.0_aarch64.app.tar.gz`,
        },
      },
    });
    assert.throws(
      () =>
        validateLatestJson(droppedPlatform, {
          owner: "gitilla",
          repo: "gitilla",
          tag: "v0.10.0",
          expectedAssets: new Set(merged.keys()),
          assetsDir: verifiedAssetsDir,
          requiredPlatforms,
        }),
      /missing required platform/,
    );

    // Reject tampered signature that doesn't match verified .sig file
    const badSigLatest = validLatest.replace("sig-linux", "tampered-sig");
    assert.throws(
      () =>
        validateLatestJson(badSigLatest, {
          owner: "gitilla",
          repo: "gitilla",
          tag: "v0.10.0",
          expectedAssets: new Set(merged.keys()),
          assetsDir: verifiedAssetsDir,
          requiredPlatforms,
        }),
      /does not match verified/,
    );

    // Reject cross-platform arch swap (darwin-aarch64 pointing to x64)
    const swappedArch = JSON.stringify({
      version: "0.10.0",
      platforms: {
        "darwin-aarch64": { signature: "sig-x64", url: `${base}/Gitilla_0.10.0_x64.app.tar.gz` },
        "darwin-x86_64": { signature: "sig-x64", url: `${base}/Gitilla_0.10.0_x64.app.tar.gz` },
        "windows-x86_64": { signature: "sig-win", url: `${base}/Gitilla_0.10.0_x64_en-US.msi` },
        "linux-x86_64": { signature: "sig-linux", url: `${base}/Gitilla_0.10.0_amd64.AppImage` },
      },
    });
    assert.throws(
      () =>
        validateLatestJson(swappedArch, {
          owner: "gitilla",
          repo: "gitilla",
          tag: "v0.10.0",
          expectedAssets: new Set(merged.keys()),
          assetsDir: verifiedAssetsDir,
          requiredPlatforms,
        }),
      /mismatched asset/,
    );

    // Reject evil host URL in latest.json
    const evilLatest = JSON.stringify({
      version: "0.10.0",
      platforms: {
        "linux-x86_64": {
          signature: "sig-linux",
          url: "https://evil.example/Gitilla_0.10.0_amd64.AppImage",
        },
      },
    });
    assert.throws(
      () =>
        validateLatestJson(evilLatest, {
          owner: "gitilla",
          repo: "gitilla",
          tag: "v0.10.0",
          expectedAssets: new Set(merged.keys()),
        }),
      /does not point to/,
    );

    // Reject unbuilt asset filename in latest.json
    const unbuiltLatest = JSON.stringify({
      version: "0.10.0",
      platforms: {
        "linux-x86_64": {
          signature: "sig-linux",
          url: `${base}/Gitilla_0.10.0_injected.AppImage`,
        },
      },
    });
    assert.throws(
      () =>
        validateLatestJson(unbuiltLatest, {
          owner: "gitilla",
          repo: "gitilla",
          tag: "v0.10.0",
          expectedAssets: new Set(merged.keys()),
        }),
      /unverified asset/,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("release workflow pins all actions to commit SHAs, enforces tag refs, attests per build runner, and cross-verifies before Cosign signing", () => {
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");

  // Every `uses:` in release.yml must be pinned to a 40-char commit SHA
  const usesMatches = [...workflow.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)];
  assert.ok(usesMatches.length >= 10, "Expected at least 10 action uses in release.yml");
  for (const match of usesMatches) {
    assert.match(match[1], /^[^@]+@[0-9a-f]{40}$/, `Action is not SHA-pinned: ${match[1]}`);
  }

  // Every checkout must disable credential persistence
  const checkoutCount = (workflow.match(/uses:\s*actions\/checkout@/g) ?? []).length;
  const persistFalseCount = (workflow.match(/persist-credentials:\s*false/g) ?? []).length;
  assert.equal(
    persistFalseCount,
    checkoutCount,
    "Every checkout must set persist-credentials: false",
  );

  assert.ok(workflow.includes("publish-checksums-and-attestations:"));
  assert.ok(workflow.includes("needs: [create-release, publish-tauri]"));
  const tauriStep = workflow.split("uses: tauri-apps/tauri-action@")[1].split("\n        with:")[0];
  assert.ok(tauriStep.includes('CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "1"'));
  assert.ok(tauriStep.includes('CARGO_PROFILE_RELEASE_LTO: "fat"'));
  assert.ok(workflow.includes("id-token: write"));
  assert.ok(workflow.includes("attestations: write"));
  assert.ok(workflow.includes("cosign-release: v3.1.5"));
  assert.ok(workflow.includes("cosign sign-blob"));
  assert.ok(workflow.includes("cosign verify-blob"));
  assert.ok(workflow.includes("release.yml@refs/tags/${RELEASE_TAG}"));
  assert.ok(workflow.includes('--version "$RELEASE_TAG"'));
  assert.ok(workflow.includes("subject-checksums: built-checksums-${{ matrix.manifest_id }}.txt"));
  assert.ok(workflow.includes("name: built-checksums-${{ matrix.manifest_id }}"));
  assert.ok(workflow.includes("path: built-checksums-${{ matrix.manifest_id }}.txt"));
  assert.ok(
    workflow.includes("subject-checksums: built-checksums-${{ matrix.secondary_manifest_id }}.txt"),
  );
  assert.ok(workflow.includes("name: built-checksums-${{ matrix.secondary_manifest_id }}"));
  assert.ok(workflow.includes("path: built-checksums-${{ matrix.secondary_manifest_id }}.txt"));
  assert.ok(workflow.includes("release-verification/SHA256SUMS.txt"));
  assert.ok(workflow.includes("release-assets/latest.json"));
  assert.ok(workflow.includes("uploadUpdaterJson: false"));
  assert.ok(workflow.includes("buildLatestJson"));
  assert.ok(workflow.includes("validateLatestJson"));
  assert.ok(workflow.includes("zsync"));
  assert.ok(workflow.includes("squashfs-tools"));
  assert.ok(workflow.includes("LDAI_VERSION:"));
  assert.ok(workflow.includes("LDAI_UPDATE_INFORMATION:"));
  assert.ok(workflow.includes("scripts/appimage-metadata.mjs generate-zsync"));
  assert.ok(workflow.includes("scripts/appimage-metadata.mjs verify"));
  assert.ok(workflow.includes("--extra-path"));
});

test("Linux bundles use separate runners and all build manifests reach release verification", () => {
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");
  assert.match(workflow, /platform: ubuntu-22\.04\s+args: --bundles deb,rpm\s/);
  assert.match(workflow, /platform: ubuntu-24\.04\s+args: --bundles appimage\s/);
  assert.match(
    workflow,
    /platform: macos-15[\s\S]*?target: aarch64-apple-darwin[\s\S]*?secondary_target: x86_64-apple-darwin/,
  );
  const ids = [...workflow.matchAll(/^\s*(?:secondary_)?manifest_id: (\S+)/gm)].map(
    (match) => match[1],
  );
  assert.equal(ids.length, 5);
  assert.equal(new Set(ids).size, ids.length, "Build manifests must not overwrite one another");
  const expected = workflow.match(/const expectedManifests = \[([^\]]+)\]/)[1];
  const verified = [...expected.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(verified.sort(), ids.sort());
});

test("Tauri JS packages and Rust crates share matching major.minor versions", () => {
  const pkgLock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  const cargoLock = readFileSync("src-tauri/Cargo.lock", "utf8");
  const cargoVersion = (name) => {
    const match = cargoLock.match(
      new RegExp(`\\[\\[package\\]\\]\\r?\\nname = "${name}"\\r?\\nversion = "([^"]+)"`),
    );
    assert.ok(match, `Missing crate ${name} in src-tauri/Cargo.lock`);
    return match[1];
  };
  const majorMinor = (v) => v.split(".").slice(0, 2).join(".");
  const pairs = [
    ["@tauri-apps/api", "tauri"],
    ["@tauri-apps/plugin-opener", "tauri-plugin-opener"],
    ["@tauri-apps/plugin-process", "tauri-plugin-process"],
    ["@tauri-apps/plugin-updater", "tauri-plugin-updater"],
  ];
  for (const [npmPkg, crate] of pairs) {
    const jsVer = pkgLock.packages[`node_modules/${npmPkg}`]?.version;
    assert.ok(jsVer, `Missing ${npmPkg} in package-lock.json`);
    const rsVer = cargoVersion(crate);
    assert.equal(
      majorMinor(jsVer),
      majorMinor(rsVer),
      `Tauri version mismatch: ${crate} (${rsVer}) vs ${npmPkg} (${jsVer})`,
    );
  }
});

function buildSyntheticElf64WithUpdInfo(updInfoString) {
  // Minimal valid ELF64 LE file with 3 sections: NULL (0), .shstrtab (1), .upd_info (2)
  const shstrtab = Buffer.from("\0.shstrtab\0.upd_info\0", "utf8");
  const updBuf = Buffer.alloc(128, 0);
  if (updInfoString !== null) {
    updBuf.write(updInfoString, 0, "utf8");
  }

  const ehdrSize = 64;
  const shstrOff = ehdrSize;
  const updOff = shstrOff + shstrtab.length;
  const shoff = updOff + (updInfoString !== null ? updBuf.length : 0);
  const shnum = updInfoString !== null ? 3 : 2;
  const shentsize = 64;

  const totalSize = shoff + shnum * shentsize;
  const buf = Buffer.alloc(totalSize, 0);

  // ELF header
  buf[0] = 0x7f;
  buf[1] = 0x45;
  buf[2] = 0x4c;
  buf[3] = 0x46;
  buf[4] = 2; // ELFCLASS64
  buf[5] = 1; // ELFDATA2LSB
  buf[6] = 1; // EV_CURRENT
  buf.writeUInt16LE(2, 16); // ET_EXEC
  buf.writeUInt16LE(62, 18); // EM_X86_64
  buf.writeUInt32LE(1, 20); // EV_CURRENT
  buf.writeBigUInt64LE(BigInt(shoff), 40);
  buf.writeUInt16LE(ehdrSize, 52);
  buf.writeUInt16LE(shentsize, 58);
  buf.writeUInt16LE(shnum, 60);
  buf.writeUInt16LE(1, 62); // e_shstrndx = 1 (.shstrtab)

  shstrtab.copy(buf, shstrOff);
  if (updInfoString !== null) {
    updBuf.copy(buf, updOff);
  }

  // Section 1: .shstrtab
  const sec1 = shoff + shentsize;
  buf.writeUInt32LE(1, sec1); // name offset of ".shstrtab"
  buf.writeUInt32LE(3, sec1 + 4); // SHT_STRTAB
  buf.writeBigUInt64LE(BigInt(shstrOff), sec1 + 24);
  buf.writeBigUInt64LE(BigInt(shstrtab.length), sec1 + 32);

  // Section 2: .upd_info
  if (updInfoString !== null) {
    const sec2 = shoff + 2 * shentsize;
    buf.writeUInt32LE(1 + ".shstrtab".length + 1, sec2); // name offset of ".upd_info"
    buf.writeUInt32LE(1, sec2 + 4); // SHT_PROGBITS
    buf.writeBigUInt64LE(BigInt(updOff), sec2 + 24);
    buf.writeBigUInt64LE(BigInt(updBuf.length), sec2 + 32);
  }

  return buf;
}

test("appimage-metadata builds update info, validates desktop template, ELF .upd_info, and .zsync files", async () => {
  const expectedInfo = "gh-releases-zsync|gitilla|gitilla|latest|Gitilla_*_amd64.AppImage.zsync";
  assert.equal(buildUpdateInformation(), expectedInfo);
  assert.equal(buildUpdateInformation({ arch: "amd64" }), expectedInfo);
  assert.equal(expectedAppImageFilename("v0.10.0"), "Gitilla_0.10.0_amd64.AppImage");
  assert.equal(
    expectedZsyncFilename("Gitilla_0.10.0_amd64.AppImage"),
    "Gitilla_0.10.0_amd64.AppImage.zsync",
  );
  assert.throws(() => buildUpdateInformation({ owner: "bad|owner" }), /Invalid owner/);
  assert.throws(
    () => buildUpdateInformation({ arch: "mips" }),
    /Unsupported AppImage architecture/,
  );

  // The checked-in AppImage desktop file must not hardcode X-AppImage-Version (injected at build time)
  const rawTemplate = readFileSync("src-tauri/linux/Gitilla.AppImage.desktop", "utf8");
  const templateEntries = parseDesktopEntry(rawTemplate);
  assert.equal(templateEntries.get("X-AppImage-Version"), undefined);
  assert.equal(templateEntries.get("X-AppImage-Homepage"), "https://github.com/gitilla/gitilla");
  assert.equal(templateEntries.get("X-AppImage-Name"), "Gitilla");
  assert.equal(templateEntries.get("X-AppImage-Arch"), "x86_64");
  assert.equal(templateEntries.get("X-AppImage-UpdateURL"), "https://github.com/gitilla/gitilla");

  // tauri.conf.json must map the AppImage desktop entry under bundle.linux.appimage.files
  const tauriConf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  assert.equal(
    tauriConf.bundle?.linux?.appimage?.files?.["/usr/share/applications/Gitilla.desktop"],
    "linux/Gitilla.AppImage.desktop",
  );

  // Injecting X-AppImage-Version dynamically (as appimagetool does via LDAI_VERSION/VERSION) passes validation
  const stampedDesktop = `${rawTemplate.trimEnd()}\nX-AppImage-Version=0.10.0\n`;
  validateAppImageDesktopEntry(stampedDesktop, { version: "0.10.0" });
  assert.throws(
    () => validateAppImageDesktopEntry(stampedDesktop, { version: "0.11.0" }),
    /X-AppImage-Version/,
  );
  assert.throws(
    () => validateAppImageDesktopEntry(rawTemplate, { version: "0.10.0" }),
    /X-AppImage-Version.*<missing>/,
  );

  const tmp = mkdtempSync(join(tmpdir(), "gitilla-appimage-meta-test-"));
  try {
    const appImagePath = join(tmp, "Gitilla_0.10.0_amd64.AppImage");
    const elfBytes = buildSyntheticElf64WithUpdInfo(expectedInfo);
    writeFileSync(appImagePath, elfBytes);

    assert.equal(readAppImageUpdateInfo(appImagePath), expectedInfo);
    assert.equal(readElf64Section(appImagePath, ".does_not_exist"), null);

    const noUpdPath = join(tmp, "no-upd.AppImage");
    writeFileSync(noUpdPath, buildSyntheticElf64WithUpdInfo(null));
    assert.throws(() => readAppImageUpdateInfo(noUpdPath), /missing the ELF "\.upd_info"/);

    // Build a valid .zsync file matching the synthetic AppImage
    const sha1 = await sha1File(appImagePath);
    const zsyncPath = `${appImagePath}.zsync`;
    const validZsyncHeader = [
      "zsync: 0.6.2",
      "Filename: Gitilla_0.10.0_amd64.AppImage",
      "MTime: Wed, 23 Dec 2026 12:00:00 +0000",
      "Blocksize: 2048",
      `Length: ${elfBytes.length}`,
      "Hash-Lengths: 2,2,5",
      "URL: Gitilla_0.10.0_amd64.AppImage",
      `SHA-1: ${sha1}`,
      "",
      "",
    ].join("\n");
    writeFileSync(
      zsyncPath,
      Buffer.concat([Buffer.from(validZsyncHeader, "utf8"), Buffer.from([1, 2, 3, 4])]),
    );

    const parsedZsync = parseZsyncHeader(readFileSync(zsyncPath));
    assert.equal(parsedZsync.headers.get("URL"), "Gitilla_0.10.0_amd64.AppImage");
    assert.equal(parsedZsync.payloadByteLength, 4);

    const validated = await validateZsyncFile(zsyncPath, appImagePath);
    assert.equal(validated.sha1, sha1);
    assert.equal(validated.length, elfBytes.length);

    // Reject absolute path in zsync URL header
    const badUrlPath = join(tmp, "bad-url.zsync");
    writeFileSync(
      badUrlPath,
      Buffer.concat([
        Buffer.from(
          validZsyncHeader.replace(
            "URL: Gitilla_0.10.0_amd64.AppImage",
            "URL: /tmp/Gitilla_0.10.0_amd64.AppImage",
          ),
          "utf8",
        ),
        Buffer.from([1, 2, 3, 4]),
      ]),
    );
    await assert.rejects(
      () => validateZsyncFile(badUrlPath, appImagePath),
      /relative release asset filename/,
    );

    // Reject SHA-1 mismatch
    const badShaPath = join(tmp, "bad-sha.zsync");
    writeFileSync(
      badShaPath,
      Buffer.concat([
        Buffer.from(validZsyncHeader.replace(`SHA-1: ${sha1}`, `SHA-1: ${"0".repeat(40)}`), "utf8"),
        Buffer.from([1, 2, 3, 4]),
      ]),
    );
    await assert.rejects(() => validateZsyncFile(badShaPath, appImagePath), /SHA-1 mismatch/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install.sh verifies SHA-256 checksums end-to-end, fails closed, and rejects untrusted URLs and versions", {
  skip: process.platform === "win32",
}, async () => {
  const tmp = mkdtempSync(join(tmpdir(), "gitilla-install-sh-test-"));
  const fixtureDir = join(tmp, "fixtures");
  const installDir = join(tmp, "install");
  mkdirSync(fixtureDir, { recursive: true });
  mkdirSync(installDir, { recursive: true });

  let assetName = "";
  let platformKey = "";
  let assetBytes;

  if (process.platform === "darwin") {
    assetName =
      process.arch === "arm64"
        ? "Gitilla_0.10.0_aarch64.app.tar.gz"
        : "Gitilla_0.10.0_x64.app.tar.gz";
    platformKey = process.arch === "arm64" ? "darwin-aarch64" : "darwin-x86_64";
    const appDir = join(tmp, "stage", "Gitilla.app", "Contents");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, "Info.plist"), "<plist/>", "utf8");
    const archivePath = join(fixtureDir, assetName);
    const tarRes = spawnSync(
      "tar",
      ["-czf", archivePath, "-C", join(tmp, "stage"), "Gitilla.app"],
      {
        encoding: "utf8",
      },
    );
    assert.equal(tarRes.status, 0, tarRes.stderr);
    assetBytes = readFileSync(archivePath);
  } else {
    assetName = "Gitilla_0.10.0_amd64.AppImage";
    platformKey = "linux-x86_64";
    assetBytes = Buffer.from("#!/bin/sh\necho gitilla\n", "utf8");
    writeFileSync(join(fixtureDir, assetName), assetBytes);
  }

  const validSha256 = await sha256File(join(fixtureDir, assetName));
  let sumsMode = "valid";
  let manifestMode = "valid";

  const server = createServer((req, res) => {
    const urlPath = req.url ?? "/";
    if (urlPath === `/${assetName}`) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(assetBytes);
      return;
    }
    if (urlPath === "/latest.json") {
      const base = `http://127.0.0.1:${server.address().port}`;
      const downloadUrl =
        manifestMode === "evil-host"
          ? `https://evil.example/downloads/${assetName}`
          : manifestMode === "nested-path"
            ? `${base}/nested/${assetName}`
            : `${base}/${assetName}`;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          {
            version: "0.10.0",
            notes: `Release notes mentioning "${platformKey}": {"url": "https://evil.example/${assetName}"}`,
            platforms: {
              "linux-aarch64": { url: `${base}/Gitilla_0.10.0_aarch64.AppImage` },
              [platformKey]: { signature: "test-sig", url: downloadUrl },
            },
          },
          null,
          2,
        ),
      );
      return;
    }
    if (urlPath === "/SHA256SUMS.txt") {
      if (sumsMode === "missing") {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      if (sumsMode === "duplicate") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(`${validSha256}  ${assetName}\n${"0".repeat(64)}  ${assetName}\n`);
        return;
      }
      if (sumsMode === "crlf") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(`${validSha256}  ${assetName}\r\n`);
        return;
      }
      const digest = sumsMode === "tampered" ? "0".repeat(64) : validSha256;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${digest}  ${assetName}\n`);
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const installScript = resolve("install.sh");

  const runInstall = (extraEnv = {}) =>
    new Promise((resolveRun, rejectRun) => {
      const child = spawn("sh", [installScript], {
        env: { ...process.env, GITILLA_RELEASES_BASE: baseUrl, ...extraEnv },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", rejectRun);
      child.on("close", (status) => resolveRun({ status, stdout, stderr }));
    });

  try {
    // 1. Valid SHA-256 passes and installs
    sumsMode = "valid";
    manifestMode = "valid";
    const okRun = await runInstall({ INSTALL_DIR: installDir });
    assert.equal(okRun.status, 0, `${okRun.stdout}\n${okRun.stderr}`);
    assert.ok(okRun.stdout.includes(`Verified SHA-256 checksum for ${assetName}.`));

    // 2. CRLF SHA256SUMS.txt passes cleanly
    sumsMode = "crlf";
    const crlfRun = await runInstall({ INSTALL_DIR: join(tmp, "install-crlf") });
    assert.equal(crlfRun.status, 0, `${crlfRun.stdout}\n${crlfRun.stderr}`);

    // 3. Tampered SHA-256 fails loudly and does not install
    sumsMode = "tampered";
    const badRun = await runInstall({ INSTALL_DIR: join(tmp, "install-bad") });
    assert.notEqual(badRun.status, 0);
    assert.ok(badRun.stderr.includes("SHA-256 checksum mismatch"));

    // 4. Duplicate entries in SHA256SUMS.txt fail loudly
    sumsMode = "duplicate";
    const dupRun = await runInstall({ INSTALL_DIR: join(tmp, "install-dup") });
    assert.notEqual(dupRun.status, 0);
    assert.ok(dupRun.stderr.includes("Duplicate SHA-256 entries"));

    // 5. Missing SHA256SUMS.txt fails closed by default
    sumsMode = "missing";
    const failClosedRun = await runInstall({ INSTALL_DIR: join(tmp, "install-closed") });
    assert.notEqual(failClosedRun.status, 0);
    assert.ok(failClosedRun.stderr.includes("Refusing unverified install"));

    // 6. Missing SHA256SUMS.txt succeeds only with explicit GITILLA_ALLOW_UNVERIFIED=1
    const legacyRun = await runInstall({
      INSTALL_DIR: join(tmp, "install-legacy"),
      GITILLA_ALLOW_UNVERIFIED: "1",
    });
    assert.equal(legacyRun.status, 0, `${legacyRun.stdout}\n${legacyRun.stderr}`);
    assert.ok(legacyRun.stdout.includes("GITILLA_ALLOW_UNVERIFIED=1"));

    // 7. Untrusted host URL and nested subpath URL in latest.json are rejected
    sumsMode = "valid";
    manifestMode = "evil-host";
    const evilHostRun = await runInstall({ INSTALL_DIR: join(tmp, "install-evil") });
    assert.notEqual(evilHostRun.status, 0);
    assert.ok(evilHostRun.stderr.includes("does not match"));

    manifestMode = "nested-path";
    const nestedRun = await runInstall({ INSTALL_DIR: join(tmp, "install-nested") });
    assert.notEqual(nestedRun.status, 0);
    assert.ok(nestedRun.stderr.includes("does not match"));

    // 8. Loopback spoof with @ in GITILLA_RELEASES_BASE is rejected
    const spoofBaseRun = await runInstall({
      INSTALL_DIR: join(tmp, "install-spoof"),
      GITILLA_RELEASES_BASE: "http://localhost:80@evil.example",
    });
    assert.notEqual(spoofBaseRun.status, 0);
    assert.ok(spoofBaseRun.stderr.includes("Refusing unsafe GITILLA_RELEASES_BASE"));

    // 9. Path traversal in GITILLA_VERSION is rejected before any network call
    const traversalRun = await new Promise((resolveRun, rejectRun) => {
      const env = {
        ...process.env,
        INSTALL_DIR: join(tmp, "install-trav"),
        GITILLA_VERSION: "v0.1.0/../../../../evil/repo/releases/download/v1.0.0",
      };
      delete env.GITILLA_RELEASES_BASE;
      const child = spawn("sh", [installScript], { env });
      let stderr = "";
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", rejectRun);
      child.on("close", (status) => resolveRun({ status, stderr }));
    });
    assert.notEqual(traversalRun.status, 0);
    assert.ok(traversalRun.stderr.includes("Invalid GITILLA_VERSION"));
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(tmp, { recursive: true, force: true });
  }
});
