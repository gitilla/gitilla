import { useEffect, useId, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { fuzzyMatch } from "./fuzzy";
import "./FilePickerDialog.css";

// Blame and history need a file, but the palette can be opened without one selected. This dialog
// lists the files tracked at the revision being inspected so the user can search for one.
export function FilePickerDialog({
  repositoryPath,
  revision,
  title,
  onPick,
  onClose,
}: {
  repositoryPath: string;
  revision: string | null;
  title: string;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const { t, message } = useI18n();
  const id = useId(),
    dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const element = dialog.current!,
      previous = document.activeElement as HTMLElement | null;
    element.showModal();
    input.current?.focus();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  useEffect(() => {
    let active = true;
    invoke<string[]>("repository_tracked_files", { path: repositoryPath, revision }).then(
      (list) => {
        if (active) setFiles(list);
      },
      (cause) => {
        if (active) setError(String(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [repositoryPath, revision]);

  const matches = useMemo(() => {
    if (!files) return [];
    const scored = files.flatMap((file) => {
      const match = fuzzyMatch(file, query);
      return match ? [{ file, match }] : [];
    });
    // Without a query keep the alphabetical order Git returned; with one, best match first.
    return query.trim() ? scored.sort((a, b) => b.match.score - a.match.score) : scored;
  }, [files, query]);
  useEffect(() => {
    setIndex(0);
  }, [query]);

  const pick = (file: string) => {
    onPick(file);
    onClose();
  };

  return (
    <dialog
      className="git-dialog file-picker"
      ref={dialog}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div>
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="file" size={14} />
          </span>
          <div>
            <h2 id={id}>{title}</h2>
            <p>
              {revision
                ? t("filePicker.revision", { revision: revision.slice(0, 7) })
                : t("filePicker.revisionHead")}
            </p>
          </div>
        </header>
        <label className="file-picker-filter">
          <Icon name="search" size={14} />
          <span className="sr-only">{t("filePicker.search")}</span>
          <input
            ref={input}
            value={query}
            placeholder={t("filePicker.search")}
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={matches[index] ? `${id}-${index}` : undefined}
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
                if (matches[index]) pick(matches[index].file);
              }
            }}
          />
        </label>
        {error ? (
          <p className="error" role="alert">
            {message(error)}
          </p>
        ) : files === null ? (
          <p className="file-picker-status" role="status">
            {t("filePicker.loading")}
          </p>
        ) : (
          <>
            <div className="file-picker-list" id={`${id}-list`} role="listbox" aria-label={title}>
              {matches.map(({ file, match }, position) => (
                <div
                  key={file}
                  id={`${id}-${position}`}
                  role="option"
                  aria-selected={position === index}
                  className={`file-picker-option${position === index ? " is-active" : ""}`}
                  onMouseEnter={() => setIndex(position)}
                  onClick={() => pick(file)}
                >
                  <span className="file-picker-name">
                    {[...file].map((char, at) =>
                      match.marks.includes(at) ? <mark key={at}>{char}</mark> : char,
                    )}
                  </span>
                </div>
              ))}
              {!matches.length && <p className="file-picker-status">{t("filePicker.noResults")}</p>}
            </div>
            <p className="file-picker-count">{t("filePicker.count", { count: matches.length })}</p>
          </>
        )}
        <footer>
          <span className="dialog-hint">
            <kbd>↑</kbd>
            <kbd>↓</kbd>
            {t("common.chooseLower")}
          </span>
          <span className="dialog-spacer" />
          <button type="button" onClick={onClose}>
            {t("common.cancel")}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

export default FilePickerDialog;
