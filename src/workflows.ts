export type WorkflowScope = "global" | "repo" | "shared";

export type MergeStrategy = "auto" | "fast-forward" | "no-ff";

export type WorkflowStep =
  | { type: "fetch"; remote?: string | null; prune: boolean }
  | {
      type: "promote";
      source: string;
      target: string;
      strategy: MergeStrategy;
      pullBefore: boolean;
      pushAfter: boolean;
      remote?: string | null;
    }
  | { type: "checkout"; branch: string }
  | { type: "merge"; source: string; strategy: MergeStrategy }
  | { type: "push"; branch?: string | null; remote?: string | null; pushTags: boolean }
  | {
      type: "createTag";
      name: string;
      message?: string | null;
      push: boolean;
      remote?: string | null;
      promptName: boolean;
    }
  | { type: "command"; command: string; cwd?: string | null; label?: string | null };

export type WorkflowStepType = WorkflowStep["type"];

export type WorkflowGuardrails = {
  autoStash: boolean;
  restoreBranch: boolean;
};

export type WorkflowDefinition = {
  id: string;
  name: string;
  description?: string | null;
  scope: WorkflowScope;
  repoPath?: string | null;
  favorite: boolean;
  steps: WorkflowStep[];
  guardrails: WorkflowGuardrails;
  lastRunAt?: number | null;
  lastRunStatus?: string | null;
};

export type StepPreview = {
  index: number;
  summary: string;
  detail: string | null;
  commitsCount: number | null;
  fastForward: boolean | null;
  warning: string | null;
  commandPreview: string | null;
};

export type PreflightReport = {
  workflowId: string;
  workflowName: string;
  scope: WorkflowScope;
  currentBranch: string | null;
  workingTreeClean: boolean;
  dirtyCount: number;
  willAutoStash: boolean;
  latestTag: string | null;
  suggestedPatch: string;
  suggestedMinor: string;
  suggestedMajor: string;
  needsTagInput: boolean;
  defaultTag: string;
  untrustedCommands: string[];
  stepPreviews: StepPreview[];
};

export type StepStatus = "pending" | "running" | "done" | "conflict" | "failed" | "skipped";

export type StepRunState = {
  index: number;
  title: string;
  status: StepStatus;
  detail: string | null;
  output: string | null;
  durationMs: number | null;
};

export type RunStatus = "running" | "pausedConflict" | "completed" | "failed" | "aborted";

export type WorkflowRunSnapshot = {
  runId: string;
  workflowId: string;
  workflowName: string;
  repoPath: string;
  status: RunStatus;
  currentStep: number;
  steps: StepRunState[];
  conflictFiles: string[];
  originalBranch: string | null;
  autoStashed: boolean;
  resolvedTag: string | null;
  error: string | null;
};

export type ChainNode = {
  kind: "branch" | "tag" | "command" | "action";
  label: string;
};

/** Builds a compact visual pill chain summarizing a workflow's steps (e.g. dev -> int -> main -> tag). */
export function workflowChainNodes(steps: readonly WorkflowStep[]): ChainNode[] {
  const nodes: ChainNode[] = [];
  const pushBranch = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const prev = nodes[nodes.length - 1];
    if (prev?.kind === "branch" && prev.label === trimmed) return;
    nodes.push({ kind: "branch", label: trimmed });
  };

  for (const step of steps) {
    switch (step.type) {
      case "fetch":
        if (steps.length <= 3) nodes.push({ kind: "action", label: "fetch" });
        break;
      case "promote":
        pushBranch(step.source);
        pushBranch(step.target);
        break;
      case "checkout":
        pushBranch(step.branch);
        break;
      case "merge":
        nodes.push({ kind: "action", label: `merge ${step.source}` });
        break;
      case "push":
        nodes.push({
          kind: "action",
          label: step.pushTags ? "push --tags" : step.branch ? `push ${step.branch}` : "push",
        });
        break;
      case "createTag":
        nodes.push({ kind: "tag", label: `tag ${step.name.trim() || "{{next_patch}}"}` });
        break;
      case "command":
        nodes.push({
          kind: "command",
          label: step.label?.trim() || step.command.trim().slice(0, 28) || "cmd",
        });
        break;
    }
  }
  return nodes;
}

