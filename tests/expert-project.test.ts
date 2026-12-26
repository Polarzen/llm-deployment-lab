import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyClusterRecord } from "../src/cluster-record.ts";
import { readStrictJson } from "../src/config-draft.ts";
import { decodeExperiment, encodeExperiment, experimentEnvelope } from "../src/experiment.ts";
import { expertExample } from "../src/expert-examples.ts";
import {
  captureExpertSetup,
  createExpertRecord,
  type ExpertArchive,
  verifyExpertRecord,
} from "../src/expert-record.ts";
import { compareExpert } from "../src/expert-scheduling.ts";
import { verifyHybridRecord } from "../src/hybrid-record.ts";
import { verifyPipelineRecord } from "../src/pipeline-record.ts";
import { projectLimit } from "../src/project-file.ts";
import { reproduceRoutingRecord } from "../src/routing-record.ts";
import { reproduceSchedulingRecord } from "../src/scheduling-record.ts";
import { verifyTensorRecord } from "../src/tensor-record.ts";

const legacy = [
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
  "examples/phase34-reference/HP11.llmlab",
];
const open = (file: string) => decodeExperiment(readFileSync(file, "utf8"));

test("v15 wraps actual v1–v14 projects without changing the underlying write format", () => {
  const { nodes, source } = expertExample("EP03");
  const expert: ExpertArchive = {
    version: 1,
    setups: [captureExpertSetup("A", nodes, source)],
    records: [],
  };
  for (const [i, file] of legacy.entries()) {
    const bytes = readFileSync(file, "utf8");
    assert.equal(JSON.parse(bytes).schemaVersion, i + 1, file);
    const old = decodeExperiment(bytes);
    const base = encodeExperiment(old, false);
    const project = decodeExperiment(encodeExperiment({ ...old, expert }, false));
    assert.equal(experimentEnvelope(project, false), 15);
    assert.equal(project.preExpertSchemaVersion, JSON.parse(base).schemaVersion, file);
    assert.deepEqual(project.expert, expert, file);
    assert.equal(encodeExperiment({ ...project, expert: undefined }, false), base, file);
    assert.equal(
      encodeExperiment({ ...project, expert: { ...expert, setups: [] } }, false),
      base,
      file,
    );
  }
});
test("EP11 keeps old histories independently replayable while removing the last v15 setup", () => {
  const base = open(legacy[13]);
  const { source, nodes } = expertExample("EP03");
  const records = (["EP03", "EP04"] as const).map((id) =>
    createExpertRecord(id, id, "A", compareExpert(expertExample(id).source)),
  );
  const expert: ExpertArchive = {
    version: 1,
    setups: [captureExpertSetup("A", nodes, source)],
    records,
  };
  const project = decodeExperiment(encodeExperiment({ ...base, expert }, false));
  const historyOnly = decodeExperiment(
    encodeExperiment({ ...project, expert: { ...expert, setups: [] } }, false),
  );
  assert.equal(historyOnly.fileSchema, 15);
  assert.equal(historyOnly.preExpertSchemaVersion, 14);
  assert.equal(historyOnly.preHybridSchemaVersion, 13);
  assert.deepEqual(
    historyOnly.expert?.records.map((r) => verifyExpertRecord(r).status),
    ["consistent", "consistent"],
  );
  assert.deepEqual(
    historyOnly.hybrid?.records.map((r) => verifyHybridRecord(r).status),
    ["consistent", "consistent"],
  );
  assert.ok(
    historyOnly.tensor?.records.every((r) => verifyTensorRecord(r).status === "consistent"),
  );
  assert.ok(
    historyOnly.pipeline?.records.every((r) => verifyPipelineRecord(r).status === "consistent"),
  );
  assert.ok(
    historyOnly.cluster?.records.every((r) => verifyClusterRecord(r).status === "consistent"),
  );
  assert.ok(
    historyOnly.routingRecords?.every((r) => reproduceRoutingRecord(r).status === "consistent"),
  );
  assert.ok(
    historyOnly.schedulingRecords?.every((r) => reproduceSchedulingRecord(r).difference === null),
  );
  assert.equal(
    encodeExperiment({ ...historyOnly, expert: undefined }, false),
    encodeExperiment(base, false),
  );
});
test("scene B requires a real B and v15 rejects forged versions, duplicate members and byte overflow", () => {
  const { nodes, source } = expertExample("EP03");
  const a = captureExpertSetup("A", nodes, source);
  const expert: ExpertArchive = {
    version: 1,
    setups: [a, { ...a, scene: "B" }],
    records: [createExpertRecord("ep", "专家实验", "B", compareExpert(source))],
  };
  const text = encodeExperiment({ ...open(legacy[1]), expert }, false);
  assert.deepEqual(decodeExperiment(text).expert, expert);
  assert.throws(() =>
    encodeExperiment({ ...open("examples/phase2-migration/single-v2.llmlab"), expert }, false),
  );
  const raw = JSON.parse(text);
  for (const preExpertSchemaVersion of [1, 15, 2.5, null, "2", 14]) {
    assert.throws(() => decodeExperiment(JSON.stringify({ ...raw, preExpertSchemaVersion })));
  }
  assert.throws(() =>
    decodeExperiment(JSON.stringify({ ...raw, expert: { version: 1, setups: [], records: [] } })),
  );
  assert.throws(() => decodeExperiment(text.replace('{"', '{"expert":null,"')), /Duplicate/);
  assert.throws(() => decodeExperiment(text.replace('{"', '{"__proto__":{},"')));
  const exact = text + " ".repeat(projectLimit - Buffer.byteLength(text));
  assert.equal(decodeExperiment(exact).expert?.records[0].name, "专家实验");
  assert.throws(() => decodeExperiment(`${exact} `), /UTF-8/);
  const nested = (depth: number) => `${"[".repeat(depth)}1${"]".repeat(depth)}`;
  assert.doesNotThrow(() => readStrictJson(nested(20), projectLimit, 20));
  assert.throws(() => readStrictJson(nested(21), projectLimit, 20), /nesting/);
});
