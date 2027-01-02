import { useSyncExternalStore } from "react";

export const LAST_SEEN_VERSION_KEY = "gitilla.lastSeenVersion";
export const SHOW_WHATS_NEW_KEY = "gitilla.showWhatsNewOnUpdate";
export const DEFAULT_SHOW_WHATS_NEW = true;

const PRIOR_INSTALL_KEYS = [
  "gitilla.recentRepositories",
  "gitilla.repositorySession",
  "gitilla.lastRepositoryPath",
  "gitilla.lastUpdateCheck",
  "gitilla.theme",
  "gitilla.language",
  "gitilla.panelPreferences",
  "gitilla.gitAccounts",
] as const;

export type ChangelogSectionKind = "added" | "changed" | "fixed" | "removed" | "security" | "other";

export type ChangelogItem = {
  text: string;
  subitems: string[];
};

export type StructuredChangelogItem = {
  title: string;
  body: string;
  preview: string;
  subitems: string[];
  expandable: boolean;
};

export type ChangelogSection = {
  heading: string;
  kind: ChangelogSectionKind;
  items: ChangelogItem[];
};

export type ChangelogRelease = {
  version: string;
  tag: string;
  date: string | null;
  sections: ChangelogSection[];
};

export type InlineChangelogToken =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "italic"; text: string }
  | { kind: "link"; text: string; url: string };

const HEADING_RE = /^##\s+\[([^\]]+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?\s*$/;
const SECTION_RE = /^###\s+(.+?)\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;
const TOP_BULLET_RE = /^-\s+(.+)$/;
const SUB_BULLET_RE = /^(?: {2,}|\t+)-\s+(.+)$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function normalizeVersion(version: string | null | undefined): string {
  return String(version ?? "")
    .trim()
    .replace(/^v/i, "");
}

/**
 * Compares two SemVer strings (optional leading `v`).
 * Returns -1 if a < b, 0 if equal, 1 if a > b, or null if either is not SemVer.
 */
export function compareSemver(
  a: string | null | undefined,
  b: string | null | undefined,
): -1 | 0 | 1 | null {
  const ma = SEMVER_RE.exec(normalizeVersion(a));
  const mb = SEMVER_RE.exec(normalizeVersion(b));
  if (!ma || !mb) return null;

  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i]);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }

  const preA = ma[4] ?? "";
  const preB = mb[4] ?? "";
  if (!preA && !preB) return 0;
  if (!preA) return 1;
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

function sectionKind(heading: string): ChangelogSectionKind {
  switch (heading.trim().toLowerCase()) {
    case "added":
    case "new":
    case "features":
    case "highlights":
      return "added";
    case "changed":
    case "improved":
    case "improvements":
      return "changed";
    case "fixed":
    case "fixes":
    case "bug fixes":
      return "fixed";
    case "removed":
      return "removed";
    case "security":
      return "security";
    default:
      return "other";
  }
}

function parseReleaseSections(lines: string[], allowLevel2Sections = false): ChangelogSection[] {
  const sections: ChangelogSection[] = [];
  let currentSection: ChangelogSection | null = null;
  let bodyFence = false;
  const headingPattern = allowLevel2Sections ? /^#{2,3}\s+(.+?)\s*$/ : SECTION_RE;
  const bulletPattern = allowLevel2Sections ? /^[-*]\s+(.+)$/ : TOP_BULLET_RE;
  const subBulletPattern = allowLevel2Sections ? /^(?: {2,}|\t+)[-*]\s+(.+)$/ : SUB_BULLET_RE;

  for (const line of lines) {
    if (FENCE_RE.test(line)) {
      bodyFence = !bodyFence;
      continue;
    }
    if (bodyFence) continue;

    const secMatch = headingPattern.exec(line);
    if (secMatch) {
      const heading = secMatch[1].trim();
      // Skip duplicate version heading inside incoming GitHub release bodies.
      if (allowLevel2Sections && /^v?\d+\.\d+\.\d+/.test(heading.replace(/^\[|\]$/g, ""))) continue;
      currentSection = { heading, kind: sectionKind(heading), items: [] };
      sections.push(currentSection);
      continue;
    }

    const subMatch = subBulletPattern.exec(line);
    if (subMatch && currentSection && currentSection.items.length > 0) {
      currentSection.items[currentSection.items.length - 1].subitems.push(subMatch[1].trim());
      continue;
    }

    const topMatch = bulletPattern.exec(line);
    if (topMatch) {
      if (!currentSection) {
        currentSection = { heading: "Changes", kind: "other", items: [] };
        sections.push(currentSection);
      }
      currentSection.items.push({ text: topMatch[1].trim(), subitems: [] });
      continue;
    }

    const trimmed = line.trim();
    if (trimmed && currentSection && currentSection.items.length > 0) {
      const last = currentSection.items[currentSection.items.length - 1];
      if (last.subitems.length > 0) {
        last.subitems[last.subitems.length - 1] += ` ${trimmed}`;
      } else {
        last.text += ` ${trimmed}`;
      }
    }
  }

  return sections.filter((section) => section.items.length > 0);
}

