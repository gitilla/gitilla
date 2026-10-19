import { useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { cleanJobLog, type GitLabError, type JobLog } from "./gitlab";

export default function GitLabJobLog({ name, status, log, error, busy, jobLink, onRefresh, onClose }: { name: string; status?: ReactNode; log: JobLog | null; error: GitLabError | null; busy: boolean; jobLink?: ReactNode; onRefresh: () => void; onClose: () => void }) {
  const { t } = useI18n();
  const [follow, setFollow] = useState(true);
  const output = useRef<HTMLPreElement>(null);
  const text = log ? cleanJobLog(log.text) : "";
  useEffect(() => { if (follow && output.current) output.current.scrollTop = output.current.scrollHeight; }, [text, follow]);
  return <section className="gitlab-job-log" aria-label={t("Log del job {name}", { name })}>
    <header>{status}<strong>{name}</strong>{jobLink}<label><input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />{t("Segui output")}</label><button type="button" disabled={busy} onClick={onRefresh}><Icon name="refresh-cw" size={12} />{t("Aggiorna log")}</button><button type="button" className="icon-button" onClick={onClose} aria-label={t("Chiudi log")} title={t("Chiudi log")}><Icon name="x" size={12} /></button></header>
    {error && <p className="gitlab-error" role="alert">{t(`gitlab.error.${error.code}`)}</p>}
    {log?.truncated && <p className="pipeline-job-hint">{t("Sono mostrati gli ultimi 2 MiB del log. Apri il job su GitLab per il log completo.")}</p>}
    <pre ref={output} tabIndex={0} aria-label={t("Output del job")} aria-busy={busy} onScroll={(event) => { const element = event.currentTarget; setFollow(element.scrollHeight - element.clientHeight - element.scrollTop < 32); }}>{text || t(busy ? "Caricamento log…" : "Il job non ha ancora prodotto log.")}</pre>
  </section>;
}