export function moveStep(steps: readonly WorkflowStep[], from: number, to: number): WorkflowStep[] {
  if (from === to || from < 0 || to < 0 || from >= steps.length || to >= steps.length) {
    return [...steps];
  }
  const next = [...steps];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function createEmptyStep(
  type: WorkflowStepType,
  currentBranch?: string | null,
): WorkflowStep {
  const base = currentBranch?.trim() || "dev";
  switch (type) {
    case "fetch":
      return { type: "fetch", remote: "origin", prune: true };
    case "promote":
      return {
        type: "promote",
        source: base,
        target: base === "main" ? "prod" : "main",
        strategy: "auto",
        pullBefore: true,
        pushAfter: true,
        remote: "origin",
      };
    case "checkout":
      return { type: "checkout", branch: base };
    case "merge":
      return { type: "merge", source: base, strategy: "auto" };
    case "push":
      return { type: "push", branch: null, remote: "origin", pushTags: false };
    case "createTag":
      return {
        type: "createTag",
        name: "{{next_patch}}",
        message: "Release {{tag}}",
        push: true,
        remote: "origin",
        promptName: true,
      };
    case "command":
      return { type: "command", command: "npm test", cwd: null, label: null };
  }
}

export type ValidationIssue =
  | "nameRequired"
  | "stepsRequired"
  | "promoteBranchesRequired"
  | "promoteSameBranch"
  | "branchRequired"
  | "tagNameRequired"
  | "commandRequired";

export function validateWorkflowDraft(draft: WorkflowDefinition): ValidationIssue | null {
  if (!draft.name.trim()) return "nameRequired";
  if (draft.steps.length === 0) return "stepsRequired";
  for (const step of draft.steps) {
    if (step.type === "promote") {
      if (!step.source.trim() || !step.target.trim()) return "promoteBranchesRequired";
      if (step.source.trim() === step.target.trim()) return "promoteSameBranch";
    } else if (step.type === "checkout") {
      if (!step.branch.trim()) return "branchRequired";
    } else if (step.type === "merge") {
      if (!step.source.trim()) return "branchRequired";
    } else if (step.type === "createTag") {
      if (!step.name.trim()) return "tagNameRequired";
    } else if (step.type === "command") {
      if (!step.command.trim()) return "commandRequired";
    }
  }
  return null;
}

export type WorkflowTemplateKey = "promote-int-main" | "promote-uat-prod" | "quick-tag";

export function buildWorkflowTemplate(
  key: WorkflowTemplateKey,
  scope: WorkflowScope = "repo",
): WorkflowDefinition {
  const id = `wf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  switch (key) {
    case "promote-int-main":
      return {
        id,
        name: "dev → int → main + Tag",
        description: null,
        scope,
        repoPath: null,
        favorite: true,
        steps: [
          { type: "fetch", remote: "origin", prune: true },
          {
            type: "promote",
            source: "dev",
            target: "int",
            strategy: "auto",
            pullBefore: true,
            pushAfter: true,
            remote: "origin",
          },
          {
            type: "promote",
            source: "int",
            target: "main",
            strategy: "no-ff",
            pullBefore: true,
            pushAfter: true,
            remote: "origin",
          },
          {
            type: "createTag",
            name: "{{next_patch}}",
            message: "Release {{tag}}",
            push: true,
            remote: "origin",
            promptName: true,
          },
        ],
        guardrails: { autoStash: true, restoreBranch: true },
      };
    case "promote-uat-prod":
      return {
        id,
        name: "dev → uat → prod",
        description: null,
        scope,
        repoPath: null,
        favorite: false,
        steps: [
          { type: "fetch", remote: "origin", prune: true },
          {
            type: "promote",
            source: "dev",
            target: "uat",
            strategy: "auto",
            pullBefore: true,
            pushAfter: true,
            remote: "origin",
          },
          {
            type: "promote",
            source: "uat",
            target: "prod",
            strategy: "no-ff",
            pullBefore: true,
            pushAfter: true,
            remote: "origin",
          },
        ],
        guardrails: { autoStash: true, restoreBranch: true },
      };
    case "quick-tag":
      return {
        id,
        name: "Release Tag SemVer",
        description: null,
        scope: "global",
        repoPath: null,
        favorite: false,
        steps: [
          { type: "fetch", remote: "origin", prune: true },
          {
            type: "createTag",
            name: "{{next_patch}}",
            message: "Release {{tag}}",
            push: true,
            remote: "origin",
            promptName: true,
          },
        ],
        guardrails: { autoStash: true, restoreBranch: true },
      };
  }
}
