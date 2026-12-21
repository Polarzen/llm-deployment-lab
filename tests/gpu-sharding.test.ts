import assert from "node:assert/strict";
import { test } from "node:test";
import { type DeploymentSettings, workspaceContextCapacity } from "../src/deployment.ts";
import { diagnosisCommittedBytes } from "../src/deployment-diagnosis.ts";
import { allocate, defaultConfig, models } from "../src/domain.ts";
import {
  copyBaseline,
  decodeExperiment,
  type Experiment,
  encodeExperiment,
} from "../src/experiment.ts";
import { type FrameworkDraft, previewFramework } from "../src/framework-preflight.ts";
import {
  checkGpuShards,
  equalShardLayers,
  gpuPlacementRule,
  readGpuPlacement,
  splitLayerCosts,
} from "../src/gpu-sharding.ts";
import { prefixReuseReference } from "../src/prefill-scheduling.ts";
import { decodeProject } from "../src/project-file.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { makeTrace, replayTrace } from "../src/run-trace.ts";
import { createSchedulingRecord, reproduceSchedulingRecord } from "../src/scheduling-record.ts";
import { captureSchedulingFacts } from "../src/scheduling-source.ts";
import { bindSweep } from "../src/sweep-run.ts";
import type { Action } from "../src/workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("P27-07 M07 exact independent rounding, original single-pool equivalence and overflow", () => {
  const { gpu, ram } = splitLayerCosts(7, [2, 3], 101, 47);
  assert.deepEqual(
    [...gpu, ram].map((p) => [
      p.firstLayer,
      p.lastLayer,
      p.weightBytes,
      p.kvBytes,
      p.requiredBytes,
    ]),
    [
      [1, 2, 28, 13, 41],
      [3, 5, 44, 20, 64],
      [6, 7, 29, 14, 43],
    ],
  );
  for (let layers = 2; layers <= 12; layers += 1) {
    for (let first = 1; first < layers; first += 1) {
      for (let second = 1; second <= layers - first; second += 1) {
        const split = splitLayerCosts(layers, [first, second], 101, 47);
        const original = allocate(
          { ...defaultConfig, gpuLayers: first + second },
          { ...models[0], layers },
          101,
          47,
        );
        assert.equal(
          split.gpu.reduce((sum, row) => sum + row.requiredBytes, 0),
          original.gpu,
        );
        assert.equal(split.ram.requiredBytes, original.ram);
        assert.equal(split.gpu[0].lastLayer, first);
        assert.equal(split.gpu[1].firstLayer, first + 1);
        assert.equal(
          split.gpu.reduce((sum, row) => sum + row.weightBytes, split.ram.weightBytes),
          101,
        );
        assert.equal(
          split.gpu.reduce((sum, row) => sum + row.kvBytes, split.ram.kvBytes),
          47,
        );
      }
    }
  }
  assert.deepEqual(
    splitLayerCosts(16, [9], Number.MAX_SAFE_INTEGER, 0).gpu.map((p) => p.weightBytes),
    [5_066_549_580_791_807],
  );
  assert.throws(() => splitLayerCosts(2, [2], Number.MAX_SAFE_INTEGER, 1), /safe integer/);
});

test("P27-06 M05 ordered equal distribution and input integrity", () => {
  assert.deepEqual(equalShardLayers(32, 3), [11, 11, 10]);
  assert.deepEqual(equalShardLayers(32, 4), [8, 8, 8, 8]);
  assert.throws(() => equalShardLayers(3, 4));
  const row = { deviceId: "gpu-A", layers: 16 };
  const second = { deviceId: "gpu-B", layers: 16 };
  assert.deepEqual(readGpuPlacement({ rule: gpuPlacementRule, shards: [second, row] }, 32).shards, [
    second,
    row,
  ]);
  for (const shards of [
    [row, row],
    [{ ...row, layers: 0 }, second],
    [{ ...row, layers: 15 }, second],
    [{ ...row, layers: 16.25 }, second],
    [{ ...row, extra: 1 }, second],
    [{ ...row, deviceId: "../gpu" }, second],
  ])
    assert.throws(() => readGpuPlacement({ rule: gpuPlacementRule, shards }, 32));
});

test("P27-09/11 M02 and M04 heterogeneous cards, isolated 1 B pressure and no aggregate offset", () => {
  const GiB = 1_073_741_824;
  const pools = [
    {
      deviceId: "g0",
      name: "same",
      capacityBytes: 8 * GiB,
      layers: 16,
      reservedBytes: 0,
      otherBytes: 0,
    },
    {
      deviceId: "g1",
      name: "same",
      capacityBytes: 4 * GiB,
      layers: 16,
      reservedBytes: 0,
      otherBytes: 0,
    },
  ];
  const check = () =>
    checkGpuShards({ rule: gpuPlacementRule, pools }, 32, 8_000_000_000, 1_073_741_824, []);
  assert.deepEqual(
    check().map((p) => [p.deviceId, p.requiredBytes, p.marginBytes, p.fits]),
    [
      ["g0", 4_536_870_912, 4_053_063_680, true],
      ["g1", 4_536_870_912, -241_903_616, false],
    ],
  );
  pools[0].layers = 17;
  pools[1].layers = 15;
  assert.deepEqual(
    check().map((p) => [p.requiredBytes, p.marginBytes]),
    [
      [4_820_425_344, 3_769_509_248],
      [4_253_316_480, 41_650_816],
    ],
  );
  pools[0].layers = 16;
  pools[1].layers = 16;
  pools[1].reservedBytes = 100;
  pools[1].otherBytes = 23;
  const active = {
    id: "pressure",
    kind: "vram-pressure" as const,
    target: "g1",
    bytes: 55_173,
    duration: "run" as const,
    enabled: true,
  };
  const at = (bytes: number) =>
    checkGpuShards({ rule: gpuPlacementRule, pools }, 32, 8_000_000_000, 589_824_000, [
      { ...active, bytes },
      { ...active, bytes },
      { ...active, target: "unselected" },
    ]);
  assert.deepEqual(
    at(55_173).map((p) => p.marginBytes),
    [4_295_022_592, 0],
  );
  assert.equal(at(55_174)[1].marginBytes, -1);
  assert.equal(at(Number.MAX_SAFE_INTEGER)[1].pressureBytes, String(Number.MAX_SAFE_INTEGER));
  assert.equal(at(Number.MAX_SAFE_INTEGER)[1].availableBytes, 0);
  const unavailable = checkGpuShards(
    { rule: gpuPlacementRule, pools },
    32,
    8_000_000_000,
    589_824_000,
    [{ id: "off", kind: "gpu-unavailable", target: "g1", enabled: true, duration: "run" }],
  );
  assert.equal(unavailable[1].availableBytes, null);
  assert.equal(unavailable[1].marginBytes, null);
});

