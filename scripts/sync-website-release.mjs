#!/usr/bin/env node
// Syncs website/release-fallback.json, static fallback download metadata in website HTML pages,
// JSON-LD metadata, website/llms.txt, website/sitemap.xml, and the "Recent releases" section from CHANGELOG.md.
// Optionally emits legacy /gitilla/ redirect stubs when deploying to the organization root (https://gitilla.github.io).
//
// Usage:
//   node scripts/sync-website-release.mjs
//   node scripts/sync-website-release.mjs --release-json /tmp/latest-release.json --base-url https://gitilla.github.io --emit-legacy-redirects

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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
const LLMS_DOWNLOADS_START = "<!-- AUTO:LLMS_DOWNLOADS:START -->";
const LLMS_DOWNLOADS_END = "<!-- AUTO:LLMS_DOWNLOADS:END -->";

const LLMS_ASSET_LABELS = [
  ["macosArm64", "macOS (Apple Silicon arm64 .dmg)"],
  ["macosX64", "macOS (Intel x64 .dmg)"],
  ["windowsExe", "Windows (x64 NSIS .exe)"],
  ["windowsMsi", "Windows (x64 .msi)"],
  ["linuxDeb", "Linux (Debian/Ubuntu .deb)"],
  ["linuxRpm", "Linux (Fedora/RHEL .rpm)"],
  ["linuxAppImage", "Linux (Portable .AppImage)"],
];

const LEGACY_REDIRECT_ROUTES = [
  { fromRel: join("gitilla", "index.html"), toPath: "/", lang: "en" },
  { fromRel: join("gitilla", "it", "index.html"), toPath: "/it/", lang: "it" },
  { fromRel: join("gitilla", "compare", "index.html"), toPath: "/compare/", lang: "en" },
  { fromRel: join("gitilla", "it", "compare", "index.html"), toPath: "/it/compare/", lang: "it" },
];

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

function safeJsonString(value) {
  return JSON.stringify(String(value ?? ""))
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function formatIsoDate(rawDate) {
  if (typeof rawDate !== "string") return null;
  const match = rawDate.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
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
          byName.set(a.name, {
            name: a.name,
            url: safeUrl,
            size: typeof a.size === "number" ? a.size : null,
          });
        }
      }
    }
  } else if (rel.assets && typeof rel.assets === "object") {
    for (const item of Object.values(rel.assets)) {
      if (
        item &&
        typeof item.name === "string" &&
        typeof item.url === "string" &&
        item.available !== false
      ) {
        const safeUrl = sanitizeGitHubUrl(item.url, "");
        if (safeUrl) {
          byName.set(item.name, {
            name: item.name,
            url: safeUrl,
            size: typeof item.size === "number" ? item.size : null,
          });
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

function updateJsonLdMetadata(html, release) {
  const safeVersionJson = safeJsonString(release.version);
  const safeReleaseUrlJson = safeJsonString(sanitizeGitHubUrl(release.releaseUrl));
  const isoDate = formatIsoDate(release.publishedAt);

  return html.replace(
    /(<script\b[^>]*type="application\/ld\+json"[^>]*>)([\s\S]*?)(<\/script>)/gi,
    (_, open, body, close) => {
      let nextBody = body.replace(
        /("softwareVersion"\s*:\s*)"(?:[^"\\]|\\.)*"/g,
        (__, prefix) => `${prefix}${safeVersionJson}`,
      );
      nextBody = nextBody.replace(
        /("releaseNotes"\s*:\s*)"(?:[^"\\]|\\.)*"/g,
        (__, prefix) => `${prefix}${safeReleaseUrlJson}`,
      );
      if (isoDate) {
        const safeDateJson = safeJsonString(isoDate);
        nextBody = nextBody.replace(
          /("dateModified"\s*:\s*)"(?:[^"\\]|\\.)*"/g,
          (__, prefix) => `${prefix}${safeDateJson}`,
        );
      }
      return `${open}${nextBody}${close}`;
    },
  );
}

