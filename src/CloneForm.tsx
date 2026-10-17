import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Repository } from "./App";
import { useI18n } from "./i18n";

export function cloneName(url: string) {
  return url.trim().replace(/[?#].*$/, "").replace(/\/+$/, "").split(/[/:]/).pop()?.replace(/\.git$/, "") ?? "";
}

export default function CloneForm({ desktop, busy, onBusyChange, onOpen }: { desktop: boolean; busy: boolean; onBusyChange: (busy: boolean) => void; onOpen: (repository: Repository) => void }) {
  const { t, message } = useI18n();
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState("");
  const [name, setName] = useState("");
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
    try { onOpen(await invoke<Repository>("clone_repository", { url, parent, name })); }
    catch (cause) { setError(String(cause)); }
    finally { working.current = false; onBusyChange(false); }
  }}>
    <fieldset disabled={busy || !desktop}>
      <label htmlFor="clone-url">{t("URL del repository")}</label><input id="clone-url" required autoFocus value={url} placeholder="https://… / git@…" spellCheck={false} autoComplete="off" onChange={(event) => { const next = event.target.value; if (!name || name === cloneName(url)) setName(cloneName(next)); setUrl(next); }} />
      <label htmlFor="clone-parent">{t("Cartella di destinazione")}</label><div className="path-row"><input id="clone-parent" required value={parent} onChange={(event) => setParent(event.target.value)} /><button type="button" onClick={() => void browse()}>{t("Sfoglia cartelle…")}</button></div>
      <label htmlFor="clone-name">{t("Nome della cartella clonata")}</label><input id="clone-name" required value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" spellCheck={false} />
      <p className="hint">{parent && name ? `${parent.replace(/\/$/, "")}/${name}` : t("Il repository clonato verrà aperto automaticamente.")}</p>
      <button className="primary" disabled={!url.trim() || !parent.trim() || !name.trim()}>{busy ? t("Clonazione in corso…") : t("Clona repository")}</button>
    </fieldset>
    {error && <p className="error" role="alert">{message(error)}</p>}
  </form>;
}
