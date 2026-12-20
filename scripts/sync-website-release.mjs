#!/usr/bin/env node
// Syncs website/release-fallback.json, static fallback download metadata in website/index.html
// and website/it/index.html, and the "Recent releases" section from CHANGELOG.md.
//
// Usage:
//   node scripts/sync-website-release.mjs
//   node scripts/sync-website-release.mjs --release-json /tmp/latest-release.json --base-url https://gitilla.github.io/gitilla

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseChangelog, renderRecentReleasesHtml } from "./changelog.mjs";
import { expectedAssetNames, formatBytes } from "../website/releases.js";

const DEFAULT_BASE_URL = "https://gitilla.github.io/gitilla";
const RELEASES_START = "<!-- AUTO:RECENT_RELEASES:START -->";
const RELEASES_END = "<!-- AUTO:RECENT_RELEASES:END -->";

export function normalizeGitHubReleasePayload(rel) {
  const tag = String(rel.tag_name ?? rel.tag ?? "").trim();
  const version = tag.replace(/^v/i, "");
  if (!tag || !version) {
    throw new Error("Invalid release payload: missing tag_name/tag");
  }
  const releaseUrl =
    rel.html_url ?? rel.releaseUrl ?? `https://github.com/gitilla/gitilla/releases/tag/${encodeURIComponent(tag)}`;
  const publishedAt = rel.published_at ?? rel.publishedAt ?? null;
  const expected = expectedAssetNames(version);

  const byName = new Map();
  if (Array.isArray(rel.assets)) {
    for (const a of rel.assets) {
      if (a && typeof a.name === "string" && typeof a.browser_download_url === "string") {
        byName.set(a.name, { name: a.name, url: a.browser_download_url, size: a.size ?? null });
      }
    }
  } else if (rel.assets && typeof rel.assets === "object") {
    for (const item of Object.values(rel.assets)) {
      if (item && typeof item.name === "string" && typeof item.url === "string" && item.available !== false) {
        byName.set(item.name, { name: item.name, url: item.url, size: item.size ?? null });
      }
    }
  }

  const assets = {};
  let matched = 0;
  for (const [key, filename] of Object.entries(expected)) {
    const found = byName.get(filename);
    if (found) {
      assets[key] = { ...found, available: true };
      matched += 1;
    } else {
      assets[key] = { name: filename, url: releaseUrl, size: null, available: false };
    }
  }

  return { tag, version, publishedAt, releaseUrl, assets, matched };
}

