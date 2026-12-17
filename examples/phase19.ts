import assert from "node:assert/strict";
import type { NewEngine } from "../src/inference-frameworks.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import {
  compareScheduling,
  referenceRequests,
  scheduleAt,
  schedulingSource,
} from "../src/request-scheduling.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

export const action = { id: "phase19-schedule", source: "GUI" } as const;
export function schedulingReference(
  engine: NewEngine,
  context = 8192,
  parallel = 2,
  model = "lab:moe-mla-4b",
  prefix = 384,
) {
  const workspace = createReferenceWorkspace();
  assert(
    workspace.dispatch({
      ...action,
      type: "INSTALL_VIRTUAL_SOFTWARE",
      target: "os",
      software: engine,
    }).ok,
  );
  const shell = new WorkspaceShell(workspace);
  for (const command of [
    `engine set ${engine}`,
    `model select ${model}`,
    `config set context ${context}`,
    `config set parallel ${parallel}`,
    `config set sharedPrefixTokens ${prefix}`,
  ])
    shell.execute(command);
  return workspace;
}
export const request = (id: string, total: number, output: number, arrivalStep = 0) => ({
  id,
  arrivalStep,
  inputTokens: total - output,
  outputTokens: output,
});
function example() {
  const s = schedulingSource(schedulingReference("sglang").snapshot);
  const v = schedulingSource(schedulingReference("vllm").snapshot);
  const baseline = compareScheduling(s, referenceRequests);
  assert.deepEqual(baseline.difference, { last: -2, totalWait: -5, peak: 0 });
  assert.deepEqual(
    baseline.fixed.requests.map((row) => row.kind === "completed" && row.start),
    [0, 0, 4, 4],
  );
  assert.deepEqual(
    baseline.continuous.requests.map((row) => row.kind === "completed" && row.start),
    [0, 0, 1, 2],
  );
  assert.equal(scheduleAt(baseline.continuous, 1).bill.remaining, 110592);
  assert.equal(compareScheduling(v, referenceRequests, 381).continuous.end, 8);
  assert.equal(compareScheduling(s, referenceRequests, 381).continuous.end, 4);
  const serial = schedulingSource(
    schedulingReference("sglang", 16384, 3, "lab:moe-mla-4b", 0).snapshot,
  );
  const blocked = compareScheduling(serial, [
    request("A", 9000, 2),
    request("B", 8000, 1),
    request("C", 1000, 1),
  ]);
  assert.deepEqual(
    scheduleAt(blocked.continuous, 0).waiting.map((row) => row.reason),
    ["memory", "fifo"],
  );
  const reject = compareScheduling(serial, [
    request("A", 16004, 1),
    request("B", 1000, 1),
    request("C", 1000, 1, 5),
  ]);
  assert.equal(reject.continuous.summary.rejected, 1);
  assert.equal(scheduleAt(reject.continuous, 3).bill.cache, 0);
  assert.equal(scheduleAt(reject.continuous, 3).bill.weights, 8000000000);
  assert.equal(scheduleAt(reject.continuous, 6).bill.required, 0);
  console.log(
    JSON.stringify({
      rule: baseline.rule,
      fixed: baseline.fixed.summary,
      continuous: baseline.continuous.summary,
      difference: baseline.difference,
    }),
  );
}
if (import.meta.main) example();
