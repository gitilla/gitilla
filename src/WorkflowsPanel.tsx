import { useCallback, useEffect, useId, useMemo, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { formatRelativeTime } from "./relativeTime";
import { branchColorIndex } from "./graph";
import type { GitRef } from "./HistoryGraph";
import {
  buildWorkflowTemplate,
  createEmptyStep,
  moveStep,
  validateWorkflowDraft,
  workflowChainNodes,
  type MergeStrategy,
  type PreflightReport,
  type WorkflowDefinition,
  type WorkflowRunSnapshot,
  type WorkflowScope,
  type WorkflowStep,
  type WorkflowStepType,
  type WorkflowTemplateKey,
} from "./workflows";
import "./Workflows.css";

type PanelMode = "list" | "builder" | "runner";

export default function WorkflowsPanel({
  repositoryPath,
  repositoryName,
  branch,
  refs,
  visible,
  launchWorkflowId,
  onLaunchHandled,
  onRefresh,
  onOpenConflicts,
  onWorkflowsChange,
  onRunStateChange,
  onClose,
}: {
  repositoryPath: string;
  repositoryName: string;
  branch: string | null;
  refs: GitRef[];
  visible: boolean;
  launchWorkflowId: string | null;
  onLaunchHandled?: () => void;
  onRefresh: () => void;
  onOpenConflicts: () => void;
  onWorkflowsChange?: (workflows: WorkflowDefinition[]) => void;
  onRunStateChange?: (snapshot: WorkflowRunSnapshot | null) => void;
  onClose: () => void;
}) {
  const { t, locale, message } = useI18n();
  const branchListId = useId();

  const [mode, setMode] = useState<PanelMode>("list");
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [loading, setLoading] = useState(false);

  // Builder state
  const [draft, setDraft] = useState<WorkflowDefinition | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Pre-flight & Runner state
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState("");
  const [commandsApproved, setCommandsApproved] = useState(false);
  const [runSnapshot, setRunSnapshot] = useState<WorkflowRunSnapshot | null>(null);
  const [runBusy, setRunBusy] = useState(false);

  const branchNames = useMemo(() => {
    const names = new Set<string>();
    for (const ref of refs) {
      if (ref.kind === "local") names.add(ref.name);
      else if (ref.kind === "remote" && !ref.name.endsWith("/HEAD")) {
        const idx = ref.name.indexOf("/");
        if (idx > 0) names.add(ref.name.slice(idx + 1));
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [refs]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [list, active] = await Promise.all([
        invoke<WorkflowDefinition[]>("workflows_list", { path: repositoryPath }),
        invoke<WorkflowRunSnapshot | null>("workflows_active_run", { path: repositoryPath }),
      ]);
      setWorkflows(list);
      onWorkflowsChange?.(list);
      setRunSnapshot(active);
      onRunStateChange?.(active);
    } catch (err) {
      showToast({ error: true, text: String(err) });
    } finally {
      setLoading(false);
    }
  }, [repositoryPath, onWorkflowsChange, onRunStateChange]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (visible) void loadAll();
  }, [visible, loadAll]);

  // Listen to live step progress events from Rust
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void listen<WorkflowRunSnapshot>("workflow:progress", (event) => {
      const snap = event.payload;
      if (!snap || snap.repoPath !== repositoryPath) return;
      setRunSnapshot(snap);
      onRunStateChange?.(snap);
      if (
        snap.status === "completed" ||
        snap.status === "aborted" ||
        snap.status === "pausedConflict"
      ) {
        onRefresh();
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [repositoryPath, onRefresh, onRunStateChange]);

  // Escape closes back one level (runner/builder -> list -> close panel)
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (mode !== "list") {
        setMode("list");
      } else {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, mode, onClose]);

  const openPreflight = useCallback(
    async (workflowId: string, overrideTag?: string) => {
      setSelectedWorkflowId(workflowId);
      setMode("runner");
      setPreflight(null);
      setPreflightError(null);
      setPreflightLoading(true);
      setCommandsApproved(false);
      // Clear any previous finished run so we enter pre-flight cleanly
      if (
        runSnapshot &&
        (runSnapshot.status === "completed" ||
          runSnapshot.status === "aborted" ||
          runSnapshot.status === "failed")
      ) {
        await invoke("workflows_clear_run", { path: repositoryPath }).catch(() => {});
        setRunSnapshot(null);
        onRunStateChange?.(null);
      }
      try {
        const report = await invoke<PreflightReport>("workflows_preflight", {
          path: repositoryPath,
          workflowId,
          tagOverride: overrideTag ?? null,
        });
        setPreflight(report);
        setTagInput(report.defaultTag);
      } catch (err) {
        setPreflightError(String(err));
      } finally {
        setPreflightLoading(false);
      }
    },
    [repositoryPath, runSnapshot, onRunStateChange],
  );

  // Triggered from Command Palette or Header Quick-Run
  useEffect(() => {
    if (!visible || !launchWorkflowId) return;
    void openPreflight(launchWorkflowId);
    onLaunchHandled?.();
  }, [visible, launchWorkflowId, openPreflight, onLaunchHandled]);

  function openNewWorkflow(template?: WorkflowTemplateKey) {
    const next = template
      ? buildWorkflowTemplate(template, template === "quick-tag" ? "global" : "repo")
      : {
          id: `wf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: "",
          description: null,
          scope: "repo" as WorkflowScope,
          repoPath: null,
          favorite: false,
          steps: [createEmptyStep("promote", branch)],
          guardrails: { autoStash: true, restoreBranch: true },
        };
    setDraft(next);
    setDraftError(null);
    setMode("builder");
  }

  function openEditWorkflow(wf: WorkflowDefinition) {
    setDraft(JSON.parse(JSON.stringify(wf)) as WorkflowDefinition);
    setDraftError(null);
    setMode("builder");
  }

  async function saveDraft(andRun = false) {
    if (!draft) return;
    const issue = validateWorkflowDraft(draft);
    if (issue) {
      setDraftError(t(`workflows.validation.${issue}`));
      return;
    }
    setSaving(true);
    setDraftError(null);
    try {
      const saved = await invoke<WorkflowDefinition>("workflows_save", {
        path: repositoryPath,
        workflow: draft,
      });
      await loadAll();
      showToast({ text: t("workflows.saved", { name: saved.name }) });
      if (andRun) {
        await openPreflight(saved.id);
      } else {
        setMode("list");
      }
    } catch (err) {
      setDraftError(String(err));
    } finally {
      setSaving(false);
    }
  }

  async function toggleFavorite(wf: WorkflowDefinition) {
    try {
      await invoke<WorkflowDefinition>("workflows_save", {
        path: repositoryPath,
        workflow: { ...wf, favorite: !wf.favorite },
      });
      await loadAll();
    } catch (err) {
      showToast({ error: true, text: String(err) });
    }
  }

  async function removeWorkflow(wf: WorkflowDefinition) {
    try {
      await invoke("workflows_delete", { path: repositoryPath, workflowId: wf.id });
      await loadAll();
      showToast({ text: t("workflows.deleted", { name: wf.name }) });
    } catch (err) {
      showToast({ error: true, text: String(err) });
    }
  }

  async function startExecution() {
    if (!selectedWorkflowId) return;
    setRunBusy(true);
    try {
      const snap = await invoke<WorkflowRunSnapshot>("workflows_run", {
        path: repositoryPath,
        workflowId: selectedWorkflowId,
        tagOverride: preflight?.needsTagInput ? tagInput.trim() || null : null,
        trustCommands: commandsApproved,
      });
      setRunSnapshot(snap);
      onRunStateChange?.(snap);
      await loadAll();
      onRefresh();
    } catch (err) {
      showToast({ error: true, text: String(err) });
    } finally {
      setRunBusy(false);
    }
  }

  async function resumePaused() {
    setRunBusy(true);
    try {
      const snap = await invoke<WorkflowRunSnapshot>("workflows_resume", {
        path: repositoryPath,
      });
      setRunSnapshot(snap);
      onRunStateChange?.(snap);
      await loadAll();
      onRefresh();
    } catch (err) {
      showToast({ error: true, text: String(err) });
    } finally {
      setRunBusy(false);
    }
  }

  async function retryFailed() {
    setRunBusy(true);
    try {
      const snap = await invoke<WorkflowRunSnapshot>("workflows_retry_step", {
        path: repositoryPath,
      });
      setRunSnapshot(snap);
      onRunStateChange?.(snap);
      await loadAll();
      onRefresh();
    } catch (err) {
      showToast({ error: true, text: String(err) });
    } finally {
      setRunBusy(false);
    }
  }

  async function abortActive() {
    setRunBusy(true);
    try {
      const snap = await invoke<WorkflowRunSnapshot>("workflows_abort", {
        path: repositoryPath,
      });
      setRunSnapshot(snap);
      onRunStateChange?.(snap);
      await loadAll();
      onRefresh();
    } catch (err) {
      showToast({ error: true, text: String(err) });
    } finally {
      setRunBusy(false);
    }
  }

  function updateStep(index: number, next: WorkflowStep) {
    if (!draft) return;
    const steps = [...draft.steps];
    steps[index] = next;
    setDraft({ ...draft, steps });
  }

  function addStep(type: WorkflowStepType) {
    if (!draft) return;
    setDraft({ ...draft, steps: [...draft.steps, createEmptyStep(type, branch)] });
  }

  function removeStep(index: number) {
    if (!draft) return;
    setDraft({ ...draft, steps: draft.steps.filter((_, i) => i !== index) });
  }

  const showingLiveRun =
    mode === "runner" &&
    runSnapshot !== null &&
    (selectedWorkflowId === null || runSnapshot.workflowId === selectedWorkflowId);

  const canLaunch =
    !preflightLoading &&
    !preflightError &&
    !runBusy &&
    preflight !== null &&
    (preflight.untrustedCommands.length === 0 || commandsApproved);

  return (
    <section className="workflows-view" hidden={!visible} aria-label={t("workflows.title")}>
      <datalist id={branchListId}>
        {branchNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>

      {/* Top Bar */}
      <header className="workflows-bar">
        <div className="workflows-bar-left">
          <button
            type="button"
            className="workflows-back"
            onClick={() => (mode === "list" ? onClose() : setMode("list"))}
          >
            <Icon name="arrow-left" size={14} />
            <span>{mode === "list" ? t("common.back") : t("workflows.title")}</span>
            <kbd>Esc</kbd>
          </button>
          <span className="workflows-divider" aria-hidden="true" />
          <div className="workflows-breadcrumb">
            <h2>
              <Icon name="zap" size={15} />
              <span>
                {mode === "builder"
                  ? t("workflows.editorTitle")
                  : mode === "runner"
                    ? (preflight?.workflowName ?? runSnapshot?.workflowName ?? t("workflows.title"))
                    : t("workflows.title")}
              </span>
            </h2>
            <span className="pipelines-slash">/</span>
            <span className="pipelines-project">{repositoryName}</span>
            {branch && (
              <span className="workflows-branch-chip">
                <Icon name="git-branch" size={11} />
                {branch}
              </span>
            )}
          </div>
        </div>

        <div className="workflows-bar-actions">
          {mode === "list" && (
            <button
              type="button"
              className="workflows-btn primary"
              onClick={() => openNewWorkflow()}
            >
              <Icon name="plus" size={13} />
              <span>{t("workflows.new")}</span>
            </button>
          )}
          {mode === "builder" && (
            <>
              <button type="button" className="workflows-btn" onClick={() => setMode("list")}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="workflows-btn"
                disabled={saving}
                onClick={() => void saveDraft(false)}
              >
                {t("common.save")}
              </button>
              <button
                type="button"
                className="workflows-btn primary"
                disabled={saving}
                onClick={() => void saveDraft(true)}
              >
                <Icon name="play" size={12} />
                <span>{t("workflows.saveAndRun")}</span>
              </button>
            </>
          )}
        </div>
      </header>

      <div className="workflows-scroll">
        <div className="workflows-container">
          {/* LIST MODE */}
          {mode === "list" && (
            <>
              {runSnapshot &&
                (runSnapshot.status === "pausedConflict" ||
                  runSnapshot.status === "running" ||
                  runSnapshot.status === "failed") && (
                  <div
                    className={`workflows-active-banner${
                      runSnapshot.status === "pausedConflict"
                        ? " is-conflict"
                        : runSnapshot.status === "failed"
                          ? " is-failed"
                          : ""
                    }`}
                  >
                    <div className="workflows-active-info">
                      <span className="workflows-active-title">
                        <Icon
                          name={runSnapshot.status === "pausedConflict" ? "triangle-alert" : "zap"}
                          size={14}
                        />
                        <span>
                          {runSnapshot.workflowName} — {t(`workflows.status.${runSnapshot.status}`)}
                        </span>
                      </span>
                      <span className="workflows-active-sub">
                        {runSnapshot.status === "pausedConflict"
                          ? t("workflows.conflictHint", {
                              count: runSnapshot.conflictFiles.length,
                            })
                          : runSnapshot.error
                            ? message(runSnapshot.error)
                            : t("workflows.stepProgress", {
                                current: runSnapshot.currentStep + 1,
                                total: runSnapshot.steps.length,
                              })}
                      </span>
                    </div>
                    <div className="workflows-active-actions">
                      {runSnapshot.status === "pausedConflict" && (
                        <>
                          <button type="button" className="workflows-btn" onClick={onOpenConflicts}>
                            {t("workflows.openConflicts")}
                          </button>
                          <button
                            type="button"
                            className="workflows-btn primary"
                            disabled={runBusy}
                            onClick={() => {
                              setSelectedWorkflowId(runSnapshot.workflowId);
                              setMode("runner");
                              void resumePaused();
                            }}
                          >
                            <Icon name="play" size={12} />
                            <span>{t("workflows.resume")}</span>
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="workflows-btn"
                        onClick={() => {
                          setSelectedWorkflowId(runSnapshot.workflowId);
                          setMode("runner");
                        }}
                      >
                        {t("workflows.viewRun")}
                      </button>
                      <button
                        type="button"
                        className="workflows-btn danger"
                        disabled={runBusy}
                        onClick={() => void abortActive()}
                      >
                        {t("workflows.abort")}
                      </button>
                    </div>
                  </div>
                )}

              {!loading && workflows.length === 0 ? (
                <div className="workflows-empty">
                  <Icon name="zap" size={24} />
                  <h3>{t("workflows.emptyTitle")}</h3>
                  <p>{t("workflows.emptyDescription")}</p>
                  <div className="workflows-templates">
                    <button
                      type="button"
                      className="workflow-template-card"
                      onClick={() => openNewWorkflow("promote-int-main")}
                    >
                      <span className="workflow-template-title">dev → int → main + Tag</span>
                      <span className="workflow-template-desc">
                        {t("workflows.template.promoteIntMain")}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="workflow-template-card"
                      onClick={() => openNewWorkflow("promote-uat-prod")}
                    >
                      <span className="workflow-template-title">dev → uat → prod</span>
                      <span className="workflow-template-desc">
                        {t("workflows.template.promoteUatProd")}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="workflow-template-card"
                      onClick={() => openNewWorkflow("quick-tag")}
                    >
                      <span className="workflow-template-title">Release Tag SemVer</span>
                      <span className="workflow-template-desc">
                        {t("workflows.template.quickTag")}
                      </span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="workflows-list">
                    {workflows.map((wf) => {
                      const chain = workflowChainNodes(wf.steps);
                      return (
                        <article className="workflow-card" key={wf.id}>
                          <div className="workflow-card-top">
                            <div className="workflow-card-meta">
                              <div className="workflow-title-row">
                                <button
                                  type="button"
                                  className={`workflow-fav-btn${wf.favorite ? " is-fav" : ""}`}
                                  title={t("workflows.toggleFavorite")}
                                  aria-label={t("workflows.toggleFavorite")}
                                  onClick={() => void toggleFavorite(wf)}
                                >
                                  <Icon name="star" size={14} />
                                </button>
                                <span className="workflow-name">{wf.name}</span>
                                <span
                                  className={`workflow-scope-badge${
                                    wf.scope === "shared"
                                      ? " is-shared"
                                      : wf.scope === "global"
                                        ? " is-global"
                                        : ""
                                  }`}
                                >
                                  {wf.scope === "shared"
                                    ? ".gitilla/workflows.json"
                                    : t(`workflows.scope.${wf.scope}`)}
                                </span>
                              </div>
                              <div className="workflow-sub">
                                <span>{t("workflows.stepsCount", { count: wf.steps.length })}</span>
                                {wf.guardrails.autoStash && (
                                  <span>· {t("workflows.guardrails.autoStashShort")}</span>
                                )}
                                {wf.guardrails.restoreBranch && (
                                  <span>· {t("workflows.guardrails.restoreBranchShort")}</span>
                                )}
                                {wf.lastRunAt && (
                                  <span>
                                    · {t("workflows.lastRun")}{" "}
                                    {formatRelativeTime(wf.lastRunAt * 1000, locale)}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="workflow-card-actions">
                              <button
                                type="button"
                                className="workflows-btn sm"
                                onClick={() => openEditWorkflow(wf)}
                              >
                                <Icon name="square-pen" size={12} />
                                <span>{t("common.edit")}</span>
                              </button>
                              <button
                                type="button"
                                className="workflows-btn sm icon-only"
                                title={t("common.delete")}
                                aria-label={t("common.delete")}
                                onClick={() => void removeWorkflow(wf)}
                              >
                                <Icon name="trash-2" size={12} />
                              </button>
                              <button
                                type="button"
                                className="workflows-btn primary sm"
                                data-tour="preflight"
                                onClick={() => void openPreflight(wf.id)}
                              >
                                <Icon name="play" size={11} />
                                <span>{t("workflows.run")}</span>
                              </button>
                            </div>
                          </div>

                          {chain.length > 0 && (
                            <div className="workflow-chain">
                              {chain.map((node, idx) => (
                                <span
                                  key={`${node.kind}-${node.label}-${idx}`}
                                  style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                                >
                                  {idx > 0 && <span className="workflow-arrow">→</span>}
                                  <span
                                    className={`workflow-node ${node.kind}`}
                                    style={
                                      node.kind === "branch"
                                        ? ({
                                            "--lane": `var(--lane-${branchColorIndex(node.label)})`,
                                          } as CSSProperties)
                                        : undefined
                                    }
                                  >
                                    {node.kind === "tag" && <Icon name="tag" size={10} />}
                                    {node.kind === "command" && <Icon name="terminal" size={10} />}
                                    {node.label}
                                  </span>
                                </span>
                              ))}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>

                  {/* Quick template creation bar */}
                  <div className="workflow-add-steps">
                    <span className="workflow-hint" style={{ alignSelf: "center", marginRight: 4 }}>
                      {t("workflows.fromTemplate")}:
                    </span>
                    <button
                      type="button"
                      className="workflows-btn sm"
                      onClick={() => openNewWorkflow("promote-int-main")}
                    >
                      + dev → int → main + Tag
                    </button>
                    <button
                      type="button"
                      className="workflows-btn sm"
                      onClick={() => openNewWorkflow("promote-uat-prod")}
                    >
                      + dev → uat → prod
                    </button>
                    <button
                      type="button"
                      className="workflows-btn sm"
                      onClick={() => openNewWorkflow("quick-tag")}
                    >
                      + Release Tag SemVer
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {/* BUILDER MODE */}
          {mode === "builder" && draft && (
            <div className="workflow-builder">
              {draftError && <div className="workflow-error-inline">{message(draftError)}</div>}

              <div className="workflow-form-row">
                <div className="workflow-field">
                  <label htmlFor="wf-name">{t("workflows.nameLabel")}</label>
                  <input
                    id="wf-name"
                    type="text"
                    value={draft.name}
                    placeholder={t("workflows.namePlaceholder")}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </div>
                <div className="workflow-field">
                  <label htmlFor="wf-scope">{t("workflows.scopeLabel")}</label>
                  <select
                    id="wf-scope"
                    value={draft.scope}
                    onChange={(e) => setDraft({ ...draft, scope: e.target.value as WorkflowScope })}
                  >
                    <option value="repo">{t("workflows.scope.repo")}</option>
                    <option value="global">{t("workflows.scope.global")}</option>
                    <option value="shared">{t("workflows.scope.shared")}</option>
                  </select>
                </div>
              </div>

              <div className="workflow-check-row">
                <label className="workflow-check">
                  <input
                    type="checkbox"
                    checked={draft.favorite}
                    onChange={(e) => setDraft({ ...draft, favorite: e.target.checked })}
                  />
                  <span>{t("workflows.favoriteOption")}</span>
                </label>
              </div>

              <div className="workflow-steps-editor">
                {draft.steps.map((step, index) => (
                  <div className="workflow-step-card" key={index}>
                    <div className="workflow-step-head">
                      <span className="workflow-step-badge">
                        <span className="workflow-step-index">{index + 1}</span>
                        <span>{t(`workflows.stepType.${step.type}`)}</span>
                      </span>
                      <div className="workflow-step-controls">
                        <button
                          type="button"
                          className="workflows-btn sm icon-only"
                          disabled={index === 0}
                          title={t("workflows.moveUp")}
                          onClick={() =>
                            setDraft({ ...draft, steps: moveStep(draft.steps, index, index - 1) })
                          }
                        >
                          <Icon name="arrow-up" size={12} />
                        </button>
                        <button
                          type="button"
                          className="workflows-btn sm icon-only"
                          disabled={index === draft.steps.length - 1}
                          title={t("workflows.moveDown")}
                          onClick={() =>
                            setDraft({ ...draft, steps: moveStep(draft.steps, index, index + 1) })
                          }
                        >
                          <Icon name="arrow-down" size={12} />
                        </button>
                        <button
                          type="button"
                          className="workflows-btn sm icon-only"
                          title={t("common.delete")}
                          onClick={() => removeStep(index)}
                        >
                          <Icon name="trash-2" size={12} />
                        </button>
                      </div>
                    </div>

                    {step.type === "fetch" && (
                      <div className="workflow-step-fields">
                        <div className="workflow-field">
                          <label>{t("workflows.field.remote")}</label>
                          <input
                            type="text"
                            value={step.remote ?? ""}
                            placeholder="origin"
                            onChange={(e) =>
                              updateStep(index, {
                                ...step,
                                remote: e.target.value.trim() || null,
                              })
                            }
                          />
                        </div>
                        <label className="workflow-check" style={{ paddingBottom: 6 }}>
                          <input
                            type="checkbox"
                            checked={step.prune}
                            onChange={(e) =>
                              updateStep(index, { ...step, prune: e.target.checked })
                            }
                          />
                          <span>{t("workflows.field.prune")}</span>
                        </label>
                      </div>
                    )}

                    {step.type === "promote" && (
                      <>
                        <div className="workflow-step-fields">
                          <div className="workflow-field">
                            <label>{t("workflows.field.sourceBranch")}</label>
                            <input
                              type="text"
                              list={branchListId}
                              value={step.source}
                              placeholder="dev"
                              onChange={(e) =>
                                updateStep(index, { ...step, source: e.target.value })
                              }
                            />
                          </div>
                          <div className="workflow-field">
                            <label>{t("workflows.field.targetBranch")}</label>
                            <input
                              type="text"
                              list={branchListId}
                              value={step.target}
                              placeholder="int"
                              onChange={(e) =>
                                updateStep(index, { ...step, target: e.target.value })
                              }
                            />
                          </div>
                          <div className="workflow-field">
                            <label>{t("workflows.field.strategy")}</label>
                            <select
                              value={step.strategy}
                              onChange={(e) =>
                                updateStep(index, {
                                  ...step,
                                  strategy: e.target.value as MergeStrategy,
                                })
                              }
                            >
                              <option value="auto">{t("workflows.strategy.auto")}</option>
                              <option value="fast-forward">
                                {t("workflows.strategy.fastForward")}
                              </option>
                              <option value="no-ff">{t("workflows.strategy.noFf")}</option>
                            </select>
                          </div>
                        </div>
                        <div className="workflow-check-row">
                          <label className="workflow-check">
                            <input
                              type="checkbox"
                              checked={step.pullBefore}
                              onChange={(e) =>
                                updateStep(index, { ...step, pullBefore: e.target.checked })
                              }
                            />
                            <span>{t("workflows.field.pullBefore")}</span>
                          </label>
                          <label className="workflow-check">
                            <input
                              type="checkbox"
                              checked={step.pushAfter}
                              onChange={(e) =>
                                updateStep(index, { ...step, pushAfter: e.target.checked })
                              }
                            />
                            <span>{t("workflows.field.pushAfter")}</span>
                          </label>
                        </div>
                      </>
                    )}

                    {step.type === "checkout" && (
                      <div className="workflow-step-fields">
                        <div className="workflow-field">
                          <label>{t("workflows.field.branch")}</label>
                          <input
                            type="text"
                            list={branchListId}
                            value={step.branch}
                            placeholder="dev"
                            onChange={(e) => updateStep(index, { ...step, branch: e.target.value })}
                          />
                        </div>
                      </div>
                    )}

                    {step.type === "merge" && (
                      <div className="workflow-step-fields">
                        <div className="workflow-field">
                          <label>{t("workflows.field.sourceBranch")}</label>
                          <input
                            type="text"
                            list={branchListId}
                            value={step.source}
                            placeholder="dev"
                            onChange={(e) => updateStep(index, { ...step, source: e.target.value })}
                          />
                        </div>
                        <div className="workflow-field">
                          <label>{t("workflows.field.strategy")}</label>
                          <select
                            value={step.strategy}
                            onChange={(e) =>
                              updateStep(index, {
                                ...step,
                                strategy: e.target.value as MergeStrategy,
                              })
                            }
                          >
                            <option value="auto">{t("workflows.strategy.auto")}</option>
                            <option value="fast-forward">
                              {t("workflows.strategy.fastForward")}
                            </option>
                            <option value="no-ff">{t("workflows.strategy.noFf")}</option>
                          </select>
                        </div>
                      </div>
                    )}

                    {step.type === "push" && (
                      <div className="workflow-step-fields">
                        <div className="workflow-field">
                          <label>{t("workflows.field.branchOptional")}</label>
                          <input
                            type="text"
                            list={branchListId}
                            value={step.branch ?? ""}
                            placeholder={t("workflows.field.currentBranchPlaceholder")}
                            disabled={step.pushTags}
                            onChange={(e) =>
                              updateStep(index, {
                                ...step,
                                branch: e.target.value.trim() || null,
                              })
                            }
                          />
                        </div>
                        <div className="workflow-field">
                          <label>{t("workflows.field.remote")}</label>
                          <input
                            type="text"
                            value={step.remote ?? ""}
                            placeholder="origin"
                            onChange={(e) =>
                              updateStep(index, {
                                ...step,
                                remote: e.target.value.trim() || null,
                              })
                            }
                          />
                        </div>
                        <label className="workflow-check" style={{ paddingBottom: 6 }}>
                          <input
                            type="checkbox"
                            checked={step.pushTags}
                            onChange={(e) =>
                              updateStep(index, { ...step, pushTags: e.target.checked })
                            }
                          />
                          <span>{t("workflows.field.pushTagsOnly")}</span>
                        </label>
                      </div>
                    )}

                    {step.type === "createTag" && (
                      <>
                        <div className="workflow-step-fields">
                          <div className="workflow-field">
                            <label>{t("workflows.field.tagName")}</label>
                            <input
                              type="text"
                              value={step.name}
                              placeholder="{{next_patch}}"
                              onChange={(e) => updateStep(index, { ...step, name: e.target.value })}
                            />
                          </div>
                          <div className="workflow-field wide">
                            <label>{t("workflows.field.tagMessage")}</label>
                            <input
                              type="text"
                              value={step.message ?? ""}
                              placeholder="Release {{tag}}"
                              onChange={(e) =>
                                updateStep(index, {
                                  ...step,
                                  message: e.target.value || null,
                                })
                              }
                            />
                          </div>
                        </div>
                        <div className="workflow-check-row">
                          <label className="workflow-check">
                            <input
                              type="checkbox"
                              checked={step.push}
                              onChange={(e) =>
                                updateStep(index, { ...step, push: e.target.checked })
                              }
                            />
                            <span>{t("workflows.field.pushTag")}</span>
                          </label>
                          <label className="workflow-check">
                            <input
                              type="checkbox"
                              checked={step.promptName}
                              onChange={(e) =>
                                updateStep(index, { ...step, promptName: e.target.checked })
                              }
                            />
                            <span>{t("workflows.field.promptTagName")}</span>
                          </label>
                        </div>
                      </>
                    )}

                    {step.type === "command" && (
                      <>
                        <div className="workflow-step-fields">
                          <div className="workflow-field wide">
                            <label>{t("workflows.field.shellCommand")}</label>
                            <input
                              type="text"
                              style={{ fontFamily: "var(--mono)" }}
                              value={step.command}
                              placeholder="npm test"
                              onChange={(e) =>
                                updateStep(index, { ...step, command: e.target.value })
                              }
                            />
                          </div>
                          <div className="workflow-field">
                            <label>{t("workflows.field.labelOptional")}</label>
                            <input
                              type="text"
                              value={step.label ?? ""}
                              placeholder="Run tests"
                              onChange={(e) =>
                                updateStep(index, {
                                  ...step,
                                  label: e.target.value || null,
                                })
                              }
                            />
                          </div>
                          <div className="workflow-field">
                            <label>{t("workflows.field.cwdOptional")}</label>
                            <input
                              type="text"
                              value={step.cwd ?? ""}
                              placeholder="."
                              onChange={(e) =>
                                updateStep(index, {
                                  ...step,
                                  cwd: e.target.value.trim() || null,
                                })
                              }
                            />
                          </div>
                        </div>
                        <span className="workflow-hint">
                          {t("workflows.variablesHint")}: <code>{"{{branch}}"}</code>{" "}
                          <code>{"{{tag}}"}</code> <code>{"{{repo_name}}"}</code>{" "}
                          <code>{"{{date}}"}</code>
                        </span>
                      </>
                    )}
                  </div>
                ))}
              </div>

              <div className="workflow-add-steps">
                <button
                  type="button"
                  className="workflows-btn sm"
                  onClick={() => addStep("promote")}
                >
                  + {t("workflows.stepType.promote")}
                </button>
                <button
                  type="button"
                  className="workflows-btn sm"
                  onClick={() => addStep("createTag")}
                >
                  + {t("workflows.stepType.createTag")}
                </button>
                <button
                  type="button"
                  className="workflows-btn sm"
                  onClick={() => addStep("command")}
                >
                  + {t("workflows.stepType.command")}
                </button>
                <button type="button" className="workflows-btn sm" onClick={() => addStep("fetch")}>
                  + {t("workflows.stepType.fetch")}
                </button>
                <button
                  type="button"
                  className="workflows-btn sm"
                  onClick={() => addStep("checkout")}
                >
                  + {t("workflows.stepType.checkout")}
                </button>
                <button type="button" className="workflows-btn sm" onClick={() => addStep("merge")}>
                  + {t("workflows.stepType.merge")}
                </button>
                <button type="button" className="workflows-btn sm" onClick={() => addStep("push")}>
                  + {t("workflows.stepType.push")}
                </button>
              </div>

              <div className="workflow-guardrails-box">
                <label className="workflow-check">
                  <input
                    type="checkbox"
                    checked={draft.guardrails.autoStash}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        guardrails: { ...draft.guardrails, autoStash: e.target.checked },
                      })
                    }
                  />
                  <span>{t("workflows.guardrails.autoStash")}</span>
                </label>
                <label className="workflow-check">
                  <input
                    type="checkbox"
                    checked={draft.guardrails.restoreBranch}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        guardrails: { ...draft.guardrails, restoreBranch: e.target.checked },
                      })
                    }
                  />
                  <span>{t("workflows.guardrails.restoreBranch")}</span>
                </label>
              </div>
            </div>
          )}

          {/* PRE-FLIGHT & RUNNER MODE */}
          {mode === "runner" && !showingLiveRun && (
            <>
              {preflightLoading && <p className="workflow-hint">{t("common.loading")}</p>}
              {preflightError && (
                <div className="workflow-error-inline">{message(preflightError)}</div>
              )}

              {preflight && (
                <>
                  <div className="preflight-summary-grid">
                    <div className="preflight-stat">
                      <span className="preflight-stat-label">
                        {t("workflows.preflight.workingTree")}
                      </span>
                      <span
                        className={`preflight-stat-value ${
                          preflight.workingTreeClean ? "is-ok" : "is-warn"
                        }`}
                      >
                        {preflight.workingTreeClean
                          ? t("workflows.preflight.clean")
                          : preflight.willAutoStash
                            ? t("workflows.preflight.dirtyAutoStash", {
                                count: preflight.dirtyCount,
                              })
                            : t("workflows.preflight.dirtyBlocked", {
                                count: preflight.dirtyCount,
                              })}
                      </span>
                    </div>
                    <div className="preflight-stat">
                      <span className="preflight-stat-label">
                        {t("workflows.preflight.currentBranch")}
                      </span>
                      <span className="preflight-stat-value">
                        {preflight.currentBranch ?? "HEAD"}
                      </span>
                    </div>
                    <div className="preflight-stat">
                      <span className="preflight-stat-label">
                        {t("workflows.preflight.latestTag")}
                      </span>
                      <span className="preflight-stat-value">
                        {preflight.latestTag ?? t("workflows.preflight.noTag")}
                      </span>
                    </div>
                  </div>

                  {preflight.needsTagInput && (
                    <div className="preflight-tag-box">
                      <div className="preflight-tag-input">
                        <label htmlFor="wf-tag-input">{t("workflows.preflight.tagLabel")}</label>
                        <input
                          id="wf-tag-input"
                          type="text"
                          value={tagInput}
                          onChange={(e) => setTagInput(e.target.value)}
                        />
                      </div>
                      <div className="preflight-semver-chips">
                        <button
                          type="button"
                          className={`workflows-btn sm${
                            tagInput === preflight.suggestedPatch ? " primary" : ""
                          }`}
                          onClick={() => setTagInput(preflight.suggestedPatch)}
                        >
                          Patch {preflight.suggestedPatch}
                        </button>
                        <button
                          type="button"
                          className={`workflows-btn sm${
                            tagInput === preflight.suggestedMinor ? " primary" : ""
                          }`}
                          onClick={() => setTagInput(preflight.suggestedMinor)}
                        >
                          Minor {preflight.suggestedMinor}
                        </button>
                        <button
                          type="button"
                          className={`workflows-btn sm${
                            tagInput === preflight.suggestedMajor ? " primary" : ""
                          }`}
                          onClick={() => setTagInput(preflight.suggestedMajor)}
                        >
                          Major {preflight.suggestedMajor}
                        </button>
                      </div>
                    </div>
                  )}

                  {preflight.untrustedCommands.length > 0 && (
                    <div className="preflight-trust-box">
                      <strong>{t("workflows.trust.title")}</strong>
                      <span className="workflow-hint">{t("workflows.trust.description")}</span>
                      <pre className="preflight-trust-cmds">
                        {preflight.untrustedCommands.join("\n")}
                      </pre>
                      <label className="workflow-check">
                        <input
                          type="checkbox"
                          checked={commandsApproved}
                          onChange={(e) => setCommandsApproved(e.target.checked)}
                        />
                        <span>{t("workflows.trust.approveCheckbox")}</span>
                      </label>
                    </div>
                  )}

                  <div className="runner-steps">
                    {preflight.stepPreviews.map((step) => (
                      <div className="runner-step-row" key={step.index}>
                        <div className="runner-step-main">
                          <div className="runner-step-left">
                            <span className="workflow-step-index">{step.index + 1}</span>
                            <div>
                              <div className="runner-step-title">{step.summary}</div>
                              {step.commandPreview && (
                                <div className="runner-step-detail">$ {step.commandPreview}</div>
                              )}
                              {step.commitsCount !== null && (
                                <div className="runner-step-detail">
                                  {t("workflows.preflight.commitsCount", {
                                    count: step.commitsCount,
                                  })}
                                  {step.fastForward !== null &&
                                    ` · ${
                                      step.fastForward
                                        ? t("workflows.preflight.fastForward")
                                        : t("workflows.preflight.mergeCommit")
                                    }`}
                                </div>
                              )}
                              {step.detail &&
                                !step.commandPreview &&
                                step.commitsCount === null && (
                                  <div className="runner-step-detail">{message(step.detail)}</div>
                                )}
                              {step.warning && (
                                <div className="runner-step-warning">⚠ {message(step.warning)}</div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="runner-footer">
                    <span className="workflow-hint">{t("workflows.preflight.readyHint")}</span>
                    <div className="workflows-active-actions">
                      <button
                        type="button"
                        className="workflows-btn"
                        onClick={() => setMode("list")}
                      >
                        {t("common.cancel")}
                      </button>
                      <button
                        type="button"
                        className="workflows-btn primary"
                        disabled={!canLaunch}
                        onClick={() => void startExecution()}
                      >
                        <Icon name="play" size={12} />
                        <span>
                          {t("workflows.runSteps", { count: preflight.stepPreviews.length })}
                        </span>
                      </button>
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {/* LIVE EXECUTION / PAUSED / COMPLETED VIEW */}
          {showingLiveRun && runSnapshot && (
            <>
              <div className="runner-steps">
                {runSnapshot.steps.map((step) => (
                  <div className={`runner-step-row is-${step.status}`} key={step.index}>
                    <div className="runner-step-main">
                      <div className="runner-step-left">
                        <Icon
                          name={
                            step.status === "done"
                              ? "circle-check"
                              : step.status === "conflict" || step.status === "failed"
                                ? "triangle-alert"
                                : step.status === "running"
                                  ? "refresh-cw"
                                  : "minus"
                          }
                          size={14}
                        />
                        <div>
                          <div className="runner-step-title">
                            {step.index + 1}. {step.title}
                          </div>
                          {step.detail && (
                            <div className="runner-step-detail">{message(step.detail)}</div>
                          )}
                        </div>
                      </div>
                      {step.durationMs !== null && (
                        <span className="workflow-scope-badge">
                          {(step.durationMs / 1000).toFixed(1)}s
                        </span>
                      )}
                    </div>
                    {step.output && <pre className="runner-step-output">{step.output}</pre>}
                  </div>
                ))}
              </div>

              {runSnapshot.status === "pausedConflict" && (
                <div className="runner-conflict-box">
                  <strong>
                    {t("workflows.conflictTitle", { count: runSnapshot.conflictFiles.length })}
                  </strong>
                  <div className="runner-conflict-files">
                    {runSnapshot.conflictFiles.map((file) => (
                      <code key={file}>{file}</code>
                    ))}
                  </div>
                  <div className="workflows-active-actions">
                    <button type="button" className="workflows-btn" onClick={onOpenConflicts}>
                      {t("workflows.openConflicts")}
                    </button>
                    <button
                      type="button"
                      className="workflows-btn primary"
                      disabled={runBusy}
                      onClick={() => void resumePaused()}
                    >
                      <Icon name="play" size={12} />
                      <span>{t("workflows.resume")}</span>
                    </button>
                    <button
                      type="button"
                      className="workflows-btn danger"
                      disabled={runBusy}
                      onClick={() => void abortActive()}
                    >
                      {t("workflows.abort")}
                    </button>
                  </div>
                </div>
              )}

              {runSnapshot.status === "failed" && (
                <div className="runner-footer">
                  <span className="workflow-error-inline" style={{ flex: 1 }}>
                    {runSnapshot.error ? message(runSnapshot.error) : ""}
                  </span>
                  <div className="workflows-active-actions">
                    <button
                      type="button"
                      className="workflows-btn primary"
                      disabled={runBusy}
                      onClick={() => void retryFailed()}
                    >
                      <Icon name="refresh-cw" size={12} />
                      <span>{t("workflows.retryStep")}</span>
                    </button>
                    <button
                      type="button"
                      className="workflows-btn danger"
                      disabled={runBusy}
                      onClick={() => void abortActive()}
                    >
                      {t("workflows.abort")}
                    </button>
                  </div>
                </div>
              )}

              {(runSnapshot.status === "completed" || runSnapshot.status === "aborted") && (
                <div className="runner-footer">
                  <span className="workflow-hint">
                    {t(`workflows.status.${runSnapshot.status}`)}
                  </span>
                  <div className="workflows-active-actions">
                    <button type="button" className="workflows-btn" onClick={() => setMode("list")}>
                      {t("workflows.backToList")}
                    </button>
                    <button type="button" className="workflows-btn primary" onClick={onClose}>
                      {t("common.close")}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
