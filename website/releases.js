// Resolves Gitilla's latest GitHub Release assets with exact filename matching,
// TTL caching, and a bundled static fallback when GitHub's API is unavailable.

export const REPO = "gitilla/gitilla";
export const RELEASES_LATEST_URL = `https://github.com/${REPO}/releases/latest`;
export const RELEASES_ALL_URL = `https://github.com/${REPO}/releases`;
export const API_LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
export const INSTALL_SCRIPT_URL = `https://raw.githubusercontent.com/${REPO}/main/install.sh`;
export const INSTALL_SCRIPT_BLOB_URL = `https://github.com/${REPO}/blob/main/install.sh`;
export const INSTALL_COMMAND = `curl -fsSL ${INSTALL_SCRIPT_URL} | sh`;

const CACHE_KEY = "gitilla.website.latestRelease.v1";
const CACHE_TTL_MS = 30 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4500;

export function expectedAssetNames(version) {
  return {
    macosArm64: `Gitilla_${version}_aarch64.dmg`,
    macosX64: `Gitilla_${version}_x64.dmg`,
    windowsExe: `Gitilla_${version}_x64-setup.exe`,
    windowsMsi: `Gitilla_${version}_x64_en-US.msi`,
    linuxDeb: `Gitilla_${version}_amd64.deb`,
    linuxRpm: `Gitilla-${version}-1.x86_64.rpm`,
    linuxAppImage: `Gitilla_${version}_amd64.AppImage`,
  };
}

export function formatBytes(bytes, locale = "en") {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = (bytes / 1_000_000).toFixed(1);
  return `${locale.startsWith("it") ? mb.replace(".", ",") : mb} MB`;
}

export function parseGitHubRelease(payload) {
  if (!payload || typeof payload !== "object") return null;
  const tag = typeof payload.tag_name === "string" ? payload.tag_name.trim() : "";
  if (!tag) return null;
  const version = tag.replace(/^v/i, "");
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) return null;

  const rawAssets = Array.isArray(payload.assets) ? payload.assets : [];
  const byExactName = new Map();
  for (const item of rawAssets) {
    if (
      item &&
      typeof item.name === "string" &&
      typeof item.browser_download_url === "string" &&
      item.browser_download_url.startsWith("https://github.com/")
    ) {
      byExactName.set(item.name, {
        name: item.name,
        url: item.browser_download_url,
        size: typeof item.size === "number" ? item.size : null,
      });
    }
  }

  const releaseUrl =
    typeof payload.html_url === "string" && payload.html_url.startsWith("https://github.com/")
      ? payload.html_url
      : `${RELEASES_ALL_URL}/tag/${encodeURIComponent(tag)}`;

  const expected = expectedAssetNames(version);
  const assets = {};
  let matchedCount = 0;

  for (const [key, filename] of Object.entries(expected)) {
    const found = byExactName.get(filename);
    if (found) {
      assets[key] = { ...found, available: true };
      matchedCount += 1;
    } else {
      // Never silently substitute another architecture; fall back to the release page.
      assets[key] = { name: filename, url: releaseUrl, size: null, available: false };
    }
  }

  // If the release has zero matching installers (e.g. mid-upload), prefer fallback data.
  if (matchedCount === 0) return null;

  return {
    tag,
    version,
    publishedAt: typeof payload.published_at === "string" ? payload.published_at : null,
    releaseUrl,
    assets,
  };
}

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed.cachedAt !== "number" ||
      Date.now() - parsed.cachedAt > CACHE_TTL_MS ||
      !parsed.data?.version
    ) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function writeCache(data) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ cachedAt: Date.now(), data }));
  } catch {
    // Ignore storage quota or private mode failures.
  }
}

export async function loadFallbackRelease() {
  const url = new URL("./release-fallback.json", import.meta.url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Fallback release HTTP ${res.status}`);
  const data = await res.json();
  const assets = {};
  for (const [key, item] of Object.entries(data.assets ?? {})) {
    assets[key] = { ...item, available: item.available !== false };
  }
  return {
    tag: data.tag,
    version: data.version,
    publishedAt: data.publishedAt ?? null,
    releaseUrl: data.releaseUrl ?? RELEASES_LATEST_URL,
    assets,
    source: "fallback",
  };
}

export async function resolveLatestRelease() {
  const cached = readCache();
  if (cached) return { ...cached, source: "cache" };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(API_LATEST_URL, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    if (res.ok) {
      const payload = await res.json();
      const parsed = parseGitHubRelease(payload);
      if (parsed) {
        writeCache(parsed);
        return { ...parsed, source: "live" };
      }
    }
  } catch {
    // Network error, timeout, or CORS/offline — fall back cleanly.
  } finally {
    clearTimeout(timer);
  }

  return loadFallbackRelease();
}

export async function detectVisitorPlatform() {
  const ua = navigator.userAgent || "";
  const platform = navigator.userAgentData?.platform || navigator.platform || "";
  const combined = `${platform} ${ua}`.toLowerCase();

  const isMobile = /iphone|ipad|ipod|android/.test(combined);
  if (isMobile) {
    return { os: "unknown", arch: "unknown", archCertain: false, isMobile: true };
  }

  let os = "unknown";
  if (/mac|darwin/.test(combined)) os = "macos";
  else if (/win/.test(combined)) os = "windows";
  else if (/linux|x11/.test(combined)) os = "linux";

  let arch = "unknown";
  let archCertain = false;

  // High-entropy Client Hints when available (Chromium on macOS/Windows/Linux).
  if (typeof navigator.userAgentData?.getHighEntropyValues === "function") {
    try {
      const hints = await navigator.userAgentData.getHighEntropyValues(["architecture"]);
      const rawArch = String(hints.architecture || "").toLowerCase();
      if (rawArch.includes("arm")) {
        arch = "arm64";
        archCertain = true;
      } else if (rawArch === "x86" || rawArch.includes("64")) {
        arch = "x64";
        // macOS browsers can still report x86 under Rosetta; keep macOS x64 non-exclusive.
        archCertain = os !== "macos";
      }
    } catch {
      // Ignore denied client hints.
    }
  }

  // On macOS, Safari/Firefox report "MacIntel" on Apple Silicon as well, so never assume Intel.
  if (os === "macos" && arch === "unknown") {
    arch = "arm64";
    archCertain = false;
  } else if ((os === "windows" || os === "linux") && arch === "unknown") {
    arch = "x64";
    archCertain = true;
  }

  return { os, arch, archCertain, isMobile: false };
}
