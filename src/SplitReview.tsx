import { useI18n } from "./i18n";
import { memo, useLayoutEffect, useRef, type RefObject, type ReactNode } from "react";
import type { DiffLine } from "./diff";
import { ribbonGeometry, type ReviewBlock } from "./diffWords";
import type { RulerBucket } from "./diffVirtual";

type Props = {
  blocks: ReviewBlock[];
  renderLine: (line: DiffLine, side: "old" | "new", cellId?: string) => ReactNode;
  jump: (index: number) => void;
  current: number;
  itemId?: string;
};

const GUTTER_WIDTH = 32;

// Each column flows independently. The shared scrollbar advances by the taller
// side of each pair. The shorter side waits while a long insertion passes.
export default memo(function SplitReview({ blocks, renderLine, jump, current, itemId }: Props) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const grid = root.current!;
    const scroller = grid.closest<HTMLElement>(".diff-scroll")!;
    const tracks = Array.from(grid.querySelectorAll<HTMLElement>(".review-track"));
    const paths = grid.querySelectorAll<SVGGElement>("g");
    const targets = grid.querySelectorAll<HTMLElement>(".review-target");
    const rows = blocks.map((block, i) => ({
      block,
      left: tracks[0].children[i] as HTMLElement,
      right: tracks[1].children[i] as HTMLElement,
      top: 0,
      height: 0,
      a: 0,
      b: 0,
    }));
    let total = 0,
      lineHeight = 20;
    let previousGeometry = "";
    let frame = 0;
    function draw() {
      const top = grid.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      if (!total || !scroller.clientHeight || top > scroller.clientHeight || top + total < 0)
        return;
      // A partial last row is easy to mistake for truncated file content.
      const bottom = scroller.clientHeight - top;
      const trim = bottom < total && bottom > lineHeight ? bottom % lineHeight : 0;
      grid.style.clipPath = trim ? `inset(0 0 ${total - bottom + trim}px)` : "";
      const center = scroller.clientHeight / 2 - top;
      let left = 0,
        right = 0;
      for (const row of rows) {
        if (row.top >= center) break;
        if (!row.height) continue;
        const progress = Math.min(1, (center - row.top) / row.height);
        left += progress * (row.height - row.a);
        right += progress * (row.height - row.b);
      }
      // Keep the first lines level until the header has left the viewport.
      const limit = Math.max(0, -top);
      left = Math.min(limit, Math.round(left / lineHeight) * lineHeight);
      right = Math.min(limit, Math.round(right / lineHeight) * lineHeight);
      const visibleStart = Math.max(0, -top);
      const visibleEnd = Math.min(total, bottom - trim);
      const geometry = [left, right, visibleStart, visibleEnd].join(":");
      if (previousGeometry === geometry) return;
      previousGeometry = geometry;
      // Keep a clipped insertion/deletion seam visible just inside the viewport edges.
      function anchor(y: number) {
        if (y < visibleStart || y > visibleEnd || visibleEnd - visibleStart < 6) return y;
        return Math.max(visibleStart + 1.5, Math.min(visibleEnd - 1.5, y));
      }
      tracks[0].style.transform = `translateY(${left}px)`;
      tracks[1].style.transform = `translateY(${right}px)`;
      let y1 = left,
        y2 = right,
        i = 0;
      const cullTop = visibleStart - 80;
      const cullBottom = visibleEnd + 80;
      for (const { block, a, b } of rows) {
        if (block.kind === "change") {
          const g = paths[i++];
          const blockTop = Math.min(y1, y2);
          const blockBottom = Math.max(y1 + a, y2 + b);
          if (blockBottom >= cullTop && blockTop <= cullBottom) {
            const leftSeam = anchor(y1);
            const rightSeam = anchor(y2);
            const y1a = a ? y1 : leftSeam - 0.75;
            const y1b = a ? y1 + a : leftSeam + 0.75;
            const y2a = b ? y2 : rightSeam - 0.75;
            const y2b = b ? y2 + b : rightSeam + 0.75;
            const { fill, edges } = ribbonGeometry(GUTTER_WIDTH, y1a, y1b, y2a, y2b);
            g.children[0].setAttribute("d", fill);
            g.children[1].setAttribute("d", edges);
            g.children[2].setAttribute("d", a ? `M0 ${y1}v${a}` : "");
            g.children[3].setAttribute("d", b ? `M${GUTTER_WIDTH} ${y2}v${b}` : "");
          }
        }
        y1 += a;
        y2 += b;
      }
    }
    function scheduleDraw() {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          draw();
        });
      }
    }
    function measure() {
      lineHeight = parseFloat(getComputedStyle(grid).lineHeight) || 20;
      previousGeometry = "";
      total = 0;
      for (const row of rows) {
        row.a = row.left.offsetHeight;
        row.b = row.right.offsetHeight;
        row.height = Math.max(row.a, row.b);
        row.top = total;
        total += row.height;
      }
      grid.style.height = total + "px";
      let i = 0;
      for (const row of rows)
        if (row.block.kind === "change") {
          const target = targets[i++];
          target.style.top = row.top + "px";
          target.style.height = row.height + "px";
        }
      draw();
    }
    measure();
    const observer = new ResizeObserver(measure);
    tracks.forEach((track) => observer.observe(track));
    observer.observe(scroller);
    function settle() {
      const offset = scroller.getBoundingClientRect().top - grid.getBoundingClientRect().top;
      if (
        offset <= 0 ||
        offset >= total ||
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1
      )
        return;
      const delta = Math.round(offset / lineHeight) * lineHeight - offset;
      if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
    }
    const visible = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          draw();
          scroller.addEventListener("scroll", scheduleDraw, { passive: true });
          scroller.addEventListener("scrollend", settle);
        } else {
          if (frame) {
            cancelAnimationFrame(frame);
            frame = 0;
          }
          scroller.removeEventListener("scroll", scheduleDraw);
          scroller.removeEventListener("scrollend", settle);
        }
      },
      { root: scroller },
    );
    visible.observe(grid);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      visible.disconnect();
      scroller.removeEventListener("scrollend", settle);
      observer.disconnect();
      scroller.removeEventListener("scroll", scheduleDraw);
    };
  }, [blocks]);

  return (
    <div className="review-grid" ref={root}>
      {(["old", "new"] as const).map((side) => (
        <div
          className={`review-track review-track-${side === "old" ? "left" : "right"}`}
          key={side}
        >
          {blocks.map((block, i) => {
            if (block.kind === "context") {
              return (
                <div key={i}>
                  {renderLine(block.line, side, itemId ? `${itemId}:${i}:${side}` : undefined)}
                </div>
              );
            }
            const sideLines = side === "old" ? block.left : block.right;
            return (
              <div key={i} data-change={block.index}>
                {sideLines.length ? (
                  sideLines.map((line, j) =>
                    renderLine(line, side, itemId ? `${itemId}:${i}:${side}:${j}` : undefined),
                  )
                ) : (
                  <div
                    className={`review-seam ${side === "old" ? "added" : "removed"}`}
                    aria-hidden="true"
                  />
                )}
              </div>
            );
          })}
        </div>
      ))}
      {blocks.map(
        (block) =>
          block.kind === "change" && (
            <div
              key={block.index}
              className="review-target"
              data-target={block.index}
              tabIndex={-1}
            />
          ),
      )}
      <svg aria-hidden="true" className="review-links">
        {blocks.map((block) => {
          if (block.kind !== "change") return null;
          const kind = !block.left.length ? "added" : !block.right.length ? "removed" : "modified";
          return (
            <g
              key={block.index}
              data-change={block.index}
              className={`review-ribbon kind-${kind}${current === block.index ? " current" : ""}`}
              onClick={() => jump(block.index)}
            >
              <path className="review-ribbon-fill" />
              <path className="review-ribbon-edge" />
              <path className="review-ribbon-bar removed" />
              <path className="review-ribbon-bar added" />
            </g>
          );
        })}
      </svg>
    </div>
  );
});

