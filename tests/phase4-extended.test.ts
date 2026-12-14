import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  decodeExperiment,
  type Experiment,
  encodeExperiment,
  switchScene,
} from "../src/experiment.ts";
import { replayTrace } from "../src/run-trace.ts";
import {
  planRules,
  readSweepPlan,
  type SweepAxis,
  sourceProjectSchema,
  sweepPlanText,
} from "../src/sweep-plan.ts";
import { readSweepReport, sweepReportJson, sweepReportMarkdown } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
import type { Action, Workspace } from "../src/workspace.ts";

const text = (name: string) =>
  readFileSync(new URL(`../examples/${name}`, import.meta.url), "utf8");
const reference = () => decodeExperiment(text("phase3-resource-reference.llmlab"));
const done = { yieldPoint: () => Promise.resolve() };
const payload = { id: "phase4-extended", source: "GUI" } as const;
type Input<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;
function dispatch(ws: Workspace, change: Input) {
  const result = ws.dispatch({ ...payload, ...change });
  assert.ok(result.ok, result.ok ? undefined : result.message);
}
function plan(p: Experiment, scene: "A" | "B", axis: SweepAxis, values: number[]) {
  const ws = (scene === "A" ? p.a : p.b)?.workspace;
  assert.ok(ws);
  return sweepPlanText({
    kind: "llmlab-sweep",
    version: 1,
    projectSchema: sourceProjectSchema(p),
    scene,
    axis,
    values,
    budget: { maxPoints: values.length },
    ...planRules(ws.snapshot),
  });
}
async function measure(p: Experiment, axis: SweepAxis, values: number[]) {
  const out = await bindSweep(p, plan(p, "B", axis, values), 1).run(done);
  assert.equal(out.status, "complete", out.reason ?? undefined);
  return out.points.map((pt) => {
    if (pt.status === "not-run") throw new Error("Point did not run");
    return pt;
  });
}

test("P4-01 stopped v1/v2/v3 migrations bind by outer version and preserve imported traces", async () => {
  for (const [version, file] of [
    [1, "phase1-reference-v1.llmlab"],
    [2, "phase2-migration/traced-ab-v2.llmlab"],
    [3, "phase3-resource-reference.llmlab"],
  ] as const) {
    const original = text(file);
    const p = decodeExperiment(original);
    const before = encodeExperiment(p);
    assert.equal(sourceProjectSchema(p), version);
    for (const scene of [p.a, p.b]) {
      if (!scene) continue;
      assert.equal(scene.workspace.snapshot.deployment?.status, "idle");
      assert.deepEqual(scene.workspace.snapshot.allocations, []);
      if (scene.importedTrace) assert.ok(replayTrace(scene.importedTrace).ok);
    }
    const scan = bindSweep(p, plan(p, "A", "context", [4096]), 1);
    assert.equal(p.a.workspace.lastRun, undefined);
    assert.equal((await scan.run(done)).status, "complete");
    assert.equal(encodeExperiment(p), before);
    assert.equal(text(file), original);
  }
});

test("P4-03 mixed layout proves N/N+1 without assuming sparse points prove the boundary", async () => {
  const p = reference();
  const ws = p.b?.workspace;
  assert.ok(ws);
  dispatch(ws, {
    type: "SET_RESOURCE_PROFILE",
    profile: {
      rule: "phase3-resource-v1",
      kvLayout: "q8_0-f16",
      source: "GUI",
      location: "kvLayout",
    },
  });
  const pair = bindSweep(p, plan(p, "B", "context", [5878, 5879]), 1);
  const observed = await pair.run(done);
  assert.equal(observed.provenContextMaximum, 5878);
  const rows = await measure(p, "context", [5878, 5879]);
  assert.equal(rows[0].conclusion, "memory-only-pass");
  assert.equal(rows[1].resources.gpu.differenceBytes, -34816);
  assert.equal(
    (await bindSweep(p, plan(p, "B", "context", [4096, 5878]), 1).run(done)).provenContextMaximum,
    null,
  );
});

