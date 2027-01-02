import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { gitPreferences } from "./gitPreferences";
import "./RepositoryDialogs.css";

export type RemoteInfo = { name: string; fetchUrl: string; pushUrl: string | null };

// Mirrors the refname rules Git checks for `refs/remotes/<name>/…`; the backend runs the real check.
export const invalidRemoteName = (name: string) =>
  !name ||
  name.startsWith("-") ||
  name.startsWith("/") ||
  name.endsWith("/") ||
  name.endsWith(".") ||
  name.endsWith(".lock") ||
  name.includes("..") ||
  name.includes("//") ||
  name.includes("@{") ||
  name === "@" ||
  /[\s~^:?*[\\\x00-\x1f\x7f]/.test(name) ||
  name.split("/").some((part) => part.startsWith("."));

/** Adds a remote, or edits the name and URLs of an existing one. A push URL is optional: empty means "same as fetch". */
export default function RemoteDialog({
  remote,
  remotes,
  initial,
  repositoryPath,
  busy,
  operation,
  onBusyChange,
  onClose,
  onRefresh,
  onFollowUpError,
}: {
  remote: RemoteInfo | null;
  remotes: string[];
  initial?: { name: string; fetchUrl: string };
  repositoryPath: string;
  busy: boolean;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onRefresh: () => void;
  onFollowUpError: (error: string) => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(
    remote?.name ?? initial?.name ?? (remotes.includes("origin") ? "" : "origin"),
  );
  const [fetchUrl, setFetchUrl] = useState(remote?.fetchUrl ?? initial?.fetchUrl ?? "");
  const [separatePush, setSeparatePush] = useState(!!remote?.pushUrl);
  const [pushUrl, setPushUrl] = useState(remote?.pushUrl ?? "");
  const [fetchNow, setFetchNow] = useState(true);
  const [pushLocal, setPushLocal] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element
      .querySelector<HTMLInputElement>(remote || !name ? "input" : "input[name=url]")
      ?.select();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  const newName = name.trim(),
    url = fetchUrl.trim(),
    push = separatePush ? pushUrl.trim() : "";
  const nameProblem =
    newName === remote?.name
      ? ""
      : !newName
        ? ""
        : invalidRemoteName(newName)
          ? t("remote.error.invalidName")
          : remotes.includes(newName)
            ? t("remote.error.nameTaken", { name: newName })
            : "";
  const urlProblem = [url, push].some((value) => value.startsWith("-"))
    ? t("remote.error.invalidUrl")
    : "";
  const problem = nameProblem || urlProblem;
  const unchanged =
    !!remote &&
    newName === remote.name &&
    url === remote.fetchUrl &&
    push === (remote.pushUrl ?? "");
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
          if (operation.current || busy || problem || !newName || !url || unchanged) return;
          operation.current = true;
          onBusyChange(true);
          setError("");
          try {
            if (remote)
              await invoke("repository_edit_remote", {
                path: repositoryPath,
                name: remote.name,
                newName,
                fetchUrl: url,
                pushUrl: push || null,
              });
            else
              await invoke("repository_add_remote", {
                path: repositoryPath,
                name: newName,
                fetchUrl: url,
                pushUrl: push || null,
              });
          } catch (cause) {
            setError(String(cause));
            operation.current = false;
            onBusyChange(false);
            onRefresh();
            return;
          }
          // The remote exists now: a failed fetch or push is reported without reopening the form.
          onClose();
          try {
            if (!remote && fetchNow)
              await invoke("repository_fetch", { path: repositoryPath, remote: newName });
            if (!remote && pushLocal)
              await invoke("repository_push_local_refs", {
                path: repositoryPath,
                remote: newName,
                skipHooks: gitPreferences().skipHooks,
              });
          } catch (cause) {
            onFollowUpError(String(cause));
          } finally {
            operation.current = false;
            onBusyChange(false);
            onRefresh();
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name={remote ? "square-pen" : "plus"} size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t(remote ? "remote.editTitle" : "remote.addTitle")}</h2>
            {remote ? (
              <p>
                <code>{remote.name}</code>
              </p>
            ) : (
              <p>{t("remote.addDescription")}</p>
            )}
          </div>
        </header>
        <fieldset disabled={busy}>
          <label className="dialog-field">
            {t("remote.name")}
            <input
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!nameProblem}
              placeholder="upstream"
            />
          </label>
          <label className="dialog-field">
            {t(separatePush ? "remote.fetchUrl" : "remote.url")}
            <input
              name="url"
              required
              value={fetchUrl}
              onChange={(event) => setFetchUrl(event.target.value)}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="https://… / git@…"
            />
          </label>
          <label className="reset-mode">
            <input
              type="checkbox"
              checked={separatePush}
              onChange={(event) => setSeparatePush(event.target.checked)}
            />
            <span>
              <strong>{t("remote.separatePushUrl")}</strong>
              <small>{t("remote.separatePushUrlHint")}</small>
            </span>
          </label>
          {separatePush && (
            <label className="dialog-field">
              {t("remote.pushUrl")}
              <input
                value={pushUrl}
                onChange={(event) => setPushUrl(event.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder={url || "git@…"}
              />
            </label>
          )}
          {!remote && (
            <>
              <label className="reset-mode">
                <input
                  type="checkbox"
                  checked={fetchNow}
                  onChange={(event) => setFetchNow(event.target.checked)}
                />
                <span>
                  <strong>{t("remote.fetchAfterAdd")}</strong>
                  <small>{t("remote.fetchAfterAddHint")}</small>
                </span>
              </label>
              <label className="reset-mode">
                <input
                  type="checkbox"
                  checked={pushLocal}
                  onChange={(event) => setPushLocal(event.target.checked)}
                />
                <span>
                  <strong>{t("remote.pushLocalRefs")}</strong>
                  <small>{t("remote.pushLocalRefsHint")}</small>
                </span>
              </label>
            </>
          )}
          {remote && newName !== remote.name && (
            <p className="dialog-note">
              <Icon name="info" size={14} />
              {t("remote.renameHint")}
            </p>
          )}
          {(problem || error) && (
            <p className="error" role="alert">
              {problem || message(error)}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button className="primary" disabled={!!problem || !newName || !url || unchanged}>
              {busy ? t("common.pleaseWait") : t(remote ? "common.save" : "remote.add")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}
