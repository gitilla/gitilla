import { useI18n } from "./i18n";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { splitRefName, fittingRefs, syncText, type RefSync } from "./refLabels";
import { onLaneVar } from "./themes";
import { type MenuOptions } from "@tauri-apps/api/menu";
import { branchVisibilityKeys, type GraphVisibility } from "./graph";
import { Icon } from "./WorkspaceControls";
import type { GitRef } from "./HistoryGraph";

const refIcons: Record<string, string> = {
  tag: "tag",
  stash: "archive",
  remote: "cloud",
  local: "laptop",
  head: "git-commit-horizontal",
};

type RefBadgeProps = {
  reference: GitRef;
  lane?: string;
  sync?: RefSync;
  drag?: HTMLAttributes<HTMLSpanElement>;
  onCheckout?: () => void;
  onMenu?: (x: number, y: number) => void;
  disabled?: boolean;
};

export function RefBadge({
  reference,
  lane,
  sync,
  drag,
  onCheckout,
  onMenu,
  disabled = false,
}: RefBadgeProps) {
  const { t } = useI18n();
  const label =
    reference.kind === "tag"
      ? "Tag"
      : reference.kind === "stash"
        ? "Stash"
        : reference.kind === "remote"
          ? t("graph.ref.remote")
          : reference.kind === "head"
            ? "HEAD"
            : t("graph.ref.local");
  const syncLabel = !sync
    ? ""
    : sync.state === "synced"
      ? t("graph.ref.inSyncWith", { remote: sync.remote })
      : sync.state === "unpublished"
        ? t("graph.ref.unpublished")
        : [
            sync.ahead ? t("graph.ref.aheadOf", { count: sync.ahead, remote: sync.remote }) : "",
            sync.behind ? t("graph.ref.behind", { count: sync.behind, remote: sync.remote }) : "",
          ]
            .filter(Boolean)
            .join(" · ");
  const unavailable = disabled || reference.current;
  const checkout = () => {
    if (!unavailable) onCheckout?.();
  };
  return (
    <span
      {...drag}
      role={onCheckout ? "button" : undefined}
      tabIndex={onCheckout && !unavailable ? 0 : undefined}
      aria-disabled={onCheckout ? unavailable : undefined}
      onClick={
        onCheckout
          ? (event) => {
              if (event.detail !== 2) return;
              event.preventDefault();
              event.stopPropagation();
              checkout();
            }
          : undefined
      }
      onKeyDown={
        onCheckout
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
                checkout();
              }
            }
          : undefined
      }
      onContextMenu={
        onMenu
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              onMenu(event.clientX, event.clientY);
            }
          : undefined
      }
      className={`ref-badge${onCheckout ? " ref-checkout" : ""} ref-${reference.kind} ${reference.current ? "ref-current" : ""}${drag ? " ref-draggable" : ""}`}
      style={lane ? ({ "--lane": lane, "--on-lane": onLaneVar(lane) } as CSSProperties) : undefined}
      title={`${label}: ${reference.name}${reference.current ? t("graph.ref.currentSuffix") : ""}${drag ? t("graph.ref.dragToMergeSuffix") : ""}${onCheckout && !reference.current ? t(disabled ? "graph.ref.checkoutUnavailableSuffix" : "graph.ref.doubleClickSuffix") : ""}${syncLabel ? `\n${syncLabel}` : ""}`}
    >
      <Icon
        name={
          reference.current && reference.kind === "local"
            ? "check"
            : (refIcons[reference.kind] ?? "git-branch")
        }
        size={11}
      />
      <span className="sr-only">{label}: </span>
      <RefName name={reference.name} />
      {reference.current && reference.kind === "local" && (
        <span className="ref-current-label">{t("branch.currentLower")}</span>
      )}
      {sync && (
        <span className={`ref-sync ref-sync-${sync.state}`}>
          {sync.state === "synced" ? (
            <Icon name="cloud-check" size={12} />
          ) : sync.state === "unpublished" ? (
            <Icon name="cloud-off" size={11} />
          ) : (
            syncText(sync)
          )}
          <span className="sr-only">{syncLabel}</span>
        </span>
      )}
    </span>
  );
}

type RefNameProps = { name: string };

function RefName({ name }: RefNameProps) {
  const [head, tail] = splitRefName(name);
  return (
    <span className="ref-name">
      <span className="ref-name-head">{head}</span>
      {tail && <span className="ref-name-tail">{tail}</span>}
    </span>
  );
}

// One row of the Branch / Tag column: labels that fit, then a "+N" chip opening the full list.
type RefListProps = {
  onFit: () => void;
  refs: GitRef[];
  widths: number[];
  available: number | null;
  renderBadge: (reference: GitRef) => ReactNode;
};

