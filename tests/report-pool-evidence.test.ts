import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { poolEvidence } from "../src/report-pool-evidence.ts";
import { readReviewReport } from "../src/report-review.ts";

const read = (name: string) =>
  readReviewReport(readFileSync(`examples/report-review/${name}.json`, "utf8"));

test("single-side pool evidence preserves bytes and distinguishes missing coverage", () => {
  const full = read("phase4-b-context");
  const sparse = read("sparse-left");
  const partial = read("partial");
  const pressure = read("pressure-left");
  const executed = poolEvidence(full, 8473, "gpu");

  assert.equal(executed.budgetBytes, 8589934592);
  assert.equal(executed.requiredBytes, 8589991936);
  assert.equal(executed.differenceBytes, -57344);
  assert.equal(executed.reason, null);
  assert.equal(poolEvidence(sparse, 8473, "gpu").reason, "not-sampled");
  assert.equal(poolEvidence(partial, 8473, "gpu").reason, "not-run");
  assert.equal(poolEvidence(pressure, 8472, "gpu").differenceBytes, 0);
  assert.equal(poolEvidence(pressure, 8472, "storage").reason, "not-mounted");
});