export const ChangeRuler = memo(function ChangeRuler({
  scroll,
  buckets,
  totalChanges,
  current,
  connected,
  jump,
}: {
  scroll: RefObject<HTMLDivElement | null>;
  buckets: RulerBucket[];
  totalChanges: number;
  current: number;
  connected: boolean;
  jump: (index: number) => void;
}) {
  const { t } = useI18n();
  const ruler = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = scroll.current;
    const table = element?.querySelector("table");
    const rulerEl = ruler.current;
    if (!element || !table || !rulerEl) return;
    let highlighted: Element[] = [];
    function clear() {
      highlighted.forEach((node) => node.classList.remove("review-hover"));
      highlighted = [];
    }
    const hover = (event: Event) => {
      const item = (event.target as Element).closest<HTMLElement>("[data-change], [data-target]");
      const id = item?.dataset.change ?? item?.dataset.target;
      if (!item || id === undefined) return clear();
      const button = rulerEl.querySelector<HTMLButtonElement>(`button[data-change="${id}"]`);
      if (!button) return clear();
      if (highlighted.includes(item)) return;
      clear();
      highlighted = [
        ...Array.from(table.querySelectorAll(`[data-change="${id}"], tr[data-target="${id}"]`)),
        button,
      ];
      highlighted.forEach((node) => node.classList.add("review-hover"));
    };
    const viewport = element.parentElement!;
    viewport.addEventListener("pointermove", hover);
    viewport.addEventListener("pointerleave", clear);
    viewport.addEventListener("focusin", hover);
    viewport.addEventListener("focusout", clear);
    element.addEventListener("scroll", clear, { passive: true });
    return () => {
      clear();
      viewport.removeEventListener("pointermove", hover);
      viewport.removeEventListener("pointerleave", clear);
      viewport.removeEventListener("focusin", hover);
      viewport.removeEventListener("focusout", clear);
      element.removeEventListener("scroll", clear);
    };
  }, [scroll, buckets, connected]);

  return (
    <div ref={ruler} className="change-ruler">
      {buckets.map((bucket) => {
        const title = t("diff.jumpChange", {
          current: bucket.firstChangeIndex + 1,
          total: totalChanges,
          line: bucket.line,
        });
        const isCurrent =
          current >= bucket.firstChangeIndex && current < bucket.firstChangeIndex + bucket.count;
        return (
          <button
            key={bucket.key}
            data-change={bucket.firstChangeIndex}
            title={title}
            aria-label={title}
            aria-current={isCurrent ? "true" : undefined}
            className={bucket.kind}
            style={{
              top: `min(calc(100% - 5px), ${bucket.topPercent}%)`,
              height: `${bucket.heightPercent}%`,
            }}
            onClick={() => jump(bucket.firstChangeIndex)}
          />
        );
      })}
    </div>
  );
});
