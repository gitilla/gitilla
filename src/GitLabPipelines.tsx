import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import CopyButton from "./CopyButton";
import Skeleton from "./Skeleton";
import ResizeHandle from "./ResizeHandle";
import { useLayoutValue } from "./LayoutPreferences";
import GitLabJobLog from "./GitLabJobLog";
import GitHubPipelines from "./GitHubPipelines";
import ForgejoPipelines from "./ForgejoPipelines";
import ConfirmDialog from "./ConfirmDialog";
import { showToast } from "./Toasts";
import { formatRelativeTime } from "./relativeTime";
import { fuzzyMatch } from "./fuzzy";
import { branchColorIndex } from "./graph";
import { nextItemIndex } from "./keyboard";
import type { GitRef } from "./HistoryGraph";
import type { PullInfo } from "./PullButton";
import {
  activeStatus,
  canCancelPipeline,
  canRetryPipeline,
  createGitLabQueue,
  formatPipelineDuration,
  jobAction,
  gitLabError,
  gitlabNotificationPreferences,
  newPipelinePageUrl,
  normalizeInstance,
  pipelineStatuses,
  pipelineStatusKey,
  pollDelay,
  safeGitLabUrl,
  uncertainWrite,
  validVariables,
  type GitLabError,
  type GitLabNotificationPreferences,
  type JobAction,
  type JobLog,
  type PipelineJob,
  type GitLabProject,
  type GitLabRemote,
  type GitLabTarget,
  type Pipeline,
  type PipelineDetail,
  type PipelinePage,
  type PipelineVariable,
} from "./gitlab";
import { updateGitLabPreferences, useGitLabPreferences } from "./gitlabPreferences";
import { gitHubError, type GitHubRemote, type GitHubUser } from "./github";
import { updateGitHubPreferences, useGitHubPreferences } from "./githubPreferences";
import {
  forgejoError,
  normalizeForgejoInstance,
  type ForgejoRemote,
  type ForgejoUser,
} from "./forgejo";
import { updateForgejoPreferences, useForgejoPreferences } from "./forgejoPreferences";
import { setPreferredPipelineSettingsProvider } from "./PipelineSettings";
import { ProviderBadge, type PipelineProvider, type UnifiedRemote } from "./PipelineShared";
import {
  isPipelineWatched,
  requestNotificationPermission,
  syncObservedPipelineDetail,
  syncObservedPipelineList,
  toggleWatchPipeline,
  unwatchPipeline,
  usePipelineWatches,
  watchPipeline,
  type WatchedPipeline,
} from "./gitlabNotifications";
import { sortTagNames } from "./tagOrder";
import "./RepositoryDialogs.css";
import "./GitLab.css";

