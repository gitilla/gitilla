import { createContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "./i18n";
import { modifierKey } from "./keyboard";
import { Icon } from "./WorkspaceControls";
import {
  TOUR_COMPLETED_KEY,
  shouldOfferTourInvite,
  tourStepMeta,
  tourSteps,
  type TourStep,
} from "./tourSteps";
import "./FeatureTour.css";

export { shouldOfferTourInvite };
export const StartTour = createContext<() => void>(() => {});
const storageKey = TOUR_COMPLETED_KEY;
const highlightPad = 4;

export function shouldInvite() {
  try {
    return !localStorage.getItem(storageKey);
  } catch {
    return false;
  }
}

export function dismissTour() {
  try {
    localStorage.setItem(storageKey, "true");
  } catch {
    /* Session-only dismissal when storage is disabled. */
  }
}

export function TourInvite({ start, dismiss }: { start: () => void; dismiss: () => void }) {
  const { t } = useI18n();
  useLayoutEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector("dialog[open]")
      )
        dismiss();
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
    };
  }, [dismiss]);
  return (
    <aside className="feature-tour tour-invite" aria-labelledby="invite-title">
      <div className="tour-content">
        <div className="tour-head">
          <span className="tour-glyph" aria-hidden="true">
            <Icon name="sparkles" size={15} />
          </span>
          <div className="tour-heading">
            <h2 id="invite-title">{t("tour.invite")}</h2>
            <div className="tour-meta">
              <span>{t("tour.inviteSubtitle", { count: tourSteps.length })}</span>
            </div>
          </div>
          <button
            type="button"
            className="tour-close"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={dismiss}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
        <p className="tour-body">{t("tour.intro")}</p>
      </div>
      <footer>
        <button type="button" className="tour-skip" onClick={dismiss}>
          {t("tour.skip")}
        </button>
        <button type="button" className="primary" onClick={start}>
          {t("tour.start")}
        </button>
      </footer>
    </aside>
  );
}

type TargetSpec = string[] | { union: string[] };

const targets: Record<TourStep, [TargetSpec, TargetSpec]> = {
  search: [[".workspace-history"], [".workspace-history"]],
  layout: [['[data-tour="layout"]'], ['[data-tour="layout"]', '[data-rail-item="commit"]']],
  staging: [[".diff-viewport"], [".diff-viewport"]],
  conflicts: [[".merge-view"], [".merge-view"]],
  undo: [
    { union: [".undo-toolbar", ".workspace-history"] },
    { union: [".undo-toolbar", ".workspace-history"] },
  ],
  issues: [[".issues-body", ".issues-view"], [".worktree-dialog[open]"]],
  workflows: [[".workflow-card"], [".runner-steps"]],
  pipelines: [
    [".pipelines-bell-popover", ".pipelines-bell-trigger"],
    [".gitlab-job-log", '.pipeline-job[data-status="failed"]'],
  ],
};

type Rect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

function findTargetElements(doc: Document | null | undefined, spec: TargetSpec): Element[] {
  if (!doc) return [];
  if (!Array.isArray(spec)) {
    return spec.union
      .map((selector) => doc.querySelector(selector))
      .filter((el): el is Element => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
  }
  for (const selector of spec) {
    const el = doc.querySelector(selector);
    if (el) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return [el];
    }
  }
  return [];
}

function measureElements(elements: Element[]): Rect | undefined {
  if (!elements.length) return undefined;
  const rects = elements
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0);
  if (!rects.length) return undefined;
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

