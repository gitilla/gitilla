import changelogRaw from "../CHANGELOG.md?raw";
import { parseChangelog, type ChangelogRelease } from "./whatsNew";

let cachedReleases: ChangelogRelease[] | null = null;

/** Parses the bundled CHANGELOG.md once and caches the structured release entries. */
export function getBundledChangelog(): readonly ChangelogRelease[] {
  if (!cachedReleases) {
    cachedReleases = parseChangelog(changelogRaw);
  }
  return cachedReleases;
}
