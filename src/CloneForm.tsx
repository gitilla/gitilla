import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Repository } from "./App";
import { useI18n } from "./i18n";

export function cloneName(url: string) {
  return url.trim().replace(/[?#].*$/, "").replace(/\/+$/, "").split(/[/:]/).pop()?.replace(/\.git$/, "") ?? "";
}

export default function CloneForm({ mode = "clone", desktop, busy, onBusyChange, onOpen }: { mode?: "clone" | "init"; desktop: boolean; busy: boolean; onBusyChange: (busy: boolean) => void; onOpen: (repository: Repository) => void }) {
  const { t, message } = useI18n();
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState("");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("main");
  const [error, setError] = useState("");
  const working = useRef(false);
  async function browse() {
    if (working.current) return;
    working.current = true; onBusyChange(true); setError("");
    try { const path = await invoke<string | null>("select_clone_directory", { defaultPath: parent || null }); if (path) setParent(path); }
    catch (cause) { setError(String(cause)); }
    finally { working.current = false; onBusyChange(false); }
  }
  return <form className="clone-form" aria-busy={busy} onSubmit={async (event) => {
    event.preventDefault(); if (working.current || busy || !desktop) return;
    working.current = true; onBusyChange(true); setError("");
    try { onOpen(await invoke<Repository>(mode === "init" ? "init_repository" : "clone_repository", mode === "init" ? { parent, name, branch } : { url, parent, name })); }
    catch (cause) { setError(String(cause)); }
    finally { working.current = false; onBusyChange(false); }
  }}>
    <fieldset disabled={busy || !desktop}>
      {mode === "clone" && <><label htmlFor="clone-url">{t("URL del repository")}</label><input id="clone-url" required autoFocus value={url} placeholder="https://… / git@…" spellCheck={false} autoComplete="off" onChange={(event) => { const next = event.target.value; if (!name || name === cloneName(url)) setName(cloneName(next)); setUrl(next); }} /></>}
      <label htmlFor="clone-parent">{t("Cartella di destinazione")}</label><div className="path-row"><input id="clone-parent" required value={parent} onChange={(event) => setParent(event.target.value)} /><button type="button" onClick={() => void browse()}>{t("Sfoglia cartelle…")}</button></div>
      <label htmlFor="clone-name">{t(mode === "init" ? "Nome del nuovo progetto" : "Nome della cartella clonata")}</label><input id="clone-name" required autoFocus={mode === "init"} value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" spellCheck={false} />
      {mode === "init" && <><label htmlFor="init-branch">{t("Branch iniziale")}</label><input id="init-branch" required value={branch} onChange={(event) => setBranch(event.target.value)} autoComplete="off" spellCheck={false} /><p className="hint">{t("Crea una nuova cartella con un repository vuoto e lo apre. Nessun commit o file iniziale.")}</p></>}
      <p className="hint">{parent && name ? `${parent.replace(/\/$/, "")}/${name}` : t(mode === "init" ? "Scegli dove creare il nuovo progetto." : "Il repository clonato verrà aperto automaticamente.")}</p>
      <button className="primary" disabled={!(mode === "init" ? branch.trim() : url.trim()) || !parent.trim() || !name.trim()}>{mode === "init" ? busy ? t("Inizializzazione in corso…") : t("Crea repository") : busy ? t("Clonazione in corso…") : t("Clona repository")}</button>
    </fieldset>
    {error && <p className="error" role="alert">{message(error)}</p>}
  </form>;
}
