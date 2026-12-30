import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateExperiment } from "../desktop/experiment-validation.ts";
import { architectureRules } from "../src/architecture-evidence.ts";
import { decodeExperiment, encodeExperiment, experimentEnvelope } from "../src/experiment.ts";
import { verifyBalanceRecord } from "../src/expert-balance-record.ts";
import { verifyMigrationRecord } from "../src/expert-migration-record.ts";
import { verifyRebalanceRecord } from "../src/expert-rebalance-record.ts";
import { verifyExpertRecord } from "../src/expert-record.ts";
import { bindMultiGpuSweep } from "../src/multi-gpu-sweep-run.ts";
import { projectLimit } from "../src/project-file.ts";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { planRules } from "../src/sweep-plan.ts";
import { bindSweep } from "../src/sweep-run.ts";
import { tensorExpertExample } from "../src/tensor-expert-examples.ts";
import {
  createTensorExpertRecord,
  type TensorExpertArchive,
  verifyTensorExpertRecordAsync,
} from "../src/tensor-expert-record.ts";
import { compareTensorExpert } from "../src/tensor-expert-scheduling.ts";

const load = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const single = "examples/phase2-migration/single-v2.llmlab";
const baseline = "examples/phase2-migration/frozen-ab-v2.llmlab";
const wm11 = "examples/phase38-reference/WM11.llmlab";
const setup = { scene: "A" as const, source: tensorExpertExample("TE01") };
const archive: TensorExpertArchive = { version: 1, setups: [setup], records: [] };

function invalid(text: string, error: RegExp) {
  assert.throws(() => decodeExperiment(text), error);
  assert.throws(() => validateExperiment(text), error);
}

test("v19 wraps the actual prior writer schema and downgrades after the last deletion", () => {
  for (const path of [
    "examples/phase1-reference-v1.llmlab",
    single,
    baseline,
    "docs/evidence/phase28/19dd42f/samples/fifo.llmlab",
    "examples/phase31-reference/C10.llmlab",
    "examples/phase35-reference/EP11.llmlab",
    "examples/phase37-reference/RB11.llmlab",
    wm11,
  ]) {
    const old = decodeExperiment(load(path));
    const canonical = encodeExperiment(old, false);
    assert.equal(
      encodeExperiment({ ...old, tensorExpert: { ...archive, setups: [] } }, false),
      canonical,
    );
    const upgraded = encodeExperiment({ ...old, tensorExpert: archive }, false);
    validateExperiment(upgraded);
    const reopened = decodeExperiment(upgraded);
    assert.equal(reopened.fileSchema, 19, path);
    assert.equal(experimentEnvelope(reopened, false), 19, path);
    assert.equal(reopened.preTensorExpertSchemaVersion, JSON.parse(canonical).schemaVersion, path);
    assert.equal(reopened.fileBaseSchema, old.fileBaseSchema, path);
    assert.equal(reopened.sourceSchema, old.sourceSchema === 1 ? 2 : old.sourceSchema, path);
    assert.equal(reopened.preMigrationSchemaVersion, old.preMigrationSchemaVersion, path);
    assert.deepEqual(reopened.tensorExpert, archive);
    const deleted = { ...reopened, tensorExpert: undefined };
    assert.equal(experimentEnvelope(deleted, false), experimentEnvelope(old, false), path);
    assert.equal(encodeExperiment(deleted, false), canonical, path);
  }
});