export function RefList({ refs, widths, available, renderBadge, onFit }: RefListProps) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const count = available === null ? refs.length : fittingRefs(widths, available);
  const hidden = refs.slice(count);
  useEffect(() => {
    if (!menu) return;
    popover.current?.focus({ preventScroll: true });
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (popover.current?.contains(target) || chip.current?.contains(target));
    const close = (event: Event) => {
      if (!inside(event.target)) setMenu(null);
    };
    const dismiss = () => setMenu(null);
    document.addEventListener("pointerdown", close, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [menu]);
  const open = () => {
    const bounds = chip.current!.getBoundingClientRect();
    const left = Math.max(8, Math.min(bounds.left, window.innerWidth - 428));
    setMenu(
      bounds.bottom + 120 < window.innerHeight
        ? { left, top: bounds.bottom + 4 }
        : { left, bottom: window.innerHeight - bounds.top + 4 },
    );
  };
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation();
  return (
    <div className="commit-refs" title={refs.map((reference) => reference.name).join(" · ")}>
      {refs.slice(0, count).map(renderBadge)}
      {hidden.length > 0 && (
        <button
          ref={chip}
          type="button"
          className="ref-more"
          aria-haspopup="dialog"
          aria-expanded={menu !== null}
          aria-label={`${t("graph.ref.moreRefs", { count: hidden.length })} · ${hidden.map((ref) => ref.name).join(", ")}`}
          title={hidden.map((reference) => reference.name).join("\n")}
          onClick={(event) => {
            event.stopPropagation();
            if (menu) {
              setMenu(null);
            } else {
              open();
            }
          }}
        >
          +{hidden.length}
        </button>
      )}
      {menu &&
        hidden.length > 0 &&
        createPortal(
          <div
            ref={popover}
            className="ref-overflow"
            role="dialog"
            aria-label={t("graph.ref.refsOnCommit")}
            tabIndex={-1}
            style={menu}
            onClick={stop}
            onDoubleClick={stop}
            onContextMenu={stop}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                setMenu(null);
                chip.current?.focus();
              }
            }}
          >
            <p>{t("graph.ref.refsOnCommit")}</p>
            {refs.map(renderBadge)}
            <button
              type="button"
              onClick={() => {
                setMenu(null);
                onFit();
              }}
            >
              {t("graph.column.fitRefs")}
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

// Tag and stash visibility join the column menu, so the gear and a right-click on the headings offer the same choices.
export function graphViewMenuItems(
  visibility: GraphVisibility,
  onChange: (value: GraphVisibility) => void,
  t: (key: string) => string,
  onSettings?: () => void,
): NonNullable<MenuOptions["items"]> {
  return [
    { item: "Separator" as const },
    {
      id: "show-tags",
      text: t("graph.showAllTags"),
      checked: visibility.tags,
      action: () => onChange({ ...visibility, tags: !visibility.tags }),
    },
    {
      id: "show-stashes",
      text: t("graph.showAllStashes"),
      checked: visibility.stashes,
      action: () => onChange({ ...visibility, stashes: !visibility.stashes }),
    },
    ...(onSettings
      ? [
          { item: "Separator" as const },
          { id: "graph-settings", text: t("graph.openGraphSettings"), action: onSettings },
        ]
      : []),
  ];
}

// Lists what is hidden from the graph so it can be shown again without hunting for it in the sidebar.
type HiddenRefsProps = {
  visibility: GraphVisibility;
  refs: readonly GitRef[];
  onChange: (value: GraphVisibility) => void;
};

export function HiddenRefs({ visibility, refs, onChange }: HiddenRefsProps) {
  const { t } = useI18n();
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (menu.current && !menu.current.contains(event.target as Node)) {
        menu.current.open = false;
      }
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const hidden = visibility.hiddenBranches ?? [];
  const branches = refs.filter(
    (reference) =>
      (reference.kind === "local" || reference.kind === "remote") &&
      hidden.includes(`${reference.kind}:${reference.name}`),
  );
  const count = branches.length + (visibility.tags ? 0 : 1) + (visibility.stashes ? 0 : 1);
  if (!count) return null;
  const show = (kind: "local" | "remote", name: string) => {
    const keys = branchVisibilityKeys(kind, [name], refs);
    onChange({ ...visibility, hiddenBranches: hidden.filter((key) => !keys.includes(key)) });
  };
  const label = t("graph.hiddenRefsCount", { count });
  return (
    <details
      ref={menu}
      className="graph-options hidden-refs"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          menu.current!.open = false;
          menu.current?.querySelector<HTMLElement>("summary")?.focus();
        }
      }}
    >
      <summary aria-label={label} title={label}>
        <Icon name="eye-off" size={14} />
        <span>{count}</span>
      </summary>
      <fieldset aria-label={t("graph.hiddenRefs")}>
        <legend>{t("graph.hiddenRefs")}</legend>
        <ul>
          {!visibility.tags && (
            <li>
              <Icon name="tag" size={14} />
              <span>{t("graph.hiddenTags")}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={t("graph.showAllTags")}
                title={t("graph.showAllTags")}
                onClick={() => onChange({ ...visibility, tags: true })}
              >
                <Icon name="eye" size={14} />
              </button>
            </li>
          )}
          {!visibility.stashes && (
            <li>
              <Icon name="archive" size={14} />
              <span>{t("graph.hiddenStashes")}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={t("graph.showAllStashes")}
                title={t("graph.showAllStashes")}
                onClick={() => onChange({ ...visibility, stashes: true })}
              >
                <Icon name="eye" size={14} />
              </button>
            </li>
          )}
          {branches.map((reference) => (
            <li key={`${reference.kind}:${reference.name}`}>
              <Icon name={reference.kind === "local" ? "git-branch" : "cloud"} size={14} />
              <span title={reference.name}>{reference.name}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={t("sidebar.showBranch", { name: reference.name })}
                title={t("sidebar.showBranch", { name: reference.name })}
                onClick={() => show(reference.kind as "local" | "remote", reference.name)}
              >
                <Icon name="eye" size={14} />
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="hidden-refs-show-all"
          onClick={() => {
            onChange({ ...visibility, tags: true, stashes: true, hiddenBranches: [] });
            menu.current!.open = false;
          }}
        >
          {t("graph.showAllHidden")}
        </button>
      </fieldset>
    </details>
  );
}