/**
 * Converts Tauri updater / GitHub release body Markdown into a structured ChangelogRelease
 * so incoming updates render with the exact same editorial layout as bundled releases.
 */
export function parseIncomingReleaseNotes(
  version: string,
  notes: string | null | undefined,
): ChangelogRelease | null {
  const clean = normalizeVersion(version);
  if (!clean) return null;
  const raw = String(notes ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  const lines = raw ? raw.split("\n") : [];
  let sections = parseReleaseSections(lines, true);

  if (sections.length === 0 && raw) {
    const paragraphs = raw
      .split(/\n{2,}/)
      .map((block) => block.replace(/\n+/g, " ").trim())
      .filter((block) => block && !/^#{1,6}\s+/.test(block));
    if (paragraphs.length > 0) {
      sections = [
        {
          heading: "Changes",
          kind: "other",
          items: paragraphs.map((text) => ({ text, subitems: [] })),
        },
      ];
    }
  }

  return {
    version: clean,
    tag: `v${clean}`,
    date: null,
    sections,
  };
}

/**
 * Parses Keep a Changelog markdown (`## [x.y.z] - YYYY-MM-DD`) into structured releases.
 * Skips `[Unreleased]`, ignores fenced code blocks, and preserves nested sub-bullets.
 */
export function parseChangelog(markdown: string): ChangelogRelease[] {
  const lines = String(markdown).replace(/\r\n?/g, "\n").split("\n");
  const rawReleases: {
    rawVersion: string;
    version: string;
    tag: string;
    date: string | null;
    lines: string[];
  }[] = [];
  let current: (typeof rawReleases)[number] | null = null;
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
        if (current) rawReleases.push(current);
        const rawVersion = match[1].trim();
        const version = normalizeVersion(rawVersion);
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
  if (current) rawReleases.push(current);

  const parsed: ChangelogRelease[] = [];
  for (const entry of rawReleases) {
    if (/^unreleased$/i.test(entry.rawVersion)) continue;
    const nonEmpty = parseReleaseSections(entry.lines, false);
    if (nonEmpty.length === 0) continue;

    parsed.push({
      version: entry.version,
      tag: entry.tag,
      date: entry.date,
      sections: nonEmpty,
    });
  }

  return parsed;
}

/**
 * Tokenizes limited inline Markdown (inline code, safe HTTPS links, bold, italic)
 * into plain data objects so React renders them without raw HTML injection.
 */
export function parseChangelogInline(text: string): InlineChangelogToken[] {
  const tokens: InlineChangelogToken[] = [];
  const pattern =
    /(`[^`]+`)|(\[([^\]]+)\]\((https:\/\/[^\s)]+)\))|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)/g;
  let last = 0;

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > last) {
      tokens.push({ kind: "text", text: text.slice(last, start) });
    }
    if (match[1]) {
      tokens.push({ kind: "code", text: match[1].slice(1, -1) });
    } else if (match[2] && match[3] && match[4]) {
      tokens.push({ kind: "link", text: match[3], url: match[4] });
    } else if (match[5]) {
      tokens.push({ kind: "bold", text: match[5].slice(2, -2) });
    } else if (match[6]) {
      tokens.push({ kind: "italic", text: match[6].slice(1, -1) });
    }
    last = start + match[0].length;
  }

  if (last < text.length) {
    tokens.push({ kind: "text", text: text.slice(last) });
  }
  return tokens;
}

/** Strips inline Markdown syntax into clean plain text for single-line previews. */
export function plainChangelogText(text: string): string {
  return parseChangelogInline(text)
    .map((token) => token.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

const BOLD_LEAD_RE = /^\*\*([^*]+)\*\*(?:\s*\(([^()]+(?:\([^()]*\)[^()]*)*)\))?\s*[:—–-]\s*(.+)$/;

function capitalizeSentenceStart(text: string): string {
  // Capitalize plain prose starts ("linked worktrees..." -> "Linked worktrees..."),
  // while leaving code, paths, CLI names, and URLs untouched.
  const match = /^([a-z])([a-z]{2,}\b)/.exec(text);
  if (!match) return text;
  const word = match[1] + match[2];
  if (["gh", "glab", "git", "brew", "npm", "npx", "curl", "macOS", "iOS"].includes(word))
    return text;
  return match[1].toUpperCase() + text.slice(1);
}

/**
 * Splits a Keep a Changelog bullet into a scannable title, full detail body, and
 * plain one-line preview for the expandable What's New rows.
 */
export function splitChangelogItem(item: ChangelogItem): StructuredChangelogItem {
  const raw = item.text.trim();
  const lead = BOLD_LEAD_RE.exec(raw);
  if (lead) {
    const title = lead[1].trim();
    const refs = lead[2]?.trim();
    const rest = capitalizeSentenceStart(lead[3].trim());
    const body = refs ? `${rest} (${refs})` : rest;
    return {
      title,
      body,
      preview: plainChangelogText(rest),
      subitems: item.subitems,
      expandable: Boolean(body || item.subitems.length > 0),
    };
  }

  // Fallback for entries without a `**Title**:` prefix: split at the first sentence if multi-sentence.
  const sentenceBreak = raw.search(/\.\s+(?=[A-Z`])/);
  if (sentenceBreak > 0 && sentenceBreak < raw.length - 2) {
    const first = raw.slice(0, sentenceBreak + 1).trim();
    const rest = raw.slice(sentenceBreak + 1).trim();
    return {
      title: first,
      body: rest,
      preview: plainChangelogText(rest),
      subitems: item.subitems,
      expandable: true,
    };
  }

  // Single-sentence entry: only expandable if it carries nested sub-bullets.
  const firstSub = item.subitems[0] ? plainChangelogText(item.subitems[0]) : "";
  return {
    title: raw,
    body: "",
    preview: firstSub,
    subitems: item.subitems,
    expandable: item.subitems.length > 0,
  };
}

