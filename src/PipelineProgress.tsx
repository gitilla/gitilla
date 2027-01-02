import { useI18n } from "./i18n";
import { formatPipelineDuration, type Pipeline } from "./gitlab";
import type { StageEntry } from "./PipelineStagesDag";

type PipelineProgressProps = {
  pipelineJobs: StageEntry[];
  duration: Pipeline["duration"];
};

export function PipelineProgress({ pipelineJobs, duration }: PipelineProgressProps) {
  const { t } = useI18n();
  if (!pipelineJobs.length) return null;
  const totalJobs = pipelineJobs.length;
  const counts = { success: 0, failed: 0, running: 0, pending: 0, skipped: 0 };
  for (const { job, trigger } of pipelineJobs) {
    const status = trigger ? (job.downstream_pipeline?.status ?? job.status) : job.status;
    switch (status) {
      case "success":
      case "failed":
      case "running":
        counts[status]++;
        break;
      case "pending":
      case "created":
      case "preparing":
      case "waiting_for_resource":
        counts.pending++;
        break;
      default:
        counts.skipped++;
    }
  }

  const progressText =
    counts.failed > 0
      ? t("pipelines.progressFailed", {
          count: counts.failed,
          done: counts.success,
          total: totalJobs,
        })
      : counts.running > 0 || counts.pending > 0
        ? t("pipelines.progressRunning", { running: counts.running, pending: counts.pending })
        : t("pipelines.progressCompleted", { done: counts.success, total: totalJobs });

  return (
    <div className="pipeline-progress">
      <div className="pipeline-progress-track" aria-hidden="true">
        {Object.entries(counts).map(
          ([status, count]) =>
            count > 0 && (
              <span
                key={status}
                className="pipeline-progress-seg"
                data-status={status}
                style={{ width: `${(count / totalJobs) * 100}%` }}
              />
            ),
        )}
      </div>
      <span className="pipeline-progress-label">
        {progressText}
        {duration != null ? ` · ${formatPipelineDuration(duration)}` : ""}
      </span>
    </div>
  );
}
