import type { DiffHunk, DiffLine, DiffMode, ExpandedHunk } from "./diff.ts";
import type { ReviewBlock } from "./diffWords.ts";
import { findInText } from "./textSearch.ts";

export const LARGE_DIFF_LINE_THRESHOLD = 2_500;
export const LARGE_DIFF_LONG_LINE_THRESHOLD = 1_000;
export const LARGE_DIFF_BYTES_THRESHOLD = 350_000;

export const COLLAPSE_GAP_THRESHOLD = 20;
export const EXPAND_GAP_STEP = 20;
export const SPLIT_CHANGE_CHUNK_LINES = 100;
export const SPLIT_CHANGE_CHUNK_TRIGGER = 200;
export const MAX_RULER_BUCKETS = 120;

export type DiffSizeSummary = {
  additions: number;
  removals: number;
  totalLines: number;
  maxLineLength: number;
  isLarge: boolean;
  reason: "lines" | "longLines" | "bytes" | null;
};

export function summarizeDiffSize(hunks: DiffHunk[], patchBytes = 0): DiffSizeSummary {
  let additions = 0;
  let removals = 0;
  let totalLines = 0;
  let maxLineLength = 0;
  for (const hunk of hunks) {
    totalLines += hunk.lines.length;
    for (const line of hunk.lines) {
      if (line.kind === "added") additions++;
      else if (line.kind === "removed") removals++;
      if (line.text.length > maxLineLength) maxLineLength = line.text.length;
    }
  }
  const reason: DiffSizeSummary["reason"] =
    totalLines >= LARGE_DIFF_LINE_THRESHOLD
      ? "lines"
      : maxLineLength >= LARGE_DIFF_LONG_LINE_THRESHOLD
        ? "longLines"
        : patchBytes >= LARGE_DIFF_BYTES_THRESHOLD
          ? "bytes"
          : null;
  return { additions, removals, totalLines, maxLineLength, isLarge: reason !== null, reason };
}

export type GapPosition = "top" | "between" | "bottom";
export type GapExpansion = { top: number; bottom: number; all: boolean };
export type GapExpansionMap = Record<string, GapExpansion>;

export function expandGapState(
  current: GapExpansionMap,
  gapId: string,
  direction: "down" | "up" | "all",
  step = EXPAND_GAP_STEP,
): GapExpansionMap {
  const prev = current[gapId] ?? { top: 0, bottom: 0, all: false };
  if (direction === "all") return { ...current, [gapId]: { ...prev, all: true } };
  if (direction === "down") return { ...current, [gapId]: { ...prev, top: prev.top + step } };
  return { ...current, [gapId]: { ...prev, bottom: prev.bottom + step } };
}

export type GapSlice = {
  topLines: DiffLine[];
  hiddenCount: number;
  hiddenStartOld: number | null;
  hiddenEndOld: number | null;
  hiddenStartNew: number | null;
  hiddenEndNew: number | null;
  bottomLines: DiffLine[];
};

export function sliceGapLines(
  lines: DiffLine[],
  expansion: GapExpansion | undefined,
  threshold = COLLAPSE_GAP_THRESHOLD,
): GapSlice {
  const total = lines.length;
  if (total === 0) {
    return {
      topLines: [],
      hiddenCount: 0,
      hiddenStartOld: null,
      hiddenEndOld: null,
      hiddenStartNew: null,
      hiddenEndNew: null,
      bottomLines: [],
    };
  }
  const top = Math.min(total, expansion?.top ?? 0);
  const bottom = Math.min(total - top, expansion?.bottom ?? 0);
  if (total <= threshold || expansion?.all || top + bottom >= total) {
    return {
      topLines: lines,
      hiddenCount: 0,
      hiddenStartOld: null,
      hiddenEndOld: null,
      hiddenStartNew: null,
      hiddenEndNew: null,
      bottomLines: [],
    };
  }
  const hiddenStart = top;
  const hiddenEnd = total - bottom - 1;
  return {
    topLines: top > 0 ? lines.slice(0, top) : [],
    hiddenCount: total - top - bottom,
    hiddenStartOld: lines[hiddenStart]?.oldLine ?? null,
    hiddenEndOld: lines[hiddenEnd]?.oldLine ?? null,
    hiddenStartNew: lines[hiddenStart]?.newLine ?? null,
    hiddenEndNew: lines[hiddenEnd]?.newLine ?? null,
    bottomLines: bottom > 0 ? lines.slice(total - bottom) : [],
  };
}

