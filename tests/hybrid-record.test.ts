import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyClusterRecord } from "../src/cluster-record.ts";
import { decodeExperiment, encodeExperiment, experimentEnvelope } from "../src/experiment.ts";
import { hybridExample } from "../src/hybrid-examples.ts";
import {
  captureHybridSetup,
  createHybridRecord,
  type HybridArchive,
  type HybridPoint,
  type HybridRecord,
  openHybridSetup,
  previewHybridRecord,
  readHybridRecord,
  verifyHybridRecord,
  verifyHybridRecordAsync,
} from "../src/hybrid-record.ts";
import { compareHybrid } from "../src/hybrid-scheduling.ts";
import { verifyPipelineRecord } from "../src/pipeline-record.ts";
import { projectLimit } from "../src/project-file.ts";
import { reproduceRoutingRecord } from "../src/routing-record.ts";
import { reproduceSchedulingRecord } from "../src/scheduling-record.ts";
import { verifyTensorRecord } from "../src/tensor-record.ts";

const reference = (path: string) => decodeExperiment(readFileSync(path, "utf8"));
const sample = (path: string) => reference(`examples/${path}.llmlab`);
const point = (step: number): HybridPoint => ({ column: "hybrid-pipeline", step });
const selection = point(328);

function hp11() {
  const old = sample("phase33-reference/TP09");
  const first = hybridExample("HP03");
  const second = hybridExample("HP11");
  const archive: HybridArchive = {
    version: 1,
    setups: [captureHybridSetup("A", second.nodes, second.source)],
    records: [
      createHybridRecord("first", "  混合实验  ", "A", compareHybrid(first.source), selection),
      createHybridRecord("second", "慢链路", "A", compareHybrid(second.source), null, {
        session: 1,
        sourceRevision: 2,
        draftRevision: 3,
      }),
    ],
  };
  return {
    old,
    first,
    second,
    archive,
    text: encodeExperiment({ ...old, hybrid: archive }, false),
  };
}

test("HP11 v14 preserves the current slow configuration, both recordings and older histories", () => {
  const { old, archive, text } = hp11();
  const raw = JSON.parse(text);
  assert.deepEqual(
    [
      raw.schemaVersion,
      raw.preHybridSchemaVersion,
      raw.preTensorSchemaVersion,
      raw.prePipelineSchemaVersion,
      raw.preClusterSchemaVersion,
      raw.priorSchemaVersion,
      raw.baseSchemaVersion,
    ],
    [14, 13, 12, 11, 10, 9, 8],
  );
  const opened = decodeExperiment(text);
  assert.equal(experimentEnvelope(opened), 14);
  assert.equal(opened.fileSchema, 14);
  assert.deepEqual(opened.hybrid, archive);
  assert.deepEqual(opened.tensor, old.tensor);
  assert.deepEqual(opened.pipeline, old.pipeline);
  assert.deepEqual(opened.cluster, old.cluster);
  assert.deepEqual(opened.routingRecords, old.routingRecords);
  assert.deepEqual(opened.schedulingRecords, old.schedulingRecords);
  assert.ok(opened.tensor?.records.every((r) => verifyTensorRecord(r).status === "consistent"));
  assert.ok(opened.pipeline?.records.every((r) => verifyPipelineRecord(r).status === "consistent"));
  assert.ok(opened.cluster?.records.every((r) => verifyClusterRecord(r).status === "consistent"));
  assert.ok(opened.routingRecords?.every((r) => reproduceRoutingRecord(r).status === "consistent"));
  assert.ok(
    opened.schedulingRecords?.every((r) => reproduceSchedulingRecord(r).difference === null),
  );

  assert.ok(opened.hybrid);
  const setup = openHybridSetup(opened.hybrid.setups[0]);
  assert.equal(
    setup.source.settings.links.find((l) => l.from === "H1" && l.to === "H2")?.bandwidth,
    32,
  );
  assert.ok(setup.nodes.every((node) => node.workspace.snapshot.allocations.length === 0));
  assert.equal(opened.hybrid.records[0].name, "混合实验");
  const reviewed = opened.hybrid.records.map(verifyHybridRecord);
  assert.deepEqual(
    reviewed.map((row) => row.status),
    ["consistent", "consistent"],
  );
  assert.deepEqual(
    reviewed.map((row) => row.computed?.runs[1].lastDelivery),
    [972, 1670],
  );
  const selected = opened.hybrid.records[0].expected[1].observations.selected;
  const secondForward = selected?.messages.find((m) => m.kind === "forward" && m.sender === 1);
  assert.deepEqual(
    [secondForward?.ready, secondForward?.start, secondForward?.sent],
    [320, 325, 4096],
  );

  const historyOnly = { ...opened, hybrid: { ...opened.hybrid, setups: [] } };
  assert.equal(experimentEnvelope(historyOnly), 14);
  assert.deepEqual(
    decodeExperiment(encodeExperiment(historyOnly, false)).hybrid?.records,
    archive.records,
  );
  assert.equal(
    encodeExperiment({ ...historyOnly, hybrid: undefined }, false),
    encodeExperiment(old, false),
  );
  const withoutTensor = decodeExperiment(encodeExperiment({ ...opened, tensor: undefined }, false));
  assert.equal(withoutTensor.preHybridSchemaVersion, 12);
  assert.equal(
    encodeExperiment({ ...withoutTensor, hybrid: undefined }, false),
    encodeExperiment({ ...old, tensor: undefined }, false),
  );
});

