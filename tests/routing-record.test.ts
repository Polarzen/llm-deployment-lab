import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { routingFixture } from "../examples/phase30.ts";
import { decodeExperiment, encodeExperiment, experimentEnvelope } from "../src/experiment.ts";
import { compareRouting } from "../src/instance-routing.ts";
import { captureRoutingFacts, readRoutingFacts } from "../src/instance-routing-source.ts";
import { referenceRequests } from "../src/request-scheduling.ts";
import { createRoutingRecord, reproduceRoutingRecord } from "../src/routing-record.ts";
import { createSchedulingRecord } from "../src/scheduling-record.ts";
import { captureSchedulingFacts } from "../src/scheduling-source.ts";

test("public workspace capture preserves source, rejects malformed topology and model identity", () => {
  const f = routingFixture("dual"),
    w = f.project.a.workspace;
  const before = structuredClone(w.snapshot);
  const source = captureRoutingFacts(w.snapshot, f.rows);
  assert.equal(compareRouting(source, f.input).status, "complete");
  assert.deepEqual(w.snapshot, before);
  const reconfigured = structuredClone(f.rows);
  reconfigured.reverse();
  assert.equal(
    captureRoutingFacts(w.snapshot, reconfigured).instances[0].engineDeviceId,
    "replica-1",
  );
  assert.deepEqual(w.snapshot, before);
  assert.throws(() => captureRoutingFacts(w.snapshot, [f.rows[0], f.rows[0]]), /duplicate engine/);
  const wrong = structuredClone(f.rows);
  wrong[0].shards[0].layers = 31;
  assert.throws(() => captureRoutingFacts(w.snapshot, wrong), /layer sum/);
  const bad = structuredClone(source);
  const model = bad.models.find((m) => m.definition.id === f.rows[0].model);
  assert(model);
  model.definition.parameters++;
  assert.throws(() => readRoutingFacts(bad), /definition or revision/);
  const missing = structuredClone(source);
  missing.instances[1].shards[0].deviceId = "wrong";
  assert.throws(() => readRoutingFacts(missing), /unknown shard/);
  f.send({ type: "DISCONNECT_DEVICES", target: "loads-1" });
  assert.throws(() => captureRoutingFacts(w.snapshot, f.rows), /LOADS/);
});
test("R09 v10 wraps v9 and preserved prior v8 semantics, one-byte review", () => {
  const f = routingFixture("overlap", 1),
    w = f.project.a.workspace;
  const facts = captureRoutingFacts(w.snapshot, f.rows);
  const record = createRoutingRecord("R05", "重叠分片", "A", facts, f.input);
  const schedule = createSchedulingRecord(
    { id: "old", name: "原调度", createdAt: "2026-12-22T00:00:00.000Z", scene: "A" },
    captureSchedulingFacts(w.snapshot),
    { view: "batch", rows: [...referenceRequests], prefix: 0 },
    null,
  );
  const project = { ...f.project, schedulingRecords: [schedule], routingRecords: [record] };
  assert.equal(experimentEnvelope(project), 10);
  const text = encodeExperiment(project, false);
  const raw = JSON.parse(text);
  assert.equal(raw.schemaVersion, 10);
  assert.equal(raw.priorSchemaVersion, 9);
  assert.equal(raw.baseSchemaVersion, 8);
  const restored = decodeExperiment(text);
  assert.equal(restored.fileSchema, 10);
  assert.equal(restored.priorSchemaVersion, 9);
  assert.equal(restored.schedulingRecords?.length, 1);
  assert.equal(restored.routingRecords?.length, 1);
  const rec = restored.routingRecords?.[0];
  assert(rec);
  assert.equal(reproduceRoutingRecord(rec).status, "consistent");
  const changed = structuredClone(raw);
  changed.routing.records[0].expected[0].cards[0].peak--;
  changed.routing.records[0].expected[0].cards[1].peak++;
  const tampered = decodeExperiment(JSON.stringify(changed)).routingRecords?.[0];
  assert(tampered);
  const outcome = reproduceRoutingRecord(tampered);
  assert.equal(outcome.status, "different");
  assert.equal(outcome.differenceCount, 2);
  assert(outcome.first?.path.endsWith("cards.0.peak"));
  const noRouting = { ...restored, routingRecords: [] };
  assert.equal(JSON.parse(encodeExperiment(noRouting, false)).schemaVersion, 9);
  const invalid = structuredClone(raw);
  invalid.routing.version = 2;
  assert.throws(() => decodeExperiment(JSON.stringify(invalid)), /routing.version/);
  const invalidAttempt = structuredClone(raw);
  invalidAttempt.routing.records[0].expected[0].requests[0].attempts[0].number = 3;
  assert.throws(() => decodeExperiment(JSON.stringify(invalidAttempt)), /attempt.number/);
  const oversize = structuredClone(raw);
  oversize.routing.records = Array.from({ length: 5 }, (_, i) => ({ ...record, id: `r${i}` }));
  assert.throws(() => decodeExperiment(JSON.stringify(oversize)), /records/);
});
test("R10 32 requests, 4 instances, 4 offline events max input determinism and v1 compatibility", () => {
  const f = routingFixture("four"),
    source = captureRoutingFacts(f.project.a.workspace.snapshot, f.rows);
  const input = {
    requests: Array.from({ length: 32 }, (_, i) => ({
      id: `r${i}`,
      model: f.rows[0].model,
      arrivalStep: i === 31 ? 4096 : i % 4,
      inputTokens: 1,
      outputTokens: 512,
    })),
    offline: f.rows.map((r, i) => ({ instance: r.engineDeviceId, step: i + 1 })),
  };
  const result = compareRouting(source, input);
  assert.equal(result.status, "complete");
  assert.deepEqual(result, compareRouting(source, input));
  for (const run of result.results) {
    assert.equal(run.totals.complete + run.totals.failed + run.totals.rejected, 32);
    assert(run.end <= 36864);
    assert(run.events.length < 1000);
  }
  const record = createRoutingRecord("R10", "最大输入", "A", source, input);
  const text = encodeExperiment({ ...f.project, routingRecords: [record] }, false);
  assert(new TextEncoder().encode(text).length < 1024 * 1024);
  assert.equal(
    reproduceRoutingRecord(decodeExperiment(text).routingRecords?.[0] as typeof record).status,
    "consistent",
  );
  assert.throws(
    () =>
      compareRouting(source, {
        ...input,
        requests: [...input.requests, { ...input.requests[0], id: "extra" }],
      }),
    /1–32/,
  );
  const old = decodeExperiment(readFileSync("examples/phase1-reference-v1.llmlab", "utf8"));
  assert.equal(old.sourceSchema, 1);
  assert.equal(old.routingRecords, undefined);
});