test("P27-01/02/03/10/12/16/17/20 M01-M03: real topology, no offset, inverse and atomic lifecycle", () => {
  const { w, act, settings, add } = shardedFixture();
  add("g1", 4 * GiB);
  assert.equal(act({ type: "START_SIMULATION" }).ok, false);
  assert(!w.lastRun);
  assert(
    act({
      type: "CONFIGURE_DEPLOYMENT",
      settings: settings(8192, [
        ["gpu", 16],
        ["g1", 16],
      ]),
    }).ok,
  );
  assert(act({ type: "RUN_SIMULATION" }).ok);
  assert.equal(w.snapshot.deployment?.status, "failed");
  assert.equal(w.snapshot.allocations.length, 0);
  const initial = w.diagnoses.at(-1);
  assert(initial);
  assert.deepEqual(
    initial.gpuShards.map((r) => [r.deviceId, r.requiredBytes, r.marginBytes, r.addedBytes]),
    [
      ["gpu", 4_536_870_912, 4_053_063_680, 0],
      ["g1", 4_536_870_912, -241_903_616, 0],
    ],
  );
  assert.deepEqual(initial.events.at(-1)?.ids, ["g1", "host"]);
  assert(act({ type: "STOP_SIMULATION" }).ok);
  assert(
    act({
      type: "CONFIGURE_DEPLOYMENT",
      settings: settings(8192, [
        ["gpu", 17],
        ["g1", 15],
      ]),
    }).ok,
  );
  assert(act({ type: "START_SIMULATION" }).ok);
  assert.equal(w.snapshot.allocations.length, 0);
  assert(act({ type: "PAUSE_SIMULATION" }).ok);
  assert(!act({ type: "DISCONNECT_DEVICES", target: "has-g1" }).ok);
  assert(act({ type: "RESUME_SIMULATION" }).ok);
  for (let i = 0; i < 30 && String(w.snapshot.deployment?.status) === "running"; i++) {
    assert.equal(w.snapshot.allocations.length, 0);
    assert(act({ type: "TICK_SIMULATION" }).ok);
  }
  assert.equal(w.snapshot.deployment?.status, "ready");
  assert.deepEqual(
    w.snapshot.allocations.map((a) => [a.deviceId, a.kind, a.allocatedBytes]),
    [
      ["gpu", "MODEL_WEIGHTS", 4_250_000_000],
      ["gpu", "KV_CACHE", 570_425_344],
      ["g1", "MODEL_WEIGHTS", 3_750_000_000],
      ["g1", "KV_CACHE", 503_316_480],
    ],
  );
  assert(!act({ type: "DELETE_DEVICE", target: "g1" }).ok);
  assert(act({ type: "STOP_SIMULATION" }).ok);
  assert.equal(w.snapshot.allocations.length, 0);
  assert(act({ type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 4 * GiB } }).ok);
  assert(
    act({
      type: "CONFIGURE_DEPLOYMENT",
      settings: settings(8192, [
        ["gpu", 16],
        ["g1", 16],
      ]),
    }).ok,
  );
  const before = w.snapshot;
  const inverse = workspaceContextCapacity(before);
  assert.equal(inverse.status, "bounded");
  if (inverse.status !== "bounded") throw new Error("Expected bounded");
  assert.equal(inverse.max.context, 4500);
  assert.deepEqual(
    inverse.max.capacity.gpuShards?.map((x) => x.marginBytes),
    [55_296, 55_296],
  );
  assert.equal(inverse.next?.context, 4501);
  assert.deepEqual(
    inverse.next?.capacity.gpuShards?.map((x) => x.marginBytes),
    [-10_240, -10_240],
  );
  assert.deepEqual(w.snapshot, before);
});

test("P27-08/20: observed commit totals include all GPU cards, with no single-card double count", () => {
  for (const [placement, total] of [
    [undefined, 8_536_870_912],
    [[["gpu", 32]], 8_536_870_912],
    [
      [
        ["gpu", 16],
        ["g1", 16],
      ],
      8_536_870_912,
    ],
    [
      [
        ["gpu", 12],
        ["g1", 12],
      ],
      8_536_870_912,
    ],
  ] as const) {
    const { w, act, settings, add } = shardedFixture();
    if (placement?.length === 2) add("g1", 8 * GiB);
    if (placement) {
      const rows: [string, number][] = placement.map(([id, layers]) => [id, layers]);
      assert(
        act({
          type: "CONFIGURE_DEPLOYMENT",
          settings: {
            ...settings(4096, rows),
            gpuLayers: rows.reduce((sum, [, layers]) => sum + layers, 0),
          },
        }).ok,
      );
    }
    assert(act({ type: "RUN_SIMULATION" }).ok);
    assert.equal(w.snapshot.deployment?.status, "ready");
    const run = w.diagnoses.at(-1);
    assert(run);
    assert.equal(diagnosisCommittedBytes(run), total);
    assert.equal(
      w.snapshot.allocations.reduce((sum, row) => sum + row.allocatedBytes, 0),
      total,
    );
  }
});

