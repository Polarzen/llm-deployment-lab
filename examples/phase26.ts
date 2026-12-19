import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { prefillReference, prefixReuseReference } from "../src/prefill-scheduling.ts";
import { referenceRequests } from "../src/request-scheduling.ts";
import { createSchedulingRecord, reproduceSchedulingRecord } from "../src/scheduling-record.ts";
import { captureSchedulingFacts } from "../src/scheduling-source.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";
import { schedulingReference } from "./phase19.ts";

const createdAt = "2026-12-19T00:00:00.000Z";
const workspace = schedulingReference("sglang");
const prefill = schedulingReference("sglang", 8192, 3, "lab:moe-mla-4b", 0);
const project: Experiment = {
  projectId: "phase26-example",
  name: "Phase 26 合成实验",
  createdAt,
  active: "A",
  a: { workspace, positions: new Map() },
};
function identity(id: string, name: string) {
  return { id, name, scene: "A" as const, createdAt };
}
const reuse = { view: "reuse" as const, rows: [...prefixReuseReference], prefix: 4, budget: 4 };
const records = [
  createSchedulingRecord(
    identity("example-batch", "批次基准"),
    captureSchedulingFacts(workspace.snapshot),
    { view: "batch", rows: [...referenceRequests], prefix: 384 },
    null,
  ),
  createSchedulingRecord(
    identity("example-prefill", "预算基准"),
    captureSchedulingFacts(prefill.snapshot),
    { view: "prefill", rows: [...prefillReference], prefix: 0, budget: 4 },
    { side: "right", requestId: "C", step: 2, phase: "write" },
  ),
  createSchedulingRecord(
    identity("example-reuse", "重复文档"),
    captureSchedulingFacts(workspace.snapshot),
    reuse,
    { side: "right", requestId: "B", step: 5, phase: "write" },
  ),
];
const experiment = encodeExperiment({ ...project, schedulingRecords: records }, false);
const changed = schedulingReference("sglang");
const shell = new WorkspaceShell(changed);
shell.execute("fault add vram-pressure phase26-reference gpu 589492224");
const exact = createSchedulingRecord(
  identity("example-exact", "恰好满足"),
  captureSchedulingFacts(changed.snapshot),
  reuse,
  null,
);
shell.execute("fault add vram-pressure phase26-extra-byte gpu 1");
const minus = createSchedulingRecord(
  identity("example-minus", "低一字节"),
  captureSchedulingFacts(changed.snapshot),
  reuse,
  null,
);
assert.equal(reproduceSchedulingRecord(exact).run.end, 10);
const exactProof = reproduceSchedulingRecord(exact).actual.right;
const minusProof = reproduceSchedulingRecord(minus).actual.right;
assert("summary" in exactProof && "summary" in minusProof);
assert.deepEqual([exactProof.summary.last, minusProof.summary.last], [7, 9]);
const reopened = decodeExperiment(experiment);
assert.equal(reopened.fileSchema, 7);
const pairs = reopened.schedulingRecords?.map((record) => {
  const result = reproduceSchedulingRecord(record);
  assert.equal(result.difference, null);
  const { left, right } = result.actual;
  assert("summary" in left && "summary" in right);
  return [left.summary.last, right.summary.last];
});
assert.deepEqual(pairs, [
  [6, 4],
  [7, 5],
  [10, 7],
]);
console.log(
  JSON.stringify({ fileSchema: 7, base: reopened.sourceSchema, pairs, exact: 7, minus: 9 }),
);
if (process.argv[2] === "--fixtures") {
  const folder = process.argv[3] ?? "dist/phase26-fixtures";
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "legacy-v6.llmlab"), encodeExperiment(project, false));
  writeFileSync(join(folder, "reproduction-v7.llmlab"), experiment);
  const data = JSON.parse(experiment);
  data.scheduling.records[2].expected.right.summary.peak.bill.required++;
  writeFileSync(join(folder, "reproduction-difference-v7.llmlab"), JSON.stringify(data));
}
