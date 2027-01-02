import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import ConfirmDialog from "./ConfirmDialog";
import "./GitCredentialSettings.css";

// Mirrors `StoredCredential` in src-tauri/src/credentials.rs. Passwords never reach the frontend.
export type StoredCredential = {
  origin: string;
  username: string | null;
  store: "helper" | "keychain" | "session" | "missing";
  helper: string | null;
  repositories: string[];
};
type Check = { state: "busy" } | { state: "ok" } | { state: "error"; text: string };

const hostOf = (origin: string) => origin.replace(/^https?:\/\//, "");

/** HTTPS logins of the servers the known repositories use: who is saved, where, and the tools to check, change or forget them. */
export default function GitCredentialSettings({ repositoryPaths }: { repositoryPaths: string[] }) {
  const { t, message } = useI18n();
  const [credentials, setCredentials] = useState<StoredCredential[] | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<StoredCredential | null>(null);
  const [busy, setBusy] = useState(false);
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const pathsKey = repositoryPaths.join("\n");
  const load = useCallback(async () => {
    try {
      const list = await invoke<StoredCredential[]>("git_credentials_list", {
        paths: pathsKey ? pathsKey.split("\n") : [],
      });
      if (mounted.current) {
        setCredentials(list);
        setError("");
      }
    } catch (cause) {
      if (mounted.current) {
        setCredentials([]);
        setError(String(cause));
      }
    }
  }, [pathsKey]);
  useEffect(() => {
    void load();
  }, [load]);

  async function verify(credential: StoredCredential) {
    setChecks((value) => ({ ...value, [credential.origin]: { state: "busy" } }));
    try {
      // A refused login opens the sign-in dialog, and the check runs again with what is typed there.
      await invoke("git_credentials_verify", { origin: credential.origin, paths: repositoryPaths });
      if (mounted.current)
        setChecks((value) => ({ ...value, [credential.origin]: { state: "ok" } }));
    } catch (cause) {
      if (mounted.current)
        setChecks((value) => ({
          ...value,
          [credential.origin]: { state: "error", text: message(String(cause)) },
        }));
    }
    void load();
  }
  async function remove(credential: StoredCredential) {
    setBusy(true);
    try {
      await invoke("git_credentials_remove", {
        origin: credential.origin,
        username: credential.username,
      });
      setRemoving(null);
      setChecks(({ [credential.origin]: _, ...rest }) => rest);
      await load();
    } catch (cause) {
      setError(String(cause));
      setRemoving(null);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const storeLabel = (credential: StoredCredential) =>
    credential.store === "helper"
      ? t("credentialSettings.store.helper", { helper: credential.helper ?? "" })
      : credential.store === "keychain"
        ? t("credentialSettings.store.keychain")
        : credential.store === "session"
          ? t("credentialSettings.store.session")
          : t("credentialSettings.store.missing");
  const checkBadge = (credential: StoredCredential) => {
    const check = checks[credential.origin];
    if (!check) return null;
    if (check.state === "busy")
      return (
        <span className="credential-check" role="status">
          {t("credentialSettings.verifying")}
        </span>
      );
    if (check.state === "ok")
      return (
        <span className="credential-check is-ok" role="status">
          <Icon name="check" size={12} />
          {t("credentialSettings.verified")}
        </span>
      );
    return (
      <span className="credential-check is-error" role="alert" title={check.text}>
        <Icon name="info" size={12} />
        {check.text}
      </span>
    );
  };
  const actions = (credential: StoredCredential) => {
    const checking = checks[credential.origin]?.state === "busy";
    const button = (
      icon: string,
      label: string,
      onClick: () => void,
      disabled = false,
      danger = false,
    ) => (
      <button
        type="button"
        className={danger ? "credential-danger" : undefined}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon name={icon} size={13} />
        {label}
      </button>
    );
    return (
      <>
        {credential.repositories.length > 0 &&
          button(
            "refresh-cw",
            t("credentialSettings.verify"),
            () => void verify(credential),
            checking,
          )}
        {button(
          credential.store === "missing" ? "plus" : "square-pen",
          t(credential.store === "missing" ? "credentialSettings.add" : "credentialSettings.edit"),
          () => setEditing(credential.origin),
        )}
        {credential.store !== "missing" &&
          button(
            "trash-2",
            t("credentialSettings.remove"),
            () => setRemoving(credential),
            false,
            true,
          )}
      </>
    );
  };
  const editor = (credential: StoredCredential) => (
    <CredentialEditor
      key={credential.origin}
      credential={credential}
      onCancel={() => setEditing(null)}
      onSaved={() => {
        setEditing(null);
        setChecks(({ [credential.origin]: _, ...rest }) => rest);
        void load();
      }}
    />
  );
  const repositories = (credential: StoredCredential) =>
    credential.repositories.length
      ? t("credentialSettings.usedBy", { names: credential.repositories.join(", ") })
      : t("credentialSettings.usedByNone");

  const list = credentials ?? [];
  return (
    <section className="credential-settings" aria-labelledby="credential-settings-title">
      <div className="settings-page-heading">
        <h3 id="credential-settings-title">{t("credentialSettings.title")}</h3>
        <p>{t("credentialSettings.description")}</p>
      </div>
      {credentials === null ? (
        <p className="credential-empty" role="status">
          {t("common.pleaseWait")}
        </p>
      ) : !list.length ? (
        <p className="credential-empty">{t("credentialSettings.empty")}</p>
      ) : (
        <div className="credential-list">
          {list.map((credential) => (
            <article
              className={`credential-card${credential.store === "missing" ? " is-missing" : ""}`}
              key={credential.origin}
            >
              <div className="credential-card-main">
                <span className="credential-glyph">
                  <Icon name={credential.store === "missing" ? "lock-open" : "lock"} size={15} />
                </span>
                <div className="credential-identity">
                  <strong>{hostOf(credential.origin)}</strong>
                  <span>
                    {credential.username ? (
                      <>
                        <Icon name="user-round" size={12} />
                        {credential.username}
                      </>
                    ) : (
                      t("credentialSettings.noLogin")
                    )}
                    <span className={`credential-store store-${credential.store}`}>
                      {storeLabel(credential)}
                    </span>
                  </span>
                  <small>{repositories(credential)}</small>
                </div>
                <div className="credential-actions">{actions(credential)}</div>
              </div>
              {checkBadge(credential)}
              {editing === credential.origin && editor(credential)}
            </article>
          ))}
        </div>
      )}
      <p className="credential-hint">{t("credentialSettings.hint")}</p>
      {error && (
        <p className="credential-error" role="alert">
          {message(error)}
        </p>
      )}
      {removing && (
        <ConfirmDialog
          title={t("credentialSettings.removeTitle", { host: hostOf(removing.origin) })}
          description={t(
            removing.store === "helper"
              ? "credentialSettings.removeHelperDescription"
              : "credentialSettings.removeDescription",
            { username: removing.username ?? "", helper: removing.helper ?? "" },
          )}
          confirm={t("credentialSettings.remove")}
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() => void remove(removing)}
        />
      )}
    </section>
  );
}

function CredentialEditor({
  credential,
  onCancel,
  onSaved,
}: {
  credential: StoredCredential;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { t, message } = useI18n();
  const [username, setUsername] = useState(credential.username ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="credential-editor"
      aria-busy={busy}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !username || !password) return;
        setBusy(true);
        setError("");
        try {
          await invoke("git_credentials_update", {
            origin: credential.origin,
            previous: credential.username,
            username,
            password,
          });
          onSaved();
        } catch (cause) {
          setError(String(cause));
          setBusy(false);
        }
      }}
    >
      <h4>
        {t(
          credential.store === "missing"
            ? "credentialSettings.addTitle"
            : "credentialSettings.editTitle",
          { host: hostOf(credential.origin) },
        )}
      </h4>
      <fieldset disabled={busy}>
        <label>
          {t("credentials.username")}
          <input
            autoFocus={!credential.username}
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="username"
            autoCapitalize="off"
            spellCheck={false}
          />
        </label>
        <label>
          {t("credentials.password")}
          <input
            autoFocus={!!credential.username}
            required
            type="password"
            value={password}
            placeholder={
              credential.store === "missing" ? "" : t("credentialSettings.newPasswordPlaceholder")
            }
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
          />
        </label>
        <p>
          {t(
            credential.helper
              ? "credentialSettings.saveHelperHint"
              : "credentialSettings.saveKeychainHint",
            { helper: credential.helper ?? "" },
          )}
        </p>
        {error && (
          <p className="credential-error" role="alert">
            {message(error)}
          </p>
        )}
        <div className="credential-editor-actions">
          <button type="button" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="primary" disabled={!username || !password}>
            {busy ? t("common.pleaseWait") : t("credentialSettings.save")}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