test("P27-21/22/23/24 M09: strict v8 and isolated v6, v1-v7 guard, copy and downgrade", () => {
  const { w, act, settings, add } = shardedFixture();
  add("g1", 8 * GiB);
  assert(
    act({
      type: "CONFIGURE_DEPLOYMENT",
      settings: settings(8192, [
        ["g1", 16],
        ["gpu", 16],
      ]),
    }).ok,
  );
  assert(act({ type: "RUN_SIMULATION" }).ok);
  const active = w.snapshot;
  assert(w.lastRun);
  const trace = makeTrace(w.lastRun);
  assert.equal(trace.versions.schemaVersion, 6);
  assert(replayTrace(trace).ok);
  const bad = structuredClone(trace);
  const row = bad.expected.allocations.find((a) => a.deviceId === "g1");
  assert(row);
  row.allocatedBytes--;
  assert.match(
    replayTrace(bad).ok ? "" : JSON.stringify(replayTrace(bad)),
    /allocations.+allocatedBytes.+device: g1/,
  );
  assert.deepEqual(w.snapshot, active);
  const exp: Experiment = {
    a: { workspace: w, positions: new Map() },
    name: "Sharded",
    projectId: "sharded",
    createdAt: "2026-12-20T00:00:00.000Z",
    active: "A",
  };
  const saved = encodeExperiment(exp, true);
  assert.equal(JSON.parse(saved).schemaVersion, 8);
  assert.equal(JSON.parse(saved).baseSchemaVersion, undefined);
  assert.throws(
    () => decodeProject(JSON.stringify(JSON.parse(saved).a.workspace)),
    /Legacy project/,
  );
  const decoded = decodeExperiment(saved);
  assert.equal(decoded.a.workspace.snapshot.deployment?.status, "idle");
  assert.equal(decoded.a.workspace.snapshot.allocations.length, 0);
  assert.deepEqual(
    decoded.a.workspace.snapshot.deployment?.gpuPlacement?.shards.map((r) => r.deviceId),
    ["g1", "gpu"],
  );
  assert(decoded.a.importedTrace);
  assert(replayTrace(decoded.a.importedTrace).ok);
  const fork = copyBaseline(decoded);
  assert.deepEqual(
    fork.b?.workspace.snapshot.deployment?.gpuPlacement,
    decoded.a.workspace.snapshot.deployment?.gpuPlacement,
  );
  assert(!fork.b?.importedTrace);
  const v = decoded.a.workspace;
  const editable = decodeExperiment(saved);
  const source = editable.a.workspace;
  assert.notEqual(v, source);
  const submit = (action: Input) => source.dispatch({ ...action, source: "GUI", id: "test-edit" });
  assert(submit({ type: "CONFIGURE_DEPLOYMENT", settings: settings(4096, [["gpu", 32]]) }).ok);
  assert(submit({ type: "DELETE_DEVICE", target: "g1" }).ok);
  assert(submit({ type: "CONFIGURE_DEPLOYMENT", settings: settings(4096) }).ok);
  assert.equal(JSON.parse(encodeExperiment(editable)).schemaVersion, 8); // keep the imported trace
  assert.equal(JSON.parse(encodeExperiment(editable, false)).schemaVersion, 2);
});

type Input<T = Action> = T extends Action ? Omit<T, "id" | "source" | "expectedRevision"> : never;
const GiB = 1_073_741_824;

import { bindKvCoverage } from "../src/kv-coverage.ts";
import {
  comparePrefill,
  comparePrefixReuse,
  prefillAt,
  prefillReference,
} from "../src/prefill-scheduling.ts";
import {
  cardBills,
  compareScheduling,
  memoryStats,
  referenceRequests,
  scheduleAt,
  schedulingSource,
} from "../src/request-scheduling.ts";

