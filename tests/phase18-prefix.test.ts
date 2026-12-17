import assert from "node:assert/strict";
import { test } from "node:test";
import { architectureRules } from "../src/architecture-evidence.ts";
import { workspaceContextCapacity, workspacePrefixCapacity } from "../src/deployment.ts";
import {
  decodeExperiment,
  type Experiment,
  encodeExperiment,
  projectWriteSchema,
} from "../src/experiment.ts";
import { previewFramework } from "../src/framework-preflight.ts";
import { frameworkKv, inferenceRules, type NewEngine } from "../src/inference-frameworks.ts";
import { workspaceModels } from "../src/model-registry.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { readReviewReport } from "../src/report-review.ts";
import { phase3ResourceRules } from "../src/resource-evidence.ts";
import { makeTrace, replayTrace } from "../src/run-trace.ts";
import { sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

export const modelId = "lab:moe-mla-4b";
const model = workspaceModels.find((m) => m.id === modelId)!;
export const action = { id: "phase18-check", source: "GUI" } as const;
export function setup(
  engine: NewEngine,
  prefix = 0,
  context = 8192,
  parallel = 2,
  model = modelId,
) {
  const ws = createReferenceWorkspace();
  assert(
    ws.dispatch({ ...action, type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: engine }).ok,
  );
  const shell = new WorkspaceShell(ws);
  for (const cmd of [
    "engine set " + engine,
    "model select " + model,
    "config set context " + context,
    "config set parallel " + parallel,
    "config set sharedPrefixTokens " + prefix,
  ])
    shell.execute(cmd);
  const project: Experiment = {
    projectId: "phase18",
    name: "Phase 18",
    createdAt: "2000-01-01T00:00:00.000Z",
    active: "A",
    a: { workspace: ws, positions: new Map() },
  };
  return { shell, ws, project };
}
test("P18-05: MLA without experts uses the same component bytes for default and explicit FP16", () => {
  const { ws, shell } = setup("sglang", 0, 8192, 2);
  assert(model.architecture === "mla");
  const { moe: _moe, ...denseMla } = model;
  assert(
    ws.dispatch({
      ...action,
      type: "REGISTER_MODEL",
      metadata: { ...denseMla, id: "mla-no-experts" },
    }).ok,
  );
  shell.execute("model select mla-no-experts");
  const plan = ws.snapshot.deployment;
  assert(plan);
  const { status: _status, events: _events, ...settings } = plan;
  const draft = {
    ...settings,
    context: "8192",
    parallel: "2",
    gpuLayers: "32",
    sharedPrefixTokens: "4096",
  };
  const read = () => {
    const r = previewFramework(ws.snapshot, draft);
    assert(r.kind === "simulation");
    assert(
      r.evidence.cacheDetail && "latentBytes" in r.evidence.cacheDetail,
      JSON.stringify(r.issues),
    );
    const k = r.evidence.cacheDetail;
    return [
      r.evidence.weights,
      k.bytesPerTokenPerSequence,
      k.latentBytesPerSlot,
      k.ropeKeyBytesPerSlot,
      k.latentBytes,
      k.ropeKeyBytes,
    ];
  };
  assert.equal(ws.snapshot.resourceProfile, undefined);
  const expected = [8000000000, 36864, 32768, 4096, 402653184, 50331648];
  assert.deepEqual(read(), expected);
  assert(
    ws.dispatch({
      ...action,
      type: "SET_RESOURCE_PROFILE",
      profile: {
        rule: phase3ResourceRules,
        kvLayout: "f16-f16",
        source: "GUI",
        location: "kvLayout",
      },
    }).ok,
  );
  assert.deepEqual(read(), expected);
});
test("P18-08/09: block and token reservation, alignment, and complete sharing", () => {
  const kv = (e: NewEngine, s: number, p = 3) =>
    frameworkKv(e, { context: 4097, parallel: p, sharedPrefixTokens: s }, model);
  for (const [s, eligible] of [
    [1, 0],
    [15, 0],
    [16, 16],
    [17, 16],
  ])
    assert.equal(kv("vllm", s).prefix?.eligible, eligible);
  assert.equal(kv("vllm", 31, 1).prefix?.savedSlots, 0);
  const a = kv("vllm", 31),
    b = kv("sglang", 31);
  assert.deepEqual(
    [a.paddingSlots, a.slots, a.kvBytes, a.prefix?.unsharedPrefixTail, a.prefix?.savedSlots],
    [45, 12304, 453574656, 15, 32],
  );
  assert.deepEqual(
    [b.slots, b.kvBytes, b.prefix?.eligible, b.prefix?.savedSlots],
    [12229, 450809856, 31, 62],
  );
  assert.deepEqual([kv("vllm", 4097).slots, kv("sglang", 4097).slots], [4144, 4097]);
});
test("P18-10/11/12/18: thresholds commit only actual weights and physical cache", () => {
  for (const [engine, s, slots, margin] of [
    ["sglang", 0, 16384, -14045184],
    ["sglang", 380, 16004, -36864],
    ["sglang", 381, 16003, 0],
    ["sglang", 384, 16000, 110592],
    ["vllm", 381, 16016, -479232],
    ["vllm", 383, 16016, -479232],
    ["vllm", 384, 16000, 110592],
  ] as const) {
    const { ws } = setup(engine, s);
    assert(ws.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
    const p = ws.snapshot.deployment!;
    const c = p.events.find((e) => e.type === "RESOURCE_CHECK_COMPLETED")!.after.capacity!.gpu;
    assert.equal(c.availableBytes - c.requiredBytes, margin);
    assert.equal(
      (
        p.events.find((e) => e.type === "KV_CACHE_ESTIMATED")!.diagnostic.inputs as {
          slots: number;
        }
      ).slots,
      slots,
    );
    const gpu = ws.snapshot.allocations.filter((a) => a.deviceId === "gpu");
    assert.equal(
      gpu.reduce((sum, a) => sum + a.allocatedBytes, 0),
      margin >= 0 ? c.requiredBytes : 0,
    );
    assert.equal(p.status, margin >= 0 ? "ready" : "failed");
    assert(ws.dispatch({ ...action, type: "STOP_SIMULATION" }).ok);
    assert.equal(ws.snapshot.allocations.length, 0);
  }
});
test("P18-13/15/16: read-only forward-verified inverse and traditional geometry", () => {
  for (const [engine, threshold, max, next, gqa] of [
    ["vllm", 384, 10048, -1069056, 3696],
    ["sglang", 381, 10049, -36864, 3692],
  ] as const) {
    const { ws, shell } = setup(engine);
    const snapshot = ws.snapshot;
    const p = workspacePrefixCapacity(snapshot);
    assert.equal(p.status, "bounded");
    assert.equal(p.minimum.prefix, threshold);
    assert(p.previous && !p.previous.capacity.gpu.fits);
    assert(p.minimum.capacity.gpu.fits);
    assert.deepEqual(ws.snapshot, snapshot);
    assert(shell.execute("capacity prefix").includes(String(threshold)));
    assert.throws(() => shell.execute("capacity apply"), /Preview context/);
    shell.execute("config set sharedPrefixTokens 4096");
    const c = workspaceContextCapacity(ws.snapshot);
    assert.equal(c.status, "bounded");
    assert.equal(c.max.context, max);
    assert(c.next);
    assert.equal(c.next.capacity.gpu.availableBytes - c.next.capacity.gpu.requiredBytes, next);
    const k = frameworkKv(engine, { context: 8192, parallel: 2, sharedPrefixTokens: 4096 }, model);
    assert.deepEqual([k.prefix?.savedKvBytes, k.slots], [150994944, 12288]);
    assert("latentBytes" in k);
    assert.deepEqual([k.latentBytes, k.ropeKeyBytes], [402653184, 50331648]);
    const x = workspacePrefixCapacity(setup(engine, 0, 4096, 2, "gqa").ws.snapshot);
    assert.equal(x.status, "bounded");
    assert.equal(x.minimum.prefix, gqa);
  }
});
test("P18-06/07/21/22: explicit zero, isolated replay, mixed A/B, stale key and trace tampering", () => {
  const { ws, shell, project } = setup("sglang", 381);
  assert.equal(projectWriteSchema(project), 6);
  assert.throws(() => shell.execute("config set context 380"), /sharedPrefixTokens/);
  assert.throws(() => shell.execute("engine set ollama"), /sharedPrefixTokens/);
  assert(ws.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  const trace = makeTrace(ws.lastRun!);
  assert.equal(trace.versions.schemaVersion, 5);
  assert.equal(replayTrace(trace).ok, true);
  const reopened = decodeExperiment(encodeExperiment(project, true));
  assert.equal(reopened.sourceSchema, 6);
  assert.equal(reopened.a.workspace.snapshot.allocations.length, 0);
  assert.equal(reopened.a.workspace.snapshot.deployment?.sharedPrefixTokens, 381);
  const raw = JSON.parse(encodeExperiment(project, true));
  raw.a.trace.expected.events.find((e: { type: string }) => e.type === "KV_CACHE_ESTIMATED")
    .diagnostic.inputs.prefix.physicalSlots++;
  assert.throws(() => decodeExperiment(JSON.stringify(raw)), /trace/);
  const mix = { ...project, a: setup("sglang").project.a, b: reopened.a };
  assert.equal(
    decodeExperiment(encodeExperiment(mix, false)).b?.workspace.snapshot.deployment
      ?.sharedPrefixTokens,
    381,
  );
  assert(ws.dispatch({ ...action, type: "STOP_SIMULATION" }).ok);
  shell.execute("config set sharedPrefixTokens 0");
  assert.equal(ws.snapshot.deployment?.sharedPrefixTokens, undefined);
  assert.equal(projectWriteSchema(project, false), 5);
  assert.equal(projectWriteSchema({ ...reopened, a: { ...reopened.a, workspace: ws } }, true), 6);
});
test("P18-23/24: independent scans preserve an invalid candidate and check fixed evidence", async () => {
  for (const engine of ["vllm", "sglang"] as const) {
    const { project } = setup(engine, 4096);
    for (const [axis, values] of [
      ["context", [4095, 4096, 10048, 10049, 10050]],
      ["parallel", [1, 2, 3]],
    ] as const) {
      const plan = JSON.stringify({
        kind: "llmlab-sweep",
        version: 4,
        projectSchema: 6,
        scene: "A",
        resourceRule: inferenceRules[engine],
        kvLayout: "f16-f16",
        axis,
        values,
        budget: { maxPoints: values.length },
        architectureRules,
        sharedPrefixRule: "shared-prefix-v1",
        sharedPrefixTokens: 4096,
      });
      const result = await bindSweep(project, plan, 0).run({ yieldPoint: async () => {} });
      assert.equal(result.status, "complete");
      assert.deepEqual(
        result.points.map((p) => p.status),
        axis === "context"
          ? ["rejected", "ready", "ready", engine === "vllm" ? "failed" : "ready", "failed"]
          : ["ready", "ready", "failed"],
      );
      const report = readReviewReport(sweepReportJson(result));
      assert.equal(report.version, 4);
      const changed = JSON.parse(sweepReportJson(result));
      changed.points[1].modelEvidence.cache.prefix.savedSlots++;
      if (changed.baselinePoint.value === changed.points[1].value)
        changed.baselinePoint.modelEvidence.cache.prefix.savedSlots++;
      assert.throws(() => readReviewReport(JSON.stringify(changed)), /Prefix evidence/);
    }
  }
});

test("P18-14/25: bounded constant geometry across traditional and large batches", () => {
  const base = workspaceModels.find((m) => m.id === "gqa");
  assert(base && base.architecture === "gqa");
  assert(model.architecture === "mla");
  const models = [
    { ...base, id: "test-mha", architecture: "mha" as const, kvHeads: base.heads },
    base,
    { ...base, id: "test-mqa", architecture: "mqa" as const, kvHeads: 1 },
    ...workspaceModels.filter((m) => m.moe || m.architecture === "mla"),
    { ...model, id: "test-custom", kvLatentDim: 256, ropeKeyDim: 32, moe: undefined },
  ];
  for (const candidate of models) {
    const independent = frameworkKv("sglang", { context: 64, parallel: 3 }, candidate);
    const shared = frameworkKv(
      "sglang",
      { context: 64, parallel: 3, sharedPrefixTokens: 32 },
      candidate,
    );
    assert.equal(independent.bytesPerTokenPerSequence, shared.bytesPerTokenPerSequence);
    assert.equal(independent.kvBytes - shared.kvBytes, 64 * shared.bytesPerTokenPerSequence);
  }
  const big = frameworkKv(
    "sglang",
    { context: 8192, parallel: 65536, sharedPrefixTokens: 8192 },
    model,
  );
  assert.equal(big.slots, 8192);
  assert.equal(big.prefix?.savedSlots, 536862720);
});
test("P18-16/19: no solution, no prefix required, exact one-byte budget, fault and GPU reconnect", () => {
  const { ws } = setup("sglang");
  function gpu(capacityBytes: number) {
    assert(
      ws.dispatch({ ...action, type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes } }).ok,
    );
  }
  for (const [budget, expected] of [
    [8589934591, 382],
    [8589934592, 381],
    [8589934593, 381],
    [8603979776, 0],
  ] as const) {
    gpu(budget);
    const row = workspacePrefixCapacity(ws.snapshot);
    assert.equal(row.status, "bounded");
    assert.equal(row.minimum.prefix, expected);
  }
  gpu(8000000000);
  const impossible = workspacePrefixCapacity(ws.snapshot);
  assert.equal(impossible.status, "no-feasible-prefix");
  assert.equal(impossible.maximumSharing.capacity.gpu.requiredBytes, 8301989888);
  gpu(8589934592);
  assert(
    ws.dispatch({
      ...action,
      type: "PUT_FAULT",
      fault: {
        id: "p",
        kind: "vram-pressure",
        bytes: 1,
        target: "gpu",
        enabled: true,
        duration: "run",
      },
    }).ok,
  );
  const pressure = workspacePrefixCapacity(ws.snapshot);
  assert.equal(pressure.status, "bounded");
  assert.equal(pressure.minimum.prefix, 382);
  assert(
    ws.dispatch({
      ...action,
      type: "PUT_FAULT",
      fault: {
        id: "m",
        kind: "metadata-missing",
        field: "kvLatentDim",
        target: "model",
        enabled: true,
        duration: "run",
      },
    }).ok,
  );
  const masked = workspacePrefixCapacity(ws.snapshot);
  assert.equal(masked.status, "indeterminate");
  assert.equal(masked.reason, "metadata-missing");
  assert(ws.dispatch({ ...action, type: "DISCONNECT_DEVICES", target: "has-gpu" }).ok);
  assert.throws(() => workspacePrefixCapacity(ws.snapshot), /attached enabled GPU/);
  assert(
    ws.dispatch({
      ...action,
      type: "CONNECT_DEVICES",
      connection: { id: "reconnect", from: "host", to: "gpu", kind: "CONTAINS" },
    }).ok,
  );
  assert.equal(workspacePrefixCapacity(ws.snapshot).status, "indeterminate");
});

test("P18-17: JSON key order, true origin, stale apply and explicit clear", () => {
  const { ws, shell } = setup("sglang", 381);
  const write = (text: string) =>
    assert(
      ws.dispatch({
        ...action,
        type: "EDIT_VIRTUAL_FILE",
        mode: "write",
        path: "/prefix.json",
        text,
      }).ok,
    );
  const diff = () => shell.execute("config diff /prefix.json");
  for (const input of [
    '{"sharedPrefixTokens":40,"context":50}',
    '{"context":50,"sharedPrefixTokens":40}',
  ]) {
    write(input);
    assert.match(diff(), /sharedPrefixTokens/);
    shell.execute("config apply /prefix.json");
    assert.equal(ws.snapshot.deployment?.sharedPrefixTokens, 40);
    assert.equal(ws.snapshot.deployment?.context, 50);
    assert.equal(
      ws.snapshot.configOrigin?.fields.find((x) => x.field === "sharedPrefixTokens")?.kind,
      "JSON",
    );
  }
  write('{"parallel":3}');
  diff();
  shell.execute("config apply /prefix.json");
  assert.equal(ws.snapshot.deployment?.sharedPrefixTokens, 40);
  write('{"sharedPrefixTokens":0}');
  diff();
  write('{"sharedPrefixTokens":1e0}');
  assert.throws(() => shell.execute("config apply /prefix.json"), /CONFLICT/);
  assert.match(diff(), /non-negative decimal integer/);
  assert.equal(ws.snapshot.deployment?.sharedPrefixTokens, 40);
  write('{"sharedPrefixTokens":0}');
  diff();
  shell.execute("config apply /prefix.json");
  assert.equal(ws.snapshot.deployment?.sharedPrefixTokens, undefined);
});