test("capacity faults and original allocation preservation", () => {
  const f = routingFixture("dual");
  const snap = structuredClone(f.project.a.workspace.snapshot);
  const facts = captureRoutingFacts(snap, f.rows);
  facts.faults.push({
    id: "disabled-card",
    target: "gpu",
    kind: "gpu-unavailable",
    enabled: true,
    duration: "run",
  });
  const blocked = compareRouting(facts, f.input);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.group.bills.find((p) => p.id === "gpu")?.available, null);
  assert.deepEqual(blocked.results, []);
  assert.deepEqual(f.project.a.workspace.snapshot, snap);
  facts.faults = [
    {
      id: "bad-metadata",
      kind: "metadata-missing",
      target: "model",
      field: "layers",
      duration: "run",
      enabled: true,
    },
  ];
  assert.equal(compareRouting(facts, f.input).status, "blocked");
  facts.faults = [
    {
      id: "gpu-pressure",
      kind: "vram-pressure",
      target: "gpu",
      duration: "run",
      enabled: true,
      bytes: 1,
    },
  ];
  const b = compareRouting(facts, f.input);
  assert.equal(b.status, "complete");
  assert.equal(b.group.bills.find((p) => p.id === "gpu")?.pressure, 1);
});
test("exact 1 MiB file boundary and structural reject before write", () => {
  const f = routingFixture("dual"),
    source = captureRoutingFacts(f.project.a.workspace.snapshot, f.rows);
  const record = createRoutingRecord("example", "精确字节", "A", source, f.input);
  const text = encodeExperiment({ ...f.project, routingRecords: [record] }, false);
  const limit = 1024 * 1024;
  const padded = text + " ".repeat(limit - new TextEncoder().encode(text).length);
  assert.equal(new TextEncoder().encode(padded).length, limit);
  assert.equal(decodeExperiment(padded).routingRecords?.length, 1);
  assert.throws(() => decodeExperiment(`${padded} `), /limit|size|bytes|large/i);
});

import { architectureRules } from "../src/architecture-evidence.ts";
import { gpuPlacementRule } from "../src/gpu-sharding.ts";
import {
  compareMultiGpuReports,
  multiGpuComparisonText,
} from "../src/multi-gpu-report-comparison.ts";
import { multiGpuReportJson, readMultiGpuReport } from "../src/multi-gpu-sweep-report.ts";
import { bindMultiGpuSweep } from "../src/multi-gpu-sweep-run.ts";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { planRules } from "../src/sweep-plan.ts";

