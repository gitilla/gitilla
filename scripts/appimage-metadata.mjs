#!/usr/bin/env node
// Generates and verifies AppImage update metadata (ELF .upd_info, X-AppImage-* desktop entry,
// and .AppImage.zsync delta update files) for Gitilla Linux releases.
//
// Usage:
//   node scripts/appimage-metadata.mjs update-info [--owner gitilla] [--repo gitilla] [--arch amd64]
//   node scripts/appimage-metadata.mjs generate-zsync <appimage-path> [--output <zsync-path>]
//   node scripts/appimage-metadata.mjs verify <appimage-path> --version <semver> [--zsync <zsync-path>] [--owner gitilla] [--repo gitilla] [--arch x86_64]

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_OWNER = "gitilla";
export const DEFAULT_REPO = "gitilla";
export const DEFAULT_PRODUCT_NAME = "Gitilla";
export const DEFAULT_ARCH = "x86_64";
export const DEFAULT_CHANNEL = "latest";

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

const ARCH_TO_APPIMAGE_ASSET_ARCH = {
  x86_64: "amd64",
  amd64: "amd64",
  aarch64: "aarch64",
  arm64: "aarch64",
};

const ARCH_TO_DESKTOP_ARCH = {
  x86_64: "x86_64",
  amd64: "x86_64",
  aarch64: "aarch64",
  arm64: "aarch64",
};

function assertSafeSegment(value, label) {
  if (typeof value !== "string" || !SAFE_SEGMENT_RE.test(value) || value.includes("..")) {
    throw new Error(`Invalid ${label}: ${String(value)}`);
  }
  return value;
}

export function normalizeAssetArch(arch = DEFAULT_ARCH) {
  const mapped = ARCH_TO_APPIMAGE_ASSET_ARCH[String(arch ?? "").trim()];
  if (!mapped) {
    throw new Error(`Unsupported AppImage architecture: ${String(arch)}`);
  }
  return mapped;
}

export function normalizeDesktopArch(arch = DEFAULT_ARCH) {
  const mapped = ARCH_TO_DESKTOP_ARCH[String(arch ?? "").trim()];
  if (!mapped) {
    throw new Error(`Unsupported desktop architecture: ${String(arch)}`);
  }
  return mapped;
}

/**
 * Builds the AppImage Type 2 update information string embedded in the ELF `.upd_info` section.
 */
export function buildUpdateInformation({
  owner = DEFAULT_OWNER,
  repo = DEFAULT_REPO,
  productName = DEFAULT_PRODUCT_NAME,
  arch = DEFAULT_ARCH,
  channel = DEFAULT_CHANNEL,
} = {}) {
  const safeOwner = assertSafeSegment(owner, "owner");
  const safeRepo = assertSafeSegment(repo, "repo");
  const safeProduct = assertSafeSegment(productName, "productName");
  const safeChannel = assertSafeSegment(channel, "channel");
  const assetArch = normalizeAssetArch(arch);
  return `gh-releases-zsync|${safeOwner}|${safeRepo}|${safeChannel}|${safeProduct}_*_${assetArch}.AppImage.zsync`;
}

export function expectedAppImageFilename(
  version,
  { productName = DEFAULT_PRODUCT_NAME, arch = DEFAULT_ARCH } = {},
) {
  const cleanVersion = assertSafeSegment(String(version ?? "").replace(/^v/i, ""), "version");
  const safeProduct = assertSafeSegment(productName, "productName");
  const assetArch = normalizeAssetArch(arch);
  return `${safeProduct}_${cleanVersion}_${assetArch}.AppImage`;
}

export function expectedZsyncFilename(appImageFilename) {
  const name = basename(String(appImageFilename ?? ""));
  if (!name.endsWith(".AppImage")) {
    throw new Error(`Expected an .AppImage filename, got: ${name}`);
  }
  return `${name}.zsync`;
}