test("HP11 previews without mutating the draft and uses current resources on confirmation", () => {
  const { first, archive } = hp11();
  const draft = structuredClone(first.source.settings);
  const currentLink = draft.links.find((l) => l.from === "H1" && l.to === "H2");
  assert.ok(currentLink);
  currentLink.bandwidth = 1024;
  draft.requests[1].outputTokens = 2;
  const saved = structuredClone(archive.records[0]);
  const preview = previewHybridRecord(first.nodes, draft, saved);
  assert.equal(draft.requests[1].outputTokens, 2);
  assert.equal(currentLink.bandwidth, 1024);
  assert.deepEqual(
    preview.differences.map(({ expected, actual }) => [expected, actual]),
    [[2048, 1024]],
  );
  assert.deepEqual(preview.settings.requests, saved.source.settings.requests);
  assert.deepEqual(preview.settings.offline, saved.source.settings.offline);
  assert.deepEqual(preview.settings.links, draft.links);
  assert.deepEqual(
    compareHybrid(preview.source).runs[1].rows.map((row) => row.end),
    [660, 980],
  );
  assert.deepEqual(saved, archive.records[0]);

  const other = hybridExample("HP06");
  assert.throws(
    () => previewHybridRecord(other.nodes, other.source.settings, saved),
    /模型定义或修订/,
  );
});

test("HP11 opens plausible in-range changes and localizes the full coordinates on replay", () => {
  const { old, archive } = hp11();
  const evidence = archive.records[0].expected[1];
  assert.ok(evidence.observations.selected && evidence.observations.ring);
  const secondForward = evidence.observations.selected.messages.find(
    (m) => m.kind === "forward" && m.sender === 1,
  );
  assert.ok(secondForward);
  secondForward.ready++;
  evidence.ranks[0].peakStep++;
  const [first, second] = evidence.observations.ring.messages.filter((m) => m.kind === "ring");
  [first.block, second.block] = [second.block, first.block];
  const reopened = decodeExperiment(encodeExperiment({ ...old, hybrid: archive }, false));
  const changed = reopened.hybrid?.records[0];
  assert.ok(changed);
  const review = verifyHybridRecord(changed);
  assert.equal(review.status, "different");
  assert.equal(review.differences.length, 4);
  assert.deepEqual(review.firstDifference, {
    path: "first.expected[hybrid-pipeline].ranks[Rank 0].peakStep",
    expected: 1,
    actual: 0,
  });
  assert.deepEqual(
    review.differences.find((diff) => diff.path.endsWith(".ready")),
    {
      path: "first.expected[hybrid-pipeline].observations.selected[step 328].messages[A token 1 stage 0 forward Rank 1 → 1].ready",
      expected: 321,
      actual: 320,
    },
  );
  assert.equal(review.differences.filter((diff) => diff.path.endsWith(".block")).length, 2);
});

