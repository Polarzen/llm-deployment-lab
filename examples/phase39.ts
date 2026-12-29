import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { verifyBalanceRecord } from "../src/expert-balance-record.ts";
import { verifyMigrationRecord } from "../src/expert-migration-record.ts";
import { verifyRebalanceRecord } from "../src/expert-rebalance-record.ts";
import { verifyExpertRecord } from "../src/expert-record.ts";
import {
  type TEExample,
  tensorExpertExample,
  tensorExpertExamples,
} from "../src/tensor-expert-examples.ts";
import {
  createTensorExpertRecord,
  verifyTensorExpertRecordAsync,
} from "../src/tensor-expert-record.ts";
import { compareTensorExpert } from "../src/tensor-expert-scheduling.ts";
import type { TEComparison, TERun } from "../src/tensor-expert-types.ts";
import { routingFixture } from "./phase30.ts";

const referenceDirectory = "examples/phase39-reference";
const legacyPath = "examples/phase38-reference/WM11.llmlab";
const digest = (file: Buffer) => createHash("sha256").update(file).digest("hex");
const handClocks: Partial<Record<TEExample, Readonly<Record<number, number>>>> = {
  TE01: { 1: 27, 2: 31, 4: 33 },
  TE02: { 1: 23, 2: 19, 4: 21 },
  TE03: { 2: 39 },
  "TE03-same": { 2: 54 },
  TE04: { 2: 29, 4: 57 },
  "TE04-manual": { 2: 27 },
  "TE05-fit": { 2: 31 },
  "TE05-vllm-fit": { 2: 31 },
  "TE05-no-replica": { 1: 27, 2: 31, 4: 33 },
  TE06: { 2: 70 },
  "TE06-wide": { 2: 85 },
  "TE06-arrival": { 2: 70 },
  TE07: { 2: 136 },
  "TE07-equal": { 2: 136 },
  TE08: { 1: 288 },
  "TE08-ep02-round-robin": { 1: 384 },
  "TE08-ep02-manual": { 1: 608 },
  "TE08-ep03": { 1: 1536 },
  "TE08-ep03-round-robin": { 1: 896 },
  TE10: { 1: 27, 4: 33 },
  "TE10-slow": { 1: 27, 2: 37, 4: 42 },
  "TE10-empty": { 2: 27 },
  TE11: { 1: 27, 2: 31, 4: 33 },
  "TE11-slow": { 2: 27 },
  "TE11-slow-restored": { 2: 35 },
  TE12: { 4: 84_828_323_840 },
};

const handFaultBytes: Partial<Record<TEExample, number>> = {
  "TE09-at0": 0,
  "TE09-at5": 0,
  "TE09-at6": 16,
  TE09: 56,
  "TE09-at14": 64,
  "TE09-at22": 96,
  "TE09-at29": 152,
  "TE09-at30": 160,
};

function atDegree(comparison: TEComparison, degree: number): TERun {
  const run = comparison.runs.find(({ plan }) => plan.degree === degree);
  assert(run, `Missing TP ${degree} column`);
  return run;
}