/**
 * Parses keys from the `[Desktop Entry]` group of a freedesktop `.desktop` file.
 */
export function parseDesktopEntry(content) {
  const lines = String(content ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  const entries = new Map();
  let inDesktopEntry = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      inDesktopEntry = line === "[Desktop Entry]";
      continue;
    }
    if (!inDesktopEntry) continue;
    const eqIndex = rawLine.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = rawLine.slice(0, eqIndex).trim();
    const value = rawLine.slice(eqIndex + 1).trim();
    entries.set(key, value);
  }

  return entries;
}

/**
 * Validates that an AppImage `.desktop` entry contains the required freedesktop and X-AppImage-* metadata.
 */
export function validateAppImageDesktopEntry(
  content,
  {
    version,
    owner = DEFAULT_OWNER,
    repo = DEFAULT_REPO,
    productName = DEFAULT_PRODUCT_NAME,
    arch = DEFAULT_ARCH,
  } = {},
) {
  const cleanVersion = assertSafeSegment(String(version ?? "").replace(/^v/i, ""), "version");
  const safeOwner = assertSafeSegment(owner, "owner");
  const safeRepo = assertSafeSegment(repo, "repo");
  const safeProduct = assertSafeSegment(productName, "productName");
  const desktopArch = normalizeDesktopArch(arch);
  const expectedRepoUrl = `https://github.com/${safeOwner}/${safeRepo}`;

  const entries = parseDesktopEntry(content);
  const expectedPairs = [
    ["Type", "Application"],
    ["Name", safeProduct],
    ["X-AppImage-Homepage", expectedRepoUrl],
    ["X-AppImage-Name", safeProduct],
    ["X-AppImage-Version", cleanVersion],
    ["X-AppImage-Arch", desktopArch],
    ["X-AppImage-UpdateURL", expectedRepoUrl],
  ];

  const errors = [];
  if (!entries.get("Exec")) {
    errors.push("Missing Exec entry in [Desktop Entry]");
  }
  for (const [key, expectedValue] of expectedPairs) {
    const actualValue = entries.get(key);
    if (actualValue !== expectedValue) {
      errors.push(
        `Desktop entry ${key}: expected "${expectedValue}", got ${actualValue === undefined ? "<missing>" : `"${actualValue}"`}`,
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(`AppImage desktop entry validation failed:\n- ${errors.join("\n- ")}`);
  }

  return entries;
}

/**
 * Reads an ELF64 (little-endian) section's raw bytes directly from a binary file.
 * Works cross-platform without invoking external tools such as objdump/readelf.
 */
export function readElf64Section(filePath, sectionName) {
  const stat = lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) {
    throw new Error(`Expected regular ELF file: ${filePath}`);
  }
  if (stat.size < 64) {
    throw new Error(`File too small to be an ELF64 binary: ${filePath}`);
  }

  const fd = openSync(filePath, "r");
  try {
    const ehdr = Buffer.alloc(64);
    const readHeader = readSync(fd, ehdr, 0, 64, 0);
    if (readHeader < 64) {
      throw new Error(`Unable to read ELF header from ${filePath}`);
    }
    if (ehdr[0] !== 0x7f || ehdr[1] !== 0x45 || ehdr[2] !== 0x4c || ehdr[3] !== 0x46) {
      throw new Error(`Not an ELF binary: ${filePath}`);
    }
    if (ehdr[4] !== 2) {
      throw new Error(`Unsupported ELF class (expected 64-bit ELFCLASS64): ${ehdr[4]}`);
    }
    if (ehdr[5] !== 1) {
      throw new Error(
        `Unsupported ELF endianness (expected little-endian ELFDATA2LSB): ${ehdr[5]}`,
      );
    }

    const eShoff = Number(ehdr.readBigUInt64LE(40));
    const eShentsize = ehdr.readUInt16LE(58);
    const eShnum = ehdr.readUInt16LE(60);
    const eShstrndx = ehdr.readUInt16LE(62);

    if (eShoff === 0 || eShnum === 0 || eShentsize < 64 || eShstrndx >= eShnum) {
      throw new Error(`ELF binary has no valid section header table: ${filePath}`);
    }

    const shTableBytes = eShentsize * eShnum;
    if (eShoff + shTableBytes > stat.size) {
      throw new Error(`ELF section header table exceeds file size: ${filePath}`);
    }

    const shTable = Buffer.alloc(shTableBytes);
    readSync(fd, shTable, 0, shTableBytes, eShoff);

    const strHdrOffset = eShstrndx * eShentsize;
    const shstrOffset = Number(shTable.readBigUInt64LE(strHdrOffset + 24));
    const shstrSize = Number(shTable.readBigUInt64LE(strHdrOffset + 32));
    if (shstrOffset + shstrSize > stat.size) {
      throw new Error(`ELF .shstrtab exceeds file size: ${filePath}`);
    }

    const shstrtab = Buffer.alloc(shstrSize);
    readSync(fd, shstrtab, 0, shstrSize, shstrOffset);

    for (let i = 0; i < eShnum; i += 1) {
      const hdrOffset = i * eShentsize;
      const nameOffset = shTable.readUInt32LE(hdrOffset);
      if (nameOffset >= shstrSize) continue;
      let end = nameOffset;
      while (end < shstrSize && shstrtab[end] !== 0) {
        end += 1;
      }
      const name = shstrtab.toString("utf8", nameOffset, end);
      if (name === sectionName) {
        const secOffset = Number(shTable.readBigUInt64LE(hdrOffset + 24));
        const secSize = Number(shTable.readBigUInt64LE(hdrOffset + 32));
        if (secOffset + secSize > stat.size) {
          throw new Error(`ELF section "${sectionName}" exceeds file size: ${filePath}`);
        }
        const buf = Buffer.alloc(secSize);
        if (secSize > 0) {
          readSync(fd, buf, 0, secSize, secOffset);
        }
        return buf;
      }
    }

    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * Reads the NUL-terminated AppImage update information string from the ELF `.upd_info` section.
 */
export function readAppImageUpdateInfo(appImagePath) {
  const section = readElf64Section(appImagePath, ".upd_info");
  if (!section) {
    throw new Error(`AppImage is missing the ELF ".upd_info" section: ${appImagePath}`);
  }
  const nulIndex = section.indexOf(0);
  const raw = nulIndex === -1 ? section : section.subarray(0, nulIndex);
  return raw.toString("utf8").trim();
}

/**
 * Parses the ASCII header block at the start of a `.zsync` file.
 */
export function parseZsyncHeader(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer ?? ""), "utf8");
  let separatorIndex = buf.indexOf(Buffer.from("\n\n"));
  let separatorLen = 2;
  if (separatorIndex === -1) {
    separatorIndex = buf.indexOf(Buffer.from("\r\n\r\n"));
    separatorLen = 4;
  }
  if (separatorIndex === -1) {
    throw new Error("Invalid .zsync file: missing blank-line header terminator");
  }

  const headerText = buf.subarray(0, separatorIndex).toString("utf8").replace(/\r\n/g, "\n");
  const headers = new Map();
  for (const line of headerText.split("\n")) {
    if (!line.trim()) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) {
      throw new Error(`Invalid .zsync header line: ${line}`);
    }
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    headers.set(key, value);
  }

  return {
    headers,
    payloadByteLength: buf.length - (separatorIndex + separatorLen),
  };
}