test("v14 reader rejects malformed envelopes, scene ownership, clocks and message evidence", () => {
  const { text, archive } = hp11();
  const padded = text + " ".repeat(projectLimit - Buffer.byteLength(text));
  assert.equal(decodeExperiment(padded).fileSchema, 14);
  assert.throws(() => decodeExperiment(`${padded} `), /1048576 UTF-8 bytes/);
  assert.throws(
    () =>
      decodeExperiment(text.replace('"schemaVersion":14', '"schemaVersion":14,"schemaVersion":14')),
    /Duplicate/,
  );
  assert.throws(
    () =>
      decodeExperiment(text.replace('"version":1,"setups"', '"version":1,"version":1,"setups"')),
    /Duplicate/,
  );
  assert.throws(
    () => decodeExperiment(text.replace('"schemaVersion":14', '"schemaVersion":14,"__proto__":{}')),
    /fields/,
  );
  assert.throws(
    () =>
      decodeExperiment(text.replace('"schemaVersion":14', '"schemaVersion":14,"constructor":{}')),
    /fields/,
  );
  for (const version of [1, 14, 2.5, "13"]) {
    assert.throws(
      () =>
        decodeExperiment(
          text.replace(
            '"preHybridSchemaVersion":13',
            `"preHybridSchemaVersion":${JSON.stringify(version)}`,
          ),
        ),
      /preHybridSchemaVersion/,
    );
  }
  assert.throws(
    () =>
      decodeExperiment(text.replace('"preHybridSchemaVersion":13', '"preHybridSchemaVersion":12')),
    /fields/,
  );
  const check = (edit: (record: HybridRecord) => void, error: RegExp) => {
    const record = structuredClone(archive.records[0]);
    edit(record);
    assert.throws(() => readHybridRecord(record, false), error);
  };
  const ring = (r: HybridRecord) => {
    const observation = r.expected[1].observations.ring;
    assert.ok(observation);
    return observation.messages;
  };
  check((r) => {
    r.scene = "B";
  }, /scene/);
  check((r) => {
    r.selected = point(973);
  }, /observation mismatch/);
  check((r) => {
    r.selected = point(-1);
  }, /selected step/);
  check((r) => {
    const selected = r.expected[1].observations.selected;
    assert.ok(selected);
    selected.step = 973;
  }, /observation step/);
  check((r) => {
    r.expected[1].cards[2].stage = 0;
  }, /Rank mapping/);
  check((r) => {
    r.expected[1].ranks[0].peakStep = 973;
  }, /Rank peak step/);
  check((r) => {
    r.expected[1].messages = 1000000;
  }, /message count/);
  check((r) => {
    ring(r)[0].stage = 2;
  }, /observation stage/);
  check((r) => {
    ring(r)[0].layer = 17;
  }, /layer within stage/);
  check((r) => {
    ring(r)[0].block = 2;
  }, /ring block/);
  check((r) => {
    ring(r)[0].round = 1;
  }, /ring round/);
  check((r) => {
    ring(r)[0].bytes++;
  }, /payload/);
  check((r) => {
    ring(r)[0].receiver = 0;
  }, /receiver Rank/);
  check((r) => {
    ring(r)[0].direction = "fake";
  }, /direction/);
  check((r) => {
    const messages = ring(r);
    messages.push(structuredClone(messages[0]));
  }, /duplicate observation sender/);
  check((r) => {
    r.source.rule = "unknown" as typeof r.source.rule;
  }, /rule/);
  const decoded = JSON.parse(text);
  decoded.hybrid.setups[0].nodes[0].extra = Array.from({ length: 21 }).reduce<unknown[]>(
    (value) => [value],
    [],
  );
  assert.throws(() => decodeExperiment(JSON.stringify(decoded)), /nesting limit/);
  decoded.hybrid = { version: 1, setups: [], records: [] };
  assert.throws(() => decodeExperiment(JSON.stringify(decoded)), /empty/);
  decoded.hybrid = { version: 2, setups: [], records: archive.records };
  assert.throws(() => decodeExperiment(JSON.stringify(decoded)), /archive version/);
  decoded.hybrid = { version: 1, setups: [], records: [archive.records[0], archive.records[0]] };
  assert.throws(() => decodeExperiment(JSON.stringify(decoded)), /duplicate/);
});