export function formatReleaseDate(isoDate: string | null, locale: string): string {
  if (!isoDate) return "";
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return isoDate;
  const date = new Date(Date.UTC(year, month - 1, day));
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/**
 * Splits changelog releases into the highlighted subset (newly installed or current)
 * and earlier releases, hiding entries newer than the running version when SemVer.
 */
export function selectWhatsNewReleases(
  releases: readonly ChangelogRelease[],
  options: { currentVersion?: string | null; fromVersion?: string | null },
): { highlighted: ChangelogRelease[]; earlier: ChangelogRelease[] } {
  const cleanCurrent = normalizeVersion(options.currentVersion);
  const eligible = cleanCurrent
    ? releases.filter((entry) => {
        const cmp = compareSemver(entry.version, cleanCurrent);
        return cmp !== null ? cmp <= 0 : true;
      })
    : [...releases];

  if (eligible.length === 0) {
    return { highlighted: [], earlier: [] };
  }

  const cleanFrom = normalizeVersion(options.fromVersion);
  if (cleanFrom) {
    const highlighted = eligible.filter((entry) => {
      const cmp = compareSemver(entry.version, cleanFrom);
      return cmp !== null && cmp > 0;
    });
    if (highlighted.length > 0) {
      const shown = new Set(highlighted.map((entry) => entry.version));
      return {
        highlighted,
        earlier: eligible.filter((entry) => !shown.has(entry.version)),
      };
    }
  }

  const exact = cleanCurrent ? eligible.find((entry) => entry.version === cleanCurrent) : undefined;
  const first = exact ?? eligible[0];
  return {
    highlighted: [first],
    earlier: eligible.filter((entry) => entry.version !== first.version),
  };
}

export type UpdateWhatsNewDecision = {
  shouldShow: boolean;
  nextLastSeenVersion: string | null;
  fromVersion: string | null;
  releases: ChangelogRelease[];
};

/**
 * Decides whether to automatically present the "What's new" dialog on app launch.
 * Never pops up on a brand-new install, downgrade, identical version, or when disabled.
 */
export function evaluateUpdateWhatsNew(
  releases: readonly ChangelogRelease[],
  params: {
    currentVersion: string | null | undefined;
    lastSeenVersion: string | null | undefined;
    hasPriorInstall: boolean;
    showOnUpdate: boolean;
  },
): UpdateWhatsNewDecision {
  const cleanCurrent = normalizeVersion(params.currentVersion);
  if (!cleanCurrent) {
    return { shouldShow: false, nextLastSeenVersion: null, fromVersion: null, releases: [] };
  }

  const cleanLast = normalizeVersion(params.lastSeenVersion);
  if (!cleanLast) {
    if (!params.hasPriorInstall || !params.showOnUpdate) {
      return {
        shouldShow: false,
        nextLastSeenVersion: cleanCurrent,
        fromVersion: null,
        releases: [],
      };
    }
    const matching = releases.find((entry) => entry.version === cleanCurrent);
    return matching
      ? {
          shouldShow: true,
          nextLastSeenVersion: cleanCurrent,
          fromVersion: null,
          releases: [matching],
        }
      : { shouldShow: false, nextLastSeenVersion: cleanCurrent, fromVersion: null, releases: [] };
  }

  const cmp = compareSemver(cleanCurrent, cleanLast);
  if (cmp === null || cmp <= 0) {
    return {
      shouldShow: false,
      nextLastSeenVersion: cleanCurrent,
      fromVersion: null,
      releases: [],
    };
  }

  if (!params.showOnUpdate) {
    return {
      shouldShow: false,
      nextLastSeenVersion: cleanCurrent,
      fromVersion: null,
      releases: [],
    };
  }

  const newlyInstalled = releases.filter((entry) => {
    const aboveLast = compareSemver(entry.version, cleanLast);
    const upToCurrent = compareSemver(entry.version, cleanCurrent);
    return aboveLast !== null && aboveLast > 0 && upToCurrent !== null && upToCurrent <= 0;
  });

  if (newlyInstalled.length === 0) {
    return {
      shouldShow: false,
      nextLastSeenVersion: cleanCurrent,
      fromVersion: null,
      releases: [],
    };
  }

  return {
    shouldShow: true,
    nextLastSeenVersion: cleanCurrent,
    fromVersion: cleanLast,
    releases: newlyInstalled,
  };
}

// Snapshot before App mounts so default writes during startup cannot look like a prior install.
const priorInstallAtLoad: boolean = (() => {
  try {
    if (typeof localStorage === "undefined") return false;
    return PRIOR_INSTALL_KEYS.some((key) => localStorage.getItem(key) !== null);
  } catch {
    return false;
  }
})();

export function hadPriorInstall(): boolean {
  return priorInstallAtLoad;
}

export function readLastSeenVersion(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = normalizeVersion(localStorage.getItem(LAST_SEEN_VERSION_KEY));
    return raw || null;
  } catch {
    return null;
  }
}

