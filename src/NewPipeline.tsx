import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { fuzzyMatch } from "./fuzzy";
import { branchColorIndex } from "./graph";
import { nextItemIndex } from "./keyboard";
import type { GitRef } from "./HistoryGraph";
import type { PullInfo } from "./PullButton";
import {
  newPipelinePageUrl,
  validVariables,
  type GitLabError,
  type PipelineVariable,
} from "./gitlab";
import { sortTagNames } from "./tagOrder";

type PipelineRef = { name: string; tag: boolean };
const pipelineRefKey = (ref: PipelineRef) => `${ref.tag ? "tag" : "branch"}:${ref.name}`;
// The branches GitLab knows are the GitLab remote's tracking branches; tags have no remote prefix.
export function pipelineRefs(refs: GitRef[], remote: string): PipelineRef[] {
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

type NewPipelineProps = {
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
};

export function NewPipeline({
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
}: NewPipelineProps) {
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
