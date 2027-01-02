// Zero-dependency Keep a Changelog parser and release-notes formatter shared by
// .github/workflows/release.yml and scripts/sync-website-release.mjs.

const HEADING_RE = /^##\s+\[([^\]]+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?\s*$/;
const SECTION_RE = /^###\s+(.+?)\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Compares two SemVer strings (optional leading `v`).
 * Returns -1 if a < b, 0 if equal, 1 if a > b, or null if either is not SemVer.
 */
export function compareSemver(a, b) {
  const ma = SEMVER_RE.exec(
    String(a ?? "")
      .trim()
      .replace(/^v/i, ""),
  );
  const mb = SEMVER_RE.exec(
    String(b ?? "")
      .trim()
      .replace(/^v/i, ""),
  );
  if (!ma || !mb) return null;

  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i]);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }

  const preA = ma[4] ?? "";
  const preB = mb[4] ?? "";
  if (!preA && !preB) return 0;
  if (!preA) return 1; // Stable release > prerelease of same core version
  if (!preB) return -1;

  const partsA = preA.split(".");
  const partsB = preB.split(".");
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    if (i >= partsA.length) return -1;
    if (i >= partsB.length) return 1;
    const numA = /^\d+$/.test(partsA[i]);
    const numB = /^\d+$/.test(partsB[i]);
    if (numA && numB) {
      const diff = Number(partsA[i]) - Number(partsB[i]);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (numA !== numB) {
      return numA ? -1 : 1;
    } else if (partsA[i] !== partsB[i]) {
      return partsA[i] < partsB[i] ? -1 : 1;
    }
  }
  return 0;
}

export function isPrereleaseVersion(version) {
  const m = SEMVER_RE.exec(
    String(version ?? "")
      .trim()
      .replace(/^v/i, ""),
  );
  return Boolean(m?.[4]);
}

/**
 * Filters parsed changelog entries so entries newer than the latest published release
 * are never advertised on the website before their GitHub Release is published.
 */
export function filterPublishedReleases(releases, latestPublishedVersion) {
  if (!latestPublishedVersion) return releases;
  const maxClean = String(latestPublishedVersion).trim().replace(/^v/i, "");
  return releases.filter((entry) => {
    const cmp = compareSemver(entry.version, maxClean);
    // Keep entries <= latestPublishedVersion; if non-SemVer, only keep exact match.
    return cmp !== null ? cmp <= 0 : entry.version === maxClean;
  });
}

/**
 * Safely renders limited inline Markdown (**bold**, *italic*, `code`, and https links)
 * into HTML. Input is HTML-escaped first so raw markup can never pass through.
 */
export function renderInlineMarkdown(text) {
  const tokens = [];
  const stash = (html) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000TOK${idx}\u0000`;
  };

  let out = escapeHtml(text);

  // Protect inline code spans first so link/bold syntax inside code stays literal.
  out = out.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${code}</code>`));

  // Convert safe HTTPS markdown links: [label](https://...)
  out = out.replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, (_, label, url) =>
    stash(`<a href="${url}" rel="noopener">${label}</a>`),
  );

  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");
  out = out.replace(/\u0000TOK(\d+)\u0000/g, (_, idx) => tokens[Number(idx)]);
  return out;
}

/**
 * Parses Keep a Changelog entries (`## [x.y.z] - YYYY-MM-DD`).
 * Ignores headings inside fenced code blocks, skips `[Unreleased]`, and skips empty bodies.
 */
export function parseChangelog(markdown) {
  const lines = String(markdown).replace(/\r\n/g, "\n").split("\n");
  const releases = [];
  let current = null;
  let inFence = false;

  for (const line of lines) {
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      if (current) current.lines.push(line);
      continue;
    }
    if (!inFence) {
      const match = HEADING_RE.exec(line);
      if (match) {
        if (current) releases.push(current);
        const rawVersion = match[1].trim();
        const version = rawVersion.replace(/^v/i, "");
        current = {
          rawVersion,
          version,
          tag: `v${version}`,
          date: match[2] ?? null,
          lines: [],
        };
        continue;
      }
    }
    if (current) current.lines.push(line);
  }
  if (current) releases.push(current);

  const parsed = [];
  for (const entry of releases) {
    if (/^unreleased$/i.test(entry.rawVersion)) continue;
    const rawBody = entry.lines.join("\n").trim();
    if (!rawBody) continue;

    const sections = [];
    let currentSection = null;
    let bodyFence = false;
    for (const line of entry.lines) {
      if (FENCE_RE.test(line)) {
        bodyFence = !bodyFence;
        continue;
      }
      if (bodyFence) continue;

      const secMatch = SECTION_RE.exec(line);
      if (secMatch) {
        currentSection = { heading: secMatch[1].trim(), items: [] };
        sections.push(currentSection);
        continue;
      }
      // Capture top-level bullets (`- ...`) for concise website cards.
      const bulletMatch = /^-\s+(.+)$/.exec(line);
      if (bulletMatch) {
        if (!currentSection) {
          currentSection = { heading: "Changes", items: [] };
          sections.push(currentSection);
        }
        currentSection.items.push(bulletMatch[1].trim());
      }
    }

    parsed.push({
      version: entry.version,
      tag: entry.tag,
      date: entry.date,
      rawBody,
      sections: sections.filter((s) => s.items.length > 0),
    });
  }

  return parsed;
}

/**
 * Extracts the exact markdown body for a given version (with or without leading `v`).
 */