export type DiffVirtualItem =
  | {
      kind: "hunk";
      id: string;
      hunkIndex: number;
      hunk: ExpandedHunk;
      following: boolean;
      estimatedHeight: number;
    }
  | { kind: "line"; id: string; line: DiffLine; hunkIndex?: number; estimatedHeight: number }
  | {
      kind: "gap";
      id: string;
      gapId: string;
      position: GapPosition;
      hiddenCount: number;
      startOldLine: number | null;
      endOldLine: number | null;
      startNewLine: number | null;
      endNewLine: number | null;
      estimatedHeight: number;
    }
  | { kind: "split-context"; id: string; line: DiffLine; estimatedHeight: number }
  | {
      kind: "split-change";
      id: string;
      hunkIndex: number;
      changeIndex: number;
      left: DiffLine[];
      right: DiffLine[];
      isFirstChunk: boolean;
      estimatedHeight: number;
    }
  | {
      kind: "split-connected";
      id: string;
      hunkIndex: number;
      blocks: ReviewBlock[];
      estimatedHeight: number;
    };

export type BuiltDiffLayout = {
  items: DiffVirtualItem[];
  hunkItemIndices: number[];
  changeItemIndices: number[];
};

export function buildDiffItems({
  shownHunks,
  groups,
  mode,
  connected,
  gapExpansions,
  lineHeight = 24,
}: {
  shownHunks: ExpandedHunk[];
  groups: ReviewBlock[][];
  mode: DiffMode;
  connected: boolean;
  gapExpansions: GapExpansionMap;
  lineHeight?: number;
}): BuiltDiffLayout {
  const items: DiffVirtualItem[] = [];
  const hunkItemIndices: number[] = [];
  const changeItemIndices: number[] = [];
  const hunkHeaderHeight = mode === "hunk" ? 39 : 33;
  const hunkSpacerHeight = mode === "hunk" ? 20 : 0;
  const gapBarHeight = 30;

  const pushGap = (lines: DiffLine[], gapId: string, position: GapPosition) => {
    if (!lines.length) return;
    const sliced = sliceGapLines(lines, gapExpansions[gapId]);
    for (let i = 0; i < sliced.topLines.length; i++) {
      items.push({
        kind: "line",
        id: `${gapId}-t-${i}`,
        line: sliced.topLines[i],
        estimatedHeight: lineHeight,
      });
    }
    if (sliced.hiddenCount > 0) {
      items.push({
        kind: "gap",
        id: `gap-${gapId}`,
        gapId,
        position,
        hiddenCount: sliced.hiddenCount,
        startOldLine: sliced.hiddenStartOld,
        endOldLine: sliced.hiddenEndOld,
        startNewLine: sliced.hiddenStartNew,
        endNewLine: sliced.hiddenEndNew,
        estimatedHeight: gapBarHeight,
      });
    }
    const bottomOffset = lines.length - sliced.bottomLines.length;
    for (let i = 0; i < sliced.bottomLines.length; i++) {
      items.push({
        kind: "line",
        id: `${gapId}-b-${bottomOffset + i}`,
        line: sliced.bottomLines[i],
        estimatedHeight: lineHeight,
      });
    }
  };

  for (let index = 0; index < shownHunks.length; index++) {
    const hunk = shownHunks[index];
    if (mode === "inline") {
      pushGap(hunk.before, `before-${index}`, index === 0 ? "top" : "between");
    }
    hunkItemIndices.push(items.length);
    const following = index > 0;
    items.push({
      kind: "hunk",
      id: `hunk-${index}`,
      hunkIndex: index,
      hunk,
      following,
      estimatedHeight: hunkHeaderHeight + (following ? hunkSpacerHeight : 0),
    });

    if (connected) {
      const blocks = groups[index] ?? [];
      const itemIndex = items.length;
      let totalLines = 0;
      for (const block of blocks) {
        if (block.kind === "context") {
          totalLines += 1;
        } else {
          changeItemIndices[block.index] = itemIndex;
          totalLines += Math.max(1, block.left.length, block.right.length);
        }
      }
      items.push({
        kind: "split-connected",
        id: `split-conn-${index}`,
        hunkIndex: index,
        blocks,
        estimatedHeight: Math.max(lineHeight, totalLines * lineHeight),
      });
    } else if (mode === "split") {
      const blocks = groups[index] ?? [];
      for (let b = 0; b < blocks.length; b++) {
        const block = blocks[b];
        if (block.kind === "context") {
          items.push({
            kind: "split-context",
            id: `sc-${index}-${b}`,
            line: block.line,
            estimatedHeight: lineHeight,
          });
          continue;
        }
        changeItemIndices[block.index] = items.length;
        const maxSide = Math.max(block.left.length, block.right.length);
        if (maxSide <= SPLIT_CHANGE_CHUNK_TRIGGER) {
          items.push({
            kind: "split-change",
            id: `sch-${index}-${b}`,
            hunkIndex: index,
            changeIndex: block.index,
            left: block.left,
            right: block.right,
            isFirstChunk: true,
            estimatedHeight: Math.max(1, maxSide) * lineHeight,
          });
        } else {
          for (let offset = 0; offset < maxSide; offset += SPLIT_CHANGE_CHUNK_LINES) {
            const left = block.left.slice(offset, offset + SPLIT_CHANGE_CHUNK_LINES);
            const right = block.right.slice(offset, offset + SPLIT_CHANGE_CHUNK_LINES);
            items.push({
              kind: "split-change",
              id: `sch-${index}-${b}-${offset}`,
              hunkIndex: index,
              changeIndex: block.index,
              left,
              right,
              isFirstChunk: offset === 0,
              estimatedHeight: Math.max(1, left.length, right.length) * lineHeight,
            });
          }
        }
      }
    } else {
      for (let lineIndex = 0; lineIndex < hunk.lines.length; lineIndex++) {
        items.push({
          kind: "line",
          id: `line-${index}-${lineIndex}`,
          line: hunk.lines[lineIndex],
          hunkIndex: index,
          estimatedHeight: lineHeight,
        });
      }
    }

    if (mode === "inline") {
      pushGap(hunk.after, `after-${index}`, "bottom");
    }
  }

  return { items, hunkItemIndices, changeItemIndices };
}

