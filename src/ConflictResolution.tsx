import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import ConfirmDialog from "./ConfirmDialog";
import CopyButton from "./CopyButton";
import { showToast } from "./Toasts";
import { highlightedLines, languageForPath } from "./syntax";
import {
  changedSpan,
  conflictLabels,
  conflictParts,
  composeConflict,
  composeConflictLines,
  editedConflictText,
  escapeHtml,
  hasConflictMarkers,
  lockfileCommand,
  markHtml,
  nextUnresolvedBlock,
  textLines,
  type ConflictFile,
  type ConflictPart,
  type LineChoices,
  type OutputLine,
} from "./conflicts";
import { isMac } from "./keyboard";
import "./ConflictResolution.css";

type Side = "ours" | "theirs";
type Conflict = Extract<ConflictPart, { kind: "conflict" }>;
const sides = ["ours", "theirs"] as const;
const letter = (side: Side) => (side === "ours" ? "A" : "B");
const plain = (line: string) => line.replace(/\r?\n$/, "");
const matches = (line: string, query: string) =>
  !!query && line.toLowerCase().includes(query.toLowerCase());
// Unchanged lines kept around each conflict; longer runs fold, so lockfiles with few conflicts stay light.
const contextLines = 3;
// Shortcut hints in the platform's own notation.
const shortcutLabel = (name: string, shift = false) =>
  isMac ? `${shift ? "⇧" : ""}⌘${name}` : `Ctrl+${shift ? "Shift+" : ""}${name}`;
// Past this many output lines the tinted mirror and gutter cost more than they help: the textarea shows plain text.
const mirrorLimit = 10_000;

// One HTML string per line, syntax-highlighted when the language is known and the text is small enough.
function htmlLines(text: string, path: string): string[] {
  const language = languageForPath(path),
    lines = textLines(text).map(plain);
  if (!language || text.length > 200_000) return lines.map(escapeHtml);
  try {
    return highlightedLines(lines.join("\n"), language);
  } catch {
    return lines.map(escapeHtml);
  }
}

// A real checkbox (keyboard, screen readers) drawn as a small side-colored toggle: "+" to take, check when taken, dash when partial.
// React has no `indeterminate` attribute, so it is set on the element.
function PickBox({
  checked,
  mixed,
  label,
  disabled,
  onChange,
}: {
  checked: boolean;
  mixed: boolean;
  label: string;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <span className="merge-toggle">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        title={label}
        ref={(element) => {
          if (element) element.indeterminate = mixed;
        }}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="merge-toggle-mark" aria-hidden="true">
        <Icon name={mixed ? "minus" : checked ? "check" : "plus"} size={11} />
      </span>
    </span>
  );
}

// Every block taken from one side; a block where that side has no lines resolves to nothing.
function takeSide(parts: ConflictPart[], choices: LineChoices, side: Side): LineChoices {
  const next = { ...choices };
  parts.forEach((part, index) => {
    if (part.kind !== "conflict") return;
    next[index] = part[side].length
      ? { ...(next[index] ?? { ours: [], theirs: [] }), [side]: part[side].map((_, i) => i) }
      : { ours: [], theirs: [] };
  });
  return next;
}

function BranchName({ name }: { name: string }) {
  return name ? <span className="merge-branch">{name}</span> : null;
}

