import assert from "node:assert/strict";
import { test } from "node:test";
import { schedulingReference } from "../examples/phase19.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { prefillReference, prefixReuseReference } from "../src/prefill-scheduling.ts";
import { referenceRequests } from "../src/request-scheduling.ts";
import {
  createSchedulingRecord,
  reproduceSchedulingRecord,
  schedulingRecordName,
} from "../src/scheduling-record.ts";
import { captureSchedulingFacts } from "../src/scheduling-source.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

function fixture() {
  const workspace = schedulingReference("sglang");
  const createdAt = "2026-12-19T00:00:00.000Z";
  const base: Experiment = {
    projectId: "phase26",
    name: "Phase 26",
    createdAt,
    active: "A",
    a: { workspace, positions: new Map() },
  };
  const facts = captureSchedulingFacts(workspace.snapshot);
  const identity = { createdAt, scene: "A" as const };
  const records = [
    createSchedulingRecord(
      { ...identity, id: "batch", name: "批次" },
      facts,
      { view: "batch", rows: [...referenceRequests], prefix: 384 },
      null,
    ),
    createSchedulingRecord(
      { ...identity, id: "prefill", name: "预算" },
      facts,
      { view: "prefill", rows: [...prefillReference], prefix: 0, budget: 3 },
      null,
    ),
    createSchedulingRecord(
      { ...identity, id: "reuse", name: "重复文档" },
      facts,
      { view: "reuse", rows: [...prefixReuseReference], prefix: 4, budget: 4 },
      { side: "right", requestId: "B", step: 5, phase: "write" },
    ),
  ];
  return { base, records, workspace };
}

test("Phase 26 v7 carries three records independently of the deployment trace", () => {
  const { base, records, workspace } = fixture();
  const shell = new WorkspaceShell(workspace);
  shell.execute("simulate");
  shell.execute("service stop");
  assert(workspace.lastRun);
  assert.equal(JSON.parse(encodeExperiment(base, false)).schemaVersion, 6);
  const project = { ...base, schedulingRecords: records };
  const withTrace = decodeExperiment(encodeExperiment(project, true));
  assert.equal(withTrace.sourceSchema, 6);
  assert.equal(withTrace.fileSchema, 7);
  assert(withTrace.a.importedTrace);
  const untraced = decodeExperiment(encodeExperiment(withTrace, false));
  assert.equal(untraced.a.importedTrace, undefined);
  assert.equal(untraced.a.workspace.snapshot.deployment?.status, "idle");
  assert.deepEqual(untraced.schedulingRecords, records);
  for (const record of untraced.schedulingRecords ?? [])
    assert.equal(reproduceSchedulingRecord(record).difference, null);
  const downgraded = JSON.parse(encodeExperiment({ ...untraced, schedulingRecords: [] }, false));
  assert.equal(downgraded.schemaVersion, 6);
  assert.equal(downgraded.scheduling, undefined);
});

test("Phase 26 legal changed byte opens but reports a difference only on explicit calculation", () => {
  const { base, records } = fixture();
  const raw = JSON.parse(encodeExperiment({ ...base, schedulingRecords: records }, false));
  raw.scheduling.records[2].expected.right.summary.peak.bill.required--;
  const opened = decodeExperiment(JSON.stringify(raw));
  const row = opened.schedulingRecords?.[2];
  assert(row);
  assert.deepEqual(reproduceSchedulingRecord(row).difference, {
    path: "expected.right.summary.peak.bill.required",
    file: 8_000_442_367,
    actual: 8_000_442_368,
  });
  raw.scheduling.records[0].expected.left.requests[0].id = "Z";
  assert.throws(() => decodeExperiment(JSON.stringify(raw)), /records\[1\].*requests\[0\].id/);
});

test("Phase 26 format rejects unknown fields, wrong schema, invalid identity and limits", () => {
  const { base, records } = fixture();
  const json = encodeExperiment({ ...base, schedulingRecords: records }, false);
  type MutableEnvelope = {
    schemaVersion: number;
    baseSchemaVersion: number;
    scheduling: {
      records: { scene: string; expected: { left: { summary: { last: unknown } } } }[];
    };
  };
  for (const [change, error] of [
    [
      (r: MutableEnvelope) => {
        r.schemaVersion = 6;
      },
      /fields/,
    ],
    [
      (r: MutableEnvelope) => {
        r.baseSchemaVersion = 5;
      },
      /prefix|schema|fields/i,
    ],
    [
      (r: MutableEnvelope) => {
        r.scheduling.records[0].scene = "B";
      },
      /缺少 B/,
    ],
    [
      (r: MutableEnvelope) => {
        r.scheduling.records[0].expected.left.summary.last = "6";
      },
      /summary.last/,
    ],
    [
      (r: MutableEnvelope) => {
        r.scheduling.records.push(r.scheduling.records[0]);
      },
      /已存在/,
    ],
    [
      (r: MutableEnvelope) => {
        r.scheduling.records = Array(9).fill(r.scheduling.records[0]);
      },
      /实际 9/,
    ],
  ] as const) {
    const raw = JSON.parse(json);
    change(raw);
    assert.throws(() => decodeExperiment(JSON.stringify(raw)), error);
  }
  assert.equal(schedulingRecordName(`  ${"🚀".repeat(64)}  `), "🚀".repeat(64));
  assert.throws(() => schedulingRecordName("🚀".repeat(65)), /码点/);
  assert.throws(() => schedulingRecordName("x\u0001y"), /name/);
});

test("Phase 26 project enforces 8 records and exact UTF-8 decoder ceiling", () => {
  const { base, records } = fixture();
  const batch = Array.from({ length: 8 }, (_, index) => ({
    ...records[0],
    id: `record-${index}`,
    name: `实验 ${index}`,
  }));
  const text = encodeExperiment({ ...base, schedulingRecords: batch }, false);
  assert.equal(decodeExperiment(text).schedulingRecords?.length, 8);
  const bound = 1048576;
  const remaining = bound - Buffer.byteLength(text);
  const max = text + " ".repeat(remaining);
  assert.equal(Buffer.byteLength(max), bound);
  assert.equal(decodeExperiment(max).schedulingRecords?.length, 8);
  assert.throws(() => decodeExperiment(`${max} `), /1048576 UTF-8/);
  assert.throws(
    () => encodeExperiment({ ...base, schedulingRecords: [...batch, records[2]] }, false),
    /实际 9/,
  );
  assert.throws(
    () =>
      decodeExperiment(
        text.replace('"schemaVersion": 7', '"schemaVersion": 7, "schemaVersion": 7'),
      ),
    /duplicate/i,
  );
});
