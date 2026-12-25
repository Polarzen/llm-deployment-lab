import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyClusterRecord } from "../src/cluster-record.ts";
import { decodeExperiment, encodeExperiment, experimentEnvelope } from "../src/experiment.ts";
import { verifyPipelineRecord } from "../src/pipeline-record.ts";
import { tensorExample } from "../src/tensor-examples.ts";
import {
  captureTensorSetup,
  createTensorRecord,
  openTensorSetup,
  type TensorArchive,
  type TensorRecord,
  verifyTensorRecord,
  verifyTensorRecordAsync,
} from "../src/tensor-record.ts";
import { compareTensor } from "../src/tensor-scheduling.ts";
import type { TensorPoint } from "../src/tensor-types.ts";

const reference = (name: string) =>
  decodeExperiment(readFileSync(`examples/${name}.llmlab`, "utf8"));
const legacy = () => reference("phase32-reference/PP09");
const attention = (degree: number): TensorPoint => ({
  degree,
  request: "A",
  token: 1,
  layer: 1,
  part: "attention",
  phase: "reduce-scatter",
  round: 0,
});

function tp09() {
  const old = legacy();
  const local = tensorExample("TP03"),
    interleaved = tensorExample("TP05");
  const first = createTensorRecord("local", "TP03", "A", compareTensor(local.source), attention(2));
  const second = createTensorRecord(
    "interleaved",
    "TP05",
    "A",
    compareTensor(interleaved.source),
    attention(4),
    { session: 1, sourceRevision: 2, draftRevision: 3 },
  );
  const tensor: TensorArchive = {
    version: 1,
    setups: [captureTensorSetup("A", interleaved.nodes, interleaved.source)],
    records: [first, second],
  };
  return { old, project: { ...old, tensor }, tensor };
}

test("TP09 v13 keeps the current order, two independent comparisons and the v12 through v8 history", () => {
  const { old, project, tensor } = tp09();
  assert.equal(experimentEnvelope(project), 13);
  const text = encodeExperiment(project, false);
  const raw = JSON.parse(text);
  assert.deepEqual(
    [
      raw.schemaVersion,
      raw.preTensorSchemaVersion,
      raw.prePipelineSchemaVersion,
      raw.preClusterSchemaVersion,
      raw.priorSchemaVersion,
      raw.baseSchemaVersion,
    ],
    [13, 12, 11, 10, 9, 8],
  );
  const reopened = decodeExperiment(text);
  assert.equal(reopened.fileSchema, 13);
  assert.deepEqual(reopened.tensor, tensor);
  assert.deepEqual(reopened.pipeline, old.pipeline);
  assert.deepEqual(reopened.cluster, old.cluster);
  assert.deepEqual(reopened.routingRecords, old.routingRecords);
  assert.deepEqual(reopened.schedulingRecords, old.schedulingRecords);
  assert.ok(
    reopened.pipeline?.records.every(
      (record) => verifyPipelineRecord(record).status === "consistent",
    ),
  );
  assert.ok(
    reopened.cluster?.records.every(
      (record) => verifyClusterRecord(record).status === "consistent",
    ),
  );
  assert.ok(reopened.tensor);
  const setup = openTensorSetup(reopened.tensor.setups[0]);
  assert.deepEqual(
    setup.source.settings.members.map(({ node, gpu }) => [node, gpu]),
    [
      ["H1", "gpu-0"],
      ["H2", "gpu-0"],
      ["H1", "gpu-1"],
      ["H2", "gpu-1"],
    ],
  );
  const reviewed = reopened.tensor.records.map(verifyTensorRecord);
  assert.deepEqual(
    reviewed.map((review) => review.status),
    ["consistent", "consistent"],
  );
  assert.deepEqual(
    reviewed.map((review) => review.computed?.runs.map((run) => run.end)),
    [
      [1024, 640, 640],
      [1024, 896, 1792],
    ],
  );
  assert.deepEqual(verifyTensorRecord(reopened.tensor.records[1]).firstDifference, null);
  assert.equal(experimentEnvelope({ ...reopened, tensor: undefined }), 12);
  assert.equal(
    encodeExperiment({ ...reopened, tensor: undefined }, false),
    encodeExperiment(old, false),
  );
});

