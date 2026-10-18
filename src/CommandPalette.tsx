import { useI18n } from "./i18n";
import { useEffect, useId, useRef, useState } from "react";
import { nextItemIndex } from "./keyboard";
import "./CommandPalette.css";

export type Command = { id: string; label: string; run: () => void; disabled?: boolean };

export default function CommandPalette({ active, commands }: { active: boolean; commands: Command[] }) {
  const { t } = useI18n();
  const titleId = useId();
  const listId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [usage, setUsage] = useState<Record<string, number>>(() => {
    try { return JSON.parse(localStorage.getItem("gitilla.commandUsage") ?? "{}") ?? {}; } catch { return {}; }
  });
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!active || event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "p" || document.querySelector("dialog[open]")) return;
      event.preventDefault(); event.stopPropagation();
      setQuery(""); setIndex(0); dialog.current?.showModal();
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, [active]);
  const matches = commands.filter((command) => !command.disabled && command.label.toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => (usage[b.id] ?? 0) - (usage[a.id] ?? 0));
  useEffect(() => { document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: "nearest" }); }, [listId, index]);
  const run = (command?: Command) => {
    if (!command) return;
    const next = { ...usage, [command.id]: (usage[command.id] ?? 0) + 1 };
    setUsage(next);
    try { localStorage.setItem("gitilla.commandUsage", JSON.stringify(next)); } catch { /* Ordering by usage lasts for this session. */ }
    dialog.current?.close(); command.run();
  };
  return <dialog ref={dialog} className="command-palette" aria-labelledby={titleId}>
    <h2 id={titleId} className="sr-only">{t("Palette dei comandi")}</h2>
    <input role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={matches[index] ? `${listId}-${index}` : undefined} aria-label={t("Palette dei comandi")} placeholder={t("Cerca un comando…")} value={query} autoComplete="off" spellCheck={false} onChange={(event) => { setQuery(event.target.value); setIndex(0); }} onKeyDown={(event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setIndex((current) => nextItemIndex(current, matches.length, event.key === "ArrowUp")); }
      else if (event.key === "Enter") { event.preventDefault(); run(matches[index]); }
    }} />
    <ul id={listId} role="listbox" aria-label={t("Palette dei comandi")}>{matches.map((command, item) => <li id={`${listId}-${item}`} key={command.id} role="option" aria-selected={item === index} onPointerMove={() => setIndex(item)} onClick={() => run(command)}>{command.label}</li>)}</ul>
    {!matches.length && <p>{t("Nessun comando trovato")}</p>}
  </dialog>;
}
