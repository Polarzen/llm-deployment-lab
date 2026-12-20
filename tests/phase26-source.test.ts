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

test("Phase 26 pins model definitions and independently verifies known and unknown file evidence", () => {
  const workspace = schedulingReference("vllm", 64, 1, "gqa", 0);
  const known = captureSchedulingFacts(workspace.snapshot);
  assert.equal(known.model.architecture, "gqa");
  assert.equal(known.modelRevision, "workspace-models-v1");
  const knownBytes = known.fileProof.bytes;
  assert(knownBytes !== null && knownBytes > 0);
  assert.equal(
    deriveSchedulingSource(readSchedulingFacts(known), null).fileBytes,
    known.fileProof.bytes,
  );
  assert.throws(
    () => readSchedulingFacts({ ...known, modelRevision: "different" }),
    /modelRevision/,
  );
  assert.throws(
    () =>
      readSchedulingFacts({
        ...known,
        fileProof: { ...known.fileProof, bytes: knownBytes - 1 },
      }),
    /fileProof/,
  );
  const catalogWorkspace = schedulingReference("vllm", 64, 1, "gqa", 0);
  const deployment = catalogWorkspace.snapshot.deployment;
  assert(deployment);
  const { status: _status, events: _events, ...settings } = deployment;
  const configured = catalogWorkspace.dispatch({
    id: "catalog-model",
    source: "GUI",
    type: "CONFIGURE_DEPLOYMENT",
    settings: { ...settings, model: "qwen3-0.6b", gpuLayers: 28 },
  });
  assert(configured.ok, JSON.stringify(configured));
  const catalog = captureSchedulingFacts(catalogWorkspace.snapshot);
  assert.match(catalog.modelRevision ?? "", /^[a-f0-9]{40}$/);
  assert.equal(catalog.fileProof.bytes, null);
  assert.equal(deriveSchedulingSource(readSchedulingFacts(catalog), null).scope, "memory-only");

  assert(
    workspace.dispatch({
      id: "custom-model",
      source: "GUI",
      type: "REGISTER_MODEL",
      metadata: {
        ...known.model,
        id: "isolated-gqa",
        parameters: 250000000,
      },
    }).ok,
  );
  new WorkspaceShell(workspace).execute("model select isolated-gqa");
  const custom = captureSchedulingFacts(workspace.snapshot);
  assert.equal(custom.modelRevision, null);
  const isolated = deriveSchedulingSource(
    readSchedulingFacts(JSON.parse(JSON.stringify(custom))),
    null,
  );
  assert.equal(isolated.model.id, "isolated-gqa");
  assert.equal(isolated.weights, 500000000);
  assert.equal(isolated.fileBytes, null);
});

test("P26-05/06: serialized bindings and independent pool charges survive reconstruction", () => {
  const workspace = schedulingReference("vllm", 64, 1, "gqa", 0);
  new WorkspaceShell(workspace).execute("fault add vram-pressure pressure gpu 101");
  const captured = captureSchedulingFacts(workspace.snapshot);
  const bytes = captured.fileProof.bytes;
  assert(bytes !== null && bytes > 0);
  const baseline = deriveSchedulingSource(captured, null);
  const historical = {
    ...captured,
    settings: {
      ...captured.settings,
      engineDeviceId: "archived-engine",
      modelDeviceId: "archived-model",
    },
    gpu: { ...captured.gpu, reserved: 103, other: 107 },
    ram: { ...captured.ram, reserved: 109, other: 113 },
    storage: { id: "archive-disk", capacity: bytes + 127 + 131, reserved: 127, other: 131 },
  };
  const roundTrip = (value: unknown) =>
    deriveSchedulingSource(readSchedulingFacts(JSON.parse(JSON.stringify(value))), null);
  const rebuilt = roundTrip(historical);
  assert.deepEqual(rebuilt.binding, { engine: "archived-engine", model: "archived-model" });
  assert.equal(rebuilt.device, captured.gpu.id);
  assert.equal(rebuilt.gpuReserved, 103);
  assert.equal(rebuilt.gpuOther, 107);
  assert.equal(rebuilt.gpuPressure, 101);
  assert.equal(rebuilt.budget, captured.gpu.capacity - 103 - 107 - 101);
  assert.equal(rebuilt.budget, baseline.budget - 103 - 107);
  assert.equal(rebuilt.config.hardware.ram, captured.ram.capacity - 109 - 113);
  assert.equal(rebuilt.scope, "modeled-pools");
  assert.equal(rebuilt.config.hardware.storage, bytes);
  assert.equal(rebuilt.fileBytes, bytes);
  assert.throws(
    () =>
      roundTrip({
        ...historical,
        storage: { ...historical.storage, capacity: historical.storage.capacity - 1 },
      }),
    /storage requirement/,
  );
  assert.throws(() => roundTrip({ ...historical, fileProof: null }), /fileProof/);
  assert.equal(roundTrip({ ...historical, storage: null }).scope, "memory-only");
});
