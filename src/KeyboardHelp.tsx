import { useI18n } from "./i18n";
import { useEffect, useId, useRef } from "react";
import { ignoresShortcuts } from "./keyboard";
import { Icon } from "./WorkspaceControls";
import "./KeyboardHelp.css";

export default function KeyboardHelp() {
  const { t } = useI18n();
  const titleId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!trigger.current?.offsetParent || event.defaultPrevented || event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey || ignoresShortcuts(event.target) || event.repeat) return;
      event.preventDefault(); dialog.current?.showModal();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return <><button ref={trigger} className="keyboard-help-trigger" onClick={() => dialog.current?.showModal()} aria-label={t("Scorciatoie da tastiera")} title={t("Scorciatoie da tastiera (?)")}><Icon name="keyboard" size={20} /></button><dialog className="keyboard-help" ref={dialog} aria-labelledby={titleId}><header><h2 id={titleId}>{t("Scorciatoie da tastiera")}</h2><form method="dialog"><button aria-label={t("Chiudi scorciatoie")} title={t("Chiudi scorciatoie")}><Icon name="x" size={14} /></button></form></header><p>{t("I comandi si applicano al pannello attivo. Nei campi di testo puoi scrivere normalmente.")}</p><dl>
    <div><dt>{t("↑ / ↓ oppure K / J")}</dt><dd>{t("File o commit precedente / successivo")}</dd></div>
    <div><dt>⌘ / Ctrl + F</dt><dd>{t("Cerca commit")}</dd></div>
    <div><dt>Ctrl + Tab / Ctrl + Shift + Tab</dt><dd>{t("Repository successivo / precedente")}</dd></div>
    <div><dt>Home / End · ⌘+↑ / ↓</dt><dd>{t("Primo / ultimo elemento caricato")}</dd></div>
    <div><dt>→ / L</dt><dd>{t("Apri il primo file del commit selezionato o delle modifiche locali")}</dd></div>
    <div><dt>← / H</dt><dd>{t("Torna al grafo")}</dd></div>
    <div><dt>Esc</dt><dd>{t("Chiudi il diff e torna all’elenco file")}</dd></div>
    <div><dt>Esc</dt><dd>{t("Annulla la selezione dei commit")}</dd></div>
    <div><dt>Tab · ↑ / ↓ / ← / → · Home / End</dt><dd>{t("Seleziona un divisore e ridimensiona i pannelli")}</dd></div>
    <div><dt>⌘ / Ctrl + 1 / 2</dt><dd>{t("Passa al grafo / ai file")}</dd></div>
    <div><dt>Alt + ↑ / ↓</dt><dd>{t("Blocco diff precedente / successivo")}</dd></div>
    <div><dt>⌘ / Ctrl + click</dt><dd>{t("Aggiungi o rimuovi un file dalla selezione")}</dd></div>
    <div><dt>Shift + click / ↑ / ↓</dt><dd>{t("Seleziona un intervallo di file visibili")}</dd></div>
    <div><dt>S / U</dt><dd>{t("Stage / unstage dei file selezionati")}</dd></div>
    <div><dt>⌘ / Ctrl + Shift + S / U</dt><dd>{t("Stage / unstage di tutti i file idonei")}</dd></div>
    <div><dt>{t("⌘ / Ctrl + Invio")}</dt><dd>{t("Crea un commit con i file in stage")}</dd></div>
    <div><dt>⌘ / Ctrl + Shift + M</dt><dd>{t("Vai al riepilogo del commit")}</dd></div>
    <div><dt>{t("Tab / Shift + Tab · Invio / Spazio")}</dt><dd>{t("Sposta il focus · attiva il controllo")}</dd></div>
    <div><dt>Ctrl + `</dt><dd>{t("Mostra / nascondi terminale")}</dd></div>
    <div><dt>⌘ / Ctrl + + / - / 0</dt><dd>{t("Aumenta / riduci / ripristina lo zoom")}</dd></div>
    <div><dt>⌘ / Ctrl + Z · ⌘ / Ctrl + Shift + Z</dt><dd>{t("Annulla / ripeti l’ultima operazione Git")}</dd></div>
    <div><dt>⌘ / Ctrl + P</dt><dd>{t("Apri la palette dei comandi")}</dd></div>
    <div><dt>?</dt><dd>{t("Mostra questa guida")}</dd></div>
  </dl><p>{t("Stage e unstage modificano l’indice Git. I conflitti richiedono una risoluzione esplicita e vengono esclusi.")}</p></dialog></>;
}
