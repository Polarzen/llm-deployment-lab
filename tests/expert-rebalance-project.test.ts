import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  compareReports,
  readReviewReport,
  reviewSummaryText,
  validateExperiment,
} from "../desktop/experiment-validation.ts";
import { architectureRules } from "../src/architecture-evidence.ts";
import {
  decodeExperiment,
  type Experiment,
  encodeExperiment,
  experimentEnvelope,
} from "../src/experiment.ts";
import { verifyBalanceRecord } from "../src/expert-balance-record.ts";
import { compareRebalance } from "../src/expert-rebalance.ts";
import { rebalanceExample } from "../src/expert-rebalance-examples.ts";
import {
  captureRebalanceSetup,
  createRebalanceRecord,
  type RebalanceArchive,
  verifyRebalanceRecord,
} from "../src/expert-rebalance-record.ts";
import { verifyExpertRecord } from "../src/expert-record.ts";
import { multiGpuReportJson } from "../src/multi-gpu-sweep-report.ts";
import { bindMultiGpuSweep } from "../src/multi-gpu-sweep-run.ts";
import { projectLimit } from "../src/project-file.ts";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { planRules } from "../src/sweep-plan.ts";
import { sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";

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
  "examples/phase35-reference/EP11.llmlab",
  "examples/phase36-reference/LB11.llmlab",
];
const load = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const reopen = (project: Experiment) => decodeExperiment(encodeExperiment(project, false));

function archive(): RebalanceArchive {
  const { nodes, source } = rebalanceExample("RB01");
  return { version: 1, setups: [captureRebalanceSetup("A", nodes, source)], records: [] };
}

test("v17 wraps the current writer output of actual v1–v16 projects", () => {
  const rebalance = archive();
  for (const [i, file] of legacy.entries()) {
    const bytes = load(file);
    assert.equal(JSON.parse(bytes).schemaVersion, i + 1, file);
    validateExperiment(bytes);
    const old = decodeExperiment(bytes);
    const base = encodeExperiment(old, false);
    assert.equal(
      encodeExperiment({ ...old, rebalance: { ...rebalance, setups: [] } }, false),
      base,
    );
    const project = reopen({ ...old, rebalance });
    assert.equal(experimentEnvelope(project, false), 17, file);
    assert.equal(project.preRebalanceSchemaVersion, JSON.parse(base).schemaVersion, file);
    assert.equal(project.fileBaseSchema, decodeExperiment(base).fileBaseSchema, file);
    assert.deepEqual(project.rebalance, rebalance, file);
    assert.equal(encodeExperiment({ ...project, rebalance: undefined }, false), base, file);
  }
});

test("RB11 independently preserves and replays v17, LB and EP histories through nested downgrades", () => {
  const file = legacy[15];
  const previousBytes = load(file);
  const base = decodeExperiment(previousBytes);
  const setup = archive();
  const records = (["RB01", "RB04"] as const).map((id) =>
    createRebalanceRecord(id, id, "A", compareRebalance(rebalanceExample(id).source)),
  );
  const saved = reopen({ ...base, rebalance: { ...setup, records } });
  assert.equal(saved.fileSchema, 17);
  assert.equal(saved.preRebalanceSchemaVersion, 16);
  assert.equal(saved.preBalanceSchemaVersion, 15);
  assert.deepEqual(saved.balance, base.balance);
  assert.deepEqual(saved.expert, base.expert);
  assert.equal(
    encodeExperiment({ ...saved, rebalance: undefined }, false),
    encodeExperiment(base, false),
  );

  const historyOnly = reopen({ ...saved, rebalance: { ...setup, setups: [], records } });
  assert.deepEqual(historyOnly.rebalance?.records, records);
  assert.deepEqual(
    historyOnly.rebalance?.records.map((record) => verifyRebalanceRecord(record).status),
    ["consistent", "consistent"],
  );
  const balanceRecord = historyOnly.balance?.records[0];
  const expertRecord = historyOnly.expert?.records[0];
  assert.ok(balanceRecord && expertRecord);
  assert.equal(verifyBalanceRecord(balanceRecord).status, "consistent");
  assert.equal(verifyExpertRecord(expertRecord).status, "consistent");
  assert.throws(() =>
    encodeExperiment(
      {
        ...saved,
        rebalance: {
          ...setup,
          records: [
            ...records,
            createRebalanceRecord(
              "third",
              "third",
              "A",
              compareRebalance(rebalanceExample("RB01").source),
            ),
          ],
        },
      },
      false,
    ),
  );
  assert.deepEqual(saved.rebalance?.records, records);
  assert.equal(load(file), previousBytes);

  const nested = [
    "balance",
    "expert",
    "hybrid",
    "tensor",
    "pipeline",
    "cluster",
    "routingRecords",
    "schedulingRecords",
  ] as const;
  let next = historyOnly;
  for (const [index, property] of nested.entries()) {
    next = reopen({ ...next, [property]: undefined });
    const version = 15 - index;
    assert.equal(next.fileSchema, 17);
    assert.equal(next.preRebalanceSchemaVersion, version);
    assert.equal(reopen({ ...next, rebalance: undefined }).fileSchema, version);
  }
  const withExpert = reopen({ ...next, expert: saved.expert });
  assert.equal(withExpert.preRebalanceSchemaVersion, 15);
  assert.equal(withExpert.preExpertSchemaVersion, 8);
  const withBalance = reopen({ ...withExpert, balance: saved.balance });
  assert.equal(withBalance.preRebalanceSchemaVersion, 16);
  assert.equal(withBalance.preBalanceSchemaVersion, 15);
  assert.deepEqual(withBalance.rebalance, historyOnly.rebalance);
});

