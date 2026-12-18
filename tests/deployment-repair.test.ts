import assert from "node:assert/strict";
import test from "node:test";
import {
  canRestoreRepair,
  commitRepair,
  compareRepairEvidence,
  minimumRepairCapacity,
  openRepairComparison,
  previewRepair,
  repairBound,
  repairRunEvidence,
  restoreRepair,
} from "../src/deployment-repair.ts";
import {
  copyBaseline,
  decodeExperiment,
  type Experiment,
  encodeExperiment,
} from "../src/experiment.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import type { Action, Workspace } from "../src/workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

type Body<T = Action> = T extends Action ? Omit<T, "source" | "id"> : never;
const apply = (w: Workspace, action: Body) => {
  const result = w.dispatch({ ...action, id: "phase24-test", source: "GUI" });
  assert(result.ok, JSON.stringify(result));
};
function fixture(config = "config set context 8192") {
  const w = createReferenceWorkspace();
  const shell = new WorkspaceShell(w);
  shell.execute(config);
  const run = () => apply(w, { type: "RUN_SIMULATION" });
  const compare = () => {
    const s = openRepairComparison(w);
    assert(s, JSON.stringify(w.diagnoses.at(-1)?.accounts));
    return s;
  };
  return { w, run, compare };
}
const row = (v: ReturnType<typeof previewRepair>, pool: "gpu" | "ram" | "storage") => {
  assert(v.kind === "preview", JSON.stringify(v));
  const answer = v.expected.rows.find((r) => r.pool === pool);
  assert(answer);
  return answer;
};
test("P24-02/03/04/05/06/08/09/10 single-variable reference oracles and isolation", () => {
  const { w, run, compare } = fixture();
  run();
  const s = compare();
  const original = s.original.rows[0];
  assert.deepEqual(
    [original.required, original.margin, original.added],
    [9073741824, -483807232, 0],
  );
  const before = [w.snapshot, w.diagnoses, w.lastRun, w.runEpoch];
  const capacity = previewRepair(s, { kind: "capacity", deviceId: "gpu", value: 12884901888 });
  assert.deepEqual(
    [row(capacity, "gpu").required, row(capacity, "gpu").margin],
    [9073741824, 3811160064],
  );
  assert.equal(
    previewRepair(s, { kind: "capacity", deviceId: "gpu", value: 8589934592 }).kind,
    "invalid",
  );
  assert.equal(
    previewRepair(s, { kind: "capacity", deviceId: "gpu", value: 2 ** 53 }).kind,
    "invalid",
  );
  const bound = repairBound(s, "context");
  assert(bound.kind === "bound");
  assert.equal(bound.best.change.value, 4500);
  assert.equal(row(bound.best, "gpu").margin, 110592);
  assert.equal(bound.nextValue, 4501);
  assert.equal(bound.next.rows[0].margin, -20480);
  assert.equal(repairBound(s, "parallel").kind, "boundary");
  const int8 = previewRepair(s, { kind: "precision", value: "int8" });
  assert.equal(row(int8, "gpu").required, 5073741824);
  assert(int8.kind === "preview");
  assert.deepEqual([int8.expected.weight, int8.expected.kv], [4000000000, 1073741824]);
  const k = previewRepair(s, { kind: "kvLayout", value: "q8_0-f16" });
  assert(k.kind === "preview");
  assert.deepEqual(
    [k.expected.weight, k.expected.k, k.expected.v, row(k, "gpu").margin],
    [8000000000, 285212672, 536870912, -232148992],
  );
  const both = previewRepair(s, { kind: "kvLayout", value: "q8_0-q8_0" });
  assert.equal(row(both, "gpu").margin, 19509248);
  const layer31 = previewRepair(s, { kind: "gpuLayers", value: 31 });
  const layer30 = previewRepair(s, { kind: "gpuLayers", value: 30 });
  assert.deepEqual(
    [row(layer31, "gpu").margin, row(layer31, "ram").required],
    [-200252800, 283554432],
  );
  assert.deepEqual(
    [row(layer30, "gpu").margin, row(layer30, "ram").required],
    [83301632, 567108864],
  );
  assert.deepEqual(previewRepair(s, { kind: "precision", value: "int8" }).kind, "preview");
  assert.deepEqual([w.snapshot, w.diagnoses, w.lastRun, w.runEpoch], before);
});
test("P24-07 concurrency searches past a still-failing adjacent point", () => {
  const { w, run, compare } = fixture("config set parallel 3");
  run();
  const s = compare();
  const bound = repairBound(s, "parallel");
  assert(bound.kind === "bound");
  assert.equal(bound.best.change.value, 1);
  assert.deepEqual(
    [row(bound.best, "gpu").margin, bound.next.rows[0].margin],
    [53063680, -483807232],
  );
  apply(w, { type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 7999999999 } });
  run();
  assert.equal(repairBound(compare(), "parallel").kind, "none");
});
test("P24-10/11 plans can move pressure in either direction; no partial allocation", () => {
  const a = fixture();
  apply(a.w, { type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 567108863 } });
  apply(a.w, { type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 8506632959 } });
  a.run();
  const s = a.compare(),
    p = previewRepair(s, { kind: "gpuLayers", value: 30 });
  assert.deepEqual(
    [row(p, "gpu").margin, row(p, "ram").margin, row(p, "gpu").added, row(p, "ram").added],
    [-1, -1, 0, 0],
  );
  assert(p.kind === "preview");
  assert("reason" in commitRepair(s, a.w, p, false));
  const b = fixture("config set gpuLayers 0");
  apply(b.w, { type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 4294967296 } });
  b.run();
  const move = previewRepair(b.compare(), { kind: "gpuLayers", value: 16 });
  assert.deepEqual(
    [row(move, "gpu").required, row(move, "ram").required, row(move, "ram").margin],
    [4268435456, 4268435456, 26531840],
  );
});
test("P24-16 through 22 session guard, one real run, byte comparison, Stop and restore", () => {
  const { w, run, compare } = fixture();
  run();
  const s = compare(),
    p = previewRepair(s, { kind: "gpuLayers", value: 30 });
  assert(p.kind === "preview");
  assert("reason" in commitRepair(s, w, p, true));
  const applied = commitRepair(s, w, p, false);
  assert(applied.receipt?.started);
  assert("reason" in commitRepair(s, w, p, false));
  assert.equal(w.snapshot.deployment?.gpuLayers, 30);
  assert.equal(w.snapshot.configOrigin?.fields.find((f) => f.field === "context")?.kind, "Shell");
  apply(w, { type: "RUN_SIMULATION" });
  const actual = repairRunEvidence(applied.receipt, w);
  assert(actual);
  assert.equal(compareRepairEvidence(p.expected, actual), null);
  const gpu = actual.rows.find((entry) => entry.pool === "gpu");
  assert(gpu);
  assert.deepEqual(gpu.addedByKind, { MODEL_WEIGHTS: 7500000000, KV_CACHE: 1006632960 });
  const shifted = structuredClone(actual);
  const shiftedGpu = shifted.rows.find((entry) => entry.pool === "gpu");
  assert(shiftedGpu);
  shiftedGpu.addedByKind.MODEL_WEIGHTS = 7499999999;
  shiftedGpu.addedByKind.KV_CACHE = 1006632961;
  assert.equal(shiftedGpu.added, gpu.added);
  assert.deepEqual(compareRepairEvidence(p.expected, shifted), {
    field: "gpu.addedByKind.MODEL_WEIGHTS",
    expected: 7500000000,
    actual: 7499999999,
  });
  const cacheOnly = structuredClone(actual);
  const cacheGpu = cacheOnly.rows.find((entry) => entry.pool === "gpu");
  assert(cacheGpu);
  cacheGpu.addedByKind.KV_CACHE = 1006632961;
  cacheGpu.added++;
  assert.deepEqual(compareRepairEvidence(p.expected, cacheOnly), {
    field: "gpu.addedByKind.KV_CACHE",
    expected: 1006632960,
    actual: 1006632961,
  });
  assert.deepEqual(repairRunEvidence(applied.receipt, w), actual);
  const wrong = structuredClone(actual);
  wrong.rows[0].required = (wrong.rows[0].required ?? 0) + 1;
  assert.equal(compareRepairEvidence(p.expected, wrong)?.field, "gpu.required");
  assert.equal(canRestoreRepair(applied.receipt, w, false), false);
  assert.deepEqual(
    w.diagnoses.map((d) => d.status),
    ["failed", "ready"],
  );
  apply(w, { type: "STOP_SIMULATION" });
  assert.deepEqual(w.snapshot.allocations, []);
  assert.equal(canRestoreRepair(applied.receipt, w, false), true);
  assert("restored" in restoreRepair(applied.receipt, w, false));
  assert.equal(w.snapshot.deployment?.gpuLayers, 32);
  assert.equal(w.snapshot.deployment?.status, "idle");
  run();
  assert.equal(compare().original.rows[0].margin, -483807232);
  assert.equal(w.diagnoses.length, 2);
});
test("P24-22 restores the absence of an explicit KV layout", () => {
  const { w, run, compare } = fixture();
  run();
  const s = compare(),
    p = previewRepair(s, { kind: "kvLayout", value: "q8_0-q8_0" });
  assert(p.kind === "preview");
  const r = commitRepair(s, w, p, false);
  assert(r.receipt);
  apply(w, { type: "RUN_SIMULATION" });
  apply(w, { type: "STOP_SIMULATION" });
  assert.equal(w.snapshot.resourceProfile?.kvLayout, "q8_0-q8_0");
  assert("restored" in restoreRepair(r.receipt, w, false));
  assert.equal(w.snapshot.resourceProfile, undefined);
});

