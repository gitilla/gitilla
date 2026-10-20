import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { parseJobLog, type GitLabError, type JobLog, type LogSpan } from "./gitlab";

function LogText({ span }: { span: LogSpan }) {
  const style = span.style;
  if (!style) return <>{span.text}</>;
  const classes = [typeof style.fg === "number" && `log-fg-${style.fg}`, typeof style.bg === "number" && `log-bg-${style.bg}`, style.bold && "log-bold", style.dim && "log-dim", style.italic && "log-italic", style.underline && "log-underline"].filter(Boolean).join(" ");
  const inline: CSSProperties = { color: typeof style.fg === "string" ? style.fg : undefined, backgroundColor: typeof style.bg === "string" ? style.bg : undefined };
  return <span className={classes || undefined} style={inline.color || inline.backgroundColor ? inline : undefined}>{span.text}</span>;
}

function sectionDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function GitLabJobLog({ name, status, log, error, busy, jobLink, onRefresh, onClose }: { name: string; status?: ReactNode; log: JobLog | null; error: GitLabError | null; busy: boolean; jobLink?: ReactNode; onRefresh: () => void; onClose: () => void }) {
  const { t } = useI18n();
  const [follow, setFollow] = useState(true);
  // Sections whose collapsed state differs from what the log itself asked for.
  const [toggled, setToggled] = useState<ReadonlySet<number>>(() => new Set());
  const output = useRef<HTMLPreElement>(null);
  const lines = useMemo(() => log ? parseJobLog(log.text) : [], [log?.text]);
  const collapsed = new Set(lines.flatMap((line) => line.header && line.header.collapsed !== toggled.has(line.header.id) ? [line.header.id] : []));
  useEffect(() => { if (follow && output.current) output.current.scrollTop = output.current.scrollHeight; }, [lines, follow]);
  const toggle = (id: number) => setToggled((current) => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
  return <section className="gitlab-job-log" aria-label={t("jobLog.title", { name })}>
    <header>{status}<strong>{name}</strong>{jobLink}<label><input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />{t("jobLog.follow")}</label><button type="button" disabled={busy} onClick={onRefresh}><Icon name="refresh-cw" size={12} />{t("jobLog.refresh")}</button><button type="button" className="icon-button" onClick={onClose} aria-label={t("jobLog.close")} title={t("jobLog.close")}><Icon name="x" size={12} /></button></header>
    {error && <p className="gitlab-error" role="alert">{t(`gitlab.error.${error.code}`)}</p>}
    {log?.truncated && <p className="pipeline-job-hint">{t("jobLog.truncated")}</p>}
    <pre ref={output} tabIndex={0} aria-label={t("jobLog.output")} aria-busy={busy}
      onKeyDown={(event) => {
        if (event.key !== "a" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
        event.preventDefault(); event.stopPropagation();
        window.getSelection()?.selectAllChildren(event.currentTarget);
      }}
      onScroll={(event) => { const element = event.currentTarget; setFollow(element.scrollHeight - element.clientHeight - element.scrollTop < 32); }}>
      {lines.length ? lines.map((line, index) => {
        if (line.sections.some((id) => collapsed.has(id))) return null;
        const section = line.header;
        const closed = section ? collapsed.has(section.id) : false;
        return <span key={index} className={section ? "log-line log-section-header" : "log-line"} data-line={index + 1}>
          {section && <button type="button" className="log-section-toggle" aria-expanded={!closed} aria-label={t(closed ? "jobLog.expandSection" : "jobLog.collapseSection", { name: section.name })} onClick={() => toggle(section.id)}><Icon name="chevron-down" size={11} /></button>}
          {line.spans.map((span, position) => <LogText key={position} span={span} />)}
          {section?.end != null && <span className="log-section-duration" data-duration={sectionDuration(Math.max(0, section.end - section.start))} />}
          {"\n"}
        </span>;
      }) : t(busy ? "jobLog.loading" : "jobLog.empty")}
    </pre>
  </section>;
}
