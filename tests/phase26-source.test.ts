import assert from "node:assert/strict";
import { test } from "node:test";
import { schedulingReference } from "../examples/phase19.ts";
import { comparePrefixReuse, prefixReuseReference } from "../src/prefill-scheduling.ts";
import { schedulingSource } from "../src/request-scheduling.ts";
import {
  captureSchedulingFacts,
  deriveSchedulingSource,
  readSchedulingFacts,
} from "../src/scheduling-source.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("Phase 26 recalculates repeat-document evidence after JSON transfer", () => {
  for (const engine of ["sglang", "vllm"] as const) {
    const workspace = schedulingReference(engine);
    const facts = captureSchedulingFacts(workspace.snapshot);
    const live = schedulingSource(workspace.snapshot);
    const rebuilt = deriveSchedulingSource(
      readSchedulingFacts(JSON.parse(JSON.stringify(facts))),
      null,
    );
    assert.deepEqual(rebuilt, { ...live, revision: null });
    assert.deepEqual(facts, readSchedulingFacts(JSON.parse(JSON.stringify(facts))));
    const comparison = comparePrefixReuse(rebuilt, prefixReuseReference, 4, 4);
    if (engine === "sglang") {
      assert.deepEqual([comparison.cold.summary.input, comparison.warm.summary.input], [18, 10]);
      assert.deepEqual([comparison.cold.summary.last, comparison.warm.summary.last], [10, 7]);
    }
    assert.equal(rebuilt.scope, "memory-only");
  }
});

test("Phase 26 derives 1 byte boundary from facts and rejects spoofed source data", () => {
  const workspace = schedulingReference("sglang");
  const baseline = schedulingSource(workspace.snapshot);
  const reducedBudget = 8_000_442_367;
  new WorkspaceShell(workspace).execute(
    `fault add vram-pressure pressure gpu ${baseline.budget - reducedBudget}`,
  );
  const facts = readSchedulingFacts(
    JSON.parse(JSON.stringify(captureSchedulingFacts(workspace.snapshot))),
  );
  const derived = deriveSchedulingSource(facts, null);
  assert.equal(derived.budget, reducedBudget);
  assert.equal(derived.gpuPressure, baseline.budget - reducedBudget);
  const comparison = comparePrefixReuse(derived, prefixReuseReference, 4, 4);
  assert.equal(comparison.warm.reuse?.lookups.C.step, 7);
  assert.equal(comparison.warm.summary.last, 9);
  assert.throws(() => readSchedulingFacts({ ...facts, budget: reducedBudget }), /invalid fields/);
  assert.throws(
    () => readSchedulingFacts({ ...facts, model: { ...facts.model, parameters: 1 } }),
    /model|Routed/i,
  );
  assert.throws(
    () => readSchedulingFacts({ ...facts, gpu: { ...facts.gpu, other: "0" } }),
    /source.gpu.other/,
  );
});
