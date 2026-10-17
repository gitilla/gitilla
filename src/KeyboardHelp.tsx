import { useEffect, useRef } from "react";
import { ignoresShortcuts } from "./keyboard";
import "./KeyboardHelp.css";

export default function KeyboardHelp() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey || ignoresShortcuts(event.target) || event.repeat) return;
      event.preventDefault(); dialog.current?.showModal();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return <><button className="keyboard-help-trigger" onClick={() => dialog.current?.showModal()} aria-label="Scorciatoie da tastiera" title="Scorciatoie da tastiera (?)">⌨</button><dialog className="keyboard-help" ref={dialog} aria-labelledby="keyboard-title"><header><h2 id="keyboard-title">Scorciatoie da tastiera</h2><form method="dialog"><button aria-label="Chiudi scorciatoie">×</button></form></header><p>I comandi si applicano al pannello attivo. Nei campi di testo puoi scrivere normalmente.</p><dl>
    <div><dt>↑ / ↓ oppure K / J</dt><dd>File o commit precedente / successivo</dd></div>
    <div><dt>Home / End · ⌘+↑ / ↓</dt><dd>Primo / ultimo elemento caricato</dd></div>
    <div><dt>→ / L</dt><dd>Apri il primo file del commit selezionato o delle modifiche locali</dd></div>
    <div><dt>← / H · Esc</dt><dd>Chiudi il diff e torna al grafo</dd></div>
    <div><dt>⌘ / Ctrl + 1 / 2</dt><dd>Passa al grafo / ai file</dd></div>
    <div><dt>Alt + ↑ / ↓</dt><dd>Blocco diff precedente / successivo</dd></div>
    <div><dt>⌘ / Ctrl + click</dt><dd>Aggiungi o rimuovi un file dalla selezione</dd></div>
    <div><dt>Shift + click / ↑ / ↓</dt><dd>Seleziona un intervallo di file visibili</dd></div>
    <div><dt>S / U</dt><dd>Stage / unstage dei file selezionati</dd></div>
    <div><dt>⌘ / Ctrl + Shift + S / U</dt><dd>Stage / unstage di tutti i file idonei</dd></div>
    <div><dt>⌘ / Ctrl + Invio</dt><dd>Crea un commit con i file in stage</dd></div>
    <div><dt>⌘ / Ctrl + Shift + M</dt><dd>Vai al riepilogo del commit</dd></div>
    <div><dt>Tab / Shift + Tab · Invio / Spazio</dt><dd>Sposta il focus · attiva il controllo</dd></div>
    <div><dt>?</dt><dd>Mostra questa guida</dd></div>
  </dl><p>Stage e unstage modificano l’indice Git. I conflitti richiedono una risoluzione esplicita e vengono esclusi.</p></dialog></>;
}
