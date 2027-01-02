import type { DiffHunk } from "./diff.ts";
import { highlightEdits, type ReviewBlock } from "./diffWords.ts";
import { highlightDiff, type HighlightedDiff } from "./syntax.ts";

export type DiffHighlightRequest = {
  id: number;
  hunks: DiffHunk[];
  path: string;
  originalPath?: string | null;
  enableSyntax: boolean;
  enableWordDiff: boolean;
  groups: ReviewBlock[][];
};

export type DiffHighlightResponse = {
  id: number;
  oldEntries: Array<[number, string]>;
  newEntries: Array<[number, string]>;
};

const emptySyntax: HighlightedDiff = { old: new Map(), new: new Map() };

export function computeDiffHighlighting(
  request: Omit<DiffHighlightRequest, "id">,
): HighlightedDiff {
  const base = request.enableSyntax
    ? highlightDiff(request.hunks, request.path, request.originalPath, { chunkLarge: true })
    : emptySyntax;
  return request.enableWordDiff ? highlightEdits(request.groups, base) : base;
}

if (
  typeof self !== "undefined" &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === "function"
) {
  self.onmessage = (event: MessageEvent<DiffHighlightRequest>) => {
    const request = event.data;
    const result = computeDiffHighlighting(request);
    const response: DiffHighlightResponse = {
      id: request.id,
      oldEntries: Array.from(result.old.entries()),
      newEntries: Array.from(result.new.entries()),
    };
    (self as unknown as { postMessage(msg: DiffHighlightResponse): void }).postMessage(response);
  };
}
