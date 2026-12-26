import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeExperiment, encodeExperiment, experimentEnvelope } from "../src/experiment.ts";
import { compareBalance, locateBalance } from "../src/expert-balance.ts";
import { balanceExample } from "../src/expert-balance-examples.ts";
import {
  captureBalanceSetup,
  createBalanceRecord,
  previewBalanceRecord,
  readBalanceRecord,
  verifyBalanceRecord,
} from "../src/expert-balance-record.ts";
import { verifyExpertRecord } from "../src/expert-record.ts";

const oldFile = () =>
  decodeExperiment(readFileSync("examples/phase35-reference/EP11.llmlab", "utf8"));

test("LB11 independent v16 archive, two records and v15 downgrade", () => {
  const old = oldFile();
  const first = balanceExample("LB02");
  const second = balanceExample("LB03");
  const a = createBalanceRecord("LB02", "reference", "A", compareBalance(first.source));
  const b = createBalanceRecord("LB03", "replica experiment", "A", compareBalance(second.source));
  const setup = captureBalanceSetup("A", first.nodes, first.source);
  const project = { ...old, balance: { version: 1 as const, setups: [setup], records: [a, b] } };
  assert.equal(experimentEnvelope(project), 16);
  const file = encodeExperiment(project, false);
  const reopened = decodeExperiment(file);
  assert.equal(reopened.fileSchema, 16);
  assert.equal(reopened.preBalanceSchemaVersion, 15);
  assert.equal(reopened.preExpertSchemaVersion, 14);
  assert.deepEqual(reopened.expert, old.expert);
  assert.deepEqual(reopened.balance, project.balance);
  for (const record of reopened.balance?.records ?? [])
    assert.equal(verifyBalanceRecord(record).status, "consistent");
  for (const record of reopened.expert?.records ?? [])
    assert.equal(verifyExpertRecord(record).status, "consistent");
  assert.equal(
    decodeExperiment(encodeExperiment({ ...reopened, balance: undefined }, false)).fileSchema,
    15,
  );
  const duplicate = JSON.parse(file);
  duplicate.balance.records.push(duplicate.balance.records[0]);
  assert.throws(() => decodeExperiment(JSON.stringify(duplicate)));
  duplicate.balance.records.pop();
  duplicate.preBalanceSchemaVersion = 16;
  assert.throws(() => decodeExperiment(JSON.stringify(duplicate)));
  for (const link of first.source.source.settings.links) link.bandwidth = 2048;
  const loaded = previewBalanceRecord(first.nodes, first.source, a);
  assert.deepEqual(
    compareBalance(loaded).runs.map((r) => r.result.end),
    [2048, 576, 1152, 1152],
  );
  assert.deepEqual(
    a.expected.map((r) => r.metrics.end),
    [1536, 576, 896, 896],
  );
});

test("legal historical observation difference is detected by independent replay; impossible owner is rejected", () => {
  const { source } = balanceExample("LB02");
  const comparison = compareBalance(source);
  const at = locateBalance(comparison, "manual-balanced", "A", 1, 2, "compute");
  assert(at !== null);
  const normal = createBalanceRecord("test", "test", "A", comparison, {
    column: "manual-balanced",
    step: at,
  });
  const diff = structuredClone(normal);
  diff.expected[2].metrics.observations.skew = diff.expected[2].metrics.observations.selected;
  assert.doesNotThrow(() => readBalanceRecord(diff, false));
  assert.equal(verifyBalanceRecord(diff).status, "different");
  const invalid = structuredClone(normal);
  const tickets = invalid.expected[2].metrics.observations.layer?.tickets;
  assert(tickets?.length);
  tickets[0].owner = 1;
  assert.throws(() => readBalanceRecord(invalid, false));
  const bad = structuredClone(normal);
  bad.expected[2].shares[0].assigned++;
  assert.throws(() => readBalanceRecord(bad, false));
});