test("P4-06 pressure boundary, external ledger, dual deficits, and non-monotonic offload feasibility", async () => {
  const p = reference();
  const w = p.b?.workspace;
  assert.ok(w);
  for (const [bytes, expected] of [
    [12288, 0],
    [12289, -1],
  ]) {
    dispatch(w, {
      type: "PUT_FAULT",
      fault: {
        id: `pressure-${bytes}`,
        kind: "vram-pressure",
        target: "gpu",
        duration: "run",
        enabled: true,
        bytes,
      },
    });
    assert.equal((await measure(p, "context", [8472]))[0].resources.gpu.differenceBytes, expected);
    dispatch(w, { type: "REMOVE_FAULT", target: `pressure-${bytes}` });
  }

  assert.equal((await measure(p, "context", [8472]))[0].resources.gpu.differenceBytes, 12288);
  dispatch(w, {
    type: "CREATE_DEVICE",
    device: { id: "outside", kind: "engine", name: "External", enabled: true },
  });
  const exact = 4_285_212_672;
  for (const [pool, outside] of [
    ["gpu", 23],
    ["ram", 37],
  ] as const) {
    dispatch(w, {
      type: "ALLOCATE",
      allocations: [
        {
          id: `occupied-${pool}`,
          ownerId: "outside",
          deviceId: pool,
          kind: "MODEL_WEIGHTS",
          method: "configured",
          requestedBytes: outside,
        },
      ],
    });
    dispatch(w, {
      type: "UPDATE_DEVICE",
      target: pool,
      patch: { capacityBytes: exact + outside + 3, reservedBytes: 1 },
    });
    dispatch(w, {
      type: "PUT_FAULT",
      fault: {
        id: `tight-${pool}`,
        kind: pool === "gpu" ? "vram-pressure" : "ram-pressure",
        target: pool,
        duration: "run",
        enabled: true,
        bytes: 3,
      },
    });
  }
  const before = w.snapshot;
  const [pt] = await measure(p, "gpuLayers", [16]);
  assert.deepEqual(w.snapshot, before);
  assert.equal(pt.resources.gpu.otherBytes, 23);
  assert.equal(pt.resources.ram.otherBytes, 37);
  assert.equal(pt.resources.gpu.differenceBytes, -1);
  assert.equal(pt.resources.ram.differenceBytes, -1);
  assert.equal(pt.resources.gpu.committedBytes, 0);
  assert.equal(pt.resources.ram.committedBytes, 0);
  const fresh = reference();
  assert.ok(fresh.b);
  dispatch(fresh.b.workspace, {
    type: "UPDATE_DEVICE",
    target: "ram",
    patch: { capacityBytes: 5_000_000_000 },
  });
  dispatch(fresh.b.workspace, {
    type: "UPDATE_DEVICE",
    target: "gpu",
    patch: { capacityBytes: 8_500_000_000 },
  });
  const offload = await measure(fresh, "gpuLayers", [0, 16, 32]);
  assert.deepEqual(
    offload.map(({ status }) => status),
    ["failed", "ready", "failed"],
  );
  assert.ok(offload[0].diagnosis.includes("SYSTEM_MEMORY_EXCEEDED"));
  const inverse = bindSweep(fresh, plan(fresh, "B", "gpuLayers", [0, 16, 32]), 1);
  assert.equal((await inverse.run(done)).provenContextMaximum, null);
});

test("P4-07 diagnosable fault and storage evidence outcomes remain distinct", async () => {
  const cases = [
    [
      { kind: "metadata-missing", target: "model", field: "layers" },
      "missing-evidence",
      "MODEL_METADATA_MISSING",
    ],
    [{ kind: "gpu-unavailable", target: "gpu" }, "device-unavailable", "GPU_DEVICE_UNAVAILABLE"],
    [
      { kind: "engine-conflict", target: "engine", version: "v0.0.1" },
      "engine-conflict",
      "ENGINE_PROFILE_CONFLICT",
    ],
  ] as const;
  for (const [fault, conclusion, code] of cases) {
    const p = reference();
    assert.ok(p.b);
    dispatch(p.b.workspace, {
      type: "PUT_FAULT",
      fault: { id: "issue", duration: "run", enabled: true, ...fault },
    });
    const [point] = await measure(p, "context", [8192]);
    assert.equal(point.conclusion, conclusion);
    assert.ok(point.diagnosis.includes(code));
    assert.equal(point.resources.gpu.committedBytes, 0);
    assert.ok(point.events.some((e) => e.stage === code));
  }
  const p = reference();
  assert.ok(p.b);
  const ws = p.b.workspace;
  const [unknown] = await measure(p, "context", [8192]);
  assert.equal(unknown.conclusion, "memory-only-pass");
  assert.equal(unknown.resources.storage.requiredBytes, null);
  dispatch(ws, {
    type: "CREATE_DEVICE",
    device: { id: "disk", kind: "storage", name: "Disk", capacityBytes: 1, enabled: true },
  });
  dispatch(ws, {
    type: "CONNECT_DEVICES",
    connection: { id: "has-disk", kind: "CONTAINS", from: "host", to: "disk" },
  });
  const [small] = await measure(p, "context", [8192]);
  assert.ok(small.diagnosis.includes("STORAGE_CAPACITY_EXCEEDED"));
  assert.equal(small.conclusion, "resource-shortfall");
  assert.equal(small.resources.storage.committedBytes, 0);
  dispatch(ws, { type: "UPDATE_DEVICE", target: "disk", patch: { capacityBytes: 16_000_000_000 } });
  const [large] = await measure(p, "context", [8192]);
  assert.equal(large.conclusion, "modeled-pools-pass");
  assert.equal(large.resources.storage.committedBytes, large.resources.storage.requiredBytes);
});

