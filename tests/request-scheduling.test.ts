import assert from "node:assert/strict";
import { test } from "node:test";
import { action, request, schedulingReference } from "../examples/phase19.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import {
  compareScheduling,
  referenceRequests,
  scheduleAt,
  schedulingSource,
} from "../src/request-scheduling.ts";

const workspace = schedulingReference("sglang");
const source = schedulingSource(workspace.snapshot);
test("P19-07/21/24: source is applied, read-only and rejects incompatible or unavailable state", () => {
  const snapshot = workspace.snapshot;
  assert.equal(source.context, 8192);
  assert.equal(source.scope, "memory-only");
  assert.equal(source.engine, "sglang");
  assert.equal(source.device, "gpu");
  const ex: Experiment = {
    projectId: "p19-test",
    name: "P19 Test",
    createdAt: "2000-01-01T00:00:00.000Z",
    active: "A",
    a: { workspace, positions: new Map() },
  };
  const before = encodeExperiment(ex, false);
  compareScheduling(source, referenceRequests);
  assert.throws(() => compareScheduling(source, [], 0));
  compareScheduling(source, referenceRequests, 0);
  assert.equal(encodeExperiment(ex, false), before);
  const reloaded = decodeExperiment(before).a.workspace;
  assert.equal(schedulingSource(reloaded.snapshot).prefix, 384);
  assert.equal(reloaded.diagnoses.length, 0);
  const legacy = {
    ...snapshot,
    deployment: snapshot.deployment && {
      ...snapshot.deployment,
      engine: "ollama" as const,
      sharedPrefixTokens: 0,
    },
  };
  assert.throws(() => schedulingSource(legacy));
  assert.throws(() => schedulingSource({ ...snapshot, deployment: null }));
  assert.throws(() => schedulingSource({ ...snapshot, connections: [] }));
  assert.throws(() =>
    schedulingSource({
      ...snapshot,
      devices: snapshot.devices.map((d) => (d.id === "gpu" ? { ...d, enabled: false } : d)),
    }),
  );
  const active = schedulingReference("sglang");
  assert(active.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  assert.throws(() => schedulingSource(active.snapshot), /idle/);
  assert.throws(
    () =>
      schedulingSource({
        ...active.snapshot,
        deployment: { ...active.snapshot.deployment!, status: "idle" },
      }),
    /分配/,
  );
});
test("P19-08/09: stable same-arrival identity and explicit invalid field checks", () => {
  const rows = [request("C", 8192, 1), request("B", 8192, 1), request("A", 8192, 1)];
  const r = compareScheduling(source, rows);
  assert.deepEqual(
    scheduleAt(r.fixed, 0).active.map((x) => x.id),
    ["C", "B"],
  );
  assert.deepEqual(
    scheduleAt(r.fixed, 1).active.map((x) => x.id),
    ["A"],
  );
  for (const bad of [
    [],
    Array.from({ length: 33 }, (_, i) => request(`X${i}`, 8192, 1)),
    [rows[0], rows[0]],
    [{ ...rows[0], arrivalStep: -1 }],
    [{ ...rows[0], arrivalStep: 4097 }],
    [{ ...rows[0], inputTokens: Number.MAX_SAFE_INTEGER + 1 }],
    [{ ...rows[0], inputTokens: 4.5 }],
    [{ ...rows[0], outputTokens: 0 }],
    [{ ...rows[0], outputTokens: 513 }],
    [request("A", 384, 1)],
    [request("A", 8193, 1)],
  ])
    assert.throws(() => compareScheduling(source, bad));
  assert.throws(() => compareScheduling(source, rows, -1), /公共前缀/);
});
test("P19-10–13/17/22: one logical token per step, release precedes admission, exact summary and deterministic replay", () => {
  const r = compareScheduling(source, referenceRequests);
  const ids = (name: "fixed" | "continuous", t: number) =>
    scheduleAt(r[name], t)
      .active.map((row) => row.id)
      .join("");
  assert.deepEqual(
    Array.from({ length: 7 }, (_, t) => ids("fixed", t)),
    ["AB", "A", "A", "A", "CD", "D", ""],
  );
  assert.deepEqual(
    Array.from({ length: 7 }, (_, t) => ids("continuous", t)),
    ["AB", "AC", "AD", "AD", "", "", ""],
  );
  assert.deepEqual(r.fixed.summary, {
    completed: 4,
    rejected: 0,
    output: 8,
    last: 6,
    totalWait: 5,
    averageWait: 1.25,
    maxWait: 3,
    peak: r.fixed.summary.peak,
  });
  assert.deepEqual(r.continuous.summary, {
    completed: 4,
    rejected: 0,
    output: 8,
    last: 4,
    totalWait: 0,
    averageWait: 0,
    maxWait: 0,
    peak: r.continuous.summary.peak,
  });
  for (const run of [r.fixed, r.continuous]) {
    assert.equal(run.summary.peak?.bill.required, 8589824000);
    assert.equal(run.summary.peak?.step, 0);
    assert.equal(
      run.requests.reduce(
        (total, row) => total + (row.kind === "completed" ? row.end - row.start : 0),
        0,
      ),
      8,
    );
  }
  assert.deepEqual(
    scheduleAt(r.continuous, 1).events.map((x) => x.kind),
    ["complete", "arrival", "admit"],
  );
  assert.equal(scheduleAt(r.continuous, 3).active[0].output, 3);
  const finish = scheduleAt(r.continuous, 4).events;
  assert.equal(finish[0].kind, "complete");
  assert.deepEqual(finish[0].ids, ["A", "D"]);
  assert.equal(finish[0].after.cache, 0);
  assert.equal(finish[0].after.weights, 8000000000);
  assert.equal(scheduleAt(r.continuous, 5).bill.required, 0);
  assert.equal(scheduleAt(r.continuous, 5).events.length, 0);
  assert.deepEqual(r, compareScheduling(source, referenceRequests));
});
test("P19-14/15/18: framework block alignment and effective one-byte edge", () => {
  const v = schedulingSource(schedulingReference("vllm").snapshot);
  for (const [s, prefix, ends, remaining] of [
    [source, 0, [8, 8], -14045184],
    [source, 381, [6, 4], 0],
    [v, 381, [8, 8], -479232],
    [v, 384, [6, 4], 110592],
    [source, 384, [6, 4], 110592],
    [source, 4096, [6, 4], 136949760],
  ] as const) {
    const r = compareScheduling(s, referenceRequests, prefix);
    const active = scheduleAt(r.continuous, 0);
    assert.deepEqual([r.fixed.end, r.continuous.end], ends);
    assert.equal(active.waiting[0]?.attempt?.remaining ?? active.bill.remaining, remaining);
    if (prefix === 0) assert.equal(r.fixed.summary.totalWait, 12);
  }
  assert.equal(compareScheduling({ ...source, parallel: 1 }, referenceRequests).continuous.end, 8);
  assert.equal(
    compareScheduling({ ...source, budget: source.budget - 110592 }, referenceRequests).continuous
      .end,
    4,
  );
  assert.equal(
    compareScheduling({ ...source, budget: source.budget - 110593 }, referenceRequests).continuous
      .end,
    8,
  );
  assert.equal(
    compareScheduling(v, referenceRequests, 381).continuous.summary.peak?.bill.required,
    8301989888,
  );
});
test("P19-16/19/20: independent geometry, head blocking, static rejection and late idle", () => {
  const s = schedulingSource(schedulingReference("sglang", 16384, 3, "lab:moe-mla-4b", 0).snapshot);
  const v = schedulingSource(schedulingReference("vllm", 16384, 3, "lab:moe-mla-4b", 0).snapshot);
  const mix = [request("A", 4097, 1), request("B", 4096, 1), request("C", 4095, 1)];
  assert.equal(scheduleAt(compareScheduling(s, mix, 31).fixed, 0).bill.slots, 12226);
  const g = scheduleAt(compareScheduling(v, mix, 31).fixed, 0).bill;
  assert.deepEqual([g.slots, g.padding, g.weights], [12272, 16, 8000000000]);
  const traditional = schedulingSource(schedulingReference("vllm", 4096, 1, "gqa", 0).snapshot);
  const small = scheduleAt(compareScheduling(traditional, [request("X", 33, 1)]).fixed, 0).bill;
  assert.deepEqual([small.slots, small.cache], [48, 6291456]);
  const head = compareScheduling(s, [
    request("A", 9000, 2),
    request("B", 8000, 1),
    request("C", 1000, 1),
  ]);
  assert.equal(scheduleAt(head.continuous, 0).waiting[0].attempt?.remaining, -36753408);
  assert.equal(scheduleAt(head.continuous, 0).waiting[1].ahead, "B");
  assert.equal(
    scheduleAt(head.continuous, 2)
      .active.map((row) => row.id)
      .join(""),
    "BC",
  );
  const mixed = compareScheduling(s, [
    request("A", 16004, 1),
    request("B", 1000, 1, 1),
    request("C", 1000, 1, 5),
    request("D", 16004, 1, 9),
  ]);
  assert.equal(scheduleAt(mixed.continuous, 0).active.length, 0);
  assert.deepEqual(
    [scheduleAt(mixed.continuous, 3).bill.cache, scheduleAt(mixed.continuous, 3).bill.weights],
    [0, 8000000000],
  );
  assert.deepEqual([mixed.continuous.summary.last, mixed.continuous.end], [6, 9]);
  assert.equal(mixed.continuous.summary.averageWait, 0);
  const none = compareScheduling(s, [request("A", 16004, 1, 5)]);
  assert.deepEqual(
    [
      none.fixed.end,
      none.fixed.summary.peak,
      none.fixed.summary.averageWait,
      none.fixed.summary.last,
    ],
    [5, null, null, null],
  );
  assert.equal(scheduleAt(none.fixed, 1).bill.required, 0);
});
test("P19-23: maximum work is represented by boundaries rather than per-token frames", () => {
  const max = compareScheduling(
    { ...source, parallel: 1 },
    Array.from({ length: 32 }, (_, i) => request(`R${i}`, 8192, 512, 4096)),
  );
  assert.equal(max.end, 20480);
  assert.equal(max.continuous.boundaries.length, 34);
  assert.equal(max.continuous.summary.output, 16384);
  assert.equal(scheduleAt(max.fixed, 20000).active[0].remaining, 480);
});
