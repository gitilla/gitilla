import { useI18n } from "./i18n";
import { Fragment, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { modifierKey, nextItemIndex } from "./keyboard";
import { fuzzyMatch, type FuzzyMatch } from "./fuzzy";
import { Icon } from "./WorkspaceControls";
import "./CommandPalette.css";

export type Command = {
  id: string;
  label: string;
  run: () => void;
  disabled?: boolean;
  group?: string;
  icon?: string;
  shortcut?: string[];
  danger?: boolean;
  disabledReason?: string;
  // Branches and commits are searched with @ and #; plain commands with > or no prefix.
  kind?: "command" | "branch" | "commit";
  detail?: string;
  color?: string;
  search?: string;
  // A command with items opens a second list inside the palette instead of running.
  items?: () => Command[];
  placeholder?: string;
  empty?: string;
  // Inside a second list: preview runs while the item is highlighted, cancel when the list closes without choosing.
  // swatches: the tile background and its dot, then the colors listed on the right.
  preview?: () => void;
  cancel?: () => void;
  checked?: boolean;
  swatches?: string[];
};
export type PaletteContext = { repository: string; branch: string; color?: string };
type Mode = "" | ">" | "@" | "#";
const modes: Mode[] = ["", ">", "@", "#"];
export const paletteEvent = "gitilla:command-palette";
export { modifierKey };

function highlight(text: string, marks: number[]) {
  if (!marks.length) return text;
  return [...text].map((char, index) =>
    marks.includes(index) ? (
      <mark key={index}>{char}</mark>
    ) : (
      <Fragment key={index}>{char}</Fragment>
    ),
  );
}

type CommandPaletteProps = {
  active?: boolean;
  commands: Command[] | (() => Command[]);
  context?: PaletteContext;
  searchCommits?: (query: string) => Promise<Command[]>;
  onFilterCommits?: (query: string, advanced: boolean) => void;
};

function CommandPaletteDialog({
  commands,
  context,
  searchCommits,
  onFilterCommits,
  initialPrefix = "",
  onDismiss,
}: Omit<CommandPaletteProps, "active"> & { initialPrefix?: string; onDismiss?: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const listId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initialPrefix);
  const [index, setIndex] = useState(0);
  const [nested, setNested] = useState<Command | null>(null);
  const chosen = useRef(false);
  const cleaningUp = useRef(false);
  const [found, setFound] = useState<{ query: string; items: Command[] }>({ query: "", items: [] });
  const [usage, setUsage] = useState<Record<string, number>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem("gitilla.commandUsage") ?? "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved)
        ? Object.fromEntries(
            Object.entries(saved).filter(
              ([, count]) => typeof count === "number" && Number.isFinite(count) && count >= 0,
            ),
          )
        : {};
    } catch {
      return {};
    }
  });
  useEffect(() => {
    const element = dialog.current;
    cleaningUp.current = false;
    if (element && !element.open) element.showModal();
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      if (element?.open) {
        cleaningUp.current = true;
        element.close();
      }
    };
  }, []);

  const commandList = useMemo(
    () => (typeof commands === "function" ? commands() : commands),
    [commands],
  );

  // Without branches or commits to search (the start page), the palette lists commands only.
  const refs =
    !!searchCommits ||
    commandList.some((command) => command.kind === "branch" || command.kind === "commit");
  const mode = (!nested && refs && modes.includes(query[0] as Mode) ? query[0] : "") as Mode;
  const text = query.slice(mode.length).trim();
  const searchingHistory =
    !nested && !!searchCommits && (mode === "#" || (!mode && text.length >= 2)) && !!text;
  useEffect(() => {
    if (!searchingHistory || !searchCommits) return;
    let current = true;
    const timer = window.setTimeout(() => {
      searchCommits(text)
        .then((items) => {
          if (current) setFound({ query: text, items });
        })
        .catch(() => {
          if (current) setFound({ query: text, items: [] });
        });
    }, 200);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [searchingHistory, searchCommits, text]);
  const loadedIds = useMemo(
    () =>
      new Set(
        commandList.filter((command) => command.kind === "commit").map((command) => command.id),
      ),
    [commandList],
  );
  const available =
    searchingHistory && found.query === text
      ? [...commandList, ...found.items.filter((command) => !loadedIds.has(command.id))]
      : commandList;
  const normalizedText = text.toLowerCase();
  const advancedLabel = t("palette.advancedSearch").toLowerCase();
  const advancedQuery =
    mode === "#" && !(normalizedText.length >= 4 && advancedLabel.startsWith(normalizedText))
      ? text
      : "";
  const filterCommands: Command[] =
    !nested && onFilterCommits && (mode === "#" || text) && mode !== ">" && mode !== "@"
      ? [
          ...(text
            ? [
                {
                  id: "filter-graph",
                  label: t("palette.filterGraphFor", { query: text }),
                  icon: "list-filter",
                  shortcut: [modifierKey, "↵"],
                  run: () => onFilterCommits(text, false),
                },
              ]
            : []),
          {
            id: "filter-graph-advanced",
            label: t("palette.advancedSearch"),
            detail: t("palette.searchHint"),
            icon: "list-filter",
            run: () => onFilterCommits(advancedQuery, true),
          },
        ]
      : [];
  const kindOf = (command: Command) => command.kind ?? "command";
  const scored = (kind: Command["kind"]) =>
    available
      .filter((command) => kindOf(command) === kind)
      .flatMap((command) => {
        // History results already matched in git (body, author, SHA), so they stay even without a fuzzy match on the subject.
        const match: FuzzyMatch | null =
          fuzzyMatch(command.label, text) ??
          ((command.search && fuzzyMatch(command.search, text)) || found.items.includes(command)
            ? { score: 1, marks: [] }
            : null);
        return match ? [{ command, match }] : [];
      })
      .sort((a, b) => (text ? b.match.score - a.match.score : 0));
  type Section = { title: string; items: { command: Command; match: FuzzyMatch }[] };
  const sections: Section[] = [];
  if (nested)
    for (const item of (nested.items?.() ?? [])
      .flatMap((command) => {
        const match: FuzzyMatch | null =
          fuzzyMatch(command.label, text) ??
          (command.search && fuzzyMatch(command.search, text) ? { score: 0, marks: [] } : null);
        return match ? [{ command, match }] : [];
      })
      .sort((a, b) => (text ? b.match.score - a.match.score : 0))) {
      // Items may carry their own group (dark and light themes); otherwise they sit under the list's name.
      const title = item.command.group ?? nested.label;
      const section = sections.find((entry) => entry.title === title);
      if (section) section.items.push(item);
      else sections.push({ title, items: [item] });
    }
  else if (mode === "@")
    sections.push({ title: t("palette.branchesAndTags"), items: scored("branch") });
  else if (mode === "#")
    sections.push({
      title: text ? t("palette.commitsWholeHistory") : t("common.commit"),
      items: [
        ...scored("commit").slice(0, 50),
        ...filterCommands.map((command) => ({ command, match: { score: 0, marks: [] } })),
      ],
    });
  else if (text) {
    sections.push({ title: t("palette.commands"), items: scored("command") });
    if (!mode)
      sections.push(
        { title: t("palette.branchesAndTags"), items: scored("branch").slice(0, 6) },
        {
          title: t("common.commit"),
          items: [
            ...scored("commit").slice(0, 6),
            ...filterCommands
              .slice(0, 1)
              .map((command) => ({ command, match: { score: 0, marks: [] } })),
          ],
        },
      );
  } else {
    // Without a query: most used commands first, then every command in its group.
    const recent = scored("command")
      .filter(({ command }) => (usage[command.id] ?? 0) > 0)
      .sort((a, b) => (usage[b.command.id] ?? 0) - (usage[a.command.id] ?? 0))
      .slice(0, 3);
    if (recent.length) sections.push({ title: t("palette.recent"), items: recent });
    for (const item of scored("command")) {
      if (recent.some((entry) => entry.command.id === item.command.id)) continue;
      const title = item.command.group ?? t("palette.other");
      const section = sections.find(
        (entry, position) => entry.title === title && !(recent.length && position === 0),
      );
      if (section) section.items.push(item);
      else sections.push({ title, items: [item] });
    }
  }
  // Disabled commands stay listed for discovery but sink to the end of their section (stable sort keeps the rest in order).
  if (!nested)
    for (const section of sections)
      section.items.sort((a, b) => Number(!!a.command.disabled) - Number(!!b.command.disabled));
  const visible = sections.filter((section) => section.items.length);
  const matches = visible.flatMap((section) => section.items.map((item) => item.command));
  useEffect(() => {
    document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [listId, index]);
  const highlighted = nested ? matches[index] : undefined;
  useEffect(() => {
    if (dialog.current?.open) highlighted?.preview?.();
  }, [highlighted?.id]);
  const leaveNested = () => {
    nested?.cancel?.();
    setNested(null);
    setQuery("");
    setIndex(0);
  };
  const run = (command?: Command) => {
    if (!command || command.disabled) return;
    if (command.items) {
      setNested(command);
      setQuery("");
      setIndex(
        Math.max(
          0,
          command.items().findIndex((item) => item.checked),
        ),
      );
      input.current?.focus();
    }
    if (nested) {
      chosen.current = true;
      dialog.current?.close();
      command.run();
      return;
    }
    const next = { ...usage, [command.id]: (usage[command.id] ?? 0) + 1 };
    setUsage(next);
    try {
      localStorage.setItem("gitilla.commandUsage", JSON.stringify(next));
    } catch {
      /* Ordering by usage lasts for this session. */
    }
    if (!command.items) {
      dialog.current?.close();
      command.run();
    }
  };
  const setMode = (next: Mode) => {
    setQuery(next + query.slice(mode.length));
    setIndex(0);
    input.current?.focus();
  };
  let position = -1;
  return (
    <dialog
      ref={dialog}
      className="command-palette"
      aria-labelledby={titleId}
      onClose={() => {
        if (cleaningUp.current || dialog.current?.open) {
          cleaningUp.current = false;
          return;
        }
        if (nested && !chosen.current) nested.cancel?.();
        chosen.current = false;
        onDismiss?.();
      }}
    >
      <h2 id={titleId} className="sr-only">
        {t("palette.title")}
      </h2>
      <div className="palette-input">
        <Icon name="search" size={15} />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={matches[index] ? `${listId}-${index}` : undefined}
          aria-label={t("palette.title")}
          placeholder={
            nested?.placeholder ?? t(refs ? "palette.placeholder" : "palette.commandPlaceholder")
          }
          value={query}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setIndex((current) =>
                nextItemIndex(current, matches.length, event.key === "ArrowUp"),
              );
            } else if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              filterCommands[0]?.id === "filter-graph"
            ) {
              event.preventDefault();
              run(filterCommands[0]);
            } else if (event.key === "Enter") {
              event.preventDefault();
              run(matches[index]);
            } else if (event.key === "Backspace" && query.length === 1 && mode) {
              event.preventDefault();
              setMode("");
            } else if (event.key === "Backspace" && !query && nested) {
              event.preventDefault();
              leaveNested();
            }
          }}
        />
        {nested ? (
          <button
            type="button"
            className="palette-back"
            title={t("palette.backToCommands")}
            onClick={() => {
              leaveNested();
              input.current?.focus();
            }}
          >
            <Icon name="arrow-left" size={12} />
            {t("palette.commands")}
          </button>
        ) : (
          context && (
            <span
              className="palette-context"
              title={t("palette.scopeHint", context)}
              style={{ "--lane": context.color } as CSSProperties}
            >
              <i />
              {context.repository}
              <b>{context.branch}</b>
            </span>
          )
        )}
      </div>
      {!nested && refs && (
        <div className="palette-modes" role="group" aria-label={t("palette.whatToSearch")}>
          {(
            [
              ["", t("palette.allLower")],
              [">", t("palette.commandsLower")],
              ["@", t("palette.branchesLower")],
              ["#", t("common.commitsLower")],
            ] as const
          ).map(([value, label]) => (
            <button
              type="button"
              key={value}
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
            >
              {value && <kbd>{value}</kbd>}
              {label}
            </button>
          ))}
        </div>
      )}
      <div id={listId} role="listbox" aria-label={t("palette.title")} className="palette-list">
        {visible.map((section) => (
          <div role="group" aria-label={section.title} key={section.title}>
            <div className="palette-group" aria-hidden="true">
              {section.title}
            </div>
            {section.items.map(({ command, match }) => {
              const item = ++position;
              return (
                <div
                  id={`${listId}-${item}`}
                  key={command.id}
                  data-command={command.id}
                  role="option"
                  aria-disabled={command.disabled || undefined}
                  title={
                    command.disabled
                      ? (command.disabledReason ?? t("palette.commandUnavailable"))
                      : undefined
                  }
                  aria-selected={item === index}
                  className={`palette-item${command.danger ? " palette-danger" : ""}`}
                  onPointerMove={() => {
                    if (item !== index) setIndex(item);
                  }}
                  onClick={() => run(command)}
                >
                  {command.swatches ? (
                    <span
                      className="palette-glyph palette-theme"
                      style={
                        {
                          background: command.swatches[0],
                          "--lane": command.swatches[1],
                        } as CSSProperties
                      }
                    >
                      <i className="palette-dot" />
                    </span>
                  ) : (
                    <span
                      className="palette-glyph"
                      style={
                        command.color ? ({ "--lane": command.color } as CSSProperties) : undefined
                      }
                    >
                      {command.kind === "branch" && command.color ? (
                        <i className="palette-dot" />
                      ) : (
                        <Icon
                          name={
                            command.icon ??
                            (command.kind === "commit"
                              ? "git-commit-horizontal"
                              : command.kind === "branch"
                                ? "git-branch"
                                : "terminal")
                          }
                          size={14}
                        />
                      )}
                    </span>
                  )}
                  <span className="palette-label">
                    {command.kind === "commit" && command.detail && <code>{command.detail}</code>}
                    {highlight(command.label, match.marks)}
                    {command.kind !== "commit" && command.detail && <small>{command.detail}</small>}
                  </span>
                  {command.swatches ? (
                    <span className="palette-swatches">
                      {command.swatches.slice(2).map((color, swatch) => (
                        <i key={swatch} style={{ background: color }} />
                      ))}
                      <span className="palette-check">
                        {command.checked && <Icon name="check" size={13} />}
                      </span>
                    </span>
                  ) : command.shortcut ? (
                    <span className="palette-shortcut">
                      {command.shortcut.map((key) => (
                        <kbd key={key}>{key}</kbd>
                      ))}
                    </span>
                  ) : (
                    command.items && (
                      <span className="palette-more">
                        <Icon name="chevron-right" size={12} />
                      </span>
                    )
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {!matches.length && (
        <p className="palette-empty">
          {text
            ? t("common.noResultsFor", { query: text })
            : (nested?.empty ?? t("palette.noMatchingCommands"))}
        </p>
      )}
      <footer className="palette-footer">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd>
          {t("common.chooseLower")}
        </span>
        <span>
          <kbd>↵</kbd>
          {t("palette.runLower")}
        </span>
        {nested ? (
          <span>
            <kbd>⌫</kbd>
            {t("palette.backLower")}
          </span>
        ) : filterCommands[0]?.id === "filter-graph" ? (
          <span>
            <kbd>{modifierKey}</kbd>
            <kbd>↵</kbd>
            {t("palette.filterGraphLower")}
          </span>
        ) : (
          refs && (
            <span>
              <kbd>@</kbd>
              <kbd>#</kbd>
              {t("palette.branchesAndCommitsLower")}
            </span>
          )
        )}
        <span className="palette-footer-end">
          <kbd>esc</kbd>
          {t("palette.closeLower")}
        </span>
      </footer>
    </dialog>
  );
}

// searchCommits finds commits in the whole history, not only the loaded ones; onFilterCommits filters the graph instead of jumping to one commit.
export default function CommandPalette({
  active = false,
  commands,
  context,
  searchCommits,
  onFilterCommits,
}: CommandPaletteProps) {
  // Keep SSR rendering the dialog markup for tests while keeping closed palettes unmounted at runtime.
  const isServer = typeof document === "undefined";
  const [openState, setOpenState] = useState<{ prefix: string } | null>(null);
  useEffect(() => {
    if (!active) {
      setOpenState(null);
      return;
    }
    const open = (prefix = "") => setOpenState({ prefix });
    const keys = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== "p" ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      open();
    };
    const request = (event: Event) => {
      if (!document.querySelector("dialog[open]"))
        open((event as CustomEvent<string | undefined>).detail ?? "");
    };
    window.addEventListener("keydown", keys, true);
    window.addEventListener(paletteEvent, request);
    return () => {
      window.removeEventListener("keydown", keys, true);
      window.removeEventListener(paletteEvent, request);
    };
  }, [active]);

  if (!isServer && !openState) return null;
  return (
    <CommandPaletteDialog
      commands={commands}
      context={context}
      searchCommits={searchCommits}
      onFilterCommits={onFilterCommits}
      initialPrefix={openState?.prefix ?? ""}
      onDismiss={() => setOpenState(null)}
    />
  );
}
