import assert from "node:assert/strict";
import {
  commitRepair,
  compareRepairEvidence,
  openRepairComparison,
  previewRepair,
  repairBound,
  repairRunEvidence,
  restoreRepair,
} from "../src/deployment-repair.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import type { Action, Workspace } from "../src/workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

type Body<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;
function apply(w: Workspace, body: Body) {
  const answer = w.dispatch({ ...body, id: "example-phase24", source: "GUI" });
  assert(answer.ok, JSON.stringify(answer));
}
function failed(workspace: Workspace, field: string, value: number) {
  const shell = new WorkspaceShell(workspace);
  shell.execute("config set " + field + " " + value);
  apply(workspace, { type: "RUN_SIMULATION" });
  const session = openRepairComparison(workspace);
  assert(session);
  return session;
}
const w = createReferenceWorkspace();
const s = failed(w, "context", 8192);
const option = previewRepair(s, { kind: "gpuLayers", value: 30 });
assert(option.kind === "preview");
const applyOption = commitRepair(s, w, option, false);
assert(applyOption.receipt?.started);
apply(w, { type: "RUN_SIMULATION" });
const actual = repairRunEvidence(applyOption.receipt, w);
assert(actual);
assert.equal(compareRepairEvidence(option.expected, actual), null);
apply(w, { type: "STOP_SIMULATION" });
assert("restored" in restoreRepair(applyOption.receipt, w, false));
assert.equal(w.snapshot.deployment?.gpuLayers, 32);
assert.equal(w.snapshot.deployment?.status, "idle");
const small = createReferenceWorkspace();
apply(small, { type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 567108863 } });
const transfer = previewRepair(failed(small, "context", 8192), { kind: "gpuLayers", value: 30 });
assert(transfer.kind === "preview" && transfer.expected.status === "failed");
const p = repairBound(failed(createReferenceWorkspace(), "parallel", 3), "parallel");
const c = repairBound(s, "context");
assert(
  c.kind === "bound" &&
    c.best.change.value === 4500 &&
    p.kind === "bound" &&
    p.best.change.value === 1,
);
const report = {
  mode: "Simulation",
  failed: s.original.rows,
  expansions: [previewRepair(s, { kind: "capacity", deviceId: "gpu", value: 12884901888 })],
  context: { best: c.best.change.value, next: c.nextValue },
  parallel: { best: p.best.change.value, next: p.nextValue },
  cache: ["q8_0-f16", "q8_0-q8_0"].map((layout) =>
    previewRepair(s, { kind: "kvLayout", value: layout as "q8_0-f16" | "q8_0-q8_0" }),
  ),
  layer31: previewRepair(s, { kind: "gpuLayers", value: 31 }),
  layer30: actual.rows,
  idealInt8: previewRepair(s, { kind: "precision", value: "int8" }),
  transferFailure: transfer.expected.rows,
  restoration: {
    gpuLayers: w.snapshot.deployment?.gpuLayers,
    status: w.snapshot.deployment?.status,
  },
};
console.log(JSON.stringify(report, (key, value) => (key === "events" ? undefined : value), 2));
