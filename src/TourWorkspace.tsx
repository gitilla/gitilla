import { REPO_MAIN } from "./demoRepository";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { applyTheme, savedTheme } from "./themes";
import { I18nProvider, useI18n } from "./i18n";
import { defaultEditorPreferences } from "./editorPreferences";
import { FileViewProvider } from "./FileViewPreferences";
import RepositoryWorkspace from "./RepositoryWorkspace";
import Toasts, { dismissToast, showToast } from "./Toasts";
import "./App.css";
import "./themes.css";

const frame = window.frameElement!;
const noop = () => {};
applyTheme(savedTheme());
localStorage.setItem(
  "gitilla.layout:" + REPO_MAIN,
  JSON.stringify({ authorPhotos: false, sections: { "refs:local": true } }),
);

// Preload all lazy workspace panels as soon as the tour boots so switching steps
// never pauses on a blank Suspense screen.
void Promise.all([
  import("./DiffPanel"),
  import("./IssuesPanel"),
  import("./WorkflowsPanel"),
  import("./GitLabPipelines"),
]);

// Lock pointer events to only the controls explicitly whitelisted for the active tour step,
// visually highlight clickable targets, and drive calm stage transitions on a tour-owned wrapper.
const lockStyle = document.createElement("style");
lockStyle.textContent = `
  body.tour-sandbox-lock * {
    pointer-events: none !important;
  }
  body.tour-sandbox-lock [data-tour-scroll] {
    pointer-events: auto !important;
  }
  body.tour-sandbox-lock [data-tour-allow],
  body.tour-sandbox-lock [data-tour-allow] * {
    pointer-events: auto !important;
  }
  body.tour-sandbox-lock [data-tour-clickable],
  body.tour-sandbox-lock [data-tour-clickable] * {
    pointer-events: auto !important;
    cursor: pointer !important;
  }
  body.tour-sandbox-lock [data-tour-clickable] {
    position: relative;
    box-shadow: 0 0 0 1.5px var(--accent), 0 0 0 4px var(--selected) !important;
    border-radius: var(--radius-s);
    transition: box-shadow var(--motion-fast, 140ms) var(--motion-ease, ease);
  }
  body.tour-sandbox-lock [data-tour-clickable]:hover {
    box-shadow: 0 0 0 2px var(--accent), 0 0 0 5px var(--selected) !important;
  }
  body.tour-sandbox-lock [data-tour-gutter],
  body.tour-sandbox-lock [data-tour-gutter] * {
    pointer-events: auto !important;
    cursor: pointer !important;
  }
  body.tour-sandbox-lock [data-tour-gutter] {
    box-shadow: inset 2px 0 0 var(--accent-border);
  }
  body.tour-sandbox-lock [data-tour-gutter]:hover {
    box-shadow: inset 3px 0 0 var(--accent);
  }

  /* Stable tour-owned stage wrapper + pixel-perfect snapshot overlay for zero-glitch crossfades. */
  .tour-stage {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
  }
  .tour-snapshot-overlay {
    position: fixed;
    inset: 0;
    z-index: 9000;
    background: var(--bg);
    pointer-events: none;
    opacity: 1;
    will-change: opacity;
    transition: opacity 220ms cubic-bezier(0.25, 0.9, 0.3, 1);
  }
  .tour-snapshot-overlay.is-fading {
    opacity: 0;
  }
  .worktree-dialog[open],
  .pipelines-bell-popover,
  .gitlab-job-log {
    animation: tour-overlay-pop 180ms cubic-bezier(0.25, 0.9, 0.3, 1) both;
  }
  @keyframes tour-overlay-pop {
    from { opacity: 0; transform: translateY(4px); }
    to { opacity: 1; transform: none; }
  }
  @media (prefers-reduced-motion: reduce) {
    .tour-snapshot-overlay {
      display: none !important;
    }
    .worktree-dialog[open],
    .pipelines-bell-popover,
    .gitlab-job-log {
      animation: none !important;
    }
  }
`;
document.head.append(lockStyle);
document.body.classList.add("tour-sandbox-lock");

type StepInteraction = {
  clickable: string[];
  allow?: string[];
  gutter?: string[];
  scroll?: string[];
};

