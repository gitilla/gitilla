import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildWorkflowTemplate,
  createEmptyStep,
  moveStep,
  validateWorkflowDraft,
  workflowChainNodes,
} from "./workflows.ts";

test("workflowChainNodes collapses contiguous promoted branches cleanly", () => {
  const wf = buildWorkflowTemplate("promote-int-main");
  const nodes = workflowChainNodes(wf.steps);
  assert.deepEqual(nodes, [
    { kind: "branch", label: "dev" },
    { kind: "branch", label: "int" },
    { kind: "branch", label: "main" },
    { kind: "tag", label: "tag {{next_patch}}" },
  ]);
});

test("moveStep reorders steps without mutating input", () => {
  const steps = [
    createEmptyStep("fetch"),
    createEmptyStep("command"),
    createEmptyStep("createTag"),
  ];
  const moved = moveStep(steps, 2, 0);
  assert.equal(moved[0].type, "createTag");
  assert.equal(moved[1].type, "fetch");
  assert.equal(moved[2].type, "command");
  assert.equal(steps[0].type, "fetch");
});

test("validateWorkflowDraft catches invalid workflow definitions", () => {
  const valid = buildWorkflowTemplate("promote-uat-prod");
  assert.equal(validateWorkflowDraft(valid), null);

  assert.equal(validateWorkflowDraft({ ...valid, name: "   " }), "nameRequired");
  assert.equal(validateWorkflowDraft({ ...valid, steps: [] }), "stepsRequired");
  assert.equal(
    validateWorkflowDraft({
      ...valid,
      steps: [
        {
          type: "promote",
          source: "dev",
          target: "dev",
          strategy: "auto",
          pullBefore: true,
          pushAfter: true,
        },
      ],
    }),
    "promoteSameBranch",
  );
  assert.equal(
    validateWorkflowDraft({
      ...valid,
      steps: [{ type: "command", command: "   " }],
    }),
    "commandRequired",
  );
});