test("HP06 rejects aggregated busy steps that cannot fit individually rounded messages", () => {
  const text = readFileSync("examples/phase34-reference/HP06.llmlab", "utf8");
  const raw = JSON.parse(text);
  const direction = raw.hybrid.records[0].expected[1].directions[1];
  assert.deepEqual(direction, {
    direction: '["H2",null,"H1",null]',
    remote: true,
    sent: 168,
    busy: 22,
    queued: 6,
    completed: 20,
    ring: 128,
    forward: 32,
    feedback: 8,
  });
  const pristine = decodeExperiment(text).hybrid?.records[0];
  assert.ok(pristine);
  assert.equal(verifyHybridRecord(pristine).status, "consistent");
  // 16 ring messages at 1 step each, 2 forward at 2 each, and 2 feedback at 1 each.
  // 168 B fits 21 aggregate steps at 8 B/step, but separate messages need 22 steps.
  direction.busy = 21;
  assert.throws(() => decodeExperiment(JSON.stringify(raw)), /elapsed latency and bandwidth/);
  direction.busy = 23;
  const plausible = decodeExperiment(JSON.stringify(raw)).hybrid?.records[0];
  assert.ok(plausible);
  const review = verifyHybridRecord(plausible);
  assert.equal(review.status, "different");
  assert.equal(review.differences.length, 1);
  assert.deepEqual(review.firstDifference, {
    path: 'HP06.expected[hybrid-pipeline].directions[["H2",null,"H1",null]].busy',
    expected: 23,
    actual: 22,
  });
});

test("HP09 stores partial physical evidence and HP06 identifies both contending message roles", () => {
  const fault = createHybridRecord(
    "fault",
    "故障",
    "A",
    compareHybrid(hybridExample("HP09").source),
  );
  const observed = fault.expected[1].observations.fault;
  assert.ok(observed);
  assert.equal(observed.step, 10);
  const transfer = observed.messages.find((m) => m.kind === "ring" && !m.complete);
  assert.ok(transfer);
  assert.deepEqual([transfer.start, transfer.end, transfer.sent], [8, 10, 1024]);
  transfer.sent++;
  assert.throws(() => readHybridRecord(fault, false), /elapsed latency and bandwidth/);
  transfer.sent -= 2;
  const verified = verifyHybridRecord(fault);
  assert.equal(verified.status, "different");
  assert.ok(verified.firstDifference?.path.includes("observations.fault[step 10]"));
  const queued = createHybridRecord(
    "queue",
    "争用",
    "A",
    compareHybrid(hybridExample("HP06").source),
  );
  const { contention, competition } = queued.expected[1].observations;
  assert.ok(contention && competition);
  assert.deepEqual(
    [
      contention.messages[competition.waiting].kind,
      contention.messages[competition.competing].kind,
    ],
    ["ring", "forward"],
  );
  assert.equal(
    contention.messages[competition.waiting].direction,
    contention.messages[competition.competing].direction,
  );
});