const stepInteractions: Record<string, StepInteraction> = {
  search: {
    clickable: [
      '[data-tour-field="code"]',
      '[data-tour-field="path"]',
      ".commit-search-prev",
      ".commit-search-prev + button",
    ],
    allow: [".commit-select", ".search-filters-reset"],
    scroll: [".graph-scroll"],
  },
  layout: {
    clickable: ['[data-rail-item="commit"]'],
    scroll: [".graph-scroll"],
  },
  staging: {
    clickable: [".diff-mode button", ".hunk-actions .clear-line-selection"],
    gutter: [".diff-table.split .diff-number.is-selectable", ".diff-table.split .diff-line-toggle"],
    scroll: [".diff-scroll"],
  },
  conflicts: {
    clickable: [".merge-hunk-bar .merge-block-pick", ".merge-hunk-actions .merge-ghost"],
    allow: [".merge-line.is-change", "#conflict-result", ".merge-nav button", ".merge-next-open"],
    scroll: [".merge-scroll", "#conflict-result"],
  },
  undo: {
    clickable: [".undo-toolbar .undo-trigger:not(:disabled)"],
    allow: [".toast .toast-action", ".toast .icon-button", ".commit-select"],
    scroll: [".graph-scroll"],
  },
  issues: {
    clickable: ['[data-tour="issue-worktree"]', ".issues-state-filter button"],
    allow: [".issue-row", ".issues-search input", ".issues-search-clear", ".worktree-dialog[open]"],
    scroll: [".issues-rows", ".issues-detail"],
  },
  workflows: {
    clickable: ['[data-tour="preflight"]', ".runner-tag-chips button", ".runner-header button"],
    scroll: [".workflows-panel", ".runner-body"],
  },
  pipelines: {
    clickable: [
      ".pipelines-bell-trigger",
      ".pipelines-bell-popover button",
      '.pipeline-job[data-status="failed"]',
    ],
    allow: [".gitlab-job-log .icon-button", ".toast .icon-button"],
    scroll: [".gitlab-job-log", ".gitlab-stage-board"],
  },
};

function syncInteractiveMarks(step: string) {
  const attrs = [
    "data-tour-clickable",
    "data-tour-allow",
    "data-tour-gutter",
    "data-tour-scroll",
  ] as const;
  for (const attr of attrs) {
    document.querySelectorAll(`[${attr}]`).forEach((el) => el.removeAttribute(attr));
  }
  const spec = stepInteractions[step];
  if (!spec) return;
  for (const selector of spec.scroll ?? []) {
    document.querySelectorAll(selector).forEach((el) => el.setAttribute("data-tour-scroll", ""));
  }
  for (const selector of spec.allow ?? []) {
    document.querySelectorAll(selector).forEach((el) => el.setAttribute("data-tour-allow", ""));
  }
  for (const selector of spec.gutter ?? []) {
    document.querySelectorAll(selector).forEach((el) => el.setAttribute("data-tour-gutter", ""));
  }
  for (const selector of spec.clickable) {
    document.querySelectorAll(selector).forEach((el) => {
      if (!el.matches(":disabled")) el.setAttribute("data-tour-clickable", "");
    });
  }
}

function setFilter(field: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`[data-tour-field="${field}"]`)!;
  if (input.value === value) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

function dismissVisibleToasts() {
  document
    .querySelectorAll<HTMLButtonElement>(".toast .icon-button")
    .forEach((button) => button.click());
}

function closeOpenDialogs() {
  document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach((dialog) => {
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  });
}

function closeGraphSearch() {
  document
    .querySelector<HTMLButtonElement>(".commit-search .commit-search-bar > button:last-child")
    ?.click();
}

function closeOverlays() {
  if (document.querySelector(".issues-open"))
    document.querySelector<HTMLButtonElement>('[data-rail-item="issues"]')?.click();
  if (document.querySelector(".workflows-open"))
    document.querySelector<HTMLButtonElement>('[data-rail-item="workflows"]')?.click();
  if (document.querySelector(".pipelines-open"))
    document.querySelector<HTMLButtonElement>('[data-rail-item="pipelines"]')?.click();
}