test("Q01/Q02 heterogeneous joint admission", () => {
  const { w, act, settings, add } = shardedFixture();
  add("g1", 4 * GiB);
  assert(act({ type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "sglang" }).ok);
  assert(
    act({
      type: "CONFIGURE_DEPLOYMENT",
      settings: {
        ...settings(8192, [
          ["gpu", 16],
          ["g1", 16],
        ]),
        model: "lab:moe-mla-4b",
        engine: "sglang",
        parallel: 2,
        sharedPrefixTokens: 384,
      },
    }).ok,
  );
  const before = w.snapshot;
  const source = schedulingSource(before);
  for (const [s, last, margin] of [
    [384, 4, 55296],
    [381, 4, 0],
    [380, 8, -18432],
  ]) {
    const { fixed, continuous } = compareScheduling(source, referenceRequests, s);
    assert.deepEqual([fixed.end, continuous.end], [last === 4 ? 6 : 8, last]);
    const first = continuous.boundaries[0];
    assert.equal((first.waiting[0]?.attempt ?? first.bill).remaining, margin);
    assert.equal(first.bill.required, s === 380 ? 8301989888 : s === 381 ? 8589934592 : 8589824000);
  }
  assert.deepEqual(w.snapshot, before);
  const pressure = (bytes: number, target = "g1") => {
    assert(
      act({
        type: "PUT_FAULT",
        fault: {
          id: "joint",
          duration: "run",
          enabled: true,
          kind: "vram-pressure",
          target,
          bytes,
        },
      }).ok,
    );
    const current = schedulingSource(w.snapshot);
    assert(act({ type: "REMOVE_FAULT", target: "joint" }).ok);
    return current;
  };
  assert.equal(
    memoryStats(source, compareScheduling(source, referenceRequests, 380).continuous).blocked,
    6,
  );
  assert.equal(compareScheduling(pressure(1), referenceRequests, 381).continuous.end, 8);
  assert.equal(compareScheduling(pressure(1, "gpu"), referenceRequests, 381).continuous.end, 4);
  for (const [bytes, last] of [
    [0, 7],
    [294746112, 7],
    [294746113, 9],
  ]) {
    const current = bytes ? pressure(bytes) : source;
    const { whole, chunked } = comparePrefixReuse(current, prefixReuseReference, 4, 4);
    assert.equal(chunked.end, last);
    assert.equal(memoryStats(current, chunked).blocked, last === 9 ? 2 : 0);
    assert.equal(cardBills(current, prefillAt(chunked, 4).bill)?.[1].cache, 73728);
    assert.equal(chunked.reuse?.lookups.C.hit, 4);
    if (!bytes) assert.equal(whole?.end, 10);
  }
  const facts = captureSchedulingFacts(before);
  const record = createSchedulingRecord(
    { id: "p28", name: "双卡", createdAt: "2026-12-20T00:00:00.000Z", scene: "A" },
    facts,
    { view: "reuse", rows: [...prefixReuseReference], prefix: 4, budget: 4 },
    { side: "right", step: 5, requestId: "C", phase: "write", deviceId: "g1" },
  );
  const project: Experiment = {
    projectId: "phase28",
    name: "Phase28",
    createdAt: record.createdAt,
    active: "A",
    a: { workspace: w, positions: new Map() },
    schedulingRecords: [record],
  };
  assert(act({ type: "RUN_SIMULATION" }).ok);
  assert.throws(() => schedulingSource(w.snapshot), /idle/);
  assert(act({ type: "STOP_SIMULATION" }).ok);
  for (const include of [false, true]) {
    const encoded = encodeExperiment(project, include);
    assert.equal(JSON.parse(encoded).a.trace?.versions.schemaVersion, include ? 6 : undefined);
    const restored = decodeExperiment(encoded);
    assert.equal(restored.fileSchema, 9);
    assert.equal(reproduceSchedulingRecord(restored.schedulingRecords![0]).difference, null);
    const changed = JSON.parse(encoded);
    const item = changed.scheduling.records[0].record;
    const cards = item.expected.shards.right.cards;
    cards[0].peak.required++;
    cards[1].peak.required--;
    const diff = reproduceSchedulingRecord(
      decodeExperiment(JSON.stringify(changed)).schedulingRecords![0],
    ).difference;
    assert.match(diff?.path ?? "", /gpu.*required/);
    item.checkpoint.deviceId = "missing";
    assert.throws(() => decodeExperiment(JSON.stringify(changed)));
  }
  const contents = encodeExperiment(project, false);
  const padded = contents + " ".repeat(1048576 - Buffer.byteLength(contents));
  assert.equal(decodeExperiment(padded).fileSchema, 9);
  assert.throws(() => decodeExperiment(padded + " "));
  const eight = Array.from({ length: 8 }, (_, i) => ({
    ...record,
    id: "rec" + i,
    name: "双卡" + i,
  }));
  assert.equal(
    decodeExperiment(encodeExperiment({ ...project, schedulingRecords: eight })).schedulingRecords
      ?.length,
    8,
  );
  assert.throws(() => encodeExperiment({ ...project, schedulingRecords: [...eight, record] }));
  for (const change of [
    "kind",
    "duplicate",
    "sum",
    "version",
    "base",
    "reference",
    "rule",
    "old",
  ]) {
    const data = JSON.parse(contents);
    const entry = data.scheduling.records[0],
      pools = entry.record.source.sharding.pools;
    switch (change) {
      case "kind":
        entry.kind = "single";
        break;
      case "duplicate":
        pools[1].deviceId = pools[0].deviceId;
        break;
      case "sum":
        pools[1].layers++;
        break;
      case "version":
        data.scheduling.version = 3;
        break;
      case "base":
        data.baseSchemaVersion = 7;
        break;
      case "reference":
        entry.record.expected.shards.right.cards[0].peak.deviceId = "g1";
        break;
      case "rule":
        entry.record.rules.admission = "unknown";
        break;
      case "old":
        data.schemaVersion = 8;
        delete data.baseSchemaVersion;
        data.scheduling = { version: 1, records: [entry.record] };
        break;
    }
    assert.throws(() => decodeExperiment(JSON.stringify(data)), change);
  }
  const triple = { ...source, parallel: 3 };
  for (const [t, a, b] of [
    [3, 0, 6],
    [4, 7, 5],
    [5, 5, 5],
  ]) {
    const run = comparePrefill(triple, prefillReference, t, 0);
    assert.deepEqual([run.whole?.end ?? 0, run.chunked.end], [a, b]);
    if (t === 4) {
      const frame = bindKvCoverage(run).chunked.at(2);
      assert.deepEqual(
        [frame.start, frame.write, frame.release].map(
          (p) =>
            p && cardBills(source, { slots: p.reserved, weights: source.weights }, p)?.[1].written,
        ),
        [147456, 202752, 184320],
      );
    }
  }
});
test("Q08/Q09: independent pool deductions, ignored unselected fault, owner isolation and joint blocking", () => {
  const { w, act, settings, add } = shardedFixture();
  add("g1", 4 * GiB);
  add("g2", 4 * GiB);
  assert(act({ type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "sglang" }).ok);
  assert(
    act({
      type: "CREATE_DEVICE",
      device: { id: "foreign", kind: "engine", name: "Foreign", enabled: true },
    }).ok,
  );
  assert(act({ type: "UPDATE_DEVICE", target: "g1", patch: { reservedBytes: 100 } }).ok);
  assert(
    act({
      type: "ALLOCATE",
      allocations: [
        {
          id: "foreign-kv",
          deviceId: "g1",
          ownerId: "foreign",
          kind: "KV_CACHE",
          requestedBytes: 23,
          method: "analytical",
        },
      ],
    }).ok,
  );
  assert(
    act({
      type: "CONFIGURE_DEPLOYMENT",
      settings: {
        ...settings(8192, [
          ["gpu", 16],
          ["g1", 16],
        ]),
        engine: "sglang",
        model: "lab:moe-mla-4b",
        sharedPrefixTokens: 384,
        parallel: 2,
      },
    }).ok,
  );
  assert(
    act({
      type: "PUT_FAULT",
      fault: { kind: "gpu-unavailable", id: "off", duration: "run", target: "g2", enabled: true },
    }).ok,
  );
  assert(
    act({
      type: "PUT_FAULT",
      fault: {
        kind: "vram-pressure",
        id: "pressure",
        duration: "run",
        target: "g1",
        bytes: 294745989,
        enabled: true,
      },
    }).ok,
  );
  const before = structuredClone(w.snapshot);
  const s = schedulingSource(w.snapshot);
  assert.equal(s.cards?.[1].availableBytes, 4000221184);
  assert.deepEqual(
    s.faults.map((f) => f.id),
    ["pressure"],
  );
  const input = { view: "reuse" as const, rows: [...prefixReuseReference], prefix: 4, budget: 4 };
  const record = createSchedulingRecord(
    { id: "q9", name: "扣减", createdAt: "2026-12-20T00:00:00.000Z", scene: "A" },
    captureSchedulingFacts(w.snapshot),
    input,
    null,
  );
  const replay = reproduceSchedulingRecord(record);
  assert.equal(replay.difference, null);
  assert("chunked" in replay.run);
  assert.equal(replay.run.chunked.end, 7);
  assert.deepEqual(w.snapshot, before);
  assert(
    act({
      type: "PUT_FAULT",
      fault: {
        kind: "gpu-unavailable",
        id: "selected",
        duration: "run",
        target: "g1",
        enabled: true,
      },
    }).ok,
  );
  assert.throws(() => schedulingSource(w.snapshot), /g1/);
  assert.equal(reproduceSchedulingRecord(record).difference, null);
  assert.equal(w.snapshot.allocations.find((a) => a.ownerId === "foreign")?.allocatedBytes, 23);
});
test("P28-07/11/18: compare compressed batches to an independent one-step FIFO oracle", () => {
  for (const engine of ["sglang", "vllm"] as const) {
    const { w, act, add, settings } = shardedFixture();
    add("g1", 4 * GiB);
    assert(act({ type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: engine }).ok);
    assert(
      act({
        type: "CONFIGURE_DEPLOYMENT",
        settings: {
          ...settings(16384, [
            ["gpu", 16],
            ["g1", 16],
          ]),
          engine,
          model: "lab:moe-mla-4b",
          parallel: 3,
        },
      }).ok,
    );
    const s = schedulingSource(w.snapshot);
    const unit = engine === "sglang" ? 1 : 16;
    for (const prefix of [0, 15, 16, 17, 381]) {
      const rows = [16004, 8192, 8192, 511, 9000, 6999, 7000, 400].map((length, i) => ({
        id: "R" + i,
        arrivalStep: [9, 0, 0, 0, 3, 4, 6, 8][i],
        inputTokens: length - ((i % 4) + 1),
        outputTokens: (i % 4) + 1,
      }));
      const shared = unit * Math.floor(prefix / unit);
      const charge = (row: (typeof rows)[number]) =>
        unit * Math.ceil((row.inputTokens + row.outputTokens) / unit);
      const pair = compareScheduling(s, rows, prefix);
      for (const run of [pair.fixed, pair.continuous]) {
        let active: { id: string; end: number; slots: number }[] = [];
        const waiting: typeof rows = [];
        let blocked = 0;
        let memory = false;
        for (let t = 0; t <= run.end; t++) {
          // A new arrival or release revisits the head. Between those events
          // the last decision remains in force, including a fixed-batch miss.
          if (rows.some((row) => row.arrivalStep === t) || active.some((row) => row.end === t))
            memory = false;
          active = active.filter((a) => a.end > t);
          waiting.push(...rows.filter((r) => r.arrivalStep === t && charge(r) <= 16003));
          const slots = () =>
            active.reduce((total, a) => total + a.slots, 0) -
            Math.max(0, active.length - 1) * shared;
          if (run.strategy === "continuous" || !active.length) {
            while (active.length < 3 && waiting.length) {
              const head = waiting[0];
              if (slots() + charge(head) - (active.length ? shared : 0) > 16003) {
                memory = true;
                break;
              }
              waiting.shift();
              active.push({ id: head.id, end: t + head.outputTokens, slots: charge(head) });
            }
          }
          if (memory) blocked++;
          const frame = scheduleAt(run, t);
          assert.deepEqual(
            frame.active.map((a) => a.id),
            active.map((a) => a.id),
          );
          assert.deepEqual(
            frame.waiting.map((a) => a.id),
            waiting.map((a) => a.id),
          );
          assert.equal(frame.bill.slots, slots());
          const demand = t === run.end ? 0 : 4000000000 + 18432 * slots();
          assert.deepEqual(
            cardBills(s, frame.bill)?.map((c) => c.required),
            [demand, demand],
          );
        }
        assert.equal(memoryStats(s, run).blocked, blocked);
        assert.deepEqual([waiting.length, active.length], [0, 0]);
      }
    }
  }
});
test("P28-02: partial offload and residual engine allocations remain outside scheduling", () => {
  const { w, act, settings, add } = shardedFixture();
  add("g1", 4 * GiB);
  const partial = {
    ...settings(4096, [
      ["gpu", 16],
      ["g1", 15],
    ]),
    gpuLayers: 31,
  };
  assert(act({ type: "CONFIGURE_DEPLOYMENT", settings: partial }).ok);
  assert.throws(() => schedulingSource(w.snapshot), /llama\.cpp.*31\/32/);
  assert(act({ type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "sglang" }).ok);
  const full = {
    ...settings(4096, [
      ["gpu", 16],
      ["g1", 16],
    ]),
    engine: "sglang" as const,
  };
  assert(act({ type: "CONFIGURE_DEPLOYMENT", settings: full }).ok);
  const rejected = act({
    type: "CONFIGURE_DEPLOYMENT",
    settings: { ...partial, engine: "sglang" },
  });
  assert(!rejected.ok);
  assert.match(rejected.message, /gpuLayers.*31.*32/);
  assert.equal(w.snapshot.deployment?.gpuLayers, 32);
  assert(
    act({
      type: "ALLOCATE",
      allocations: [
        {
          id: "residual",
          deviceId: "g1",
          ownerId: "engine",
          kind: "KV_CACHE",
          requestedBytes: 23,
          method: "analytical",
        },
      ],
    }).ok,
  );
  const before = structuredClone(w.snapshot);
  assert.throws(() => schedulingSource(w.snapshot), /engine.*g1.*residual/);
  assert.deepEqual(w.snapshot, before);
  assert(act({ type: "RELEASE", target: "engine" }).ok);
  assert.equal(schedulingSource(w.snapshot).cards?.length, 2);
});

