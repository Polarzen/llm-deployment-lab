import assert from "node:assert/strict";
import { workspaceContextCapacity } from "../src/deployment.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { gpuPlacementRule } from "../src/gpu-sharding.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { replayTrace } from "../src/run-trace.ts";
import type { Action } from "../src/workspace.ts";

type Input<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;
const workspace = createReferenceWorkspace();
const send = (input: Input) => {
  const result = workspace.dispatch({
    ...input,
    id: "phase-27-public-example",
    source: "INTERNAL",
  });
  assert(result.ok, !result.ok ? result.message : undefined);
};
const original = workspace.snapshot.deployment;
assert(original);
const { status: _, events: __, ...settings } = original;
send({
  type: "CREATE_DEVICE",
  device: {
    id: "second-gpu",
    kind: "gpu",
    name: "gpu",
    enabled: true,
    capacityBytes: 4_294_967_296,
  },
});
send({
  type: "CONNECT_DEVICES",
  connection: { id: "host-second-gpu", from: "host", to: "second-gpu", kind: "CONTAINS" },
});
function place(first: number, second: number) {
  send({
    type: "CONFIGURE_DEPLOYMENT",
    settings: {
      ...settings,
      context: 8192,
      gpuPlacement: {
        rule: gpuPlacementRule,
        shards: [
          { deviceId: "gpu", layers: first },
          { deviceId: "second-gpu", layers: second },
        ],
      },
    },
  });
}
place(16, 16);
send({ type: "RUN_SIMULATION" });
const failure = workspace.diagnoses.at(-1);
assert.equal(failure?.gpuShards[1].marginBytes, -241_903_616);
assert.equal(workspace.snapshot.allocations.length, 0);
send({ type: "STOP_SIMULATION" });
place(17, 15);
const contextBound = workspaceContextCapacity(workspace.snapshot);
send({ type: "RUN_SIMULATION" });
const success = workspace.diagnoses.at(-1);
assert.equal(success?.gpuShards[1].marginBytes, 41_650_816);
assert.equal(workspace.snapshot.allocations.length, 4);
send({ type: "STOP_SIMULATION" });
const project: Experiment = {
  projectId: "phase-27-example",
  name: "两张合成卡",
  active: "A",
  createdAt: "2026-12-20T00:00:00.000Z",
  a: { workspace, positions: new Map() },
};
const serialized = encodeExperiment(project, true);
const restored = decodeExperiment(serialized);
assert.equal(restored.fileSchema, 8);
const trace = restored.a.importedTrace;
assert(trace);
const replay = replayTrace(trace);
assert(replay.ok);
console.log(
  JSON.stringify(
    {
      mode: "Simulation",
      rule: gpuPlacementRule,
      case: "M02",
      failure: failure?.gpuShards,
      success: success?.gpuShards,
      released: workspace.snapshot.allocations.length === 0,
      contextBound,
      replay,
    },
    null,
    2,
  ),
);
