import { useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import {
  formatPipelineDuration,
  jobAction,
  pipelineStatuses,
  pipelineStatusKey,
  type JobAction,
  type PipelineJob,
} from "./gitlab";
import { Status, GitLabLink } from "./GitLabPipelineControls";

export type StageEntry = { job: PipelineJob; trigger: boolean };
type Connector = { d: string; x1: number; y1: number; x2: number; y2: number; status: string };

type PipelineStagesDagProps = {
  stages: [string, StageEntry[]][];
  instance: string;
  logJobId: number | null;
  disabled: boolean;
  onSelectJob: (job: PipelineJob) => void;
  onJobAction: (action: JobAction, job: PipelineJob) => void;
};

export function PipelineStagesDag({
  stages,
  instance,
  logJobId,
  disabled,
  onSelectJob,
  onJobAction,
}: PipelineStagesDagProps) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLDivElement>(null);
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [svgSize, setSvgSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const stageSignature = stages
    .map(([name, jobs]) => `${name}:${jobs.map((e) => `${e.job.id}:${e.job.status}`).join(",")}`)
    .join("|");

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => {
      const cols = [...canvas.querySelectorAll<HTMLElement>(".pipeline-stage")];
      const base = canvas.getBoundingClientRect();
      const next: Connector[] = [];
      for (let i = 0; i < cols.length - 1; i++) {
        const leftCards = [...cols[i].querySelectorAll<HTMLElement>(".pipeline-job")];
        const rightCards = [...cols[i + 1].querySelectorAll<HTMLElement>(".pipeline-job")];
        const count = Math.max(leftCards.length, rightCards.length);
        for (let j = 0; j < count; j++) {
          const src = leftCards[Math.min(j, leftCards.length - 1)];
          const dst = rightCards[Math.min(j, rightCards.length - 1)];
          if (!src || !dst) continue;
          const sr = src.getBoundingClientRect();
          const dr = dst.getBoundingClientRect();
          const x1 = sr.right - base.left + canvas.scrollLeft;
          const y1 = sr.top + sr.height / 2 - base.top;
          const x2 = dr.left - base.left + canvas.scrollLeft;
          const y2 = dr.top + dr.height / 2 - base.top;
          const mx = (x1 + x2) / 2;
          next.push({
            d: `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`,
            x1,
            y1,
            x2,
            y2,
            status: src.dataset.status ?? "",
          });
        }
      }
      setSvgSize({ w: canvas.scrollWidth, h: canvas.scrollHeight });
      setConnectors(next);
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(canvas);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [stageSignature]);

  return (
    <div className="pipeline-stages" ref={canvasRef}>
      {connectors.length > 0 && (
        <svg className="pipeline-dag-svg" width={svgSize.w} height={svgSize.h} aria-hidden="true">
          {connectors.map((c, idx) => (
            <g key={idx} className="pipeline-dag-edge" data-status={c.status}>
              <path d={c.d} />
              <circle cx={c.x1} cy={c.y1} r="2.2" />
              <circle cx={c.x2} cy={c.y2} r="2.2" />
            </g>
          ))}
        </svg>
      )}
      {stages.map(([stage, jobs]) => {
        const done = jobs.filter(
          ({ job, trigger }) =>
            (trigger ? (job.downstream_pipeline?.status ?? job.status) : job.status) === "success",
        ).length;
        return (
          <section className="pipeline-stage" key={stage} aria-label={stage}>
            <div className="pipeline-stage-head">
              <h4>{stage}</h4>
              <span className="pipeline-stage-count">
                {done}/{jobs.length}
              </span>
            </div>
            {jobs.map(({ job, trigger }) =>
              trigger ? (
                <GitLabLink
                  key={`trigger:${job.id}`}
                  instance={instance}
                  url={job.downstream_pipeline?.web_url ?? job.web_url}
                  className="pipeline-trigger-link"
                >
                  <span
                    className="pipeline-job"
                    data-status={job.downstream_pipeline?.status ?? job.status}
                  >
                    <Status
                      status={job.downstream_pipeline?.status ?? job.status}
                      compact
                      size={15}
                    />
                    <span className="pipeline-job-info">
                      <span className="pipeline-job-name">{job.name}</span>
                      <span className="pipeline-job-sub">{t("pipelines.downstream")}</span>
                    </span>
                    <span className="pipeline-trigger-arrow" aria-hidden="true">
                      <Icon name="square-arrow-out-up-right" size={11} />
                    </span>
                  </span>
                </GitLabLink>
              ) : (
                <JobRow
                  key={`job:${job.id}`}
                  job={job}
                  selected={logJobId === job.id}
                  disabled={disabled}
                  onSelect={() => onSelectJob(job)}
                  onAction={(action) => onJobAction(action, job)}
                />
              ),
            )}
          </section>
        );
      })}
    </div>
  );
}

const jobActionIcons: Record<JobAction, string> = {
  play: "play",
  cancel: "square",
  retry: "refresh-cw",
};
type JobRowProps = {
  job: PipelineJob;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  onAction: (action: JobAction) => void;
};

function JobRow({ job, selected, disabled, onSelect, onAction }: JobRowProps) {
  const { t } = useI18n();
  const action = jobAction(job.status);
  const statusLabel = pipelineStatuses.includes(job.status as (typeof pipelineStatuses)[number])
    ? t(pipelineStatusKey(job.status))
    : job.status;
  const subText =
    job.duration !== null
      ? formatPipelineDuration(job.duration)
      : job.allow_failure
        ? t("pipelines.job.allowedToFail")
        : statusLabel;
  return (
    <div className="pipeline-job-row">
      <button
        type="button"
        className="pipeline-job"
        data-status={job.status}
        aria-pressed={selected}
        title={t("pipelines.showJobLogs", { name: job.name })}
        onClick={onSelect}
      >
        <Status status={job.status} compact size={15} />
        <span className="pipeline-job-info">
          <span className="pipeline-job-name">{job.name}</span>
          <span className="pipeline-job-sub">{subText}</span>
        </span>
      </button>
      {action && (
        <button
          type="button"
          className="pipeline-job-action"
          data-action={action}
          data-quiet={action === "retry" && job.status === "success" ? "" : undefined}
          disabled={disabled}
          aria-label={t(`pipelines.job.${action}`, { name: job.name })}
          title={t(`pipelines.job.${action}`, { name: job.name })}
          onClick={() => onAction(action)}
        >
          <Icon name={jobActionIcons[action]} size={11} />
        </button>
      )}
    </div>
  );
}