function shardedFixture() {
  const w = createReferenceWorkspace();
  const act = (a: Input) => w.dispatch({ ...a, id: "sharding-test", source: "GUI" });
  return {
    w,
    act,
    settings: (context: number, shards?: [string, number][]): DeploymentSettings => ({
      engineDeviceId: "engine",
      modelDeviceId: "model",
      engine: "llama.cpp",
      model: "gqa",
      context,
      parallel: 1,
      precision: "fp16",
      gpuLayers: 32,
      ...(shards
        ? {
            gpuPlacement: {
              rule: gpuPlacementRule,
              shards: shards.map(([deviceId, layers]) => ({ deviceId, layers })),
            },
          }
        : {}),
    }),
    add: (id: string, capacityBytes: number) => {
      assert(
        act({
          type: "CREATE_DEVICE",
          device: { id, name: "gpu", kind: "gpu", enabled: true, capacityBytes },
        }).ok,
      );
      assert(
        act({
          type: "CONNECT_DEVICES",
          connection: { id: "has-" + id, kind: "CONTAINS", from: "host", to: id },
        }).ok,
      );
    },
  };
}

test("P27-04/11/12/18 M04: targeted 1 B pressure, foreign owner and collision, disabled and disconnected", () => {
  const { w, act, settings, add } = shardedFixture();
  add("g1", 4 * GiB);
  add("g2", 4 * GiB);
  assert(
    act({
      type: "CREATE_DEVICE",
      device: { id: "foreign", kind: "engine", name: "Foreign engine", enabled: true },
    }).ok,
  );
  assert(act({ type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 4 * GiB } }).ok);
  assert(act({ type: "UPDATE_DEVICE", target: "g1", patch: { reservedBytes: 100 } }).ok);
  assert(
    act({
      type: "ALLOCATE",
      allocations: [
        {
          id: "sim-weight-0",
          deviceId: "g1",
          ownerId: "foreign",
          kind: "KV_CACHE",
          requestedBytes: 23,
          method: "analytical",
        },
      ],
    }).ok,
  );
  assert(
    act({
      type: "CONFIGURE_DEPLOYMENT",
      settings: settings(4500, [
        ["gpu", 16],
        ["g1", 16],
      ]),
    }).ok,
  );
  assert(
    act({
      type: "PUT_FAULT",
      fault: {
        id: "unused",
        duration: "run",
        enabled: true,
        kind: "gpu-unavailable",
        target: "g2",
      },
    }).ok,
  );
  function pressure(bytes: number, target = "g1") {
    assert(
      act({
        type: "PUT_FAULT",
        fault: {
          id: "pressure",
          duration: "run",
          enabled: true,
          kind: "vram-pressure",
          target,
          bytes,
        },
      }).ok,
    );
  }
  function deploy(status: string) {
    assert(act({ type: "RUN_SIMULATION" }).ok);
    assert.equal(w.snapshot.deployment?.status, status);
    const run = w.diagnoses.at(-1);
    assert(run);
    return run;
  }
  function clear() {
    assert(act({ type: "STOP_SIMULATION" }).ok);
    assert(act({ type: "REMOVE_FAULT", target: "pressure" }).ok);
  }
  pressure(55_173);
  assert.deepEqual(
    deploy("ready").gpuShards.map((r) => r.marginBytes),
    [55_296, 0],
  );
  assert(w.snapshot.allocations.some((a) => a.id === "sim-weight-0-1"));
  clear();
  pressure(55_174);
  assert.deepEqual(
    deploy("failed").gpuShards.map((r) => [r.marginBytes, r.addedBytes]),
    [
      [55_296, 0],
      [-1, 0],
    ],
  );
  clear();
  pressure(55_174, "gpu");
  assert.deepEqual(
    deploy("ready").gpuShards.map((r) => r.marginBytes),
    [122, 55_173],
  );
  clear();
  pressure(Number.MAX_SAFE_INTEGER);
  const clipped = deploy("failed").gpuShards[1];
  assert.equal(clipped.pressureBytes, String(Number.MAX_SAFE_INTEGER));
  assert.equal(clipped.availableBytes, 0);
  clear();
  assert(
    act({
      type: "PUT_FAULT",
      fault: { id: "off", duration: "run", enabled: true, kind: "gpu-unavailable", target: "g1" },
    }).ok,
  );
  const offline = deploy("failed");
  assert.equal(offline.gpuShards[1].availableBytes, null);
  assert.deepEqual(offline.events.at(-1)?.ids, ["g1", "host"]);
  assert(act({ type: "STOP_SIMULATION" }).ok);
  assert(act({ type: "REMOVE_FAULT", target: "off" }).ok);
  assert.equal(w.snapshot.allocations.length, 1);
  assert.equal(w.snapshot.allocations[0].allocatedBytes, 23);
  assert(act({ type: "RELEASE", target: "foreign" }).ok);
  assert(act({ type: "UPDATE_DEVICE", target: "g1", patch: { enabled: false } }).ok);
  assert.match(JSON.stringify(act({ type: "START_SIMULATION" })), /disabled: g1/);
  assert(act({ type: "UPDATE_DEVICE", target: "g1", patch: { enabled: true } }).ok);
  assert(act({ type: "DISCONNECT_DEVICES", target: "has-g1" }).ok);
  assert.match(JSON.stringify(act({ type: "START_SIMULATION" })), /not attached: g1/);
  assert(!act({ type: "DELETE_DEVICE", target: "g1" }).ok);
  assert.equal(w.snapshot.allocations.length, 0);
});

