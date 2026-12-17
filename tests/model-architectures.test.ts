import assert from "node:assert/strict";
import { test } from "node:test";
import { simulateDeployment, workspaceContextCapacity } from "../src/deployment.ts";
import { defaultConfig, expertParameters, parseModel, weightBytes } from "../src/domain.ts";
import { frameworkKv } from "../src/inference-frameworks.ts";
import { workspaceModels } from "../src/model-registry.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const model = workspaceModels.find((m) => m.id === "lab:moe-mla-4b");
assert(model?.architecture === "mla" && model.moe);
const { moe, ...geometry } = model;
const action = { id: "phase17-core", source: "GUI" } as const;
function setup(engine: "vllm" | "sglang") {
  const ws = createReferenceWorkspace();
  assert(
    ws.dispatch({ ...action, type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: engine }).ok,
  );
  const shell = new WorkspaceShell(ws);
  shell.execute(`engine set ${engine}`);
  return { ws, shell };
}

test("P17-06..08: strict geometry and expert invariants; selection never discounts resident weights", () => {
  assert.equal(parseModel(geometry).architecture, "mla");
  for (const [activeExperts, expected] of [
    [1, 1_200_000_000],
    [2, 1_600_000_000],
    [8, 4_000_000_000],
  ]) {
    const changed = parseModel({ ...geometry, moe: { ...moe, activeExperts } });
    assert.equal(expertParameters(changed)?.active, expected);
    assert.equal(expertParameters(changed)?.common, 800_000_000);
    assert.equal(expertParameters(changed)?.totalRouted, 3_200_000_000);
    assert.equal(weightBytes(defaultConfig, changed), 8_000_000_000);
    assert.equal(
      frameworkKv("sglang", { context: 8192, parallel: 1 }, changed).kvBytes,
      301_989_888,
    );
  }
  const { kvLatentDim: _, ...missing } = geometry;
  for (const raw of [
    missing,
    { ...geometry, headDim: 128 },
    { ...geometry, kvHeads: 8 },
    { ...geometry, ropeKeyDim: 0 },
    { ...geometry, kvLatentDim: 1.5 },
    { ...geometry, hidden: -1 },
    { ...geometry, moe: { ...moe, expertLayers: 33 } },
    { ...geometry, moe: { ...moe, activeExperts: 9 } },
    { ...geometry, moe: { ...moe, parametersPerExpert: Number.MAX_SAFE_INTEGER } },
    { ...geometry, moe: { ...moe, parametersPerExpert: Number.MAX_SAFE_INTEGER + 1 } },
  ])
    assert.throws(() => parseModel(raw));
});
test("P17-09/10: three runs isolate residency from cache", () => {
  const { ws, shell } = setup("sglang");
  shell.execute("config set context 8192");
  for (const [id, kv, margin, status] of [
    ["gqa", 1_073_741_824, -483_807_232, "failed"],
    ["lab:moe-gqa-4b", 1_073_741_824, -483_807_232, "failed"],
    ["lab:moe-mla-4b", 301_989_888, 287_944_704, "ready"],
  ] as const) {
    shell.execute(`model select ${id}`);
    shell.execute("simulate");
    const d = ws.snapshot.deployment;
    assert.equal(d?.status, status);
    const check = d?.events.find((e) => e.type === "RESOURCE_CHECK_COMPLETED");
    assert.equal(check?.after.weightBytes, 8_000_000_000);
    assert.equal(check?.after.kvBytes, kv);
    assert.equal(8_589_934_592 - (check?.after.capacity?.gpu.requiredBytes ?? 0), margin);
    assert.equal(
      ws.snapshot.allocations
        .filter((a) => a.deviceId === "gpu")
        .reduce((bytes, entry) => bytes + entry.allocatedBytes, 0),
      status === "ready" ? 8_000_000_000 + kv : 0,
    );
    shell.execute("service stop");
    assert.equal(ws.snapshot.allocations.length, 0);
  }
});
test("P17-10..14: exact MLA components, per-sequence blocks, bounds, and ±1 B", () => {
  const key = frameworkKv("sglang", { context: 8192, parallel: 1 }, model);
  assert("latentBytes" in key);
  assert.deepEqual(
    [key.latentBytesPerSlot, key.ropeKeyBytesPerSlot, key.latentBytes, key.ropeKeyBytes],
    [32768, 4096, 268435456, 33554432],
  );
  const vary = (fields: Partial<typeof geometry>) =>
    frameworkKv("sglang", { context: 8192, parallel: 1 }, parseModel({ ...geometry, ...fields }))
      .kvBytes;
  assert.equal(vary({ ropeKeyDim: 80 }) - key.kvBytes, 8_388_608);
  assert.equal(vary({ heads: 64 }), key.kvBytes);
  const v = frameworkKv("vllm", { context: 8193, parallel: 1 }, model);
  assert.equal(v.paddingBytes, 552960);
  assert.equal(
    v.kvBytes - frameworkKv("sglang", { context: 8193, parallel: 1 }, model).kvBytes,
    552960,
  );
  assert.equal(frameworkKv("vllm", { context: 8001, parallel: 2 }, model).slots, 16032);
  for (const engine of ["vllm", "sglang"] as const) {
    const { ws, shell } = setup(engine);
    shell.execute("model select lab:moe-mla-4b");
    for (const parallel of [1, 2]) {
      shell.execute(`config set parallel ${parallel}`);
      const cap = workspaceContextCapacity(ws.snapshot);
      assert.equal(cap.status, "bounded");
      assert.equal(
        cap.max.context,
        engine === "vllm" ? (parallel === 1 ? 16000 : 8000) : parallel === 1 ? 16003 : 8001,
      );
      assert.equal(cap.next?.context, cap.max.context + 1);
      assert.equal(cap.next?.capacity.gpu.fits, false);
    }
  }
  const { ws, shell } = setup("sglang");
  shell.execute("model select lab:moe-mla-4b");
  shell.execute("config set context 16003");
  for (const reservedBytes of [0, 1]) {
    assert(
      ws.dispatch({ ...action, type: "UPDATE_DEVICE", target: "gpu", patch: { reservedBytes } }).ok,
    );
    const state = ws.snapshot;
    assert(state.deployment);
    const run = simulateDeployment(state, state.deployment);
    assert.equal(run.status, reservedBytes ? "failed" : "ready");
    assert.equal(
      run.events.find((e) => e.type === "RESOURCE_CHECK_COMPLETED")?.after.capacity?.gpu
        .requiredBytes,
      8_589_934_592,
    );
  }
});
test("P17-15: incompatible scope is rejected atomically; explicit and default FP16 agree", () => {
  const { ws, shell } = setup("sglang");
  shell.execute("model select lab:moe-mla-4b");
  const before = ws.snapshot;
  for (const input of [
    "engine set llama.cpp",
    "engine set ollama",
    "config set gpuLayers 1",
    "config set gpuLayers 0",
    "config set precision int8",
    "config set kvLayout q8_0-f16",
  ]) {
    assert.throws(() => shell.execute(input));
    assert.deepEqual(ws.snapshot, before);
  }
  shell.execute("config set kvLayout f16-f16");
  shell.execute("config kv confirm");
  assert.equal(ws.snapshot.resourceProfile?.kvLayout, "f16-f16");
  assert.equal(workspaceContextCapacity(ws.snapshot).status, "bounded");
});
