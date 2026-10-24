import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Repository } from "./App";
import { useI18n } from "./i18n";

export function cloneName(url: string) {
  return url.trim().replace(/[?#].*$/, "").replace(/\/+$/, "").split(/[/:]/).pop()?.replace(/\.git$/, "") ?? "";
}

export default function CloneForm({ mode = "clone", initialUrl = "", desktop, busy, onBusyChange, onOpen }: { mode?: "clone" | "init"; initialUrl?: string; desktop: boolean; busy: boolean; onBusyChange: (busy: boolean) => void; onOpen: (repository: Repository) => void }) {
  const { t, message } = useI18n();
  const [url, setUrl] = useState(initialUrl);
  const [parent, setParent] = useState("");
  const [name, setName] = useState(() => cloneName(initialUrl));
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
      {mode === "clone" && <><label htmlFor="clone-url">{t("clone.repositoryUrl")}</label><input id="clone-url" required autoFocus value={url} placeholder="https://… / git@…" spellCheck={false} autoComplete="off" onChange={(event) => { const next = event.target.value; if (!name || name === cloneName(url)) setName(cloneName(next)); setUrl(next); }} /></>}
      <label htmlFor="clone-parent">{t("clone.destinationFolder")}</label><div className="path-row"><input id="clone-parent" required value={parent} onChange={(event) => setParent(event.target.value)} /><button type="button" onClick={() => void browse()}>{t("repository.browseFolders")}</button></div>
      <label htmlFor="clone-name">{t(mode === "init" ? "init.projectName" : "clone.folderName")}</label><input id="clone-name" required autoFocus={mode === "init"} value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" spellCheck={false} />
      {mode === "init" && <><label htmlFor="init-branch">{t("init.initialBranch")}</label><input id="init-branch" required value={branch} onChange={(event) => setBranch(event.target.value)} autoComplete="off" spellCheck={false} /><p className="hint">{t("init.description")}</p></>}
      <p className="hint">{parent && name ? `${parent.replace(/\/$/, "")}/${name}` : t(mode === "init" ? "init.chooseLocation" : "clone.willOpenAutomatically")}</p>
      <button className="primary" disabled={!(mode === "init" ? branch.trim() : url.trim()) || !parent.trim() || !name.trim()}>{mode === "init" ? busy ? t("init.initializing") : t("init.createRepository") : busy ? t("clone.cloning") : t("clone.title")}</button>
    </fieldset>
    {error && <p className="error" role="alert">{message(error)}</p>}
  </form>;
}
