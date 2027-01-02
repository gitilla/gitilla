import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fuzzyMatch } from "./fuzzy";
import { Icon } from "./WorkspaceControls";
import "./SearchSelect.css";

export type SearchSelectOption = { value: string; label: string; description?: string };

// A select that can be searched: the list is long (OpenRouter alone offers hundreds of models),
// so typing filters it with the same fuzzy matcher the branch picker uses, and the matched
// letters are highlighted. Keyboard: ↑/↓ move, Enter picks, Escape closes.
export function SearchSelect({
  label,
  value,
  options,
  placeholder,
  emptyLabel,
  noResultsLabel,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  options: SearchSelectOption[];
  placeholder: string;
  emptyLabel: string;
  noResultsLabel: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const selected = options.find((option) => option.value === value);

  const matches = useMemo(() => {
    const scored = options.flatMap((option) => {
      const match = fuzzyMatch(`${option.label} ${option.value}`, query);
      return match ? [{ option, match }] : [];
    });
    // Without a query keep the provider's own order; with one, best match first.
    return query.trim() ? scored.sort((a, b) => b.match.score - a.match.score) : scored;
  }, [options, query]);

  useEffect(() => {
    setIndex(0);
  }, [query, open]);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
    setQuery("");
  };

  return (
    <div className="search-select" ref={root}>
      <button
        type="button"
        className="search-select-trigger"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        <span className={selected ? "search-select-value" : "search-select-placeholder"}>
          {selected ? selected.label : emptyLabel}
        </span>
        <Icon name="chevron-down" size={13} />
      </button>
      {open && (
        <div className="search-select-popup">
          <label className="search-select-filter">
            <Icon name="search" size={13} />
            <span className="sr-only">{placeholder}</span>
            <input
              ref={input}
              value={query}
              placeholder={placeholder}
              autoComplete="off"
              spellCheck={false}
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={matches[index] ? `${listId}-${index}` : undefined}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const step = event.key === "ArrowUp" ? -1 : 1;
                  setIndex((current) =>
                    matches.length ? (current + step + matches.length) % matches.length : 0,
                  );
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  if (matches[index]) choose(matches[index].option.value);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpen(false);
                }
              }}
            />
          </label>
          <div className="search-select-list" id={listId} role="listbox" aria-label={label}>
            {matches.map(({ option, match }, position) => (
              <div
                key={option.value}
                id={`${listId}-${position}`}
                role="option"
                aria-selected={option.value === value}
                className={`search-select-option${position === index ? " is-active" : ""}`}
                onMouseEnter={() => setIndex(position)}
                onClick={() => choose(option.value)}
              >
                <span className="search-select-name">
                  {[...option.label].map((char, at) =>
                    match.marks.includes(at) ? <mark key={at}>{char}</mark> : char,
                  )}
                </span>
                {option.description && <small>{option.description}</small>}
              </div>
            ))}
            {!matches.length && <p className="search-select-empty">{noResultsLabel}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
