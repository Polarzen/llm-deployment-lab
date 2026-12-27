import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { compareBalance, observeBalance } from "../src/expert-balance.ts";
import { balanceExample, balanceExamples } from "../src/expert-balance-examples.ts";
import {
  captureBalanceSetup,
  createBalanceRecord,
  verifyBalanceRecord,
} from "../src/expert-balance-record.ts";
import { routingFixture } from "./phase30.ts";

const reference = process.argv.includes("--reference");
const directory = reference ? "examples/phase36-reference" : "dist/phase36";
const oldText = readFileSync("examples/phase35-reference/EP11.llmlab", "utf8");
const old = decodeExperiment(oldText);
const digest = createHash("sha256").update(oldText).digest("hex");
const base = routingFixture().project;
const manualLocal: Record<string, number | null> = {
  LB01: 576,
  LB02: 576,
  LB03: 1152,
  LB05: 1536,
  LB06: 864,
  LB07: 288,
  LB08: 20,
  LB09: 1248,
  LB10: 7,
  LB11: 576,
  LB12: 12885364736,
  "LB12-fast": 3608576,
  "LB09-table": 1152,
  "LB10-table": 7,
};
const summaries = [];
mkdirSync(directory, { recursive: true });
for (const kind of balanceExamples) {
  const sample = balanceExample(kind);
  const started = performance.now();
  const result = compareBalance(sample.source);
  const durationMs = performance.now() - started;
  if (Object.hasOwn(manualLocal, kind))
    assert.equal(result.runs[1].result.end, manualLocal[kind], kind);
  const records = [createBalanceRecord(kind, "复制与均衡 · " + kind, "A", result)];
  if (kind === "LB11") {
    const second = compareBalance(balanceExample("LB03").source);
    records.push(createBalanceRecord("LB03", "同机不一定更快", "A", second));
  }
  const setup = captureBalanceSetup("A", sample.nodes, sample.source);
  const project = {
    ...(kind === "LB11" ? old : base),
    name: "复制与均衡 · " + kind,
    balance: { version: 1 as const, setups: [setup], records },
  };
  const file = encodeExperiment(project, false);
  const reopened = decodeExperiment(file);
  assert.equal(reopened.fileSchema, 16);
  assert.deepEqual(reopened.balance, project.balance);
  const replayStarted = performance.now();
  for (const record of reopened.balance?.records ?? [])
    assert.equal(verifyBalanceRecord(record).status, "consistent", record.id);
  const replayMs = performance.now() - replayStarted;
  if (kind === "LB11") {
    assert.equal(reopened.preBalanceSchemaVersion, 15);
    assert.deepEqual(reopened.expert, old.expert);
    assert.equal(
      decodeExperiment(encodeExperiment({ ...reopened, balance: undefined }, false)).fileSchema,
      15,
    );
  }
  if (kind === "LB12-grid") {
    assert.equal(result.runs[0].result.choices, 65536);
    assert.equal(result.runs[0].result.messages, 131072);
    assert.equal(result.runs[0].result.sent, 1073741824);
    assert.equal(result.runs[0].result.end, 79872);
    for (const run of result.runs) assert.equal(run.result.choices, 65536);
  }
  writeFileSync(directory + "/" + kind + ".llmlab", file);
  const point =
    result.runs[0].result.end === null
      ? null
      : observeBalance(result, "primary", result.runs[0].result.landmarks.layer ?? 0);
  const summary = {
    kind,
    bytes: Buffer.byteLength(file),
    durationMs,
    replayMs,
    ends: result.runs.map((r) => r.result.end),
    sent: result.runs.map((r) => r.result.sent),
    messages: result.runs.map((r) => r.result.messages),
    automatic: result.automatic,
    point,
  };
  summaries.push(summary);
  if (!reference) writeFileSync(directory + "/" + kind + ".json", JSON.stringify(summary, null, 2));
  console.log(kind, summary.ends, summary.bytes + " B");
}
assert.equal(
  createHash("sha256")
    .update(readFileSync("examples/phase35-reference/EP11.llmlab", "utf8"))
    .digest("hex"),
  digest,
);
if (!reference)
  writeFileSync(
    directory + "/summary.json",
    JSON.stringify({ node: process.version, originalEP11: digest, summaries }, null, 2),
  );