function checkExpected(id: TEExample, comparison: TEComparison) {
  for (const [degree, end] of Object.entries(handClocks[id] ?? {})) {
    assert.equal(atDegree(comparison, Number(degree)).lastDelivery, end, `${id} TP ${degree}`);
  }
  const two = atDegree(comparison, 2);
  const faultBytes = handFaultBytes[id];
  if (faultBytes !== undefined) {
    assert.equal(two.sent, faultBytes, id);
    assert.equal(two.lastDelivery, null, id);
  }
  if (id === "TE01" || id === "TE02") {
    assert.deepEqual(
      comparison.runs.map(({ tpBytes }) => tpBytes),
      [0, 96, 288],
      id,
    );
    assert.deepEqual(
      comparison.runs.map(({ epBytes }) => epBytes),
      [32, 64, 0],
      id,
    );
    assert.deepEqual(
      comparison.runs.map(({ plan }) => plan.cards[0].weight),
      [896, 704, 608],
      id,
    );
    assert.deepEqual(
      comparison.runs.map(({ ranks }) => ranks[0].peak),
      [1072, 880, 752],
      id,
    );
  }
  if (id === "TE03" || id === "TE03-same") {
    assert.deepEqual([two.tpBytes, two.epBytes], [192, 128], id);
  }
  if (id === "TE04") {
    assert.equal(two.epBytes, 64, id);
    assert(
      two.directions
        .filter(({ phase }) => phase === "dispatch" || phase === "combine")
        .every(({ remote }) => !remote),
      id,
    );
  }
  if (id === "TE04-manual") assert.equal(two.epBytes, 0, id);
  if (id === "TE05" || id === "TE05-vllm-minus") {
    assert.equal(two.plan.cards[1].resident, 800, id);
    assert.equal(two.rows[0].status, "rejected", id);
    assert.match(two.rows[0].reason ?? "", /1 B/, id);
  }
  if (id === "TE05-resident-minus") assert.match(two.plan.blockers[0], /1 B resident/, id);
  if (id === "TE05-resident-fit") {
    assert.deepEqual(two.plan.blockers, [], id);
    assert.match(two.rows[0].reason ?? "", /80 B/, id);
  }
  if (id === "TE05-no-replica") {
    assert.deepEqual(
      comparison.runs.map(({ plan }) => plan.cards[0].weight),
      [896, 640, 512],
      id,
    );
  }
  if (id === "TE06") {
    assert.equal(two.ranks[1].peak, 880, id);
    assert.deepEqual(
      two.rows.map(({ id, start, end }) => [id, start, end]),
      [
        ["A", 0, 31],
        ["B", 31, 70],
        ["C", 31, 70],
      ],
    );
  }
  if (id === "TE06-context") {
    assert.equal(two.rows[1].reason, "context", id);
    assert.equal(two.rows[2].start, 0, id);
  }
  if (id === "TE07" || id === "TE07-equal") {
    assert.deepEqual(two.rows[0].outputs, [70, 136], id);
    assert.deepEqual([two.tpBytes, two.epBytes], [448, 192], id);
  }
  if (id.startsWith("TE08")) {
    assert.equal(atDegree(comparison, 1).tpBytes, 0, id);
    assert.equal(two.epBytes, 0, id);
  }
  if (id.startsWith("TE08-ep03")) {
    assert.equal(atDegree(comparison, 1).remote, 2_097_152, id);
  }
  if (id === "TE09-at22") {
    assert.equal(
      two.directions
        .filter(({ phase }) => phase === "expert-ring")
        .reduce((total, direction) => total + direction.sent, 0),
      32,
      id,
    );
    assert(
      two.directions.every(({ phase }) => phase !== "combine"),
      id,
    );
  }
  if (id === "TE09-at31" || id === "TE09-at32") {
    assert.deepEqual(two.rows[0].outputs, [31], id);
    assert.equal(two.rows[0].status, id === "TE09-at31" ? "delivered" : "failed", id);
  }
  if (id === "TE09-at32") assert.equal(two.duration, null, id);
  if (id === "TE09-queue") {
    assert.deepEqual(
      two.rows.map(({ start, end, reason }) => [start, end, reason]),
      [
        [0, 29, "expert-offline"],
        [null, 29, "expert-offline"],
        [null, 29, "expert-offline"],
        [null, 30, "expert-offline"],
      ],
      id,
    );
  }
  if (id === "TE10" || id === "TE10-override") assert.match(two.plan.blockers[0], /ring/, id);
  if (id === "TE10-return") {
    assert.match(atDegree(comparison, 1).plan.blockers[0], /combine/, id);
    assert.match(two.plan.blockers[0], /combine/, id);
    assert.match(atDegree(comparison, 4).plan.blockers[0], /shared-ring/, id);
  }
  if (id === "TE12") {
    const four = atDegree(comparison, 4);
    assert.deepEqual(
      [four.tpBytes, four.epBytes, four.choices],
      [64_424_509_440, 68_719_476_736, 65_536],
    );
  }
}

function checkLegacySource(id: "EP02" | "EP03", replacement: TEExample) {
  const old = decodeExperiment(readFileSync(`examples/phase35-reference/${id}.llmlab`, "utf8"));
  assert.deepEqual(tensorExpertExample(replacement).expert, old.expert?.setups[0]?.source, id);
}

