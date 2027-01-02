import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { findInText, nextMatchIndex } from "./textSearch";
import type { ModelSearchMatch } from "./diffVirtual";
import "./FileFind.css";

// Code cells of the diff (split and unified), the file contents, blame and the Markdown preview.
const searchedCells =
  ".diff-code, .file-code-line, .markdown-preview > :not(ul), .markdown-preview li";
// Diff markers that are not part of the file's text.
const skippedText = ".diff-sign, .diff-newline-note";
const maxMatches = 10_000;
// The highlight registry is global: the find bar that ran last owns it.
let highlightOwner: symbol | null = null;
const highlights = () =>
  typeof Highlight === "undefined" || typeof CSS === "undefined" || !CSS.highlights
    ? null
    : CSS.highlights;

function collectCellTextNodes(cell: HTMLElement): {
  nodes: Text[];
  offsets: number[];
  text: string;
} {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest(skippedText)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  const offsets: number[] = [];
  let text = "";
  for (const node of nodes) {
    offsets.push(text.length);
    text += node.data;
  }
  return { nodes, offsets, text };
}

function createRangeInCell(
  nodes: Text[],
  offsets: number[],
  start: number,
  end: number,
): Range | null {
  if (!nodes.length) return null;
  const locate = (offset: number, isEnd: boolean) => {
    let index = nodes.length - 1;
    while (index > 0 && (isEnd ? offsets[index] >= offset : offsets[index] > offset)) index--;
    const local = Math.max(0, Math.min(nodes[index].data.length, offset - offsets[index]));
    return [nodes[index], local] as const;
  };
  try {
    const range = document.createRange();
    range.setStart(...locate(start, false));
    range.setEnd(...locate(end, true));
    return range;
  } catch {
    return null;
  }
}

function collectMatches(scope: HTMLElement, query: string): Range[] {
  const ranges: Range[] = [];
  for (const cell of Array.from(scope.querySelectorAll<HTMLElement>(searchedCells))) {
    const { nodes, offsets, text } = collectCellTextNodes(cell);
    if (!nodes.length) continue;
    for (const start of findInText(text, query)) {
      const range = createRangeInCell(nodes, offsets, start, start + query.length);
      if (range) ranges.push(range);
      if (ranges.length >= maxMatches) return ranges;
    }
  }
  return ranges;
}

function collectMountedModelRanges(
  scope: HTMLElement,
  matches: ModelSearchMatch[],
  currentIndex: number,
): { all: Range[]; current: Range | null } {
  const byCell = new Map<string, Array<{ match: ModelSearchMatch; index: number }>>();
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    let list = byCell.get(m.cellId);
    if (!list) {
      list = [];
      byCell.set(m.cellId, list);
    }
    list.push({ match: m, index: i });
  }
  const all: Range[] = [];
  let current: Range | null = null;
  for (const cell of Array.from(scope.querySelectorAll<HTMLElement>("[data-search-cell]"))) {
    const cellId = cell.dataset.searchCell;
    if (!cellId) continue;
    const cellMatches = byCell.get(cellId);
    if (!cellMatches?.length) continue;
    const { nodes, offsets } = collectCellTextNodes(cell);
    if (!nodes.length) continue;
    for (const { match, index } of cellMatches) {
      const range = createRangeInCell(nodes, offsets, match.start, match.start + match.length);
      if (!range) continue;
      all.push(range);
      if (index === currentIndex) current = range;
    }
  }
  return { all, current };
}

// Scrolls the container only as far as needed to show the match, horizontally too for long lines.
function reveal(container: HTMLElement, range: Range, horizontalOnly = false) {
  const box = range.getBoundingClientRect(),
    view = container.getBoundingClientRect();
  if (!box.width && !box.height) return;
  const margin = 40;
  if (!horizontalOnly && (box.top < view.top + margin || box.bottom > view.bottom - margin)) {
    container.scrollTop += box.top - view.top - container.clientHeight / 2;
  }
  if (box.left < view.left + margin || box.right > view.right - margin) {
    container.scrollLeft += box.left - view.left - container.clientWidth / 3;
  }
}

export type ModelSearchAdapter = {
  search: (query: string) => ModelSearchMatch[];
  reveal: (match: ModelSearchMatch) => void;
  revision: number;
};