test("P24-12 vLLM boundaries, SGLang sharing and architecture constraints", () => {
  function fw(
    engine: "vllm" | "sglang",
    model: string,
    context: number,
    parallel: number,
    sharedPrefixTokens = 0,
  ) {
    const f = fixture();
    apply(f.w, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: engine });
    apply(f.w, {
      type: "CONFIGURE_DEPLOYMENT",
      settings: {
        engine,
        model,
        context,
        parallel,
        sharedPrefixTokens,
        modelDeviceId: "model",
        engineDeviceId: "engine",
        gpuLayers: 32,
        precision: "fp16",
      },
    });
    f.run();
    return f;
  }
  const g = fw("vllm", "gqa", 4497, 1).compare(),
    cb = repairBound(g, "context");
  assert(cb.kind === "bound");
  assert.equal(cb.best.change.value, 4496);
  assert.equal(cb.next.rows[0].margin, -1462272);
  assert.equal(row(cb.best, "gpu").margin, 634880);
  assert.equal(previewRepair(g, { kind: "kvLayout", value: "q8_0-q8_0" }).kind, "invalid");
  assert.equal(previewRepair(g, { kind: "gpuLayers", value: 31 }).kind, "invalid");
  assert.equal(previewRepair(g, { kind: "precision", value: "int8" }).kind, "invalid");
  const direct = fw("sglang", "gqa", 4497, 1);
  assert.equal(direct.w.diagnoses.at(-1)?.accounts[0].margin, 503808);
  for (const engine of ["sglang", "vllm"] as const) {
    const f = fw(engine, "lab:moe-mla-4b", 8192, 3, 381),
      s = f.compare(),
      pb = repairBound(s, "parallel");
    assert(pb.kind === "bound");
    assert.equal(pb.best.change.value, engine === "sglang" ? 2 : 1);
    if (engine === "sglang") assert.equal(row(pb.best, "gpu").margin, 0);
    else assert.equal(pb.next.rows[0].margin, -479232);
    assert.equal(s.plan.sharedPrefixTokens, 381);
    assert.equal(previewRepair(s, { kind: "context", value: 380 }).kind, "invalid");
  }
});
test("P24-13/14 storage evidence, retained pressure and exact boundaries", () => {
  const f = fixture("config set context 4096");
  function disk(w: Workspace) {
    apply(w, {
      type: "CREATE_DEVICE",
      device: {
        id: "disk",
        kind: "storage",
        name: "disk",
        enabled: true,
        capacityBytes: 4294967296,
      },
    });
    apply(w, {
      type: "CONNECT_DEVICES",
      connection: { id: "disk-link", kind: "CONTAINS", from: "host", to: "disk" },
    });
  }
  disk(f.w);
  f.run();
  const s = f.compare();
  assert.equal(s.original.rows[2].margin, -3705032768);
  const storage = minimumRepairCapacity(s, "disk");
  assert.deepEqual(storage, { total: 8000000064, increase: 3705032768 });
  assert.equal(minimumRepairCapacity(s, "gpu"), null);
  const threshold = previewRepair(s, { kind: "capacity", deviceId: "disk", value: storage.total });
  assert.equal(row(threshold, "storage").margin, 0);
  const a = previewRepair(s, { kind: "capacity", deviceId: "disk", value: 8589934592 });
  const p = previewRepair(s, { kind: "precision", value: "int8" });
  assert.deepEqual(
    [row(a, "storage").required, row(p, "storage").required, row(p, "storage").margin],
    [8000000064, 4000000064, 294967232],
  );
  assert.equal(
    row(previewRepair(s, { kind: "kvLayout", value: "q8_0-q8_0" }), "storage").margin,
    -3705032768,
  );
  assert(threshold.kind === "preview");
  const { receipt } = commitRepair(s, f.w, threshold, false);
  assert(receipt);
  f.run();
  const actual = repairRunEvidence(receipt, f.w);
  assert(actual);
  assert.deepEqual(actual.rows[2].addedByKind, { VIRTUAL_STORAGE: 8000000064 });
  assert.equal(compareRepairEvidence(threshold.expected, actual), null);
  const shortStorage = structuredClone(actual);
  shortStorage.rows[2].addedByKind.VIRTUAL_STORAGE = 8000000063;
  shortStorage.rows[2].added--;
  assert.deepEqual(compareRepairEvidence(threshold.expected, shortStorage), {
    field: "storage.addedByKind.VIRTUAL_STORAGE",
    expected: 8000000064,
    actual: 8000000063,
  });

  const both = fixture();
  disk(both.w);
  both.run();
  const bs = both.compare();
  assert.deepEqual(minimumRepairCapacity(bs, "disk"), storage);
  const diskOnly = previewRepair(bs, { kind: "capacity", deviceId: "disk", value: storage.total });
  assert(diskOnly.kind === "preview");
  assert.equal(row(diskOnly, "storage").margin, 0);
  assert.equal(diskOnly.expected.status, "failed");

  const u = fixture("config set gpuLayers 28"),
    sh = new WorkspaceShell(u.w);
  disk(u.w);
  sh.execute("model select qwen3-0.6b");
  sh.execute("fault add vram-pressure one gpu 8589934592");
  u.run();
  const us = u.compare(),
    ur = previewRepair(us, { kind: "capacity", deviceId: "gpu", value: 12884901888 });
  assert(ur.kind === "preview");
  assert.equal(ur.expected.status, "ready");
  assert.equal(ur.expected.scope, "memory-only");
  assert.deepEqual([row(ur, "storage").required, row(ur, "storage").range], [null, "unknown"]);
  assert.equal(minimumRepairCapacity(us, "disk"), null);
  assert.equal(minimumRepairCapacity(us, "missing"), null);
  const pressure = fixture("fault add vram-pressure one gpu 67108864");
  pressure.run();
  const ps = pressure.compare();
  assert.equal(ps.original.rows[0].margin, -14045184);
  assert.equal(
    row(previewRepair(ps, { kind: "capacity", deviceId: "gpu", value: 12884901888 }), "gpu")
      .available,
    12817793024,
  );
  const exact = fixture("config set context 4096");
  apply(exact.w, {
    type: "UPDATE_DEVICE",
    target: "gpu",
    patch: { capacityBytes: 8536871034, reservedBytes: 100 },
  });
  apply(exact.w, {
    type: "CREATE_DEVICE",
    device: { id: "other", kind: "engine", name: "other", enabled: true },
  });
  apply(exact.w, {
    type: "ALLOCATE",
    allocations: [
      {
        id: "other-use",
        deviceId: "gpu",
        ownerId: "other",
        kind: "MODEL_WEIGHTS",
        requestedBytes: 23,
        method: "analytical",
      },
    ],
  });
  exact.run();
  assert.equal(exact.compare().original.rows[0].margin, -1);
  assert.deepEqual(minimumRepairCapacity(exact.compare(), "gpu"), {
    total: 8536871035,
    increase: 1,
  });
  assert.equal(
    row(
      previewRepair(exact.compare(), { kind: "capacity", deviceId: "gpu", value: 8536871035 }),
      "gpu",
    ).margin,
    0,
  );
  assert.equal(exact.w.snapshot.allocations[0].allocatedBytes, 23);
});
test("P24-05/14 minimum capacity includes effective pressure beyond the original capacity", () => {
  function pressured() {
    const f = fixture("config set context 4096");
    const shell = new WorkspaceShell(f.w);
    shell.execute("fault add vram-pressure first gpu 4294967296");
    shell.execute("fault add vram-pressure second gpu 5368709120");
    shell.execute("fault add vram-pressure disabled gpu 1073741824");
    shell.execute("fault disable disabled");
    return f;
  }
  const f = pressured();
  f.run();
  const s = f.compare();
  assert.deepEqual(
    [s.original.rows[0].capacity, s.original.rows[0].available, s.original.rows[0].required],
    [8589934592, 0, 8536870912],
  );
  const minimum = minimumRepairCapacity(s, "gpu");
  assert.deepEqual(minimum, { total: 18200547328, increase: 9610612736 });
  const exact = previewRepair(s, { kind: "capacity", deviceId: "gpu", value: minimum.total });
  assert(exact.kind === "preview");
  assert.equal(row(exact, "gpu").margin, 0);
  const { receipt } = commitRepair(s, f.w, exact, false);
  assert(receipt);
  f.run();
  const actual = repairRunEvidence(receipt, f.w);
  assert(actual);
  assert.equal(compareRepairEvidence(exact.expected, actual), null);
  assert.equal(actual.rows[0].margin, 0);

  const short = pressured();
  apply(short.w, {
    type: "UPDATE_DEVICE",
    target: "gpu",
    patch: { capacityBytes: minimum.total - 1 },
  });
  short.run();
  assert.equal(short.compare().original.rows[0].margin, -1);
  assert.deepEqual(minimumRepairCapacity(short.compare(), "gpu"), {
    total: minimum.total,
    increase: 1,
  });

  const maxPressure = Number.MAX_SAFE_INTEGER - 8536870912;
  const max = fixture(`fault add vram-pressure max gpu ${maxPressure}`);
  max.run();
  assert.deepEqual(minimumRepairCapacity(max.compare(), "gpu"), {
    total: Number.MAX_SAFE_INTEGER,
    increase: Number.MAX_SAFE_INTEGER - 8589934592,
  });
  const overflow = fixture(`fault add vram-pressure max gpu ${maxPressure + 1}`);
  overflow.run();
  const os = overflow.compare();
  assert.equal(os.original.rows[0].available, 0);
  assert.equal(minimumRepairCapacity(os, "gpu"), null);
});
test("P24-15/16 unavailable device and recreated binding cannot reuse old confirmation", () => {
  const f = fixture("fault add gpu-unavailable gone gpu");
  f.run();
  assert.equal(openRepairComparison(f.w), null);
  const n = fixture();
  n.run();
  const s = n.compare(),
    p = previewRepair(s, { kind: "gpuLayers", value: 30 });
  assert(p.kind === "preview");
  apply(n.w, { type: "DISCONNECT_DEVICES", target: "loads" });
  apply(n.w, {
    type: "CONNECT_DEVICES",
    connection: { id: "loads", kind: "LOADS", from: "engine", to: "model" },
  });
  assert("reason" in commitRepair(s, n.w, p, false));
  assert.equal(n.w.diagnoses[0].stale, true);
  assert.equal(openRepairComparison(n.w), null);
});

