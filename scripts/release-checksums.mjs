#!/usr/bin/env node
// Generates, merges, and verifies canonical SHA256SUMS.txt manifests for Gitilla GitHub Releases.
//
// Usage:
//   node scripts/release-checksums.mjs generate <assets-dir> [--output <SHA256SUMS.txt>] [--allow-empty]
//   node scripts/release-checksums.mjs from-paths (--paths-json <json-array> | --paths-env <ENV_VAR>) [--extra-path <file>]... [--target <rust-triple>] [--version <semver-or-tag>] [--output <file>]
//   node scripts/release-checksums.mjs verify <assets-dir> --checksums <SHA256SUMS.txt> [--ignore-missing]

import { createHash } from "node:crypto";
import {
  createReadStream,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CHECKSUM_FILENAME = "SHA256SUMS.txt";
export const COSIGN_BUNDLE_FILENAME = "SHA256SUMS.txt.sigstore.json";
export const LATEST_JSON_FILENAME = "latest.json";

const UPDATER_PLATFORM_RULES = [
  {
    keys: ["darwin-aarch64", "darwin-aarch64-app"],
    required: true,
    match: (name) => name.endsWith("_aarch64.app.tar.gz"),
  },
  {
    keys: ["darwin-x86_64", "darwin-x86_64-app"],
    required: true,
    match: (name) => name.endsWith("_x64.app.tar.gz"),
  },
  {
    keys: ["linux-x86_64", "linux-x86_64-appimage"],
    required: true,
    match: (name) => name.endsWith("_amd64.AppImage"),
  },
  {
    keys: ["linux-x86_64-deb"],
    required: false,
    match: (name) => name.endsWith("_amd64.deb"),
  },
  {
    keys: ["linux-x86_64-rpm"],
    required: false,
    match: (name) => name.endsWith(".x86_64.rpm"),
  },
  {
    keys: ["windows-x86_64", "windows-x86_64-msi"],
    required: true,
    match: (name) => name.endsWith("_en-US.msi"),
    fallbackMatch: (name) => name.endsWith(".msi"),
  },
  {
    keys: ["windows-x86_64-nsis"],
    required: false,
    match: (name) => name.endsWith("-setup.exe"),
  },
];

const CHECKSUM_LINE_RE = /^([0-9a-fA-F]{64}) [ *](.+)$/;

const TARGET_ARCH_MAP = {
  "aarch64-apple-darwin": "aarch64",
  "x86_64-apple-darwin": "x64",
  "x86_64-pc-windows-msvc": "x64",
  "x86_64-unknown-linux-gnu": "amd64",
};

export function isSafeAssetFilename(name) {
  if (typeof name !== "string" || name.length === 0) return false;
  if (name.trim() !== name) return false;
  if (name === "." || name === ".." || name.startsWith(".")) return false;
  if (/[\\/:]/.test(name) || /[\x00-\x1f\x7f]/.test(name)) return false;
  return true;
}

/**
 * Returns true if a GitHub Release asset should be included in SHA256SUMS.txt.
 * Excludes the checksum manifest itself and any detached signature/attestation bundles
 * produced by the release finalization job so re-runs stay idempotent.
 */
export function shouldIncludeInChecksums(filename) {
  if (!isSafeAssetFilename(filename)) return false;
  if (filename === CHECKSUM_FILENAME) return false;
  if (filename.startsWith(`${CHECKSUM_FILENAME}.`)) return false;
  if (filename.endsWith(".sigstore.json") || filename.endsWith(".intoto.jsonl")) return false;
  return true;
}

/**
 * Maps a locally built Tauri artifact path to the exact GitHub Release asset name
 * uploaded by tauri-apps/tauri-action@v1 (release mode).
 */
export function normalizeReleaseAssetName(filePath, target = "", version = "") {
  const base = basename(String(filePath ?? ""));
  if (!isSafeAssetFilename(base)) {
    throw new Error(`Unsafe artifact filename: ${filePath}`);
  }

  for (const ext of [".app.tar.gz.sig", ".app.tar.gz"]) {
    if (base.endsWith(ext)) {
      const arch = TARGET_ARCH_MAP[target];
      if (!arch) {
        throw new Error(
          `Cannot determine macOS updater arch for "${base}" with target "${target}"`,
        );
      }
      const normalizedVersion = String(version ?? "")
        .trim()
        .replace(/^v/i, "");
      if (!normalizedVersion) {
        throw new Error(`Cannot determine macOS updater version for "${base}" (pass --version)`);
      }
      if (!isSafeAssetFilename(normalizedVersion)) {
        throw new Error(`Unsafe release version: ${version}`);
      }
      const stem = base.slice(0, -ext.length);
      const suffix = `_${normalizedVersion}_${arch}`;
      if (stem.endsWith(suffix)) {
        return base;
      }
      return `${stem}${suffix}${ext}`;
    }
  }

  return base;
}

/**
 * Streams a regular (non-symlink) file and returns its lowercase 64-character hex SHA-256 digest.
 */
export function sha256File(filePath, { allowEmptyFiles = false } = {}) {
  const stat = lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) {
    throw new Error(`Expected regular file (non-symlink): ${filePath}`);
  }
  if (!allowEmptyFiles && stat.size === 0) {
    throw new Error(`Refusing to checksum 0-byte release asset: ${filePath}`);
  }

  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("error", rejectPromise);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolvePromise(hash.digest("hex")));
  });
}