function isVisibleElement(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

type TourRequest = {
  step: string;
  changed: boolean;
  layoutLeft: boolean;
  dir: "forward" | "back" | "none";
  seq: number;
};

const scrollCopySelectors =
  ".graph-scroll, .diff-scroll, .merge-scroll, .issues-rows, .issues-detail, .workflows-panel, .gitlab-stage-board, .sidebar-scroll";

let activeSnapshot: { el: HTMLDivElement; cleanupTimer?: number; fading: boolean } | null = null;

function clearSnapshot() {
  if (!activeSnapshot) return;
  if (activeSnapshot.cleanupTimer !== undefined) window.clearTimeout(activeSnapshot.cleanupTimer);
  activeSnapshot.el.remove();
  activeSnapshot = null;
}

function captureSnapshot(stage: HTMLElement | null) {
  if (!stage || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // If an unfaded snapshot is already shielding an in-flight swap (rapid Next clicks), keep it
  // instead of cloning half-transitioned DOM underneath.
  if (activeSnapshot && !activeSnapshot.fading) return;
  clearSnapshot();
  const overlay = document.createElement("div");
  overlay.className = "tour-snapshot-overlay";
  overlay.setAttribute("aria-hidden", "true");
  const clone = stage.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  clone.querySelectorAll("dialog[open]").forEach((el) => el.remove());
  // Mirror live input values so search fields stay visually intact in the snapshot.
  const srcInputs = stage.querySelectorAll<HTMLInputElement>("input");
  const dstInputs = clone.querySelectorAll<HTMLInputElement>("input");
  srcInputs.forEach((input, i) => {
    const target = dstInputs[i];
    if (target) target.value = input.value;
  });
  overlay.append(clone);
  document.body.append(overlay);
  const srcScrolls = stage.querySelectorAll<HTMLElement>(scrollCopySelectors);
  const dstScrolls = clone.querySelectorAll<HTMLElement>(scrollCopySelectors);
  srcScrolls.forEach((node, i) => {
    const target = dstScrolls[i];
    if (target) {
      target.scrollTop = node.scrollTop;
      target.scrollLeft = node.scrollLeft;
    }
  });
  activeSnapshot = { el: overlay, fading: false };
}

function dissolveSnapshot() {
  const snap = activeSnapshot;
  if (!snap || snap.fading) return;
  snap.fading = true;
  void snap.el.offsetWidth;
  snap.el.classList.add("is-fading");
  const finish = () => {
    if (activeSnapshot === snap) clearSnapshot();
    else snap.el.remove();
  };
  snap.el.addEventListener("transitionend", finish, { once: true });
  snap.cleanupTimer = window.setTimeout(finish, 280);
}

function Demo({ request }: { request: TourRequest }) {
  const { t } = useI18n();
  const [revision, refresh] = useState(0);
  const [active, setActive] = useState<TourRequest>(request);
  const stageRef = useRef<HTMLDivElement>(null);
  const lastStepRef = useRef<string | null>(null);
  const lastLayoutRef = useRef<boolean>(request.layoutLeft);
  const lastSeqRef = useRef<number>(-1);

  // Capture a pixel-accurate snapshot of the current screen before switching steps,
  // hiding all intermediate DOM changes behind it until the next step is fully ready,
  // then crossfade smoothly from old to new with zero black frames and zero layout jitter.
  useEffect(() => {
    if (request.seq === lastSeqRef.current && request.step === lastStepRef.current) return;
    lastSeqRef.current = request.seq;
    const prevStep = lastStepRef.current;
    const prevLayout = lastLayoutRef.current;
    lastStepRef.current = request.step;
    lastLayoutRef.current = request.layoutLeft;
    const needsDataRefresh =
      prevStep === "conflicts" || request.step === "conflicts" || request.step === "pipelines";
    if (prevStep === null) {
      setActive(request);
      return;
    }
    if (request.step !== prevStep || request.layoutLeft !== prevLayout) {
      captureSnapshot(stageRef.current);
    }
    setActive(request);
    if (needsDataRefresh) refresh((n) => n + 1);
  }, [request]);

  const { step, changed, layoutLeft, seq } = active;
  const graphFilter = useMemo(
    () => (step === "search" ? { query: "", advanced: true } : null),
    [step],
  );

  // Keep allowed interactive highlights in sync as panels/dialogs mount or update.
  useEffect(() => {
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        syncInteractiveMarks(step);
      });
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "open", "class"],
    });
    syncInteractiveMarks(step);
    return () => {
      observer.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [step, changed, layoutLeft]);

  useEffect(() => {
    let cancelled = false;
    let settled = false;
    let alertId: number | undefined;
    let delayedTimer: number | undefined;
    let nextTickTimer: number | undefined;
    let paused = false;
    const wait = new MutationObserver(() => advance());
    const actions: [string | (() => HTMLElement | null), (element: HTMLElement) => void][] = [];

    function notifyReady() {
      if (cancelled || settled) return;
      settled = true;
      wait.disconnect();
      syncInteractiveMarks(step);
      requestAnimationFrame(() => {
        if (cancelled) return;
        dissolveSnapshot();
        window.parent?.postMessage(
          { type: "tour-step-ready", seq, step, changed, layoutLeft },
          "*",
        );
      });
    }

    function advance() {
      if (cancelled || paused) return;
      const action = actions[0];
      if (!action) {
        notifyReady();
        return;
      }
      const element =
        typeof action[0] === "function"
          ? action[0]()
          : document.querySelector<HTMLElement>(action[0]);
      if (!element || element.matches(":disabled")) return;
      actions.shift();
      action[1](element);
      if (nextTickTimer !== undefined) window.clearTimeout(nextTickTimer);
      nextTickTimer = window.setTimeout(() => {
        nextTickTimer = undefined;
        advance();
      }, 0);
    }

    const click = (element: HTMLElement) => element.click();

    if (step !== "issues" || !changed) closeOpenDialogs();
    if (step !== "search") closeGraphSearch();
    if (step !== "issues" && step !== "workflows" && step !== "pipelines") closeOverlays();

    if (step === "search") {
      actions.push([
        '[data-tour-field="code"]',
        () => {
          const codeChanged = setFilter("code", "retryDelay");
          const pathChanged = setFilter("path", changed ? "retryPolicy.ts" : "");
          if (codeChanged || pathChanged) {
            paused = true;
            delayedTimer = window.setTimeout(() => {
              paused = false;
              advance();
            }, 40);
          }
        },
      ]);
      actions.push(['.commit-search-count[aria-busy="false"]', () => {}]);
      actions.push([".commit-search-prev + button", click]);
    } else if (step === "layout") {
      if (
        document.querySelector(".workspace-root.diff-open") ||
        document.querySelector(".workspace-worktree[hidden]")
      ) {
        actions.push([".wip-select:not(.worktree-wip-select)", click]);
      }
      actions.push([
        () => {
          const target = document.querySelector(
            layoutLeft ? '[data-rail-item="commit"]' : ".workspace-worktree:not([hidden])",
          );
          return isVisibleElement(target) ? target : null;
        },
        () => {},
      ]);
    } else if (step === "staging") {
      if (!document.querySelector(".diff-table.split")) {
        if (
          !document.querySelector(
            '.workspace-worktree:not([hidden]) [data-file-path="src/checkout/tax.ts"]',
          )
        ) {
          actions.push([".wip-select:not(.worktree-wip-select)", click]);
        }
        actions.push(
          ['.workspace-worktree:not([hidden]) [data-file-path="src/checkout/tax.ts"]', click],
          [
            ".diff-mode button:nth-child(2)",
            (button) => {
              if (button.getAttribute("aria-pressed") !== "true") button.click();
            },
          ],
        );
      }
      actions.push([
        ".diff-table.split .diff-line-toggle",
        () => {
          const lines = Array.from(
            document.querySelectorAll<HTMLButtonElement>(".diff-table.split .diff-line-toggle"),
          );
          for (const line of lines.slice(3, 6)) {
            if ((line.getAttribute("aria-pressed") === "true") !== changed) line.click();
          }
          const scroller = document.querySelector<HTMLElement>(".diff-scroll");
          if (scroller) scroller.scrollTop = 0;
        },
      ]);
    } else if (step === "conflicts") {
      if (!document.querySelector(".merge-view")) {
        if (
          !document.querySelector(
            '.workspace-worktree:not([hidden]) [data-file-path="src/checkout/pricing.ts"]',
          )
        ) {
          actions.push([".wip-select:not(.worktree-wip-select)", click]);
        }
        actions.push([
          '.workspace-worktree:not([hidden]) [data-file-path="src/checkout/pricing.ts"]',
          click,
        ]);
      }
      actions.push([
        '.merge-hunk-bar[data-conflict="1"] .merge-hunk-half:nth-child(2) .merge-block-pick input',
        (element) => {
          const input = element as HTMLInputElement;
          if (input.checked !== changed) input.click();
        },
      ]);
    } else if (step === "undo") {
      if (document.querySelector(".workspace-root.diff-open")) {
        actions.push([".wip-select:not(.worktree-wip-select)", click]);
      }
      if (changed) {
        if (!document.querySelector(".undo-trigger.undo-redo:not(:disabled)")) {
          actions.push([".undo-trigger:not(.undo-redo)", click]);
        }
        actions.push([".undo-trigger.undo-redo:not(:disabled)", () => {}]);
      } else {
        const redo = document.querySelector<HTMLButtonElement>(".undo-trigger.undo-redo");
        if (redo && !redo.disabled) {
          redo.click();
          actions.push([
            ".undo-trigger:not(.undo-redo):not(:disabled)",
            () => {
              dismissVisibleToasts();
            },
          ]);
        } else {
          dismissVisibleToasts();
        }
        actions.push([
          () =>
            Array.from(document.querySelectorAll<HTMLButtonElement>(".commit-select")).find((row) =>
              row.textContent?.includes("fix/webhook-retry"),
            ) ?? null,
          click,
        ]);
      }
    } else if (step === "issues") {
      if (!document.querySelector(".issues-open")) {
        actions.push(['[data-rail-item="issues"]', click]);
      }
      if (changed) {
        if (!document.querySelector(".worktree-dialog[open]")) {
          actions.push(['[data-tour="issue-worktree"]', click]);
        }
        actions.push([".worktree-dialog[open]", () => {}]);
      } else {
        actions.push([".issues-body .issue-row", () => {}]);
        actions.push([
          () => {
            const title = document.querySelector(".issue-detail-title");
            return isVisibleElement(title) ? title : null;
          },
          () => {},
        ]);
      }
    } else if (step === "workflows") {
      if (!document.querySelector(".workflows-open")) {
        actions.push(['[data-rail-item="workflows"]', click]);
      }
      if (changed) {
        if (!document.querySelector(".runner-steps")) {
          actions.push(['[data-tour="preflight"]', click]);
        }
        actions.push([".runner-steps", () => {}]);
      } else {
        if (document.querySelector(".runner-steps")) {
          actions.push([".workflows-back", click]);
        }
        actions.push([".workflow-card", () => {}]);
      }
    } else if (step === "pipelines") {
      if (!document.querySelector(".pipelines-open")) {
        actions.push(['[data-rail-item="pipelines"]', click]);
      }
      if (changed) {
        document.querySelector<HTMLButtonElement>(".pipelines-bell-close")?.click();
        actions.push([
          '.pipeline-job[data-status="failed"]',
          (element) => {
            element.click();
            alertId = showToast({
              error: true,
              title: t("pipelines.notify.failedTitle", { id: 914 }),
              text: "Demo · integration-tests",
            });
          },
        ]);
        actions.push([".gitlab-job-log", () => {}]);
      } else {
        document.querySelector<HTMLButtonElement>(".gitlab-job-log .icon-button")?.click();
        if (!document.querySelector(".pipelines-bell-popover")) {
          actions.push([".pipelines-bell-trigger", click]);
        }
        actions.push([".pipelines-bell-popover", () => {}]);
      }
    }

    wait.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "aria-busy", "open", "hidden", "class"],
    });
    // Safety net: never leave the stage hidden if an expected selector fails to appear.
    const safetyTimer = window.setTimeout(notifyReady, 650);
    advance();
    return () => {
      cancelled = true;
      settled = true;
      wait.disconnect();
      window.clearTimeout(safetyTimer);
      if (delayedTimer !== undefined) window.clearTimeout(delayedTimer);
      if (nextTickTimer !== undefined) window.clearTimeout(nextTickTimer);
      if (alertId !== undefined) dismissToast(alertId);
      if (step !== "undo") dismissVisibleToasts();
    };
  }, [step, changed, layoutLeft, seq, t]);

  useEffect(
    () => () => {
      dismissVisibleToasts();
    },
    [step],
  );

  return (
    <div ref={stageRef} className="tour-stage">
      <FileViewProvider repositoryPath={REPO_MAIN}>
        <RepositoryWorkspace
          active
          repositoryPath={REPO_MAIN}
          repositoryName="acme-commerce"
          initialBranch="main"
          gitDir={REPO_MAIN + "/.git"}
          bare={false}
          refreshRevision={revision}
          onRefresh={() => refresh((n) => n + 1)}
          onOpen={noop}
          editorPreferences={defaultEditorPreferences}
          commitPanelInMenu={layoutLeft}
          initialGraphFilter={graphFilter}
          preloadOverlays
        />
        <Toasts />
      </FileViewProvider>
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
function readRequest(): TourRequest {
  const dirNum = Number(frame.getAttribute("data-dir") ?? "0");
  return {
    step: frame.getAttribute("data-step")!,
    changed: frame.getAttribute("data-changed") === "true",
    layoutLeft: frame.getAttribute("data-layout") === "left",
    dir: dirNum > 0 ? "forward" : dirNum < 0 ? "back" : "none",
    seq: Number(frame.getAttribute("data-seq") ?? "0"),
  };
}
function render() {
  root.render(
    <I18nProvider>
      <Demo request={readRequest()} />
    </I18nProvider>,
  );
}
new MutationObserver(render).observe(frame, {
  attributes: true,
  attributeFilter: ["data-step", "data-changed", "data-layout", "data-dir", "data-seq"],
});
render();
