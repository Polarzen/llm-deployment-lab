import assert from "node:assert/strict";
import test from "node:test";
import { resolveDeployment } from "../src/deployment-binding.ts";
import { capacityRepairTarget, compareDiagnosis, eventLink } from "../src/deployment-diagnosis.ts";
import {
  copyBaseline,
  decodeExperiment,
  type Experiment,
  encodeExperiment,
  switchScene,
} from "../src/experiment.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { makeTrace, replayTrace } from "../src/run-trace.ts";
import { type Action, Workspace } from "../src/workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

type Body<T = Action> = T extends Action ? Omit<T, "source" | "id"> : never;
function setup() {
  const w = createReferenceWorkspace(),
    shell = new WorkspaceShell(w);
  const submit = (action: Body) => w.dispatch({ ...action, id: "test", source: "GUI" });
  const apply = (action: Body) => {
    const r = submit(action);
    assert(r.ok, JSON.stringify(r));
  };
  const run = (cmd = "simulate") => shell.execute(cmd);
  const last = () => {
    const d = w.diagnoses.at(-1);
    assert(d);
    return d;
  };
  return { w, apply, submit, run, last };
}
test("P23 live capacity evidence excludes edited, stale and unattributable outcomes", () => {
  const { w, run, last, apply } = setup();
  run("config set context 8192");
  run();
  const failed = last();
  const target = capacityRepairTarget(w.snapshot, failed);
  assert.deepEqual(target, {
    serial: failed.serial,
    deviceId: "gpu",
    capacityBytes: 8589934592,
    requiredBytes: 9073741824,
    checkedAvailableBytes: 8589934592,
    shortfallBytes: 483807232,
    link: failed.events.at(-1),
  });
  assert.equal(capacityRepairTarget(w.snapshot, { ...failed, stale: true }), null);
  assert.equal(capacityRepairTarget(w.snapshot, { ...failed, limited: true }), null);
  const changed = structuredClone(failed);
  const outcome = changed.events.at(-1);
  assert(outcome);
  outcome.reason = "conflict";
  assert.equal(capacityRepairTarget(w.snapshot, changed), null);
  assert(target);
  apply({
    type: "UPDATE_DEVICE",
    target: "gpu",
    patch: { capacityBytes: target.requiredBytes - 1 },
  });
  assert.equal(capacityRepairTarget(w.snapshot, failed), null);
  run();
  assert.equal(capacityRepairTarget(w.snapshot, last())?.shortfallBytes, 1);
  assert.deepEqual(w.snapshot.allocations, []);
  apply({ type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: target.requiredBytes } });
  run();
  assert.equal(last().status, "ready");
  assert.equal(capacityRepairTarget(w.snapshot, last()), null);
});
test("P13-03 refusal after a completed run preserves revision, trace, allocations and history", () => {
  const { w, run, apply } = setup();
  run();
  run("service stop");
  apply({ type: "DISCONNECT_DEVICES", target: "loads" });
  const before = w.snapshot,
    history = w.diagnoses,
    record = w.lastRun;
  const r = resolveDeployment(before);
  assert(!r.ok);
  assert.deepEqual(r.issue.missing, { kind: "LOADS", from: "engine", to: "model" });
  assert.throws(() => run(), /INVALID/);
  assert.deepEqual([w.snapshot, w.diagnoses, w.lastRun], [before, history, record]);
  apply({ type: "CONNECT_DEVICES", connection: { id: "loads", ...r.issue.missing } });
  run();
  assert.deepEqual(
    w.diagnoses.map((d) => [d.status, d.stale]),
    [
      ["ready", true],
      ["ready", false],
    ],
  );
});
test("P13-04 shared preflight follows the executor's first rejection", () => {
  const empty = new Workspace();
  const missing = resolveDeployment(empty.snapshot);
  assert(!missing.ok);
  assert.equal(missing.issue.reason, "deployment");
  assert.equal(empty.dispatch({ type: "START_SIMULATION", id: "t", source: "GUI" }).ok, false);
  for (const id of [
    "host",
    "cpu",
    "gpu",
    "ram",
    "os",
    "model",
    "engine",
    "runs-on",
    "has-ram",
    "has-os",
    "has-cpu",
    "has-gpu",
    "software",
  ]) {
    const { w, apply, run } = setup();
    if (id === "software") run("engine set ollama");
    else if (id.includes("-")) apply({ type: "DISCONNECT_DEVICES", target: id });
    else apply({ type: "UPDATE_DEVICE", target: id, patch: { enabled: false } });
    const before = w.snapshot;
    const b = resolveDeployment(before);
    assert(!b.ok, id);
    assert.equal(b.issue.reason, id === "runs-on" ? "RUNS_ON" : id.replace("has-", ""));
    if (id.startsWith("has-")) assert.equal(b.issue.missing?.to, id.slice(4));
    else if (id === "software") assert.equal(b.issue.device?.id, "os");
    else if (id !== "runs-on") assert.equal(b.issue.device?.id, id);
    assert.throws(() => run(), { message: "INVALID: " + b.issue.message });
    assert.deepEqual(w.snapshot, before);
    assert.equal(w.diagnoses.length, 0);
  }
});
test("P13-05/07 two independent #6 outcomes, live ownership and release", () => {
  const { w, run, last } = setup();
  run("config set context 8192");
  run();
  const a = last(),
    gpu = a.accounts[0];
  assert.deepEqual(
    [
      gpu.result?.requiredBytes,
      gpu.result?.availableBytes,
      gpu.margin,
      gpu.added,
      gpu.weights,
      gpu.kv,
    ],
    [9073741824, 8589934592, -483807232, 0, 8000000000, 1073741824],
  );
  assert.equal(w.snapshot.deployment?.events[5].target, "virtual-deployment");
  assert.deepEqual(a.events[5].ids, ["gpu", "host"]);
  assert.deepEqual(a.events[5].edges, [
    { id: "has-gpu", kind: "CONTAINS", from: "host", to: "gpu" },
  ]);
  assert.equal(a.check, 5);
  run("gpu set --vram 12GiB");
  assert.equal(w.snapshot.deployment?.status, "idle");
  run();
  const b = last();
  assert.deepEqual(
    w.diagnoses.map((d) => [d.serial, d.events[5].id, d.events[5].type]),
    [
      [1, 6, "GPU_MEMORY_EXCEEDED"],
      [2, 6, "SIMULATED_SERVICE_READY"],
    ],
  );
  assert.deepEqual(
    [b.accounts[0].margin, b.accounts[0].added, b.accounts[2].result],
    [3811160064, 9073741824, undefined],
  );
  assert.deepEqual(
    b.accounts[0].commits.map((a) => [a.ownerId, a.kind, a.allocatedBytes]),
    [
      ["engine", "MODEL_WEIGHTS", 8000000000],
      ["engine", "KV_CACHE", 1073741824],
    ],
  );
  assert.equal(compareDiagnosis(a, b).differences[0].delta, 4294967296);
  run("service stop");
  assert.deepEqual(w.snapshot.allocations, []);
  assert.deepEqual(w.diagnoses, [a, b]);
});
test("P13-06 other owners, reserves, and split demands survive atomic failure", () => {
  const { w, run, apply, last } = setup();
  apply({
    type: "CREATE_DEVICE",
    device: { id: "other", kind: "engine", name: "engine", enabled: true },
  });
  apply({
    type: "UPDATE_DEVICE",
    target: "gpu",
    patch: { capacityBytes: 4268435578, reservedBytes: 100 },
  });
  apply({
    type: "ALLOCATE",
    allocations: [
      {
        id: "x",
        ownerId: "other",
        deviceId: "gpu",
        kind: "MODEL_WEIGHTS",
        requestedBytes: 23,
        method: "configured",
      },
    ],
  });
  run("config set gpuLayers 16");
  const prior = w.snapshot.allocations;
  run();
  const [gpu, ram] = last().accounts;
  assert.deepEqual(
    [gpu.margin, gpu.weights, gpu.kv, ram.margin, ram.added],
    [-1, 4000000000, 268435456, 12911433728, 0],
  );
  assert.deepEqual(w.snapshot.allocations, prior);
});
test("P13-08 pressure applies once, remains distinct from allocation and fault target", () => {
  const { run, last } = setup();
  run("fault add vram-pressure load1 gpu 67108864");
  run();
  const d = last();
  assert.deepEqual(
    [
      d.events[4].fault?.id,
      d.events[4].ids[0],
      d.check,
      d.events[6].type,
      d.accounts[0].margin,
      d.accounts[0].prior?.allocated,
    ],
    ["load1", "gpu", 6, "GPU_MEMORY_EXCEEDED", -14045184, 0],
  );
  run("fault disable load1");
  run();
  assert.equal(last().accounts[0].margin, 53063680);
});
test("P13-09 CPU placement and independent known/unknown virtual storage", () => {
  const { w, run, last, apply } = setup();
  run("config set gpuLayers 0");
  apply({ type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 4294967296 } });
  run();
  assert.deepEqual(
    [last().accounts[0].result?.requiredBytes, last().accounts[1].margin, last().events[5].ids],
    [0, -4241903616, ["ram", "host"]],
  );
  assert.equal(capacityRepairTarget(w.snapshot, last())?.deviceId, "ram");
  for (const known of [true, false]) {
    const s = setup();
    s.apply({
      type: "CREATE_DEVICE",
      device: { kind: "storage", id: "disk", name: "Disk", capacityBytes: 1, enabled: true },
    });
    s.apply({
      type: "CONNECT_DEVICES",
      connection: { id: "disk-link", kind: "CONTAINS", from: "host", to: "disk" },
    });
    if (!known) {
      s.run("config set gpuLayers 28");
      s.run("model select qwen3-0.6b");
    }
    s.run();
    const d = s.last();
    if (known) {
      assert.equal(d.events.at(-1)?.type, "STORAGE_CAPACITY_EXCEEDED");
      assert.equal(d.events.at(-1)?.edges[0].id, "disk-link");
      assert.equal(capacityRepairTarget(s.w.snapshot, d)?.deviceId, "disk");
    } else {
      assert.equal(d.storageUnknown, true);
      assert.equal(d.accounts[2].result, undefined);
      assert.equal(capacityRepairTarget(s.w.snapshot, d), null);
    }
  }
});
test("P13-10 availability, metadata, profile and simultaneous faults retain order", () => {
  for (const [input, type, id] of [
    ["gpu-unavailable a gpu", "GPU_DEVICE_UNAVAILABLE", "gpu"],
    ["metadata-missing a model kvHeads", "MODEL_METADATA_MISSING", "model"],
    ["engine-conflict a engine v0.0.1", "ENGINE_PROFILE_CONFLICT", "engine"],
  ]) {
    const { w, run, last } = setup();
    run("fault add " + input);
    run();
    assert.equal(capacityRepairTarget(w.snapshot, last()), null);
    assert.deepEqual(
      [last().events.at(-1)?.type, last().events.at(-1)?.ids[0], last().accounts[0].margin],
      [type, id, null],
    );
  }
  const { run, last } = setup();
  run("fault add ram-pressure z ram 17000000000");
  run("fault add vram-pressure a gpu 9999999999");
  run("config set gpuLayers 16");
  run();
  assert.deepEqual(
    last().events.flatMap((e) => (e.fault ? [e.fault.id] : [])),
    ["a", "z"],
  );
  assert.deepEqual(
    last()
      .accounts.slice(0, 2)
      .map((p) => p.result?.fits),
    [false, false],
  );
  assert.equal(last().accounts[0].result?.availableBytes, 0);
});
test("P13-11 duplicate names, identity loss, synthetic multi-GPU topology and conflict", () => {
  const { w, run, apply, submit, last } = setup();
  const twin = { id: "twin", kind: "gpu", name: "gpu", enabled: true, capacityBytes: 1 } as const;
  assert(!submit({ type: "CREATE_DEVICE", device: twin }).ok);
  const snapshot = w.snapshot;
  snapshot.devices.unshift(twin);
  const b = resolveDeployment(snapshot);
  assert(b.ok);
  assert.equal(b.gpu.id, "gpu");
  snapshot.connections.unshift({ id: "new", kind: "CONTAINS", from: "host", to: "twin" });
  const other = resolveDeployment(snapshot);
  assert(other.ok);
  assert.equal(other.gpu.id, "twin");
  run("config set context 8192");
  run();
  const e = w.snapshot.deployment?.events.at(-1);
  assert(e);
  e.diagnostic.inputs = { poolTarget: "twin" };
  assert.deepEqual(eventLink(e, b).ids, []);
  apply({ type: "DELETE_DEVICE", target: "gpu" });
  apply({ type: "CREATE_DEVICE", device: { ...twin, id: "gpu" } });
  apply({
    type: "CONNECT_DEVICES",
    connection: { kind: "CONTAINS", from: "host", to: "gpu", id: "has-gpu" },
  });
  assert(last().stale);
  assert.equal(last().binding.gpu.capacityBytes, 8589934592);
});
test("P13-13/14 step, pause, cancel, direct command, rollback and bounded retention", () => {
  const { w, apply, submit, last, run } = setup();
  apply({ type: "START_SIMULATION" });
  apply({ type: "PAUSE_SIMULATION" });
  apply({ type: "RESUME_SIMULATION" });
  apply({ type: "TICK_SIMULATION" });
  run("service stop");
  assert.equal(w.diagnoses.length, 0);
  for (let i = 0; i < 6; i++) apply({ type: "STEP_SIMULATION" });
  assert.equal(last().serial, 1);
  assert(w.lastRun && replayTrace(makeTrace(w.lastRun)).ok);
  run("simulation reset");
  run("service stop");
  const settings = { ...last().settings, context: 8192 };
  const before = w.snapshot;
  assert(!submit({ type: "RUN_ENGINE_COMMAND", settings: { ...settings, engine: "ollama" } }).ok);
  assert.deepEqual(w.snapshot, before);
  assert.equal(last().serial, 1);
  for (let i = 0; i < 2; i++) apply({ type: "RUN_ENGINE_COMMAND", settings });
  assert.deepEqual(
    w.diagnoses.map((r) => [r.serial, r.settings.context, r.accounts[0].margin]),
    [
      [2, 8192, -483807232],
      [3, 8192, -483807232],
    ],
  );
});
test("P13-15/16/17 independent scenarios, incompatible evidence and trace-only restore", () => {
  const { w, run, submit, last } = setup();
  run();
  run("service stop");
  const original = last();
  const project: Experiment = {
    projectId: "p",
    name: "diagnosis",
    createdAt: new Date().toISOString(),
    active: "A",
    a: { workspace: w, positions: new Map() },
  };
  const pair = copyBaseline(project);
  assert(pair.b);
  assert(!submit({ type: "UPDATE_DEVICE", target: "gpu", patch: { enabled: false } }).ok);
  const target = pair.b.workspace;
  assert.deepEqual(target.diagnoses, []);
  const shell = new WorkspaceShell(target);
  shell.execute("model select dense");
  shell.execute("config set context 8192");
  shell.execute("simulate");
  const comparison = compareDiagnosis(original, target.diagnoses[0]);
  assert.equal(comparison.changes.length, 2);
  assert.equal(comparison.differences[0].delta, null);
  shell.execute("service stop");
  const back = switchScene(pair, "A");
  assert.deepEqual(back.a.workspace.diagnoses, [original]);
  const saved = encodeExperiment(back, true);
  assert(!saved.includes("diagnoses"));
  const restored = decodeExperiment(saved);
  assert.deepEqual(restored.a.workspace.diagnoses, []);
  assert(restored.a.importedTrace && replayTrace(restored.a.importedTrace).ok);
  assert.deepEqual(restored.a.workspace.diagnoses, []);
});