test("P4-09 frozen read-only A and stale preview after switching, rebuilding, editing or reopening", async () => {
  const p = switchScene(reference(), "B");
  assert.ok(p.b);
  const bScene = p.b;
  const ws = bScene.workspace;
  const frozen = bindSweep(p, plan(p, "A", "context", [4500]), 3);
  await frozen.run(done);
  assert.throws(() => frozen.preview(p, 3, 4500), /Frozen A/);
  const b = bindSweep(p, plan(p, "B", "context", [8472]), 3);
  await b.run(done);
  b.preview(p, 3, 8472);
  assert.throws(() => b.apply(switchScene(p, "A"), 4), /stale/);
  b.preview(p, 3, 8472);
  assert.throws(() => b.apply(p, 5), /stale/);
  b.preview(p, 3, 8472);
  assert.throws(() => b.apply({ ...p, b: { ...bScene, workspace: ws.forkIdle() } }, 3), /stale/);
  b.preview(p, 3, 8472);
  assert.throws(() => b.apply(decodeExperiment(encodeExperiment(p)), 3), /stale/);
  b.preview(p, 3, 8472);
  dispatch(ws, { type: "UPDATE_DEVICE", target: "gpu", patch: { name: "Edited" } });
  assert.throws(() => b.apply(p, 3), /stale/);
  assert.equal(ws.snapshot.deployment?.context, 8192);
});

test("P4-11 report projection omits virtual text, personal names, source paths and injected markup", async () => {
  const p = reference();
  assert.ok(p.b);
  const ws = p.b.workspace;
  const secret = "unique-646safe";
  dispatch(ws, {
    type: "EDIT_VIRTUAL_FILE",
    mode: "write",
    path: `/config/${secret}`,
    text: secret,
  });
  dispatch(ws, { type: "SET_VIRTUAL_ENV", target: "os", key: "SECRET_DEMO", value: secret });
  dispatch(ws, {
    type: "UPDATE_DEVICE",
    target: "gpu",
    patch: { name: `![${secret}](https://example.invalid) <b>` },
  });
  dispatch(ws, {
    type: "SET_RESOURCE_PROFILE",
    profile: {
      rule: "phase3-resource-v1",
      kvLayout: "q8_0-q8_0",
      source: "JSON",
      location: `/config/${secret}.json:kvLayout`,
    },
  });
  const out = await bindSweep(
    { ...p, name: secret },
    plan(p, "B", "context", [8192, 8472, 8473]),
    1,
  ).run(done);
  const json = sweepReportJson(out);
  const report = readSweepReport(json);
  assert.throws(
    () => readSweepReport(JSON.stringify({ ...report, workspace: {} })),
    /Unsupported report fields/,
  );
  const md = sweepReportMarkdown(report);
  for (const output of [json, md]) {
    assert.ok(!output.includes(secret));
    assert.ok(!output.includes("example.invalid"));
    assert.ok(!output.includes("SECRET_DEMO"));
    assert.ok(!output.includes("timestamp"));
    assert.match(output, /57344/);
  }
  assert.throws(() => readSweepPlan(json), /expected exactly/);
  assert.throws(() => decodeExperiment(json), /version/i);
});
