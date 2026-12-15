import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assessLesson, poolEvidence } from "../src/classroom-lessons.ts";
import { readReviewReport } from "../src/report-review.ts";

const read = (n: string) =>
  readReviewReport(readFileSync("examples/report-review/" + n + ".json", "utf8"));
test("P6-08—11: pure applicability follows verified coverage and contains single-side bytes", () => {
  const high = read("pressure-left"),
    low = read("pressure-right"),
    full = read("phase4-b-context");
  const sparse = read("sparse-left"),
    model = read("model-limit"),
    partial = read("partial");
  const a = assessLesson("gpu-margin", 8472, high, low);
  assert.ok(a.ok);
  assert.deepEqual(a.expected, { delta: -1, budgetDelta: -1, demandDelta: 0 });
  const reverse = assessLesson("gpu-margin", 8472, low, high);
  assert.ok(reverse.ok);
  assert.deepEqual(reverse.expected, { delta: 1, budgetDelta: 1, demandDelta: 0 });
  const b = assessLesson("sparse-proof", 8472, sparse, full);
  assert.ok(b.ok, JSON.stringify(b));
  assert.deepEqual(b.expected, { side: "left", value: 8473 });
  assert.equal(poolEvidence(sparse, 8473, "gpu").reason, "not-sampled");
  assert.equal(poolEvidence(full, 8473, "gpu").differenceBytes, -57344);
  assert.equal(poolEvidence(high, 8472, "gpu").differenceBytes, 0);
  assert.equal(poolEvidence(high, 8472, "storage").reason, "not-mounted");
  const c = assessLesson("bound-kind", null, model, full);
  assert.ok(c.ok);
  assert.deepEqual(c.expected, { side: "left", value: 32768, margin: 6898167808 });
  assert.equal(assessLesson("bound-kind", null, model, model).ok, false);
  assert.equal(assessLesson("sparse-proof", 8472, partial, high).ok, false);
  const d = assessLesson("partial-coverage", 8473, partial, high);
  assert.ok(d.ok);
  assert.deepEqual(d.expected, { side: "left", commonExecuted: 2, canProve: false });
  assert.equal(poolEvidence(partial, 8473, "gpu").reason, "not-run");
  assert.equal(assessLesson("partial-coverage", 8473, read("before-extra-source"), high).ok, false);
});