test("P13-13 same effective config via restricted engine, run and stepped controls", () => {
  const direct = setup(),
    immediate = setup(),
    stepped = setup();
  direct.run("llama-server --model /models/gqa.gguf -c 8192 --gpu-layers 32");
  immediate.run("config set context 8192");
  immediate.run();
  stepped.run("config set context 8192");
  stepped.apply({ type: "START_SIMULATION" });
  stepped.apply({ type: "TICK_SIMULATION" });
  stepped.apply({ type: "PAUSE_SIMULATION" });
  stepped.apply({ type: "RESUME_SIMULATION" });
  for (let i = 1; i < 6; i++) stepped.apply({ type: "TICK_SIMULATION" });
  assert.deepEqual(direct.last(), immediate.last());
  assert.deepEqual(stepped.last(), immediate.last());
  assert(!JSON.stringify(direct.last()).includes("/models/"));
  assert.equal(direct.w.lastRun?.input.deployment?.context, 4096);
  assert.equal(direct.last().settings.context, 8192);
});
test("P13-14/15 record overflow, cancelled run, and a replaced GPU never fill a missing delta", () => {
  const { w, run, last, apply } = setup();
  run();
  const initial = last();
  run("service stop");
  apply({ type: "START_SIMULATION" });
  for (let i = 0; i < 33; i++) {
    apply({ type: "PAUSE_SIMULATION" });
    apply({ type: "RESUME_SIMULATION" });
  }
  assert.equal(w.diagnoses.length, 1);
  apply({ type: "RUN_SIMULATION" });
  assert(last().limited);
  assert.equal(compareDiagnosis(initial, last()).differences[0].delta, null);
  run("service stop");
  apply({ type: "DELETE_DEVICE", target: "gpu" });
  apply({
    type: "CREATE_DEVICE",
    device: { id: "another", kind: "gpu", name: "gpu", enabled: true, capacityBytes: 8589934592 },
  });
  apply({
    type: "CONNECT_DEVICES",
    connection: { id: "new", kind: "CONTAINS", from: "host", to: "another" },
  });
  run();
  assert.equal(last().accounts[0].device?.id, "another");
  assert.equal(compareDiagnosis(initial, last()).differences[0].delta, null);
});
test("P13-16/17 frozen A and detached trials cannot leak results or accept stale ticks", () => {
  const { w, run, apply, submit } = setup();
  run();
  run("service stop");
  const original = w.diagnoses;
  const isolated = w.forkIdle();
  new WorkspaceShell(isolated).execute("simulate");
  assert.deepEqual(w.diagnoses, original);
  w.freezeInputs();
  apply({ type: "START_SIMULATION" });
  const pending = w.snapshot.revision;
  apply({ type: "STOP_SIMULATION" });
  assert.equal(submit({ type: "TICK_SIMULATION", expectedRevision: pending }).ok, false);
  assert.deepEqual(w.diagnoses, original);
  assert(
    !submit({ type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 12 * 2 ** 30 } }).ok,
  );
  run();
  assert.equal(w.diagnoses.length, 2);
  const copy = w.diagnoses;
  copy[0].binding.gpu.name = "mutated";
  assert.deepEqual(w.diagnoses[0], original[0]);
});

