import assert from "node:assert/strict";
import { test } from "node:test";
import { type ContextCapacity, queryContextCapacity } from "../src/context-capacity.ts";
import { simulateDeployment, workspaceContextCapacity } from "../src/deployment.ts";
import { defaultConfig, expertParameters, parseModel, weightBytes } from "../src/domain.ts";
import { frameworkKv, tokenBudget } from "../src/inference-frameworks.ts";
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
test("P17-14: explicit sub-slot limits on both engines and unknown budgets", () => {
  const weights = 8_000_000_000;
  for (const frameworkEngine of ["vllm", "sglang"] as const) {
    const neededAtOne: number =
      weights + frameworkKv(frameworkEngine, { context: 1, parallel: 1 }, model).kvBytes;
    const lookup: (vram: number, maxContext?: number) => ContextCapacity = (
      vram: number,
      maxContext: number = model.maxContext,
    ): ContextCapacity =>
      queryContextCapacity({
        config: {
          ...defaultConfig,
          hardware: { ...defaultConfig.hardware, vram },
          model: model.id,
          context: 1,
          parallel: 1,
          gpuLayers: 32,
          precision: "fp16",
        },
        model: { ...model, maxContext },
        frameworkEngine,
        storageFileBytes: null,
      });
    for (const vram of [weights - 1, weights, neededAtOne - 1]) {
      assert.equal(lookup(vram).status, "no-feasible-context");
    }
    for (const vram of [neededAtOne, neededAtOne + 1]) {
      const cap = lookup(vram);
      assert.equal(cap.status, "bounded");
      assert.equal(cap.max.capacity.gpu.requiredBytes, neededAtOne);
      assert.equal(cap.max.capacity.gpu.availableBytes, vram);
    }
    const cap: ContextCapacity = lookup(8_589_934_592, 256);
    assert.equal(cap.status, "bounded");
    assert.equal(cap.max.context, 256);
    assert.equal(cap.next, null);
    assert.deepEqual(cap.limitedBy, ["model-limit"]);
  }
  assert.deepEqual(tokenBudget(null, weights, 36_864), { status: "unknown", slots: null });
  assert.equal(tokenBudget(weights, weights, 36_864).slots, 0);
  assert.equal(tokenBudget(weights - 1, weights, 36_864).status, "weights-exceed");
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

test("P17-16: virtual registration and JSON converge with direct and shell configuration", () => {
  const v = setup("sglang");
  const path = "/model-config.json";
  const custom = { ...model, id: "local-mla-example" };
  const write = (path: string, value: object) =>
    assert(
      v.ws.dispatch({
        ...action,
        type: "EDIT_VIRTUAL_FILE",
        mode: "write",
        path,
        text: JSON.stringify(value),
      }).ok,
    );
  write("/metadata.json", custom);
  v.shell.execute("model register /metadata.json");
  assert.throws(() => v.shell.execute("model register /metadata.json"), /already exists/);
  const data = {
    engine: "sglang",
    model: custom.id,
    context: 8192,
    parallel: 1,
    gpuLayers: 32,
    precision: "fp16",
    kvLayout: "f16-f16",
  };
  for (const invalid of [
    { ...data, model: "/metadata.json" },
    { ...data, engineVersion: "next" },
    { ...data, hostCommand: "ignored" },
  ]) {
    write(path, invalid);
    const before = v.ws.snapshot;
    assert.throws(() => v.shell.execute(`config apply ${path}`));
    assert.deepEqual(v.ws.snapshot, before);
  }
  write(path, data);
  v.shell.execute(`config diff ${path}`);
  v.shell.execute(`config apply ${path}`);
  const check = (workspace: typeof v.ws) => {
    const settings = workspace.snapshot.deployment;
    assert(settings);
    const result = simulateDeployment(workspace.snapshot, settings);
    return [
      settings.model,
      settings.engine,
      result.status,
      ...result.events
        .filter((e) => e.type === "KV_CACHE_ESTIMATED" || e.type === "RESOURCE_CHECK_COMPLETED")
        .map((e) => [e.after.kvBytes, e.after.capacity?.gpu]),
    ];
  };
  const direct = setup("sglang");
  assert(direct.ws.dispatch({ ...action, type: "REGISTER_MODEL", metadata: custom }).ok);
  const config = direct.ws.snapshot.deployment;
  assert(config);
  assert(
    direct.ws.dispatch({
      ...action,
      type: "CONFIGURE_DEPLOYMENT",
      settings: {
        engineDeviceId: config.engineDeviceId,
        modelDeviceId: config.modelDeviceId,
        model: custom.id,
        engine: "sglang",
        context: 8192,
        parallel: 1,
        gpuLayers: 32,
        precision: "fp16",
      },
    }).ok,
  );
  assert.deepEqual(check(direct.ws), check(v.ws));
  direct.shell.execute(`model select ${custom.id}`);
  direct.shell.execute("config set context 8192");
  assert.deepEqual(check(direct.ws), check(v.ws));
});

test("P17-18/19: faults respect architecture, unknown is not zero, and historical evidence survives edits", () => {
  const { ws, shell } = setup("sglang");
  shell.execute("config set context 8192");
  const affected = "lab:moe-mla-4b";
  const current = ws.snapshot.deployment;
  assert(current);
  const put = (field: "ropeKeyDim" | "kvLatentDim" | "kvHeads") =>
    assert(
      ws.dispatch({
        ...action,
        type: "PUT_FAULT",
        fault: {
          id: "mask",
          target: current.modelDeviceId,
          kind: "metadata-missing",
          enabled: true,
          duration: "run",
          field,
        },
      }).ok,
    );
  put("ropeKeyDim");
  shell.execute("simulate");
  assert.equal(
    ws.snapshot.deployment?.events.some((e) => e.type === "FAULT_APPLIED"),
    false,
  );
  shell.execute("service stop");
  shell.execute(`model select ${affected}`);
  for (const field of ["ropeKeyDim", "kvLatentDim"] as const) {
    assert(ws.dispatch({ ...action, type: "REMOVE_FAULT", target: "mask" }).ok);
    put(field);
    shell.execute("simulate");
    assert.equal(ws.snapshot.deployment?.events.at(-1)?.type, "MODEL_METADATA_MISSING");
    assert.equal(ws.snapshot.allocations.length, 0);
    assert.equal(ws.diagnoses.at(-1)?.modelEvidence.architecture, null);
    shell.execute("service stop");
  }
  assert(ws.dispatch({ ...action, type: "REMOVE_FAULT", target: "mask" }).ok);
  put("kvHeads");
  assert(
    ws.dispatch({
      ...action,
      type: "CREATE_DEVICE",
      device: { id: "peer", kind: "engine", name: "Other service", enabled: true },
    }).ok,
  );
  assert(
    ws.dispatch({
      ...action,
      type: "ALLOCATE",
      allocations: [
        {
          id: "external-budget",
          deviceId: "gpu",
          ownerId: "peer",
          kind: "MODEL_WEIGHTS",
          method: "analytical",
          requestedBytes: 287_944_705,
        },
      ],
    }).ok,
  );
  shell.execute("simulate");
  assert.equal(ws.snapshot.deployment?.status, "failed");
  assert.equal(ws.snapshot.allocations.length, 1);
  shell.execute("service stop");
  assert.equal(
    ws.snapshot.allocations.find((a) => a.id === "external-budget")?.allocatedBytes,
    287_944_705,
  );
  assert(ws.dispatch({ ...action, type: "RELEASE", target: "peer" }).ok);
  assert.equal(ws.snapshot.allocations.length, 0);
  shell.execute("simulate");
  assert.equal(ws.snapshot.deployment?.status, "ready");
  const history = ws.diagnoses;
  assert.equal(history.length, 2);
  assert.deepEqual(
    history.map((row) => [row.status, row.modelEvidence.architecture]),
    [
      ["failed", "mla"],
      ["ready", "mla"],
    ],
  );
  shell.execute("service stop");
  shell.execute("model select gqa");
  assert.deepEqual(ws.diagnoses, history);
});
