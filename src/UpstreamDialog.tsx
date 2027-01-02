import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { SearchSelect } from "./SearchSelect";
import type { GitRef } from "./HistoryGraph";
import "./RepositoryDialogs.css";

/** Chooses which remote-tracking branch a local branch pulls from and compares with, or none. */
export default function UpstreamDialog({
  branch,
  references,
  repositoryPath,
  busy,
  operation,
  onBusyChange,
  onClose,
  onRefresh,
}: {
  branch: GitRef;
  references: GitRef[];
  repositoryPath: string;
  busy: boolean;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [upstream, setUpstream] = useState(branch.upstream ?? "");
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element.querySelector<HTMLButtonElement>(".search-select-trigger")?.focus();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  const remotes = references.filter(
    (reference) => reference.kind === "remote" && !reference.name.endsWith("/HEAD"),
  );
  const options = [
    { value: "", label: t("upstream.none") },
    ...remotes.map((reference) => ({
      value: reference.name,
      label: reference.name,
      description: reference.target.slice(0, 7),
    })),
  ];
  return (
    <dialog
      ref={dialog}
      className="git-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!operation.current) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        aria-busy={busy}
        onSubmit={async (event) => {
          event.preventDefault();
          if (operation.current || busy || upstream === (branch.upstream ?? "")) return;
          operation.current = true;
          onBusyChange(true);
          setError("");
          try {
            await invoke("repository_set_upstream", {
              path: repositoryPath,
              branch: branch.name,
              upstream: upstream || null,
            });
            onClose();
          } catch (cause) {
            setError(String(cause));
          } finally {
            operation.current = false;
            onBusyChange(false);
            onRefresh();
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="git-branch" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("upstream.title")}</h2>
            <p>
              <code>{branch.name}</code>
            </p>
          </div>
        </header>
        <fieldset disabled={busy}>
          <div className="search-field">
            {t("pull.upstreamBranch")}
            <SearchSelect
              label={t("pull.upstreamBranch")}
              value={upstream}
              options={options}
              placeholder={t("upstream.search")}
              emptyLabel={t("upstream.none")}
              noResultsLabel={t("upstream.noResults")}
              onChange={setUpstream}
            />
          </div>
          <p className="dialog-note">
            <Icon name="info" size={14} />
            {t("upstream.hint")}
          </p>
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button className="primary" disabled={upstream === (branch.upstream ?? "")}>
              {busy ? t("common.pleaseWait") : t("common.save")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}