test("P27-02/06/08/13 M05-M06: three and four devices, 1 B RAM failure and CPU path", () => {
  const { w, act, settings, add } = shardedFixture();
  for (const id of ["g1", "g2", "g3"]) add(id, 4 * GiB);
  assert(
    !act({
      type: "CREATE_DEVICE",
      device: { id: "g4", kind: "gpu", capacityBytes: 4 * GiB, enabled: true, name: "gpu" },
    }).ok,
  );
  function trial(shards: [string, number][], layers: number, status: string) {
    assert(
      act({
        type: "CONFIGURE_DEPLOYMENT",
        settings: { ...settings(8192, shards.length ? shards : undefined), gpuLayers: layers },
      }).ok,
    );
    assert(act({ type: "RUN_SIMULATION" }).ok);
    assert.equal(w.snapshot.deployment?.status, status);
    const diagnosis = w.diagnoses.at(-1);
    assert(diagnosis);
    assert(act({ type: "STOP_SIMULATION" }).ok);
    return diagnosis;
  }
  assert.deepEqual(
    trial(
      [
        ["gpu", 11],
        ["g1", 11],
        ["g2", 10],
      ],
      32,
      "ready",
    ).gpuShards.map((r) => r.requiredBytes),
    [3_119_098_752, 3_119_098_752, 2_835_544_320],
  );
  assert.deepEqual(
    trial(
      [
        ["gpu", 8],
        ["g1", 8],
        ["g2", 8],
        ["g3", 8],
      ],
      32,
      "ready",
    ).gpuShards.map((r) => r.addedBytes),
    Array(4).fill(2_268_435_456),
  );
  assert(act({ type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 2_268_435_455 } }).ok);
  const failed = trial(
    [
      ["gpu", 12],
      ["g1", 12],
    ],
    24,
    "failed",
  );
  assert.deepEqual(
    failed.gpuShards.map((r) => [r.requiredBytes, r.addedBytes]),
    Array(2).fill([3_402_653_184, 0]),
  );
  assert.equal(failed.accounts.find((r) => r.pool === "ram")?.margin, -1);
  assert(act({ type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 2_268_435_456 } }).ok);
  assert.equal(
    trial(
      [
        ["gpu", 12],
        ["g1", 12],
      ],
      24,
      "ready",
    ).accounts.find((r) => r.pool === "ram")?.added,
    2_268_435_456,
  );
  assert(act({ type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 16 * GiB } }).ok);
  const cpu = trial([], 0, "ready");
  assert.equal(cpu.accounts.find((r) => r.pool === "ram")?.added, 9_073_741_824);
  assert.equal(cpu.gpuShards.length, 0);
});

