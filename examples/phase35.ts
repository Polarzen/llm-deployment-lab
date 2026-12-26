import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { expertExample, expertExamples } from "../src/expert-examples.ts";
import {
  captureExpertSetup,
  createExpertRecord,
  verifyExpertRecord,
} from "../src/expert-record.ts";
import { compareExpert, observeExpert } from "../src/expert-scheduling.ts";
import type { ExpertColumn } from "../src/expert-types.ts";
import { routingFixture } from "./phase30.ts";

const reference = process.argv.includes("--reference");
const full = process.argv.includes("--full");
const directory = reference ? "examples/phase35-reference" : "dist/phase35";
const base = routingFixture().project;
const legacyFile = readFileSync("examples/phase34-reference/HP11.llmlab", "utf8");
const legacy = decodeExperiment(legacyFile);
const legacySha256 = createHash("sha256").update(legacyFile).digest("hex");
const defaultVariants = ["EP12-fast", "EP12-grid"];
const title = (kind: string) => (kind === "EP03" ? "同字节，不同完成步" : `专家并行 · ${kind}`);
const expectedLinearEnds = {
  EP01: 1536,
  EP02: 288,
  EP03: 1536,
  EP04: 576,
  EP05: null,
  EP06: 1056,
  EP07: 1152,
  EP08: 22,
  EP09: 7,
  EP10: 288,
  EP11: 576,
  EP12: 17_180_381_184,
} as const;

mkdirSync(directory, { recursive: true });
for (const kind of expertExamples) {
  if (!full && kind.includes("-") && !defaultVariants.includes(kind)) continue;
  const sample = expertExample(kind);
  const started = performance.now();
  const comparison = compareExpert(sample.source);
  const runMs = performance.now() - started;
  const linear = comparison.runs[1];
  if (Object.hasOwn(expectedLinearEnds, kind))
    assert.equal(linear.end, expectedLinearEnds[kind as keyof typeof expectedLinearEnds], kind);
  const coexistence = kind === "EP11";
  const records = [
    createExpertRecord(
      coexistence ? "EP04" : kind,
      title(coexistence ? "EP04" : kind),
      "A",
      comparison,
      kind === "EP09" ? { column: "linear", step: 7 } : null,
    ),
  ];
  if (coexistence) {
    const previous = compareExpert(expertExample("EP03").source);
    records.unshift(
      createExpertRecord("EP03", title("EP03"), "A", previous, { column: "round-robin", step: 8 }),
    );
  }
  const setup = captureExpertSetup("A", sample.nodes, sample.source);
  const project = {
    ...(coexistence ? legacy : base),
    name: title(kind),
    expert: { version: 1 as const, setups: [setup], records },
  };
  const file = encodeExperiment(project, false);
  const reopened = decodeExperiment(file);
  assert.equal(reopened.fileSchema, 15);
  assert(reopened.expert);
  assert.deepEqual(reopened.expert, project.expert);
  if (coexistence) {
    assert.equal(reopened.preExpertSchemaVersion, 14);
    assert.equal(reopened.preHybridSchemaVersion, legacy.preHybridSchemaVersion);
    for (const key of [
      "hybrid",
      "tensor",
      "pipeline",
      "cluster",
      "routingRecords",
      "schedulingRecords",
    ] as const)
      assert.deepEqual(reopened[key], legacy[key], key);
    assert.equal(
      decodeExperiment(encodeExperiment({ ...reopened, expert: undefined }, false)).fileSchema,
      14,
    );
  }
  const replayMs = reopened.expert.records.map((record) => {
    const start = performance.now();
    const verification = verifyExpertRecord(record);
    assert.equal(
      verification.status,
      "consistent",
      verification.status === "unavailable" ? verification.reason : record.id,
    );
    return performance.now() - start;
  });
  writeFileSync(`${directory}/${kind}.llmlab`, file);

  if (!reference) {
    const column: ExpertColumn = kind === "EP12-grid" ? "round-robin" : "linear";
    const measured = kind === "EP12-grid" ? comparison.runs[2] : linear;
    const firstDelivery = measured.firstDelivery;
    const lastDelivery = measured.lastDelivery;
    const steps =
      kind === "EP12"
        ? [
            4112,
            4176,
            4177,
            2 ** 32,
            17_180_381_175,
            17_180_381_176,
            17_180_381_183,
            17_180_381_184,
          ]
        : new Set([
            ...Object.values(measured.landmarks).filter((step) => step !== null),
            ...(firstDelivery === null ? [] : [firstDelivery - 1]),
            ...(lastDelivery === null ? [] : [lastDelivery - 1]),
          ]);
    const observed = Array.from(steps, (step) => {
      const start = performance.now();
      const value = observeExpert(comparison, column, step);
      return { durationMs: performance.now() - start, value };
    });
    writeFileSync(
      `${directory}/${kind}.json`,
      JSON.stringify(
        {
          kind,
          scene: "A",
          rules: [sample.source.rule, sample.source.linkRule],
          settings: sample.source.settings,
          columns: records.at(-1)?.expected,
          observed: { column, points: observed },
          measurements: {
            node: process.version,
            platform: process.platform,
            architecture: process.arch,
            projectBytes: Buffer.byteLength(file),
            runMs,
            replayMs,
            ...(coexistence
              ? { originalBytes: Buffer.byteLength(legacyFile), originalSha256: legacySha256 }
              : {}),
          },
        },
        null,
        2,
      ),
    );
  }
}
