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
import {
  escapeHtml,
  filterPublishedReleases,
  parseChangelog,
  renderRecentReleasesHtml,
} from "./changelog.mjs";
import { expectedAssetNames, formatBytes } from "../website/releases.js";

const DEFAULT_BASE_URL = "https://gitilla.github.io/gitilla";
const RELEASES_LATEST_URL = "https://github.com/gitilla/gitilla/releases/latest";
const RELEASES_START = "<!-- AUTO:RECENT_RELEASES:START -->";
const RELEASES_END = "<!-- AUTO:RECENT_RELEASES:END -->";

export function sanitizeGitHubUrl(rawUrl, fallback = RELEASES_LATEST_URL) {
  if (typeof rawUrl !== "string") return fallback;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "https:" && parsed.hostname === "github.com") {
      return parsed.href;
    }
  } catch {
    // Fall back safely.
  }
  return fallback;
}

export function normalizeGitHubReleasePayload(rel) {
  const tag = String(rel.tag_name ?? rel.tag ?? "").trim();
  const version = tag.replace(/^v/i, "");
  if (!tag || !version) {
    throw new Error("Invalid release payload: missing tag_name/tag");
  }
  const defaultReleaseUrl = `https://github.com/gitilla/gitilla/releases/tag/${encodeURIComponent(tag)}`;
  const releaseUrl = sanitizeGitHubUrl(rel.html_url ?? rel.releaseUrl, defaultReleaseUrl);
  const publishedAt = rel.published_at ?? rel.publishedAt ?? null;
  const expected = expectedAssetNames(version);

  const byName = new Map();
  if (Array.isArray(rel.assets)) {
    for (const a of rel.assets) {
      if (a && typeof a.name === "string" && typeof a.browser_download_url === "string") {
        const safeUrl = sanitizeGitHubUrl(a.browser_download_url, "");
        if (safeUrl) {
          byName.set(a.name, { name: a.name, url: safeUrl, size: typeof a.size === "number" ? a.size : null });
        }
      }
    }
  } else if (rel.assets && typeof rel.assets === "object") {
    for (const item of Object.values(rel.assets)) {
      if (item && typeof item.name === "string" && typeof item.url === "string" && item.available !== false) {
        const safeUrl = sanitizeGitHubUrl(item.url, "");
        if (safeUrl) {
          byName.set(item.name, { name: item.name, url: safeUrl, size: typeof item.size === "number" ? item.size : null });
        }
      }
    }
  }

  const assets = {};
  const missingKeys = [];
  let matched = 0;
  for (const [key, filename] of Object.entries(expected)) {
    const found = byName.get(filename);
    if (found) {
      assets[key] = { ...found, available: true };
      matched += 1;
    } else {
      assets[key] = { name: filename, url: releaseUrl, size: null, available: false };
      missingKeys.push(key);
    }
  }

  return { tag, version, publishedAt, releaseUrl, assets, matched, missingKeys };
}

/**
 * Replaces the inner HTML of a balanced `<div ... data-asset-key="KEY">` block without
 * ever crossing into adjacent cards.
 */
function replaceAssetCardBlock(html, key, transform) {
  const openRe = new RegExp(`<div\\b[^>]*\\bdata-asset-key="${key}"[^>]*>`);
  const match = openRe.exec(html);
  if (!match) return html;

  const startIdx = match.index;
  const tokenRe = /<\/?div\b[^>]*>/gi;
  tokenRe.lastIndex = startIdx;

  let depth = 0;
  let endIdx = -1;
  let token;
  while ((token = tokenRe.exec(html)) !== null) {
    if (token[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) {
        endIdx = tokenRe.lastIndex;
        break;
      }
    } else {
      depth += 1;
    }
  }

  if (endIdx === -1) return html;
  const block = html.slice(startIdx, endIdx);
  const updated = transform(block);
  return `${html.slice(0, startIdx)}${updated}${html.slice(endIdx)}`;
}