test("P27-15 M08: modern framework physical slots, MLA components and no MoE discount", () => {
  const { w, act, settings, add } = shardedFixture();
  add("g1", 4 * GiB);
  assert(act({ type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 4 * GiB } }).ok);
  for (const engine of ["sglang", "vllm"] as const)
    assert(act({ type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: engine }).ok);
  for (const [engine, prefix, slots, margin, status] of [
    ["sglang", 381, 16_003, 0, "ready"],
    ["vllm", 381, 16_016, -239_616, "failed"],
    ["vllm", 384, 16_000, 55_296, "ready"],
  ] as const) {
    const plan = {
      ...settings(8192, [
        ["gpu", 16],
        ["g1", 16],
      ]),
      engine,
      model: "lab:moe-mla-4b",
      parallel: 2,
      sharedPrefixTokens: prefix,
    };
    assert(act({ type: "CONFIGURE_DEPLOYMENT", settings: plan }).ok);
    assert(act({ type: "RUN_SIMULATION" }).ok);
    assert.equal(w.snapshot.deployment?.status, status);
    const diagnosis = w.diagnoses.at(-1);
    assert(diagnosis);
    assert.equal(diagnosis.frameworkEvidence?.slots, slots);
    assert.deepEqual(
      diagnosis.gpuShards.map((r) => [
        r.weightBytes,
        r.latentBytes,
        r.ropeKeyBytes,
        r.kvBytes,
        r.marginBytes,
      ]),
      Array(2).fill([4_000_000_000, slots * 16_384, slots * 2_048, slots * 18_432, margin]),
    );
    assert(act({ type: "STOP_SIMULATION" }).ok);
    assert(!act({ type: "CONFIGURE_DEPLOYMENT", settings: { ...plan, precision: "int8" } }).ok);
  }
});

test("P27-14/27 M06: independent storage is charged once and draft/Shell preserve order", () => {
  const { w, act, settings, add } = shardedFixture();
  add("g1", 8 * GiB);
  const plan = settings(4096, [
    ["g1", 16],
    ["gpu", 16],
  ]);
  assert(act({ type: "CONFIGURE_DEPLOYMENT", settings: plan }).ok);
  const shell = new WorkspaceShell(w);
  shell.execute("config set context 8192");
  assert.deepEqual(w.snapshot.deployment?.gpuPlacement, plan.gpuPlacement);
  const before = w.snapshot;
  assert.throws(() => shell.execute("config set gpu-layers 30"));
  assert.deepEqual(w.snapshot, before);
  assert(
    act({
      type: "CREATE_DEVICE",
      device: {
        id: "disk",
        kind: "storage",
        capacityBytes: 8_000_000_063,
        name: "disk",
        enabled: true,
      },
    }).ok,
  );
  assert(
    act({
      type: "CONNECT_DEVICES",
      connection: { id: "has-disk", kind: "CONTAINS", from: "host", to: "disk" },
    }).ok,
  );
  assert(act({ type: "RUN_SIMULATION" }).ok);
  assert.equal(w.snapshot.deployment?.status, "failed");
  assert.equal(w.snapshot.allocations.length, 0);
  assert.equal(w.diagnoses.at(-1)?.accounts.find((a) => a.pool === "storage")?.margin, -1);
  assert(act({ type: "STOP_SIMULATION" }).ok);
  assert(
    act({ type: "UPDATE_DEVICE", target: "disk", patch: { capacityBytes: 8_000_000_064 } }).ok,
  );
  assert(act({ type: "RUN_SIMULATION" }).ok);
  assert.equal(w.snapshot.deployment?.status, "ready");
  assert.deepEqual(
    w.snapshot.allocations
      .filter((a) => a.kind === "VIRTUAL_STORAGE")
      .map((a) => [a.deviceId, a.allocatedBytes]),
    [["disk", 8_000_000_064]],
  );
});

