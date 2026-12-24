import assert from "node:assert/strict";
import { test } from "node:test";
import { schedulingReference } from "../examples/phase19.ts";
import { prefillReference, prefixReuseReference } from "../src/prefill-scheduling.ts";
import { referenceRequests, schedulingSource } from "../src/request-scheduling.ts";
import {
  firstSchedulingDifference,
  readSchedulingInput,
  runSchedulingExperiment,
} from "../src/scheduling-evidence.ts";
import {
  captureSchedulingFacts,
  deriveSchedulingSource,
  readSchedulingFacts,
} from "../src/scheduling-source.ts";

test("Phase 26 finds a 1 B discrepancy without depending on the current workspace", () => {
  const original = schedulingReference("sglang");
  const source = schedulingSource(original.snapshot);
  const point = { side: "right", requestId: "B", step: 5, phase: "write" } as const;
  const input = readSchedulingInput(
    { view: "reuse", rows: prefixReuseReference, prefix: 4, budget: 4 },
    source,
  );
  const { evidence } = runSchedulingExperiment(source, input, point);
  const savedFacts = JSON.stringify(captureSchedulingFacts(original.snapshot));
  const replay = deriveSchedulingSource(readSchedulingFacts(JSON.parse(savedFacts)), null);
  const actual = runSchedulingExperiment(replay, input, point).evidence;
  assert.equal(firstSchedulingDifference(evidence, actual), null);
  const saved = JSON.parse(JSON.stringify(evidence));
  saved.right.summary.peak.bill.required--;
  assert.deepEqual(firstSchedulingDifference(saved, actual), {
    path: "expected.right.summary.peak.bill.required",
    file: 8_000_442_367,
    actual: 8_000_442_368,
  });
  assert.equal(
    firstSchedulingDifference(Object.fromEntries(Object.entries(evidence).reverse()), actual),
    null,
  );
  assert.throws(
    () => runSchedulingExperiment(replay, input, { ...point, step: 8 }),
    /checkpoint.step/,
  );
});

test("Phase 26 evidence keeps FIFO results, unavailable side and rule-specific input", () => {
  const batch = schedulingSource(schedulingReference("sglang").snapshot);
  const input = readSchedulingInput({ view: "batch", rows: referenceRequests, prefix: 384 }, batch);
  const { evidence } = runSchedulingExperiment(batch, input, null);
  assert("summary" in evidence.left);
  assert.equal(evidence.left.summary.last, 6);
  assert.equal(evidence.right.summary.last, 4);
  assert.throws(() => readSchedulingInput({ ...input, budget: 4 }, batch), /invalid fields/);
  assert.throws(
    () => readSchedulingInput({ ...input, rows: [{ ...input.rows[0], id: 1 }] }, batch),
    /request fields/,
  );
  const prefill = schedulingSource(
    schedulingReference("sglang", 8192, 3, "lab:moe-mla-4b", 0).snapshot,
  );
  const plan = readSchedulingInput(
    { view: "prefill", rows: prefillReference, prefix: 0, budget: 3 },
    prefill,
  );
  const e = runSchedulingExperiment(prefill, plan, null).evidence;
  assert("unavailable" in e.left);
  assert.equal(e.left.unavailable?.minimum, 4);
});

test("Phase 26 bounds queue length and reconstructs a compact 282560-step experiment", () => {
  const source = schedulingSource(
    schedulingReference("sglang", 16384, 1, "lab:moe-mla-4b", 0).snapshot,
  );
  const rows = Array.from({ length: 32 }, (_, i) => ({
    id: `R${i}`,
    arrivalStep: 4096,
    inputTokens: 8191,
    outputTokens: 512,
  }));
  const plan = { view: "prefill", rows, prefix: 0, budget: 1 };
  assert.doesNotThrow(() => readSchedulingInput({ ...plan, rows: rows.slice(0, 1) }, source));
  for (const invalid of [[], [...rows, { ...rows[0], id: "R32" }], [rows[0], rows[0]]])
    assert.throws(() => readSchedulingInput({ ...plan, rows: invalid }, source));
  const { evidence, run } = runSchedulingExperiment(source, readSchedulingInput(plan, source), {
    side: "right",
    requestId: "R31",
    step: 282049,
    phase: "start",
  });
  assert.equal(run.end, 282560);
  assert("summary" in evidence.right);
  assert.equal(evidence.right.summary.last, 282560);
  assert(Buffer.byteLength(JSON.stringify(evidence)) < 64 * 1024);
  const batch = readSchedulingInput(
    { view: "batch", rows: rows.map((r) => ({ ...r, inputTokens: 7680 })), prefix: 0 },
    source,
  );
  assert.equal(runSchedulingExperiment(source, batch, null).run.end, 20480);
});

test("Phase 26 compares per-row evidence even when the experiment total is unchanged", () => {
  const source = schedulingSource(
    schedulingReference("sglang", 8192, 1, "lab:moe-mla-4b", 0).snapshot,
  );
  const rows = [
    { id: "Z", inputTokens: 1, outputTokens: 2, arrivalStep: 0 },
    { id: "A", inputTokens: 1, outputTokens: 1, arrivalStep: 0 },
  ];
  const run = (ordered: typeof rows) =>
    runSchedulingExperiment(
      source,
      readSchedulingInput({ view: "batch", rows: ordered, prefix: 0 }, source),
      null,
    ).evidence;
  const original = run(rows);
  const changed = run([...rows].reverse());
  assert("summary" in original.right && "summary" in changed.right);
  assert.equal(original.right.summary.last, changed.right.summary.last);
  assert.equal(original.right.requests[0].id, "Z");
  assert.equal(changed.right.requests[0].id, "A");
  const altered = { ...original, right: { ...original.right, requests: changed.right.requests } };
  assert(firstSchedulingDifference(original, altered)?.path.includes("requests"));
});