const selectionStorageKey = "gitilla.pipelineSelection";
function readSavedSelection(
  repositoryPath: string,
): { provider: PipelineProvider; remote: string } | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(selectionStorageKey) ?? "null");
    const entry = parsed?.[repositoryPath];
    if (
      entry &&
      (entry.provider === "github" ||
        entry.provider === "gitlab" ||
        entry.provider === "forgejo") &&
      typeof entry.remote === "string"
    ) {
      return entry;
    }
  } catch {
    /* ignore */
  }
  return null;
}
function saveSelection(repositoryPath: string, provider: PipelineProvider, remote: string) {
  try {
    const parsed = JSON.parse(localStorage.getItem(selectionStorageKey) ?? "{}");
    const next =
      parsed && typeof parsed === "object"
        ? { ...parsed, [repositoryPath]: { provider, remote } }
        : { [repositoryPath]: { provider, remote } };
    localStorage.setItem(selectionStorageKey, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

function StatusGlyph({ status, size = 14 }: { status: string; size?: number }) {
  if (status === "running") {
    return (
      <svg
        className="pipeline-status-svg pipeline-spin"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M21 12a9 9 0 1 1-6.22-8.56" />
      </svg>
    );
  }
  if (status === "success") {
    return (
      <svg
        className="pipeline-status-svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m9 12 2 2 4-4" />
      </svg>
    );
  }
  if (status === "failed") {
    return (
      <svg
        className="pipeline-status-svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m15 9-6 6M9 9l6 6" />
      </svg>
    );
  }
  if (status === "canceled") {
    return (
      <svg
        className="pipeline-status-svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m8.5 8.5 7 7" />
      </svg>
    );
  }
  if (status === "skipped") {
    return (
      <svg
        className="pipeline-status-svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <line x1="8" y1="12" x2="16" y2="12" />
      </svg>
    );
  }
  if (status === "manual") {
    return (
      <svg
        className="pipeline-status-svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <polygon points="10 8.5 16 12 10 15.5 10 8.5" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg
      className="pipeline-status-svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function Status({
  status,
  compact = false,
  size,
}: {
  status: string;
  compact?: boolean;
  size?: number;
}) {
  const { t } = useI18n();
  const label = pipelineStatuses.includes(status as (typeof pipelineStatuses)[number])
    ? t(pipelineStatusKey(status))
    : status;
  return (
    <span
      className={compact ? "pipeline-status is-compact" : "pipeline-status is-badge"}
      data-status={status}
      title={compact ? label : undefined}
    >
      <StatusGlyph status={status} size={size ?? (compact ? 14 : 11)} />
      {compact ? <span className="sr-only">{label}</span> : label}
    </span>
  );
}

function GitLabLink({
  url,
  instance,
  className,
  children,
}: {
  url: string | null;
  instance: string;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const safe = url ? safeGitLabUrl(url, instance) : null;
  return (
    <button
      type="button"
      className={className ? `gitlab-link ${className}` : "gitlab-link"}
      disabled={!safe}
      title={safe ?? t("pipelines.linkUnavailable")}
      onClick={() => {
        if (safe)
          void openUrl(safe).catch(() =>
            showToast({ error: true, text: t("pipelines.error.openFailed") }),
          );
      }}
    >
      {children}
      <Icon name="square-arrow-out-up-right" size={11} />
    </button>
  );
}

type PipelineRef = { name: string; tag: boolean };
const pipelineRefKey = (ref: PipelineRef) => `${ref.tag ? "tag" : "branch"}:${ref.name}`;
// The branches GitLab knows are the GitLab remote's tracking branches; tags have no remote prefix.
function pipelineRefs(refs: GitRef[], remote: string): PipelineRef[] {
  const prefix = `${remote}/`;
  return [
    ...refs
      .filter(
        (ref) =>
          ref.kind === "remote" && ref.name.startsWith(prefix) && !ref.name.endsWith("/HEAD"),
      )
      .map((ref) => ({ name: ref.name.slice(prefix.length), tag: false })),
    ...sortTagNames(
      refs.filter((ref) => ref.kind === "tag"),
      (ref) => ref.name,
    ).map((ref) => ({ name: ref.name, tag: true })),
  ];
}

function NewPipeline({
  repositoryPath,
  remote,
  refs,
  branch,
  busy,
  error,
  projectUrl,
  instance,
  onClose,
  onRun,
}: {
  repositoryPath: string;
  remote: string;
  refs: PipelineRef[];
  branch: string | null;
  busy: boolean;
  error: GitLabError | null;
  projectUrl: string | null;
  instance: string;
  onClose: () => void;
  onRun: (reference: string, variables: PipelineVariable[]) => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const listId = useId();
  const [selected, setSelected] = useState(() =>
    refs.some((ref) => !ref.tag && ref.name === branch) ? `branch:${branch}` : "",
  );
  const [filter, setFilter] = useState("");
  const picked = useRef(false);
  const reference = selected.slice(selected.indexOf(":") + 1);
  const [variables, setVariables] = useState<PipelineVariable[]>([]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => {
      dialog.current?.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  useEffect(() => {
    // Default to the current branch's upstream when it lives on the GitLab remote (it may differ from the local name).
    let current = true;
    invoke<PullInfo>("repository_pull_info", { path: repositoryPath })
      .then((info) => {
        const upstream = info.upstreamRemote === remote ? info.upstreamBranch : null;
        if (
          current &&
          !picked.current &&
          upstream &&
          refs.some((ref) => !ref.tag && ref.name === upstream)
        )
          setSelected(`branch:${upstream}`);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const options = refs.flatMap((ref) => {
    const match = fuzzyMatch(ref.name, filter);
    return match ? [{ ...ref, match }] : [];
  });
  const selectedIndex = options.findIndex((ref) => pipelineRefKey(ref) === selected);
  useEffect(() => {
    if (selectedIndex >= 0)
      document.getElementById(`${listId}-${selectedIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, listId]);
  const pick = (key: string) => {
    picked.current = true;
    setSelected(key);
  };
  const valid = validVariables(variables);
  const webForm = projectUrl
    ? newPipelinePageUrl(
        projectUrl,
        instance,
        reference,
        variables.map((v) => v.key),
      )
    : null;
  return (
    <dialog
      ref={dialog}
      className="git-dialog new-pipeline"
      aria-labelledby="new-pipeline-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (reference && valid && !busy) onRun(reference, variables);
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="workflow" />
          </span>
          <h2 id="new-pipeline-title">{t("pipelines.new")}</h2>
        </header>
        <p>{t("pipelines.runsRemoteCodeHint")}</p>
        {error && (
          <div className="gitlab-error" role="alert">
            {t(`gitlab.error.${error.code}`)}
            {error.reason && <pre>{error.reason}</pre>}
            {error.code === "workflow_rules" && (
              <>
                <p>{t("pipelines.webSourceHint")}</p>
                <pre>{'workflow:\n  rules:\n    - if: $CI_PIPELINE_SOURCE == "api"'}</pre>
                <p>{t("pipelines.webSourceRulesHint")}</p>
                <button
                  type="button"
                  disabled={!webForm || !reference}
                  onClick={() => {
                    if (webForm)
                      void openUrl(webForm).catch(() =>
                        showToast({ error: true, text: t("pipelines.error.openFailed") }),
                      );
                  }}
                >
                  {t("pipelines.runFromWebsite")}
                  <Icon name="arrow-right" size={12} />
                </button>
              </>
            )}
          </div>
        )}
        <fieldset disabled={busy}>
          <div className="ref-picker">
            <span className="ref-picker-label">{t("pipelines.remoteBranchOrTag")}</span>
            <label className="ref-filter">
              <Icon name="search" size={14} />
              <input
                autoFocus
                role="combobox"
                aria-label={t("pipelines.remoteBranchOrTag")}
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={
                  selectedIndex >= 0 ? `${listId}-${selectedIndex}` : undefined
                }
                placeholder={t("branch.searchPlaceholder")}
                value={filter}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setFilter(event.target.value);
                  const first = refs.find((ref) => fuzzyMatch(ref.name, event.target.value));
                  pick(first ? pipelineRefKey(first) : "");
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                  event.preventDefault();
                  const next = nextItemIndex(
                    selectedIndex,
                    options.length,
                    event.key === "ArrowUp",
                  );
                  if (options[next]) pick(pipelineRefKey(options[next]));
                }}
              />
            </label>
            <div
              className="ref-list"
              id={listId}
              role="listbox"
              aria-label={t("pipelines.remoteBranchOrTag")}
            >
              {[false, true].map(
                (tag) =>
                  options.some((ref) => ref.tag === tag) && (
                    <div
                      role="group"
                      aria-label={t(
                        tag ? "pipelines.refGroup.tags" : "pipelines.refGroup.branches",
                      )}
                      key={String(tag)}
                    >
                      <div className="ref-group" aria-hidden="true">
                        {t(tag ? "pipelines.refGroup.tags" : "pipelines.refGroup.branches")}
                      </div>
                      {options.map(
                        (ref, index) =>
                          ref.tag === tag && (
                            <div
                              id={`${listId}-${index}`}
                              key={pipelineRefKey(ref)}
                              className="ref-option"
                              role="option"
                              aria-selected={pipelineRefKey(ref) === selected}
                              onClick={() => {
                                if (!busy) pick(pipelineRefKey(ref));
                              }}
                              onDoubleClick={(event) => {
                                if (!busy) {
                                  pick(pipelineRefKey(ref));
                                  event.currentTarget.closest("form")?.requestSubmit();
                                }
                              }}
                            >
                              {tag ? (
                                <Icon name="tag" size={12} />
                              ) : (
                                <span
                                  className="ref-dot"
                                  style={
                                    {
                                      "--lane": `var(--lane-${branchColorIndex(ref.name)})`,
                                    } as CSSProperties
                                  }
                                />
                              )}
                              <span className="ref-name">
                                {[...ref.name].map((char, position) =>
                                  ref.match.marks.includes(position) ? (
                                    <mark key={position}>{char}</mark>
                                  ) : (
                                    char
                                  ),
                                )}
                              </span>
                            </div>
                          ),
                      )}
                    </div>
                  ),
              )}
              {!options.length && (
                <p className="ref-empty">
                  {refs.length
                    ? t("common.noResultsFor", { query: filter })
                    : t("pipelines.noRemoteRefs", { remote })}
                </p>
              )}
            </div>
          </div>
          <span>{t("pipelines.variables.optional")}</span>
          {variables.map((variable, index) => (
            <div className="pipeline-variable" key={index}>
              <input
                aria-label={t("pipelines.variables.nameLabel", { number: index + 1 })}
                placeholder="KEY"
                value={variable.key}
                onChange={(event) =>
                  setVariables((rows) =>
                    rows.map((row, i) => (i === index ? { ...row, key: event.target.value } : row)),
                  )
                }
                autoComplete="off"
                spellCheck={false}
              />
              <input
                type="password"
                aria-label={t("pipelines.variables.valueLabel", { number: index + 1 })}
                placeholder={t("pipelines.variables.value")}
                value={variable.value}
                onChange={(event) =>
                  setVariables((rows) =>
                    rows.map((row, i) =>
                      i === index ? { ...row, value: event.target.value } : row,
                    ),
                  )
                }
                autoComplete="new-password"
              />
              <button
                type="button"
                className="icon-button"
                aria-label={t("pipelines.variables.remove", { number: index + 1 })}
                onClick={() => setVariables((rows) => rows.filter((_, i) => i !== index))}
              >
                <Icon name="x" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setVariables((rows) => [...rows, { key: "", value: "" }])}
          >
            {t("pipelines.variables.add")}
          </button>
          {!valid && (
            <p className="gitlab-error" role="status">
              {t("pipelines.variables.nameRules")}
            </p>
          )}
          <p>{t("pipelines.variables.notSavedHint")}</p>
        </fieldset>
        <footer>
          <button type="button" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button className="primary" type="submit" disabled={busy || !reference || !valid}>
            {t(busy ? "pipelines.starting" : "pipelines.run")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

type Filter = "branch" | "all" | "running" | "failed";
const filters: [Filter, string][] = [
  ["branch", "pipelines.filter.branchShort"],
  ["all", "pipelines.filter.all"],
  ["running", "pipelines.filter.running"],
  ["failed", "pipelines.filter.failed"],
];
type Loaded = {
  list: { key: string; page: PipelinePage; updated: Date };
  detail: { key: string; value: PipelineDetail } | null;
  log: { key: string; value: JobLog | null; error: GitLabError | null } | null;
};

function useWindowFocus() {
  const [focused, setFocused] = useState(
    () => document.visibilityState !== "hidden" && document.hasFocus(),
  );
  useEffect(() => {
    const changed = () => setFocused(document.visibilityState !== "hidden" && document.hasFocus());
    window.addEventListener("focus", changed);
    window.addEventListener("blur", changed);
    document.addEventListener("visibilitychange", changed);
    return () => {
      window.removeEventListener("focus", changed);
      window.removeEventListener("blur", changed);
      document.removeEventListener("visibilitychange", changed);
    };
  }, []);
  return focused;
}

type StageEntry = { job: PipelineJob; trigger: boolean };
type Connector = { d: string; x1: number; y1: number; x2: number; y2: number; status: string };

function PipelineStagesDag({
  stages,
  instance,
  logJobId,
  disabled,
  onSelectJob,
  onJobAction,
}: {
  stages: [string, StageEntry[]][];
  instance: string;
  logJobId: number | null;
  disabled: boolean;
  onSelectJob: (job: PipelineJob) => void;
  onJobAction: (action: JobAction, job: PipelineJob) => void;
}) {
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

const MAX_FINISHED_DETAILS = 25;
const MAX_FINISHED_LOGS = 6;
const MAX_FINISHED_LOG_CHARS = 4 * 1024 * 1024;

function touchLru<T>(map: Map<string, T>, key: string): T | undefined {
  const value = map.get(key);
  if (value !== undefined) {
    map.delete(key);
    map.set(key, value);
  }
  return value;
}

function setBoundedDetails(map: Map<string, PipelineDetail>, key: string, value: PipelineDetail) {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_FINISHED_DETAILS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function setBoundedLogs(map: Map<string, JobLog>, key: string, value: JobLog) {
  map.delete(key);
  if (value.text.length > MAX_FINISHED_LOG_CHARS) return;
  map.set(key, value);
  let total = 0;
  for (const entry of map.values()) total += entry.text.length;
  while (map.size > MAX_FINISHED_LOGS || (total > MAX_FINISHED_LOG_CHARS && map.size > 1)) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    total -= map.get(oldest)?.text.length ?? 0;
    map.delete(oldest);
  }
}

export type PipelineJumpTarget = {
  id: number;
  provider: "gitlab" | "forgejo";
  pipelineId: number;
  remote?: string;
  instance?: string;
  job?: PipelineJob | null;
  jobId?: number | null;
};

export default function GitLabPipelines({
  repositoryPath,
  branch,
  refs,
  visible,
  refreshRevision,
  jumpTarget = null,
  onJumpHandled,
  onSettings,
  onClose,
}: {
  repositoryPath: string;
  branch: string | null;
  refs: GitRef[];
  visible: boolean;
  refreshRevision: number;
  jumpTarget?: PipelineJumpTarget | null;
  onJumpHandled?: () => void;
  onSettings: () => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const preferences = useGitLabPreferences();
  const ghPreferences = useGitHubPreferences();
  const fjPreferences = useForgejoPreferences();
  const notifyPrefs = gitlabNotificationPreferences(preferences);
  const watches = usePipelineWatches();
  const [listSize, setListSize] = useLayoutValue("pipelineListSize");
  const saved = preferences.repositories[repositoryPath];
  const savedGh = ghPreferences.repositories[repositoryPath];
  const savedFj = fjPreferences.repositories[repositoryPath];
  const [pickedRemote, setPickedRemote] = useState<{
    provider: PipelineProvider;
    remote: string;
  } | null>(() => readSavedSelection(repositoryPath));
  const [remotes, setRemotes] = useState<GitLabRemote[] | null>(null);
  const [ghRemotes, setGhRemotes] = useState<GitHubRemote[] | null>(null);
  const [fjRemotes, setFjRemotes] = useState<ForgejoRemote[] | null>(null);
  const [error, setError] = useState<GitLabError | null>(null);
  const [actionError, setActionError] = useState<GitLabError | null>(null);
  const [discoveryError, setDiscoveryError] = useState<GitLabError | null>(null);
  const [filter, setFilter] = useState<Filter>(branch ? "branch" : "all");
  const [search, setSearch] = useState("");
  const [pageNumber, setPageNumber] = useState(1);
  const [chosen, setChosen] = useState<number | null>(null);
  const [logSelection, setLogSelection] = useState<{
    target: string;
    pipeline: number;
    job: PipelineJob;
  } | null>(null);
  const [pendingJobId, setPendingJobId] = useState<{
    target: string;
    pipeline: number;
    jobId: number;
  } | null>(null);
  const [project, setProject] = useState<{ key: string; value: GitLabProject } | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [tick, setTick] = useState(0);
  const [readBusy, setReadBusy] = useState(false);
  const [writeBusy, setWriteBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [newPipeline, setNewPipeline] = useState(false);
  const [cancel, setCancel] = useState<Pipeline | null>(null);
  const [play, setPlay] = useState<PipelineJob | null>(null);
  const [mappingOpen, setMappingOpen] = useState(false);
  const [mappingRemote, setMappingRemote] = useState("");
  const [mappingTarget, setMappingTarget] = useState("");
  const [connectProvider, setConnectProvider] = useState<PipelineProvider>("github");
  const [connectProviderTouched, setConnectProviderTouched] = useState(false);
  const [connectUrl, setConnectUrl] = useState("https://github.com");
  const [connectToken, setConnectToken] = useState("");
  const [connectUrlTouched, setConnectUrlTouched] = useState(false);
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const autoCheckedKey = useRef("");
  const lastHandledJumpId = useRef<number | null>(null);
  const prevFocused = useRef(true);
  const [bellOpen, setBellOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement>(null);
  const focused = useWindowFocus();
  const queue = useRef(createGitLabQueue());
  const writing = useRef(false);
  const mounted = useRef(true);
  const retryAt = useRef(0);
  // Pipelines and jobs that can no longer change are fetched once; only active ones are polled.
  const finishedDetails = useRef(new Map<string, PipelineDetail>());
  const finishedLogs = useRef(new Map<string, JobLog>());
  const force = useRef(false);
  const rows = useRef<HTMLDivElement>(null);
  const lastList = useRef<{ key: string; tick: number; page: PipelinePage; updated: Date } | null>(
    null,
  );
  const lastDetail = useRef<{ key: string; tick: number; value: PipelineDetail } | null>(null);
  // Only the repository tab in front, with this page open and the app focused, talks to GitLab.
  const enabled = visible && focused;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queue.current.invalidate();
    };
  }, []);
  useEffect(() => {
    if (!visible) {
      setNewPipeline(false);
      setCancel(null);
      setPlay(null);
      setBellOpen(false);
      setPendingJobId(null);
      finishedLogs.current.clear();
      setLoaded((old) => (old?.log ? { ...old, log: null } : old));
    }
  }, [visible]);
  useEffect(() => {
    if (!bellOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!bellRef.current?.contains(event.target as Node)) setBellOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [bellOpen]);
  useEffect(() => {
    if (!branch && filter === "branch") setFilter("all");
  }, [branch, filter]);
  const instancesKey = JSON.stringify(preferences.connections.map((c) => c.instance));
  const ghInstancesKey = JSON.stringify(ghPreferences.connections.map((c) => c.instance));
  const fjInstancesKey = JSON.stringify(fjPreferences.connections.map((c) => c.instance));
  useEffect(() => {
    if (!visible) return;
    let current = true;
    Promise.allSettled([
      invoke<GitLabRemote[]>("gitlab_remotes", {
        path: repositoryPath,
        instances: JSON.parse(instancesKey),
      }),
      invoke<GitHubRemote[]>("github_remotes", {
        path: repositoryPath,
        instances: JSON.parse(ghInstancesKey),
      }),
      invoke<ForgejoRemote[]>("forgejo_remotes", {
        path: repositoryPath,
        instances: JSON.parse(fjInstancesKey),
      }),
    ]).then(([glRes, ghRes, fjRes]) => {
      if (!current) return;
      if (glRes.status === "fulfilled") setRemotes(glRes.value);
      if (ghRes.status === "fulfilled") setGhRemotes(ghRes.value);
      if (fjRes.status === "fulfilled") setFjRemotes(fjRes.value);
      if (
        glRes.status === "rejected" &&
        ghRes.status === "rejected" &&
        fjRes.status === "rejected"
      ) {
        setDiscoveryError(gitLabError(glRes.reason));
      } else {
        setDiscoveryError(null);
        if (glRes.status === "rejected") setRemotes([]);
        if (ghRes.status === "rejected") setGhRemotes([]);
        if (fjRes.status === "rejected") setFjRemotes([]);
      }
    });
    return () => {
      current = false;
    };
  }, [repositoryPath, visible, instancesKey, ghInstancesKey, fjInstancesKey, refreshRevision]);

  const remotesLoaded = remotes !== null && ghRemotes !== null && fjRemotes !== null;
  const unifiedRemotes: UnifiedRemote[] = [];
  for (const r of ghRemotes ?? []) {
    const inst = savedGh?.bindings[r.name] ?? r.instance;
    if (inst)
      unifiedRemotes.push({
        provider: "github",
        name: r.name,
        host: r.host,
        project: r.project,
        instance: inst,
      });
  }
  for (const r of remotes ?? []) {
    const inst = saved?.bindings[r.name] ?? r.instance;
    if (inst && !unifiedRemotes.some((u) => u.name === r.name && u.provider === "gitlab")) {
      unifiedRemotes.push({
        provider: "gitlab",
        name: r.name,
        host: r.host,
        project: r.project,
        instance: inst,
      });
    }
  }
  for (const r of fjRemotes ?? []) {
    const inst = savedFj?.bindings[r.name] ?? r.instance;
    if (inst && !unifiedRemotes.some((u) => u.name === r.name && u.provider === "forgejo")) {
      unifiedRemotes.push({
        provider: "forgejo",
        name: r.name,
        host: r.host,
        project: r.project,
        instance: inst,
      });
    }
  }
  const allRawRemotes = (() => {
    const map = new Map<string, { name: string; host: string; project: string }>();
    for (const r of remotes ?? [])
      map.set(r.name, { name: r.name, host: r.host, project: r.project });
    for (const r of ghRemotes ?? [])
      if (!map.has(r.name)) map.set(r.name, { name: r.name, host: r.host, project: r.project });
    for (const r of fjRemotes ?? [])
      if (!map.has(r.name)) map.set(r.name, { name: r.name, host: r.host, project: r.project });
    return [...map.values()];
  })();

  const activeRemote: UnifiedRemote | undefined = (() => {
    if (jumpTarget) {
      const exactRemote = jumpTarget.remote
        ? unifiedRemotes.find(
            (u) =>
              u.provider === jumpTarget.provider &&
              u.name === jumpTarget.remote &&
              (!jumpTarget.instance || u.instance === jumpTarget.instance),
          )
        : undefined;
      const byInstance = jumpTarget.instance
        ? unifiedRemotes.find(
            (u) => u.provider === jumpTarget.provider && u.instance === jumpTarget.instance,
          )
        : undefined;
      const preferredName =
        jumpTarget.provider === "gitlab"
          ? (saved?.remote ?? "origin")
          : (savedFj?.remote ?? "origin");
      const fallback =
        unifiedRemotes.find(
          (u) => u.provider === jumpTarget.provider && u.name === preferredName,
        ) ?? unifiedRemotes.find((u) => u.provider === jumpTarget.provider);
      const matched = exactRemote ?? byInstance ?? fallback;
      if (matched) return matched;
    }
    if (pickedRemote) {
      const exact = unifiedRemotes.find(
        (u) => u.provider === pickedRemote.provider && u.name === pickedRemote.remote,
      );
      if (exact) return exact;
    }
    if (savedFj?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "forgejo" && u.name === savedFj.remote,
      );
      if (match) return match;
    }
    if (savedGh?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "github" && u.name === savedGh.remote,
      );
      if (match) return match;
    }
    if (saved?.remote) {
      const match = unifiedRemotes.find((u) => u.provider === "gitlab" && u.name === saved.remote);
      if (match) return match;
    }
    const origin = unifiedRemotes.find((u) => u.name === "origin");
    if (origin) return origin;
    return unifiedRemotes.length === 1 ? unifiedRemotes[0] : undefined;
  })();

  const isGitHubActive = activeRemote?.provider === "github";
  const isGitLabActive = activeRemote?.provider === "gitlab";
  const isForgejoActive = activeRemote?.provider === "forgejo";
  const remote = isGitLabActive ? activeRemote : undefined;
  const instance = activeRemote?.instance ?? null;
  const connected =
    isGitLabActive && !!instance && preferences.connections.some((c) => c.instance === instance);
  const ghConnected =
    isGitHubActive && !!instance && ghPreferences.connections.some((c) => c.instance === instance);
  const fjConnected =
    isForgejoActive && !!instance && fjPreferences.connections.some((c) => c.instance === instance);
  const targetKey =
    remote && instance
      ? JSON.stringify({ path: repositoryPath, remote: remote.name, instance })
      : "";
  const projectLabel =
    (project?.key === targetKey ? project.value.path_with_namespace : remote?.project) ?? "";

  const primaryRawRemote =
    allRawRemotes.find((r) => r.name === "origin") ?? allRawRemotes[0] ?? null;
  const detectedProvider = activeRemote?.provider ?? null;
  useEffect(() => {
    if (!connectProviderTouched && detectedProvider) setConnectProvider(detectedProvider);
  }, [detectedProvider, connectProviderTouched]);
  useEffect(() => {
    if (connectUrlTouched) return;
    if (activeRemote && activeRemote.provider === connectProvider) {
      setConnectUrl(activeRemote.instance.replace(/\/+$/, ""));
    } else if (!activeRemote && primaryRawRemote?.host) {
      setConnectUrl(`https://${primaryRawRemote.host}`);
    } else {
      setConnectUrl(
        connectProvider === "github"
          ? "https://github.com"
          : connectProvider === "gitlab"
            ? "https://gitlab.com"
            : "",
      );
    }
  }, [
    activeRemote?.instance,
    activeRemote?.provider,
    connectProvider,
    connectUrlTouched,
    primaryRawRemote?.host,
  ]);
  useEffect(() => {
    if (!jumpTarget || !activeRemote || activeRemote.provider !== jumpTarget.provider) return;
    setPickedRemote((prev) =>
      prev && prev.provider === activeRemote.provider && prev.remote === activeRemote.name
        ? prev
        : { provider: activeRemote.provider, remote: activeRemote.name },
    );
    saveSelection(repositoryPath, activeRemote.provider, activeRemote.name);
  }, [jumpTarget, activeRemote, repositoryPath]);
  useEffect(() => {
    if (!jumpTarget || jumpTarget.provider !== "gitlab" || !targetKey) return;
    if (lastHandledJumpId.current === jumpTarget.id) return;
    lastHandledJumpId.current = jumpTarget.id;
    setFilter("all");
    setSearch("");
    setPageNumber(1);
    setChosen(jumpTarget.pipelineId);
    setLogSelection(
      jumpTarget.job
        ? { target: targetKey, pipeline: jumpTarget.pipelineId, job: jumpTarget.job }
        : null,
    );
    setPendingJobId(
      !jumpTarget.job && jumpTarget.jobId
        ? { target: targetKey, pipeline: jumpTarget.pipelineId, jobId: jumpTarget.jobId }
        : null,
    );
    force.current = true;
    setTick((value) => value + 1);
    onJumpHandled?.();
  }, [jumpTarget, targetKey, onJumpHandled]);
  useEffect(() => {
    if (!remotesLoaded || !jumpTarget) return;
    const matched =
      activeRemote?.provider === jumpTarget.provider &&
      (jumpTarget.provider === "gitlab" ? connected : fjConnected);
    if (!matched) onJumpHandled?.();
  }, [remotesLoaded, jumpTarget, activeRemote, connected, fjConnected, onJumpHandled]);
  const reference = filter === "branch" ? (branch ?? "") : "";
  const status = filter === "running" || filter === "failed" ? filter : "";
  const listKey = JSON.stringify([targetKey, pageNumber, reference, status]);
  const list = loaded?.list.key === listKey ? loaded.list : null;
  const searchTerm = search.trim().toLowerCase();
  const visibleItems = (list?.page.items ?? []).filter((item) => {
    if (!searchTerm) return true;
    const idStr = String(item.iid ?? item.id);
    return (
      (item.title?.toLowerCase().includes(searchTerm) ?? false) ||
      item.ref.toLowerCase().includes(searchTerm) ||
      item.sha.toLowerCase().includes(searchTerm) ||
      idStr.includes(searchTerm) ||
      `#${idStr}`.includes(searchTerm)
    );
  });
  const selected = chosen ?? list?.page.items[0]?.id ?? null;
  const detailKey = `${targetKey}|${selected}`;
  const detail = loaded?.detail?.key === detailKey ? loaded.detail.value : null;
  useEffect(() => {
    if (!pendingJobId || pendingJobId.target !== targetKey) return;
    if (selected !== pendingJobId.pipeline) {
      setPendingJobId(null);
      return;
    }
    if (!detail || detail.pipeline.id !== pendingJobId.pipeline) return;
    const job = detail.jobs.find((entry) => entry.id === pendingJobId.jobId) ?? null;
    if (job) setLogSelection({ target: targetKey, pipeline: detail.pipeline.id, job });
    setPendingJobId(null);
  }, [pendingJobId, targetKey, selected, detail]);
  const logJob =
    logSelection?.target === targetKey && logSelection.pipeline === selected
      ? logSelection.job
      : null;
  const logKey = logJob ? `${targetKey}|${logJob.id}` : "";
  const log = logJob && loaded?.log?.key === logKey ? loaded.log : null;
  function receiveError(cause: unknown) {
    const value = gitLabError(cause);
    if (value.retryAfter) retryAt.current = Date.now() + value.retryAfter * 1000;
    setError(value);
  }
  useEffect(() => {
    if (!enabled || !connected || !targetKey || writing.current || Date.now() < retryAt.current) {
      setReadBusy(false);
      return;
    }
    let canceled = false;
    setReadBusy(true);
    const target: GitLabTarget = JSON.parse(targetKey);
    const forced = force.current;
    force.current = false;
    void queue.current
      .run(
        async (current) => {
          let listed = lastList.current;
          const listDue =
            forced ||
            listed?.key !== listKey ||
            listed.tick !== tick ||
            Date.now() - listed.updated.getTime() >=
              pollDelay(listed.page.items.some((p) => activeStatus(p.status)));
          // Each call starts a glab process: independent ones run together, and the list shows before the jobs arrive.
          const [projectValue, page] = await Promise.all([
            project?.key !== targetKey ? invoke<GitLabProject>("gitlab_project", { target }) : null,
            listDue
              ? invoke<PipelinePage>("gitlab_pipelines", { target, pageNumber, reference, status })
              : null,
          ]);
          if (!current()) return null;
          if (projectValue) setProject({ key: targetKey, value: projectValue });
          if (page) {
            const fresh =
              (listed =
              lastList.current =
                { key: listKey, tick, page, updated: new Date() });
            setLoaded((old) => ({
              list: fresh,
              detail: old?.detail ?? null,
              log: old?.log ?? null,
            }));
            syncObservedPipelineList(
              targetKey,
              page.items,
              projectValue?.path_with_namespace ?? projectLabel,
            );
          }
          if (!listed) return null;
          // The newest pipeline is shown right away, with its jobs, unless one was picked.
          const id = chosen ?? listed.page.items[0]?.id ?? null;
          let detailResult: Loaded["detail"] = null;
          let detailError: unknown = null;
          if (id) {
            const key = `${targetKey}|${id}`;
            const cached = touchLru(finishedDetails.current, key);
            const summary = listed.page.items.find((p) => p.id === id);
            const recent =
              lastDetail.current?.key === key && lastDetail.current.tick === tick
                ? lastDetail.current.value
                : null;
            if (cached && !forced && (!summary || summary.status === cached.pipeline.status))
              detailResult = { key, value: cached };
            else if (recent && !forced) detailResult = { key, value: recent };
            else {
              try {
                const value = await invoke<PipelineDetail>("gitlab_pipeline_detail", {
                  target,
                  pipelineId: id,
                });
                if (activeStatus(value.pipeline.status)) finishedDetails.current.delete(key);
                else setBoundedDetails(finishedDetails.current, key, value);
                lastDetail.current = { key, tick, value };
                detailResult = { key, value };
                syncObservedPipelineDetail(
                  targetKey,
                  value,
                  projectValue?.path_with_namespace ?? projectLabel,
                );
              } catch (cause) {
                detailError = cause;
              }
            }
          }
          let logResult: Loaded["log"] = null;
          if (logJob && logSelection?.pipeline === id && current()) {
            const key = `${targetKey}|${logJob.id}`;
            const job =
              [...(detailResult?.value.jobs ?? [])].find((j) => j.id === logJob.id) ?? logJob;
            const cached = touchLru(finishedLogs.current, key);
            if (cached && !forced) logResult = { key, value: cached, error: null };
            else {
              try {
                const value = await invoke<JobLog>("gitlab_job_log", { target, jobId: logJob.id });
                if (!activeStatus(job.status)) setBoundedLogs(finishedLogs.current, key, value);
                logResult = { key, value, error: null };
              } catch (cause) {
                logResult = { key, value: null, error: gitLabError(cause) };
              }
            }
          }
          return { list: listed, detail: detailResult, log: logResult, detailError };
        },
        (value) => {
          if (!value) return;
          setLoaded((old) => ({
            list: value.list,
            detail:
              value.detail ??
              (old?.detail?.key === `${targetKey}|${chosen ?? value.list.page.items[0]?.id}`
                ? old.detail
                : null),
            log:
              value.log?.error && old?.log?.key === value.log.key && old.log.value
                ? { ...old.log, error: value.log.error }
                : value.log,
          }));
          if (value.detailError) receiveError(value.detailError);
          else setError(null);
          if (value.log?.error?.retryAfter) receiveError(value.log.error);
          setActionError((current) => (current && uncertainWrite(current) ? null : current));
          setUncertain(false);
        },
        receiveError,
      )
      .finally(() => {
        if (!canceled) setReadBusy(false);
      });
    return () => {
      canceled = true;
      queue.current.invalidate();
    };
  }, [enabled, connected, targetKey, listKey, chosen, logKey, tick]);
  const anyActive =
    !!list?.page.items.some((p) => activeStatus(p.status)) ||
    (!!detail && activeStatus(detail.pipeline.status));
  useEffect(() => {
    const regained = focused && !prevFocused.current;
    prevFocused.current = focused;
    if (!regained || !visible) return;
    if (connected && !writing.current && !readBusy && Date.now() >= retryAt.current) {
      const age = lastList.current ? Date.now() - lastList.current.updated.getTime() : Infinity;
      if (age >= 5000) {
        force.current = true;
        setTick((value) => value + 1);
      }
    }
  }, [focused, visible, connected, readBusy]);
  useEffect(() => {
    if (!enabled || !connected || newPipeline || cancel || play || readBusy) return;
    const timer = window.setTimeout(() => {
      if (!writing.current && Date.now() >= retryAt.current) setTick((value) => value + 1);
    }, pollDelay(anyActive));
    return () => window.clearTimeout(timer);
  }, [enabled, connected, newPipeline, cancel, play, readBusy, anyActive, tick]);
  const busy = readBusy || writeBusy;
  const rateLimited = Date.now() < retryAt.current;
  function refreshNow() {
    if (!busy && Date.now() >= retryAt.current) {
      force.current = true;
      setTick((value) => value + 1);
    }
  }
  function choose(next: Filter) {
    setFilter(next);
    setPageNumber(1);
    setChosen(null);
    setLogSelection(null);
  }
  useEffect(() => {
    if (!visible || ghConnected || fjConnected) return;
    const keys = (event: KeyboardEvent) => {
      if (!connected) {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          document.querySelector("dialog[open]")
        )
          return;
        event.preventDefault();
        onClose();
        return;
      }
      // Arrow keys move the pipeline selection instead of scrolling the list. WebKit does not focus a
      // clicked button, so they are taken while nothing else has focus as well as from the list itself.
      const focus = document.activeElement;
      if (
        ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.defaultPrevented &&
        (!focus || focus === document.body || rows.current?.contains(focus)) &&
        !document.querySelector("dialog[open]")
      ) {
        if (!visibleItems.length) return;
        event.preventDefault();
        if (writeBusy) return;
        const index = visibleItems.findIndex((item) => item.id === selected);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? visibleItems.length - 1
              : Math.max(
                  0,
                  Math.min(visibleItems.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)),
                );
        if (next !== index) {
          setChosen(visibleItems[next].id);
          setLogSelection(null);
        }
        rows.current
          ?.querySelectorAll<HTMLButtonElement>(".pipeline-row")
          [next]?.scrollIntoView({ block: "nearest" });
        return;
      }
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        newPipeline ||
        cancel ||
        play ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      if (bellOpen) setBellOpen(false);
      else if (logJob) setLogSelection(null);
      else onClose();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [
    visible,
    connected,
    ghConnected,
    fjConnected,
    bellOpen,
    newPipeline,
    cancel,
    play,
    logJob,
    onClose,
    visibleItems,
    selected,
    writeBusy,
  ]);
  function rememberUnifiedRemote(encoded: string) {
    const [provider, ...rest] = encoded.split(":");
    const name = rest.join(":");
    if (provider !== "github" && provider !== "gitlab" && provider !== "forgejo") return;
    setPickedRemote({ provider, remote: name });
    saveSelection(repositoryPath, provider, name);
    setPageNumber(1);
    setChosen(null);
    setLogSelection(null);
    setError(null);
    setActionError(null);
    retryAt.current = 0;
    try {
      if (provider === "github") {
        updateGitHubPreferences((value) => ({
          ...value,
          repositories: {
            ...value.repositories,
            [repositoryPath]: {
              ...value.repositories[repositoryPath],
              remote: name,
              bindings: value.repositories[repositoryPath]?.bindings ?? {},
            },
          },
        }));
      } else if (provider === "forgejo") {
        updateForgejoPreferences((value) => ({
          ...value,
          repositories: {
            ...value.repositories,
            [repositoryPath]: {
              ...value.repositories[repositoryPath],
              remote: name,
              bindings: value.repositories[repositoryPath]?.bindings ?? {},
            },
          },
        }));
      } else {
        updateGitLabPreferences((value) => ({
          ...value,
          repositories: {
            ...value.repositories,
            [repositoryPath]: {
              ...value.repositories[repositoryPath],
              remote: name,
              bindings: value.repositories[repositoryPath]?.bindings ?? {},
            },
          },
        }));
      }
    } catch {
      setError({ code: "storage" });
    }
  }
  async function act(
    action: "create" | "cancel" | "retry",
    pipelineId: number | null = null,
    ref: string | null = null,
    variables: PipelineVariable[] = [],
  ) {
    if (writing.current || readBusy || !targetKey || (action === "create" && uncertain)) return;
    writing.current = true;
    setWriteBusy(true);
    setError(null);
    setActionError(null);
    try {
      const result = await invoke<Pipeline>("gitlab_pipeline_action", {
        target: JSON.parse(targetKey),
        action,
        pipelineId,
        reference: ref,
        variables,
      });
      if (!mounted.current) return;
      finishedDetails.current.delete(`${targetKey}|${result.id}`);
      setNewPipeline(false);
      setCancel(null);
      if (action === "create") {
        setPageNumber(1);
        setFilter(branch && result.ref === branch ? "branch" : "all");
        setLogSelection(null);
      }
      setChosen(result.id);
      if (
        (action === "create" || action === "retry") &&
        notifyPrefs.autoWatch &&
        activeStatus(result.status)
      ) {
        watchPipeline({
          targetKey,
          repositoryPath,
          target: JSON.parse(targetKey),
          projectLabel,
          pipelineId: result.id,
          iid: result.iid,
          ref: result.ref,
          title: result.title ?? null,
          status: result.status,
        });
      }
      showToast({
        text: t(
          action === "create"
            ? "pipelines.started"
            : action === "cancel"
              ? "pipelines.cancelRequested"
              : "pipelines.retryRequested",
        ),
      });
    } catch (cause) {
      if (!mounted.current) return;
      const failure = gitLabError(cause);
      setActionError(failure);
      if (failure.retryAfter) retryAt.current = Date.now() + failure.retryAfter * 1000;
      if (action === "create" && uncertainWrite(cause)) {
        setUncertain(true);
        setNewPipeline(false);
      }
      setCancel(null);
    } finally {
      writing.current = false;
      if (mounted.current) {
        setWriteBusy(false);
        force.current = true;
        setTick((value) => value + 1);
      }
    }
  }
  async function actOnJob(action: JobAction, job: PipelineJob) {
    if (writing.current || readBusy || !targetKey || !selected) return;
    const pipelineId = selected;
    writing.current = true;
    setWriteBusy(true);
    setError(null);
    setActionError(null);
    try {
      const result = await invoke<PipelineJob>("gitlab_job_action", {
        target: JSON.parse(targetKey),
        action,
        jobId: job.id,
      });
      if (!mounted.current) return;
      finishedDetails.current.delete(`${targetKey}|${pipelineId}`);
      finishedLogs.current.delete(`${targetKey}|${job.id}`);
      // A retry is a new job: an open log follows it.
      if (logJob?.id === job.id)
        setLogSelection({ target: targetKey, pipeline: pipelineId, job: result });
      showToast({ text: t(`pipelines.job.${action}Requested`, { name: job.name }) });
    } catch (cause) {
      if (!mounted.current) return;
      const failure = gitLabError(cause);
      setActionError(failure);
      if (failure.retryAfter) retryAt.current = Date.now() + failure.retryAfter * 1000;
    } finally {
      writing.current = false;
      if (mounted.current) {
        setPlay(null);
        setWriteBusy(false);
        force.current = true;
        setTick((value) => value + 1);
      }
    }
  }
  const pipeline = detail?.pipeline ?? list?.page.items.find((p) => p.id === selected);
  const pipelineTitle = list?.page.items.find((p) => p.id === selected)?.title;
  const displayedError = actionError ?? error;
  const stages = new Map<string, StageEntry[]>();
  for (const stage of detail?.stages ?? []) stages.set(stage, []);
  const pipelineJobs: StageEntry[] = [
    ...(detail?.jobs ?? []).map((job) => ({ job, trigger: false })),
    ...(detail?.triggers ?? []).map((job) => ({ job, trigger: true })),
  ].sort((a, b) => a.job.id - b.job.id);
  for (const entry of pipelineJobs) {
    const stage = stages.get(entry.job.stage) ?? [];
    stage.push(entry);
    stages.set(entry.job.stage, stage);
  }
  const stageEntries = [...stages];

  // Progress bar metrics derived from the loaded pipeline jobs.
  const allJobStatuses = pipelineJobs.map(({ job, trigger }) =>
    trigger ? (job.downstream_pipeline?.status ?? job.status) : job.status,
  );
  const totalJobs = allJobStatuses.length;
  const successCount = allJobStatuses.filter((s) => s === "success").length;
  const failedCount = allJobStatuses.filter((s) => s === "failed").length;
  const runningCount = allJobStatuses.filter((s) => s === "running").length;
  const pendingCount = allJobStatuses.filter((s) =>
    ["pending", "created", "preparing", "waiting_for_resource"].includes(s),
  ).length;
  const otherCount = Math.max(
    0,
    totalJobs - successCount - failedCount - runningCount - pendingCount,
  );
  const progressText =
    failedCount > 0
      ? t("pipelines.progressFailed", { count: failedCount, done: successCount, total: totalJobs })
      : runningCount > 0 || pendingCount > 0
        ? t("pipelines.progressRunning", { running: runningCount, pending: pendingCount })
        : t("pipelines.progressCompleted", { done: successCount, total: totalJobs });

  // Focus job for quick 1-click log open in the empty log state.
  const regularJobs = pipelineJobs.filter((e) => !e.trigger).map((e) => e.job);
  const focusJob =
    regularJobs.find((j) => j.status === "failed") ??
    regularJobs.find((j) => j.status === "running") ??
    regularJobs[0] ??
    null;

  const currentLogJob = logJob ? (detail?.jobs.find((j) => j.id === logJob.id) ?? logJob) : null;
  const hostDisplay = instance
    ? (() => {
        try {
          return new URL(instance).host;
        } catch {
          return instance;
        }
      })()
    : "";
  const repoWatches = watches.watched.filter((entry) => entry.repositoryPath === repositoryPath);
  const otherWatches = watches.watched.filter((entry) => entry.repositoryPath !== repositoryPath);
  const totalWatchCount = watches.watched.length;
  const selectedWatched = !!pipeline && !!targetKey && isPipelineWatched(targetKey, pipeline.id);

  function saveNotifyPrefs(patch: Partial<GitLabNotificationPreferences>) {
    if (patch.os) requestNotificationPermission();
    try {
      updateGitLabPreferences((value) => ({
        ...value,
        notifications: { ...gitlabNotificationPreferences(value), ...patch },
      }));
    } catch {
      setError({ code: "storage" });
    }
  }

  function toggleWatch(item: Pipeline, titleOverride?: string | null) {
    if (!targetKey || !activeStatus(item.status)) return;
    toggleWatchPipeline({
      targetKey,
      repositoryPath,
      target: JSON.parse(targetKey),
      projectLabel,
      pipelineId: item.id,
      iid: item.iid,
      ref: item.ref,
      title: titleOverride ?? item.title ?? null,
      status: item.status,
    });
  }

  function focusWatched(entry: WatchedPipeline) {
    setBellOpen(false);
    if (entry.repositoryPath !== repositoryPath) return;
    setFilter("all");
    setSearch("");
    setPageNumber(1);
    setChosen(entry.pipelineId);
    setLogSelection(null);
  }

  const allConnections: { provider: PipelineProvider; instance: string }[] = [
    ...ghPreferences.connections.map((c) => ({
      provider: "github" as const,
      instance: c.instance,
    })),
    ...preferences.connections.map((c) => ({ provider: "gitlab" as const, instance: c.instance })),
    ...fjPreferences.connections.map((c) => ({
      provider: "forgejo" as const,
      instance: c.instance,
    })),
  ];
  const hasCurrentBinding = Boolean(
    activeRemote &&
      (activeRemote.provider === "github"
        ? savedGh?.bindings[activeRemote.name]
        : activeRemote.provider === "forgejo"
          ? savedFj?.bindings[activeRemote.name]
          : saved?.bindings[activeRemote.name]),
  );
  const openSettingsFor = (provider?: PipelineProvider) => {
    if (provider) setPreferredPipelineSettingsProvider(provider);
    onSettings();
  };

  const mappingForm = allRawRemotes.length > 0 && (
    <form
      className="pipeline-mapping-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!mappingRemote || !mappingTarget) return;
        const [prov, ...instParts] = mappingTarget.split("|");
        const inst = instParts.join("|");
        if (prov !== "github" && prov !== "gitlab" && prov !== "forgejo") return;
        try {
          if (prov === "github") {
            updateGitHubPreferences((value) => ({
              ...value,
              repositories: {
                ...value.repositories,
                [repositoryPath]: {
                  remote: mappingRemote,
                  bindings: {
                    ...value.repositories[repositoryPath]?.bindings,
                    [mappingRemote]: inst,
                  },
                },
              },
            }));
          } else if (prov === "forgejo") {
            updateForgejoPreferences((value) => ({
              ...value,
              repositories: {
                ...value.repositories,
                [repositoryPath]: {
                  remote: mappingRemote,
                  bindings: {
                    ...value.repositories[repositoryPath]?.bindings,
                    [mappingRemote]: inst,
                  },
                },
              },
            }));
          } else {
            updateGitLabPreferences((value) => ({
              ...value,
              repositories: {
                ...value.repositories,
                [repositoryPath]: {
                  remote: mappingRemote,
                  bindings: {
                    ...value.repositories[repositoryPath]?.bindings,
                    [mappingRemote]: inst,
                  },
                },
              },
            }));
          }
          setPickedRemote({ provider: prov, remote: mappingRemote });
          saveSelection(repositoryPath, prov, mappingRemote);
          setPageNumber(1);
          setChosen(null);
          setError(null);
          setActionError(null);
          setMappingOpen(false);
          retryAt.current = 0;
        } catch {
          setError({ code: "storage" });
        }
      }}
    >
      <label>
        {t("pipelines.remote")}
        <select
          aria-label={t("pipelines.chooseRemote")}
          required
          disabled={busy}
          value={mappingRemote}
          onChange={(event) => setMappingRemote(event.target.value)}
        >
          <option value="">{t("pipelines.chooseRemote")}</option>
          {allRawRemotes.map((r) => (
            <option key={r.name} value={r.name}>
              {r.name} · {r.host}/{r.project}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("pipelines.instanceLabel")}
        <select
          aria-label={t("pipelines.instanceLabel")}
          required
          disabled={busy}
          value={mappingTarget}
          onChange={(event) => setMappingTarget(event.target.value)}
        >
          <option value="">{t("pipelines.chooseInstance")}</option>
          {allConnections.map((c) => (
            <option key={`${c.provider}|${c.instance}`} value={`${c.provider}|${c.instance}`}>
              {c.provider === "github" ? "GitHub" : c.provider === "forgejo" ? "Forgejo" : "GitLab"}{" "}
              · {c.instance}
            </option>
          ))}
        </select>
      </label>
      <div className="pipeline-mapping-actions">
        <button type="submit" disabled={busy || !mappingRemote || !mappingTarget}>
          {t("pipelines.mapRemote")}
        </button>
        {hasCurrentBinding && activeRemote && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              try {
                if (activeRemote.provider === "github") {
                  updateGitHubPreferences((value) => {
                    const entry = value.repositories[repositoryPath];
                    if (!entry) return value;
                    const bindings = { ...entry.bindings };
                    delete bindings[activeRemote.name];
                    return {
                      ...value,
                      repositories: {
                        ...value.repositories,
                        [repositoryPath]: { ...entry, bindings },
                      },
                    };
                  });
                } else if (activeRemote.provider === "forgejo") {
                  updateForgejoPreferences((value) => {
                    const entry = value.repositories[repositoryPath];
                    if (!entry) return value;
                    const bindings = { ...entry.bindings };
                    delete bindings[activeRemote.name];
                    return {
                      ...value,
                      repositories: {
                        ...value.repositories,
                        [repositoryPath]: { ...entry, bindings },
                      },
                    };
                  });
                } else {
                  updateGitLabPreferences((value) => {
                    const entry = value.repositories[repositoryPath];
                    if (!entry) return value;
                    const bindings = { ...entry.bindings };
                    delete bindings[activeRemote.name];
                    return {
                      ...value,
                      repositories: {
                        ...value.repositories,
                        [repositoryPath]: { ...entry, bindings },
                      },
                    };
                  });
                }
                setMappingOpen(false);
              } catch {
                setError({ code: "storage" });
              }
            }}
          >
            {t("pipelines.removeMapping")}
          </button>
        )}
      </div>
    </form>
  );

  const mappingDetails = allRawRemotes.length > 0 && allConnections.length > 0 && (
    <details className="pipeline-mapping">
      <summary>{t("pipelines.mapRemoteTitle")}</summary>
      {mappingForm}
    </details>
  );

  const remoteFooter = activeRemote && (
    <>
      <div
        className="pipelines-remote-pill"
        title={`${activeRemote.name} · ${activeRemote.instance}`}
      >
        <ProviderBadge provider={activeRemote.provider} />
        {unifiedRemotes.length > 1 ? (
          <select
            aria-label={t("pipelines.remote")}
            disabled={busy}
            value={`${activeRemote.provider}:${activeRemote.name}`}
            onChange={(event) => rememberUnifiedRemote(event.target.value)}
          >
            {unifiedRemotes.map((r) => (
              <option key={`${r.provider}:${r.name}`} value={`${r.provider}:${r.name}`}>
                {r.name} · {r.host} (
                {r.provider === "github" ? "GH" : r.provider === "forgejo" ? "FJ" : "GL"})
              </option>
            ))}
          </select>
        ) : (
          <span className="pipelines-remote-label">
            {activeRemote.name} · {hostDisplay}
          </span>
        )}
        {allRawRemotes.length > 0 && (
          <button
            type="button"
            className="icon-button pipelines-remote-gear"
            aria-expanded={mappingOpen}
            aria-label={t("pipelines.mapRemoteTitle")}
            title={t("pipelines.mapRemoteTitle")}
            onClick={() => setMappingOpen((open) => !open)}
          >
            <Icon name="settings" size={12} />
          </button>
        )}
      </div>
      {mappingOpen && <div className="pipelines-remote-drawer">{mappingForm}</div>}
    </>
  );

  const connectLoginCommand = (() => {
    if (connectProvider === "forgejo") return "";
    try {
      const url = new URL(normalizeInstance(connectUrl));
      if (connectProvider === "github") return `gh auth login --hostname '${url.hostname}' --web`;
      return `glab auth login --hostname '${url.hostname}' --web${url.port ? ` --api-host '${url.host}' --api-protocol https` : ""}`;
    } catch {
      return "";
    }
  })();

  function switchConnectProvider(next: PipelineProvider) {
    setConnectProviderTouched(true);
    setConnectProvider(next);
    setConnectError(null);
    if (activeRemote && activeRemote.provider === next) {
      setConnectUrl(activeRemote.instance.replace(/\/+$/, ""));
      setConnectUrlTouched(false);
    } else if (!activeRemote && primaryRawRemote?.host && !connectUrlTouched) {
      setConnectUrl(`https://${primaryRawRemote.host}`);
    } else if (!connectUrlTouched) {
      setConnectUrl(
        next === "github" ? "https://github.com" : next === "gitlab" ? "https://gitlab.com" : "",
      );
    }
  }

  async function quickConnect(silent = false) {
    if (connectBusy) return;
    if (silent && connectProvider === "forgejo") return;
    let normalized: string;
    try {
      normalized =
        connectProvider === "forgejo"
          ? normalizeForgejoInstance(connectUrl)
          : normalizeInstance(connectUrl);
    } catch {
      if (!silent) setConnectError(`${connectProvider}.error.invalid_instance`);
      return;
    }
    if (connectProvider === "forgejo" && !connectToken.trim()) {
      if (!silent) setConnectError("forgejo.error.invalid_token");
      return;
    }
    setConnectBusy(true);
    if (!silent) setConnectError(null);
    try {
      const remoteToBind =
        !activeRemote && primaryRawRemote
          ? primaryRawRemote.name
          : activeRemote && activeRemote.provider === connectProvider
            ? activeRemote.name
            : null;
      if (connectProvider === "github") {
        const user = await invoke<GitHubUser>("github_connection", { instance: normalized });
        updateGitHubPreferences((value) => {
          const prevRepo = value.repositories[repositoryPath];
          const shouldBind = Boolean(
            remoteToBind && (!activeRemote || activeRemote.instance !== normalized),
          );
          const nextRepo =
            shouldBind && remoteToBind
              ? {
                  remote: remoteToBind,
                  bindings: { ...prevRepo?.bindings, [remoteToBind]: normalized },
                }
              : prevRepo;
          return {
            ...value,
            connections: [
              ...value.connections.filter((c) => c.instance !== normalized),
              { instance: normalized, ...user },
            ],
            repositories: nextRepo
              ? { ...value.repositories, [repositoryPath]: nextRepo }
              : value.repositories,
          };
        });
      } else if (connectProvider === "forgejo") {
        const user = await invoke<ForgejoUser>("forgejo_connect", {
          instance: normalized,
          token: connectToken.trim(),
        });
        updateForgejoPreferences((value) => {
          const prevRepo = value.repositories[repositoryPath];
          const shouldBind = Boolean(
            remoteToBind && (!activeRemote || activeRemote.instance !== normalized),
          );
          const nextRepo =
            shouldBind && remoteToBind
              ? {
                  remote: remoteToBind,
                  bindings: { ...prevRepo?.bindings, [remoteToBind]: normalized },
                }
              : prevRepo;
          return {
            ...value,
            connections: [
              ...value.connections.filter((c) => c.instance !== normalized),
              { instance: normalized, ...user },
            ],
            repositories: nextRepo
              ? { ...value.repositories, [repositoryPath]: nextRepo }
              : value.repositories,
          };
        });
        if (mounted.current) setConnectToken("");
      } else {
        const user = await invoke<{ name: string; username: string }>("gitlab_connection", {
          instance: normalized,
        });
        updateGitLabPreferences((value) => {
          const prevRepo = value.repositories[repositoryPath];
          const shouldBind = Boolean(
            remoteToBind && (!activeRemote || activeRemote.instance !== normalized),
          );
          const nextRepo =
            shouldBind && remoteToBind
              ? {
                  remote: remoteToBind,
                  bindings: { ...prevRepo?.bindings, [remoteToBind]: normalized },
                }
              : prevRepo;
          return {
            ...value,
            connections: [
              ...value.connections.filter((c) => c.instance !== normalized),
              { instance: normalized, ...user },
            ],
            repositories: nextRepo
              ? { ...value.repositories, [repositoryPath]: nextRepo }
              : value.repositories,
          };
        });
      }
      if (remoteToBind) {
        setPickedRemote({ provider: connectProvider, remote: remoteToBind });
        saveSelection(repositoryPath, connectProvider, remoteToBind);
      }
    } catch (cause) {
      if (!mounted.current || silent) return;
      const code =
        connectProvider === "github"
          ? gitHubError(cause).code
          : connectProvider === "forgejo"
            ? forgejoError(cause).code
            : gitLabError(cause).code;
      setConnectError(`${connectProvider}.error.${code}`);
    } finally {
      if (mounted.current) setConnectBusy(false);
    }
  }

  // Silently re-check CLI auth once on first open for a recognized remote, and whenever the window regains focus.
  const onboardingVisible =
    visible && remotesLoaded && (!activeRemote || (!connected && !ghConnected && !fjConnected));
  useEffect(() => {
    if (!onboardingVisible || !focused || connectBusy) return;
    if (!activeRemote || connectProvider === "forgejo") return;
    const key = `${repositoryPath}|${connectProvider}|${connectUrl}`;
    if (autoCheckedKey.current === key) return;
    autoCheckedKey.current = key;
    void quickConnect(true);
  }, [
    onboardingVisible,
    focused,
    activeRemote?.instance,
    connectProvider,
    connectUrl,
    repositoryPath,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!onboardingVisible || connectProvider === "forgejo") return;
    const onFocus = () => {
      autoCheckedKey.current = "";
      void quickConnect(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [
    onboardingVisible,
    connectProvider,
    connectUrl,
    repositoryPath,
    activeRemote?.name,
    activeRemote?.instance,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  if (isGitHubActive && ghConnected && activeRemote && instance) {
    return (
      <GitHubPipelines
        repositoryPath={repositoryPath}
        remoteName={activeRemote.name}
        remoteProject={activeRemote.project}
        instance={instance}
        branch={branch}
        refs={refs}
        visible={visible}
        refreshRevision={refreshRevision}
        remoteFooter={remoteFooter}
        onClose={onClose}
      />
    );
  }

  if (isForgejoActive && fjConnected && activeRemote && instance) {
    return (
      <ForgejoPipelines
        repositoryPath={repositoryPath}
        remoteName={activeRemote.name}
        remoteProject={activeRemote.project}
        instance={instance}
        branch={branch}
        visible={visible}
        refreshRevision={refreshRevision}
        jumpTarget={
          jumpTarget?.provider === "forgejo"
            ? { id: jumpTarget.id, runId: jumpTarget.pipelineId, jobId: jumpTarget.jobId ?? null }
            : null
        }
        onJumpHandled={onJumpHandled}
        remoteFooter={remoteFooter}
        onClose={onClose}
      />
    );
  }

  return (
    <section className="gitlab-pipelines" aria-label={t("pipelines.title")} hidden={!visible}>
      <header className="pipelines-bar">
        <div className="pipelines-bar-left">
          <button
            type="button"
            className="pipelines-back"
            onClick={onClose}
            title={t("pipelines.returnToGraph")}
          >
            <Icon name="arrow-left" size={14} />
            {t("common.graph")}
            <kbd>Esc</kbd>
          </button>
          <span className="pipelines-divider" aria-hidden="true" />
          <div className="pipelines-breadcrumb">
            <h2>{t("pipelines.title")}</h2>
            {activeRemote && <ProviderBadge provider={activeRemote.provider} />}
            {(project?.key === targetKey
              ? project.value.path_with_namespace
              : activeRemote?.project) && (
              <>
                <span className="pipelines-slash" aria-hidden="true">
                  /
                </span>
                <span
                  className="pipelines-project"
                  title={
                    project?.key === targetKey
                      ? project.value.path_with_namespace
                      : (activeRemote?.project ?? "")
                  }
                >
                  {project?.key === targetKey
                    ? project.value.path_with_namespace
                    : (activeRemote?.project ?? "")}
                </span>
              </>
            )}
          </div>
        </div>
        <div className="pipelines-bar-actions">
          {(readBusy || list) && (
            <span
              className="pipelines-sync-pill"
              role="status"
              title={
                list && !readBusy
                  ? t("pipelines.updatedAt", {
                      time: list.updated.toLocaleTimeString(locale, {
                        hour: "2-digit",
                        minute: "2-digit",
                      }),
                    })
                  : undefined
              }
            >
              <span
                className={readBusy ? "pipelines-sync-dot is-busy" : "pipelines-sync-dot"}
                aria-hidden="true"
              />
              {readBusy
                ? t("common.refreshing")
                : list?.updated.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
          <div className="pipelines-bell-anchor" ref={bellRef}>
            <button
              type="button"
              className={`icon-button pipelines-bar-icon pipelines-bell-trigger${totalWatchCount > 0 || bellOpen ? " is-active" : ""}`}
              aria-expanded={bellOpen}
              aria-haspopup="dialog"
              aria-label={t("pipelines.notify.menuTitle")}
              title={
                totalWatchCount > 0
                  ? t("pipelines.notify.activeCountTitle", { count: totalWatchCount })
                  : t("pipelines.notify.menuTitle")
              }
              onClick={() => setBellOpen((open) => !open)}
            >
              <Icon name="bell" size={14} />
              {totalWatchCount > 0 && (
                <span className="pipelines-bell-badge" aria-hidden="true">
                  {totalWatchCount}
                </span>
              )}
            </button>
            {bellOpen && (
              <div
                className="pipelines-bell-popover"
                role="dialog"
                aria-label={t("pipelines.notify.menuTitle")}
              >
                <header className="pipelines-bell-head">
                  <span className="pipelines-bell-title">
                    <Icon name="bell" size={13} />
                    {t("pipelines.notify.menuTitle")}
                  </span>
                  <button
                    type="button"
                    className="icon-button pipelines-bell-close"
                    aria-label={t("common.close")}
                    onClick={() => setBellOpen(false)}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </header>
                <div className="pipelines-bell-section">
                  <span className="pipelines-bell-kicker">
                    {t("pipelines.notify.watchedHeading", { count: repoWatches.length })}
                  </span>
                  {repoWatches.length > 0 ? (
                    <div className="pipelines-watched-list">
                      {repoWatches.map((entry) => (
                        <div className="pipelines-watched-item" key={entry.key}>
                          <button
                            type="button"
                            className="pipelines-watched-jump"
                            onClick={() => focusWatched(entry)}
                          >
                            <Status status={entry.status} compact size={13} />
                            <span className="pipelines-watched-info">
                              <span className="pipelines-watched-name">
                                #{entry.iid ?? entry.pipelineId}
                                {entry.title ? ` · ${entry.title}` : ""}
                              </span>
                              <span className="pipelines-watched-meta">
                                {entry.ref} ·{" "}
                                {pipelineStatuses.includes(
                                  entry.status as (typeof pipelineStatuses)[number],
                                )
                                  ? t(pipelineStatusKey(entry.status))
                                  : entry.status}
                              </span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="icon-button pipelines-watched-remove"
                            aria-label={t("pipelines.notify.stopWatching")}
                            title={t("pipelines.notify.stopWatching")}
                            onClick={() => unwatchPipeline(entry.targetKey, entry.pipelineId)}
                          >
                            <Icon name="x" size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="pipelines-watched-empty">{t("pipelines.notify.noneWatched")}</p>
                  )}
                  {otherWatches.length > 0 && (
                    <>
                      <span className="pipelines-bell-kicker pipelines-bell-kicker-sub">
                        {t("pipelines.notify.otherReposHeading", { count: otherWatches.length })}
                      </span>
                      <div className="pipelines-watched-list">
                        {otherWatches.map((entry) => (
                          <div className="pipelines-watched-item" key={entry.key}>
                            <div className="pipelines-watched-static">
                              <Status status={entry.status} compact size={13} />
                              <span className="pipelines-watched-info">
                                <span className="pipelines-watched-name">
                                  {entry.projectLabel || entry.repositoryPath} · #
                                  {entry.iid ?? entry.pipelineId}
                                </span>
                                <span className="pipelines-watched-meta">{entry.ref}</span>
                              </span>
                            </div>
                            <button
                              type="button"
                              className="icon-button pipelines-watched-remove"
                              aria-label={t("pipelines.notify.stopWatching")}
                              title={t("pipelines.notify.stopWatching")}
                              onClick={() => unwatchPipeline(entry.targetKey, entry.pipelineId)}
                            >
                              <Icon name="x" size={11} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
                <div className="pipelines-bell-section">
                  <span className="pipelines-bell-kicker">{t("pipelines.notify.whenHeading")}</span>
                  <div
                    className="pipelines-bell-mode"
                    role="group"
                    aria-label={t("pipelines.notify.whenHeading")}
                  >
                    <button
                      type="button"
                      aria-pressed={notifyPrefs.mode === "both"}
                      onClick={() => saveNotifyPrefs({ mode: "both" })}
                    >
                      {t("pipelines.notify.modeBoth")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={notifyPrefs.mode === "failed"}
                      onClick={() => saveNotifyPrefs({ mode: "failed" })}
                    >
                      {t("pipelines.notify.modeFailed")}
                    </button>
                  </div>
                  <label className="pipelines-bell-toggle">
                    <span className="pipelines-bell-toggle-text">
                      <strong>{t("pipelines.notify.osTitle")}</strong>
                      <small>{t("pipelines.notify.osHint")}</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={notifyPrefs.os}
                      onChange={(event) => saveNotifyPrefs({ os: event.target.checked })}
                    />
                  </label>
                  <label className="pipelines-bell-toggle">
                    <span className="pipelines-bell-toggle-text">
                      <strong>{t("pipelines.notify.autoWatchTitle")}</strong>
                      <small>{t("pipelines.notify.autoWatchHint")}</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={notifyPrefs.autoWatch}
                      onChange={(event) => saveNotifyPrefs({ autoWatch: event.target.checked })}
                    />
                  </label>
                </div>
                <footer className="pipelines-bell-foot">
                  <Icon name="info" size={12} />
                  <span>{t("pipelines.notify.backgroundHint")}</span>
                </footer>
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-button pipelines-bar-icon"
            disabled={busy || !connected || rateLimited}
            onClick={refreshNow}
            aria-label={t("common.refresh")}
            title={t("common.refresh")}
          >
            <Icon name="refresh-cw" size={14} />
          </button>
          <button
            type="button"
            className="primary pipelines-new-btn"
            disabled={busy || !connected || !remote || uncertain || rateLimited}
            title={uncertain ? t("pipelines.refreshBeforeStarting") : undefined}
            onClick={() => {
              setActionError(null);
              setNewPipeline(true);
            }}
          >
            <Icon name="plus" size={13} />
            {t(isGitHubActive ? "github.runWorkflow" : "pipelines.new")}
          </button>
        </div>
      </header>
      {discoveryError && (
        <p className="gitlab-error" role="alert">
          {t(`gitlab.error.${discoveryError.code}`)}
        </p>
      )}
      {displayedError && (
        <div className="gitlab-error" role="alert">
          {t(`gitlab.error.${displayedError.code}`)}
          {displayedError.retryAfter
            ? ` ${t("pipelines.retryInSeconds", { seconds: displayedError.retryAfter })}`
            : ""}
          {displayedError.reason && <pre>{displayedError.reason}</pre>}
          <button
            type="button"
            className="icon-button"
            aria-label={t("common.dismissError")}
            onClick={() => {
              setError(null);
              setActionError(null);
            }}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {uncertain && (
        <p className="gitlab-error" role="alert">
          {t("pipelines.startUncertain")}
        </p>
      )}
      {!remotesLoaded && !discoveryError && (
        <Skeleton rows={4} label={t("pipelines.readingRemotes")} />
      )}
      {remotesLoaded && (!activeRemote || (!connected && !ghConnected && !fjConnected)) && (
        <div className="pipelines-empty-stage">
          <form
            className="pipelines-connect-card"
            onSubmit={(event) => {
              event.preventDefault();
              void quickConnect();
            }}
          >
            <div className="pipelines-connect-head">
              <span className="dialog-glyph">
                <Icon name="workflow" size={16} />
              </span>
              <div>
                <h3>{t("pipelines.connectProviderTitle")}</h3>
                {activeRemote ? (
                  <p className="pipelines-connect-meta">
                    <code>{activeRemote.name}</code>
                    <span>·</span>
                    <code>
                      {activeRemote.host}/{activeRemote.project}
                    </code>
                  </p>
                ) : primaryRawRemote ? (
                  <p className="pipelines-connect-meta">
                    <code>{primaryRawRemote.name}</code>
                    <span>·</span>
                    <code>
                      {primaryRawRemote.host}/{primaryRawRemote.project}
                    </code>
                  </p>
                ) : (
                  <p>{t("pipelines.connectProviderHint")}</p>
                )}
              </div>
            </div>
            <div
              className="dialog-segments pipelines-connect-segments"
              role="group"
              aria-label={t("settings.pipelines.provider")}
            >
              <button
                type="button"
                aria-pressed={connectProvider === "github"}
                disabled={connectBusy}
                onClick={() => switchConnectProvider("github")}
              >
                <span>GitHub</span>
                {detectedProvider === "github" && (
                  <span className="pipelines-detected-pill">{t("pipelines.detected")}</span>
                )}
              </button>
              <button
                type="button"
                aria-pressed={connectProvider === "gitlab"}
                disabled={connectBusy}
                onClick={() => switchConnectProvider("gitlab")}
              >
                <span>GitLab</span>
                {detectedProvider === "gitlab" && (
                  <span className="pipelines-detected-pill">{t("pipelines.detected")}</span>
                )}
              </button>
              <button
                type="button"
                aria-pressed={connectProvider === "forgejo"}
                disabled={connectBusy}
                onClick={() => switchConnectProvider("forgejo")}
              >
                <span>Forgejo / Gitea</span>
                {detectedProvider === "forgejo" && (
                  <span className="pipelines-detected-pill">{t("pipelines.detected")}</span>
                )}
              </button>
            </div>
            <label className="pipelines-connect-field">
              <span>
                {t(
                  connectProvider === "github"
                    ? "githubSettings.instanceUrl"
                    : connectProvider === "forgejo"
                      ? "forgejoSettings.instanceUrl"
                      : "gitlabSettings.instanceUrl",
                )}
              </span>
              <input
                type="url"
                required
                disabled={connectBusy}
                value={connectUrl}
                placeholder={
                  connectProvider === "github"
                    ? "https://github.com"
                    : connectProvider === "forgejo"
                      ? "https://forgejo.example.com"
                      : "https://gitlab.com"
                }
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setConnectUrlTouched(true);
                  setConnectUrl(event.target.value);
                  setConnectError(null);
                }}
              />
              <small>
                {t(
                  connectProvider === "github"
                    ? "pipelines.enterpriseHintGithub"
                    : connectProvider === "forgejo"
                      ? "forgejoSettings.instanceHint"
                      : "pipelines.enterpriseHintGitlab",
                )}
              </small>
            </label>
            {connectProvider === "forgejo" ? (
              <label className="pipelines-connect-field">
                <span>{t("forgejoSettings.tokenLabel")}</span>
                <input
                  type="password"
                  required
                  disabled={connectBusy}
                  value={connectToken}
                  placeholder={t("forgejoSettings.tokenPlaceholder")}
                  autoComplete="new-password"
                  spellCheck={false}
                  onChange={(event) => {
                    setConnectToken(event.target.value);
                    setConnectError(null);
                  }}
                />
                <small>{t("forgejoSettings.tokenHint")}</small>
              </label>
            ) : (
              <>
                <p className="pipelines-connect-hint">
                  {t(
                    connectProvider === "github"
                      ? "pipelines.connectHintGithub"
                      : "pipelines.connectHintGitlab",
                  )}
                </p>
                {connectLoginCommand && (
                  <div className="gitlab-login-command">
                    <code>{connectLoginCommand}</code>
                    <CopyButton
                      value={connectLoginCommand}
                      label={t(
                        connectProvider === "github"
                          ? "githubSettings.copyLoginCommand"
                          : "gitlabSettings.copyLoginCommand",
                      )}
                    />
                  </div>
                )}
              </>
            )}
            {connectError && (
              <p className="gitlab-error pipelines-connect-error" role="alert">
                {t(connectError)}
              </p>
            )}
            <div className="pipelines-connect-actions">
              <button type="submit" className="primary" disabled={connectBusy}>
                {t(
                  connectBusy
                    ? connectProvider === "github"
                      ? "githubSettings.connecting"
                      : connectProvider === "forgejo"
                        ? "forgejoSettings.connecting"
                        : "gitlabSettings.connecting"
                    : connectProvider === "github"
                      ? "githubSettings.verifyAndConnect"
                      : connectProvider === "forgejo"
                        ? "forgejoSettings.verifyAndConnect"
                        : "gitlabSettings.verifyAndConnect",
                )}
              </button>
              <button
                type="button"
                disabled={connectBusy}
                onClick={() => openSettingsFor(connectProvider)}
              >
                {t("settings.pipelines.manage")}
              </button>
            </div>
            {unifiedRemotes.length > 1 && (
              <label className="pipelines-connect-switch">
                <span>{t("pipelines.remote")}</span>
                <select
                  aria-label={t("pipelines.remote")}
                  value={activeRemote ? `${activeRemote.provider}:${activeRemote.name}` : ""}
                  onChange={(event) => {
                    setConnectError(null);
                    setConnectProviderTouched(false);
                    setConnectUrlTouched(false);
                    rememberUnifiedRemote(event.target.value);
                  }}
                >
                  {!activeRemote && (
                    <option value="" disabled>
                      {t("pipelines.chooseRemote")}
                    </option>
                  )}
                  {unifiedRemotes.map((r) => (
                    <option key={`${r.provider}:${r.name}`} value={`${r.provider}:${r.name}`}>
                      {r.name} · {r.host}/{r.project} (
                      {r.provider === "github"
                        ? "GitHub"
                        : r.provider === "forgejo"
                          ? "Forgejo"
                          : "GitLab"}
                      )
                    </option>
                  ))}
                </select>
              </label>
            )}
            {mappingDetails}
          </form>
        </div>
      )}
      {remote && connected && (
        <div
          className="pipelines-body"
          aria-busy={readBusy}
          style={{ "--pipeline-list-size": `${listSize}%` } as CSSProperties}
        >
          <nav className="pipelines-list" aria-label={t("pipelines.list")}>
            <div className="pipelines-sidebar-controls">
              <div
                className="pipelines-filter"
                role="group"
                aria-label={t("pipelines.filter.label")}
              >
                {filters.map(([value, label]) => (
                  <button
                    type="button"
                    key={value}
                    aria-pressed={filter === value}
                    disabled={writeBusy || (value === "branch" && !branch)}
                    title={
                      value === "branch"
                        ? branch
                          ? `${t("pipelines.filter.currentBranch")} (${branch})`
                          : t("pipelines.filter.currentBranch")
                        : t(label)
                    }
                    onClick={() => choose(value)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
              <label className="pipelines-search">
                <Icon name="search" size={12} />
                <input
                  type="text"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t("pipelines.searchPlaceholder")}
                  aria-label={t("pipelines.searchPlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                />
                {search && (
                  <button
                    type="button"
                    className="icon-button pipelines-search-clear"
                    onClick={() => setSearch("")}
                    aria-label={t("pipelines.searchClear")}
                    title={t("pipelines.searchClear")}
                  >
                    <Icon name="x" size={11} />
                  </button>
                )}
              </label>
            </div>
            <div className="pipelines-rows" ref={rows}>
              {!list && readBusy && <Skeleton rows={6} label={t("pipelines.loading")} />}
              {visibleItems.map((item) => {
                const cachedDetail =
                  detail?.pipeline.id === item.id
                    ? detail
                    : finishedDetails.current.get(`${targetKey}|${item.id}`);
                const rowJobs = cachedDetail
                  ? [...cachedDetail.jobs, ...cachedDetail.triggers]
                      .sort((a, b) => a.id - b.id)
                      .slice(0, 12)
                  : null;
                const canWatch = activeStatus(item.status);
                const watched = canWatch && !!targetKey && isPipelineWatched(targetKey, item.id);
                return (
                  <div
                    className={`pipeline-row-wrap${canWatch ? " has-bell" : ""}${watched ? " is-watched" : ""}`}
                    key={item.id}
                  >
                    <button
                      type="button"
                      className="pipeline-row"
                      aria-pressed={selected === item.id}
                      disabled={writeBusy}
                      onClick={() => {
                        setChosen(item.id);
                        setLogSelection(null);
                      }}
                    >
                      <span className="pipeline-row-status">
                        <Status status={item.status} compact size={14} />
                      </span>
                      <span className="pipeline-row-text">
                        {item.title ? (
                          <span className="pipeline-row-title" title={item.title}>
                            {item.title}
                          </span>
                        ) : (
                          <span className="pipeline-row-ref">{item.ref}</span>
                        )}
                        <small>
                          <span className="pipeline-row-meta">
                            {item.title && <code className="pipeline-ref-tag">{item.ref}</code>}
                            <span className="pipeline-row-id">
                              #{item.iid ?? item.id} · {item.sha.slice(0, 7)}
                            </span>
                          </span>
                          <time
                            dateTime={item.created_at}
                            title={new Date(item.created_at).toLocaleString(locale)}
                          >
                            {formatRelativeTime(Date.parse(item.created_at), locale)}
                          </time>
                        </small>
                        {rowJobs && rowJobs.length > 0 && (
                          <span className="pipeline-row-pips" aria-hidden="true">
                            {rowJobs.map((j) => (
                              <span
                                key={j.id}
                                className="pipeline-row-pip"
                                data-status={j.downstream_pipeline?.status ?? j.status}
                              />
                            ))}
                          </span>
                        )}
                      </span>
                    </button>
                    {canWatch && (
                      <button
                        type="button"
                        className={`icon-button pipeline-row-bell${watched ? " is-watched" : ""}`}
                        aria-pressed={watched}
                        aria-label={t(
                          watched
                            ? "pipelines.notify.stopWatching"
                            : "pipelines.notify.watchPipeline",
                        )}
                        title={t(
                          watched
                            ? "pipelines.notify.stopWatching"
                            : "pipelines.notify.watchPipeline",
                        )}
                        onClick={() => toggleWatch(item)}
                      >
                        <Icon name="bell" size={12} />
                      </button>
                    )}
                  </div>
                );
              })}
              {list && !list.page.items.length && (
                <div className="pipelines-empty">
                  <p>
                    {filter === "branch" && branch
                      ? t("pipelines.noneOnBranch", { branch })
                      : t("pipelines.noneForFilters")}
                  </p>
                  {filter !== "all" && (
                    <button type="button" onClick={() => choose("all")}>
                      {t("common.showAll")}
                    </button>
                  )}
                </div>
              )}
              {list && list.page.items.length > 0 && !visibleItems.length && (
                <div className="pipelines-empty">
                  <p>{t("common.noResultsFor", { query: search })}</p>
                  <button type="button" onClick={() => setSearch("")}>
                    {t("pipelines.searchClear")}
                  </button>
                </div>
              )}
            </div>
            <footer className="pipelines-footer">
              {(pageNumber > 1 || list?.page.nextPage) && (
                <div className="pipelines-pagination">
                  <button
                    type="button"
                    disabled={busy || pageNumber <= 1}
                    onClick={() => {
                      setPageNumber((v) => v - 1);
                      setChosen(null);
                      setLogSelection(null);
                    }}
                  >
                    {t("common.previous")}
                  </button>
                  <span>{t("pipelines.page", { number: pageNumber })}</span>
                  <button
                    type="button"
                    disabled={busy || !list?.page.nextPage}
                    onClick={() => {
                      setPageNumber(list!.page.nextPage!);
                      setChosen(null);
                      setLogSelection(null);
                    }}
                  >
                    {t("common.next")}
                  </button>
                </div>
              )}
              {remoteFooter}
            </footer>
          </nav>
          <ResizeHandle
            className="pipelines-resizer"
            label={t("layout.pipelineListWidth")}
            orientation="vertical"
            value={listSize}
            min={15}
            max={50}
            onChange={setListSize}
          />
          <div className="pipeline-detail" aria-label={t("pipelines.details")}>
            {!selected && list && (
              <div className="pipelines-empty">
                <Icon name="workflow" size={24} />
                <p>{t("pipelines.selectPipeline")}</p>
              </div>
            )}
            {selected && !pipeline && readBusy && (
              <Skeleton rows={5} label={t("pipelines.loadingDetails")} />
            )}
            {pipeline && (
              <>
                <header className="pipeline-summary">
                  <div className="pipeline-summary-top">
                    <div className="pipeline-summary-heading">
                      <div className="pipeline-summary-kicker">
                        <span className="pipeline-summary-num">
                          {t("pipelines.number", { id: pipeline.iid ?? pipeline.id })}
                        </span>
                        <Status status={pipeline.status} />
                      </div>
                      <h3 className="pipeline-summary-title" title={pipelineTitle ?? pipeline.ref}>
                        {pipelineTitle ?? pipeline.ref}
                      </h3>
                    </div>
                    <div className="pipeline-actions">
                      {activeStatus(pipeline.status) && (
                        <button
                          type="button"
                          className={`pipeline-action-btn pipeline-watch-btn${selectedWatched ? " is-watched" : ""}`}
                          aria-pressed={selectedWatched}
                          title={t(
                            selectedWatched
                              ? "pipelines.notify.stopWatching"
                              : "pipelines.notify.watchPipeline",
                          )}
                          onClick={() => toggleWatch(pipeline, pipelineTitle)}
                        >
                          <Icon name="bell" size={12} />
                          <span>
                            {t(
                              selectedWatched
                                ? "pipelines.notify.watching"
                                : "pipelines.notify.watch",
                            )}
                          </span>
                          {selectedWatched && (
                            <span className="pipeline-watch-dot" aria-hidden="true" />
                          )}
                        </button>
                      )}
                      {canCancelPipeline(pipeline.status) && (
                        <button
                          type="button"
                          className="pipeline-action-btn is-danger"
                          disabled={busy || rateLimited}
                          onClick={() => setCancel(pipeline)}
                        >
                          <Icon name="x" size={12} />
                          {t("pipelines.cancel")}
                        </button>
                      )}
                      {canRetryPipeline(pipeline.status) && (
                        <button
                          type="button"
                          className="pipeline-action-btn"
                          disabled={busy || rateLimited}
                          onClick={() => void act("retry", pipeline.id)}
                        >
                          <Icon name="refresh-cw" size={12} />
                          {t("pipelines.retryFailedJobs")}
                        </button>
                      )}
                      <GitLabLink
                        instance={instance!}
                        url={pipeline.web_url}
                        className="pipeline-action-btn"
                      >
                        {t("pipelines.openInGitlab")}
                      </GitLabLink>
                    </div>
                  </div>
                  <div className="pipeline-meta-chips">
                    <span className="pipeline-meta-chip">
                      <Icon name="git-branch" size={11} />
                      <code>{pipeline.ref}</code>
                    </span>
                    <span className="pipeline-meta-chip">
                      <code>{pipeline.sha.slice(0, 8)}</code>
                    </span>
                    {pipeline.user && (
                      <span className="pipeline-meta-text">{pipeline.user.name}</span>
                    )}
                    {pipeline.source && (
                      <span className="pipeline-meta-text">· {pipeline.source}</span>
                    )}
                    <span className="pipeline-meta-text">
                      ·{" "}
                      <time
                        dateTime={pipeline.created_at}
                        title={new Date(pipeline.created_at).toLocaleString(locale)}
                      >
                        {formatRelativeTime(Date.parse(pipeline.created_at), locale)}
                      </time>
                    </span>
                  </div>
                  {detail && totalJobs > 0 && (
                    <div className="pipeline-progress">
                      <div className="pipeline-progress-track" aria-hidden="true">
                        {successCount > 0 && (
                          <span
                            className="pipeline-progress-seg"
                            data-status="success"
                            style={{ width: `${(successCount / totalJobs) * 100}%` }}
                          />
                        )}
                        {failedCount > 0 && (
                          <span
                            className="pipeline-progress-seg"
                            data-status="failed"
                            style={{ width: `${(failedCount / totalJobs) * 100}%` }}
                          />
                        )}
                        {runningCount > 0 && (
                          <span
                            className="pipeline-progress-seg"
                            data-status="running"
                            style={{ width: `${(runningCount / totalJobs) * 100}%` }}
                          />
                        )}
                        {pendingCount > 0 && (
                          <span
                            className="pipeline-progress-seg"
                            data-status="pending"
                            style={{ width: `${(pendingCount / totalJobs) * 100}%` }}
                          />
                        )}
                        {otherCount > 0 && (
                          <span
                            className="pipeline-progress-seg"
                            data-status="skipped"
                            style={{ width: `${(otherCount / totalJobs) * 100}%` }}
                          />
                        )}
                      </div>
                      <span className="pipeline-progress-label">
                        {progressText}
                        {pipeline.duration != null
                          ? ` · ${formatPipelineDuration(pipeline.duration)}`
                          : ""}
                      </span>
                    </div>
                  )}
                </header>
                {!detail ? (
                  <Skeleton rows={3} label={t("pipelines.loadingDetails")} />
                ) : (
                  <>
                    <section
                      className="pipeline-dag-section"
                      aria-label={t("pipelines.stagesAndJobs")}
                    >
                      {stageEntries.length > 0 ? (
                        <>
                          <div className="pipeline-dag-header">
                            <span className="pipeline-dag-label">
                              {t("pipelines.stageFlow", { count: stageEntries.length })}
                            </span>
                            <span className="pipeline-dag-hint">
                              {t(logJob ? "pipelines.closeJobHint" : "pipelines.selectJob")}
                            </span>
                          </div>
                          <PipelineStagesDag
                            stages={stageEntries}
                            instance={instance!}
                            logJobId={logJob?.id ?? null}
                            disabled={busy || rateLimited}
                            onSelectJob={(job) =>
                              setLogSelection(
                                logJob?.id === job.id
                                  ? null
                                  : { target: targetKey, pipeline: pipeline.id, job },
                              )
                            }
                            onJobAction={(action, job) =>
                              action === "play" ? setPlay(job) : void actOnJob(action, job)
                            }
                          />
                        </>
                      ) : (
                        <p className="pipelines-empty">{t("pipelines.noJobs")}</p>
                      )}
                    </section>
                    {logJob ? (
                      <GitLabJobLog
                        key={logJob.id}
                        name={logJob.name}
                        stage={currentLogJob?.stage ?? logJob.stage}
                        live={activeStatus(currentLogJob?.status ?? logJob.status)}
                        status={
                          <Status
                            status={currentLogJob?.status ?? logJob.status}
                            compact
                            size={13}
                          />
                        }
                        jobLink={
                          <GitLabLink instance={instance!} url={logJob.web_url}>
                            {t("pipelines.openJobInGitlab")}
                          </GitLabLink>
                        }
                        log={log?.value ?? null}
                        error={log?.error ?? null}
                        busy={busy}
                        onRefresh={refreshNow}
                        onClose={() => setLogSelection(null)}
                      />
                    ) : (
                      stageEntries.length > 0 && (
                        <div className="pipeline-log-empty">
                          <div className="pipeline-log-empty-icon">
                            <Icon name="terminal" size={16} />
                          </div>
                          <h4>{t("pipelines.noLogOpen")}</h4>
                          <p>{t("pipelines.selectJob")}</p>
                          {focusJob && (
                            <button
                              type="button"
                              className="pipeline-action-btn"
                              onClick={() =>
                                setLogSelection({
                                  target: targetKey,
                                  pipeline: pipeline.id,
                                  job: focusJob,
                                })
                              }
                            >
                              {t("pipelines.openJobLog", { name: focusJob.name })}
                            </button>
                          )}
                        </div>
                      )
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {newPipeline && remote && (
        <NewPipeline
          repositoryPath={repositoryPath}
          remote={remote.name}
          refs={pipelineRefs(refs, remote.name)}
          branch={branch}
          busy={busy}
          error={actionError}
          projectUrl={project?.key === targetKey ? project.value.web_url : null}
          instance={instance!}
          onClose={() => setNewPipeline(false)}
          onRun={(ref, variables) => void act("create", null, ref, variables)}
        />
      )}
      {play && (
        <ConfirmDialog
          title={t("pipelines.job.playConfirmTitle")}
          description={t("pipelines.job.playConfirm", { name: play.name, stage: play.stage })}
          confirm={t("pipelines.job.playConfirmAction")}
          busy={busy}
          onClose={() => setPlay(null)}
          onConfirm={() => void actOnJob("play", play)}
        />
      )}
      {cancel && (
        <ConfirmDialog
          title={t("pipelines.cancel")}
          description={t("pipelines.cancelConfirm", {
            id: cancel.iid ?? cancel.id,
            ref: cancel.ref,
          })}
          confirm={t("pipelines.cancel")}
          busy={busy}
          onClose={() => setCancel(null)}
          onConfirm={() => void act("cancel", cancel.id)}
        />
      )}
    </section>
  );
}

const jobActionIcons: Record<JobAction, string> = {
  play: "play",
  cancel: "square",
  retry: "refresh-cw",
};
function JobRow({
  job,
  selected,
  disabled,
  onSelect,
  onAction,
}: {
  job: PipelineJob;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  onAction: (action: JobAction) => void;
}) {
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