export function FeatureTour({ dismiss }: { dismiss: () => void }) {
  const { t, language } = useI18n();
  const frame = useRef<HTMLIFrameElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const scrim = useRef<SVGSVGElement>(null);
  const holeRect = useRef<SVGRectElement>(null);
  const ringRect = useRef<SVGRectElement>(null);
  const pulseRect = useRef<SVGRectElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const placed = useRef(false);
  const currentBox = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const animState = useRef<{
    raf: number;
    from: { x: number; y: number; w: number; h: number };
    to: { x: number; y: number; w: number; h: number };
    start: number;
  } | null>(null);
  const [index, setIndex] = useState(0);
  const [displayedIndex, setDisplayedIndex] = useState(0);
  const [changed, setChanged] = useState(false);
  const [commitInMenu, setCommitInMenu] = useState(false);
  const [navDir, setNavDir] = useState<0 | 1 | -1>(0);
  const [ready, setReady] = useState(false);
  const [closing, setClosing] = useState(false);
  const [transitioningStep, setTransitioningStep] = useState(false);
  const [seq, setSeq] = useState(1);
  const [settledSeq, setSettledSeq] = useState(0);
  const step = tourSteps[index];
  const shownStep = tourSteps[displayedIndex];
  const previewActive = step === "layout" ? commitInMenu : changed;
  const shownPreviewActive =
    shownStep === "layout" ? commitInMenu : displayedIndex === index ? changed : false;
  const meta = tourStepMeta[shownStep];
  const keys = meta.keys?.(modifierKey) ?? [];
  const last = index === tourSteps.length - 1;

  function finish() {
    if (closing) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      dismiss();
      return;
    }
    setClosing(true);
    window.setTimeout(dismiss, 170);
  }

  function go(to: number) {
    if (to >= tourSteps.length) {
      finish();
      return;
    }
    if (to < 0 || to === index) return;
    setNavDir(to > index ? 1 : -1);
    setChanged(false);
    setIndex(to);
    setTransitioningStep(true);
    setSeq((n) => n + 1);
  }

  function togglePreview() {
    setNavDir(0);
    if (step === "layout") setCommitInMenu((value) => !value);
    else setChanged((value) => !value);
    setSeq((n) => n + 1);
  }

  useEffect(() => {
    const handleKeys = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editing = !!target?.closest("input, textarea, select, [contenteditable]");
      if (event.key === "Escape") {
        event.preventDefault();
        finish();
        return;
      }
      if (editing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        go(index + (event.key === "ArrowRight" ? 1 : -1));
      }
    };
    const demo = frame.current;
    const attach = () => demo?.contentWindow?.addEventListener("keydown", handleKeys);
    window.addEventListener("keydown", handleKeys);
    demo?.addEventListener("load", attach);
    attach();
    return () => {
      window.removeEventListener("keydown", handleKeys);
      demo?.removeEventListener("load", attach);
      demo?.contentWindow?.removeEventListener("keydown", handleKeys);
    };
  }, [index, closing]);

  useLayoutEffect(() => {
    const card = dialog.current!,
      svg = scrim.current!;
    const hole = holeRect.current!,
      ring = ringRect.current!,
      pulse = pulseRect.current!;
    const demo = frame.current!;
    let missingTimer: number | undefined;
    let ackFallback: number | undefined;
    let raf = 0;
    let acknowledged = false;
    let snapNextBox = navDir !== 0;
    let observedTargets: Element[] = [];
    const targetResize = new ResizeObserver(() => schedulePlace());

    const setSvgBox = (box: { x: number; y: number; w: number; h: number }) => {
      currentBox.current = box;
      for (const el of [hole, ring, pulse]) {
        el.setAttribute("x", String(box.x));
        el.setAttribute("y", String(box.y));
        el.setAttribute("width", String(box.w));
        el.setAttribute("height", String(box.h));
      }
    };

    const stopBoxAnim = () => {
      if (animState.current) {
        cancelAnimationFrame(animState.current.raf);
        animState.current = null;
      }
    };

    const animateSvgBox = (to: { x: number; y: number; w: number; h: number }, instant = false) => {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const from = currentBox.current;
      if (instant || reduced || !placed.current || !from) {
        stopBoxAnim();
        setSvgBox(to);
        return;
      }
      const closeEnough =
        Math.abs(from.x - to.x) < 0.5 &&
        Math.abs(from.y - to.y) < 0.5 &&
        Math.abs(from.w - to.w) < 0.5 &&
        Math.abs(from.h - to.h) < 0.5;
      if (closeEnough) {
        stopBoxAnim();
        setSvgBox(to);
        return;
      }
      const prev = animState.current;
      if (
        prev &&
        Math.abs(prev.to.x - to.x) < 0.5 &&
        Math.abs(prev.to.y - to.y) < 0.5 &&
        Math.abs(prev.to.w - to.w) < 0.5 &&
        Math.abs(prev.to.h - to.h) < 0.5
      ) {
        return;
      }
      stopBoxAnim();
      const duration = 260;
      const state = { raf: 0, from: { ...from }, to, start: performance.now() };
      const tick = (now: number) => {
        const rawT = Math.min(1, (now - state.start) / duration);
        // Gentle cubic ease-out: smooth start and deceleration without a front-loaded shove.
        const ease = 1 - Math.pow(1 - rawT, 3);
        setSvgBox({
          x: state.from.x + (state.to.x - state.from.x) * ease,
          y: state.from.y + (state.to.y - state.from.y) * ease,
          w: state.from.w + (state.to.w - state.from.w) * ease,
          h: state.from.h + (state.to.h - state.from.h) * ease,
        });
        if (rawT < 1) {
          state.raf = requestAnimationFrame(tick);
        } else {
          animState.current = null;
        }
      };
      animState.current = state;
      state.raf = requestAnimationFrame(tick);
    };

    const reveal = () => {
      if (placed.current) return;
      placed.current = true;
      setReady(true);
      requestAnimationFrame(() => {
        card.classList.add("is-ready");
        svg.classList.add("is-ready");
        next.current?.focus({ preventScroll: true });
      });
    };

    const syncTargetObservers = (elements: Element[]) => {
      if (
        elements.length === observedTargets.length &&
        elements.every((el, i) => el === observedTargets[i])
      )
        return;
      targetResize.disconnect();
      observedTargets = elements;
      for (const el of elements) targetResize.observe(el);
    };

    const apply = (
      padded: { left: number; top: number; right: number; bottom: number } | undefined,
      instant = false,
    ) => {
      if (padded) {
        delete svg.dataset.noTarget;
        animateSvgBox(
          {
            x: padded.left,
            y: padded.top,
            w: Math.max(0, padded.right - padded.left),
            h: Math.max(0, padded.bottom - padded.top),
          },
          instant,
        );
      } else {
        svg.dataset.noTarget = "true";
        stopBoxAnim();
        currentBox.current = null;
        hole.setAttribute("width", "0");
        hole.setAttribute("height", "0");
      }
      if (padded) reveal();
    };

    const place = (instant = false) => {
      if (!acknowledged) return;
      const elements = findTargetElements(
        demo.contentDocument,
        targets[step][previewActive ? 1 : 0],
      );
      syncTargetObservers(elements);
      const raw = measureElements(elements);
      const padded = raw
        ? {
            left: Math.max(0, raw.left - highlightPad),
            top: Math.max(0, raw.top - highlightPad),
            right: Math.min(innerWidth, raw.right + highlightPad),
            bottom: Math.min(innerHeight, raw.bottom + highlightPad),
          }
        : undefined;
      if (padded) {
        if (missingTimer !== undefined) {
          window.clearTimeout(missingTimer);
          missingTimer = undefined;
        }
        apply(padded, instant);
      } else if (!placed.current) {
        apply(undefined, true);
      } else if (missingTimer === undefined) {
        missingTimer = window.setTimeout(() => {
          missingTimer = undefined;
          apply(undefined, true);
        }, 900);
      }
    };

    const schedulePlace = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        // Keep tracking scroll/resize smoothly without restarting an ease-out curve.
        place(true);
      });
    };

    const commitAck = () => {
      if (acknowledged) return;
      acknowledged = true;
      if (ackFallback !== undefined) {
        window.clearTimeout(ackFallback);
        ackFallback = undefined;
      }
      const instantForStep = snapNextBox;
      snapNextBox = false;
      setDisplayedIndex(index);
      setSettledSeq(seq);
      // Place the cutout cleanly while still faded during a step handoff, then reveal together.
      place(instantForStep);
      requestAnimationFrame(() => setTransitioningStep(false));
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== demo.contentWindow) return;
      if (event.data?.type === "tour-step-ready" && event.data?.seq === seq) {
        commitAck();
      }
    };

    ackFallback = window.setTimeout(commitAck, placed.current ? 450 : 1400);
    const fallback = window.setTimeout(reveal, 1500);
    const updates = new MutationObserver(schedulePlace);
    const watch = () => {
      updates.disconnect();
      if (demo.contentDocument?.body) {
        updates.observe(demo.contentDocument.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["open", "class", "hidden"],
        });
        demo.contentDocument.addEventListener("scroll", schedulePlace, {
          capture: true,
          passive: true,
        });
      }
      place(true);
    };
    window.addEventListener("message", onMessage);
    demo.addEventListener("load", watch);
    watch();
    const observer = new ResizeObserver(schedulePlace);
    observer.observe(card);
    window.addEventListener("resize", schedulePlace);
    return () => {
      window.clearTimeout(fallback);
      if (ackFallback !== undefined) window.clearTimeout(ackFallback);
      if (missingTimer !== undefined) window.clearTimeout(missingTimer);
      if (raf) cancelAnimationFrame(raf);
      stopBoxAnim();
      window.removeEventListener("message", onMessage);
      demo.removeEventListener("load", watch);
      demo.contentDocument?.removeEventListener("scroll", schedulePlace, true);
      updates.disconnect();
      targetResize.disconnect();
      observer.disconnect();
      window.removeEventListener("resize", schedulePlace);
    };
  }, [step, previewActive, seq]);

  useLayoutEffect(() => {
    const pulse = pulseRect.current;
    if (!pulse) return;
    pulse.classList.remove("is-pulsing");
    if (!previewActive || navDir !== 0 || settledSeq !== seq) return;
    void pulse.getBoundingClientRect();
    pulse.classList.add("is-pulsing");
  }, [step, previewActive, navDir, settledSeq, seq]);

  const hint = t(`tour.${shownStep}.hint`);

  return (
    <>
      <iframe
        ref={frame}
        className="tour-frame"
        title={t("tour.demo")}
        src={`/tour.html?lang=${language}&theme=${document.documentElement.dataset.theme ?? "gitilla"}`}
        data-step={step}
        data-changed={changed}
        data-layout={commitInMenu ? "left" : "right"}
        data-dir={navDir}
        data-seq={seq}
        data-loading={ready ? undefined : ""}
        data-closing={closing ? "" : undefined}
      />
      <svg
        ref={scrim}
        className="tour-spotlight"
        aria-hidden="true"
        data-loading={ready ? undefined : ""}
        data-transitioning={transitioningStep ? "" : undefined}
        data-closing={closing ? "" : undefined}
      >
        <defs>
          <mask id="tour-spotlight-mask">
            <rect width="100%" height="100%" fill="white" />
            <rect ref={holeRect} rx="4" ry="4" fill="black" />
          </mask>
        </defs>
        <rect
          className="tour-scrim-fill"
          width="100%"
          height="100%"
          mask="url(#tour-spotlight-mask)"
        />
        <rect ref={pulseRect} className="tour-ring-pulse" rx="4" ry="4" fill="none" />
        <rect ref={ringRect} className="tour-ring-stroke" rx="4" ry="4" fill="none" />
      </svg>
      <aside
        ref={dialog}
        role="dialog"
        aria-modal="false"
        className="feature-tour"
        data-loading={ready ? undefined : ""}
        data-closing={closing ? "" : undefined}
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
      >
        <div className="tour-topbar">
          <span className="tour-demo-badge">
            <span className="tour-demo-dot" aria-hidden="true" />
            <span>{t("tour.demoBadge")}</span>
          </span>
          <span className="tour-counter">
            {t("tour.counter", { current: index + 1, total: tourSteps.length })}
          </span>
          <button
            type="button"
            className="tour-close"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={finish}
          >
            <Icon name="x" size={14} />
          </button>
        </div>

        <nav className="tour-progress" aria-label={t("tour.start")}>
          {tourSteps.map((id, i) => (
            <button
              key={id}
              type="button"
              title={`${i + 1}. ${t(`tour.${id}.title`)}`}
              aria-label={t(`tour.${id}.title`)}
              aria-current={i === index ? "step" : undefined}
              data-done={i < index ? "" : undefined}
              onClick={() => go(i)}
            />
          ))}
        </nav>

        <div className="tour-content">
          <div aria-live="polite" aria-atomic="true">
            <div
              key={shownStep}
              className={`tour-step-body${transitioningStep ? " is-leaving" : navDir > 0 ? " is-forward" : navDir < 0 ? " is-back" : ""}`}
            >
              <div className="tour-head">
                <span className="tour-glyph" aria-hidden="true">
                  <Icon name={meta.icon} size={15} />
                </span>
                <div className="tour-heading">
                  <h2 id="tour-title">{t(`tour.${shownStep}.title`)}</h2>
                  <div className="tour-meta">
                    {keys.length > 0 && (
                      <span className="tour-meta-keys" aria-hidden="true">
                        {keys.map((key) => (
                          <kbd key={key}>{key}</kbd>
                        ))}
                      </span>
                    )}
                    {meta.codeHint ? <code>{hint}</code> : <span>{hint}</span>}
                  </div>
                </div>
              </div>
              <p id="tour-body" className="tour-body">
                {t(`tour.${shownStep}.body`, { mod: modifierKey })}
              </p>
            </div>
          </div>

          <button
            type="button"
            className="tour-try"
            data-active={shownPreviewActive ? "" : undefined}
            onClick={togglePreview}
          >
            <span className="tour-try-icon" aria-hidden="true">
              <Icon name={shownPreviewActive ? "undo-2" : "play"} size={12} />
            </span>
            <span className="tour-try-label">
              {t(shownPreviewActive ? "tour.reset" : `tour.${shownStep}.try`)}
            </span>
            <span className="tour-try-state">
              {t(shownPreviewActive ? "tour.previewActive" : "tour.previewAction")}
            </span>
          </button>
        </div>

        <footer>
          <span className="tour-keys" aria-hidden="true">
            <kbd>←</kbd>
            <kbd>→</kbd>
          </span>
          {index > 0 ? (
            <button type="button" onClick={() => go(index - 1)}>
              {t("common.back")}
            </button>
          ) : (
            <button type="button" className="tour-skip" onClick={finish}>
              {t("tour.skip")}
            </button>
          )}
          <button ref={next} type="button" className="primary" onClick={() => go(index + 1)}>
            {t(last ? "common.done" : "tour.next")}
          </button>
        </footer>
      </aside>
    </>
  );
}
