import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeExperiment, encodeExperiment, experimentEnvelope } from "../src/experiment.ts";
import { pipelineExample } from "../src/pipeline-examples.ts";
import {
  capturePipelineSetup,
  createPipelineRecord,
  verifyPipelineRecord,
} from "../src/pipeline-record.ts";

const old = () => decodeExperiment(readFileSync("examples/phase31-reference/C09.llmlab", "utf8"));
test("PP09 v12 preserves v11, v10, v9/v8, two records with independently rebuilt stage facts", () => {
  const a = pipelineExample("PP02"),
    b = pipelineExample("PP05");
  const setup = capturePipelineSetup("A", b.nodes, b.source);
  const one = createPipelineRecord("one", "baseline", "A", a.source, { request: "A", token: 1 }),
    two = createPipelineRecord("two", "slow", "A", b.source);
  const p = { ...old(), pipeline: { version: 1 as const, setups: [setup], records: [one, two] } };
  assert.equal(experimentEnvelope(p), 12);
  const text = encodeExperiment(p, false);
  const raw = JSON.parse(text);
  assert.equal(raw.prePipelineSchemaVersion, 11);
  const loaded = decodeExperiment(text);
  assert.equal(loaded.cluster?.records.length, p.cluster?.records.length);
  assert.equal(loaded.pipeline?.setups[0].source.links[0].bandwidth, 256);
  assert.deepEqual(
    loaded.pipeline?.records.map((r) => verifyPipelineRecord(r).computed.runs.map((r) => r.end)),
    [
      [68, 50],
      [130, 97],
    ],
  );
  assert.equal(verifyPipelineRecord(loaded.pipeline!.records[0]).status, "consistent");
  raw.pipeline.records[0].expected[0].cards[0].peak++;
  const changed = decodeExperiment(JSON.stringify(raw));
  assert.equal(verifyPipelineRecord(changed.pipeline!.records[0]).status, "different");
  raw.pipeline.records[0].source.rule = "bad";
  assert.throws(() => decodeExperiment(JSON.stringify(raw)));
  assert.equal(
    JSON.parse(encodeExperiment({ ...loaded, pipeline: undefined }, false)).schemaVersion,
    11,
  );
});
test("MAX compact setup + record within existing 1 MiB", () => {
  const a = pipelineExample("MAX"),
    setup = capturePipelineSetup("A", a.nodes, a.source),
    record = createPipelineRecord("max", "MAX", "A", a.source);
  const text = encodeExperiment(
    { ...old(), pipeline: { version: 1, setups: [setup], records: [record] } },
    false,
  );
  assert.ok(new TextEncoder().encode(text).length < 1048576);
  assert.equal(
    verifyPipelineRecord(decodeExperiment(text).pipeline!.records[0]).status,
    "consistent",
  );
});

test("v12 exact byte boundary, duplicate fields, invalid layer table and opposing evidence differences", () => {
  const a = pipelineExample("PP02"),
    record = createPipelineRecord("one", "PP02", "A", a.source, { request: "A", token: 1 });
  const text = encodeExperiment(
    { ...old(), pipeline: { version: 1, setups: [], records: [record] } },
    false,
  );
  const padded = text + " ".repeat(1048576 - new TextEncoder().encode(text).length);
  assert.equal(decodeExperiment(padded).fileSchema, 12);
  assert.throws(() => decodeExperiment(padded + " "), /limit|size|bytes|large|MiB/i);
  const x = JSON.parse(text);
  x.pipeline.records[0].expected[1].stages[0].busy++;
  x.pipeline.records[0].expected[1].stages[1].busy--;
  x.pipeline.records[0].expected[1].observations.selected.stages[0].end++;
  const r = decodeExperiment(JSON.stringify(x)).pipeline?.records[0];
  assert(r);
  const v = verifyPipelineRecord(r);
  assert.equal(v.status, "different");
  assert.equal(v.differences.length, 3);
  const wrong = JSON.parse(text);
  wrong.pipeline.records[0].source.stages[0].shards[0].layers--;
  assert.throws(() => decodeExperiment(JSON.stringify(wrong)));
  wrong.prePipelineSchemaVersion = 12;
  assert.throws(() => decodeExperiment(JSON.stringify(wrong)));
  assert.throws(() =>
    decodeExperiment(text.replace('"schemaVersion":12', '"schemaVersion":12,"schemaVersion":12')),
  );
});
