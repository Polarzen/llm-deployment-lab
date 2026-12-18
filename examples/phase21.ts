import assert from "node:assert/strict";
import { bindKvCoverage } from "../src/kv-coverage.ts";
import { comparePrefill, prefillReference } from "../src/prefill-scheduling.ts";
import { schedulingSource } from "../src/request-scheduling.ts";
import { schedulingReference } from "./phase19.ts";

export const request = (
  id: string,
  inputTokens: number,
  outputTokens: number,
  arrivalStep = 0,
) => ({ id, inputTokens, outputTokens, arrivalStep });

export const coverageSource = (
  engine: "vllm" | "sglang" = "sglang",
  context = 8192,
  parallel = 3,
  model = "lab:moe-mla-4b",
) => schedulingSource(schedulingReference(engine, context, parallel, model, 0).snapshot);

export function verifyCoverageExamples() {
  const source = coverageSource();
  const baseline = bindKvCoverage(comparePrefill(source, prefillReference, 4));
  assert(baseline.whole);
  assert.equal(baseline.perSlot, 36864);
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((i) => {
      const a = baseline.chunked.at(i);
      return [
        a.start.reserved,
        a.start.written,
        a.write?.written,
        a.release?.reserved,
        a.release?.written,
      ];
    }),
    [
      [9, 0, 4, 9, 4],
      [15, 4, 8, 15, 8],
      [17, 8, 11, 15, 10],
      [15, 10, 12, 9, 7],
      [9, 7, 8, 0, 0],
    ],
  );
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6].map((i) => baseline.whole?.at(i).write?.written),
    [4, 5, 6, 7, 8, 4, 6],
  );
  assert.deepEqual(baseline.whole.at(4).admitted, ["B"]);
  assert.deepEqual(baseline.whole.at(6).done, ["B", "C"]);
  assert.equal(baseline.chunked.at(2).write?.bytes.written, 405504);
  assert.equal(baseline.chunked.at(2).write?.untouched, 6);
  assert.equal(baseline.chunked.at(2).release?.bytes.reserved, 552960);
  assert.equal(baseline.chunked.at(4).releasedWeights, 8000000000);
  assert.deepEqual(baseline.chunked.peaks.reserved, {
    slots: 17,
    bytes: 626688,
    boundary: 2,
    interval: 2,
  });
  assert.deepEqual(baseline.chunked.peaks.written, {
    slots: 12,
    bytes: 442368,
    boundary: 4,
    interval: 3,
  });
  assert.deepEqual(baseline.whole.peaks.written, {
    slots: 8,
    bytes: 294912,
    boundary: 5,
    interval: 4,
  });
  assert.equal(baseline.peakDelta("written"), 147456);
  assert.equal(baseline.peakDelta("reserved"), 294912);
  const shared = bindKvCoverage(comparePrefill(source, prefillReference, 4, 1)).chunked.at(2);
  assert.deepEqual(
    [
      shared.write?.written,
      shared.write?.reserved,
      shared.release?.written,
      shared.release?.reserved,
    ],
    [9, 15, 9, 14],
  );
  const paged = coverageSource("vllm");
  const page = bindKvCoverage(comparePrefill(paged, [request("A", 16, 3)], 16)).chunked;
  assert.deepEqual(
    [0, 1, 2].map((t) => {
      const x = page.at(t).write;
      return [x?.written, x?.touched, x?.pageGaps, x?.untouched];
    }),
    [
      [16, 16, 0, 16],
      [17, 32, 15, 0],
      [18, 32, 14, 0],
    ],
  );
  assert.equal(page.peaks.touched?.boundary, 2);
  assert.equal(page.peaks.written?.boundary, 3);
  assert.equal(page.pageChange("A", 0, 1), 1);
  assert.equal(page.pageChange("A", 1, -1), 0);
  const untouched = bindKvCoverage(comparePrefill(paged, [request("A", 15, 2)], 16)).chunked.at(1);
  assert.deepEqual(
    [untouched.write?.written, untouched.write?.touched, untouched.write?.reserved],
    [16, 16, 32],
  );
  const jump = bindKvCoverage(comparePrefill(paged, [request("A", 33, 1)], 33)).chunked.at(0);
  assert.deepEqual([jump.write?.written, jump.write?.pages, jump.release?.reserved], [33, 3, 0]);
  const two = [request("A", 17, 2), request("B", 17, 2)];
  const sharedPaged = bindKvCoverage(comparePrefill(paged, two, 20, 16)).chunked;
  assert.deepEqual(
    [
      sharedPaged.at(0).write?.reserved,
      sharedPaged.at(0).write?.touched,
      sharedPaged.at(0).write?.written,
      sharedPaged.at(0).write?.duplicate,
    ],
    [48, 32, 17, 3],
  );
  assert.deepEqual(
    [sharedPaged.at(1).release?.reserved, sharedPaged.at(1).release?.written],
    [32, 17],
  );
  const unmatched = bindKvCoverage(comparePrefill(paged, two, 20, 15)).chunked.at(0).write;
  assert.deepEqual([unmatched?.reserved, unmatched?.touched, unmatched?.written], [64, 48, 20]);
  const group = bindKvCoverage(comparePrefill(paged, two, 34, 16)).chunked.at(1);
  assert.deepEqual(
    [group.write?.reserved, group.release?.reserved, group.done],
    [48, 0, ["A", "B"]],
  );
  const constrained = bindKvCoverage(
    comparePrefill({ ...source, budget: 8_000_552_960 }, prefillReference, 4),
  ).chunked.at(2);
  assert.deepEqual(
    [
      constrained.start.reserved,
      constrained.start.written,
      constrained.waiting[0]?.attempt?.remaining,
    ],
    [15, 8, -73728],
  );
  const minus = bindKvCoverage(
    comparePrefill({ ...source, budget: 8_000_552_959 }, prefillReference, 4),
  ).chunked.at(1);
  assert.deepEqual([minus.start.reserved, minus.waiting[0]?.attempt?.remaining], [9, -1]);
  const longRows = Array.from({ length: 32 }, (_, i) => request("R" + i, 8191, 512, 4096));
  const longSchedule = comparePrefill(coverageSource("sglang", 16384, 1), longRows, 1);
  const long = bindKvCoverage(longSchedule).chunked;
  assert.deepEqual(
    [long.peaks.written?.slots, long.peaks.written?.boundary, longSchedule.end],
    [8702, 12798, 282560],
  );
  assert(long.series.length < 500);
  assert.equal(long.at(282048).write?.rows[0]?.output, 1);
  assert.equal(long.at(282560).start.reserved, 0);
  assert.deepEqual(long.at(20481), long.at(20481));
  return {
    whole: baseline.whole.peaks,
    chunked: baseline.chunked.peaks,
    pages: page.peaks,
    sharedFirst: sharedPaged.at(0).write?.written,
    criticalBytes: constrained.waiting[0]?.attempt?.remaining,
    long: long.peaks,
  };
}
if (import.meta.main) console.log(JSON.stringify(verifyCoverageExamples(), null, 2));
