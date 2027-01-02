export type RepositoryLayout = {
  fileHistorySize: number;
  pipelineListSize: number;
  issuesListSize: number;
  pullRequestsListSize: number;
  terminalSize: number;
  historySize: number;
  repositorySize: number;
  detailsSize: number;
  composerSize: number;
  listSplit: number | null;
  sidebarOpen: boolean;
  commitPanelOpen: boolean;
  refTree: boolean;
  tagsDescending: boolean;
  authorPhotos: boolean;
  diffMode: "hunk" | "split" | "inline";
  sections: Record<string, boolean>;
};

export const defaultRepositoryLayout: RepositoryLayout = {
  fileHistorySize: 30,
  pipelineListSize: 26,
  issuesListSize: 30,
  pullRequestsListSize: 30,
  terminalSize: 35,
  historySize: 52,
  repositorySize: 18,
  detailsSize: 28,
  composerSize: 42,
  listSplit: null,
  sidebarOpen: true,
  commitPanelOpen: true,
  refTree: true,
  tagsDescending: false,
  authorPhotos: true,
  diffMode: "split",
  sections: {},
};

export function readRepositoryLayout(
  raw: string | null,
  legacySidebar: string | null = null,
  sidebarDefault = true,
): RepositoryLayout {
  let saved: Partial<RepositoryLayout> = {};
  try {
    const value = JSON.parse(raw ?? "null");
    if (value && typeof value === "object" && !Array.isArray(value)) saved = value;
  } catch {
    /* Restore defaults for invalid saved preferences. */
  }
  const size = (value: unknown, fallback: number, min: number, max: number) =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.max(min, Math.min(max, value))
      : fallback;
  return {
    fileHistorySize: size(saved.fileHistorySize, 30, 20, 45),
    pipelineListSize: size(saved.pipelineListSize, 26, 15, 50),
    issuesListSize: size(saved.issuesListSize, 30, 22, 50),
    pullRequestsListSize: size(saved.pullRequestsListSize, 30, 22, 50),
    terminalSize: size(saved.terminalSize, 35, 20, 80),
    historySize: size(saved.historySize, 52, 20, 80),
    repositorySize: size(saved.repositorySize, 18, 12, 30),
    detailsSize: size(saved.detailsSize, 28, 20, 45),
    composerSize: size(saved.composerSize, 42, 20, 70),
    // null splits the Unstaged and Staged lists by their file counts; a number is the share dragged by hand. Renamed from `split`, a fixed 50/50 default.
    listSplit:
      saved.listSplit === null || saved.listSplit === undefined
        ? null
        : size(saved.listSplit, 50, 20, 80),
    sidebarOpen:
      typeof saved.sidebarOpen === "boolean"
        ? saved.sidebarOpen
        : legacySidebar === "hidden"
          ? false
          : legacySidebar === "visible"
            ? true
            : sidebarDefault,
    commitPanelOpen: typeof saved.commitPanelOpen === "boolean" ? saved.commitPanelOpen : true,
    refTree: saved.refTree !== false,
    tagsDescending: saved.tagsDescending === true,
    authorPhotos: saved.authorPhotos !== false,
    diffMode: saved.diffMode === "hunk" || saved.diffMode === "inline" ? saved.diffMode : "split",
    sections:
      saved.sections && typeof saved.sections === "object" && !Array.isArray(saved.sections)
        ? Object.fromEntries(
            Object.entries(saved.sections).filter(([, value]) => typeof value === "boolean"),
          )
        : {},
  };
}

/** Share of the first list (Unstaged or Conflicts) when nobody dragged the divider: follows the file counts, kept within 25–75%. */
// Square roots damp the counts, so staging one file out of a handful nudges the divider instead of throwing it.
export function proportionalSplit(first: number, second: number) {
  if (first + second === 0) return 50;
  const [a, b] = [Math.sqrt(first), Math.sqrt(second)];
  return Math.max(25, Math.min(75, (a / (a + b)) * 100));
}