test("WM11 preserves old histories beside two independently recomputable TP+EP records", async () => {
  const bytes = load(wm11);
  const old = decodeExperiment(bytes);
  assert.equal(encodeExperiment(old, false), bytes);
  const records = [
    createTensorExpertRecord("slow", "基准比较", "A", compareTensorExpert(setup.source)),
    createTensorExpertRecord(
      "fast",
      "分片实验",
      "A",
      compareTensorExpert(tensorExpertExample("TE02")),
    ),
  ];
  const saved = { ...archive, records };
  const text = encodeExperiment({ ...old, tensorExpert: saved }, false);
  validateExperiment(text);
  const reopened = decodeExperiment(text);
  assert.equal(reopened.preTensorExpertSchemaVersion, 18);
  assert.equal(reopened.preMigrationSchemaVersion, 17);
  assert.equal(reopened.preRebalanceSchemaVersion, 16);
  assert.equal(reopened.preBalanceSchemaVersion, 15);
  assert.equal(reopened.preExpertSchemaVersion, 14);
  assert.deepEqual(reopened.migration, old.migration);
  assert.deepEqual(reopened.rebalance, old.rebalance);
  assert.deepEqual(reopened.balance, old.balance);
  assert.deepEqual(reopened.expert, old.expert);
  assert.deepEqual(reopened.tensorExpert, saved);
  assert.equal(encodeExperiment(reopened, false), text);

  const historyOnly = decodeExperiment(
    encodeExperiment({ ...reopened, tensorExpert: { ...saved, setups: [] } }, false),
  );
  const history = historyOnly.tensorExpert?.records;
  assert.deepEqual(history, records);
  assert(history);
  const results = await Promise.all(history.map((record) => verifyTensorExpertRecordAsync(record)));
  assert.deepEqual(
    results.map(({ difference }) => difference),
    [null, null],
  );
  assert.deepEqual(
    results.map(({ comparison }) => comparison.runs.map(({ end }) => end)),
    [
      [27, 31, 33],
      [23, 19, 21],
    ],
  );
  const migration = reopened.migration?.records[0];
  const rebalance = reopened.rebalance?.records[0];
  const balance = reopened.balance?.records[0];
  const expert = reopened.expert?.records[0];
  assert(migration && rebalance && balance && expert);
  assert.equal(verifyMigrationRecord(migration).status, "consistent");
  assert.equal(verifyRebalanceRecord(rebalance).status, "consistent");
  assert.equal(verifyBalanceRecord(balance).status, "consistent");
  assert.equal(verifyExpertRecord(expert).status, "consistent");
  assert.throws(
    () =>
      encodeExperiment(
        {
          ...reopened,
          tensorExpert: { ...saved, records: [...records, { ...records[0], id: "third" }] },
        },
        false,
      ),
    /tensorExpert.records: expected 0–2 entries/,
  );
  assert.deepEqual(reopened.tensorExpert, saved);
  assert.equal(encodeExperiment({ ...historyOnly, tensorExpert: undefined }, false), bytes);
  assert.equal(load(wm11), bytes);
});

