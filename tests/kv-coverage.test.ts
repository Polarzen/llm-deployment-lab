import assert from "node:assert/strict";
import { test } from "node:test";
import { coverageSource, request, verifyCoverageExamples } from "../examples/phase21.ts";
import { bindKvCoverage } from "../src/kv-coverage.ts";
import { comparePrefill, prefillAt, prefillReference } from "../src/prefill-scheduling.ts";

test("P21-08–23: independent manual reference and boundary values", () => {
  verifyCoverageExamples();
});
test("P21-07/10/19/21/22/25: compare short traces with independent position and page sets", () => {
  for (const engine of ["sglang", "vllm"] as const)
    for (const prefix of [0, 1, 15, 16, 17])
      for (const budget of [3, 16, 20, 33, 37]) {
        const src = coverageSource(engine);
        const requests = [request("A", 18, 2), request("B", 20, 4), request("C", 27, 1, 2)];
        const schedule = comparePrefill(src, requests, budget, prefix);
        const before = JSON.stringify(schedule);
        const model = bindKvCoverage(schedule);
        const width = engine === "vllm" ? 16 : 1;
        const shared = prefix - (prefix % width);
        for (const policy of ["chunked", "whole"] as const) {
          const run = schedule[policy],
            side = model[policy];
          if (!run || !side) continue;
          let peak = 0,
            first = 0;
          for (let t = 0; t <= run.end; t++) {
            const result: ReturnType<ReturnType<typeof bindKvCoverage>["chunked"]["at"]> =
              side.at(t);
            const actual = prefillAt(run, t);
            assert.equal(result.start.reserved, actual.bill.slots);
            for (const state of [result.start, result.write, result.release]) {
              if (!state) continue;
              const positions = new Set<string>(),
                pages = new Set<string>();
              for (const row of state.rows)
                for (let i = 0; i < row.input + Math.max(row.output - 1, 0); i++) {
                  const key = i < shared ? "common" : row.id;
                  const index = i < shared ? i : i - shared;
                  positions.add(key + ":" + index);
                  pages.add(key + ":" + Math.floor(index / width));
                }
              assert.equal(state.written, positions.size);
              assert.equal(state.touched, pages.size * width);
              assert.equal(state.written + state.pageGaps + state.untouched, state.reserved);
            }
            if (result.write && result.write.written > peak) {
              peak = result.write.written;
              first = t + 1;
            }
          }
          assert.equal(side.peaks.written?.slots, peak);
          assert.equal(side.peaks.written?.boundary, first);
        }
        assert.equal(JSON.stringify(schedule), before);
      }
  const gqa = bindKvCoverage(
    comparePrefill(coverageSource("vllm", 4096, 1, "gqa"), [request("Q", 16, 3)], 16),
  );
  assert.equal(gqa.perSlot, 131072);
  assert.equal(gqa.chunked.at(0).write?.bytes.written, 2097152);
  const src = coverageSource();
  const empty = bindKvCoverage(
    comparePrefill({ ...src, budget: src.weights }, [request("A", 4, 1, 5)], 4),
  );
  assert.equal(empty.chunked.at(0).start.reserved, 0);
  assert.equal(empty.chunked.peaks.written, null);
  assert.equal(empty.peakDelta("written"), null);
  const three = bindKvCoverage(comparePrefill(src, prefillReference, 3));
  assert.equal(three.whole, null);
  const five = bindKvCoverage(comparePrefill(src, prefillReference, 5));
  assert.deepEqual(five.whole?.series, five.chunked.series);
});

test("P21-24: graph retains the real compressed vLLM page jump and final release", () => {
  const { chunked: side } = bindKvCoverage(
    comparePrefill(coverageSource("vllm"), [request("A", 16, 3)], 16, 0),
  );
  assert.deepEqual(
    side.series.map((p) => [p.x, p.phase, p.values.touched]),
    [
      [0, 2, 0],
      [1, 0, 16],
      [1, 1, 16],
      [1, 2, 16],
      [2, 2, 32],
      [3, 0, 32],
      [3, 1, 0],
      [3, 2, 0],
    ],
  );
});
