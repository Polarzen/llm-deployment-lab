import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compareReports } from "../src/report-comparison.ts";
import { ReportReviewError, readReviewReport } from "../src/report-review.ts";
import { readSweepReport } from "../src/sweep-report.ts";

const a = readFileSync("examples/report-review/phase4-a-context.json", "utf8");
const b = readFileSync("examples/report-review/phase4-b-context.json", "utf8");
test("historical v1 export bytes are unchanged; common 8192 has correct independent deltas", () => {
  for (const [text, hash] of [
    [a, "c81e9a02a5e974d0fe439775d902521ed4dfb43d12a2a4b39532bdaf17b7b06a"],
    [b, "cb4c58a7f99528d4b606ecb4ca7241fe0ee681e81a7436a235540dc6873ef346"],
  ])
    assert.equal(createHash("sha256").update(text).digest("hex"), hash);
  const left = readReviewReport(a),
    right = readReviewReport(b);
  const comparison = compareReports(left, right);
  assert.equal(comparison.commonValues, 1);
  assert.deepEqual(
    comparison.rows.map((x) => x.value),
    [4500, 4501, 8192, 8472, 8473],
  );
  const margin = (x: typeof comparison) =>
    x.rows
      .find((row) => row.value === 8192)
      ?.resources[0].fields.find((f) => f.field === "differenceBytes");
  assert.equal(margin(comparison)?.difference, 503316480);
  assert.equal(margin(compareReports(right, left))?.difference, -503316480);
  assert.equal(margin(compareReports(right, right))?.difference, 0);
});
test("five Phase 4 reader gaps are reproduced and rejected by external review", () => {
  for (const [key, replacement, field] of [
    ["differenceBytes", 12289, "differenceBytes"],
    ["committedBytes", "8589922304", "committedBytes"],
    ["kvBytes", 589922305, "kvBytes"],
    ["conclusion", "invented", "conclusion"],
    ["provenContextMaximum", 9999, "provenContextMaximum"],
  ] as const) {
    const v = JSON.parse(b);
    const row = v.points.find((p: { value: number }) => p.value === 8472);
    if (key === "provenContextMaximum") v[key] = replacement;
    else if (key === "differenceBytes" || key === "committedBytes")
      row.resources.gpu[key] = replacement;
    else row[key] = replacement;
    const changed = JSON.stringify(v);
    assert.doesNotThrow(() => readSweepReport(changed));
    assert.throws(
      () => readReviewReport(changed),
      (e: unknown) => e instanceof ReportReviewError && e.field.endsWith(field),
    );
  }
  assert.throws(
    () => readReviewReport(b.replace('"version": 1', '"version": 1e0')),
    ReportReviewError,
  );
});
