import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Repository } from "./App";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import {
  cloneName,
  folderBasename,
  formatElapsed,
  parseCloneUrlBadge,
  recentParentFolders,
  shortenHomePath,
  stepState,
  type ActiveCloneJob,
  type CloneStep,
} from "./cloneHelpers";
import "./CloneForm.css";

export { cloneName } from "./cloneHelpers";

export type CloneDraft = {
  url: string;
  parent: string;
  name: string;
  branch: string;
  shallow: boolean;
  recurseSubmodules: boolean;
  initBranch: string;
};

export type StartCloneParams = {
  url: string;
  parent: string;
  name: string;
  branch?: string;
  depth?: number;
  recurseSubmodules: boolean;
};

type DestinationCheck = {
  status: "available" | "exists" | "parentMissing" | "invalidName";
  resolvedPath: string | null;
};

const CLONE_STEPS: CloneStep[] = ["connecting", "counting", "receiving", "resolving"];

const EMPTY_DRAFT: CloneDraft = {
  url: "",
  parent: "",
  name: "",
  branch: "",
  shallow: false,
  recurseSubmodules: false,
  initBranch: "main",
};

export default function CloneForm({
  mode = "clone",
  initialUrl = "",
  desktop,
  busy = false,
  recentPaths = [],
  activeClone = null,
  draft: externalDraft,
  onDraftChange: externalOnDraftChange,
  error = "",
  onClearError,
  onStartClone,
  onCancelClone,
  onContinueInBackground = null,
  onBack,
  onOpen,
}: {
  mode?: "clone" | "init";
  initialUrl?: string;
  desktop: boolean;
  busy?: boolean;
  onBusyChange?: (busy: boolean) => void;
  recentPaths?: string[];
  activeClone?: ActiveCloneJob | null;
  draft?: CloneDraft;
  onDraftChange?: (updater: (current: CloneDraft) => CloneDraft) => void;
  error?: string;
  onClearError?: () => void;
  onStartClone?: (params: StartCloneParams) => void;
  onCancelClone?: () => void;
  onContinueInBackground?: (() => void) | null;
  onBack?: () => void;
  onOpen: (repository: Repository) => void;
}) {
  const { t, message } = useI18n();
  const [internalDraft, setInternalDraft] = useState<CloneDraft>(() => ({
    ...EMPTY_DRAFT,
    url: initialUrl,
    name: cloneName(initialUrl),
  }));
  const draft = externalDraft ?? internalDraft;
  const onDraftChange = externalOnDraftChange ?? setInternalDraft;
  const clearError = onClearError ?? (() => {});
  const [browsing, setBrowsing] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [initError, setInitError] = useState("");
  const [destCheck, setDestCheck] = useState<DestinationCheck | null>(null);
  const [showLog, setShowLog] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const logRef = useRef<HTMLDivElement>(null);

  const savedParent = useMemo(() => {
    try { return localStorage.getItem("gitilla.lastCloneParent"); } catch { return null; }
  }, []);
  const parentSuggestions = useMemo(
    () => recentParentFolders(recentPaths, savedParent, 4),
    [recentPaths, savedParent],
  );

  // Pre-fill destination folder from last used or most recent repo parent when empty.
  useEffect(() => {
    if (!draft.parent && parentSuggestions.length > 0) {
      onDraftChange((current) => current.parent ? current : { ...current, parent: parentSuggestions[0] });
    }
  }, [draft.parent, parentSuggestions, onDraftChange]);

  // Live elapsed timer during active clone.
  useEffect(() => {
    if (!activeClone) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(interval);
  }, [activeClone?.id]);

  // Auto-scroll Git output console to newest line.
  useEffect(() => {
    if (showLog && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [showLog, activeClone?.logs.length, activeClone?.detail]);

  // Debounced destination availability check before submitting.
  useEffect(() => {
    if (!desktop || (mode === "clone" && activeClone)) {
      setDestCheck(null);
      return;
    }
    const parent = draft.parent.trim();
    const name = draft.name.trim();
    if (!parent || !name) {
      setDestCheck(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void invoke<DestinationCheck>("check_clone_destination", { parent, name })
        .then((result) => { if (!cancelled) setDestCheck(result); })
        .catch(() => { if (!cancelled) setDestCheck(null); });
    }, 150);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [desktop, mode, activeClone, draft.parent, draft.name]);

  async function browse() {
    if (browsing || !desktop) return;
    setBrowsing(true);
    clearError();
    setInitError("");
    try {
      const path = await invoke<string | null>("select_clone_directory", { defaultPath: draft.parent || null });
      if (path) onDraftChange((current) => ({ ...current, parent: path }));
    } catch (cause) {
      setInitError(String(cause));
    } finally {
      setBrowsing(false);
    }
  }

  // Active live progress view when a clone is running in Clone mode.
  if (mode === "clone" && activeClone) {
    const phaseKey = `clone.phase.${activeClone.phase}`;
    const stats = [
      activeClone.percent !== null ? `${activeClone.percent}%` : null,
      activeClone.received,
      activeClone.speed,
    ].filter(Boolean).join(" · ");
    const showLiveLine = activeClone.detail && activeClone.logs[activeClone.logs.length - 1] !== activeClone.detail;

    return (
      <div className="clone-shell">
        <div className="clone-card" role="status" aria-live="polite">
          <div className="clone-progress-head">
            <div className="clone-progress-repo">
              <h2>
                <span className="clone-spinner" aria-hidden="true" />
                <span>{activeClone.name}</span>
              </h2>
              <p title={`${activeClone.url} → ${activeClone.destination}`}>
                {activeClone.url} → {shortenHomePath(activeClone.destination)}
              </p>
            </div>
            <span className="clone-timer" aria-label="Elapsed time">
              {formatElapsed(now - activeClone.startedAt)}
            </span>
          </div>

          <div>
            <div className="clone-phase-row">
              <span className="clone-phase-label">
                {activeClone.cancelling ? t("clone.cancelling") : t(phaseKey)}
              </span>
              {stats && <span className="clone-phase-stats">{stats}</span>}
            </div>
            <div
              className={`clone-bar-track${activeClone.percent === null ? " indeterminate" : ""}`}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={activeClone.percent ?? undefined}
            >
              <div
                className="clone-bar-fill"
                style={activeClone.percent !== null ? { width: `${activeClone.percent}%` } : undefined}
              />
            </div>
            <div className="clone-steps">
              {CLONE_STEPS.map((step) => {
                const state = stepState(activeClone, step);
                return (
                  <span key={step} className={`clone-step ${state}`}>
                    {state === "done" ? (
                      <Icon name="check" size={11} />
                    ) : (
                      <span className="clone-step-dot" aria-hidden="true" />
                    )}
                    <span>{t(`clone.step.${step}`)}</span>
                  </span>
                );
              })}
            </div>
          </div>

          <div className="clone-log-section">
            <button
              type="button"
              className="clone-log-toggle"
              aria-expanded={showLog}
              onClick={() => setShowLog((value) => !value)}
            >
              <Icon name={showLog ? "chevron-down" : "chevron-right"} size={12} />
              {t(showLog ? "clone.hideOutput" : "clone.showOutput")}
            </button>
            {showLog && (
              <div className="clone-log-console" ref={logRef}>
                {activeClone.logs.length === 0 && !showLiveLine ? (
                  <div className="clone-log-line">{t("clone.waitingForServer")}</div>
                ) : (
                  <>
                    {activeClone.logs.map((line, index) => (
                      <div key={index} className="clone-log-line">{line}</div>
                    ))}
                    {showLiveLine && (
                      <div className="clone-log-line live">{activeClone.detail}</div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          <div className="clone-footer">
            <button
              type="button"
              className="clone-danger-btn"
              disabled={activeClone.cancelling}
              onClick={onCancelClone}
            >
              <Icon name="x" size={13} />
              <span>{activeClone.cancelling ? t("clone.cancelling") : t("clone.cancel")}</span>
            </button>
            {onContinueInBackground && (
              <button type="button" onClick={onContinueInBackground}>
                <span>{t("clone.continueInBackground")}</span>
                <Icon name="arrow-right" size={13} />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const badge = mode === "clone" ? parseCloneUrlBadge(draft.url) : null;
  const destBlocked = destCheck?.status === "exists" || destCheck?.status === "invalidName";
  const destClass = destCheck?.status === "exists" || destCheck?.status === "invalidName"
    ? " is-error"
    : destCheck?.status === "parentMissing"
      ? " is-warning"
      : "";
  const canSubmit = desktop
    && !busy
    && !initializing
    && !browsing
    && !destBlocked
    && Boolean(draft.parent.trim())
    && Boolean(draft.name.trim())
    && Boolean(mode === "init" ? draft.initBranch.trim() : draft.url.trim());
  const visibleError = mode === "clone" ? error || initError : initError;
  const normalizedParent = draft.parent.trim().replace(/[\\/]+$/, "");

  return (
    <div className="clone-shell">
      <form
        className="clone-form"
        aria-busy={busy || initializing}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canSubmit) return;
          clearError();
          setInitError("");
          if (mode === "clone") {
            onStartClone?.({
              url: draft.url.trim(),
              parent: draft.parent.trim(),
              name: draft.name.trim(),
              branch: draft.branch.trim() || undefined,
              depth: draft.shallow ? 1 : undefined,
              recurseSubmodules: draft.recurseSubmodules,
            });
            return;
          }
          setInitializing(true);
          try {
            try { localStorage.setItem("gitilla.lastCloneParent", draft.parent.trim()); } catch { /* ignore */ }
            const repository = await invoke<Repository>("init_repository", {
              parent: draft.parent.trim(),
              name: draft.name.trim(),
              branch: draft.initBranch.trim(),
            });
            onOpen(repository);
          } catch (cause) {
            setInitError(String(cause));
          } finally {
            setInitializing(false);
          }
        }}
      >
        <div className="clone-card">
          <fieldset disabled={busy || initializing || !desktop}>
            {mode === "clone" && (
              <div className="clone-field">
                <div className="clone-field-head">
                  <label htmlFor="clone-url">{t("clone.repositoryUrl")}</label>
                  {badge && (
                    <span className="clone-protocol-badge">
                      <span className="clone-protocol-dot" aria-hidden="true" />
                      {badge.host ? `${badge.protocol} · ${badge.host}` : badge.protocol}
                    </span>
                  )}
                </div>
                <input
                  id="clone-url"
                  type="text"
                  required
                  autoFocus
                  value={draft.url}
                  placeholder="https://… / ssh://git@… / git@…"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => {
                    const next = event.target.value;
                    clearError();
                    onDraftChange((current) => {
                      const shouldSyncName = !current.name || current.name === cloneName(current.url);
                      return {
                        ...current,
                        url: next,
                        name: shouldSyncName ? cloneName(next) : current.name,
                      };
                    });
                  }}
                />
              </div>
            )}

            <div className="clone-location-grid">
              <div className="clone-field">
                <label htmlFor="clone-parent">{t("clone.destinationFolder")}</label>
                <div className="clone-browse-row">
                  <input
                    id="clone-parent"
                    type="text"
                    required
                    value={draft.parent}
                    placeholder="/path/to/projects"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => {
                      clearError();
                      onDraftChange((current) => ({ ...current, parent: event.target.value }));
                    }}
                  />
                  <button type="button" disabled={browsing || !desktop} onClick={() => void browse()}>
                    <Icon name="folder-open" size={13} />
                    {t("repository.browseFolders")}
                  </button>
                </div>
                {parentSuggestions.length > 0 && (
                  <div className="clone-recent-chips">
                    <span className="clone-recent-label">{t("clone.recentFolders")}</span>
                    {parentSuggestions.map((folder) => {
                      const active = normalizedParent === folder;
                      return (
                        <button
                          key={folder}
                          type="button"
                          className="clone-chip"
                          aria-pressed={active}
                          title={folder}
                          onClick={() => {
                            clearError();
                            onDraftChange((current) => ({ ...current, parent: folder }));
                          }}
                        >
                          {folderBasename(folder)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="clone-field">
                <label htmlFor="clone-name">{t(mode === "init" ? "init.projectName" : "clone.folderName")}</label>
                <input
                  id="clone-name"
                  type="text"
                  required
                  autoFocus={mode === "init"}
                  value={draft.name}
                  placeholder="my-repository"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    clearError();
                    onDraftChange((current) => ({ ...current, name: event.target.value }));
                  }}
                />
              </div>
            </div>

            {mode === "init" && (
              <div className="clone-field">
                <label htmlFor="init-branch">{t("init.initialBranch")}</label>
                <input
                  id="init-branch"
                  type="text"
                  required
                  value={draft.initBranch}
                  onChange={(event) => onDraftChange((current) => ({ ...current, initBranch: event.target.value }))}
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="hint" style={{ marginTop: 2 }}>{t("init.description")}</p>
              </div>
            )}

            <div className={`clone-dest-preview${destClass}`}>
              <span className="clone-dest-path">
                {normalizedParent && draft.name.trim() ? (
                  <>
                    {shortenHomePath(normalizedParent)}/<strong>{draft.name.trim()}</strong>
                  </>
                ) : (
                  t(mode === "init" ? "init.chooseLocation" : "clone.willOpenAutomatically")
                )}
              </span>
              {destCheck && (
                <span className={`clone-dest-status ${destCheck.status}`}>
                  <Icon
                    name={destCheck.status === "available" ? "check" : "triangle-alert"}
                    size={12}
                  />
                  {t(
                    destCheck.status === "available"
                      ? "clone.destinationAvailable"
                      : destCheck.status === "exists"
                        ? "clone.destinationExists"
                        : destCheck.status === "parentMissing"
                          ? "clone.destinationParentMissing"
                          : "clone.destinationInvalidName",
                  )}
                </span>
              )}
            </div>

            {mode === "clone" && (
              <details className="clone-advanced">
                <summary>
                  <Icon name="chevron-right" size={12} />
                  {t("clone.advancedSummary")}
                </summary>
                <div className="clone-advanced-body">
                  <div className="clone-field">
                    <label htmlFor="clone-branch">{t("clone.branchLabel")}</label>
                    <input
                      id="clone-branch"
                      type="text"
                      value={draft.branch}
                      placeholder={t("clone.branchPlaceholder")}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => onDraftChange((current) => ({ ...current, branch: event.target.value }))}
                    />
                  </div>
                  <label className="clone-checkbox">
                    <input
                      type="checkbox"
                      checked={draft.shallow}
                      onChange={(event) => onDraftChange((current) => ({ ...current, shallow: event.target.checked }))}
                    />
                    <span>{t("clone.shallowClone")}</span>
                  </label>
                  <label className="clone-checkbox">
                    <input
                      type="checkbox"
                      checked={draft.recurseSubmodules}
                      onChange={(event) => onDraftChange((current) => ({ ...current, recurseSubmodules: event.target.checked }))}
                    />
                    <span>{t("clone.recurseSubmodules")}</span>
                  </label>
                </div>
              </details>
            )}

            <div className="clone-footer">
              <span className="clone-footer-note">{t("clone.opensInNewTab")}</span>
              <div className="clone-footer-actions">
                <button type="button" onClick={onBack}>{t("common.cancel")}</button>
                <button className="primary" type="submit" disabled={!canSubmit}>
                  <Icon name={mode === "init" ? "file-plus" : "arrow-down-to-line"} size={14} />
                  {mode === "init"
                    ? initializing ? t("init.initializing") : t("init.createRepository")
                    : t("clone.title")}
                </button>
              </div>
            </div>
          </fieldset>
        </div>
        {visibleError && <p className="error" role="alert">{message(visibleError)}</p>}
      </form>
    </div>
  );
}
