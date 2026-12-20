import assert from "node:assert/strict";
import { test } from "node:test";
import { request, schedulingReference } from "../examples/phase19.ts";
import { architectureRules } from "../src/architecture-evidence.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { inferenceRules } from "../src/inference-frameworks.ts";
import { prefillReference, prefixReuseReference } from "../src/prefill-scheduling.ts";
import { readReviewReport } from "../src/report-review.ts";
import { referenceRequests, schedulingSource } from "../src/request-scheduling.ts";
import { phase3ResourceRules } from "../src/resource-evidence.ts";
import { readSchedulingInput } from "../src/scheduling-evidence.ts";
import {
  createSchedulingRecord,
  reproduceSchedulingRecord,
  schedulingRecordName,
} from "../src/scheduling-record.ts";
import { captureSchedulingFacts } from "../src/scheduling-source.ts";
import { readSweepPlan } from "../src/sweep-plan.ts";
import { sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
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

test("Phase 26 independently detects legal arrival, FIFO order, hit and observation changes", () => {
  const { base, records } = fixture();
  const encoded = encodeExperiment({ ...base, schedulingRecords: records }, false);
  const variants = ["arrival", "order", "hit", "observation"] as const;
  for (const variant of variants) {
    const raw = JSON.parse(encoded);
    const record = raw.scheduling.records[2];
    if (variant === "arrival") record.input.rows[1].arrivalStep++;
    if (variant === "order") {
      assert.equal(record.input.rows[1].arrivalStep, record.input.rows[2].arrivalStep);
      for (const rows of [
        record.input.rows,
        record.expected.left.requests,
        record.expected.right.requests,
      ]) {
        [rows[1], rows[2]] = [rows[2], rows[1]];
      }
    }
    if (variant === "hit") record.expected.right.reuse.lookups[1].hit++;
    if (variant === "observation") record.expected.checkpoint.written++;
    const loaded = decodeExperiment(JSON.stringify(raw));
    const candidate = loaded.schedulingRecords?.[2];
    assert(candidate);
    const result = reproduceSchedulingRecord(candidate);
    const expected = {
      arrival: { path: "expected.left.summary.totalQueue", file: 1, actual: 0 },
      order: { path: "expected.left.requests[1].start", file: 6, actual: 5 },
      hit: { path: "expected.right.reuse.lookups[1].hit", file: 5, actual: 4 },
      observation: { path: "expected.checkpoint.written", file: 5, actual: 4 },
    };
    assert.deepEqual(result.difference, expected[variant], variant);
    assert.deepEqual(JSON.parse(encodeExperiment(loaded, false)).scheduling.records[2], record);
  }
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

test("Phase 26 writer and reader agree at the byte limit with legal Chinese content", () => {
  const { base, records, workspace } = fixture();
  const stored = Array.from({ length: 8 }, (_, index) => ({
    ...records[0],
    id: `limit-${index}`,
    name: `合成边界实验 ${index + 1}`,
  }));
  const project = { ...base, schedulingRecords: stored };
  let next = 0;
  const put = (index: number, bytes: number) => {
    const result = workspace.dispatch({
      type: "EDIT_VIRTUAL_FILE",
      source: "GUI",
      id: `size-${next++}`,
      mode: "write",
      path: `/tmp/size-${index}.txt`,
      text: "中".repeat(Math.floor(bytes / 3)) + "x".repeat(bytes % 3),
    });
    assert(result.ok);
  };
  // Leave room for one extra byte in the last file. All content is legal
  // existing virtual text, not padding attached to a scheduling record.
  const count = 120;
  for (let index = 0; index < count; index++) put(index, 0);
  const limit = 1_048_576;
  let remaining = limit - Buffer.byteLength(encodeExperiment(project, false));
  for (let index = 0; index < count; index++) {
    const bytes = Math.min(index === count - 1 ? 8191 : 8192, remaining);
    put(index, bytes);
    remaining -= bytes;
  }
  assert.equal(remaining, 0);
  const exact = encodeExperiment(project, false);
  assert.equal(Buffer.byteLength(exact), limit);
  const reopened = decodeExperiment(exact);
  assert.equal(reopened.schedulingRecords?.length, 8);
  assert.equal(reopened.a.workspace.snapshot.files.length >= count, true);
  const tail = workspace.snapshot.files.find(({ path }) => path === `/tmp/size-${count - 1}.txt`);
  assert(tail?.text !== undefined);
  put(count - 1, Buffer.byteLength(tail.text) + 1);
  assert.throws(() => encodeExperiment(project, false), /1048577 \/ 1048576 UTF-8 B/);
});

test("Phase 26 retains vLLM requested prefix and its independent 16-token page rule", () => {
  const { base } = fixture();
  const workspace = schedulingReference("vllm", 8192, 2, "lab:moe-mla-4b", 0);
  const facts = captureSchedulingFacts(workspace.snapshot);
  const records = [15, 16, 17].map((prefix) =>
    createSchedulingRecord(
      { id: `page-${prefix}`, name: `页边界 ${prefix}`, scene: "A", createdAt: base.createdAt },
      facts,
      { view: "reuse", rows: [request("A", 20, 2), request("B", 20, 2, 5)], prefix, budget: 8 },
      { side: "right", requestId: "A", step: 4, phase: "start" },
    ),
  );
  const restored = decodeExperiment(
    encodeExperiment({ ...base, schedulingRecords: records }, false),
  );
  assert.deepEqual(
    restored.schedulingRecords?.map((record) => {
      const proof = reproduceSchedulingRecord(record);
      assert.equal(proof.difference, null);
      assert(
        "chunked" in proof.run && proof.run.chunked.reuse && proof.run.chunked.reuse.lookups.B,
      );
      return [
        record.input.prefix,
        proof.actual.origin.granularity,
        proof.run.chunked.reuse.lookups.B.hit,
        proof.run.chunked.summary.last,
      ];
    }),
    [
      [15, 16, 0, 9],
      [16, 16, 16, 7],
      [17, 16, 16, 7],
    ],
  );
});

test("A v7 project backed by v6 still binds and emits Phase 18 version-4 sweep reports", async () => {
  const { base, records } = fixture();
  const project = decodeExperiment(
    encodeExperiment({ ...base, schedulingRecords: records }, false),
  );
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
  const result = await bindSweep(project, JSON.stringify(plan), 0).run({
    yieldPoint: async () => {},
  });
  assert.equal(result.status, "complete");
  assert.deepEqual(
    result.points.map((p) => p.status),
    ["ready", "ready", "failed"],
  );
  assert.equal(readReviewReport(sweepReportJson(result)).version, 4);
  assert.throws(
    () => bindSweep(project, JSON.stringify({ ...plan, sharedPrefixTokens: 383 }), 0),
    /prefix/i,
  );
  assert.deepEqual(project.schedulingRecords, records);
});

test("P26-11: plan envelopes follow the base project schema, never the v7 wrapper", () => {
  const { base, records } = fixture();
  const project = decodeExperiment(
    encodeExperiment({ ...base, schedulingRecords: records }, false),
  );
  const common = {
    kind: "llmlab-sweep",
    scene: "A",
    kvLayout: "f16-f16",
    axis: "context",
    values: [4096],
    budget: { maxPoints: 1 },
  };
  for (const [projectSchema, version] of [
    [1, 1],
    [2, 1],
    [3, 1],
    [4, 2],
    [5, 3],
    [6, 4],
  ]) {
    const candidate = {
      ...common,
      projectSchema,
      version,
      resourceRule: version === 1 ? phase3ResourceRules : inferenceRules.sglang,
      ...(version >= 3 ? { architectureRules } : {}),
      ...(version === 4 ? { sharedPrefixRule: "shared-prefix-v1", sharedPrefixTokens: 384 } : {}),
    };
    assert.equal(readSweepPlan(JSON.stringify(candidate)).version, version);
    assert.throws(
      () => readSweepPlan(JSON.stringify({ ...candidate, projectSchema: version === 4 ? 5 : 6 })),
      /version:/,
    );
    if (projectSchema !== 6) {
      assert.throws(() => bindSweep(project, JSON.stringify(candidate), 0), /schema/i);
    } else {
      assert.throws(
        () => readSweepPlan(JSON.stringify({ ...candidate, projectSchema: 7 })),
        /projectSchema:/,
      );
    }
  }
});

test("P26-18: v7 keeps empty peaks, zero-byte observations and rejected rows distinct", () => {
  const { base } = fixture();
  const workspace = schedulingReference("sglang", 16384, 3, "lab:moe-mla-4b", 0);
  const facts = captureSchedulingFacts(workspace.snapshot);
  const identity = { createdAt: base.createdAt, scene: "A" as const };
  const records = [
    createSchedulingRecord(
      { ...identity, id: "empty", name: "全部拒绝" },
      facts,
      { view: "batch", rows: [request("A", 16004, 1, 5)], prefix: 0 },
      { side: "left", requestId: "A", step: 1 },
    ),
    createSchedulingRecord(
      { ...identity, id: "mixed", name: "成功与迟到拒绝" },
      facts,
      {
        view: "batch",
        rows: [request("A", 16004, 1), request("B", 1000, 1, 1), request("C", 16004, 1, 9)],
        prefix: 0,
      },
      { side: "right", requestId: "C", step: 9 },
    ),
    createSchedulingRecord(
      { ...identity, id: "fifo", name: "队首阻塞" },
      facts,
      {
        view: "batch",
        rows: [request("A", 9000, 2), request("B", 8000, 1), request("C", 1000, 1)],
        prefix: 0,
      },
      { side: "right", requestId: "C", step: 0 },
    ),
  ];
  const project = { ...base, a: { ...base.a, workspace }, schedulingRecords: records };
  const encoded = encodeExperiment(project, false);
  const raw = JSON.parse(encoded);
  const [empty, mixed, fifo] = raw.scheduling.records.map(
    (row: { expected: unknown }) => row.expected,
  );
  for (const side of [empty.left, empty.right]) {
    assert.equal(side.summary.rejected, 1);
    assert.equal(side.summary.peak, null);
    assert.equal(side.summary.last, null);
  }
  assert.equal(empty.checkpoint.bill.required, 0);
  assert.equal(empty.checkpoint.bill.weights, 0);
  assert.equal(mixed.right.summary.rejected, 2);
  assert.equal(mixed.right.summary.last, 2);
  assert.equal(mixed.checkpoint.bill.required, 0);
  assert.equal(fifo.checkpoint.waiting.ahead, "B");
  const loaded = decodeExperiment(encoded);
  assert.deepEqual(loaded.schedulingRecords, records);
  for (const row of loaded.schedulingRecords ?? [])
    assert.equal(reproduceSchedulingRecord(row).difference, null);

  empty.checkpoint.bill.required = 1;
  const changed = decodeExperiment(JSON.stringify(raw)).schedulingRecords?.[0];
  assert(changed);
  assert.deepEqual(reproduceSchedulingRecord(changed).difference, {
    path: "expected.checkpoint.bill.required",
    file: 1,
    actual: 0,
  });
});

test("P26-03: identical strict input bounds apply to live comparison and v7 files", () => {
  const { base, records, workspace } = fixture();
  const source = schedulingSource(workspace.snapshot);
  const encoded = encodeExperiment({ ...base, schedulingRecords: records }, false);
  const row = { id: "A", arrivalStep: 0, inputTokens: 2, outputTokens: 1 };
  const rows = Array.from({ length: 32 }, (_, i) => ({ ...row, id: `R${i}` }));
  const valid = { view: "prefill", rows: [row], prefix: 0, budget: 4 };
  const changeRow = (change: Record<string, unknown>) => ({
    ...valid,
    rows: [{ ...row, ...change }],
  });
  const cases: [string, unknown][] = [
    ["empty queue", { ...valid, rows: [] }],
    ["33 rows", { ...valid, rows: [...rows, { ...row, id: "R32" }] }],
    ["duplicate row ID", { ...valid, rows: [row, row] }],
    ["negative arrival", changeRow({ arrivalStep: -1 })],
    ["arrival above bound", changeRow({ arrivalStep: 4097 })],
    ["fractional input", changeRow({ inputTokens: 1.5 })],
    ["string input", changeRow({ inputTokens: "2" })],
    ["unsafe input", changeRow({ inputTokens: Number.MAX_SAFE_INTEGER + 1 })],
    ["zero input", changeRow({ inputTokens: 0 })],
    ["zero output", changeRow({ outputTokens: 0 })],
    ["output above bound", changeRow({ outputTokens: 513 })],
    ["combined context exceeds 8192", changeRow({ inputTokens: 8192 })],
    ["prefix above minimum input", { ...valid, prefix: 3 }],
    ["fractional prefix", { ...valid, prefix: 0.5 }],
    ["budget in batch view", { ...valid, view: "batch" }],
    ["missing required budget", { view: "prefill", rows: [row], prefix: 0 }],
    ["budget below bound", { ...valid, budget: 0 }],
    ["budget above bound", { ...valid, budget: 32769 }],
    ["fractional budget", { ...valid, budget: 1.5 }],
    ["string budget", { ...valid, budget: "4" }],
  ];
  for (const [label, input] of cases) {
    assert.throws(() => readSchedulingInput(input, source), /./, label);
    const raw = JSON.parse(encoded);
    raw.scheduling.records[1].input = input;
    assert.throws(() => decodeExperiment(JSON.stringify(raw)), /records\[2\]/, label);
  }
  for (const input of [valid, { ...valid, rows, budget: 32768 }]) {
    const live = readSchedulingInput(input, source);
    const { id, name, scene, createdAt } = records[1];
    const record = createSchedulingRecord(
      { id, name, scene, createdAt },
      captureSchedulingFacts(workspace.snapshot),
      live,
      null,
    );
    const loaded = decodeExperiment(
      encodeExperiment({ ...base, schedulingRecords: [record] }, false),
    );
    assert.deepEqual(loaded.schedulingRecords?.[0]?.input, live);
  }
});
