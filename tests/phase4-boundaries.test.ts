import assert from "node:assert/strict";
import { test } from "node:test";
import { simulateDeployment } from "../src/deployment.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { makeTrace, replayTrace } from "../src/run-trace.ts";

const action = { id: "phase4-boundary", source: "GUI" } as const;

test("R1: colliding synthetic allocation IDs retain foreign reservations and deterministic replay", () => {
  const workspace = createReferenceWorkspace();
  const reference = workspace.snapshot;
  assert.ok(reference.deployment);
  assert.equal(
    simulateDeployment(reference, reference.deployment).allocations[0]?.id,
    "sim-weight-0",
  );
  assert.ok(
    workspace.dispatch({
      ...action,
      type: "CREATE_DEVICE",
      device: { id: "other", kind: "engine", name: "Other", enabled: true },
    }).ok,
  );
  assert.ok(
    workspace.dispatch({
      ...action,
      type: "ALLOCATE",
      allocations: ["sim-weight-0", "sim-weight-0-1"].map((id) => ({
        id,
        ownerId: "other",
        deviceId: "gpu",
        kind: id === "sim-weight-0" ? ("MODEL_WEIGHTS" as const) : ("KV_CACHE" as const),
        requestedBytes: 23,
        method: "configured" as const,
      })),
    }).ok,
  );
  const reserved = workspace.snapshot.allocations;
  assert.ok(workspace.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  const after = workspace.snapshot;
  assert.equal(after.deployment?.status, "ready");
  assert.ok(
    after.allocations.some((row) => row.id === "sim-weight-0-2" && row.ownerId === "engine"),
  );
  assert.deepEqual(
    after.allocations.filter((row) => row.ownerId === "other"),
    reserved,
  );
  const run = workspace.lastRun;
  assert.ok(run);
  assert.ok(replayTrace(makeTrace(run)).ok);
  assert.ok(workspace.dispatch({ ...action, type: "STOP_SIMULATION" }).ok);
  assert.deepEqual(workspace.snapshot.allocations, reserved);
});

test("R2: a trace outside the existing numeric range cannot be exported silently", () => {
  const workspace = createReferenceWorkspace();
  const maxContext = 1_000_000_001;
  assert.ok(
    workspace.dispatch({
      ...action,
      type: "REGISTER_MODEL",
      metadata: {
        id: "numeric-test",
        architecture: "mha",
        parameters: 1,
        layers: 1,
        hidden: 1,
        heads: 1,
        kvHeads: 1,
        headDim: 1,
        maxContext,
      },
    }).ok,
  );
  const plan = workspace.snapshot.deployment;
  assert.ok(plan);
  const { status: _status, events: _events, ...settings } = plan;
  assert.ok(
    workspace.dispatch({
      ...action,
      type: "RUN_ENGINE_COMMAND",
      settings: { ...settings, model: "numeric-test", context: maxContext, gpuLayers: 1 },
    }).ok,
  );
  const project: Experiment = {
    projectId: "test-p4",
    name: "P4",
    createdAt: "2000-01-01T00:00:00.000Z",
    active: "A",
    a: { workspace, positions: new Map() },
  };
  assert.throws(
    () => encodeExperiment(project, true),
    /Cannot save project with trace: Invalid trace number/,
  );
  const plain = encodeExperiment(project, false);
  const restored = decodeExperiment(plain);
  assert.equal(restored.a.workspace.snapshot.deployment?.context, maxContext);
  assert.equal(restored.a.importedTrace, undefined);
  assert.equal(encodeExperiment(restored, false), plain);
});