export function sha1File(filePath) {
  const stat = lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) {
    throw new Error(`Expected regular file: ${filePath}`);
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash("sha1");
    const stream = createReadStream(filePath);
    stream.on("error", rejectPromise);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolvePromise(hash.digest("hex")));
  });
}

/**
 * Validates that a `.zsync` file matches its target `.AppImage` (relative URL, filename, byte length, SHA-1).
 */
export async function validateZsyncFile(zsyncPath, appImagePath, { expectedFilename = null } = {}) {
  const zsyncStat = lstatSync(zsyncPath, { throwIfNoEntry: false });
  if (!zsyncStat || !zsyncStat.isFile()) {
    throw new Error(`Missing or non-regular .zsync file: ${zsyncPath}`);
  }
  if (zsyncStat.size === 0) {
    throw new Error(`Refusing empty .zsync file: ${zsyncPath}`);
  }

  const appStat = lstatSync(appImagePath, { throwIfNoEntry: false });
  if (!appStat || !appStat.isFile()) {
    throw new Error(`Missing or non-regular AppImage file: ${appImagePath}`);
  }

  const targetFilename = expectedFilename ?? basename(appImagePath);
  const { headers, payloadByteLength } = parseZsyncHeader(readFileSync(zsyncPath));

  if (!headers.get("zsync")) {
    throw new Error(`Invalid .zsync file (missing "zsync:" header): ${zsyncPath}`);
  }
  if (headers.get("Filename") !== targetFilename) {
    throw new Error(
      `zsync Filename mismatch: expected "${targetFilename}", got "${headers.get("Filename") ?? "<missing>"}"`,
    );
  }
  if (headers.get("URL") !== targetFilename) {
    throw new Error(
      `zsync URL must be the relative release asset filename "${targetFilename}", got "${headers.get("URL") ?? "<missing>"}"`,
    );
  }
  const expectedLength = String(appStat.size);
  if (headers.get("Length") !== expectedLength) {
    throw new Error(
      `zsync Length mismatch: expected ${expectedLength}, got "${headers.get("Length") ?? "<missing>"}"`,
    );
  }
  const actualSha1 = await sha1File(appImagePath);
  const zsyncSha1 = (headers.get("SHA-1") ?? "").toLowerCase();
  if (zsyncSha1 !== actualSha1) {
    throw new Error(
      `zsync SHA-1 mismatch: expected ${actualSha1}, got "${zsyncSha1 || "<missing>"}"`,
    );
  }
  if (payloadByteLength <= 0) {
    throw new Error(`zsync file contains no block checksum payload: ${zsyncPath}`);
  }

  return { headers, sha1: actualSha1, length: appStat.size };
}