test("TP09 opens in-range counter, timing and block changes and locates each via explicit replay", () => {
  const { project, tensor } = tp09();
  const comparison = tensor.records[1].expected[2];
  assert.ok(comparison.observations.selected);
  const [zero, one] = comparison.observations.selected.transfers;
  comparison.directions[0].sent++;
  comparison.directions[1].sent--;
  // Shift the entire observation, keeping every transfer duration and direction order.
  comparison.observations.selected.start++;
  comparison.observations.selected.end++;
  for (const transfer of comparison.observations.selected.transfers) {
    transfer.start++;
    transfer.end++;
  }
  [zero.block, one.block] = [one.block, zero.block];
  const record = decodeExperiment(encodeExperiment(project, false)).tensor?.records[1];
  assert.ok(record);
  const review = verifyTensorRecord(record);
  assert.equal(review.status, "different");
  assert.equal(review.differences.length, 14);
  assert.deepEqual(review.firstDifference, {
    path: 'interleaved.expected[TP=4].directions[["H1",null,"H2",null]].sent',
    expected: 1572865,
    actual: 1572864,
  });
  assert.ok(
    review.differences.some(
      (d) =>
        d.path.includes(
          "selected[A token 1 layer 1 attention reduce-scatter round 0].transfers[sender 0 ",
        ) && d.path.endsWith(".start"),
    ),
  );
  assert.equal(review.differences.filter((d) => d.path.endsWith(".block")).length, 2);
});

test("TP09 rejects full remote transfers without enough payload time after latency", () => {
  const text = readFileSync("examples/phase33-reference/TP09.llmlab", "utf8");
  const raw = JSON.parse(text);
  const transfer = raw.tensor.records[1].expected[1].observations.first.transfers[0];
  assert.deepEqual([transfer.start, transfer.end, transfer.sent], [8, 11, 4096]);
  transfer.end = 9;
  assert.throws(() => decodeExperiment(JSON.stringify(raw)), /transfer bytes/);
  transfer.end = 10;
  assert.throws(() => decodeExperiment(JSON.stringify(raw)), /transfer bytes/);
  transfer.end = 11;
  const decoded = decodeExperiment(JSON.stringify(raw));
  assert.equal(decoded.fileSchema, 13);
  assert.ok(decoded.tensor);
  assert.equal(verifyTensorRecord(decoded.tensor.records[1]).status, "consistent");
});

test("TP09 rejects malformed observation clocks, payloads, ranks, directions and impossible positions", () => {
  const { project } = tp09();
  const text = encodeExperiment(project, false);
  type Evidence = TensorRecord["expected"][number];
  const corrupt = (
    edit: (
      evidence: Evidence,
      selected: NonNullable<Evidence["observations"]["selected"]>,
      stats: NonNullable<Evidence["cards"][number]["stats"]>,
    ) => void,
  ) => {
    const raw = JSON.parse(text);
    const evidence: Evidence = raw.tensor.records[0].expected[1];
    const selected = evidence.observations.selected;
    const stats = evidence.cards[1].stats;
    assert.ok(selected);
    assert.ok(stats);
    edit(evidence, selected, stats);
    return () => decodeExperiment(JSON.stringify(raw));
  };
  assert.throws(
    corrupt((_evidence, selected) => {
      selected.end = 10000;
    }),
    /observation end step/,
  );
  assert.throws(
    corrupt((evidence) => {
      evidence.end = 641;
    }),
    /terminal step/,
  );
  assert.throws(
    corrupt((_evidence, _selected, stats) => {
      stats.peakStep = 641;
    }),
    /peak step/,
  );
  assert.throws(
    corrupt((_evidence, selected) => {
      selected.transfers[1] = structuredClone(selected.transfers[0]);
    }),
    /duplicate observation sender Rank/,
  );
  assert.throws(
    corrupt((_evidence, selected) => {
      selected.transfers[0].receiver = 2;
    }),
    /receiver Rank/,
  );
  assert.throws(
    corrupt((_evidence, selected) => {
      selected.transfers[0].direction = "invented";
    }),
    /direction/,
  );
  assert.throws(
    corrupt((_evidence, selected) => {
      selected.transfers[0].block = 2;
    }),
    /block/,
  );
  assert.throws(
    corrupt((_evidence, selected) => {
      selected.transfers[0].sent = 4097;
    }),
    /transfer bytes/,
  );
  assert.throws(
    corrupt((_evidence, selected) => {
      selected.layer = 33;
    }),
    /observation layer/,
  );
  assert.throws(
    corrupt((_evidence, selected) => {
      selected.request = "missing";
    }),
    /observation degree or request/,
  );
});