export function updateHtmlWithRelease(html, release, { locale, recentReleasesHtml } = {}) {
  let out = html;
  const safeTag = escapeHtml(release.tag);
  const safeReleaseUrl = escapeHtml(sanitizeGitHubUrl(release.releaseUrl));

  // Use replacement callbacks everywhere so `$&`, `$1`, `$$` in metadata never corrupt HTML.
  out = out.replace(
    /(<a\b[^>]*data-release-version[^>]*\bhref=")[^"]*("[^>]*>)[^<]*(<\/a>)/g,
    (_, pre, mid, end) => `${pre}${safeReleaseUrl}${mid}${safeTag}${end}`,
  );

  out = out.replace(
    /(<span\b[^>]*data-release-version[^>]*>)[^<]*(<\/span>)/g,
    (_, pre, end) => `${pre}${safeTag}${end}`,
  );

  const statusLabel = escapeHtml(
    locale === "it" ? `Ultima release: ${release.tag}` : `Latest release: ${release.tag}`,
  );
  out = out.replace(
    /(<span\b[^>]*id="release-status-text"[^>]*>)[^<]*(<\/span>)/g,
    (_, pre, end) => `${pre}${statusLabel}${end}`,
  );
  out = out.replace(
    /(<a\b[^>]*id="release-notes-link"[^>]*\bhref=")[^"]*(")/g,
    (_, pre, end) => `${pre}${safeReleaseUrl}${end}`,
  );

  if (release.assets.macosArm64) {
    const url = escapeHtml(sanitizeGitHubUrl(release.assets.macosArm64.url, release.releaseUrl));
    out = out.replace(
      /(<a\b[^>]*data-mac-arch="arm64"[^>]*\bhref=")[^"]*(")/g,
      (_, pre, end) => `${pre}${url}${end}`,
    );
  }
  if (release.assets.macosX64) {
    const url = escapeHtml(sanitizeGitHubUrl(release.assets.macosX64.url, release.releaseUrl));
    out = out.replace(
      /(<a\b[^>]*data-mac-arch="x64"[^>]*\bhref=")[^"]*(")/g,
      (_, pre, end) => `${pre}${url}${end}`,
    );
  }

  for (const [key, asset] of Object.entries(release.assets)) {
    const sizeStr = escapeHtml(asset.size ? formatBytes(asset.size, locale) : "");
    const fileStr = escapeHtml(asset.name);
    const assetUrl = escapeHtml(sanitizeGitHubUrl(asset.url, release.releaseUrl));
    const label = escapeHtml(
      asset.available === false
        ? locale === "it"
          ? "Apri su GitHub Releases"
          : "View on GitHub Releases"
        : locale === "it"
          ? "Scarica"
          : "Download",
    );

    out = replaceAssetCardBlock(out, key, (block) => {
      let updated = block;
      updated = updated.replace(
        /(<span\b[^>]*data-asset-size[^>]*>)[^<]*(<\/span>)/,
        (_, pre, end) => `${pre}${sizeStr}${end}`,
      );
      updated = updated.replace(
        /(<p\b[^>]*data-asset-file[^>]*>)[^<]*(<\/p>)/,
        (_, pre, end) => `${pre}${fileStr}${end}`,
      );
      updated = updated.replace(
        /(<a\b[^>]*data-asset-link[^>]*\bhref=")[^"]*("[^>]*>)[^<]*(<\/a>)/,
        (_, pre, mid, end) => `${pre}${assetUrl}${mid}${label}${end}`,
      );
      return updated;
    });
  }

  // Distinguish omitted `recentReleasesHtml` (undefined) from an intentionally empty string ("").
  if (recentReleasesHtml !== undefined) {
    const startPos = out.indexOf(RELEASES_START);
    const endPos = out.indexOf(RELEASES_END);
    if (startPos === -1 || endPos === -1 || endPos < startPos) {
      throw new Error("Missing or reversed AUTO:RECENT_RELEASES markers in HTML template");
    }
    const startIdx = startPos + RELEASES_START.length;
    const body = recentReleasesHtml ? `\n${recentReleasesHtml}\n            ` : "\n            ";
    out = `${out.slice(0, startIdx)}${body}${out.slice(endPos)}`;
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
  const allParsed = parseChangelog(changelogMd);
  const publishedChangelog = filterPublishedReleases(allParsed, release.version);

  const pages = [
    { relPath: join("website", "index.html"), locale: "en" },
    { relPath: join("website", "it", "index.html"), locale: "it" },
  ];

  const normalizedBase = baseUrl ? baseUrl.replace(/\/+$/, "") : "";

  for (const page of pages) {
    const fullPath = join(root, page.relPath);
    const html = readFileSync(fullPath, "utf8");
    const recentHtml = renderRecentReleasesHtml(publishedChangelog, {
      locale: page.locale,
      limit: 4,
    });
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

  return {
    release,
    recentCount: Math.min(
      publishedChangelog.filter((r) => r.sections.some((s) => s.items.length > 0)).length,
      4,
    ),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { releaseJson, baseUrl } = parseArgs(process.argv.slice(2));
  const payload = releaseJson ? JSON.parse(readFileSync(releaseJson, "utf8")) : null;
  const result = syncWebsite({ releasePayload: payload, baseUrl });
  if (result.release.missingKeys.length > 0) {
    console.warn(
      `Warning: release ${result.release.tag} is missing ${result.release.missingKeys.length} installer(s): ${result.release.missingKeys.join(", ")}`,
    );
  }
  console.log(
    `Synced website for ${result.release.tag} (${result.release.matched}/7 assets, ${result.recentCount} recent releases).`,
  );
}