test("domain and Electron enforce v19 layers, scenario ownership, limits and JSON integrity", () => {
  const old = decodeExperiment(load(baseline));
  const b = { ...setup, scene: "B" as const };
  const record = createTensorExpertRecord(
    "B-record",
    "分片实验",
    "B",
    compareTensorExpert(setup.source),
  );
  const tensorExpert = { ...archive, setups: [setup, b], records: [record] };
  const text = encodeExperiment({ ...old, tensorExpert }, false);
  assert.deepEqual(decodeExperiment(text).tensorExpert, tensorExpert);
  validateExperiment(text);
  const raw = JSON.parse(text);
  for (const v of [1, 19, 2.5, null, "2", undefined])
    invalid(
      JSON.stringify({ ...raw, preTensorExpertSchemaVersion: v }),
      /preTensorExpertSchemaVersion/,
    );
  invalid(
    JSON.stringify({ ...raw, preTensorExpertSchemaVersion: 18 }),
    /preMigrationSchemaVersion/,
  );
  invalid(
    JSON.stringify({ ...raw, schemaVersion: raw.preTensorExpertSchemaVersion }),
    /Invalid experiment fields/,
  );
  invalid(JSON.stringify({ ...raw, preMigrationSchemaVersion: 2 }), /Invalid experiment fields/);
  invalid(
    JSON.stringify({ ...raw, tensorExpert: { ...tensorExpert, version: 2 } }),
    /archive.version/,
  );
  invalid(
    JSON.stringify({ ...raw, tensorExpert: { ...tensorExpert, unknown: null } }),
    /invalid fields/,
  );
  for (const bad of [
    { ...tensorExpert, setups: [], records: [] },
    { ...tensorExpert, setups: [setup, setup] },
    { ...tensorExpert, records: [record, record] },
  ])
    invalid(JSON.stringify({ ...raw, tensorExpert: bad }), /empty or duplicate archive/);
  const { b: _absent, ...onlyA } = raw;
  invalid(JSON.stringify({ ...onlyA, active: "A" }), /absent scenario/);
  invalid(
    JSON.stringify({
      ...onlyA,
      active: "A",
      tensorExpert: { ...tensorExpert, setups: [setup] },
    }),
    /absent scenario/,
  );
  invalid(text.replace('"schemaVersion":19', '"schemaVersion":19,"schemaVersion":19'), /Duplicate/);
  for (const key of ["__proto__", "constructor", "prototype"]) {
    invalid(text.replace('"tensorExpert":{', `"tensorExpert":{"${key}":{},`), /Dangerous JSON key/);
  }
  const withDepth = (arrays: number) =>
    `{"extra":${"[".repeat(arrays)}0${"]".repeat(arrays)},${text.slice(1)}`;
  invalid(withDepth(19), /Invalid experiment fields/);
  invalid(withDepth(20), /nesting limit/);
  invalid(text.replace("分片实验", "\\ud800"), /UTF-8/);
  invalid(text.replace("分片实验", "\uD800"), /UTF-8/);
  const bounded = text + " ".repeat(projectLimit - Buffer.byteLength(text));
  validateExperiment(bounded);
  assert.equal(decodeExperiment(bounded).fileSchema, 19);
  invalid(`${bounded} `, /1048576 UTF-8 bytes/);
  assert.throws(
    () =>
      encodeExperiment(
        {
          ...old,
          tensorExpert: {
            ...tensorExpert,
            records: [{ ...record, name: "分".repeat(Math.ceil(projectLimit / 3)) }],
          },
        },
        false,
      ),
    /[0-9]+ \/ 1048576 UTF-8 B \([0-9]+ B over\).*2 tensor-expert setups and 1 tensor-expert records/,
  );
});

test("a maximum-grid comparison fits the archive and preserves exact long clocks", async () => {
  const source = tensorExpertExample("TE12-grid");
  const record = createTensorExpertRecord("grid", "maximum grid", "A", compareTensorExpert(source));
  assert.equal(source.expert.settings.overrides.length, 256);
  const text = encodeExperiment(
    {
      ...decodeExperiment(load(single)),
      tensorExpert: { version: 1, setups: [{ scene: "A", source }], records: [record] },
    },
    false,
  );
  assert(Buffer.byteLength(text) < projectLimit);
  validateExperiment(text);
  assert.deepEqual(decodeExperiment(text).tensorExpert?.records, [record]);
  const long = createTensorExpertRecord(
    "long",
    "long clocks",
    "A",
    compareTensorExpert(tensorExpertExample("TE12")),
  );
  assert.deepEqual(
    [long.expected[2].end, long.expected[2].tpBytes, long.expected[2].epBytes],
    ["84828323840", "64424509440", "68719476736"],
  );
  assert.equal((await verifyTensorExpertRecordAsync(record)).difference, null);
});

test("a v19 envelope preserves single-card and sharded sweep eligibility", () => {
  const legacy = decodeExperiment(load("examples/phase3-resource-reference.llmlab"));
  const legacyPlan = load("examples/phase4-b-context.llmplan");
  const reopen = (project: typeof legacy) =>
    decodeExperiment(encodeExperiment({ ...project, tensorExpert: archive }, false));
  const legacyV19 = reopen(legacy);
  assert.equal(legacyV19.fileSchema, 19);
  assert.deepEqual(bindSweep(legacyV19, legacyPlan, 0).plan, bindSweep(legacy, legacyPlan, 0).plan);
  const sharded = decodeExperiment(load(wm11));
  const shardedV19 = reopen(sharded);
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
  assert.throws(() => bindSweep(shardedV19, legacyPlan, 0), /批量实验不适用/);
  assert.deepEqual(
    bindMultiGpuSweep(shardedV19, multiGpuPlan, 0).plan,
    bindMultiGpuSweep(sharded, multiGpuPlan, 0).plan,
  );
});