test("v17 rejects wrong layers, hidden fields, invalid scene links and oversized documents", () => {
  const single = decodeExperiment(load("examples/phase2-migration/single-v2.llmlab"));
  const ab = decodeExperiment(load(legacy[1]));
  const { nodes, source } = rebalanceExample("RB01");
  const a = captureRebalanceSetup("A", nodes, source);
  const b = captureRebalanceSetup("B", nodes, source);
  const record = createRebalanceRecord("rb01", "批次重平衡", "B", compareRebalance(source));
  const rebalance: RebalanceArchive = { version: 1, setups: [a, b], records: [record] };
  const text = encodeExperiment({ ...ab, rebalance }, false);
  const raw = JSON.parse(text);
  assert.deepEqual(decodeExperiment(text).rebalance, rebalance);
  validateExperiment(text);
  const assertInvalid = (content: string, message?: RegExp) => {
    assert.throws(() => decodeExperiment(content), message ?? Error);
    assert.throws(() => validateExperiment(content), message ?? Error);
  };

  for (const preRebalanceSchemaVersion of [1, 17, 2.5, null, "2", 16, undefined])
    assertInvalid(JSON.stringify({ ...raw, preRebalanceSchemaVersion }));
  for (const archive of [
    undefined,
    { ...rebalance, version: 2 },
    { ...rebalance, setups: [a, a] },
    { ...rebalance, setups: [], records: [] },
    { ...rebalance, slots: [] },
  ])
    assertInvalid(JSON.stringify({ ...raw, rebalance: archive }));
  assertInvalid(JSON.stringify({ ...raw, schemaVersion: raw.preRebalanceSchemaVersion }));
  assertInvalid(JSON.stringify({ ...raw, preBalanceSchemaVersion: 15 }));
  const otherRules = structuredClone(raw);
  otherRules.rebalance.setups[0] = JSON.parse(
    JSON.stringify(a).replace("expert-rebalance-v1", "expert-rebalance-v0"),
  );
  assertInvalid(JSON.stringify(otherRules));

  const { b: _removed, ...withoutB } = raw;
  withoutB.active = "A";
  assertInvalid(JSON.stringify(withoutB), /invalid scene/);
  assertInvalid(
    JSON.stringify({ ...withoutB, rebalance: { version: 1, setups: [], records: [record] } }),
    /invalid scene/,
  );
  assert.throws(() => encodeExperiment({ ...single, rebalance }, false));
  assert.equal(single.b, undefined);
  assert.equal(single.rebalance, undefined);

  assertInvalid(
    text.replace('{"schemaVersion":17', '{"schemaVersion":17,"schemaVersion":17'),
    /Duplicate/,
  );
  assertInvalid(text.replace('"rebalance":{', '"rebalance":{"__proto__":{},'));
  assertInvalid(
    JSON.stringify({ ...raw, hidden: [JSON.parse(`${"[".repeat(20)}0${"]".repeat(20)}`)] }),
    /nesting/,
  );
  assertInvalid(text.replace("批次重平衡", "\uD800"), /UTF-8/);
  const exact = text + " ".repeat(projectLimit - Buffer.byteLength(text));
  assert.equal(decodeExperiment(exact).fileSchema, 17);
  validateExperiment(exact);
  assertInvalid(`${exact} `, /UTF-8/);

  const oversized = { ...rebalance, records: [{ ...record, name: "批".repeat(projectLimit / 3) }] };
  assert.throws(
    () => encodeExperiment({ ...ab, rebalance: oversized }, false),
    /[0-9]+ \/ 1048576 UTF-8 B \([0-9]+ B over\).*2 rebalance setups and 1 rebalance records/,
  );
  assert.equal(ab.rebalance, undefined);
});