export function saveLastSeenVersion(version: string): void {
  const clean = normalizeVersion(version);
  if (!clean) return;
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(LAST_SEEN_VERSION_KEY, clean);
  } catch {
    // Version tracking stays non-blocking when localStorage is unavailable.
  }
}

export function parseShowWhatsNew(raw: string | null | undefined): boolean {
  if (raw === "false") return false;
  if (raw === "true") return true;
  return DEFAULT_SHOW_WHATS_NEW;
}

function readShowWhatsNew(): boolean {
  try {
    if (typeof localStorage === "undefined") return DEFAULT_SHOW_WHATS_NEW;
    return parseShowWhatsNew(localStorage.getItem(SHOW_WHATS_NEW_KEY));
  } catch {
    return DEFAULT_SHOW_WHATS_NEW;
  }
}

const listeners = new Set<() => void>();
let showWhatsNewState = readShowWhatsNew();

export function getShowWhatsNewOnUpdate(): boolean {
  return showWhatsNewState;
}

export function setShowWhatsNewOnUpdate(enabled: boolean): void {
  if (showWhatsNewState === enabled) return;
  showWhatsNewState = enabled;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(SHOW_WHATS_NEW_KEY, String(enabled));
    }
  } catch {
    // Preference still applies for the current session.
  }
  for (const listener of listeners) listener();
}

export function useShowWhatsNewOnUpdate(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getShowWhatsNewOnUpdate,
    getShowWhatsNewOnUpdate,
  );
}