test("P24-03/17/23/26 comparison does not write A/B, export, or frozen inputs", () => {
  const a = fixture();
  const initial: Experiment = {
    projectId: "phase24-project",
    name: "Phase 24 fixture",
    createdAt: "2026-12-18T00:00:00.000Z",
    sourceSchema: 6,
    active: "A",
    a: { workspace: a.w, positions: new Map() },
  };
  const project = copyBaseline(initial);
  const b = project.b;
  assert(b);
  apply(a.w, { type: "RUN_SIMULATION" });
  const frozen = a.compare(),
    cannot = previewRepair(frozen, { kind: "gpuLayers", value: 30 });
  assert(cannot.kind === "preview");
  assert("reason" in commitRepair(frozen, a.w, cannot, false));
  apply(b.workspace, { type: "RUN_SIMULATION" });
  const s = openRepairComparison(b.workspace);
  assert(s);
  const regular = encodeExperiment(project, false),
    traced = encodeExperiment(project, true);
  const p = previewRepair(s, { kind: "gpuLayers", value: 30 });
  assert(p.kind === "preview");
  assert.equal(encodeExperiment(project, false), regular);
  assert.equal(encodeExperiment(project, true), traced);
  assert("reason" in commitRepair(s, a.w, p, false));
  const applied = commitRepair(s, b.workspace, p, false);
  assert(applied.receipt);
  apply(b.workspace, { type: "RUN_SIMULATION" });
  assert.equal(a.w.snapshot.deployment?.gpuLayers, 32);
  const reopened = decodeExperiment(encodeExperiment(project, false));
  assert.equal(reopened.b?.workspace.snapshot.deployment?.gpuLayers, 30);
  assert.equal(reopened.b?.workspace.snapshot.deployment?.status, "idle");
  assert.equal(reopened.b?.workspace.diagnoses.length, 0);
  assert.equal(openRepairComparison(reopened.b!.workspace), null);
  apply(reopened.b!.workspace, { type: "RUN_SIMULATION" });
  assert.equal(
    reopened.b!.workspace.diagnoses.at(-1)?.accounts[0].result?.requiredBytes,
    8506632960,
  );
});
test("P24-05/22 RAM capacity and explicit KV restore preserve unrelated inputs", () => {
  const f = fixture("config set gpuLayers 0");
  apply(f.w, { type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 4294967296 } });
  f.run();
  const s = f.compare();
  assert.deepEqual(minimumRepairCapacity(s, "ram"), { total: 8536870912, increase: 4241903616 });
  const p = previewRepair(s, { kind: "capacity", deviceId: "ram", value: 12884901888 });
  assert(p.kind === "preview");
  assert.deepEqual([row(p, "ram").required, row(p, "ram").margin], [8536870912, 4348030976]);
  const r = commitRepair(s, f.w, p, false);
  assert(r.receipt);
  apply(f.w, { type: "RUN_SIMULATION" });
  apply(f.w, { type: "STOP_SIMULATION" });
  assert("restored" in restoreRepair(r.receipt, f.w, false));
  assert.equal(f.w.snapshot.devices.find((d) => d.id === "ram")?.capacityBytes, 4294967296);
  const q = fixture();
  apply(q.w, {
    type: "SET_RESOURCE_PROFILE",
    profile: {
      rule: "phase3-resource-v1",
      kvLayout: "q8_0-f16",
      source: "Shell",
      location: "kvLayout",
    },
  });
  q.run();
  const before = q.w.snapshot.resourceProfile;
  const k = q.compare(),
    next = previewRepair(k, { kind: "kvLayout", value: "q8_0-q8_0" });
  assert(next.kind === "preview");
  const done = commitRepair(k, q.w, next, false);
  assert(done.receipt);
  apply(q.w, { type: "RUN_SIMULATION" });
  apply(q.w, { type: "STOP_SIMULATION" });
  assert("restored" in restoreRepair(done.receipt, q.w, false));
  assert.deepEqual(q.w.snapshot.resourceProfile, before);
});
test("P24-16/19/22 unrelated revisions do not silently overwrite newer configuration", () => {
  const f = fixture(),
    w = f.w;
  f.run();
  const s = f.compare(),
    p = previewRepair(s, { kind: "gpuLayers", value: 30 });
  assert(p.kind === "preview");
  const applied = commitRepair(s, w, p, false);
  assert(applied.receipt);
  apply(w, { type: "RUN_SIMULATION" });
  apply(w, { type: "STOP_SIMULATION" });
  apply(w, { type: "UPDATE_DEVICE", target: "cpu", patch: { name: "new CPU label" } });
  assert("reason" in restoreRepair(applied.receipt, w, false));
  assert.equal(w.snapshot.deployment?.gpuLayers, 30);
  assert.equal(w.snapshot.devices.find((d) => d.id === "cpu")?.name, "new CPU label");
});

test("P24-19 version change between input commit and start is not reported as a run", () => {
  const f = fixture(),
    w = f.w;
  f.run();
  const s = f.compare(),
    p = previewRepair(s, { kind: "gpuLayers", value: 30 });
  assert(p.kind === "preview");
  const unlisten = w.subscribe(() => {
    unlisten();
    apply(w, { type: "UPDATE_DEVICE", target: "cpu", patch: { name: "updated while submitting" } });
  });
  const result = commitRepair(s, w, p, false);
  assert(result.receipt);
  assert.equal(result.receipt.started, false);
  assert.match(result.receipt.issue ?? "", /revision/i);
  assert.equal(w.snapshot.deployment?.status, "idle");
  assert.equal(w.snapshot.deployment?.gpuLayers, 30);
  assert.equal(w.diagnoses.length, 1);
  assert(!canRestoreRepair(result.receipt, w, false));
});
