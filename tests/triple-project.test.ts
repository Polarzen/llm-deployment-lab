import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateExperiment } from "../desktop/experiment-validation.ts";
import { architectureRules } from "../src/architecture-evidence.ts";
import {
  decodeExperiment,
  type Experiment,
  encodeExperiment,
  experimentEnvelope,
} from "../src/experiment.ts";
import { bindMultiGpuSweep } from "../src/multi-gpu-sweep-run.ts";
import { projectLimit } from "../src/project-file.ts";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { planRules } from "../src/sweep-plan.ts";
import { bindSweep } from "../src/sweep-run.ts";
import { tripleExample } from "../src/triple-examples.ts";
import { createTripleRecord, type TripleArchive } from "../src/triple-record.ts";
import { compareTriple } from "../src/triple-scheduling.ts";

const load = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const te11 = "examples/phase39-reference/TE11.llmlab";
const baseline = "examples/phase2-migration/frozen-ab-v2.llmlab";
const source = tripleExample("TR01");
const setup = { scene: "A" as const, source };
const archive: TripleArchive = { version: 1, setups: [setup], records: [] };

function reopen(project: Experiment, triple = archive) {
  const text = encodeExperiment({ ...project, triple }, false);
  validateExperiment(text);
  return decodeExperiment(text);
}

function invalid(text: string, error?: RegExp) {
  for (const read of [decodeExperiment, validateExperiment]) {
    if (error) assert.throws(() => read(text), error);
    else assert.throws(() => read(text));
  }
}

test("v20 wraps the full TE11 history and recovers its original bytes", () => {
  const bytes = load(te11);
  const old = decodeExperiment(bytes);
  const records = [
    createTripleRecord("first", "基准比较", "A", compareTriple(source)),
    createTripleRecord("second", "并行比较", "A", compareTriple(source)),
  ];
  const triple = { ...archive, records };
  assert.equal(encodeExperiment(old, false), bytes);
  assert.equal(encodeExperiment({ ...old, triple: { ...archive, setups: [] } }, false), bytes);
  assert.equal(experimentEnvelope({ ...old, triple }, false), 20);
  const text = encodeExperiment({ ...old, triple }, false);
  validateExperiment(text);
  const restored = decodeExperiment(text);
  assert.equal(restored.fileSchema, 20);
  assert.equal(restored.preTripleSchemaVersion, 19);
  assert.equal(restored.preTensorExpertSchemaVersion, 18);
  assert.equal(restored.fileBaseSchema, old.fileBaseSchema);
  assert.equal(restored.sourceSchema, old.sourceSchema);
  assert.equal(restored.active, old.active);
  assert.deepEqual(restored.triple, triple);
  assert.deepEqual(restored.tensorExpert, old.tensorExpert);
  assert.equal(encodeExperiment(restored, false), text);

  const historyOnly = reopen(restored, { ...triple, setups: [] });
  assert.deepEqual(historyOnly.triple?.records, records);
  const removed = { ...historyOnly, triple: undefined };
  assert.equal(experimentEnvelope(removed, false), 19);
  assert.equal(encodeExperiment(removed, false), bytes);
});