function checkLegacyRecords(project: Experiment) {
  assert(project.migration?.records.length && project.rebalance?.records.length);
  assert(project.balance?.records.length && project.expert?.records.length);
  for (const record of project.migration.records)
    assert.equal(verifyMigrationRecord(record).status, "consistent", record.id);
  for (const record of project.rebalance.records)
    assert.equal(verifyRebalanceRecord(record).status, "consistent", record.id);
  for (const record of project.balance.records)
    assert.equal(verifyBalanceRecord(record).status, "consistent", record.id);
  for (const record of project.expert.records)
    assert.equal(verifyExpertRecord(record).status, "consistent", record.id);
}

async function generate(reference: boolean) {
  const directory = reference ? referenceDirectory : "dist/phase39";
  const legacyFile = readFileSync(legacyPath);
  const legacy = decodeExperiment(legacyFile.toString("utf8"));
  const base = routingFixture().project;
  const summary = [];
  checkLegacySource("EP02", "TE08");
  checkLegacySource("EP03", "TE08-ep03");
  assert.equal(legacy.fileSchema, 18);
  mkdirSync(directory, { recursive: true });
  for (const id of tensorExpertExamples) {
    const source = tensorExpertExample(id);
    const comparison = compareTensorExpert(source);
    checkExpected(id, comparison);
    const title = `TP+EP ${id}`;
    const fromLegacy = id.startsWith("TE11");
    const records = fromLegacy
      ? (["TE01", "TE02"] as const).map((baseline) =>
          createTensorExpertRecord(
            baseline,
            `TP+EP ${baseline}`,
            "A",
            compareTensorExpert(tensorExpertExample(baseline)),
          ),
        )
      : [createTensorExpertRecord(id, title, "A", comparison)];
    const project: Experiment = {
      ...(fromLegacy ? legacy : { ...base, projectId: `phase39-${id.toLowerCase()}`, name: title }),
      tensorExpert: { version: 1, setups: [{ scene: "A", source }], records },
    };
    const file = Buffer.from(encodeExperiment(project, false));
    const name = `${id}.llmlab`;
    if (!reference) assert.deepEqual(file, readFileSync(join(referenceDirectory, name)), name);
    const path = join(directory, name);
    writeFileSync(path, file);
    const reopened = decodeExperiment(readFileSync(path, "utf8"));
    assert.equal(reopened.fileSchema, 19, id);
    assert.deepEqual(reopened.tensorExpert, project.tensorExpert, id);
    for (const record of reopened.tensorExpert?.records ?? []) {
      const { difference } = await verifyTensorExpertRecordAsync(record);
      assert.equal(difference, null, `${id}: frozen comparison ${record.id}`);
    }
    assert.deepEqual(Buffer.from(encodeExperiment(reopened, false)), file, id);
    if (fromLegacy) {
      assert.deepEqual(
        Buffer.from(encodeExperiment({ ...reopened, tensorExpert: undefined }, false)),
        legacyFile,
        id,
      );
    }
    if (id === "TE11") checkLegacyRecords(reopened);
    summary.push({
      id,
      name,
      bytes: file.length,
      sha256: digest(file),
      columns: comparison.runs.map(({ plan, end, lastDelivery, tpBytes, epBytes }) => ({
        degree: plan.degree,
        end,
        lastDelivery,
        tpBytes,
        epBytes,
        ...(plan.blockers.length ? { blockers: plan.blockers.join("\n") } : {}),
      })),
    });
    console.log(
      id,
      comparison.runs.map(({ lastDelivery }) => lastDelivery),
      `${file.length} B`,
    );
  }
  const manifest = JSON.stringify({ legacySha256: digest(legacyFile), summary }, null, 2).concat(
    "\n",
  );
  if (!reference)
    assert.equal(manifest, readFileSync(join(referenceDirectory, "summary.json"), "utf8"));
  writeFileSync(join(directory, "summary.json"), manifest);
}

await generate(process.argv.includes("--reference"));