test("P15-19/20 a reused edge ID never restores historical continuity", () => {
  const { w, run, apply, last } = setup();
  run("config set gpuLayers 0");
  run();
  run("service stop");
  const gpuEdge = w.snapshot.connections.find((e) => e.id === "has-gpu");
  const shared = w.snapshot.connections.find((e) => e.id === "runs-on");
  assert(gpuEdge && shared);
  const before = last();
  apply({ type: "DISCONNECT_DEVICES", target: gpuEdge.id });
  const lost = last();
  assert.deepEqual(lost.lostEdges, [gpuEdge.id]);
  assert.deepEqual(
    lost.binding.edges.find((e) => e.id === gpuEdge.id),
    gpuEdge,
  );
  apply({ type: "CONNECT_DEVICES", connection: gpuEdge });
  assert.deepEqual(w.diagnoses, [lost]);
  assert.deepEqual(before.lostEdges, []);
  run();
  const comparison = compareDiagnosis(w.diagnoses[0], last()).differences;
  assert.equal(comparison.find((row) => row.pool === "gpu")?.deltaReason, "资源池关系已变");
  assert.equal(comparison.find((row) => row.pool === "ram")?.delta, 0);
  run("service stop");
  apply({ type: "DISCONNECT_DEVICES", target: shared.id });
  apply({ type: "CONNECT_DEVICES", connection: shared });
  assert(w.diagnoses.every((r) => r.lostEdges.includes(shared.id)));
  assert.equal(
    compareDiagnosis(w.diagnoses[0], last()).differences.find((row) => row.pool === "ram")
      ?.deltaReason,
    "共同依赖已变",
  );
});
