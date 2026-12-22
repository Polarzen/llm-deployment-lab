import assert from "node:assert/strict";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { architectureRules } from "../src/architecture-evidence.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { inferenceRules } from "../src/inference-frameworks.ts";
import {
  comparePrefill,
  comparePrefixReuse,
  prefillAt,
  prefillReference,
  prefixReuseReference,
} from "../src/prefill-scheduling.ts";
import { readReviewReport } from "../src/report-review.ts";
import {
  cardBills,
  compareScheduling,
  memoryStats,
  referenceRequests,
  scheduleAt,
  schedulingSource,
} from "../src/request-scheduling.ts";
import { createSchedulingRecord, reproduceSchedulingRecord } from "../src/scheduling-record.ts";
import { captureSchedulingFacts } from "../src/scheduling-source.ts";
import { sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
import { action, request, schedulingReference } from "./phase19.ts";

const out = "dist/phase28";
mkdirSync(out, { recursive: true });
const createdAt = "2026-12-21T00:00:00.000Z";
function make(
  layers = [16, 16],
  parallel = 2,
  context = 8192,
  pressure = 0,
  engine: "vllm" | "sglang" = "sglang",
  model = "lab:moe-mla-4b",
  prefix = 384,
  ids = layers.map((_, i) => (i ? "g" + i : "gpu")),
) {
  const w = schedulingReference(engine, context, parallel, model, prefix);
  for (let i = 1; i < layers.length; i++) {
    const id = ids[i];
    assert(
      w.dispatch({
        ...action,
        type: "CREATE_DEVICE",
        device: {
          id,
          kind: "gpu",
          enabled: true,
          name: "同名虚拟显卡".repeat(8),
          capacityBytes: 4294967296,
        },
      }).ok,
    );
    assert(
      w.dispatch({
        ...action,
        type: "CONNECT_DEVICES",
        connection: { id: "has-" + id, kind: "CONTAINS", from: "host", to: id },
      }).ok,
    );
  }
  if (layers.length > 2)
    assert(
      w.dispatch({
        ...action,
        type: "UPDATE_DEVICE",
        target: "gpu",
        patch: { capacityBytes: 4294967296 },
      }).ok,
    );
  const plan = w.snapshot.deployment;
  assert(plan);
  const { status: _, events: __, ...settings } = plan;
  if (layers.length > 1)
    assert(
      w.dispatch({
        ...action,
        type: "CONFIGURE_DEPLOYMENT",
        settings: {
          ...settings,
          gpuPlacement: {
            rule: "layer-shard-v1",
            shards: layers.map((layers, i) => ({ layers, deviceId: ids[i] })),
          },
        },
      }).ok,
    );
  if (pressure)
    assert(
      w.dispatch({
        ...action,
        type: "PUT_FAULT",
        fault: {
          id: "pressure",
          kind: "vram-pressure",
          target: "g1",
          duration: "run",
          enabled: true,
          bytes: pressure,
        },
      }).ok,
    );
  return w;
}
const reuse = { view: "reuse" as const, rows: [...prefixReuseReference], prefix: 4, budget: 4 };
const identity = (id: string, name: string) => ({ id, name, createdAt, scene: "A" as const });
const single = make([32]),
  dual = make(),
  triple = make(undefined, 3, 8192, 0, "sglang", undefined, 0);
const old = createSchedulingRecord(
  identity("e03", "单卡历史"),
  captureSchedulingFacts(single.snapshot),
  reuse,
  null,
);
const records = [
  old,
  ...[0, 294746112, 294746113].map((pressure, i) =>
    createSchedulingRecord(
      identity("reuse" + i, ["双卡基准", "双卡恰满", "双卡少一字节"][i]),
      captureSchedulingFacts(make(undefined, 2, 8192, pressure).snapshot),
      reuse,
      { side: "right", step: 5, requestId: "C", phase: "start", deviceId: "g1" },
    ),
  ),
  createSchedulingRecord(
    identity("write", "写入后"),
    captureSchedulingFacts(triple.snapshot),
    { view: "prefill", rows: [...prefillReference], prefix: 0, budget: 4 },
    { side: "right", step: 2, requestId: "C", phase: "write", deviceId: "g1" },
  ),
];
function save(name: string, workspace: typeof single, schedulingRecords = records) {
  const project: Experiment = {
    projectId: "phase28",
    name: "Phase 28",
    createdAt,
    active: "A",
    a: { workspace, positions: new Map() },
    schedulingRecords,
  };
  const bytes = encodeExperiment(project, false);
  const restored = decodeExperiment(bytes);
  for (const r of restored.schedulingRecords ?? [])
    assert.equal(reproduceSchedulingRecord(r).difference, null);
  writeFileSync(out + "/" + name + ".llmlab", bytes);
  return JSON.parse(bytes);
}
assert.equal(save("old", single, [old]).schemaVersion, 7);
assert.equal(save("shards", dual, [old]).schemaVersion, 8);
const ordinary = save("single", single);
assert.equal(ordinary.baseSchemaVersion, 6);
const restored = decodeExperiment(JSON.stringify(ordinary));
const plan = {
  kind: "llmlab-sweep",
  version: 4,
  projectSchema: 6,
  scene: "A",
  resourceRule: inferenceRules.sglang,
  kvLayout: "f16-f16",
  axis: "parallel",
  values: [1, 2, 3],
  budget: { maxPoints: 3 },
  architectureRules,
  sharedPrefixRule: "shared-prefix-v1",
  sharedPrefixTokens: 384,
};
const report = await bindSweep(restored, JSON.stringify(plan), 0).run({
  yieldPoint: async () => {},
});
assert.equal(report.status, "complete");
assert.deepEqual(
  report.points.map((p) => p.status),
  ["ready", "ready", "failed"],
);
assert.equal(readReviewReport(sweepReportJson(report)).version, 4);
function dropSharded(project: Experiment) {
  const schedulingRecords = project.schedulingRecords?.filter((r) => !r.source.sharding);
  return JSON.parse(encodeExperiment({ ...project, schedulingRecords }, false)).schemaVersion;
}
assert.equal(dropSharded(restored), 7);
save(
  "reordered",
  make([12, 9, 11], 2, 8192, 1048576, "sglang", undefined, 384, ["gpu", "g3", "g1"]),
  [
    createSchedulingRecord(
      identity("alignment", "同名卡换序"),
      captureSchedulingFacts(make([12, 10, 10]).snapshot),
      reuse,
      { side: "left", step: 2, requestId: "C", phase: "start", deviceId: "g2" },
    ),
  ],
);
const offline = make();
assert(
  offline.dispatch({
    ...action,
    type: "PUT_FAULT",
    fault: {
      id: "off",
      duration: "run",
      enabled: true,
      kind: "gpu-unavailable",
      target: "g1",
    },
  }).ok,
);
assert.throws(() => schedulingSource(offline.snapshot), /g1/);
save("offline", offline, [old]);
const detached = make();
assert(detached.dispatch({ ...action, type: "DISCONNECT_DEVICES", target: "has-g1" }).ok);
assert.throws(() => captureSchedulingFacts(detached.snapshot), /g1/);
save("detached", detached, [old]);
const disabled = make();
assert(
  disabled.dispatch({ ...action, type: "UPDATE_DEVICE", target: "g1", patch: { enabled: false } })
    .ok,
);
assert.throws(() => schedulingSource(disabled.snapshot), /g1/);
save("disabled", disabled, [old]);
save("four", make([8, 8, 8, 8]), [old]);
const tie = make();
assert(
  tie.dispatch({
    ...action,
    type: "UPDATE_DEVICE",
    target: "gpu",
    patch: { capacityBytes: 4294967296 },
  }).ok,
);
const ts = schedulingSource(tie.snapshot);
const tied = memoryStats(ts, compareScheduling(ts, referenceRequests, 380).continuous);
assert.deepEqual([tied.blocked, ...tied.cards.map((c) => c.blocked)], [6, 6, 6]);
save("tie", tie, [old]);
const mixed = save("mixed", dual);
assert.equal(mixed.baseSchemaVersion, 8);
const sharded = decodeExperiment(JSON.stringify(mixed));
assert.equal(dropSharded(sharded), 8);
assert.throws(() => bindSweep(sharded, JSON.stringify(plan), 0), /单卡工程/);
const peaks = mixed.scheduling.records[1].record.expected.shards.right.cards;
peaks[0].peak.required++;
peaks[1].peak.required--;
writeFileSync(out + "/difference.llmlab", JSON.stringify(mixed));
const source = (...args: Parameters<typeof make>) => schedulingSource(make(...args).snapshot);
const before = structuredClone(dual.snapshot);
const base = schedulingSource(before);
assert.deepEqual(
  base.cards?.map((c) => c.maxSlots),
  [249019, 16003],
);
const batches = [384, 381, 380].map((prefix) => {
  const { fixed, continuous } = compareScheduling(base, referenceRequests, prefix);
  const stats = memoryStats(base, continuous);
  assert.deepEqual(
    [fixed.end, continuous.end, stats.blocked],
    prefix === 380 ? [8, 8, 6] : [6, 4, 0],
  );
  if (prefix === 384)
    assert.deepEqual(
      [fixed.summary.totalWait, continuous.summary.totalWait, continuous.summary.output],
      [5, 0, 8],
    );
  return {
    prefix,
    fixed: fixed.summary,
    continuous: continuous.summary,
    stats,
    at0: cardBills(base, continuous.boundaries[0].bill),
  };
});
// The native observation regression depends on a real asymmetric trial at t=1.
const sideObservation = compareScheduling(base, referenceRequests, 380);
const leftWait = scheduleAt(sideObservation.fixed, 1).waiting.find((row) => row.id === "B");
const rightWait = scheduleAt(sideObservation.continuous, 1).waiting.find((row) => row.id === "B");
assert.equal(leftWait?.reason, "batch");
assert.equal(leftWait?.attempt, undefined);
assert.equal(rightWait?.reason, "memory");
assert(rightWait?.attempt);
assert.deepEqual(
  cardBills(base, rightWait.attempt)
    ?.filter((card) => card.remaining < 0)
    .map((card) => [card.deviceId, card.remaining]),
  [["g1", -18432]],
);
const prefill = comparePrefill(schedulingSource(triple.snapshot), prefillReference, 4, 0);
assert(prefill.whole);
for (const run of [prefill.whole, prefill.chunked]) {
  assert.deepEqual([run.summary.input, run.summary.decode, run.summary.output], [9, 5, 8]);
  for (let t = 0; t < run.end; t++) {
    const b = prefillAt(run, t);
    assert.equal(b.allocations.reduce((n, a) => n + a.decode + a.input, 0) + (b.unused ?? 0), 4);
  }
}
assert.equal(prefill.difference.peak, 294912);
const review = records.map((record) => {
  const result = reproduceSchedulingRecord(record);
  assert.equal(result.difference, null);
  return { id: record.id, verified: true, expected: result.actual };
});
assert.deepEqual(before, dual.snapshot);
const q3 = source(undefined, 3, 16384, 0, "sglang", undefined, 0);
const rows = [
  request("X", 16004, 1),
  request("A", 9000, 2),
  request("B", 8000, 1),
  request("C", 1000, 1),
];
const q3w = make(undefined, 3, 16384, 0, "sglang", undefined, 0);
save("fifo", q3w, [
  createSchedulingRecord(
    identity("q3", "队首等待"),
    captureSchedulingFacts(q3w.snapshot),
    { view: "batch", rows, prefix: 0 },
    { side: "right", step: 0, requestId: "B", deviceId: "g1" },
  ),
]);
const fifo = compareScheduling(q3, rows, 0).continuous;
assert.deepEqual([fifo.end, fifo.summary.totalWait, memoryStats(q3, fifo).blocked], [3, 4, 2]);
assert.equal(fifo.boundaries[0].waiting[0].attempt?.remaining, -18376704);
assert.equal(compareScheduling(q3, [request("X", 16004, 1, 9)], 0).continuous.summary.peak, null);
const late = comparePrefill(q3, [request("X", 16004, 1, 9)], 1, 0);
assert(late.whole);
assert.deepEqual(
  [late.whole.end, late.whole.summary.last, late.whole.summary.peak],
  [9, null, null],
);
const q4 = make([15, 17]);
const denied = compareScheduling(schedulingSource(q4.snapshot), referenceRequests).continuous;
assert.equal(denied.summary.peak, null);
assert.deepEqual(
  denied.requests.map((row) => row.kind === "rejected" && row.attempt.remaining),
  Array(4).fill(-115464832),
);
save("rejected", q4, [old]);
assert.equal(compareScheduling(source([15, 17]), [request("Y", 1000, 1)], 0).continuous.end, 1);
assert.throws(() => source([14, 18]), /g1/);
assert.equal(source([17, 15]).cards?.[1].maxSlots, 31537);
assert.equal(source(undefined, 2, 8192, 0, "sglang", "gqa").cards?.[1].perSlot, 65536);
for (const layers of [
  [11, 11, 10],
  [8, 8, 8, 8],
]) {
  const s = source(layers);
  const r = compareScheduling(s, referenceRequests);
  assert.deepEqual(
    cardBills(s, r.continuous.boundaries[0].bill)?.map((c) => c.required),
    layers.length === 3 ? [2952752000, 2952752000, 2684320000] : Array(4).fill(2147456000),
  );
}
const v = source(undefined, 2, 8192, 0, "vllm");
assert.equal(compareScheduling(v, referenceRequests, 381).continuous.end, 8);
for (const prefix of [15, 16, 17]) {
  const r = comparePrefixReuse(v, [request("A", 20, 2), request("B", 20, 2, 5)], 8, prefix).chunked;
  assert.equal(r.end, prefix === 15 ? 9 : 7);
  assert.equal(r.reuse?.lookups.B.hit, prefix === 15 ? 0 : 16);
  assert.equal(cardBills(v, prefillAt(r, 4).bill)?.[1].cache, prefix === 15 ? 0 : 294912);
}
const long = [];
for (const layers of [[32], [16, 16], [8, 8, 8, 8]]) {
  const s = source(layers, 1, 16384, 0, "sglang", undefined, 0);
  const queue = (input: number) =>
    Array.from({ length: 32 }, (_, i) => request("R" + i, input + 512, 512, 4096));
  if (layers.length === 4) {
    const w = make(layers, 1, 16384, 0, "sglang", undefined, 0);
    save("long", w, [
      createSchedulingRecord(
        identity("q9", "长轴"),
        captureSchedulingFacts(w.snapshot),
        { view: "prefill", rows: queue(8191), prefix: 0, budget: 1 },
        { side: "right", step: 282049, requestId: "R31", phase: "start", deviceId: "g3" },
      ),
    ]);
  }
  const batch = compareScheduling(
    source(layers, 1, 8192, 0, "sglang", undefined, 0),
    queue(7680),
    0,
  ).continuous;
  const run = comparePrefill(s, queue(8191), 1, 0).chunked;
  assert.equal(batch.end, 20480);
  assert.equal(scheduleAt(batch, batch.end).bill.required, 0);
  assert.equal(run.end, 282560);
  const jumps = [20481, 282049, 282560, 20481].map((t) => prefillAt(run, t).bill.slots);
  assert.equal(jumps[0], jumps[3]);
  assert.equal(jumps[2], 0);
  long.push({ layers, boundaries: run.boundaries.length, jumps });
}
assert.equal(new Set(long.map((x) => x.boundaries)).size, 1);
console.log(JSON.stringify(long));
writeFileSync(out + "/long.json", JSON.stringify(long, null, 2));
const files = [
  "old",
  "shards",
  "mixed",
  "single",
  "difference",
  "four",
  "fifo",
  "long",
  "tie",
  "rejected",
].map((name) => ({ name, bytes: statSync(out + "/" + name + ".llmlab").size }));
writeFileSync(
  out + "/business.json",
  JSON.stringify(
    {
      sha: process.env.GITHUB_SHA ?? process.env.P28_SHA ?? null,
      node: process.version,
      platform: process.platform,
      files,
      scene: "A",
      source: captureSchedulingFacts(before),
      rows: referenceRequests,
      batches,
      tied,
      review,
      long,
      ledger: { before: before.allocations, after: dual.snapshot.allocations },
    },
    null,
    2,
  ),
);
