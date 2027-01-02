import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { setCredentialPrompt, type CredentialRequest } from "./gitCredentials";
import "./RepositoryDialogs.css";

type Pending = { request: CredentialRequest; resolve: (provided: boolean) => void };

/** Asks for the HTTPS credentials a network command needs; mounted once for the whole app. */
export default function GitCredentialsDialog() {
  const [pending, setPending] = useState<Pending | null>(null);
  useEffect(() => {
    setCredentialPrompt(
      (request) => new Promise<boolean>((resolve) => setPending({ request, resolve })),
    );
    return () => setCredentialPrompt(null);
  }, []);
  if (!pending) return null;
  return (
    <CredentialsForm
      request={pending.request}
      onDone={(provided) => {
        pending.resolve(provided);
        setPending(null);
      }}
    />
  );
}

function CredentialsForm({
  request,
  onDone,
}: {
  request: CredentialRequest;
  onDone: (provided: boolean) => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [username, setUsername] = useState(request.username);
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element
      .querySelector<HTMLInputElement>(request.username ? "input[type=password]" : "input")
      ?.focus();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, [request.username]);
  const host = request.origin.replace(/^https?:\/\//, "");
  return (
    <dialog
      ref={dialog}
      className="git-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onDone(false);
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        aria-busy={busy}
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || !username || !password) return;
          setBusy(true);
          setError("");
          try {
            await invoke("git_credentials_save", {
              origin: request.origin,
              username,
              password,
              remember,
            });
            onDone(true);
          } catch (cause) {
            setError(String(cause));
            setBusy(false);
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="lock" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("credentials.title", { host })}</h2>
            <p>
              <code>{request.origin}</code>
            </p>
          </div>
        </header>
        <fieldset disabled={busy}>
          {request.rejected ? (
            <p className="dialog-note is-warning">
              <Icon name="info" size={14} />
              {t("credentials.rejectedNotice")}
            </p>
          ) : (
            <p className="dialog-note">
              <Icon name="info" size={14} />
              {t("credentials.description")}
            </p>
          )}
          <label className="dialog-field">
            {t("credentials.username")}
            <input
              required
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              autoCapitalize="off"
              spellCheck={false}
            />
          </label>
          <label className="dialog-field">
            {t("credentials.password")}
            <input
              required
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </label>
          <label className="reset-mode">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
            />
            <span>
              <strong>{t("credentials.remember")}</strong>
              <small>{t("credentials.rememberHint")}</small>
            </span>
          </label>
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" onClick={() => onDone(false)}>
              {t("common.cancel")}
            </button>
            <button className="primary" disabled={!username || !password}>
              {busy ? t("common.pleaseWait") : t("credentials.signIn")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}