/**
 * Generates a `.AppImage.zsync` file using `zsyncmake` with a clean relative URL and validates it.
 */
export async function generateZsyncFile(appImagePath, { outputPath = null } = {}) {
  const resolvedAppImage = resolve(appImagePath);
  const assetName = basename(resolvedAppImage);
  const resolvedOut = resolve(outputPath ?? `${resolvedAppImage}.zsync`);
  mkdirSync(dirname(resolvedOut), { recursive: true });

  const result = spawnSync("zsyncmake", ["-u", assetName, "-o", resolvedOut, resolvedAppImage], {
    encoding: "utf8",
  });
  if (result.error) {
    throw new Error(`Failed to execute zsyncmake: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `zsyncmake exited with status ${result.status}: ${(result.stderr || result.stdout || "").trim()}`,
    );
  }

  await validateZsyncFile(resolvedOut, resolvedAppImage, { expectedFilename: assetName });
  return resolvedOut;
}

/**
 * Extracts the root `.desktop` file from a Type 2 AppImage (SquashFS payload) without requiring FUSE.
 */
export function extractAppImageDesktopEntry(
  appImagePath,
  { productName = DEFAULT_PRODUCT_NAME } = {},
) {
  const resolvedAppImage = resolve(appImagePath);
  const tempDir = mkdtempSync(join(tmpdir(), "gitilla-appimage-verify-"));
  try {
    // AppImage Type 2 embeds a SquashFS filesystem after the ELF runtime; find its offset via `--appimage-offset`
    // or fall back to `--appimage-extract` directly.
    const offsetRes = spawnSync(resolvedAppImage, ["--appimage-offset"], {
      encoding: "utf8",
      env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: "1" },
    });

    const desktopRelName = `${productName}.desktop`;
    const usrDesktopRel = `usr/share/applications/${desktopRelName}`;
    let extractedRoot = null;

    if (!offsetRes.error && offsetRes.status === 0 && /^\d+$/.test(offsetRes.stdout.trim())) {
      const offset = offsetRes.stdout.trim();
      const squashDir = join(tempDir, "squashfs-root");
      const unsquash = spawnSync(
        "unsquashfs",
        ["-o", offset, "-d", squashDir, resolvedAppImage, desktopRelName, usrDesktopRel],
        { encoding: "utf8" },
      );
      if (!unsquash.error && unsquash.status === 0) {
        extractedRoot = squashDir;
      }
    }

    if (!extractedRoot) {
      const extractRes = spawnSync(resolvedAppImage, ["--appimage-extract", "*.desktop"], {
        cwd: tempDir,
        encoding: "utf8",
        env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: "1" },
      });
      if (extractRes.error || extractRes.status !== 0) {
        throw new Error(
          `Failed to extract desktop entry from ${resolvedAppImage}: ${extractRes.error?.message ?? extractRes.stderr ?? extractRes.stdout}`,
        );
      }
      extractedRoot = join(tempDir, "squashfs-root");
    }

    const candidates = [join(extractedRoot, desktopRelName), join(extractedRoot, usrDesktopRel)];

    // Also inspect any *.desktop at root in case of case differences
    if (existsSync(extractedRoot)) {
      for (const entry of readdirSync(extractedRoot)) {
        if (entry.endsWith(".desktop")) {
          const full = join(extractedRoot, entry);
          if (!candidates.includes(full)) candidates.push(full);
        }
      }
    }

    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return {
          path: candidate.slice(extractedRoot.length + 1),
          content: readFileSync(candidate, "utf8"),
        };
      }
    }

    throw new Error(`No .desktop entry found inside AppImage: ${resolvedAppImage}`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Runs full end-to-end verification of a built AppImage (and optional .zsync file).
 */
export async function verifyAppImage(
  appImagePath,
  {
    version,
    zsyncPath = null,
    owner = DEFAULT_OWNER,
    repo = DEFAULT_REPO,
    productName = DEFAULT_PRODUCT_NAME,
    arch = DEFAULT_ARCH,
    channel = DEFAULT_CHANNEL,
  } = {},
) {
  const resolvedAppImage = resolve(appImagePath);
  const expectedUpdateInfo = buildUpdateInformation({ owner, repo, productName, arch, channel });
  const actualUpdateInfo = readAppImageUpdateInfo(resolvedAppImage);
  if (actualUpdateInfo !== expectedUpdateInfo) {
    throw new Error(
      `AppImage .upd_info mismatch:\n  expected: ${expectedUpdateInfo}\n  actual:   ${actualUpdateInfo || "<empty>"}`,
    );
  }

  const desktop = extractAppImageDesktopEntry(resolvedAppImage, { productName });
  const desktopEntries = validateAppImageDesktopEntry(desktop.content, {
    version,
    owner,
    repo,
    productName,
    arch,
  });

  let zsyncResult = null;
  if (zsyncPath) {
    zsyncResult = await validateZsyncFile(resolve(zsyncPath), resolvedAppImage);
  }

  return {
    updateInfo: actualUpdateInfo,
    desktopPath: desktop.path,
    desktopEntries,
    zsync: zsyncResult,
  };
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
    throw new Error("Missing subcommand (expected: update-info, generate-zsync, or verify)");
  }

  if (command === "update-info") {
    const opts = {
      command,
      owner: DEFAULT_OWNER,
      repo: DEFAULT_REPO,
      productName: DEFAULT_PRODUCT_NAME,
      arch: DEFAULT_ARCH,
      channel: DEFAULT_CHANNEL,
    };
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === "--owner") {
        opts.owner = requireOptionValue(rest, i, "--owner");
        i += 1;
      } else if (arg === "--repo") {
        opts.repo = requireOptionValue(rest, i, "--repo");
        i += 1;
      } else if (arg === "--product") {
        opts.productName = requireOptionValue(rest, i, "--product");
        i += 1;
      } else if (arg === "--arch") {
        opts.arch = requireOptionValue(rest, i, "--arch");
        i += 1;
      } else if (arg === "--channel") {
        opts.channel = requireOptionValue(rest, i, "--channel");
        i += 1;
      } else {
        throw new Error(`Unknown argument for update-info: ${arg}`);
      }
    }
    return opts;
  }

  if (command === "generate-zsync") {
    const appImagePath = rest[0];
    if (!appImagePath || appImagePath.startsWith("--")) {
      throw new Error("generate-zsync requires <appimage-path> as its first argument");
    }
    const opts = { command, appImagePath, output: null };
    for (let i = 1; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === "--output") {
        opts.output = requireOptionValue(rest, i, "--output");
        i += 1;
      } else {
        throw new Error(`Unknown argument for generate-zsync: ${arg}`);
      }
    }
    return opts;
  }

  if (command === "verify") {
    const appImagePath = rest[0];
    if (!appImagePath || appImagePath.startsWith("--")) {
      throw new Error("verify requires <appimage-path> as its first argument");
    }
    const opts = {
      command,
      appImagePath,
      version: null,
      zsync: null,
      owner: DEFAULT_OWNER,
      repo: DEFAULT_REPO,
      productName: DEFAULT_PRODUCT_NAME,
      arch: DEFAULT_ARCH,
      channel: DEFAULT_CHANNEL,
    };
    for (let i = 1; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === "--version") {
        opts.version = requireOptionValue(rest, i, "--version");
        i += 1;
      } else if (arg === "--zsync") {
        opts.zsync = requireOptionValue(rest, i, "--zsync");
        i += 1;
      } else if (arg === "--owner") {
        opts.owner = requireOptionValue(rest, i, "--owner");
        i += 1;
      } else if (arg === "--repo") {
        opts.repo = requireOptionValue(rest, i, "--repo");
        i += 1;
      } else if (arg === "--product") {
        opts.productName = requireOptionValue(rest, i, "--product");
        i += 1;
      } else if (arg === "--arch") {
        opts.arch = requireOptionValue(rest, i, "--arch");
        i += 1;
      } else if (arg === "--channel") {
        opts.channel = requireOptionValue(rest, i, "--channel");
        i += 1;
      } else {
        throw new Error(`Unknown argument for verify: ${arg}`);
      }
    }
    if (!opts.version) {
      throw new Error("verify requires --version <semver>");
    }
    return opts;
  }

  throw new Error(`Unknown command: ${command}`);
}

async function runCli(argv) {
  const opts = parseCliArgs(argv);

  if (opts.command === "update-info") {
    process.stdout.write(`${buildUpdateInformation(opts)}\n`);
    return;
  }

  if (opts.command === "generate-zsync") {
    const outPath = await generateZsyncFile(opts.appImagePath, { outputPath: opts.output });
    console.log(`Generated and verified zsync metadata: ${outPath}`);
    return;
  }

  if (opts.command === "verify") {
    const result = await verifyAppImage(opts.appImagePath, {
      version: opts.version,
      zsyncPath: opts.zsync,
      owner: opts.owner,
      repo: opts.repo,
      productName: opts.productName,
      arch: opts.arch,
      channel: opts.channel,
    });
    console.log(`OK .upd_info: ${result.updateInfo}`);
    console.log(
      `OK desktop (${result.desktopPath}): X-AppImage-Version=${result.desktopEntries.get("X-AppImage-Version")}`,
    );
    if (result.zsync) {
      console.log(
        `OK zsync: URL=${result.zsync.headers.get("URL")} Length=${result.zsync.length} SHA-1=${result.zsync.sha1}`,
      );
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
