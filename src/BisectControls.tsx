import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import type { History } from "./HistoryGraph";
import { Icon } from "./WorkspaceControls";
import "./BisectControls.css";

export type BisectSession = {
  token: string;
  current: string;
  good: string;
  bad: string;
  hasGood: boolean;
  hasBad: boolean;
  noCheckout: boolean;
  result: string[];
  log: string;
};
export type BisectAction =
  "start" | "good" | "bad" | "skip" | "next" | "replay" | "finish" | "reset";
export type BisectSubmit = (action: BisectAction, options?: Record<string, unknown>) => void;
export type BisectView = {
  page: "start" | "replay" | "log" | "candidates" | "mark" | "run";
  ids?: string[];
};
type Controls = {
  submit: BisectSubmit;
  open: (view: BisectView) => void;
  reveal: (id: string) => void;
};

export function BisectBar({
  session,
  controls,
  busy,
  onWorktree,
  changesShown,
}: {
  session: BisectSession;
  controls: Controls;
  busy: boolean;
  onWorktree: () => void;
  changesShown: boolean;
}) {
  const { t } = useI18n();
  const { good, bad, current, result, hasGood, hasBad } = session;
  const terms = { good, bad };
  const title =
    result.length > 1
      ? t("bisect.ambiguous", { count: result.length })
      : result.length
        ? t("bisect.found", terms)
        : t("bisect.inProgress");
  const hint =
    !hasGood && !hasBad
      ? t("bisect.waitBoth", terms)
      : !hasGood
        ? t("bisect.waitGood", terms)
        : !hasBad
          ? t("bisect.waitBad", terms)
          : t("bisect.test");
  return (
    <section className="operation-bar bisect-bar" aria-label={title}>
      <span className="dialog-glyph">
        <Icon name="git-branch" size={14} />
      </span>
      <div className="operation-bar-text">
        <strong>
          {title}
          {result.length <= 1 && (
            <button className="bisect-id" onClick={() => controls.reveal(result[0] ?? current)}>
              {(result[0] ?? current).slice(0, 10)}
            </button>
          )}
        </strong>
        <p>
          {result.length ? t("bisect.return") : (session.noCheckout ? "BISECT_HEAD · " : "") + hint}
        </p>
      </div>
      <div className="operation-bar-actions">
        {!result.length && (
          <>
            <button className="bisect-good" disabled={busy} onClick={() => controls.submit("good")}>
              {good === "good" ? "Good" : good}
            </button>
            <button className="bisect-bad" disabled={busy} onClick={() => controls.submit("bad")}>
              {bad === "bad" ? "Bad" : bad}
            </button>
            <button disabled={busy} onClick={() => controls.submit("skip")}>
              {t("bisect.skip")}
            </button>
          </>
        )}
        {!changesShown && (
          <button disabled={busy} onClick={onWorktree}>
            {t("operation.showChanges")}
          </button>
        )}
        <button
          disabled={busy}
          onClick={() => controls.open({ page: result.length > 1 ? "candidates" : "log" })}
        >
          {t("bisect.details")}
        </button>
        <button
          className={result.length ? "primary" : ""}
          disabled={busy}
          onClick={() => controls.submit("reset")}
        >
          {t("bisect.stop")}
        </button>
      </div>
    </section>
  );
}

const split = (value: string) => value.trim().split(/\s+/).filter(Boolean);

