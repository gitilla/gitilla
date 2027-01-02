import { useI18n } from "./i18n";
import { useRef } from "react";
import { Icon } from "./WorkspaceControls";
import type { WorkflowDefinition, WorkflowRunSnapshot } from "./workflows";

type WorkflowQuickMenuProps = {
  workflowList: WorkflowDefinition[];
  activeWorkflowRun: WorkflowRunSnapshot | null;
  onShow: () => void;
  onRun: (id: string) => void;
};

export function WorkflowQuickMenu({
  workflowList,
  activeWorkflowRun,
  onShow,
  onRun,
}: WorkflowQuickMenuProps) {
  const { t } = useI18n();
  const quickRunMenu = useRef<HTMLDetailsElement>(null);
  const favorites = workflowList.filter((workflow) => workflow.favorite);
  if (!favorites.length && activeWorkflowRun?.status !== "pausedConflict") return null;
  return (
    <details
      ref={quickRunMenu}
      className={`workflows-quick-menu${activeWorkflowRun?.status === "pausedConflict" ? " has-paused" : ""}`}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          quickRunMenu.current!.open = false;
          quickRunMenu.current?.querySelector<HTMLElement>("summary")?.focus();
        }
      }}
    >
      <summary aria-label={t("workflows.quickRun")} title={t("workflows.quickRun")}>
        <Icon name="zap" size={14} />
        <Icon name="chevron-down" size={11} />
      </summary>
      <div className="workflows-quick-popover">
        {activeWorkflowRun?.status === "pausedConflict" && (
          <>
            <button
              type="button"
              className="workflows-quick-item"
              onClick={() => {
                quickRunMenu.current!.open = false;
                onShow();
              }}
            >
              <span>⚠ {activeWorkflowRun.workflowName}</span>
              <small>{t("workflows.resume")}</small>
            </button>
            <div className="workflows-quick-sep" />
          </>
        )}
        {favorites.map((wf) => (
          <button
            key={wf.id}
            type="button"
            className="workflows-quick-item"
            onClick={() => {
              quickRunMenu.current!.open = false;
              onRun(wf.id);
            }}
          >
            <span>{wf.name}</span>
            <Icon name="play" size={11} />
          </button>
        ))}
        <div className="workflows-quick-sep" />
        <button
          type="button"
          className="workflows-quick-item"
          onClick={() => {
            quickRunMenu.current!.open = false;
            onShow();
          }}
        >
          <span>{t("workflows.manageAll")}</span>
          <Icon name="zap" size={12} />
        </button>
      </div>
    </details>
  );
}
