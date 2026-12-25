import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { hybridExample, hybridExamples } from "../src/hybrid-examples.ts";
import {
  captureHybridSetup,
  createHybridRecord,
  verifyHybridRecord,
} from "../src/hybrid-record.ts";
import { compareHybrid, observeHybrid } from "../src/hybrid-scheduling.ts";
import { routingFixture } from "./phase30.ts";

const reference = process.argv.includes("--reference");
const full = process.argv.includes("--full");
const directory = reference ? "examples/phase34-reference" : "dist/phase34";
const title = (kind: string) => (kind === "HP03" ? "两机四卡，先分层再分头" : `混合并行 · ${kind}`);
const base = routingFixture().project;
const legacy = decodeExperiment(readFileSync("examples/phase33-reference/TP09.llmlab", "utf8"));
const expectedPipelineEnds = {
  HP01: 652,
  HP02: 652,
  HP03: 972,
  HP04: 1132,
  HP05: 1302,
  HP06: 25,
  HP07: 1624,
  HP08: 662,
  HP09: 10,
  HP10: 652,
  HP11: 1670,
  HP12: 6_488_744_192,
} as const;

mkdirSync(directory, { recursive: true });
for (const kind of hybridExamples) {
  if ((reference || !full) && kind.includes("-")) continue;
  const started = performance.now();
  const sample = hybridExample(kind);
  const comparison = compareHybrid(sample.source);
  const runMs = performance.now() - started;
  const current = comparison.runs[1];
  if (Object.hasOwn(expectedPipelineEnds, kind)) {
    assert.equal(
      current.end,
      expectedPipelineEnds[kind as keyof typeof expectedPipelineEnds],
      kind,
    );
  }
  const coexistence = kind === "HP11";
  const first = coexistence ? compareHybrid(hybridExample("HP03").source) : comparison;
  const records = [
    createHybridRecord(
      coexistence ? "HP03" : kind,
      coexistence ? "同源四列对照" : title(kind),
      "A",
      first,
      coexistence ? { column: "hybrid-pipeline", step: 325 } : null,
    ),
  ];
  if (coexistence) {
    records.push(createHybridRecord("HP04-slow-link", "前向慢链路", "A", comparison));
  }
  const setup = captureHybridSetup("A", sample.nodes, sample.source);
  const file = encodeExperiment(
    {
      ...(coexistence ? legacy : base),
      name: title(kind),
      hybrid: { version: 1, setups: [setup], records },
    },
    false,
  );
  const loaded = decodeExperiment(file);
  assert.equal(loaded.fileSchema, 14);
  assert(loaded.hybrid);
  assert.deepEqual(loaded.hybrid.setups, [setup]);
  assert.deepEqual(loaded.hybrid.records, records);
  const replayMs = [];
  const shouldReplay = full || reference || kind !== "HP12";
  for (const record of shouldReplay ? loaded.hybrid.records : []) {
    const start = performance.now();
    const verified = verifyHybridRecord(record);
    assert.equal(
      verified.status,
      "consistent",
      verified.status === "unavailable" ? verified.reason : record.id,
    );
    replayMs.push(performance.now() - start);
  }
  if (coexistence) {
    assert.equal(loaded.preHybridSchemaVersion, 13);
    assert.deepEqual(loaded.tensor, legacy.tensor);
    assert.deepEqual(loaded.pipeline, legacy.pipeline);
    assert.deepEqual(loaded.cluster, legacy.cluster);
    assert.deepEqual(loaded.routingRecords, legacy.routingRecords);
    assert.deepEqual(loaded.schedulingRecords, legacy.schedulingRecords);
    assert.equal(
      decodeExperiment(encodeExperiment({ ...loaded, hybrid: undefined }, false)).fileSchema,
      13,
    );
  }
  writeFileSync(`${directory}/${kind}.llmlab`, file);
  if (!reference) {
    const observationSteps =
      full && kind === "HP12"
        ? [2 ** 32, 6_488_744_123, 6_488_744_124, 6_488_744_191]
        : kind === "HP12-fast" && current.end !== null
          ? [current.end - 1]
          : [];
    const observed = observationSteps.map((step) => {
      const start = performance.now();
      const value = observeHybrid(comparison, "hybrid-pipeline", step);
      return { durationMs: performance.now() - start, value };
    });
    const detail = {
      kind,
      scene: "A",
      rules: [sample.source.rule, sample.source.ringRule, sample.source.linkRule],
      settings: sample.source.settings,
      columns: records.at(-1)?.expected,
      observed,
      measurements: {
        node: process.version,
        platform: process.platform,
        architecture: process.arch,
        projectBytes: Buffer.byteLength(file),
        runMs,
        replayMs,
      },
    };
    writeFileSync(`${directory}/${kind}.json`, JSON.stringify(detail, null, 2));
  }
  console.log(
    JSON.stringify({
      kind,
      bytes: Buffer.byteLength(file),
      ends: comparison.runs.map((run) => run.end),
    }),
  );
}