test("P27-25/26 M10: immutable legacy E03 inside v8; scheduling follows explicit single-card ID", () => {
  const { w, act, settings, add } = shardedFixture();
  assert(act({ type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "sglang" }).ok);
  const plan = {
    ...settings(8192),
    engine: "sglang" as const,
    parallel: 2,
    sharedPrefixTokens: 384,
  };
  assert(act({ type: "CONFIGURE_DEPLOYMENT", settings: plan }).ok);
  const legacy = createSchedulingRecord(
    {
      id: "p27-history",
      name: "E03",
      scene: "A",
      createdAt: "2026-12-20T00:00:00.000Z",
    },
    captureSchedulingFacts(w.snapshot),
    { view: "reuse", rows: [...prefixReuseReference], prefix: 4, budget: 4 },
    null,
  );
  add("g1", 12 * GiB);
  const experiment: Experiment = {
    projectId: "phase27",
    name: "Multi-GPU",
    createdAt: "2026-12-20T00:00:00.000Z",
    active: "A",
    a: { workspace: w, positions: new Map() },
    schedulingRecords: [legacy],
  };
  assert(
    act({
      type: "CONFIGURE_DEPLOYMENT",
      settings: {
        ...plan,
        gpuPlacement: settings(8192, [
          ["g1", 16],
          ["gpu", 16],
        ]).gpuPlacement,
      },
    }).ok,
  );
  assert.deepEqual(
    captureSchedulingFacts(w.snapshot).sharding?.pools.map((p) => p.deviceId),
    ["g1", "gpu"],
  );
  assert.throws(() => bindSweep(experiment, "", 0), /单卡工程/);
  const restored = decodeExperiment(encodeExperiment(experiment, false));
  assert.equal(restored.fileSchema, 8);
  const record = restored.schedulingRecords?.[0];
  assert(record);
  const replay = reproduceSchedulingRecord(record);
  assert.equal(replay.difference, null);
  assert("summary" in replay.actual.left && "summary" in replay.actual.right);
  assert.deepEqual([replay.actual.left.summary.last, replay.actual.right.summary.last], [10, 7]);
  assert(
    act({
      type: "CONFIGURE_DEPLOYMENT",
      settings: { ...plan, gpuPlacement: settings(8192, [["g1", 32]]).gpuPlacement },
    }).ok,
  );
  const facts = captureSchedulingFacts(w.snapshot);
  assert.equal(facts.gpu.id, "g1");
  assert.equal(facts.gpu.capacity, 12 * GiB);
  assert(!Object.hasOwn(facts.settings, "gpuPlacement"));
});

test("P27-07/16 M07: nondivisible custom INT8, Ollama, and asymmetric K/V geometry", () => {
  const { w, act, add, settings } = shardedFixture();
  add("g1", 8 * GiB);
  const custom = { ...models[1], id: "nondivisible", parameters: 101, layers: 7 };
  assert(act({ type: "REGISTER_MODEL", metadata: custom }).ok);
  assert(act({ type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "ollama" }).ok);
  const initial = {
    ...settings(100, [
      ["gpu", 2],
      ["g1", 3],
    ]),
    engine: "ollama" as const,
    model: custom.id,
    precision: "int8" as const,
    gpuLayers: 5,
  };
  assert(act({ type: "CONFIGURE_DEPLOYMENT", settings: initial }).ok);
  assert(act({ type: "RUN_SIMULATION" }).ok);
  assert.equal(w.snapshot.deployment?.status, "ready");
  assert.deepEqual(
    w.diagnoses.at(-1)?.gpuShards.map((r) => [r.weightBytes, r.kBytes, r.vBytes]),
    [
      [28, 409_600, 409_600],
      [44, 614_400, 614_400],
    ],
  );
  const file = encodeExperiment(
    {
      a: { workspace: w, positions: new Map() },
      name: "M07 INT8",
      projectId: "m07",
      createdAt: "2026-12-20T00:00:00.000Z",
      active: "A",
    },
    true,
  );
  const reopened = decodeExperiment(file).a;
  assert.deepEqual(reopened.workspace.snapshot.deployment?.gpuPlacement, initial.gpuPlacement);
  assert(reopened.importedTrace && replayTrace(reopened.importedTrace).ok);
  assert(act({ type: "STOP_SIMULATION" }).ok);
  for (const [model, kRow, vRow] of [
    ["dense", 4352, 8192],
    ["gqa", 1088, 2048],
    ["synthetic-mqa", 136, 256],
  ] as const) {
    const current = {
      ...settings(100, [
        ["g1", 16],
        ["gpu", 16],
      ]),
      model,
      precision: "int8" as const,
    };
    assert(act({ type: "CONFIGURE_DEPLOYMENT", settings: current }).ok);
    assert(
      act({
        type: "SET_RESOURCE_PROFILE",
        profile: {
          rule: "phase3-resource-v1",
          kvLayout: "q8_0-f16",
          source: "GUI",
          location: "kvLayout",
        },
      }).ok,
    );
    assert(act({ type: "RUN_SIMULATION" }).ok);
    assert.equal(w.snapshot.deployment?.status, "ready");
    assert.deepEqual(
      w.diagnoses
        .at(-1)
        ?.gpuShards.map((r) => [r.deviceId, r.weightBytes, r.kBytes, r.vBytes, r.kvBytes]),
      ["g1", "gpu"].map((id) => [
        id,
        2_000_000_000,
        1600 * kRow,
        1600 * vRow,
        1600 * (kRow + vRow),
      ]),
    );
    assert(act({ type: "STOP_SIMULATION" }).ok);
  }
});

test("P27-05/19: live preview handles partially filled and invalid drafts without throwing", () => {
  const { w, add } = shardedFixture();
  add("g1", 8 * GiB);
  const draft = {
    engine: "llama.cpp",
    model: "gqa",
    precision: "fp16",
    engineDeviceId: "engine",
    modelDeviceId: "model",
    context: "8192",
    parallel: "1",
    gpuLayers: "32",
  } as const;
  const before = w.snapshot;
  for (const gpuPlacement of [
    { rule: gpuPlacementRule, shards: [{ deviceId: "gpu", layers: null }] },
    {
      rule: gpuPlacementRule,
      shards: [
        { deviceId: "gpu", layers: 17 },
        { deviceId: "g1", layers: 16 },
      ],
    },
    {
      rule: gpuPlacementRule,
      shards: [
        { deviceId: "g1", layers: 16 },
        { deviceId: "g1", layers: 16 },
      ],
    },
    { rule: gpuPlacementRule },
    null,
  ]) {
    const result = previewFramework(before, { ...draft, gpuPlacement } as FrameworkDraft);
    assert.equal(result.kind, "simulation");
    assert(result.issues.some((issue) => issue.field === "gpuPlacement"));
    assert.deepEqual(result.shardRows, []);
  }
  const corrected = previewFramework(before, {
    ...draft,
    gpuPlacement: {
      rule: gpuPlacementRule,
      shards: [
        { deviceId: "gpu", layers: 16 },
        { deviceId: "g1", layers: 16 },
      ],
    },
  });
  assert.equal(corrected.kind, "simulation");
  assert.deepEqual(corrected.issues, []);
  assert.equal(corrected.shardRows.length, 2);
  assert.deepEqual(w.snapshot, before);
});
