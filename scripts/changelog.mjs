// Zero-dependency Keep a Changelog parser and release-notes formatter shared by
// .github/workflows/release.yml and scripts/sync-website-release.mjs.

const HEADING_RE = /^##\s+\[([^\]]+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?\s*$/;
const SECTION_RE = /^###\s+(.+?)\s*$/;

export function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Safely renders limited inline Markdown (**bold**, *italic*, `code`) into HTML.
 * Input is HTML-escaped first so raw markup can never pass through.
 */
export function renderInlineMarkdown(text) {
  const codeTokens = [];
  let out = escapeHtml(text).replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)]);
  return out;
}

/**
 * Parses Keep a Changelog entries (`## [x.y.z] - YYYY-MM-DD`).
 * Skips `[Unreleased]` and releases without any body lines.
 */
export function parseChangelog(markdown) {
  const lines = String(markdown).replace(/\r\n/g, "\n").split("\n");
  const releases = [];
  let current = null;

  for (const line of lines) {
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
    for (const line of entry.lines) {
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
    "### Notes on OS code-signing",
    "Gitilla verifies the cryptographic signature of each in-app update package before installation, while macOS Developer ID notarization and Windows Authenticode certificates are not yet configured.",
    "- **macOS:** if you download a `.dmg` from a browser and Gatekeeper warns on first launch, verify the file came from `github.com/gitilla/gitilla`, move `Gitilla.app` to `/Applications`, and choose **Open Anyway** in **System Settings → Privacy & Security**.",
    "- **Windows:** click **More info → Run anyway** on the Windows SmartScreen prompt.",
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
 * Renders the latest `limit` changelog releases as clean HTML cards for the showcase site.
 */
export function renderRecentReleasesHtml(releases, { locale = "en", limit = 4 } = {}) {
  const subset = releases.slice(0, limit);
  const cards = subset.map((rel) => {
    const tagUrl = `https://github.com/gitilla/gitilla/releases/tag/${encodeURIComponent(rel.tag)}`;
    const dateLabel = formatReleaseDate(rel.date, locale);
    const itemsHtml = rel.sections
      .flatMap((section) => {
        const badgeLabel =
          locale === "it" ? SECTION_LABELS_IT[section.heading] ?? section.heading : section.heading;
        const badgeKind = section.heading.toLowerCase();
        return section.items.slice(0, 3).map(
          (item) =>
            `                <li><span class="release-kind release-kind-${escapeHtml(badgeKind)}">${escapeHtml(badgeLabel)}</span><span>${renderInlineMarkdown(item)}</span></li>`,
        );
      })
      .join("\n");

    return [
      `            <article class="release-card">`,
      `              <header class="release-card-head">`,
      `                <a class="release-tag" href="${tagUrl}" rel="noopener">${escapeHtml(rel.tag)}</a>`,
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