export default function FileFind({
  open,
  scope,
  focusRequest,
  onClose,
  modelSearch,
}: {
  open: boolean;
  scope: RefObject<HTMLElement | null>;
  focusRequest: number;
  onClose: () => void;
  modelSearch?: ModelSearchAdapter;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const owner = useRef(Symbol("file-find"));
  const [query, setQuery] = useState("");
  const [domMatches, setDomMatches] = useState<Range[]>([]);
  const [modelMatches, setModelMatches] = useState<ModelSearchMatch[]>([]);
  const [current, setCurrent] = useState(-1);
  // Revealing waits for the user to search or step, so a re-render of the file does not move the view.
  const pendingReveal = useRef(false);
  const useModel = !!modelSearch;
  const totalCount = useModel ? modelMatches.length : domMatches.length;

  useLayoutEffect(() => {
    if (open) {
      input.current?.focus();
      input.current?.select();
    }
  }, [open, focusRequest]);

  // Model-based search: scans the full underlying data model regardless of virtualized DOM rows.
  useEffect(() => {
    if (!useModel) {
      setModelMatches([]);
      return;
    }
    if (!open || !query) {
      setModelMatches([]);
      setCurrent(-1);
      return;
    }
    const found = modelSearch.search(query);
    setModelMatches(found);
    setCurrent((index) => (found.length ? Math.min(Math.max(index, 0), found.length - 1) : -1));
  }, [useModel, open, query, modelSearch?.revision]);

  // DOM-based search (Code / Preview / Blame views).
  useEffect(() => {
    if (useModel) {
      setDomMatches([]);
      return;
    }
    const element = scope.current;
    if (!open || !element || !query) {
      setDomMatches([]);
      setCurrent(-1);
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      const found = collectMatches(element, query);
      setDomMatches(found);
      setCurrent((index) => (found.length ? Math.min(Math.max(index, 0), found.length - 1) : -1));
    };
    update();
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(update);
    });
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [useModel, open, query, scope]);

  // Apply CSS.highlights for DOM mode.
  useEffect(() => {
    if (useModel) return;
    const registry = highlights();
    if (!registry) return;
    if (!open || !domMatches.length) {
      if (highlightOwner === owner.current) {
        registry.delete("file-find-match");
        registry.delete("file-find-current");
        highlightOwner = null;
      }
      return;
    }
    highlightOwner = owner.current;
    registry.set("file-find-match", new Highlight(...domMatches));
    if (domMatches[current]) registry.set("file-find-current", new Highlight(domMatches[current]));
    else registry.delete("file-find-current");
  }, [useModel, open, domMatches, current]);

  // Apply CSS.highlights for currently mounted cells in virtualized model mode, syncing on scroll/DOM updates.
  useEffect(() => {
    if (!useModel) return;
    const element = scope.current;
    const registry = highlights();
    if (!open || !element || !modelMatches.length) {
      if (registry && highlightOwner === owner.current) {
        registry.delete("file-find-match");
        registry.delete("file-find-current");
        highlightOwner = null;
      }
      return;
    }
    let frame = 0;
    const sync = () => {
      frame = 0;
      const { all, current: currentRange } = collectMountedModelRanges(
        element,
        modelMatches,
        current,
      );
      if (registry) {
        highlightOwner = owner.current;
        if (all.length) registry.set("file-find-match", new Highlight(...all));
        else registry.delete("file-find-match");
        if (currentRange) registry.set("file-find-current", new Highlight(currentRange));
        else registry.delete("file-find-current");
      }
    };
    sync();
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(sync);
    });
    observer.observe(element, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [useModel, open, modelMatches, current, scope]);

  useEffect(
    () => () => {
      const registry = highlights();
      if (registry && highlightOwner === owner.current) {
        registry.delete("file-find-match");
        registry.delete("file-find-current");
        highlightOwner = null;
      }
    },
    [],
  );

  // Reveal active match in DOM mode.
  useEffect(() => {
    if (useModel || !pendingReveal.current || !scope.current || !domMatches[current]) return;
    pendingReveal.current = false;
    reveal(scope.current, domMatches[current]);
  }, [useModel, domMatches, current, scope]);

  // Reveal active match in model mode (virtual scroll first, then horizontal scroll if needed).
  useEffect(() => {
    if (!useModel || !pendingReveal.current || !modelMatches[current] || !modelSearch) return;
    pendingReveal.current = false;
    const target = modelMatches[current];
    modelSearch.reveal(target);
    let frame = requestAnimationFrame(() => {
      frame = 0;
      const element = scope.current;
      if (!element) return;
      const { current: range } = collectMountedModelRanges(element, modelMatches, current);
      if (range) reveal(element, range, true);
    });
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [useModel, modelMatches, current, modelSearch, scope]);

  const step = (backwards: boolean) => {
    if (!totalCount) return;
    pendingReveal.current = true;
    setCurrent((index) => nextMatchIndex(index, totalCount, backwards));
  };
  if (!open) return null;
  const status = !query
    ? ""
    : totalCount
      ? t("find.position", { current: current + 1, total: totalCount })
      : t("find.noResults");
  return (
    <div className="file-find" role="search" aria-label={t("find.label")}>
      <Icon name="search" size={14} />
      <input
        ref={input}
        type="search"
        value={query}
        placeholder={t("find.placeholder")}
        aria-label={t("find.label")}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          pendingReveal.current = true;
          setCurrent(0);
          setQuery(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            step(event.shiftKey);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      />
      <span
        className="file-find-count"
        role="status"
        aria-live="polite"
        data-empty={query && !totalCount ? "true" : undefined}
      >
        {status}
      </span>
      <button
        className="icon-button file-find-previous"
        disabled={!totalCount}
        aria-label={t("find.previous")}
        title={t("find.previousShortcut")}
        onClick={() => step(true)}
      >
        <Icon name="chevron-down" size={14} />
      </button>
      <button
        className="icon-button"
        disabled={!totalCount}
        aria-label={t("find.next")}
        title={t("find.nextShortcut")}
        onClick={() => step(false)}
      >
        <Icon name="chevron-down" size={14} />
      </button>
      <button
        className="icon-button"
        aria-label={t("find.close")}
        title={t("find.closeShortcut")}
        onClick={onClose}
      >
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}
