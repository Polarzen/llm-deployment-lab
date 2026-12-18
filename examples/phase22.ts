import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { bindKvCoverage } from "../src/kv-coverage.ts";
import { comparePrefixReuse, prefillAt, prefixReuseReference } from "../src/prefill-scheduling.ts";
import { coverageSource, request } from "./phase21.ts";

export function verifyPrefixReuseExamples() {
  const source = coverageSource("sglang", 8192, 2);
  const result = comparePrefixReuse(source, prefixReuseReference, 4, 4);
  const { cold, warm } = result;
  const coverage = bindKvCoverage(result);
  const row = (run: typeof warm) =>
    run.requests.map((r) => (r.kind === "completed" ? [r.start, r.first, r.end] : null));
  assert.deepEqual(row(cold), [
    [0, 2, 3],
    [5, 7, 8],
    [6, 9, 10],
  ]);
  assert.deepEqual(row(warm), [
    [0, 2, 3],
    [5, 6, 7],
    [5, 6, 7],
  ]);
  assert.deepEqual(warm.reuse?.publication, { id: "A", step: 2 });
  assert.equal(prefillAt(warm, 1).retained, undefined);
  assert.equal(prefillAt(warm, 2).retained, 4);
  assert.deepEqual(
    Object.values(warm.reuse?.lookups ?? {}).map((x) => [x.hit, x.work, x.reason]),
    [
      [0, 6, "cold"],
      [4, 2, "hit"],
      [4, 2, "hit"],
    ],
  );
  assert.deepEqual(
    [cold.summary.input, warm.summary.input, warm.summary.decode, warm.summary.output],
    [18, 10, 3, 6],
  );
  assert.deepEqual([cold.summary.averageFirst, warm.summary.averageFirst], [8 / 3, 4 / 3]);
  assert.equal(warm.reuse?.idleSteps, 2);
  assert.equal(coverage.chunked.at(3).start.bytes.reserved, 147456);
  assert.equal(coverage.whole?.at(3).start.reserved, 0);
  const t5 = coverage.chunked.at(5);
  assert.deepEqual(
    [t5.start.reserved, t5.start.written, t5.start.touched, t5.write?.written],
    [12, 4, 4, 8],
  );
  const t6 = coverage.chunked.at(6);
  assert.deepEqual(
    [t6.write?.written, t6.release?.reserved, t6.cleared, t6.releasedWeights],
    [10, 4, 4, 8_000_000_000],
  );
  assert.deepEqual(
    prefillAt(warm, 7).events.map((e) => e.kind),
    ["complete", "clear-prefix", "release-weights"],
  );
  assert.equal(coverage.chunked.at(7).start.reserved, 0);
  assert.equal(warm.summary.peak?.bill.required, 8_000_442_368);
  const limit = comparePrefixReuse(
    { ...source, budget: 8_000_442_367 },
    prefixReuseReference,
    4,
    4,
  );
  assert.equal(prefillAt(limit.warm, 5).waiting[0]?.attempt?.remaining, -1);
  assert.equal(limit.warm.reuse?.lookups.C.step, 7);
  assert.equal(limit.warm.summary.last, 9);

  const pages = [15, 16, 17].map((s) => {
    const test = comparePrefixReuse(
      coverageSource("vllm", 8192, 2),
      [request("A", 18, 2), request("B", 18, 2, 5)],
      8,
      s,
    );
    return [
      test.warm.reuse?.lookups.B.hit,
      test.warm.summary.last,
      bindKvCoverage(test).chunked.at(4).start.bytes.reserved,
    ];
  });
  assert.deepEqual(pages, [
    [0, 9, 0],
    [16, 7, 589824],
    [16, 7, 589824],
  ]);
  const belowPage = comparePrefixReuse(coverageSource("vllm", 8192, 2), prefixReuseReference, 4, 4);
  assert.equal(belowPage.warm.reuse?.eligible, 0);
  assert.equal(belowPage.warm.reuse?.publication, null);
  assert.equal(belowPage.warm.reuse?.hits, 0);
  assert.equal(bindKvCoverage(belowPage).chunked.at(3).start.reserved, 0);
  assert.equal(belowPage.warm.reservations.A.slots, 16);
  assert.equal(warm.reuse?.idleBytes, 147456);

  const noPrefix = comparePrefixReuse(source, prefixReuseReference, 4, 0);
  assert.deepEqual(row(noPrefix.cold), row(noPrefix.warm));
  assert.equal(noPrefix.warm.reuse?.publication, null);
  assert.equal(noPrefix.warm.reuse?.lookups.B.reason, "no-full-page");

  const long = comparePrefixReuse(
    coverageSource("sglang", 16384, 1),
    Array.from({ length: 32 }, (_, i) => request("R" + i, 8191, 512, 4096)),
    1,
    4096,
  );
  assert.deepEqual(
    [long.cold.end, long.warm.end, long.warm.reuse?.hits, long.warm.reuse?.publication?.step],
    [282560, 155584, 126976, 12287],
  );
  assert(long.warm.boundaries.length < 160);
  return {
    cold: { end: cold.end, input: cold.summary.input },
    reuse: { end: warm.end, input: warm.summary.input, lookups: warm.reuse?.lookups },
    pages,
    criticalMissingBytes: 1,
    long: { cold: long.cold.end, warm: long.warm.end },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(verifyPrefixReuseExamples(), null, 2));