export function buildOffsets(
  items: DiffVirtualItem[],
  measuredHeights: ReadonlyMap<string, number>,
): Float64Array {
  const offsets = new Float64Array(items.length + 1);
  let y = 0;
  for (let i = 0; i < items.length; i++) {
    offsets[i] = y;
    const h = measuredHeights.get(items[i].id);
    y += h !== undefined && h > 0 ? h : items[i].estimatedHeight;
  }
  offsets[items.length] = y;
  return offsets;
}

export function findIndexAtOffset(offsets: Float64Array, targetY: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return 0;
  if (targetY <= 0) return 0;
  if (targetY >= offsets[count]) return count - 1;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (offsets[mid] <= targetY) low = mid;
    else high = mid - 1;
  }
  return low;
}

export type VirtualWindow = {
  start: number;
  end: number;
  paddingTop: number;
  paddingBottom: number;
  totalHeight: number;
};

export function computeVirtualWindow(
  offsets: Float64Array,
  scrollTop: number,
  viewportHeight: number,
  overscanPx = 480,
  initialHeight = 1400,
): VirtualWindow {
  const count = offsets.length - 1;
  const totalHeight = offsets[count] ?? 0;
  if (count <= 0) return { start: 0, end: 0, paddingTop: 0, paddingBottom: 0, totalHeight: 0 };
  const effectiveHeight = viewportHeight > 0 ? viewportHeight : initialHeight;
  const startY = Math.max(0, scrollTop - overscanPx);
  const endY = Math.min(totalHeight, scrollTop + effectiveHeight + overscanPx);
  const start = findIndexAtOffset(offsets, startY);
  const end = Math.min(count, findIndexAtOffset(offsets, endY) + 1);
  return {
    start,
    end,
    paddingTop: offsets[start],
    paddingBottom: Math.max(0, totalHeight - offsets[end]),
    totalHeight,
  };
}

export type RulerBucket = {
  key: string;
  firstChangeIndex: number;
  count: number;
  topPercent: number;
  heightPercent: number;
  kind: "added" | "removed" | "modified";
  line: number;
};

