import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { architectureRules } from "../src/architecture-evidence.ts";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { readReviewReport } from "../src/report-review.ts";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { planRules } from "../src/sweep-plan.ts";
import { sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";

const fixtures = [
  [1, 2, 1, "../examples/phase1-reference-v1.llmlab"],
  [2, 2, 1, "../examples/phase2-migration/traced-ab-v2.llmlab"],
  [3, 3, 1, "../examples/phase3-resource-reference.llmlab"],
  [4, 4, 2, "./fixtures/phase26/writer-v4.llmlab"],
  [5, 5, 3, "./fixtures/phase26/writer-v5.llmlab"],
  [6, 6, 4, "./fixtures/phase26/writer-v6.llmlab"],
] as const;

for (const [schema, rewritten, version, path] of fixtures) {
  test(`P26-07/11: historical v${schema} file and matching sweep round-trip`, async () => {
    const raw = readFileSync(new URL(path, import.meta.url), "utf8");
    const old = JSON.parse(raw);
    assert.equal(old.schemaVersion, schema);
    const project = decodeExperiment(raw);
    const state = project.a.workspace.snapshot;
    assert.equal(project.sourceSchema, schema);
    assert.equal(project.schedulingRecords, undefined);
    assert.equal(state.deployment?.status, "idle");
    const newFile = JSON.parse(encodeExperiment(project, false));
    assert.equal(newFile.schemaVersion, rewritten);
    assert.equal(newFile.scheduling, undefined);
    assert.equal(newFile.baseSchemaVersion, undefined);
    assert.throws(
      () => decodeExperiment(JSON.stringify({ ...old, scheduling: { records: [] } })),
      /invalid .*fields/i,
    );
    const plan = {
      kind: "llmlab-sweep",
      projectSchema: schema,
      version,
      scene: "A",
      ...planRules(state),
      axis: "context",
      values: [4096],
      budget: { maxPoints: 1 },
      ...(version >= 3 ? { architectureRules } : {}),
      ...(version === 4
        ? { sharedPrefixRule, sharedPrefixTokens: state.deployment?.sharedPrefixTokens ?? 0 }
        : {}),
    };
    const result = await bindSweep(project, JSON.stringify(plan), 0).run({
      yieldPoint: async () => {},
    });
    assert.equal(result.status, "complete");
    assert.equal(result.points.length, 1);
    assert.equal(result.points[0].status, "ready");
    assert.equal(readReviewReport(sweepReportJson(result)).version, version);
    assert.deepEqual(project.a.workspace.snapshot, state);
  });
}
