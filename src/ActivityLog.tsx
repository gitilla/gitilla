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
          showToast({ text: t("activity.error.cannotRead", { error: String(error) }), error: true });
        }
      } finally { pending = false; }
    };
    void update();
    const timer = window.setInterval(() => void update(), 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [path, visible, refreshRevision, t]);
  const status = (value: Activity["status"]) => t(value === "running" ? "activity.status.running" : value === "success" ? "activity.status.completed" : "activity.status.failed");
  return <div className="activity-log" hidden={!visible} role="region" aria-label={t("activity.title")}>
    <p className="activity-note">{t("activity.description")}</p>
    {!entries ? <Skeleton rows={3} label={t("activity.loading")} /> : !entries.length ? <p className="activity-empty">{t("activity.empty")}</p> : <ol>
      {entries.map((entry) => <li key={entry.id} className={`activity-entry activity-${entry.status}`}><details>
        <summary><Icon name="chevron-down" /><Icon name={entry.status === "error" ? "info" : entry.status === "success" ? "circle-check" : "refresh-cw"} /><code>{entry.operation}</code><span>{status(entry.status)}</span>{entry.hooks.length > 0 && <span>{t("activity.hookLabel", { count: entry.hooks.length })}</span>}<span className="activity-spacer" /><time dateTime={new Date(entry.startedAt).toISOString()}>{new Date(entry.startedAt).toLocaleTimeString(locale)}</time>{entry.durationMs !== null && <span>{t("activity.durationMs", { duration: entry.durationMs })}</span>}</summary>
        {entry.exitCode !== null && <p>{t("activity.exitCode", { code: entry.exitCode })}</p>}
        <ul className="activity-hooks" aria-label={t("activity.hookActivity")}>
          {entry.hooks.map((hook, index) => <li key={index}><code>{hook.name}</code><span>{hook.exitCode === null ? t(entry.status === "running" ? "activity.status.running" : "activity.outcomeUnavailable") : status(hook.exitCode === 0 ? "success" : "error")}</span>{hook.exitCode !== null && <span>{t("activity.exitCode", { code: hook.exitCode })}</span>}{hook.durationMs !== null && <span>{t("activity.durationMs", { duration: hook.durationMs })}</span>}</li>)}
        </ul>
        {!entry.hooks.length && <p>{t(!entry.hooksAvailable ? "activity.hookDataUnavailable" : "activity.noHooksExecuted")}</p>}
        {entry.output && <pre>{entry.output}</pre>}
        {entry.truncated && <p>{t("activity.outputTruncated")}</p>}
      </details></li>)}
    </ol>}
  </div>;
}