// Aggregates ruler markers when there are many changes so ChangeRuler never mounts hundreds of DOM buttons.
export function buildRulerBuckets(
  changes: Extract<ReviewBlock, { kind: "change" }>[],
  changeItemIndices: number[],
  offsets: Float64Array,
  maxBuckets = MAX_RULER_BUCKETS,
): RulerBucket[] {
  const totalHeight = offsets[offsets.length - 1] || 1;
  if (!changes.length) return [];
  const raw = changes.map((change) => {
    const itemIndex = changeItemIndices[change.index] ?? 0;
    const top = offsets[itemIndex] ?? 0;
    const next = offsets[itemIndex + 1] ?? top + 24;
    const kind: RulerBucket["kind"] = !change.left.length
      ? "added"
      : !change.right.length
        ? "removed"
        : "modified";
    return {
      index: change.index,
      topPercent: (top / totalHeight) * 100,
      heightPercent: Math.max(0.2, ((next - top) / totalHeight) * 100),
      kind,
      line: change.right[0]?.newLine ?? change.left[0]?.oldLine ?? 1,
    };
  });
  if (raw.length <= maxBuckets) {
    return raw.map((item) => ({
      key: String(item.index),
      firstChangeIndex: item.index,
      count: 1,
      topPercent: item.topPercent,
      heightPercent: item.heightPercent,
      kind: item.kind,
      line: item.line,
    }));
  }
  const slotSize = 100 / maxBuckets;
  const buckets = new Map<number, RulerBucket>();
  for (const item of raw) {
    const slot = Math.min(maxBuckets - 1, Math.max(0, Math.floor(item.topPercent / slotSize)));
    const existing = buckets.get(slot);
    if (!existing) {
      buckets.set(slot, {
        key: `slot-${slot}`,
        firstChangeIndex: item.index,
        count: 1,
        topPercent: item.topPercent,
        heightPercent: item.heightPercent,
        kind: item.kind,
        line: item.line,
      });
    } else {
      existing.count += 1;
      const bottom = Math.max(
        existing.topPercent + existing.heightPercent,
        item.topPercent + item.heightPercent,
      );
      existing.heightPercent = bottom - existing.topPercent;
      if (existing.kind !== item.kind) existing.kind = "modified";
    }
  }
  return Array.from(buckets.values());
}

export type ModelSearchMatch = {
  itemIndex: number;
  itemId: string;
  cellId: string;
  start: number;
  length: number;
};

export function searchDiffItems(
  items: DiffVirtualItem[],
  query: string,
  maxMatches = 10_000,
): ModelSearchMatch[] {
  if (!query) return [];
  const matches: ModelSearchMatch[] = [];
  const pushLine = (itemIndex: number, itemId: string, cellId: string, text: string) => {
    for (const start of findInText(text, query)) {
      matches.push({ itemIndex, itemId, cellId, start, length: query.length });
      if (matches.length >= maxMatches) return true;
    }
    return false;
  };
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === "line") {
      if (item.line.kind !== "note" && pushLine(i, item.id, item.id, item.line.text))
        return matches;
    } else if (item.kind === "split-context") {
      if (pushLine(i, item.id, `${item.id}:old`, item.line.text)) return matches;
      if (pushLine(i, item.id, `${item.id}:new`, item.line.text)) return matches;
    } else if (item.kind === "split-change") {
      for (let j = 0; j < item.left.length; j++) {
        if (pushLine(i, item.id, `${item.id}:old:${j}`, item.left[j].text)) return matches;
      }
      for (let j = 0; j < item.right.length; j++) {
        if (pushLine(i, item.id, `${item.id}:new:${j}`, item.right[j].text)) return matches;
      }
    } else if (item.kind === "split-connected") {
      for (let b = 0; b < item.blocks.length; b++) {
        const block = item.blocks[b];
        if (block.kind === "context") {
          if (pushLine(i, item.id, `${item.id}:${b}:old`, block.line.text)) return matches;
          if (pushLine(i, item.id, `${item.id}:${b}:new`, block.line.text)) return matches;
        } else {
          for (let j = 0; j < block.left.length; j++) {
            if (pushLine(i, item.id, `${item.id}:${b}:old:${j}`, block.left[j].text))
              return matches;
          }
          for (let j = 0; j < block.right.length; j++) {
            if (pushLine(i, item.id, `${item.id}:${b}:new:${j}`, block.right[j].text))
              return matches;
          }
        }
      }
    }
  }
  return matches;
}

export function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}
