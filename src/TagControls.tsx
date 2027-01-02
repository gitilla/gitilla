import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { requestUndo } from "./UndoControls";
import { invoke } from "@tauri-apps/api/core";
import { Menu, type MenuOptions } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { toWindowPoint } from "./zoom";
import type { History } from "./HistoryGraph";
import type { Command } from "./CommandPalette";
import { gitPreferences } from "./gitPreferences";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import "./RepositoryDialogs.css";

// Tags: create, annotate, push, delete and reveal in the graph.
export type TagRequest =
  | { action: "create"; commit: string }
  | { action: "edit"; name: string }
  | { action: "push"; name: string | null }
  | { action: "delete"; name: string };
type TagDetails = {
  name: string;
  target: string;
  annotated: boolean;
  message: string;
  tagger: string | null;
  date: number | null;
};
type TagRemotes = { remotes: string[]; defaultRemote: string | null };
type DialogProps = {
  repositoryPath: string;
  busy: boolean;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onRefresh: () => void;
};

// Runs one tag operation behind the shared guard, so it never overlaps another Git operation from the UI.
async function guarded(
  props: DialogProps,
  setError: (error: string) => void,
  task: () => Promise<void>,
) {
  if (props.operation.current || props.busy) return;
  props.operation.current = true;
  props.onBusyChange(true);
  setError("");
  let done = false;
  try {
    await task();
    done = true;
  } catch (cause) {
    setError(String(cause));
  } finally {
    props.operation.current = false;
    props.onBusyChange(false);
    props.onRefresh();
  }
  if (done) props.onClose();
}