test("v14 setup and history are independent across all representative prior versions and both scenes", () => {
  const { nodes, source } = hybridExample("HP03");
  const setup = captureHybridSetup("A", nodes, source);
  const paths = [
    "examples/phase1-reference-v1.llmlab",
    "examples/phase2-migration/frozen-ab-v2.llmlab",
    "examples/phase3-resource-reference.llmlab",
    "tests/fixtures/phase26/writer-v4.llmlab",
    "tests/fixtures/phase26/writer-v5.llmlab",
    "tests/fixtures/phase26/writer-v6.llmlab",
    "docs/evidence/phase28/19dd42f/samples/old.llmlab",
    "examples/phase30-reference/dual.llmlab",
    "docs/evidence/phase28/19dd42f/samples/fifo.llmlab",
    "examples/phase30-reference/history-v10.llmlab",
    "examples/phase31-reference/C10.llmlab",
    "examples/phase32-reference/PP09.llmlab",
    "examples/phase33-reference/TP09.llmlab",
  ];
  for (const [index, path] of paths.entries()) {
    assert.equal(JSON.parse(readFileSync(path, "utf8")).schemaVersion, index + 1, path);
    const old = reference(path);
    const baseText = encodeExperiment(old, false);
    const setupOnly: HybridArchive = { version: 1, setups: [setup], records: [] };
    const opened = decodeExperiment(encodeExperiment({ ...old, hybrid: setupOnly }, false));
    assert.equal(opened.preHybridSchemaVersion, JSON.parse(baseText).schemaVersion, path);
    assert.deepEqual(opened.hybrid, setupOnly, path);
    assert.equal(encodeExperiment({ ...opened, hybrid: undefined }, false), baseText, path);
  }
  const old = sample("phase2-migration/frozen-ab-v2");
  const comparison = compareHybrid(source);
  const record = createHybridRecord("B", "B 场景", "B", comparison);
  const hybrid: HybridArchive = {
    version: 1,
    setups: [setup, { ...setup, scene: "B" }],
    records: [record],
  };
  assert.deepEqual(decodeExperiment(encodeExperiment({ ...old, hybrid }, false)).hybrid, hybrid);
  assert.throws(
    () => encodeExperiment({ ...sample("phase2-migration/single-v2"), hybrid }, false),
    /scene/,
  );
  assert.throws(
    () => encodeExperiment({ ...old, hybrid: { ...hybrid, setups: [setup, setup] } }, false),
    /duplicate/,
  );
});

test("HP12 long clocks and 16-card records remain compact and keep legal non-32-bit observations", () => {
  const old = sample("phase2-migration/single-v2");
  for (const [name, end, selected, messages] of [
    ["HP12", 6_488_744_192, 4_294_967_296, 786752],
    ["HP12-grid", 10782, 10781, 99136],
  ] as const) {
    const { nodes, source } = hybridExample(name);
    const result = compareHybrid(source);
    const record = createHybridRecord(name, name, "A", result, point(selected));
    const hybrid: HybridArchive = {
      version: 1,
      setups: [captureHybridSetup("A", nodes, source)],
      records: [record],
    };
    const text = encodeExperiment({ ...old, hybrid }, false);
    assert.ok(Buffer.byteLength(text) < projectLimit);
    const saved = decodeExperiment(text).hybrid?.records[0];
    assert.ok(saved);
    assert.equal(saved.expected[1].end, end);
    assert.equal(saved.expected[1].messages, messages);
    assert.equal(saved.expected[1].observations.selected?.step, selected);
    assert.equal(verifyHybridRecord(saved).status, "consistent");
  }
});

test("async replay returns the same differences and respects cancellation", async () => {
  const { archive } = hp11();
  const record = archive.records[0];
  assert.deepEqual(await verifyHybridRecordAsync(record, () => false), verifyHybridRecord(record));
  let polls = 0;
  await assert.rejects(
    verifyHybridRecordAsync(record, () => ++polls > 2),
    { name: "AbortError" },
  );
  record.source.ringRule = "unknown" as typeof record.source.ringRule;
  assert.equal((await verifyHybridRecordAsync(record, () => false)).status, "unavailable");
});
