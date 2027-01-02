import { useEffect, useMemo, useState } from "react";
import type { DiffMode, DiffHunk, ExpandedHunk } from "./diff";
import type { HighlightedDiff } from "./syntax";
import { sliceGapLines, type GapExpansionMap } from "./diffVirtual";
import {
  computeDiffHighlighting,
  requestDiffHighlighting,
  SYNC_HIGHLIGHT_LINE_LIMIT,
} from "./diffHighlightClient";
import type { ReviewBlock } from "./diffWords";
export type DiffView = "diff" | "code" | "preview" | "history" | "blame";

const emptySyntax: HighlightedDiff = { old: new Map(), new: new Map() };

type DiffHighlightOptions = {
  view: DiffView;
  mode: DiffMode;
  shownHunks: ExpandedHunk[];
  gapExpansions: GapExpansionMap;
  groups: ReviewBlock[][];
  path?: string;
  originalPath?: string | null;
  enableSyntax: boolean;
  enableWordDiff: boolean;
};

export function useDiffHighlighting({
  view,
  mode,
  shownHunks,
  gapExpansions,
  groups,
  path,
  originalPath,
  enableSyntax,
  enableWordDiff,
}: DiffHighlightOptions) {
  // Only highlight revealed lines (never hidden collapsed gaps) so unified mode on huge files stays instant.
  const highlightHunks = useMemo<DiffHunk[]>(() => {
    if (view !== "diff" || !shownHunks.length) return [];
    if (mode !== "inline") return shownHunks;
    return shownHunks.map((hunk, index) => {
      const beforeSlice = sliceGapLines(hunk.before, gapExpansions[`before-${index}`]);
      const afterSlice = sliceGapLines(hunk.after, gapExpansions[`after-${index}`]);
      return {
        header: hunk.header,
        lines: [
          ...beforeSlice.topLines,
          ...beforeSlice.bottomLines,
          ...hunk.lines,
          ...afterSlice.topLines,
          ...afterSlice.bottomLines,
        ],
      };
    });
  }, [view, mode, shownHunks, gapExpansions]);

  const highlightLineCount = useMemo(
    () => highlightHunks.reduce((total, hunk) => total + hunk.lines.length, 0),
    [highlightHunks],
  );
  const wantsHighlighting =
    view === "diff" && highlightHunks.length > 0 && (enableSyntax || enableWordDiff);
  const syncHighlighting = wantsHighlighting && highlightLineCount <= SYNC_HIGHLIGHT_LINE_LIMIT;
  const syncSyntax = useMemo(
    () =>
      syncHighlighting
        ? computeDiffHighlighting({
            hunks: highlightHunks,
            path: path ?? "",
            originalPath,
            enableSyntax,
            enableWordDiff,
            groups,
          })
        : emptySyntax,
    [syncHighlighting, highlightHunks, path, originalPath, enableSyntax, enableWordDiff, groups],
  );
  const [asyncSyntax, setAsyncSyntax] = useState<HighlightedDiff>(emptySyntax);
  useEffect(() => {
    if (!wantsHighlighting || syncHighlighting) {
      setAsyncSyntax(emptySyntax);
      return;
    }
    const controller = new AbortController();
    setAsyncSyntax(emptySyntax);
    void requestDiffHighlighting(
      {
        hunks: highlightHunks,
        path: path ?? "",
        originalPath,
        enableSyntax,
        enableWordDiff,
        groups,
      },
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setAsyncSyntax(result);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [
    wantsHighlighting,
    syncHighlighting,
    highlightHunks,
    path,
    originalPath,
    enableSyntax,
    enableWordDiff,
    groups,
  ]);
  return syncHighlighting ? syncSyntax : asyncSyntax;
}