test("both v20 readers reject invalid envelopes, archive limits and missing scenes", () => {
  const old = decodeExperiment(load(baseline));
  const otherSetup = { scene: "B" as const, source };
  const record = createTripleRecord("B-record", "分片实验", "B", compareTriple(source));
  const triple = { ...archive, setups: [setup, otherSetup], records: [record] };
  const text = encodeExperiment({ ...old, triple }, false);
  validateExperiment(text);
  const restored = decodeExperiment(text);
  assert.equal(restored.active, "B");
  assert.deepEqual(restored.triple, triple);
  const raw = JSON.parse(text);
  for (const prior of [1, 20, 2.5, null, "2", undefined])
    invalid(JSON.stringify({ ...raw, preTripleSchemaVersion: prior }), /preTripleSchemaVersion/);
  invalid(
    JSON.stringify({ ...raw, schemaVersion: raw.preTripleSchemaVersion }),
    /Invalid experiment fields/,
  );
  invalid(JSON.stringify({ ...raw, preTripleSchemaVersion: 19 }), /preTensorExpertSchemaVersion/);
  for (const bad of [
    undefined,
    { ...triple, version: 2 },
    { ...triple, unexpected: null },
    { ...triple, setups: [], records: [] },
    { ...triple, setups: [setup, setup] },
    { ...triple, records: [record, record] },
    {
      ...triple,
      records: [
        record,
        { ...record, scene: "A", id: "second" },
        { ...record, scene: "A", id: "third" },
      ],
    },
  ])
    invalid(JSON.stringify({ ...raw, triple: bad }));
  const { b: _absent, ...onlyA } = raw;
  invalid(JSON.stringify({ ...onlyA, active: "A", triple: { ...triple, records: [] } }));
  invalid(JSON.stringify({ ...onlyA, active: "A", triple: { ...triple, setups: [] } }));
  invalid(text.replace('"schemaVersion":20', '"schemaVersion":20,"schemaVersion":20'), /Duplicate/);
  invalid(text.replace('"triple":{', '"triple":{"__proto__":{},'), /Dangerous JSON key/);
  invalid(text.replace("分片实验", "\\ud800"), /UTF-8/);

  const bounded = text + " ".repeat(projectLimit - Buffer.byteLength(text));
  validateExperiment(bounded);
  assert.equal(decodeExperiment(bounded).fileSchema, 20);
  invalid(`${bounded} `, /1048576 UTF-8 bytes/);
  assert.throws(
    () =>
      encodeExperiment(
        {
          ...old,
          triple: {
            ...triple,
            records: [{ ...record, name: "分".repeat(Math.ceil(projectLimit / 3)) }],
          },
        },
        false,
      ),
    /[0-9]+ \/ 1048576 UTF-8 B \([0-9]+ B over\).*2 triple setups and 1 triple records/,
  );
});

test("v20 preserves single-card and sharded sweep eligibility", () => {
  const legacy = decodeExperiment(load("examples/phase3-resource-reference.llmlab"));
  const legacyPlan = load("examples/phase4-b-context.llmplan");
  const legacyV20 = reopen(legacy);
  assert.equal(legacyV20.fileSchema, 20);
  assert.equal(legacyV20.preTripleSchemaVersion, legacy.sourceSchema);
  assert.deepEqual(bindSweep(legacyV20, legacyPlan, 0).plan, bindSweep(legacy, legacyPlan, 0).plan);

  const sharded = decodeExperiment(load(te11));
  const shardedV20 = reopen(sharded);
  const snapshot = sharded.a.workspace.snapshot;
  const settings = snapshot.deployment;
  const placement = settings?.gpuPlacement;
  assert(placement && settings);
  const multiGpuPlan = JSON.stringify({
    kind: "llmlab-sweep",
    version: 5,
    projectSchema: 8,
    scene: "A",
    ...planRules(snapshot),
    architectureRules,
    sharedPrefixRule,
    sharedPrefixTokens: settings.sharedPrefixTokens ?? 0,
    placementRule: placement.rule,
    deviceIds: placement.shards.map(({ deviceId }) => deviceId),
    gpuLayers: settings.gpuLayers,
    grid: {
      contexts: [settings.context],
      parallels: [settings.parallel],
      layerSplits: [placement.shards.map(({ layers }) => layers)],
    },
    workload: null,
    budget: { maxPoints: 1 },
  });
  assert.throws(() => bindSweep(shardedV20, legacyPlan, 0), /批量实验不适用/);
  assert.deepEqual(
    bindMultiGpuSweep(shardedV20, multiGpuPlan, 0).plan,
    bindMultiGpuSweep(sharded, multiGpuPlan, 0).plan,
  );
});