export function extractReleaseNotes(markdown, version) {
  const target = String(version).trim().replace(/^v/i, "");
  const found = parseChangelog(markdown).find((entry) => entry.version === target);
  return found ? found.rawBody : null;
}

/**
 * Builds the full GitHub Release body combining CHANGELOG notes with install instructions.
 */
export function buildReleaseBody(markdown, version) {
  const cleanVersion = String(version).trim().replace(/^v/i, "");
  const notes = extractReleaseNotes(markdown, cleanVersion);
  const parts = [];

  if (notes) {
    parts.push(notes, "", "---", "");
  } else {
    parts.push(
      "See [CHANGELOG.md](https://github.com/gitilla/gitilla/blob/main/CHANGELOG.md) for the full list of changes in this release.",
      "",
    );
  }

  parts.push(
    "### Quick install (macOS & Linux)",
    "```sh",
    "curl -fsSL https://raw.githubusercontent.com/gitilla/gitilla/main/install.sh | sh",
    "```",
    "",
    "### Verify downloads",
    "Every release publishes `SHA256SUMS.txt`, a keyless Sigstore/Cosign signature bundle (`SHA256SUMS.txt.sigstore.json`), and GitHub SLSA build provenance attestations (`install.sh` verifies SHA-256 download integrity automatically):",
    "```sh",
    "# 1. Verify the Cosign signature on SHA256SUMS.txt first (Cosign v3+; v2.4+ with --new-bundle-format)",
    `cosign verify-blob SHA256SUMS.txt \\`,
    "  --bundle SHA256SUMS.txt.sigstore.json \\",
    `  --certificate-identity "https://github.com/gitilla/gitilla/.github/workflows/release.yml@refs/tags/v${cleanVersion}" \\`,
    '  --certificate-oidc-issuer "https://token.actions.githubusercontent.com"',
    "",
    "# 2. Verify your downloaded file against the verified SHA256SUMS.txt",
    "shasum -a 256 --ignore-missing -c SHA256SUMS.txt   # macOS",
    "sha256sum --ignore-missing -c SHA256SUMS.txt       # Linux",
    "",
    "# Or verify any downloaded file's GitHub SLSA build provenance directly (requires gh CLI)",
    "gh attestation verify <downloaded-file> \\",
    "  --repo gitilla/gitilla \\",
    "  --signer-workflow gitilla/gitilla/.github/workflows/release.yml",
    "```",
    "",
    "### Notes on OS code-signing",
    "Gitilla verifies the cryptographic signature of each in-app update package before installation, while macOS Developer ID notarization and Windows Authenticode certificates are not yet configured.",
    "- **macOS:** if you download a `.dmg` from a browser and Gatekeeper warns on first launch, verify the download above, move `Gitilla.app` to `/Applications`, and choose **Open Anyway** in **System Settings → Privacy & Security**.",
    "- **Windows:** click **More info → Run anyway** on the Windows SmartScreen prompt after verifying the checksum or attestation above.",
    "",
    "Full history: [CHANGELOG.md](https://github.com/gitilla/gitilla/blob/main/CHANGELOG.md) · Website: [gitilla.github.io/gitilla](https://gitilla.github.io/gitilla/)",
  );

  return parts.join("\n");
}

function formatReleaseDate(isoDate, locale) {
  if (!isoDate) return "";
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const date = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat(locale === "it" ? "it-IT" : "en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

const SECTION_LABELS_IT = {
  Added: "Novità",
  Changed: "Miglioramenti",
  Fixed: "Correzioni",
  Removed: "Rimozioni",
  Security: "Sicurezza",
};

/**
 * Renders up to `limit` changelog releases that have bullet items as clean HTML cards.
 */
export function renderRecentReleasesHtml(releases, { locale = "en", limit = 4 } = {}) {
  const withItems = releases.filter((rel) => rel.sections.some((s) => s.items.length > 0));
  const subset = withItems.slice(0, limit);
  const descSpanOpen = locale === "it" ? '<span lang="en">' : "<span>";

  const cards = subset.map((rel) => {
    const tagUrl = `https://github.com/gitilla/gitilla/releases/tag/${encodeURIComponent(rel.tag)}`;
    const dateLabel = formatReleaseDate(rel.date, locale);
    const itemsHtml = rel.sections
      .flatMap((section) => {
        const badgeLabel =
          locale === "it"
            ? (SECTION_LABELS_IT[section.heading] ?? section.heading)
            : section.heading;
        const badgeKind = section.heading.toLowerCase().replace(/[^a-z0-9-]/g, "");
        return section.items
          .slice(0, 3)
          .map(
            (item) =>
              `                <li><span class="release-kind release-kind-${escapeHtml(badgeKind)}">${escapeHtml(badgeLabel)}</span>${descSpanOpen}${renderInlineMarkdown(item)}</span></li>`,
          );
      })
      .join("\n");

    return [
      `            <article class="release-card">`,
      `              <header class="release-card-head">`,
      `                <a class="release-tag" href="${escapeHtml(tagUrl)}" rel="noopener">${escapeHtml(rel.tag)}</a>`,
      dateLabel
        ? `                <time class="release-date" datetime="${escapeHtml(rel.date)}">${escapeHtml(dateLabel)}</time>`
        : "",
      `              </header>`,
      `              <ul class="release-items">`,
      itemsHtml,
      `              </ul>`,
      `            </article>`,
    ]
      .filter(Boolean)
      .join("\n");
  });

  return cards.join("\n");
}