export function updateHtmlWithRelease(html, release, { locale, recentReleasesHtml }) {
  let out = html;

  // 1. Update header version pill (<a class="version-pill" data-release-version href="...">vX.Y.Z</a>)
  out = out.replace(
    /(<a\b[^>]*data-release-version[^>]*\bhref=")[^"]*("[^>]*>)[^<]*(<\/a>)/g,
    `$1${release.releaseUrl}$2${release.tag}$3`,
  );

  // 2. Update inline version spans (<span data-release-version>vX.Y.Z</span>)
  out = out.replace(
    /(<span\b[^>]*data-release-version[^>]*>)[^<]*(<\/span>)/g,
    `$1${release.tag}$2`,
  );

  // 3. Update release status text & release notes link
  const statusLabel = locale === "it" ? `Ultima release: ${release.tag}` : `Latest release: ${release.tag}`;
  out = out.replace(
    /(<span\b[^>]*id="release-status-text"[^>]*>)[^<]*(<\/span>)/g,
    `$1${statusLabel}$2`,
  );
  out = out.replace(
    /(<a\b[^>]*id="release-notes-link"[^>]*\bhref=")[^"]*(")/g,
    `$1${release.releaseUrl}$2`,
  );

  // 4. Update hero Mac arch fallback links
  if (release.assets.macosArm64) {
    out = out.replace(
      /(<a\b[^>]*data-mac-arch="arm64"[^>]*\bhref=")[^"]*(")/g,
      `$1${release.assets.macosArm64.url}$2`,
    );
  }
  if (release.assets.macosX64) {
    out = out.replace(
      /(<a\b[^>]*data-mac-arch="x64"[^>]*\bhref=")[^"]*(")/g,
      `$1${release.assets.macosX64.url}$2`,
    );
  }

  // 5. Update each asset card (size, filename, download href & label)
  for (const [key, asset] of Object.entries(release.assets)) {
    const cardRe = new RegExp(
      `(<div\\b[^>]*data-asset-key="${key}"[^>]*>[\\s\\S]*?<\\/div>\\s*<p class="asset-desc">[\\s\\S]*?<\\/a>\\s*<\\/div>)`,
    );
    out = out.replace(cardRe, (block) => {
      let updated = block;
      const sizeStr = asset.size ? formatBytes(asset.size, locale) : "";
      updated = updated.replace(
        /(<span\b[^>]*data-asset-size[^>]*>)[^<]*(<\/span>)/,
        `$1${sizeStr}$2`,
      );
      updated = updated.replace(
        /(<p\b[^>]*data-asset-file[^>]*>)[^<]*(<\/p>)/,
        `$1${asset.name}$2`,
      );
      const label =
        asset.available === false
          ? locale === "it"
            ? "Apri su GitHub Releases"
            : "View on GitHub Releases"
          : locale === "it"
            ? "Scarica"
            : "Download";
      updated = updated.replace(
        /(<a\b[^>]*data-asset-link[^>]*\bhref=")[^"]*("[^>]*>)[^<]*(<\/a>)/,
        `$1${asset.url}$2${label}$3`,
      );
      return updated;
    });
  }

  // 6. Inject rendered recent releases between markers if present
  if (recentReleasesHtml && out.includes(RELEASES_START) && out.includes(RELEASES_END)) {
    const startIdx = out.indexOf(RELEASES_START) + RELEASES_START.length;
    const endIdx = out.indexOf(RELEASES_END);
    out = `${out.slice(0, startIdx)}\n${recentReleasesHtml}\n            ${out.slice(endIdx)}`;
  }

  return out;
}

function parseArgs(argv) {
  const args = { releaseJson: null, baseUrl: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--release-json" && argv[i + 1]) args.releaseJson = argv[++i];
    else if (argv[i] === "--base-url" && argv[i + 1]) args.baseUrl = argv[++i];
  }
  return args;
}

export function syncWebsite({ rootDir, releasePayload = null, baseUrl = null } = {}) {
  const root = rootDir ?? resolve(fileURLToPath(new URL("..", import.meta.url)));
  const fallbackPath = join(root, "website", "release-fallback.json");
  const changelogPath = join(root, "CHANGELOG.md");

  let release;
  if (releasePayload) {
    const normalized = normalizeGitHubReleasePayload(releasePayload);
    if (normalized.matched > 0) {
      release = normalized;
      const toWrite = {
        tag: release.tag,
        version: release.version,
        publishedAt: release.publishedAt,
        releaseUrl: release.releaseUrl,
        assets: release.assets,
      };
      writeFileSync(fallbackPath, JSON.stringify(toWrite, null, 2) + "\n", "utf8");
    }
  }

  if (!release) {
    const fallbackRaw = JSON.parse(readFileSync(fallbackPath, "utf8"));
    release = normalizeGitHubReleasePayload(fallbackRaw);
  }

  const changelogMd = readFileSync(changelogPath, "utf8");
  const parsedChangelog = parseChangelog(changelogMd);

  const pages = [
    { relPath: join("website", "index.html"), locale: "en" },
    { relPath: join("website", "it", "index.html"), locale: "it" },
  ];

  const normalizedBase = baseUrl ? baseUrl.replace(/\/+$/, "") : "";

  for (const page of pages) {
    const fullPath = join(root, page.relPath);
    const html = readFileSync(fullPath, "utf8");
    const recentHtml = renderRecentReleasesHtml(parsedChangelog, { locale: page.locale, limit: 4 });
    let next = updateHtmlWithRelease(html, release, {
      locale: page.locale,
      recentReleasesHtml: recentHtml,
    });
    if (normalizedBase && normalizedBase !== DEFAULT_BASE_URL) {
      next = next.replaceAll(DEFAULT_BASE_URL, normalizedBase);
    }
    writeFileSync(fullPath, next, "utf8");
  }

  if (normalizedBase && normalizedBase !== DEFAULT_BASE_URL) {
    for (const relPath of [join("website", "robots.txt"), join("website", "sitemap.xml")]) {
      const fullPath = join(root, relPath);
      const content = readFileSync(fullPath, "utf8");
      writeFileSync(fullPath, content.replaceAll(DEFAULT_BASE_URL, normalizedBase), "utf8");
    }
  }

  return { release, recentCount: Math.min(parsedChangelog.length, 4) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { releaseJson, baseUrl } = parseArgs(process.argv.slice(2));
  const payload = releaseJson ? JSON.parse(readFileSync(releaseJson, "utf8")) : null;
  const result = syncWebsite({ releasePayload: payload, baseUrl });
  console.log(
    `Synced website for ${result.release.tag} (${result.release.matched}/7 assets, ${result.recentCount} recent releases).`,
  );
}
