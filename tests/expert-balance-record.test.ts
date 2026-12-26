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
import { expertExample } from "../src/expert-examples.ts";
import { verifyExpertRecord } from "../src/expert-record.ts";
import { initialBalance } from "../src/expert-replication.ts";
import { captureExpert } from "../src/expert-source.ts";
import { routingSettings } from "../src/instance-routing-source.ts";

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

test("v16 size, duplicate keys, depth and exact two-message busy lower bound", () => {
  const old = oldFile();
  const { nodes, source } = balanceExample("LB02");
  const record = createBalanceRecord("LB02", "bytes", "A", compareBalance(source));
  const file = encodeExperiment(
    {
      ...old,
      balance: { version: 1, setups: [captureBalanceSetup("A", nodes, source)], records: [record] },
    },
    false,
  );
  const pad = " ".repeat(1048576 - Buffer.byteLength(file));
  assert.equal(decodeExperiment(file + pad).fileSchema, 16);
  assert.throws(() => decodeExperiment(file + pad + " "));
  assert.throws(() =>
    decodeExperiment(file.replace('"schemaVersion":16', '"schemaVersion":16,"schemaVersion":16')),
  );
  const bad = JSON.parse(file);
  bad.balance.records[0].expected[1].firstMultiple.decision.candidates[0].projected++;
  assert.throws(() => decodeExperiment(JSON.stringify(bad)));
  assert.throws(() =>
    decodeExperiment(file.replace('"balance":', '"__proto__":{"dangerous":true},"balance":')),
  );
  let nested: unknown = 0;
  for (let i = 0; i < 21; i++) nested = [nested];
  assert.throws(() => decodeExperiment(JSON.stringify({ ...JSON.parse(file), extra: nested })));

  // Two distinct rank pairs share N0→N1; each packet is 8192 B and costs 1+ceil(8192/6000)=3.
  const fixture = expertExample("EP06");
  const def = {
    id: "balance-two-packets",
    architecture: "gqa" as const,
    parameters: 4000000000,
    layers: 1,
    hidden: 4096,
    heads: 32,
    kvHeads: 8,
    headDim: 128,
    maxContext: 8192,
    moe: { expertLayers: 1, routedExperts: 8, activeExperts: 2, parametersPerExpert: 12500000 },
  };
  for (const node of fixture.nodes) {
    const result = node.workspace.dispatch({
      id: "register-balance",
      source: "INTERNAL",
      type: "REGISTER_MODEL",
      metadata: def,
    });
    assert(result.ok);
    const instance = node.instances[0];
    instance.model = def.id;
    instance.context = 8192;
    instance.shards = [{ deviceId: "gpu-0", layers: 1 }];
    const configured = node.workspace.dispatch({
      id: "configure-balance",
      source: "INTERNAL",
      type: "CONFIGURE_DEPLOYMENT",
      settings: routingSettings(instance, def),
    });
    assert(configured.ok);
  }
  const settings = fixture.source.settings;
  settings.modelId = def.id;
  settings.context = 8192;
  settings.layers = [1];
  settings.requests = settings.requests.slice(0, 1);
  for (const link of settings.links) if (link.from !== link.to) link.bandwidth = 6000;
  const input = initialBalance(captureExpert(fixture.nodes, settings));
  const exact = createBalanceRecord("two", "two packets", "A", compareBalance(input));
  const entry = exact.expected[0].metrics.directions.find(
    (d) => d.phase === "dispatch" && d.remote,
  );
  assert(entry);
  assert.deepEqual([entry.messages, entry.sent, entry.busy], [2, 16384, 6]);
  entry.busy = 5;
  assert.throws(() => readBalanceRecord(exact, false));
});

test("partial fault record rejects impossible per-logical-expert delivered counts even when totals cancel", () => {
  const { source } = balanceExample("LB02");
  source.source.settings.requests[0].outputTokens = 2;
  source.source.settings.offline = [{ node: "N1", gpu: null, step: 584 }];
  const record = createBalanceRecord("fault", "fault", "A", compareBalance(source));
  const column = record.expected[1];
  const a = column.shares.find((s) => s.rank === 0 && s.expert === 0);
  const b = column.shares.find((s) => s.rank === 0 && s.expert === 1);
  assert(a && b && a.delivered > 0 && b.computed > b.delivered);
  a.delivered--;
  b.delivered++;
  assert.throws(() => readBalanceRecord(record, false), /logical expert delivery/);
});