export function updateHtmlWithRelease(html, release, { locale, recentReleasesHtml } = {}) {
  let out = updateJsonLdMetadata(html, release);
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

export function updateLlmsTxtWithRelease(content, release) {
  const isoDate = formatIsoDate(release.publishedAt);
  const versionLabel = isoDate ? `${release.tag} (${isoDate})` : release.tag;
  const safeReleaseUrl = sanitizeGitHubUrl(release.releaseUrl);

  let out = content.replace(
    /(<!-- AUTO:LLMS_VERSION -->)[\s\S]*?(<!-- \/AUTO:LLMS_VERSION -->)/,
    (_, start, end) => `${start}${versionLabel}${end}`,
  );
  out = out.replace(
    /(<!-- AUTO:LLMS_RELEASE_URL -->)[\s\S]*?(<!-- \/AUTO:LLMS_RELEASE_URL -->)/,
    (_, start, end) => `${start}${safeReleaseUrl}${end}`,
  );

  const startPos = out.indexOf(LLMS_DOWNLOADS_START);
  const endPos = out.indexOf(LLMS_DOWNLOADS_END);
  if (startPos !== -1 && endPos !== -1 && endPos > startPos) {
    const lines = [];
    for (const [key, label] of LLMS_ASSET_LABELS) {
      const asset = release.assets[key];
      if (!asset) continue;
      const url = sanitizeGitHubUrl(asset.url, safeReleaseUrl);
      const sizeSuffix = asset.size ? ` (${formatBytes(asset.size, "en")})` : "";
      lines.push(`- **${label}:** ${url}${sizeSuffix}`);
    }
    const startIdx = startPos + LLMS_DOWNLOADS_START.length;
    out = `${out.slice(0, startIdx)}\n${lines.join("\n")}\n${out.slice(endPos)}`;
  }

  return out;
}

export function renderLegacyRedirectHtml({ targetUrl, lang = "en" }) {
  const safeTarget = escapeHtml(targetUrl);
  const jsonTarget = safeJsonString(targetUrl);
  const isIt = lang === "it";
  const title = isIt ? "Reindirizzamento a Gitilla…" : "Redirecting to Gitilla…";
  const bodyText = isIt
    ? `Questa pagina è stata spostata su <a href="${safeTarget}">${safeTarget}</a>.`
    : `This page has moved to <a href="${safeTarget}">${safeTarget}</a>.`;

  return `<!doctype html>
<html lang="${isIt ? "it" : "en"}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <meta name="robots" content="noindex, follow" />
    <link rel="canonical" href="${safeTarget}" />
    <meta http-equiv="refresh" content="0; url=${safeTarget}" />
    <script>
      (function () {
        var target = ${jsonTarget};
        window.location.replace(target + window.location.search + window.location.hash);
      })();
    </script>
  </head>
  <body>
    <p>${bodyText}</p>
  </body>
</html>
`;
}

function parseArgs(argv) {
  const args = { releaseJson: null, baseUrl: null, emitLegacyRedirects: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--release-json" && argv[i + 1]) args.releaseJson = argv[++i];
    else if (argv[i] === "--base-url" && argv[i + 1]) args.baseUrl = argv[++i];
    else if (argv[i] === "--emit-legacy-redirects") args.emitLegacyRedirects = true;
  }
  return args;
}

export function syncWebsite({
  rootDir,
  releasePayload = null,
  baseUrl = null,
  emitLegacyRedirects = false,
} = {}) {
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

  const normalizedBase = baseUrl ? baseUrl.replace(/\/+$/, "") : "";
  const rewriteBase = (text) =>
    normalizedBase && normalizedBase !== DEFAULT_BASE_URL
      ? text.replaceAll(DEFAULT_BASE_URL, normalizedBase)
      : text;

  const homePages = [
    { relPath: join("website", "index.html"), locale: "en" },
    { relPath: join("website", "it", "index.html"), locale: "it" },
  ];

  for (const page of homePages) {
    const fullPath = join(root, page.relPath);
    const html = readFileSync(fullPath, "utf8");
    const recentHtml = renderRecentReleasesHtml(publishedChangelog, {
      locale: page.locale,
      limit: 4,
    });
    const next = rewriteBase(
      updateHtmlWithRelease(html, release, {
        locale: page.locale,
        recentReleasesHtml: recentHtml,
      }),
    );
    writeFileSync(fullPath, next, "utf8");
  }

  const secondaryPages = [
    { relPath: join("website", "compare", "index.html"), locale: "en" },
    { relPath: join("website", "it", "compare", "index.html"), locale: "it" },
  ];

  for (const page of secondaryPages) {
    const fullPath = join(root, page.relPath);
    if (!existsSync(fullPath)) continue;
    const html = readFileSync(fullPath, "utf8");
    const next = rewriteBase(updateHtmlWithRelease(html, release, { locale: page.locale }));
    writeFileSync(fullPath, next, "utf8");
  }

  const llmsPath = join(root, "website", "llms.txt");
  if (existsSync(llmsPath)) {
    const llmsContent = readFileSync(llmsPath, "utf8");
    writeFileSync(llmsPath, rewriteBase(updateLlmsTxtWithRelease(llmsContent, release)), "utf8");
  }

  const sitemapPath = join(root, "website", "sitemap.xml");
  if (existsSync(sitemapPath)) {
    let sitemapContent = readFileSync(sitemapPath, "utf8");
    const isoDate = formatIsoDate(release.publishedAt);
    if (isoDate) {
      sitemapContent = sitemapContent.replace(
        /<lastmod>[^<]*<\/lastmod>/g,
        () => `<lastmod>${isoDate}</lastmod>`,
      );
    }
    writeFileSync(sitemapPath, rewriteBase(sitemapContent), "utf8");
  }

  const robotsPath = join(root, "website", "robots.txt");
  if (existsSync(robotsPath)) {
    const robotsContent = readFileSync(robotsPath, "utf8");
    writeFileSync(robotsPath, rewriteBase(robotsContent), "utf8");
  }

  let legacyRedirectsEmitted = 0;
  if (emitLegacyRedirects) {
    const targetBase = normalizedBase || "https://gitilla.github.io";
    for (const route of LEGACY_REDIRECT_ROUTES) {
      const targetUrl = `${targetBase}${route.toPath}`;
      const destPath = join(root, "website", route.fromRel);
      mkdirSync(dirname(destPath), { recursive: true });
      writeFileSync(destPath, renderLegacyRedirectHtml({ targetUrl, lang: route.lang }), "utf8");
      legacyRedirectsEmitted += 1;
    }
  }

  return {
    release,
    recentCount: Math.min(
      publishedChangelog.filter((r) => r.sections.some((s) => s.items.length > 0)).length,
      4,
    ),
    legacyRedirectsEmitted,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { releaseJson, baseUrl, emitLegacyRedirects } = parseArgs(process.argv.slice(2));
  const payload = releaseJson ? JSON.parse(readFileSync(releaseJson, "utf8")) : null;
  const result = syncWebsite({ releasePayload: payload, baseUrl, emitLegacyRedirects });
  if (result.release.missingKeys.length > 0) {
    console.warn(
      `Warning: release ${result.release.tag} is missing ${result.release.missingKeys.length} installer(s): ${result.release.missingKeys.join(", ")}`,
    );
  }
  const redirectNote =
    result.legacyRedirectsEmitted > 0
      ? `, ${result.legacyRedirectsEmitted} legacy /gitilla/ redirects`
      : "";
  console.log(
    `Synced website for ${result.release.tag} (${result.release.matched}/7 assets, ${result.recentCount} recent releases${redirectNote}).`,
  );
}
