import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import Skeleton from "./Skeleton";
import { showToast } from "./Toasts";
import "./ActivityLog.css";

export type Activity = {
  id: number; operation: string; startedAt: number; durationMs: number | null;
  status: "running" | "success" | "error"; exitCode: number | null; output: string;
  hooks: { name: string; exitCode: number | null; durationMs: number | null }[];
  hooksAvailable: boolean; truncated: boolean;
};

export default function ActivityLog({ path, visible, refreshRevision }: { path: string; visible: boolean; refreshRevision: number }) {
  const { t, locale } = useI18n();
  const [entries, setEntries] = useState<Activity[] | null>(null);
  const lastError = useRef("");
  useEffect(() => {
    if (!visible) return;
    let active = true, pending = false;
    const update = async () => {
      if (pending) return;
      pending = true;
      try {
        const entries = await invoke<Activity[]>("repository_activity", { path });
        if (active) { setEntries(entries); lastError.current = ""; }
      } catch (error) {
        if (active && String(error) !== lastError.current) {
          lastError.current = String(error);
          showToast({ text: t("Impossibile leggere il registro attività: {error}", { error: String(error) }), error: true });
        }
      } finally { pending = false; }
    };
    void update();
    const timer = window.setInterval(() => void update(), 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [path, visible, refreshRevision, t]);
  const status = (value: Activity["status"]) => t(value === "running" ? "In esecuzione" : value === "success" ? "Completato" : "Non riuscito");
  return <div className="activity-log" hidden={!visible} role="region" aria-label={t("Registro attività")}>
    <p className="activity-note">{t("Ultime 500 operazioni Git avviate dall’app in questa sessione. I comandi digitati nel terminale non sono registrati.")}</p>
    {!entries ? <Skeleton rows={3} label={t("Caricamento attività…")} /> : !entries.length ? <p className="activity-empty">{t("Nessuna attività registrata per questo repository.")}</p> : <ol>
      {entries.map((entry) => <li key={entry.id} className={`activity-entry activity-${entry.status}`}><details>
        <summary><Icon name="chevron-down" /><Icon name={entry.status === "error" ? "info" : entry.status === "success" ? "circle-check" : "refresh-cw"} /><code>{entry.operation}</code><span>{status(entry.status)}</span>{entry.hooks.length > 0 && <span>{t("Hook: {count}", { count: entry.hooks.length })}</span>}<span className="activity-spacer" /><time dateTime={new Date(entry.startedAt).toISOString()}>{new Date(entry.startedAt).toLocaleTimeString(locale)}</time>{entry.durationMs !== null && <span>{t("{duration} ms", { duration: entry.durationMs })}</span>}</summary>
        {entry.exitCode !== null && <p>{t("Codice di uscita: {code}", { code: entry.exitCode })}</p>}
        <ul className="activity-hooks" aria-label={t("Attività hook")}>
          {entry.hooks.map((hook, index) => <li key={index}><code>{hook.name}</code><span>{hook.exitCode === null ? t(entry.status === "running" ? "In esecuzione" : "Esito non disponibile") : status(hook.exitCode === 0 ? "success" : "error")}</span>{hook.exitCode !== null && <span>{t("Codice di uscita: {code}", { code: hook.exitCode })}</span>}{hook.durationMs !== null && <span>{t("{duration} ms", { duration: hook.durationMs })}</span>}</li>)}
        </ul>
        {!entry.hooks.length && <p>{t(!entry.hooksAvailable ? "Dati hook non disponibili." : "Nessun hook eseguito.")}</p>}
        {entry.output && <pre>{entry.output}</pre>}
        {entry.truncated && <p>{t("Output abbreviato per limitarne le dimensioni.")}</p>}
      </details></li>)}
    </ol>}
  </div>;
}