test("P30-28 v5 batch plan/report and v3 summary preserve v8 deployment meaning inside v10", async () => {
  const f = routingFixture("overlap"),
    state = f.project.a.workspace.snapshot;
  const source = captureRoutingFacts(state, f.rows),
    record = createRoutingRecord("R05", "记录", "A", source, f.input);
  const legacy = decodeExperiment(encodeExperiment(f.project, false)),
    wrapped = decodeExperiment(encodeExperiment({ ...f.project, routingRecords: [record] }, false));
  const plan = JSON.stringify({
    kind: "llmlab-sweep",
    version: 5,
    projectSchema: 8,
    scene: "A",
    ...planRules(state),
    architectureRules,
    sharedPrefixRule,
    sharedPrefixTokens: 0,
    placementRule: gpuPlacementRule,
    deviceIds: ["gpu", "virtual-gpu-1"],
    gpuLayers: 32,
    grid: { contexts: [4096, 8192], parallels: [1], layerSplits: [[16, 16]] },
    workload: null,
    budget: { maxPoints: 2 },
  });
  const run = async (project: typeof legacy) => {
    const bound = bindMultiGpuSweep(project, plan, 0);
    const result = await bound.run({ yieldPoint: () => Promise.resolve() });
    assert.equal(result.status, "complete");
    return multiGpuReportJson(result, bound.fixed);
  };
  const before = await run(legacy),
    after = await run(wrapped);
  assert.equal(after, before);
  assert(!after.includes("routingRecords"));
  assert(!after.includes("记录"));
  const comparison = compareMultiGpuReports(readMultiGpuReport(before), readMultiGpuReport(after));
  assert.equal(JSON.parse(multiGpuComparisonText(comparison, "json")).version, 3);
  assert.equal(comparison.common, 2);
});

test("binding rejects each malformed topology before residency", () => {
  const f = routingFixture("dual"),
    base = f.project.a.workspace.snapshot;
  const cases: [string, (s: typeof base) => void][] = [
    [
      "disabled engine",
      (s) => {
        const e = s.devices.find((d) => d.id === "replica-1");
        assert(e);
        e.enabled = false;
      },
    ],
    [
      "disabled gpu",
      (s) => {
        const e = s.devices.find((d) => d.id === "virtual-gpu-1");
        assert(e);
        e.enabled = false;
      },
    ],
    [
      "missing host edge",
      (s) => {
        s.connections = s.connections.filter((e) => e.to !== "virtual-gpu-1");
      },
    ],
    [
      "missing environment",
      (s) => {
        s.environments = [];
      },
    ],
    [
      "wrong OS",
      (s) => {
        const e = s.connections.find((e) => e.from === "replica-1" && e.kind === "RUNS_ON");
        assert(e);
        e.to = "gpu";
      },
    ],
    [
      "second enabled host",
      (s) => {
        s.devices.push({ id: "other-host", kind: "host", name: "另一个主机", enabled: true });
      },
    ],
    [
      "multiple LOADS",
      (s) => {
        s.connections.push({ id: "duplicate", kind: "LOADS", from: "replica-1", to: "model" });
      },
    ],
  ];
  for (const [name, edit] of cases) {
    const copy = structuredClone(base);
    edit(copy);
    assert.throws(() => captureRoutingFacts(copy, f.rows), name);
  }
  const repeated = structuredClone(f.rows);
  repeated[0].shards = [
    { deviceId: "gpu", layers: 16 },
    { deviceId: "gpu", layers: 16 },
  ];
  assert.throws(() => captureRoutingFacts(base, repeated), /duplicate/);
  assert.equal(base.deployment?.status, "idle");
});
test("request integer and identity limits are strict", () => {
  const f = routingFixture("dual"),
    source = captureRoutingFacts(f.project.a.workspace.snapshot, f.rows);
  for (const bad of [
    { ...f.input.requests[0], id: "含中文" },
    { ...f.input.requests[0], arrivalStep: 4097 },
    { ...f.input.requests[0], inputTokens: 0 },
    { ...f.input.requests[0], outputTokens: 513 },
    { ...f.input.requests[0], arrivalStep: 1.5 },
    { ...f.input.requests[0], inputTokens: "4" },
  ]) {
    assert.throws(() =>
      compareRouting(source, { requests: [bad as (typeof f.input.requests)[number]], offline: [] }),
    );
  }
  assert.throws(
    () =>
      compareRouting(source, { requests: [f.input.requests[0], f.input.requests[0]], offline: [] }),
    /repeated/,
  );
  assert.throws(
    () =>
      compareRouting(source, {
        requests: f.input.requests,
        offline: [
          { instance: "engine", step: 0 },
          { instance: "engine", step: 1 },
        ],
      }),
    /repeated/,
  );
});
