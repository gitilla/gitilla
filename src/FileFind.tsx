import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { findInText, nextMatchIndex } from "./textSearch";
import "./FileFind.css";

// Code cells of the diff (split and unified), the file contents, blame and the Markdown preview.
const searchedCells = ".diff-code, .file-code-line, .markdown-preview > :not(ul), .markdown-preview li";
// Diff markers that are not part of the file's text.
const skippedText = ".diff-sign, .diff-newline-note";
const maxMatches = 10_000;
// The highlight registry is global: the find bar that ran last owns it.
let highlightOwner: symbol | null = null;
const highlights = () => typeof Highlight === "undefined" || typeof CSS === "undefined" || !CSS.highlights ? null : CSS.highlights;

function collectMatches(scope: HTMLElement, query: string): Range[] {
  const ranges: Range[] = [];
  for (const cell of Array.from(scope.querySelectorAll<HTMLElement>(searchedCells))) {
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, { acceptNode: (node) => node.parentElement?.closest(skippedText) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
    if (!nodes.length) continue;
    const offsets: number[] = [];
    let text = "";
    for (const node of nodes) { offsets.push(text.length); text += node.data; }
    // Maps an offset in the cell's text back to the text node that holds it.
    const locate = (offset: number, end: boolean) => {
      let index = nodes.length - 1;
      while (index > 0 && (end ? offsets[index] >= offset : offsets[index] > offset)) index--;
      return [nodes[index], offset - offsets[index]] as const;
    };
    for (const start of findInText(text, query)) {
      const range = document.createRange();
      range.setStart(...locate(start, false));
      range.setEnd(...locate(start + query.length, true));
      ranges.push(range);
      if (ranges.length >= maxMatches) return ranges;
    }
  }
  return ranges;
}

// Scrolls the container only as far as needed to show the match, horizontally too for long lines.
function reveal(container: HTMLElement, range: Range) {
  const box = range.getBoundingClientRect(), view = container.getBoundingClientRect();
  if (!box.width && !box.height) return;
  const margin = 40;
  if (box.top < view.top + margin || box.bottom > view.bottom - margin) container.scrollTop += box.top - view.top - container.clientHeight / 2;
  if (box.left < view.left + margin || box.right > view.right - margin) container.scrollLeft += box.left - view.left - container.clientWidth / 3;
}

export default function FileFind({ open, scope, focusRequest, onClose }: { open: boolean; scope: RefObject<HTMLElement | null>; focusRequest: number; onClose: () => void }) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const owner = useRef(Symbol("file-find"));
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Range[]>([]);
  const [current, setCurrent] = useState(-1);
  // Revealing waits for the user to search or step, so a re-render of the file does not move the view.
  const pendingReveal = useRef(false);
  useLayoutEffect(() => { if (open) { input.current?.focus(); input.current?.select(); } }, [open, focusRequest]);
  // The file loads and re-renders on its own (view, mode, refresh): matches follow the content.
  useEffect(() => {
    const element = scope.current;
    if (!open || !element || !query) { setMatches([]); setCurrent(-1); return; }
    let frame = 0;
    const update = () => {
      frame = 0;
      const found = collectMatches(element, query);
      setMatches(found);
      setCurrent((index) => found.length ? Math.min(Math.max(index, 0), found.length - 1) : -1);
    };
    update();
    const observer = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(update); });
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [open, query, scope]);
  useEffect(() => {
    const registry = highlights();
    if (!registry) return;
    if (!open || !matches.length) {
      if (highlightOwner === owner.current) { registry.delete("file-find-match"); registry.delete("file-find-current"); highlightOwner = null; }
      return;
    }
    highlightOwner = owner.current;
    registry.set("file-find-match", new Highlight(...matches));
    if (matches[current]) registry.set("file-find-current", new Highlight(matches[current])); else registry.delete("file-find-current");
  }, [open, matches, current]);
  useEffect(() => () => {
    const registry = highlights();
    if (registry && highlightOwner === owner.current) { registry.delete("file-find-match"); registry.delete("file-find-current"); highlightOwner = null; }
  }, []);
  useEffect(() => {
    if (!pendingReveal.current || !scope.current || !matches[current]) return;
    pendingReveal.current = false;
    reveal(scope.current, matches[current]);
  }, [matches, current, scope]);
  const step = (backwards: boolean) => {
    if (!matches.length) return;
    pendingReveal.current = true;
    setCurrent((index) => nextMatchIndex(index, matches.length, backwards));
  };
  if (!open) return null;
  const status = !query ? "" : matches.length ? t("find.position", { current: current + 1, total: matches.length }) : t("find.noResults");
  return <div className="file-find" role="search" aria-label={t("find.label")}>
    <Icon name="search" size={14} />
    <input ref={input} type="search" value={query} placeholder={t("find.placeholder")} aria-label={t("find.label")} spellCheck={false} autoComplete="off" onChange={(event) => { pendingReveal.current = true; setCurrent(0); setQuery(event.target.value); }} onKeyDown={(event) => {
      if (event.key === "Enter") { event.preventDefault(); step(event.shiftKey); }
      else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
    }} />
    <span className="file-find-count" role="status" aria-live="polite" data-empty={query && !matches.length ? "true" : undefined}>{status}</span>
    <button className="icon-button file-find-previous" disabled={!matches.length} aria-label={t("find.previous")} title={t("find.previousShortcut")} onClick={() => step(true)}><Icon name="chevron-down" size={14} /></button>
    <button className="icon-button" disabled={!matches.length} aria-label={t("find.next")} title={t("find.nextShortcut")} onClick={() => step(false)}><Icon name="chevron-down" size={14} /></button>
    <button className="icon-button" aria-label={t("find.close")} title={t("find.closeShortcut")} onClick={onClose}><Icon name="x" size={14} /></button>
  </div>;
}