test("main-process validation rejects paired reverse lanes and a resident-only RB01 peak", () => {
  const base = decodeExperiment(load("examples/phase2-migration/single-v2.llmlab"));
  const { source } = rebalanceExample("RB01");
  const record = createRebalanceRecord(
    "RB01",
    "physical observations",
    "A",
    compareRebalance(source),
  );
  const text = encodeExperiment(
    { ...base, rebalance: { version: 1, setups: [], records: [record] } },
    false,
  );
  assert.doesNotThrow(() => validateExperiment(text));

  const reversed = JSON.parse(text);
  const { directions } = reversed.rebalance.records[0].expected[0].batches[2].actual;
  directions[0][0] = 0;
  directions[1][0] = 3;
  assert.throws(
    () => validateExperiment(JSON.stringify(reversed)),
    /direction.*physical assignments/,
  );

  const undervalued = JSON.parse(text);
  const { ranks } = undervalued.rebalance.records[0].expected[0].batches[0].actual;
  ranks[0][0] = 4_800_065_536;
  ranks[0][3] = 0;
  assert.throws(() => validateExperiment(JSON.stringify(undervalued)), /peak.*admitted KV/);
});

test("sweep bindings, v5 reports and v3 summaries are independent of the v17 archive", async () => {
  const legacySingle = decodeExperiment(load(legacy[2]));
  const rebalance = archive();
  const single = reopen({ ...legacySingle, rebalance });
  const legacyPlan = load("examples/phase4-a-context.llmplan");
  const legacyReport = async (input: Experiment) => {
    const bound = bindSweep(input, legacyPlan, 1);
    return sweepReportJson(await bound.run({ yieldPoint: () => Promise.resolve() }));
  };
  assert.equal(await legacyReport(single), await legacyReport(legacySingle));

  const base = decodeExperiment(load(legacy[15]));
  const wrapped = reopen({ ...base, rebalance });
  const snapshot = base.a.workspace.snapshot;
  const deployment = snapshot.deployment;
  assert.ok(deployment?.gpuPlacement);
  const { gpuPlacement, gpuLayers, context, parallel } = deployment;
  const plan = JSON.stringify({
    kind: "llmlab-sweep",
    version: 5,
    projectSchema: 8,
    scene: "A",
    ...planRules(snapshot),
    architectureRules,
    sharedPrefixRule,
    sharedPrefixTokens: deployment.sharedPrefixTokens ?? 0,
    placementRule: gpuPlacement.rule,
    deviceIds: gpuPlacement.shards.map((shard) => shard.deviceId),
    gpuLayers,
    grid: {
      contexts: [context],
      parallels: [parallel],
      layerSplits: [gpuPlacement.shards.map((shard) => shard.layers)],
    },
    workload: null,
    budget: { maxPoints: 1 },
  });
  for (const input of [base, wrapped]) {
    assert.equal(input.fileBaseSchema, 8);
    assert.throws(() => bindSweep(input, legacyPlan, 1), /单卡工程/);
  }
  const report = async (input: Experiment) => {
    const bound = bindMultiGpuSweep(input, plan, 1);
    const result = await bound.run({ yieldPoint: () => Promise.resolve() });
    assert.equal(result.status, "complete");
    return multiGpuReportJson(result, bound.fixed);
  };
  const before = await report(base);
  const after = await report(wrapped);
  assert.equal(after, before);
  const oldReport = readReviewReport(before);
  const newReport = readReviewReport(after);
  assert.equal(newReport.version, 5);
  const summary = reviewSummaryText(compareReports(oldReport, newReport), "json");
  assert.equal(JSON.parse(summary).version, 3);
  assert.equal(summary, reviewSummaryText(compareReports(oldReport, oldReport), "json"));
});