test("v13 bounds and strict shape also apply to the envelope and editable node facts", () => {
  const { project } = tp09();
  const text = encodeExperiment(project, false);
  const padded = text + " ".repeat(1048576 - new TextEncoder().encode(text).length);
  assert.equal(decodeExperiment(padded).fileSchema, 13);
  assert.throws(() => decodeExperiment(`${padded} `), /limit|size|bytes|large|MiB/i);
  assert.throws(() =>
    decodeExperiment(text.replace('"version":1,"setups"', '"version":1,"version":1,"setups"')),
  );
  assert.throws(() =>
    decodeExperiment(text.replace('"schemaVersion":13', '"schemaVersion":13,"schemaVersion":13')),
  );
  const corrupt = (edit: (raw: ReturnType<typeof JSON.parse>) => void) => {
    const raw = JSON.parse(text);
    edit(raw);
    return () => decodeExperiment(JSON.stringify(raw));
  };
  assert.throws(
    corrupt((r) => {
      r.preTensorSchemaVersion = 13;
    }),
    /preTensorSchemaVersion/,
  );
  assert.throws(
    corrupt((r) => {
      r.preTensorSchemaVersion = 11;
    }),
  );
  assert.throws(
    corrupt((r) => {
      r.tensor.version = 9;
    }),
    /tensor archive version/,
  );
  assert.throws(
    corrupt((r) => {
      r.tensor = { version: 1, setups: [], records: [] };
    }),
    /empty/,
  );
  assert.throws(
    corrupt((r) => {
      r.tensor.records[1].id = r.tensor.records[0].id;
    }),
    /duplicate/,
  );
  assert.throws(
    corrupt((r) => {
      r.tensor.setups.push(r.tensor.setups[0]);
    }),
    /duplicate/,
  );
  assert.throws(
    corrupt((r) => {
      r.tensor.extra = true;
    }),
    /fields/,
  );
  assert.throws(
    corrupt((r) => {
      r.tensor.setups[0].nodes[0].extra = Array.from({ length: 20 }, () => []).reduce<unknown>(
        (x) => [x],
        [],
      );
    }),
    /depth|nest/i,
  );
  assert.throws(
    corrupt((r) => {
      r.tensor.records[0].source.ringRule = "unknown";
    }),
    /rule/,
  );
  assert.throws(
    corrupt((r) => {
      r.tensor.setups[0].source.nodes[0].pools[0].capacity++;
    }),
    /facts differ/,
  );
  assert.throws(
    corrupt((r) => {
      r.tensor.setups[0].nodes[0].workspace.files = [{}];
    }),
    /workspace identity/,
  );
});

test("standalone setup and history preserve base format, scene ownership and unavailable replay", () => {
  const old = reference("phase2-migration/frozen-ab-v2");
  const single = reference("phase1-reference-v1");
  const blocked = tensorExample("TP07");
  const setup = captureTensorSetup("B", blocked.nodes, blocked.source);
  const record = createTensorRecord(
    "blocked",
    "TP07",
    "B",
    compareTensor(blocked.source),
    attention(4),
  );
  assert.deepEqual(
    record.expected.map((run) => run.end),
    [1024, 640, null],
  );
  assert.deepEqual(record.expected[2].rows, []);
  assert.deepEqual(record.expected[2].directions, []);
  assert.equal(record.expected[2].observations.selected, null);
  const onlySetup = decodeExperiment(
    encodeExperiment(
      {
        ...old,
        tensor: { version: 1, setups: [setup], records: [] },
      },
      false,
    ),
  );
  assert.equal(onlySetup.preTensorSchemaVersion, 2);
  assert.deepEqual(onlySetup.tensor?.setups[0], setup);
  assert.throws(() => encodeExperiment({ ...single, tensor: onlySetup.tensor }, false), /scene/);
  const onlyRecord = decodeExperiment(
    encodeExperiment(
      {
        ...old,
        tensor: { version: 1, setups: [], records: [record] },
      },
      false,
    ),
  );
  assert.equal(onlyRecord.tensor?.records.length, 1);
  assert.equal(verifyTensorRecord(record).status, "consistent");
  record.source.rule = "unknown" as typeof record.source.rule;
  assert.equal(verifyTensorRecord(record).status, "unavailable");
  const migrated = encodeExperiment(
    {
      ...single,
      tensor: { version: 1, setups: [{ ...setup, scene: "A" }], records: [] },
    },
    false,
  );
  assert.equal(decodeExperiment(migrated).preTensorSchemaVersion, 2);
  assert.equal(
    experimentEnvelope(
      {
        ...single,
        tensor: { version: 1, setups: [], records: [] },
      },
      false,
    ),
    undefined,
  );
});