export function BisectDialog({
  localChanges,
  canIsolate,
  showChanges,
  view,
  session,
  path,
  history,
  busy,
  error,
  close,
  submit,
  reveal,
  run,
}: {
  localChanges: number | null;
  canIsolate: boolean;
  showChanges: () => void;
  view: BisectView;
  session?: BisectSession | null;
  path: string;
  history: History | null;
  busy: boolean;
  error: string;
  close: () => void;
  submit: BisectSubmit;
  reveal: (id: string) => void;
  run: (command: string) => void;
}) {
  const { t, message } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [page, setPage] = useState(view.page);
  const [bad, setBad] = useState(
    view.ids && view.ids.length > 1 ? view.ids[view.ids.length - 1] : "HEAD",
  );
  const [good, setGood] = useState(
    view.ids?.slice(0, Math.max(1, view.ids.length - 1)).join(" ") ?? "",
  );
  const [separate, setSeparate] = useState(false);
  const [folder, setFolder] = useState(() => path?.replace(/[\\/]+$/, "") + "-bisect");
  const [manual, setManual] = useState(false);
  const [noCheckout, setNoCheckout] = useState(false);
  const [firstParent, setFirstParent] = useState(false);
  const [terms, setTerms] = useState(["good", "bad"]);
  const [paths, setPaths] = useState("");
  const [log, setLog] = useState("");
  const [revisions, setRevisions] = useState(view.ids?.join(" ") ?? "");
  const [destination, setDestination] = useState("");
  const [command, setCommand] = useState("");
  const [candidates, setCandidates] = useState<string[] | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (page !== "candidates" || !session) return;
    let active = true;
    setCandidates(null);
    if (session.result.length) {
      setCandidates(session.result);
      return;
    }
    invoke<string>("bisect_visualize", { path })
      .then((value) => {
        if (active) setCandidates(value.trim().split("\n").filter(Boolean));
      })
      .catch((cause) => {
        if (active) setProblem(String(cause));
      });
    return () => {
      active = false;
    };
  }, [page, session?.token, path]);
  const ready = session?.hasGood && session.hasBad;
  const tabs = session
    ? (["log", "candidates", "mark", "run"] as const)
    : (["start", "replay"] as const);
  const mayCheckout = page === "replay" || (page === "start" && !noCheckout);
  const isolated = mayCheckout && separate && canIsolate;
  const worktree = isolated ? folder.trim() : undefined;
  const canStart = manual || (bad.trim() && good.trim());
  function select(id: string) {
    close();
    reveal(id);
  }
  return (
    <dialog
      ref={dialog}
      className="git-dialog bisect-dialog"
      aria-labelledby={title}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header className="dialog-header">
        <span className="dialog-glyph">
          <Icon name="git-branch" size={14} />
        </span>
        <h2 id={title}>{t(session ? "bisect.inProgress" : "bisect.start")}</h2>
      </header>
      <fieldset disabled={busy}>
        <div className="bisect-tabs">
          {tabs.map((tab) => (
            <button
              key={tab}
              aria-pressed={page === tab}
              disabled={
                (!ready && (tab === "candidates" || tab === "run")) ||
                (!!session?.result.length && (tab === "run" || tab === "mark"))
              }
              onClick={() => {
                setProblem("");
                setPage(tab);
              }}
            >
              {t(`bisect.${tab}`)}
            </button>
          ))}
        </div>
        <datalist id={title + "-refs"}>
          {history?.commits.slice(0, 500).map((commit) => (
            <option key={commit.id} value={commit.id}>
              {commit.subject}
            </option>
          ))}
        </datalist>
        {page === "start" && (
          <>
            <p>{t("bisect.explain")}</p>
            {!manual && (
              <>
                <label>
                  {t("bisect.badRef")}
                  <input
                    list={title + "-refs"}
                    value={bad}
                    onChange={(e) => setBad(e.target.value)}
                  />
                </label>
                <label>
                  {t("bisect.goodRef")}
                  <input
                    autoFocus
                    list={title + "-refs"}
                    value={good}
                    placeholder="v1.0.0"
                    onChange={(e) => setGood(e.target.value)}
                  />
                </label>
              </>
            )}
            <label className="bisect-check">
              <input
                type="checkbox"
                checked={manual}
                onChange={(e) => setManual(e.target.checked)}
              />
              {t("bisect.manual")}
            </label>
            <details>
              <summary>{t("bisect.advanced")}</summary>
              <label className="bisect-check">
                <input
                  type="checkbox"
                  checked={firstParent}
                  onChange={(e) => setFirstParent(e.target.checked)}
                />
                {t("bisect.firstParent")}
              </label>
              <label className="bisect-check">
                <input
                  type="checkbox"
                  checked={noCheckout}
                  onChange={(e) => setNoCheckout(e.target.checked)}
                />
                {t("bisect.noCheckout")}
              </label>
              <div className="bisect-terms">
                {terms.map((term, i) => (
                  <label key={i}>
                    {t(i ? "bisect.badTerm" : "bisect.goodTerm")}
                    <input
                      value={term}
                      onChange={(e) =>
                        setTerms(terms.map((old, n) => (n === i ? e.target.value : old)))
                      }
                    />
                  </label>
                ))}
              </div>
              <label>
                {t("bisect.paths")}
                <textarea rows={2} value={paths} onChange={(e) => setPaths(e.target.value)} />
              </label>
            </details>
          </>
        )}
        {page === "replay" && (
          <label>
            {t("bisect.replayHint")}
            <input
              type="file"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file) {
                  try {
                    if (file.size > 2000000) throw new Error(t("bisect.invalidLog"));
                    setLog(await file.text());
                  } catch (cause) {
                    setProblem(String(cause));
                  }
                }
              }}
            />
            <textarea
              rows={9}
              spellCheck={false}
              value={log}
              onChange={(e) => setLog(e.target.value)}
            />
          </label>
        )}
        {page === "log" && session && (
          <>
            <p>
              {session.good} / {session.bad} · {session.noCheckout ? "BISECT_HEAD" : "HEAD"}{" "}
              <code>{session.current.slice(0, 10)}</code>
            </p>
            <textarea
              readOnly
              aria-label={t("bisect.log")}
              rows={11}
              value={session.log}
              onFocus={(e) => e.target.select()}
            />
            <details>
              <summary>{t("bisect.finish")}</summary>
              <label>
                {t("bisect.finishHint")}
                <input
                  list={title + "-refs"}
                  value={destination}
                  placeholder="HEAD"
                  onChange={(e) => setDestination(e.target.value)}
                />
              </label>
              <button
                disabled={!destination.trim()}
                onClick={() => submit("finish", { revisions: [destination.trim()] })}
              >
                {t("bisect.finish")}
              </button>
            </details>
          </>
        )}
        {page === "mark" && (
          <label>
            {t("bisect.markHint")}
            <input
              list={title + "-refs"}
              value={revisions}
              placeholder="HEAD~3"
              onChange={(e) => setRevisions(e.target.value)}
            />
          </label>
        )}
        {page === "candidates" &&
          (candidates ? (
            <div className="bisect-list">
              <p>
                {candidates.length > 500
                  ? t("bisect.limited")
                  : t("bisect.count", { count: candidates.length })}
              </p>
              {candidates.slice(0, 500).map((line) => {
                const [id, ...subject] = line.split(" ");
                return (
                  <button key={id} onClick={() => select(id)}>
                    <code>{id.slice(0, 10)}</code>
                    {subject.join(" ") || history?.commits.find((c) => c.id === id)?.subject}
                  </button>
                );
              })}
            </div>
          ) : (
            !problem && <p>{t("common.loading")}</p>
          ))}
        {page === "run" && (
          <>
            <p>{t("bisect.runHint")}</p>
            <label>
              git bisect run
              <input
                autoFocus
                placeholder="npm test"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
              />
            </label>
          </>
        )}
        {mayCheckout && (
          <>
            {!!localChanges && (
              <p className="dialog-note is-warning">{t("bisect.dirty", { count: localChanges })}</p>
            )}
            {canIsolate && (
              <label className="bisect-check">
                <input
                  type="checkbox"
                  checked={separate}
                  onChange={(e) => setSeparate(e.target.checked)}
                />
                {t("bisect.isolate")}
              </label>
            )}
            {isolated && (
              <label>
                {t("bisect.folder")}
                <input value={folder} onChange={(e) => setFolder(e.target.value)} />
                <span>{t("bisect.kept")}</span>
              </label>
            )}
          </>
        )}
        {(problem || error) && (
          <p className="error" role="alert">
            {message(problem || error)}
          </p>
        )}
        <footer>
          {mayCheckout && !!localChanges && (
            <button onClick={showChanges}>{t("operation.showChanges")}</button>
          )}
          <button onClick={close}>{t("common.close")}</button>
          {page === "start" && (
            <button
              className="primary"
              disabled={!canStart || (isolated && !worktree)}
              onClick={() =>
                submit("start", {
                  worktree,
                  good: manual ? [] : split(good),
                  bad: manual ? "" : bad.trim(),
                  firstParent,
                  noCheckout,
                  terms: terms.join(" ") === "good bad" ? [] : terms,
                  paths: paths.split("\n").filter(Boolean),
                })
              }
            >
              {t("bisect.start")}
            </button>
          )}
          {page === "replay" && (
            <button
              className="primary"
              disabled={!log.trim() || (isolated && !worktree)}
              onClick={() => submit("replay", { log, worktree })}
            >
              {t("bisect.replay")}
            </button>
          )}
          {page === "log" && session && (
            <>
              <button
                onClick={() =>
                  void navigator.clipboard
                    .writeText(session.log)
                    .catch((e) => setProblem(String(e)))
                }
              >
                {t("bisect.copy")}
              </button>
              {ready && !session.result.length && (
                <button onClick={() => submit("next")}>{t("bisect.next")}</button>
              )}
            </>
          )}
          {page === "mark" &&
            session &&
            (["good", "bad", "skip"] as const).map((action) => (
              <button
                key={action}
                disabled={!revisions.trim() || (action === "bad" && split(revisions).length > 1)}
                onClick={() => submit(action, { revisions: split(revisions) })}
              >
                {action === "skip" ? t("bisect.skip") : session[action]}
              </button>
            ))}
          {page === "run" && (
            <button
              className="primary"
              disabled={!command.trim() || /[\x00-\x1f\x7f]/.test(command)}
              onClick={() => {
                close();
                run("git bisect run " + command.trim());
              }}
            >
              {t("bisect.prepare")}
            </button>
          )}
        </footer>
      </fieldset>
    </dialog>
  );
}