// Merge tool: A and B side by side on one aligned grid (one scroll), a checkbox per conflict block and per line.
export function ConflictChoices({
  parts,
  choices,
  onChange,
  disabled,
  labels = { ours: "", theirs: "" },
  whole,
  wholeDisabled = disabled,
  onWhole,
  missing,
  html,
  query = "",
}: {
  parts: ConflictPart[];
  choices: LineChoices;
  onChange: (choices: LineChoices) => void;
  disabled: boolean;
  labels?: { ours: string; theirs: string };
  whole?: Side | null;
  wholeDisabled?: boolean;
  onWhole?: (side: Side) => void;
  missing?: Partial<Record<Side, boolean>>;
  html?: Record<Side, string[]>;
  query?: string;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const blocks = parts.flatMap((part, index) => (part.kind === "conflict" ? [index] : []));
  const set = (index: number, side: Side, lines: number[]) => {
    const selected = choices[index] ?? { ours: [], theirs: [] },
      next = { ...selected, [side]: lines },
      rest = { ...choices };
    // Unticking every line puts the block back to unresolved; "Neither" is the explicit empty choice.
    if (next.ours.length || next.theirs.length) rest[index] = next;
    else delete rest[index];
    onChange(rest);
  };
  const sideAll = (side: Side, checked: boolean) => {
    if (checked) return onChange(takeSide(parts, choices, side));
    const next = { ...choices };
    for (const index of blocks) {
      const selected = next[index];
      if (!selected) continue;
      const value = { ...selected, [side]: [] };
      if (value.ours.length || value.theirs.length) next[index] = value;
      else delete next[index];
    }
    onChange(next);
  };
  // A block counts as taken from a side when all its lines are picked, or, for an empty side, when it resolves to nothing.
  const taken = (index: number, side: Side) => {
    const part = parts[index] as Conflict,
      selected = choices[index];
    return part[side].length
      ? selected?.[side].length === part[side].length
      : !!selected && !selected.ours.length && !selected.theirs.length;
  };
  const number = { ours: 0, theirs: 0 };
  const code = (side: Side, n: number, line: string) => html?.[side][n] ?? escapeHtml(plain(line));
  return (
    <div className="merge-panes" role="group" aria-label={t("conflicts.resolve")}>
      {sides.map((side) => {
        const all = blocks.every((index) => taken(index, side)),
          some = blocks.some((index) => taken(index, side) || !!choices[index]?.[side].length);
        return (
          <div key={side} className={`merge-pane-head ${side}`}>
            <PickBox
              checked={all}
              mixed={some && !all}
              disabled={disabled}
              label={t("conflicts.takeAllFromSide", { side: letter(side) })}
              onChange={(checked) => sideAll(side, checked)}
            />
            <span className="merge-side-tag" aria-hidden="true">
              {letter(side)}
            </span>
            <span className="merge-pane-title">
              <strong>
                {t(side === "ours" ? "conflicts.currentVersion" : "conflicts.incomingVersion")}
              </strong>
              <BranchName name={labels[side]} />
            </span>
            {onWhole && (
              <button
                type="button"
                className="merge-ghost"
                disabled={wholeDisabled}
                aria-pressed={whole === side}
                title={t(
                  side === "ours" ? "conflicts.useWholeCurrent" : "conflicts.useWholeIncoming",
                )}
                onClick={() => onWhole(side)}
              >
                {t("conflicts.useWholeFile")}
                {missing?.[side] && ` · ${t("file.delete")}`}
              </button>
            )}
          </div>
        );
      })}
      {parts.map((part, index) => {
        if (part.kind === "context") {
          const lines = textLines(part.text),
            start = { ...number };
          number.ours += lines.length;
          number.theirs += lines.length;
          const head = index === 0 ? 0 : contextLines,
            tail = index === parts.length - 1 ? 0 : contextLines,
            hidden = lines.length - head - tail;
          // A search hit inside the fold opens it, so every match stays reachable.
          const folded =
            hidden > contextLines * 2 &&
            !expanded.has(index) &&
            !lines.slice(head, head + hidden).some((line) => matches(line, query));
          const row = (side: Side, i: number) => (
            <div className={`merge-line${matches(lines[i], query) ? " is-match" : ""}`} key={i}>
              <span className="merge-check" />
              <span className="merge-number">{start[side] + i + 1}</span>
              <code
                dangerouslySetInnerHTML={{ __html: code(side, start[side] + i, lines[i]) || " " }}
              />
            </div>
          );
          const range = (from: number, to: number, side: Side) =>
            Array.from({ length: to - from }, (_, i) => row(side, from + i));
          return (
            <Fragment key={index}>
              {sides.map((side) => (
                <div key={side} className={`merge-cell is-context ${side}`}>
                  {folded ? (
                    <>
                      {range(0, head, side)}
                      <button
                        type="button"
                        className="merge-fold"
                        title={t("conflicts.showUnchangedLines")}
                        onClick={() => setExpanded((value) => new Set(value).add(index))}
                      >
                        <Icon name="ellipsis" size={13} />
                        {t("conflicts.unchangedLines", { count: hidden })}
                      </button>
                      {range(lines.length - tail, lines.length, side)}
                    </>
                  ) : (
                    range(0, lines.length, side)
                  )}
                </div>
              ))}
            </Fragment>
          );
        }
        const block = blocks.indexOf(index) + 1,
          selected = choices[index],
          start = { ...number };
        number.ours += part.ours.length;
        number.theirs += part.theirs.length;
        const both = !!selected?.ours.length && !!selected.theirs.length;
        return (
          <Fragment key={index}>
            <div
              className={`merge-hunk-bar ${selected ? "is-resolved" : "is-open"}`}
              data-conflict={block}
            >
              {sides.map((side) => {
                const lines = part[side],
                  chosen = selected?.[side] ?? [];
                // A side with no lines can still be taken: it resolves the block to nothing, like "Neither".
                const empty = lines.length === 0;
                const take = (checked: boolean) => {
                  if (!empty) return set(index, side, checked ? lines.map((_, i) => i) : []);
                  const rest = { ...choices };
                  if (checked) rest[index] = { ours: [], theirs: [] };
                  else delete rest[index];
                  onChange(rest);
                };
                return (
                  <div key={side} className="merge-hunk-half">
                    {side === "ours" && (
                      <span className="merge-hunk-title">
                        <Icon name={selected ? "circle-check" : "git-merge"} size={13} />
                        <strong>{t("conflicts.number", { number: block })}</strong>
                        <span className="merge-hunk-state">
                          {selected ? t("conflicts.resolved") : t("conflicts.unresolved")}
                        </span>
                      </span>
                    )}
                    <label className="merge-block-pick">
                      <PickBox
                        checked={taken(index, side)}
                        mixed={chosen.length > 0 && chosen.length < lines.length}
                        disabled={disabled}
                        label={t("conflicts.takeBlockFromSide", { block, side: letter(side) })}
                        onChange={take}
                      />
                      <span className="merge-side-tag" aria-hidden="true">
                        {letter(side)}
                      </span>
                      <span className="merge-block-label">
                        <strong>{t("conflicts.takeSide", { side: letter(side) })}</strong>
                        <span>
                          {empty
                            ? t("conflicts.removesLines")
                            : t("conflicts.lineCount", { count: lines.length })}
                        </span>
                      </span>
                    </label>
                    {side === "theirs" && (
                      <span className="merge-hunk-actions">
                        {both && (
                          <button
                            type="button"
                            className="merge-ghost"
                            disabled={disabled}
                            title={t("conflicts.swapOrder")}
                            onClick={() =>
                              onChange({
                                ...choices,
                                [index]: { ...selected!, theirsFirst: !selected!.theirsFirst },
                              })
                            }
                          >
                            {selected!.theirsFirst
                              ? t("conflicts.orderBThenA")
                              : t("conflicts.orderAThenB")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="merge-ghost"
                          disabled={disabled}
                          aria-pressed={
                            !!selected && !selected.ours.length && !selected.theirs.length
                          }
                          onClick={() =>
                            onChange({ ...choices, [index]: { ours: [], theirs: [] } })
                          }
                        >
                          {t("conflicts.neither")}
                        </button>
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
            {sides.map((side) => {
              const lines = part[side],
                other = part[side === "ours" ? "theirs" : "ours"],
                chosen = selected?.[side] ?? [];
              return (
                <div
                  key={side}
                  className={`merge-cell is-conflict ${side}${selected ? " is-resolved" : ""}`}
                >
                  {lines.map((line, i) => {
                    const span = other[i] === undefined ? null : changedSpan(line, other[i]);
                    const markup = span
                      ? markHtml(
                          code(side, start[side] + i, line),
                          span.start,
                          side === "ours" ? span.endA : span.endB,
                          "merge-word",
                        )
                      : code(side, start[side] + i, line);
                    return (
                      <label
                        className={`merge-line is-change${chosen.includes(i) ? " is-picked" : ""}${matches(line, query) ? " is-match" : ""}`}
                        key={i}
                      >
                        <span className="merge-check">
                          <PickBox
                            checked={chosen.includes(i)}
                            mixed={false}
                            disabled={disabled}
                            label={t("conflicts.includeLine", {
                              line: i + 1,
                              block,
                              side: letter(side),
                            })}
                            onChange={(checked) =>
                              set(
                                index,
                                side,
                                checked
                                  ? [...chosen, i].sort((a, b) => a - b)
                                  : chosen.filter((n) => n !== i),
                              )
                            }
                          />
                        </span>
                        <span className="merge-number">{start[side] + i + 1}</span>
                        <code dangerouslySetInnerHTML={{ __html: markup || " " }} />
                      </label>
                    );
                  })}
                </div>
              );
            })}
          </Fragment>
        );
      })}
    </div>
  );
}

// The result is a plain textarea with transparent text; a mirror behind it draws syntax colors, the origin tint and line numbers.
function OutputEditor({
  value,
  sources,
  path,
  query,
  disabled,
  editor,
  onChange,
}: {
  value: string;
  sources: OutputLine["source"][] | null;
  path: string;
  query: string;
  disabled: boolean;
  editor: RefObject<HTMLTextAreaElement | null>;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const mirror = useRef<HTMLPreElement>(null),
    gutter = useRef<HTMLDivElement>(null);
  const raw = useMemo(() => textLines(value), [value]);
  const lines = useMemo(
    () => (raw.length > mirrorLimit ? [] : htmlLines(value, path)),
    [raw, value, path],
  );
  const count = raw.length + (value === "" || value.endsWith("\n") ? 1 : 0),
    plainText = count > mirrorLimit;
  return (
    <div className="merge-output-editor">
      {!plainText && (
        <div ref={gutter} className="merge-output-gutter" aria-hidden="true">
          {Array.from({ length: count }, (_, i) => (
            <span key={i}>{i + 1}</span>
          ))}
        </div>
      )}
      <div className={`merge-output-code${plainText ? " is-plain" : ""}`}>
        {!plainText && (
          <pre ref={mirror} className="merge-output-mirror" aria-hidden="true">
            {lines.map((line, i) => (
              <span
                key={i}
                className={`${sources?.[i] ? `is-${sources[i]}` : ""}${matches(raw[i] ?? "", query) ? " is-match" : ""}`}
                dangerouslySetInnerHTML={{ __html: line || " " }}
              />
            ))}
          </pre>
        )}
        <textarea
          ref={editor}
          id="conflict-result"
          aria-label={t("conflicts.outputLabel")}
          value={value}
          disabled={disabled}
          spellCheck={false}
          wrap="off"
          onScroll={(event) => {
            const { scrollTop, scrollLeft } = event.currentTarget;
            if (mirror.current) {
              mirror.current.scrollTop = scrollTop;
              mirror.current.scrollLeft = scrollLeft;
            }
            if (gutter.current) gutter.current.scrollTop = scrollTop;
          }}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    </div>
  );
}

export default function ConflictResolution({
  repositoryPath,
  filePath,
  operation,
  onBusyChange,
  onClose,
  onResolved,
  maximized,
  onToggleMaximize,
}: {
  repositoryPath: string;
  filePath: string;
  operation: { current: boolean };
  onBusyChange: (value: boolean) => void;
  onClose: () => void;
  onResolved: () => void;
  /** The same full-window toggle as the diff panel, so both sides get room for long lines. */
  maximized: boolean;
  onToggleMaximize: () => void;
}) {
  const { t, message } = useI18n();
  const navigating = useRef(0),
    panes = useRef<HTMLDivElement>(null),
    editor = useRef<HTMLTextAreaElement>(null),
    search = useRef<HTMLInputElement>(null);
  const [snapshot, setSnapshot] = useState<ConflictFile | null>(null);
  const [text, setText] = useState("");
  const [choice, setChoice] = useState<"ours" | "theirs" | "result">("result");
  const [choices, setChoices] = useState<LineChoices>({});
  const [history, setHistory] = useState<{ past: LineChoices[]; future: LineChoices[] }>({
    past: [],
    future: [],
  });
  const [loading, setLoading] = useState(true),
    [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(false);
  const [current, setCurrent] = useState(1);
  const [query, setQuery] = useState(""),
    [hit, setHit] = useState(-1),
    [hits, setHits] = useState(0);
  const [ruler, setRuler] = useState<number[]>([]);
  const [dirty, setDirty] = useState(false),
    [closing, setClosing] = useState<"close" | "reload" | null>(null),
    [reload, setReload] = useState(0);
  useEffect(() => {
    // Reserve app mutations while the editor owns an unsaved result; external Git is checked on save.
    operation.current = true;
    onBusyChange(true);
    return () => {
      operation.current = false;
      onBusyChange(false);
    };
  }, []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setSnapshot(null);
    setError("");
    invoke<ConflictFile>("repository_conflict", { path: repositoryPath, filePath })
      .then((file) => {
        if (!active) return;
        setSnapshot(file);
        setText(file.worktree ?? "");
        setChoice(
          file.worktree === null && !file.ours
            ? "ours"
            : file.worktree === null && !file.theirs
              ? "theirs"
              : "result",
        );
        setChoices({});
        setHistory({ past: [], future: [] });
        setDirty(false);
        setManual(false);
        setCurrent(1);
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, filePath, reload]);
  const large = !!snapshot?.large,
    command = lockfileCommand(filePath);
  const parts = useMemo(
    () =>
      snapshot && !snapshot.large
        ? conflictParts(snapshot.worktree ?? "", snapshot.markerSize)
        : null,
    [snapshot],
  );
  const blocks = useMemo(
    () => parts?.flatMap((part, index) => (part.kind === "conflict" ? [index] : [])) ?? [],
    [parts],
  );
  // Each side rebuilt from the markers and highlighted once, so tokens spanning lines keep their colors.
  const html = useMemo(
    () =>
      parts
        ? (Object.fromEntries(
            sides.map((side) => [
              side,
              htmlLines(
                parts
                  .map((part) => (part.kind === "context" ? part.text : part[side].join("")))
                  .join(""),
                filePath,
              ),
            ]),
          ) as Record<Side, string[]>)
        : undefined,
    [parts, filePath],
  );
  const open = blocks.filter((index) => !choices[index]).length;
  const resolvedCount = blocks.length - open;
  const nextOpen = nextUnresolvedBlock(blocks, choices, current, 1);
  const deleted = choice !== "result" && snapshot?.[choice] === null;
  const output = choice === "result" ? text : (snapshot?.[choice]?.text ?? "");
  // Whole-file mode has no output to edit: it is resolved once a side is picked.
  const unresolved =
    !!snapshot &&
    !deleted &&
    (large ? choice === "result" : hasConflictMarkers(output, snapshot.markerSize));
  const composed = useMemo(
    () => (parts ? composeConflictLines(parts, choices) : []),
    [parts, choices],
  );
  const sources =
    manual || !parts
      ? null
      : choice === "result"
        ? composed.map((line) => line.source)
        : textLines(output).map(() => choice);
  // Conflict positions for the overview ruler, measured from the aligned grid.
  useEffect(() => {
    const element = panes.current;
    if (!element) return;
    const measure = () =>
      setRuler(
        [...element.querySelectorAll<HTMLElement>("[data-conflict]")].map(
          (bar) => bar.offsetTop / Math.max(1, element.scrollHeight),
        ),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [parts, loading]);
  useEffect(() => {
    setHits(query ? (panes.current?.querySelectorAll(".merge-line.is-match").length ?? 0) : 0);
  }, [query, parts]);
  function pick(next: LineChoices) {
    if (!parts) return;
    setHistory(({ past }) => ({ past: [...past.slice(-99), choices], future: [] }));
    setChoices(next);
    setText(composeConflict(parts, next));
    setChoice("result");
    setDirty(true);
  }
  function step(direction: "past" | "future") {
    const stack = history[direction];
    if (!parts || manual || pending || !stack.length) return;
    const target = stack[stack.length - 1],
      other = direction === "past" ? "future" : "past";
    setHistory({
      [direction]: stack.slice(0, -1),
      [other]: [...history[other], choices],
    } as typeof history);
    setChoices(target);
    setText(composeConflict(parts, target));
    setChoice("result");
    setDirty(true);
  }
  function goTo(block: number) {
    if (!blocks.length) return;
    const target = Math.max(1, Math.min(blocks.length, block));
    setCurrent(target);
    // Smooth scrolling fires scroll events; keep the chosen conflict instead of the one passing under the header.
    navigating.current = Date.now() + 800;
    panes.current
      ?.querySelector(`[data-conflict="${target}"]`)
      ?.scrollIntoView({ block: "start", behavior: "smooth" });
    // The output follows, so the picked lines are visible below.
    const line = composed.findIndex((entry) => entry.part === blocks[target - 1]);
    if (editor.current && line >= 0 && !manual && choice === "result")
      editor.current.scrollTop = Math.max(
        0,
        (line - 2) * (parseFloat(getComputedStyle(editor.current).lineHeight) || 20),
      );
  }
  function findNext(direction: 1 | -1) {
    const found = [...(panes.current?.querySelectorAll<HTMLElement>(".merge-line.is-match") ?? [])];
    if (!found.length) return;
    const next = ((hit < 0 && direction < 0 ? 0 : hit) + direction + found.length) % found.length;
    setHit(next);
    found[next].scrollIntoView({ block: "center" });
    found.forEach((element, i) => element.toggleAttribute("data-current", i === next));
  }
  function track() {
    const element = panes.current;
    if (!element || Date.now() < navigating.current) return;
    const passed = [...element.querySelectorAll<HTMLElement>("[data-conflict]")].filter(
      (bar) => bar.offsetTop <= element.scrollTop + 48,
    ).length;
    setCurrent(Math.max(1, passed));
  }
  function keys(event: KeyboardEvent<HTMLElement>) {
    event.stopPropagation();
    if (event.key === "Escape" && !closing) {
      event.preventDefault();
      if (event.target === search.current && query) setQuery("");
      else close();
      return;
    }
    const command = event.metaKey || event.ctrlKey,
      field = (event.target as HTMLElement).matches("textarea, input[type=search]");
    if (command && event.key.toLowerCase() === "f") {
      event.preventDefault();
      search.current?.focus();
      search.current?.select();
    } else if (command && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void save();
    } else if (command && event.key.toLowerCase() === "z" && !field) {
      event.preventDefault();
      step(event.shiftKey ? "future" : "past");
    } else if (
      !field &&
      !command &&
      event.altKey &&
      (event.key === "ArrowDown" || event.key === "ArrowUp")
    ) {
      const target = nextUnresolvedBlock(
        blocks,
        choices,
        current,
        event.key === "ArrowDown" ? 1 : -1,
      );
      if (target !== null) {
        event.preventDefault();
        goTo(target);
      }
    } else if (
      !field &&
      !command &&
      !event.altKey &&
      (event.key === "ArrowDown" || event.key === "ArrowUp")
    ) {
      event.preventDefault();
      goTo(current + (event.key === "ArrowDown" ? 1 : -1));
    }
  }
  function close() {
    if (pending) return;
    if (dirty) setClosing("close");
    else onClose();
  }
  async function save() {
    if (!snapshot || loading || pending || unresolved) return;
    setPending(true);
    setError("");
    try {
      await invoke("repository_resolve_conflict", {
        path: repositoryPath,
        expected: snapshot,
        choice,
        content: text,
      });
      if (command && !deleted)
        showToast({
          text: t("conflicts.lockfileRegenerateToast", {
            file: filePath.split("/").pop() ?? filePath,
            command,
          }),
        });
      onResolved();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setPending(false);
    }
  }
  const status = !snapshot
    ? null
    : deleted
      ? t("conflicts.fileWillBeDeleted")
      : large && unresolved
        ? t("conflicts.pickWholeVersion")
        : unresolved
          ? open && !manual && choice === "result"
            ? t("conflicts.unresolvedCount", { count: open })
            : t("conflicts.removeMarkers")
          : t("conflicts.readyToSave");
  return (
    <section className="merge-view" aria-labelledby="conflict-title" onKeyDown={keys}>
      <header className="merge-header">
        <span className="dialog-glyph">
          <Icon name="git-merge" size={14} />
        </span>
        <div className="merge-heading">
          <h2 id="conflict-title">{t("conflicts.resolve")}</h2>
          <code>{filePath}</code>
        </div>
        {blocks.length > 0 && (
          <div className="merge-nav-group">
            <div className="merge-nav" role="group" aria-label={t("conflicts.previousNext")}>
              <button
                type="button"
                className="icon-button merge-prev"
                aria-label={t("conflicts.previous")}
                title={`${t("conflicts.previous")} (↑)`}
                disabled={current <= 1}
                onClick={() => goTo(current - 1)}
              >
                <Icon name="chevron-down" size={14} />
              </button>
              <span className="merge-counter">
                {t("conflicts.position", { current, total: blocks.length })}
              </span>
              <button
                type="button"
                className="icon-button"
                aria-label={t("conflicts.next")}
                title={`${t("conflicts.next")} (↓)`}
                disabled={current >= blocks.length}
                onClick={() => goTo(current + 1)}
              >
                <Icon name="chevron-down" size={14} />
              </button>
            </div>
            {!manual &&
              (nextOpen !== null ? (
                <button
                  type="button"
                  className="merge-next-open"
                  title={`${t("conflicts.nextUnresolvedHint")} (Alt+↓)`}
                  onClick={() => goTo(nextOpen)}
                >
                  <span>{t("conflicts.nextUnresolved")}</span>
                  <Icon name="chevron-down" size={12} />
                </button>
              ) : (
                <span className="merge-all-resolved" role="status">
                  <Icon name="circle-check" size={12} />
                  {t("conflicts.allResolved", { total: blocks.length })}
                </span>
              ))}
          </div>
        )}
        <div className="merge-header-tools">
          <label className="merge-search">
            <Icon name="search" size={13} />
            <input
              ref={search}
              type="search"
              placeholder={t("conflicts.searchInFile")}
              aria-label={t("conflicts.searchInFile")}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setHit(-1);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  findNext(event.shiftKey ? -1 : 1);
                }
              }}
            />
            {query && (
              <span className="merge-search-count">
                {hits ? `${Math.max(0, hit) + 1}/${hits}` : "0"}
              </span>
            )}
          </label>
          <button
            type="button"
            className="icon-button"
            aria-label={t("conflicts.undoChoice")}
            title={`${t("conflicts.undoChoice")} (${shortcutLabel("Z")})`}
            disabled={manual || !history.past.length || pending}
            onClick={() => step("past")}
          >
            <Icon name="undo-2" size={14} />
          </button>
          <button
            type="button"
            className="icon-button merge-redo"
            aria-label={t("conflicts.redoChoice")}
            title={`${t("conflicts.redoChoice")} (${shortcutLabel("Z", true)})`}
            disabled={manual || !history.future.length || pending}
            onClick={() => step("future")}
          >
            <Icon name="undo-2" size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={maximized ? t("conflicts.restore") : t("conflicts.maximize")}
            title={maximized ? t("conflicts.restore") : t("conflicts.maximize")}
            aria-pressed={maximized}
            onClick={onToggleMaximize}
          >
            <Icon name={maximized ? "minimize-2" : "maximize-2"} size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t("common.close")}
            title={t("common.close")}
            disabled={pending}
            onClick={close}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      </header>
      {blocks.length > 0 && !manual && (
        <div
          className="merge-progress"
          role="progressbar"
          aria-label={t("conflicts.progressLabel", {
            resolved: resolvedCount,
            total: blocks.length,
          })}
          aria-valuemin={0}
          aria-valuemax={blocks.length}
          aria-valuenow={resolvedCount}
        >
          <span style={{ width: `${(resolvedCount / blocks.length) * 100}%` }} />
        </div>
      )}
      {closing && (
        <ConfirmDialog
          title={t(
            closing === "close"
              ? "conflicts.closeWithoutSavingTitle"
              : "conflicts.reloadVersionsTitle",
          )}
          description={t(
            closing === "close" ? "conflicts.closeDescription" : "conflicts.reloadDescription",
          )}
          confirm={t(
            closing === "close" ? "conflicts.discardAndClose" : "conflicts.discardAndReload",
          )}
          busy={false}
          onClose={() => setClosing(null)}
          onConfirm={() => {
            if (closing === "close") onClose();
            else {
              setClosing(null);
              setReload((n) => n + 1);
            }
          }}
        />
      )}
      <>
        {error && (
          <div className="error" role="alert">
            {message(error)}
          </div>
        )}
        {loading ? (
          <p className="merge-loading" role="status">
            {t("conflicts.loading")}
          </p>
        ) : (
          snapshot && (
            <>
              {command && (
                <div className="merge-lockfile" role="note">
                  <Icon name="info" size={13} />
                  <span>{t("conflicts.lockfileHint")}</span>
                  <code>{command}</code>
                  <CopyButton value={command} label={t("conflicts.copyCommand")} />
                </div>
              )}
              <div className="merge-body">
                <div className="merge-scroll" ref={panes} onScroll={track}>
                  {parts && blocks.length ? (
                    <ConflictChoices
                      parts={parts}
                      choices={choices}
                      disabled={pending || manual}
                      wholeDisabled={pending}
                      labels={conflictLabels(parts, snapshot.markerSize, snapshot.branch)}
                      whole={choice === "result" ? null : choice}
                      missing={{ ours: snapshot.ours === null, theirs: snapshot.theirs === null }}
                      html={html}
                      query={query}
                      onWhole={(side) => {
                        setChoices(takeSide(parts, choices, side));
                        setChoice(side);
                        setDirty(true);
                        setManual(false);
                      }}
                      onChange={pick}
                    />
                  ) : (
                    <div className="merge-panes">
                      {sides.map((side) => (
                        <div key={side} className={`merge-pane-head ${side}`}>
                          <span className="merge-side-tag" aria-hidden="true">
                            {letter(side)}
                          </span>
                          <span className="merge-pane-title">
                            <strong>
                              {t(
                                side === "ours"
                                  ? "conflicts.currentVersion"
                                  : "conflicts.incomingVersion",
                              )}
                            </strong>
                          </span>
                          <button
                            type="button"
                            className="merge-ghost"
                            disabled={pending}
                            aria-pressed={choice === side}
                            onClick={() => {
                              setChoice(side);
                              setDirty(true);
                              setManual(false);
                            }}
                          >
                            {t("conflicts.useWholeFile")}
                            {snapshot[side] === null && ` · ${t("file.delete")}`}
                          </button>
                        </div>
                      ))}
                      {sides.map((side) => (
                        <div key={side} className={`merge-cell is-context ${side}`}>
                          <pre>
                            {!snapshot[side]
                              ? t("conflicts.fileAbsentInVersion")
                              : large
                                ? t("conflicts.wholeFileOnly")
                                : snapshot[side]!.text}
                          </pre>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                {blocks.length > 0 && (
                  <div className="merge-ruler" aria-hidden="true">
                    {ruler.map((top, i) => (
                      <button
                        type="button"
                        tabIndex={-1}
                        key={i}
                        className={`${choices[blocks[i]] ? "is-resolved" : "is-open"}${current === i + 1 ? " is-current" : ""}`}
                        style={{ top: `${top * 100}%` }}
                        onClick={() => goTo(i + 1)}
                      />
                    ))}
                  </div>
                )}
              </div>
              <section className="conflict-output" aria-labelledby="conflict-output-title">
                <div className="merge-output-head">
                  <label id="conflict-output-title" htmlFor="conflict-result">
                    {t("conflicts.output")}
                  </label>
                  {sources && (
                    <span className="merge-legend">
                      <span>
                        <i className="ours">A</i>
                        {t("branch.currentLower")}
                      </span>
                      <span>
                        <i className="theirs">B</i>
                        {t("conflicts.incomingLower")}
                      </span>
                      {open > 0 && choice === "result" && (
                        <span>
                          <i className="conflict" />
                          {t("conflicts.unresolvedLower")}
                        </span>
                      )}
                    </span>
                  )}
                  {manual && (
                    <span className="merge-manual-note">{t("conflicts.manualEditActive")}</span>
                  )}
                  {manual && blocks.length > 0 && (
                    <button
                      className="merge-ghost conflict-reset-manual"
                      disabled={pending}
                      onClick={() => {
                        setText(composeConflict(parts ?? [], choices));
                        setManual(false);
                      }}
                    >
                      {t("conflicts.discardManualEdits")}
                    </button>
                  )}
                </div>
                {deleted ? (
                  <p className="notice">{t("conflicts.fileWillBeDeleted")}</p>
                ) : large ? (
                  <p className="notice">
                    {choice === "result"
                      ? t("conflicts.pickWholeVersion")
                      : t("conflicts.wholeVersionChosen", { side: letter(choice) })}
                  </p>
                ) : (
                  <OutputEditor
                    value={output}
                    sources={sources}
                    path={filePath}
                    query={query}
                    disabled={pending}
                    editor={editor}
                    onChange={(value) => {
                      setText(editedConflictText(value, snapshot.worktree ?? output));
                      setChoice("result");
                      setDirty(true);
                      setManual(true);
                    }}
                  />
                )}
              </section>
            </>
          )
        )}
        <footer>
          <p className="dialog-hint">
            <kbd>↑</kbd>
            <kbd>↓</kbd> {t("conflicts.conflictsLower")} · <kbd>Alt+↓</kbd>{" "}
            {t("conflicts.nextUnresolvedLower")} · <kbd>{shortcutLabel("F")}</kbd>{" "}
            {t("conflicts.searchLower")} · <kbd>{shortcutLabel("Z")}</kbd>{" "}
            {t("conflicts.undoChoiceLower")} · <kbd>{shortcutLabel("S")}</kbd>{" "}
            {t("conflicts.saveLower")}
          </p>
          {status && (
            <span
              className={`conflict-state${unresolved ? " is-open" : " is-ready"}`}
              role="status"
            >
              <Icon name={unresolved ? "info" : "circle-check"} size={13} />
              {status}
            </span>
          )}
          <button
            disabled={pending || loading}
            onClick={() => {
              if (!dirty) setReload((n) => n + 1);
              else setClosing("reload");
            }}
          >
            {t("conflicts.reloadVersions")}
          </button>
          <button disabled={pending} onClick={close}>
            {t("common.close")}
          </button>
          <button
            className="primary"
            disabled={!snapshot || loading || pending || unresolved}
            onClick={() => void save()}
          >
            {pending ? t("common.saving") : t("conflicts.saveAndMarkResolved")}
          </button>
        </footer>
      </>
    </section>
  );
}