/**
 * Formats entries as canonical GNU/BSD-compatible SHA256SUMS.txt (`<sha256>  <filename>\n`),
 * sorted deterministically by ASCII/code-point filename order.
 */
export function formatChecksums(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("Cannot format an empty checksum manifest");
  }
  const seen = new Set();
  const sorted = [...entries].sort((a, b) =>
    a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0,
  );
  for (const entry of sorted) {
    if (!isSafeAssetFilename(entry.filename)) {
      throw new Error(`Unsafe asset filename: ${entry.filename}`);
    }
    if (!/^[0-9a-f]{64}$/.test(entry.sha256)) {
      throw new Error(`Invalid SHA-256 digest for "${entry.filename}": ${entry.sha256}`);
    }
    if (seen.has(entry.filename)) {
      throw new Error(`Duplicate checksum entry for "${entry.filename}"`);
    }
    seen.add(entry.filename);
  }
  return `${sorted.map((entry) => `${entry.sha256}  ${entry.filename}`).join("\n")}\n`;
}

/**
 * Generates canonical SHA256SUMS.txt content from regular files in a directory.
 */
export async function generateChecksums(
  dirPath,
  { filter = shouldIncludeInChecksums, allowEmptyFiles = false } = {},
) {
  const names = readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && filter(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (names.length === 0) {
    throw new Error(`No eligible release assets found in ${dirPath}`);
  }

  const entries = [];
  for (const filename of names) {
    const fullPath = join(dirPath, filename);
    const stat = lstatSync(fullPath);
    const sha256 = await sha256File(fullPath, { allowEmptyFiles });
    entries.push({ filename, sha256, size: stat.size });
  }

  return { content: formatChecksums(entries), entries };
}

/**
 * Generates canonical SHA256SUMS.txt content directly from an explicit list of built artifact paths
 * on a build runner, normalizing macOS updater archive names to match GitHub Release asset names.
 */
export async function generateChecksumsFromPaths(
  artifactPaths,
  { target = "", version = "", allowEmptyFiles = false } = {},
) {
  if (!Array.isArray(artifactPaths) || artifactPaths.length === 0) {
    throw new Error("No artifact paths provided");
  }

  const seen = new Set();
  const entries = [];
  for (const rawPath of artifactPaths) {
    if (typeof rawPath !== "string" || !rawPath.trim()) {
      throw new Error(`Invalid artifact path: ${String(rawPath)}`);
    }
    const fullPath = resolve(rawPath);
    const stat = lstatSync(fullPath, { throwIfNoEntry: false });
    if (!stat) {
      throw new Error(`Built artifact is missing: ${fullPath}`);
    }
    // tauri-action emits macOS .app bundle directories in artifactPaths before splicing them out
    // prior to GitHub Release upload; skip .app directories while still rejecting all other dirs/symlinks.
    if (stat.isDirectory() && fullPath.endsWith(".app")) {
      continue;
    }
    if (!stat.isFile()) {
      throw new Error(`Built artifact is not a regular file: ${fullPath}`);
    }
    const filename = normalizeReleaseAssetName(fullPath, target, version);
    if (!shouldIncludeInChecksums(filename)) continue;
    if (seen.has(filename)) {
      throw new Error(`Duplicate release asset name "${filename}" produced by target "${target}"`);
    }
    seen.add(filename);
    const sha256 = await sha256File(fullPath, { allowEmptyFiles });
    entries.push({ filename, sha256, size: stat.size });
  }

  if (entries.length === 0) {
    throw new Error(`No eligible built artifacts found for target "${target}"`);
  }

  entries.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
  return { content: formatChecksums(entries), entries };
}

/**
 * Parses a SHA256SUMS.txt manifest into a Map<filename, lowercaseSha256>.
 */
export function parseChecksums(content) {
  const lines = String(content ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  const parsed = new Map();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;

    const match = CHECKSUM_LINE_RE.exec(line);
    if (!match) {
      throw new Error(`Invalid checksum entry at line ${i + 1}: ${line}`);
    }
    const digest = match[1].toLowerCase();
    const filename = match[2];
    if (!isSafeAssetFilename(filename)) {
      throw new Error(`Unsafe asset filename at line ${i + 1}: ${filename}`);
    }
    if (parsed.has(filename)) {
      throw new Error(`Duplicate checksum entry for "${filename}" at line ${i + 1}`);
    }
    parsed.set(filename, digest);
  }

  if (parsed.size === 0) {
    throw new Error("Checksum manifest contains no entries");
  }

  return parsed;
}

/**
 * Merges multiple per-target checksum manifests into one Map<filename, sha256>,
 * rejecting duplicate filenames across build targets.
 */
export function mergeChecksums(manifestContents) {
  if (!Array.isArray(manifestContents) || manifestContents.length === 0) {
    throw new Error("No checksum manifests provided to merge");
  }
  const merged = new Map();
  for (const content of manifestContents) {
    const parsed = parseChecksums(content);
    for (const [filename, digest] of parsed.entries()) {
      if (merged.has(filename)) {
        throw new Error(`Duplicate artifact "${filename}" across build target manifests`);
      }
      merged.set(filename, digest);
    }
  }
  return merged;
}

function matchesPlatformAsset(platformKey, filename) {
  if (platformKey.startsWith("darwin-aarch64")) {
    return filename.endsWith("_aarch64.app.tar.gz");
  }
  if (platformKey.startsWith("darwin-x86_64")) {
    return filename.endsWith("_x64.app.tar.gz");
  }
  if (platformKey.startsWith("windows-x86_64")) {
    return filename.endsWith(".msi") || filename.endsWith("-setup.exe");
  }
  if (platformKey.startsWith("linux-x86_64")) {
    return filename.endsWith(".AppImage") || filename.endsWith(".deb") || filename.endsWith(".rpm");
  }
  return true;
}

/**
 * Builds a deterministic Tauri updater latest.json manifest from verified release assets
 * and .sig files on disk using canonical public GitHub Release download URLs
 * (avoiding tauri-action@v1 API asset URLs and parallel matrix upload races).
 */
export function buildLatestJson({
  owner,
  repo,
  tag,
  expectedAssets,
  assetsDir,
  notes = "",
  pubDate = new Date().toISOString(),
}) {
  const version = String(tag ?? "")
    .trim()
    .replace(/^v/i, "");
  if (!version) {
    throw new Error(`Invalid release tag for latest.json: "${tag}"`);
  }
  if (!assetsDir) {
    throw new Error("buildLatestJson requires assetsDir");
  }

  const assetNames = [
    ...(expectedAssets instanceof Set ? expectedAssets : new Set(expectedAssets)),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const assetSet = new Set(assetNames);
  const baseUrl = `https://github.com/${owner}/${repo}/releases/download/${tag}`;
  const platforms = {};
  const requiredPlatforms = [];

  for (const rule of UPDATER_PLATFORM_RULES) {
    let matches = assetNames.filter(rule.match);
    if (matches.length === 0 && rule.fallbackMatch) {
      matches = assetNames.filter(rule.fallbackMatch);
    }
    if (matches.length > 1) {
      throw new Error(`Ambiguous updater assets for "${rule.keys[0]}": ${matches.join(", ")}`);
    }
    if (matches.length === 0) {
      if (rule.required) {
        throw new Error(`Missing required updater asset for "${rule.keys[0]}"`);
      }
      continue;
    }

    const filename = matches[0];
    const sigName = `${filename}.sig`;
    if (!assetSet.has(sigName)) {
      throw new Error(`Missing verified signature asset "${sigName}" for "${filename}"`);
    }
    const sigPath = join(assetsDir, sigName);
    const sigStat = lstatSync(sigPath, { throwIfNoEntry: false });
    if (!sigStat || !sigStat.isFile()) {
      throw new Error(`Missing verified signature file on disk: ${sigPath}`);
    }
    const signature = readFileSync(sigPath, "utf8").trim();
    if (!signature) {
      throw new Error(`Empty signature file on disk: ${sigPath}`);
    }

    const url = `${baseUrl}/${filename}`;
    for (const key of rule.keys) {
      platforms[key] = { signature, url };
    }
    if (rule.required) {
      requiredPlatforms.push(rule.keys[0]);
    }
  }

  const json = `${JSON.stringify({ version, notes, pub_date: pubDate, platforms }, null, 2)}\n`;
  validateLatestJson(json, {
    owner,
    repo,
    tag,
    expectedAssets: assetSet,
    assetsDir,
    requiredPlatforms,
  });
  return json;
}

/**
 * Validates Tauri's merged latest.json updater manifest against this release's tag,
 * required platforms, immutable built release asset filenames, and verified .sig files on disk.
 */
export function validateLatestJson(
  rawJson,
  { owner, repo, tag, expectedAssets, assetsDir = null, requiredPlatforms = [] },
) {
  let data;
  try {
    data = JSON.parse(String(rawJson ?? ""));
  } catch (error) {
    throw new Error(
      `latest.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const expectedVersion = String(tag ?? "").replace(/^v/i, "");
  if (!data || typeof data !== "object" || data.version !== expectedVersion) {
    throw new Error(`latest.json version "${data?.version}" does not match release tag "${tag}"`);
  }

  if (
    !data.platforms ||
    typeof data.platforms !== "object" ||
    Object.keys(data.platforms).length === 0
  ) {
    throw new Error("latest.json contains no platform entries");
  }

  for (const requiredKey of requiredPlatforms) {
    if (!Object.prototype.hasOwnProperty.call(data.platforms, requiredKey)) {
      throw new Error(`latest.json is missing required platform "${requiredKey}"`);
    }
  }

  const expectedPrefix = `https://github.com/${owner}/${repo}/releases/download/${tag}/`;
  const assetSet = expectedAssets instanceof Set ? expectedAssets : new Set(expectedAssets);

  for (const [platformKey, entry] of Object.entries(data.platforms)) {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.url !== "string" ||
      typeof entry.signature !== "string" ||
      !entry.signature.trim()
    ) {
      throw new Error(`latest.json entry "${platformKey}" is missing url or signature`);
    }
    if (!entry.url.startsWith(expectedPrefix)) {
      throw new Error(
        `latest.json URL for "${platformKey}" does not point to ${expectedPrefix}: ${entry.url}`,
      );
    }
    const filename = entry.url.slice(expectedPrefix.length);
    if (!isSafeAssetFilename(filename) || !assetSet.has(filename)) {
      throw new Error(
        `latest.json URL for "${platformKey}" references unverified asset "${filename}"`,
      );
    }
    if (!matchesPlatformAsset(platformKey, filename)) {
      throw new Error(
        `latest.json platform "${platformKey}" points to mismatched asset "${filename}"`,
      );
    }

    if (assetsDir) {
      const sigName = `${filename}.sig`;
      if (!assetSet.has(sigName)) {
        throw new Error(
          `latest.json entry "${platformKey}" has no verified signature asset "${sigName}"`,
        );
      }
      const sigPath = join(assetsDir, sigName);
      const sigStat = lstatSync(sigPath, { throwIfNoEntry: false });
      if (!sigStat || !sigStat.isFile()) {
        throw new Error(`Missing verified signature file on disk: ${sigPath}`);
      }
      const expectedSig = readFileSync(sigPath, "utf8").trim();
      if (entry.signature.trim() !== expectedSig) {
        throw new Error(
          `latest.json signature for "${platformKey}" does not match verified "${sigName}"`,
        );
      }
    }
  }

  return data;
}

/**
 * Verifies regular (non-symlink) files in `dirPath` against a SHA256SUMS.txt manifest.
 */
export async function verifyChecksums(
  dirPath,
  checksumsPath,
  { requireAllPresent = true, allowEmptyFiles = false } = {},
) {
  const manifest = parseChecksums(readFileSync(checksumsPath, "utf8"));
  const verified = [];
  const missing = [];
  const mismatched = [];
  const invalid = [];

  for (const [filename, expected] of manifest.entries()) {
    const fullPath = join(dirPath, filename);
    const stat = lstatSync(fullPath, { throwIfNoEntry: false });
    if (!stat) {
      missing.push(filename);
      continue;
    }
    if (!stat.isFile()) {
      invalid.push({ filename, reason: stat.isSymbolicLink() ? "symlink" : "not a regular file" });
      continue;
    }
    if (!allowEmptyFiles && stat.size === 0) {
      invalid.push({ filename, reason: "empty file" });
      continue;
    }
    const actual = await sha256File(fullPath, { allowEmptyFiles });
    if (actual === expected) {
      verified.push(filename);
    } else {
      mismatched.push({ filename, expected, actual });
    }
  }

  const ok =
    invalid.length === 0 &&
    mismatched.length === 0 &&
    (requireAllPresent ? missing.length === 0 : verified.length > 0);

  return { ok, verified, missing, mismatched, invalid };
}

function requireOptionValue(argv, index, flagName) {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flagName}`);
  }
  return value;
}

function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  if (!command || command.startsWith("--")) {
    throw new Error("Missing subcommand (expected: generate, from-paths, or verify)");
  }

  if (command === "generate") {
    const dirArg = rest[0];
    if (!dirArg || dirArg.startsWith("--")) {
      throw new Error("generate requires <assets-dir> as its first argument");
    }
    const opts = { command, dirArg, output: null, allowEmptyFiles: false };
    for (let i = 1; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === "--output") {
        opts.output = requireOptionValue(rest, i, "--output");
        i += 1;
      } else if (arg === "--allow-empty") {
        opts.allowEmptyFiles = true;
      } else {
        throw new Error(`Unknown argument for generate: ${arg}`);
      }
    }
    return opts;
  }

  if (command === "from-paths") {
    const opts = {
      command,
      pathsJson: null,
      pathsEnv: null,
      extraPaths: [],
      target: "",
      version: "",
      output: null,
      allowEmptyFiles: false,
    };
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === "--paths-json") {
        opts.pathsJson = requireOptionValue(rest, i, "--paths-json");
        i += 1;
      } else if (arg === "--paths-env") {
        opts.pathsEnv = requireOptionValue(rest, i, "--paths-env");
        i += 1;
      } else if (arg === "--extra-path") {
        opts.extraPaths.push(requireOptionValue(rest, i, "--extra-path"));
        i += 1;
      } else if (arg === "--target") {
        opts.target = requireOptionValue(rest, i, "--target");
        i += 1;
      } else if (arg === "--version") {
        opts.version = requireOptionValue(rest, i, "--version");
        i += 1;
      } else if (arg === "--output") {
        opts.output = requireOptionValue(rest, i, "--output");
        i += 1;
      } else if (arg === "--allow-empty") {
        opts.allowEmptyFiles = true;
      } else {
        throw new Error(`Unknown argument for from-paths: ${arg}`);
      }
    }
    if (Boolean(opts.pathsJson) === Boolean(opts.pathsEnv)) {
      throw new Error(
        "from-paths requires exactly one of --paths-json <json-array> or --paths-env <ENV_VAR>",
      );
    }
    return opts;
  }

  if (command === "verify") {
    const dirArg = rest[0];
    if (!dirArg || dirArg.startsWith("--")) {
      throw new Error("verify requires <assets-dir> as its first argument");
    }
    const opts = { command, dirArg, checksums: null, ignoreMissing: false, allowEmptyFiles: false };
    for (let i = 1; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === "--checksums") {
        opts.checksums = requireOptionValue(rest, i, "--checksums");
        i += 1;
      } else if (arg === "--ignore-missing") {
        opts.ignoreMissing = true;
      } else if (arg === "--allow-empty") {
        opts.allowEmptyFiles = true;
      } else {
        throw new Error(`Unknown argument for verify: ${arg}`);
      }
    }
    return opts;
  }

  throw new Error(`Unknown command: ${command}`);
}

async function runCli(argv) {
  const opts = parseCliArgs(argv);

  if (opts.command === "generate") {
    const dirPath = resolve(opts.dirArg);
    const { content, entries } = await generateChecksums(dirPath, {
      allowEmptyFiles: opts.allowEmptyFiles,
    });
    if (opts.output) {
      const outPath = resolve(opts.output);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, content, "utf8");
      console.log(`Wrote ${entries.length} SHA-256 checksums to ${outPath}`);
    } else {
      process.stdout.write(content);
    }
    return;
  }

  if (opts.command === "from-paths") {
    const rawJson = opts.pathsEnv ? process.env[opts.pathsEnv] : opts.pathsJson;
    if (!rawJson) {
      throw new Error(
        opts.pathsEnv
          ? `Environment variable "${opts.pathsEnv}" is empty or unset`
          : "Missing --paths-json value",
      );
    }
    let parsedPaths;
    try {
      parsedPaths = JSON.parse(rawJson);
    } catch (error) {
      throw new Error(
        `Invalid JSON for artifact paths: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!Array.isArray(parsedPaths)) {
      throw new Error("Artifact paths JSON must be an array");
    }
    const { content, entries } = await generateChecksumsFromPaths(
      [...parsedPaths, ...opts.extraPaths],
      {
        target: opts.target,
        version: opts.version,
        allowEmptyFiles: opts.allowEmptyFiles,
      },
    );
    if (opts.output) {
      const outPath = resolve(opts.output);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, content, "utf8");
      console.log(`Wrote ${entries.length} built SHA-256 checksums to ${outPath}`);
    } else {
      process.stdout.write(content);
    }
    return;
  }

  if (opts.command === "verify") {
    const dirPath = resolve(opts.dirArg);
    const checksumsPath = resolve(opts.checksums ?? join(dirPath, CHECKSUM_FILENAME));
    const result = await verifyChecksums(dirPath, checksumsPath, {
      requireAllPresent: !opts.ignoreMissing,
      allowEmptyFiles: opts.allowEmptyFiles,
    });
    for (const filename of result.verified) {
      console.log(`OK: ${filename}`);
    }
    for (const filename of result.missing) {
      console.error(`MISSING: ${filename}`);
    }
    for (const item of result.invalid) {
      console.error(`INVALID: ${item.filename} (${item.reason})`);
    }
    for (const item of result.mismatched) {
      console.error(`MISMATCH: ${item.filename} (expected ${item.expected}, got ${item.actual})`);
    }
    if (!result.ok) {
      process.exit(1);
    }
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