function useModal(onCancel: () => void, operation: { current: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    // showModal moves focus itself; destructive dialogs mark Cancel so it reliably gets it.
    element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  return {
    ref: dialog,
    onCancel: (event: { preventDefault(): void }) => {
      event.preventDefault();
      if (!operation.current) onCancel();
    },
    onKeyDown: (event: { stopPropagation(): void }) => event.stopPropagation(),
  };
}

export function TagDialog({
  request,
  ...props
}: DialogProps & {
  request: { action: "create"; commit: string } | { action: "edit"; name: string };
}) {
  const { t, message, locale } = useI18n();
  const titleId = useId();
  const modal = useModal(props.onClose, props.operation);
  const editing = request.action === "edit";
  const [details, setDetails] = useState<TagDetails | null>(null);
  const [name, setName] = useState(editing ? request.name : "");
  const [annotated, setAnnotated] = useState(editing);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!editing) return;
    let current = true;
    invoke<TagDetails>("repository_tag", { path: props.repositoryPath, name: request.name }).then(
      (result) => {
        if (current) {
          setDetails(result);
          setText(result.message);
        }
      },
      (cause) => {
        if (current) setError(String(cause));
      },
    );
    return () => {
      current = false;
    };
  }, []);
  const commit = editing ? (details?.target ?? null) : request.commit;
  const title = !editing
    ? t("tag.create")
    : details?.annotated === false
      ? t("tag.annotateTitle", { name })
      : t("tag.editMessageTitle", { name });
  const submit = () =>
    guarded(props, setError, async () => {
      if (!commit) return;
      await invoke("repository_create_tag", {
        path: props.repositoryPath,
        commit,
        name: name.trim(),
        message: annotated ? text : "",
        replace: editing,
      });
      showToast({
        text: t(editing ? "tag.messageSaved" : "tag.created", { name: name.trim() }),
        action: {
          label: "undo.undo",
          run: () => requestUndo(props.repositoryPath, editing ? "tag-edit" : "tag"),
        },
      });
    });
  return (
    <dialog {...modal} className="git-dialog tag-dialog" aria-labelledby={titleId}>
      <form
        aria-busy={props.busy}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="tag" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{title}</h2>
            <p>
              {t("tag.onCommit")} <code>{commit?.slice(0, 8) ?? "…"}</code>
            </p>
          </div>
        </header>
        <fieldset disabled={props.busy || (editing && !details)}>
          {!editing && (
            <label className="dialog-field">
              {t("tag.name")}
              <input
                autoFocus
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="v1.0.0"
              />
            </label>
          )}
          {!editing && (
            <div className="reset-modes" role="radiogroup" aria-label={t("tag.kind")}>
              {(
                [
                  [false, "tag.lightweight", "tag.lightweightHint"],
                  [true, "tag.annotated", "tag.annotatedHint"],
                ] as const
              ).map(([value, label, hint]) => (
                <label key={label} className="reset-mode">
                  <input
                    type="radio"
                    name="tag-kind"
                    checked={annotated === value}
                    onChange={() => setAnnotated(value)}
                  />
                  <span>
                    <strong>{t(label)}</strong>
                    <small>{t(hint)}</small>
                  </span>
                </label>
              ))}
            </div>
          )}
          {annotated && (
            <label className="dialog-field">
              {t("tag.message")}
              <textarea
                autoFocus={editing}
                required
                rows={5}
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={t("tag.messagePlaceholder")}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
            </label>
          )}
          {details?.annotated && details.tagger && (
            <p className="dialog-note">
              <Icon name="info" size={14} />
              {t("tag.taggedBy", {
                tagger: details.tagger,
                date: details.date
                  ? new Intl.DateTimeFormat(locale, {
                      dateStyle: "long",
                      timeStyle: "short",
                    }).format(details.date * 1000)
                  : "",
              })}
            </p>
          )}
          {editing && (
            <p className="dialog-note is-warning">
              <Icon name="info" size={14} />
              {t("tag.editNote")}
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" onClick={props.onClose}>
              {t("common.cancel")}
            </button>
            <button
              className="primary"
              disabled={!commit || !name.trim() || (annotated && !text.trim())}
            >
              {props.busy ? t("common.pleaseWait") : editing ? t("common.save") : t("tag.create")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

function useRemotes(repositoryPath: string, setError: (error: string) => void) {
  const [remotes, setRemotes] = useState<TagRemotes | null>(null);
  useEffect(() => {
    let current = true;
    invoke<TagRemotes>("repository_tag_remotes", { path: repositoryPath }).then(
      (result) => {
        if (current) setRemotes(result);
      },
      (cause) => {
        if (current) setError(String(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [repositoryPath]);
  return remotes;
}

export function PushTagsDialog({
  name,
  count,
  ...props
}: DialogProps & { name: string | null; count: number }) {
  const { t, message } = useI18n();
  const titleId = useId();
  const modal = useModal(props.onClose, props.operation);
  const [error, setError] = useState("");
  const remotes = useRemotes(props.repositoryPath, setError);
  const [remote, setRemote] = useState("");
  const [all, setAll] = useState(name === null);
  const [force, setForce] = useState(false);
  useEffect(() => {
    if (remotes?.defaultRemote) setRemote(remotes.defaultRemote);
  }, [remotes]);
  const submit = () =>
    guarded(props, setError, async () => {
      await invoke("repository_push_tags", {
        path: props.repositoryPath,
        remote,
        names: all || !name ? [] : [name],
        force,
        skipHooks: gitPreferences().skipHooks,
      });
      showToast({
        text:
          all || !name ? t("tag.push.done", { remote }) : t("tag.push.doneOne", { name, remote }),
      });
    });
  return (
    <dialog {...modal} className="git-dialog tag-dialog" aria-labelledby={titleId}>
      <form
        aria-busy={props.busy}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="arrow-up-from-line" size={14} />
          </span>
          <div>
            <h2 id={titleId}>
              {name && !all ? t("tag.push.title", { name }) : t("tag.push.titleAll")}
            </h2>
            <p>{t("tag.push.hint")}</p>
          </div>
        </header>
        <fieldset disabled={props.busy || !remotes}>
          {remotes && !remotes.remotes.length && (
            <p className="dialog-note is-warning">
              <Icon name="info" size={14} />
              {t("tag.noRemotes")}
            </p>
          )}
          {!!remotes?.remotes.length && (
            <label className="dialog-field">
              Remote
              <select autoFocus value={remote} onChange={(event) => setRemote(event.target.value)}>
                {remotes.remotes.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
          )}
          {name && (
            <div className="dialog-segments" role="group" aria-label={t("tag.push.scope")}>
              <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>
                {t("tag.push.onlyThis", { name })}
              </button>
              <button type="button" aria-pressed={all} onClick={() => setAll(true)}>
                {t("tag.push.all", { count })}
              </button>
            </div>
          )}
          <label className="reset-mode is-danger">
            <input
              type="checkbox"
              checked={force}
              onChange={(event) => setForce(event.target.checked)}
            />
            <span>
              <strong>{t("tag.push.force")}</strong>
              <small>{t("tag.push.forceHint")}</small>
            </span>
          </label>
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" onClick={props.onClose}>
              {t("common.cancel")}
            </button>
            <button className={force ? "dialog-danger" : "primary"} disabled={!remote}>
              {props.busy ? t("common.pleaseWait") : t("push.title")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

export function DeleteTagDialog({
  name,
  target,
  ...props
}: DialogProps & { name: string; target: string | null }) {
  const { t, message } = useI18n();
  const titleId = useId();
  const modal = useModal(props.onClose, props.operation);
  const [error, setError] = useState("");
  const remotes = useRemotes(props.repositoryPath, setError);
  const [scope, setScope] = useState<"local" | "remote" | "all">("local");
  const [remote, setRemote] = useState("");
  useEffect(() => {
    if (remotes?.defaultRemote) setRemote(remotes.defaultRemote);
  }, [remotes]);
  const list = remotes?.remotes ?? [];
  const chosen = scope === "local" ? [] : scope === "all" ? list : [remote];
  const submit = () =>
    guarded(props, setError, async () => {
      await invoke("repository_delete_tag", {
        path: props.repositoryPath,
        name,
        remotes: chosen,
        confirmed: true,
      });
      showToast({ text: t("tag.delete.done", { name }) });
    });
  const option = (value: typeof scope, label: string, hint: ReactNode) => (
    <label className={`reset-mode${value === "local" ? "" : " is-danger"}`}>
      <input
        type="radio"
        name="tag-delete-scope"
        checked={scope === value}
        onChange={() => setScope(value)}
      />
      <span>
        <strong>{label}</strong>
        <small>{hint}</small>
      </span>
    </label>
  );
  return (
    <dialog {...modal} className="git-dialog tag-dialog" aria-labelledby={titleId}>
      <form
        aria-busy={props.busy}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="trash-2" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("tag.delete.title", { name })}</h2>
            {target && (
              <p>
                {t("tag.onCommit")} <code>{target.slice(0, 8)}</code>
              </p>
            )}
          </div>
        </header>
        <fieldset disabled={props.busy || !remotes}>
          <div className="reset-modes" role="radiogroup" aria-label={t("tag.delete.scope")}>
            {option("local", t("tag.delete.localOnly"), t("tag.delete.localOnlyHint"))}
            {list.length > 0 &&
              option("remote", t("tag.delete.oneRemote"), t("tag.delete.oneRemoteHint"))}
            {list.length > 1 &&
              option(
                "all",
                t("tag.delete.allRemotes"),
                t("tag.delete.allRemotesHint", { remotes: list.join(", ") }),
              )}
          </div>
          {scope === "remote" && (
            <label className="dialog-field">
              Remote
              <select value={remote} onChange={(event) => setRemote(event.target.value)}>
                {list.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
          )}
          {scope !== "local" && (
            <p className="dialog-note is-warning">
              <Icon name="info" size={14} />
              {t("tag.delete.remoteWarning")}
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" data-autofocus onClick={props.onClose}>
              {t("common.cancel")}
            </button>
            <button className="dialog-danger" disabled={scope === "remote" && !remote}>
              {props.busy ? t("common.pleaseWait") : t("common.delete")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

export default function useTags({
  repositoryPath,
  history,
  disabled,
  operation,
  busy,
  onBusyChange,
  onRefresh,
  onReveal,
  onCheckout,
}: {
  repositoryPath: string;
  history: History | null;
  disabled: boolean;
  operation: { current: boolean };
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
  onReveal: (commit: string) => void;
  onCheckout?: (name: string) => void;
}) {
  const { t } = useI18n();
  const [request, setRequest] = useState<TagRequest | null>(null);
  const tags = history?.refs.filter((reference) => reference.kind === "tag") ?? [];
  // The graph loads a commit beyond its page by itself; with everything loaded, a missing one is on a hidden branch.
  const reveal = (name: string) => {
    const tag = tags.find((reference) => reference.name === name);
    if (!tag) return;
    if (history?.hasMore || history?.commits.some((commit) => commit.id === tag.target))
      onReveal(tag.target);
    else showToast({ text: t("tag.revealNotInGraph", { name }) });
  };
  const menuItems = (name: string): NonNullable<MenuOptions["items"]> => {
    const annotated = tags.find((reference) => reference.name === name)?.annotated;
    return [
      { id: "reveal-tag", text: t("tag.menu.reveal"), action: () => reveal(name) },
      {
        id: "checkout-tag",
        text: t("tag.menu.checkout"),
        enabled: Boolean(onCheckout),
        action: () => onCheckout?.(name),
      },
      { item: "Separator" },
      {
        id: "edit-tag",
        text: t(annotated ? "tag.menu.editMessage" : "tag.menu.annotate"),
        enabled: !disabled,
        action: () => setRequest({ action: "edit", name }),
      },
      {
        id: "push-tag",
        text: t("tag.menu.push"),
        enabled: !disabled,
        action: () => setRequest({ action: "push", name }),
      },
      {
        id: "push-all-tags",
        text: t("tag.menu.pushAll"),
        enabled: !disabled,
        action: () => setRequest({ action: "push", name: null }),
      },
      { item: "Separator" },
      {
        id: "delete-tag",
        text: t("tag.menu.delete"),
        enabled: !disabled,
        action: () => setRequest({ action: "delete", name }),
      },
    ];
  };
  const popup = (items: NonNullable<MenuOptions["items"]>, x: number, y: number) =>
    void Menu.new({ items })
      .then((menu) => menu.popup(new LogicalPosition(...toWindowPoint(x, y))))
      .catch((cause) => showToast({ text: String(cause), error: true }));
  const props: DialogProps = {
    repositoryPath,
    busy,
    operation,
    onBusyChange,
    onRefresh,
    onClose: () => setRequest(null),
  };
  const commands: Command[] = [
    {
      id: "push-all-tags",
      label: t("tag.menu.pushAll"),
      icon: "tag",
      disabled: disabled || !tags.length,
      run: () => setRequest({ action: "push", name: null }),
    },
  ];
  return {
    create: (commit: string) => {
      if (!disabled) setRequest({ action: "create", commit });
    },
    edit: (name: string) => {
      if (!disabled) setRequest({ action: "edit", name });
    },
    remove: (name: string) => {
      if (!disabled) setRequest({ action: "delete", name });
    },
    reveal,
    commands,
    showMenu: (name: string, x: number, y: number) => popup(menuItems(name), x, y),
    showSectionMenu: (event: MouseEvent) => {
      event.preventDefault();
      popup(
        [
          {
            id: "push-all-tags",
            text: t("tag.menu.pushAll"),
            enabled: !disabled && tags.length > 0,
            action: () => setRequest({ action: "push", name: null }),
          },
        ],
        event.clientX,
        event.clientY,
      );
    },
    dialog:
      request === null ? null : request.action === "create" || request.action === "edit" ? (
        <TagDialog key={JSON.stringify(request)} request={request} {...props} />
      ) : request.action === "push" ? (
        <PushTagsDialog name={request.name} count={tags.length} {...props} />
      ) : (
        <DeleteTagDialog
          name={request.name}
          target={tags.find((reference) => reference.name === request.name)?.target ?? null}
          {...props}
        />
      ),
  };
}
