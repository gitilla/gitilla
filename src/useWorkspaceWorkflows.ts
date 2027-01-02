import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { WorkflowDefinition, WorkflowRunSnapshot } from "./workflows";

export function useWorkspaceWorkflows(
  repositoryPath: string,
  bare: boolean,
  refreshRevision: number,
) {
  const [workflowList, setWorkflowList] = useState<WorkflowDefinition[]>([]);
  const [activeWorkflowRun, setActiveWorkflowRun] = useState<WorkflowRunSnapshot | null>(null);
  useEffect(() => {
    if (bare) return;
    let cancelled = false;
    void Promise.all([
      invoke<WorkflowDefinition[]>("workflows_list", { path: repositoryPath }).catch(() => []),
      invoke<WorkflowRunSnapshot | null>("workflows_active_run", { path: repositoryPath }).catch(
        () => null,
      ),
    ]).then(([list, activeRun]) => {
      if (cancelled) return;
      setWorkflowList(list);
      setActiveWorkflowRun(activeRun);
    });
    return () => {
      cancelled = true;
    };
  }, [repositoryPath, bare, refreshRevision]);
  return { workflowList, setWorkflowList, activeWorkflowRun, setActiveWorkflowRun };
}
