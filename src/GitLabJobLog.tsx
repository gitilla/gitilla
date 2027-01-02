import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { jobLogText, parseJobLog, type GitLabError, type JobLog, type LogSpan } from "./gitlab";
import { durationSeconds, normalizeGitHubStatus, type GitHubStep } from "./github";
import { formatDuration, StatusGlyph } from "./PipelineShared";

function LogText({ span }: { span: LogSpan }) {
  const style = span.style;
  if (!style) return <>{span.text}</>;
  const classes = [
    typeof style.fg === "number" && `log-fg-${style.fg}`,
    typeof style.bg === "number" && `log-bg-${style.bg}`,
    style.bold && "log-bold",
    style.dim && "log-dim",
    style.italic && "log-italic",
    style.underline && "log-underline",
  ]
    .filter(Boolean)
    .join(" ");
  const inline: CSSProperties = {
    color: typeof style.fg === "string" ? style.fg : undefined,
    backgroundColor: typeof style.bg === "string" ? style.bg : undefined,
  };
  return (
    <span
      className={classes || undefined}
      style={inline.color || inline.backgroundColor ? inline : undefined}
    >
      {span.text}
    </span>
  );
}

function sectionDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function GitLabJobLog({
  name,
  stage,
  live = false,
  status,
  log,
  error,
  errorPrefix = "gitlab",
  steps,
  busy,
  jobLink,
  extraActions,
  onRefresh,
  onClose,
}: {
  name: string;
  stage?: string;
  live?: boolean;
  status?: ReactNode;
  log: JobLog | null;
  error: GitLabError | null;
  errorPrefix?: "gitlab" | "github" | "forgejo";
  steps?: GitHubStep[];
  busy: boolean;
  jobLink?: ReactNode;
  extraActions?: ReactNode;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [follow, setFollow] = useState(true);
  const [toggled, setToggled] = useState<ReadonlySet<number>>(() => new Set());
  const output = useRef<HTMLPreElement>(null);
  const lines = useMemo(() => (log ? parseJobLog(log.text) : []), [log?.text]);
  const collapsed = new Set(
    lines.flatMap((line) =>
      line.header && line.header.collapsed !== toggled.has(line.header.id) ? [line.header.id] : [],
    ),
  );
  useEffect(() => {
    if (follow && output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [lines, follow]);

  const toggle = (id: number) =>
    setToggled((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  function jumpToStep(step: GitHubStep) {
    if (!output.current || !lines.length) return;
    const needle = step.name.trim().toLowerCase();
    if (!needle) return;
    let targetIndex = lines.findIndex(
      (line) => line.header && line.header.name.toLowerCase().includes(needle),
    );
    if (targetIndex < 0) {
      targetIndex = lines.findIndex((line) =>
        line.spans
          .map((s) => s.text)
          .join("")
          .toLowerCase()
          .includes(needle),
      );
    }
    if (targetIndex < 0) return;
    const targetLine = lines[targetIndex];
    const toExpand = [
      ...targetLine.sections,
      ...(targetLine.header ? [targetLine.header.id] : []),
    ].filter((id) => collapsed.has(id));
    if (toExpand.length) {
      setToggled((current) => {
        const next = new Set(current);
        for (const id of toExpand) {
          if (!next.delete(id)) next.add(id);
        }
        return next;
      });
    }
    setFollow(false);
    requestAnimationFrame(() => {
      const element = output.current?.querySelector<HTMLElement>(
        `[data-line="${targetIndex + 1}"]`,
      );
      element?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
  }

  async function copyLog() {
    if (!lines.length) return;
    try {
      await navigator.clipboard.writeText(jobLogText(lines));
      showToast({ text: t("fileStatus.copied") });
    } catch {
      showToast({ error: true, text: t("copy.failed") });
    }
  }

  const showLiveSteps = Boolean(
    steps && steps.length > 0 && !log && (live || error?.code === "log_unavailable"),
  );
  const showError = Boolean(error && !(showLiveSteps && error.code === "log_unavailable"));

  return (
    <section className="gitlab-job-log" aria-label={t("jobLog.title", { name })}>
      <header className="job-log-bar">
        <div className="job-log-title">
          {status}
          <strong>{name}</strong>
          {stage && <span className="job-log-stage">{stage}</span>}
          {live && (
            <span className="job-log-live">
              <span className="job-log-live-dot" aria-hidden="true" />
              {t(showLiveSteps ? "jobLog.liveSteps" : "jobLog.live")}
            </span>
          )}
          {jobLink}
        </div>
        <div className="job-log-actions">
          {extraActions}
          {!showLiveSteps && (
            <>
              <label className="job-log-follow">
                <input
                  type="checkbox"
                  checked={follow}
                  onChange={(event) => setFollow(event.target.checked)}
                />
                {t("jobLog.follow")}
              </label>
              <button
                type="button"
                className="job-log-btn"
                disabled={!lines.length}
                onClick={() => void copyLog()}
                title={t("jobLog.copy")}
              >
                <Icon name="copy" size={11} />
                {t("jobLog.copy")}
              </button>
            </>
          )}
          <button type="button" className="job-log-btn" disabled={busy} onClick={onRefresh}>
            <Icon name="refresh-cw" size={11} />
            {t("jobLog.refresh")}
          </button>
          <button
            type="button"
            className="icon-button job-log-close"
            onClick={onClose}
            aria-label={t("jobLog.close")}
            title={t("jobLog.close")}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      </header>
      {showError && error && (
        <p className="gitlab-error" role="alert">
          {t(`${errorPrefix}.error.${error.code}`)}
        </p>
      )}
      {log?.truncated && (
        <p className="job-log-notice">
          <Icon name="info" size={12} />
          {t("jobLog.truncated")}
        </p>
      )}
      {showLiveSteps && steps ? (
        <div className="job-live-steps" aria-busy={busy}>
          <p className="job-live-steps-note">
            <Icon name="info" size={12} />
            <span>{t("github.liveStepsHint")}</span>
          </p>
          <ol className="job-live-steps-list">
            {steps.map((step) => {
              const stepStatus = normalizeGitHubStatus(step.status, step.conclusion);
              const secs = durationSeconds(step.started_at, step.completed_at);
              return (
                <li key={step.number} className="job-live-step" data-status={stepStatus}>
                  <span className="pipeline-status is-compact" data-status={stepStatus}>
                    <StatusGlyph status={stepStatus} size={13} />
                  </span>
                  <span className="job-live-step-num">{step.number}.</span>
                  <span className="job-live-step-name">{step.name}</span>
                  <span className="job-live-step-dur">
                    {secs !== null
                      ? formatDuration(secs)
                      : stepStatus === "pending"
                        ? t("gitlab.status.pending")
                        : ""}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      ) : (
        <>
          {steps && steps.length > 0 && lines.length > 0 && (
            <div className="job-step-strip" role="list" aria-label={t("github.steps")}>
              {steps.map((step) => {
                const stepStatus = normalizeGitHubStatus(step.status, step.conclusion);
                const secs = durationSeconds(step.started_at, step.completed_at);
                return (
                  <button
                    key={step.number}
                    type="button"
                    className="job-step-chip"
                    data-status={stepStatus}
                    title={step.name}
                    onClick={() => jumpToStep(step)}
                  >
                    <span className="pipeline-status is-compact" data-status={stepStatus}>
                      <StatusGlyph status={stepStatus} size={11} />
                    </span>
                    <span className="job-step-chip-name">{step.name}</span>
                    {secs !== null && (
                      <span className="job-step-chip-dur">{formatDuration(secs)}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <pre
            ref={output}
            tabIndex={0}
            aria-label={t("jobLog.output")}
            aria-busy={busy}
            onKeyDown={(event) => {
              if (
                event.key !== "a" ||
                !(event.metaKey || event.ctrlKey) ||
                event.altKey ||
                event.shiftKey
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              window.getSelection()?.selectAllChildren(event.currentTarget);
            }}
            onScroll={(event) => {
              const element = event.currentTarget;
              setFollow(element.scrollHeight - element.clientHeight - element.scrollTop < 32);
            }}
          >
            {lines.length
              ? lines.map((line, index) => {
                  if (line.sections.some((id) => collapsed.has(id))) return null;
                  const section = line.header;
                  const closed = section ? collapsed.has(section.id) : false;
                  return (
                    <span
                      key={index}
                      className={section ? "log-line log-section-header" : "log-line"}
                      data-line={index + 1}
                    >
                      {section && (
                        <button
                          type="button"
                          className="log-section-toggle"
                          aria-expanded={!closed}
                          aria-label={t(
                            closed ? "jobLog.expandSection" : "jobLog.collapseSection",
                            { name: section.name },
                          )}
                          onClick={() => toggle(section.id)}
                        >
                          <Icon name="chevron-down" size={11} />
                        </button>
                      )}
                      {line.spans.map((span, position) => (
                        <LogText key={position} span={span} />
                      ))}
                      {section?.end != null && (
                        <span
                          className="log-section-duration"
                          data-duration={sectionDuration(Math.max(0, section.end - section.start))}
                        />
                      )}
                      {"\n"}
                    </span>
                  );
                })
              : t(busy ? "jobLog.loading" : "jobLog.empty")}
          </pre>
        </>
      )}
    </section>
  );
}