test("v13 stores partial fault evidence and keeps a maximum request comparison compact", () => {
  const old = reference("phase2-migration/single-v2");
  const interrupted = tensorExample("TP08");
  const failure = createTensorRecord(
    "fault",
    "TP08",
    "A",
    compareTensor(interrupted.source),
    attention(2),
  );
  const failed = failure.expected[1];
  assert.equal(failed.end, 10);
  assert.equal(failed.observations.fault?.step, 10);
  assert.equal(failed.observations.fault?.observation?.complete, false);
  assert.deepEqual(
    failed.directions.map(({ completeBytes, interruptedBytes }) => [
      completeBytes,
      interruptedBytes,
    ]),
    [
      [0, 1024],
      [0, 1024],
    ],
  );
  const max = tensorExample("MAX");
  const late: TensorPoint = {
    degree: 4,
    request: "R16",
    token: 4,
    layer: 32,
    part: "ffn",
    phase: "all-gather",
    round: 2,
  };
  const setup = captureTensorSetup("A", max.nodes, max.source);
  const record = createTensorRecord("max", "MAX", "A", compareTensor(max.source), late);
  const text = encodeExperiment(
    {
      ...old,
      tensor: { version: 1, setups: [setup], records: [failure, record] },
    },
    false,
  );
  assert.ok(new TextEncoder().encode(text).length < 1048576);
  // TP08 has 1 step of latency and a 1024 B/step direction. At length 2
  // the interrupted claim can be at most 1024 B, not 1025 B.
  const raw = JSON.parse(text);
  const transfer = raw.tensor.records[0].expected[1].observations.fault.observation.transfers[0];
  assert.deepEqual(
    [transfer.start, transfer.end, transfer.sent, transfer.complete],
    [8, 10, 1024, false],
  );
  transfer.sent = 1025;
  assert.throws(() => decodeExperiment(JSON.stringify(raw)), /transfer bytes/);
  transfer.sent = 1023;
  const discrepancy = decodeExperiment(JSON.stringify(raw)).tensor?.records[0];
  assert.ok(discrepancy);
  const review = verifyTensorRecord(discrepancy);
  assert.equal(review.status, "different");
  assert.ok(review.differences.some((d) => d.path.includes(".fault") && d.path.endsWith(".sent")));
  transfer.end = 9;
  transfer.sent = 1;
  assert.throws(() => decodeExperiment(JSON.stringify(raw)), /transfer bytes/);
  transfer.sent = 0;
  assert.equal(decodeExperiment(JSON.stringify(raw)).fileSchema, 13);
  const records = decodeExperiment(text).tensor?.records;
  assert.ok(records);
  assert.equal(records[1].expected[2].messages, 98304);
  assert.deepEqual(
    records[1].expected[2].observations.selected?.transfers.map((transfer) => transfer.sent),
    [2048, 2048, 2048, 2048],
  );
  assert.deepEqual(
    records.map((entry) => verifyTensorRecord(entry).status),
    ["consistent", "consistent"],
  );
});

test("asynchronous verification checks the same evidence and can stop between candidates", async () => {
  const record = tp09().tensor.records[0];
  assert.deepEqual(await verifyTensorRecordAsync(record, () => false), verifyTensorRecord(record));
  let polls = 0;
  await assert.rejects(
    verifyTensorRecordAsync(record, () => ++polls > 2),
    { name: "AbortError" },
  );
});
