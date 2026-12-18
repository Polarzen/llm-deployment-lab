import assert from "node:assert/strict";
import { comparePrefill, prefillAt, prefillReference } from "../src/prefill-scheduling.ts";
import { schedulingSource } from "../src/request-scheduling.ts";
import { schedulingReference } from "./phase19.ts";

const source = schedulingSource(
  schedulingReference("sglang", 8192, 3, "lab:moe-mla-4b", 0).snapshot,
);
const four = comparePrefill(source, prefillReference, 4);
const five = comparePrefill(source, prefillReference, 5);
const three = comparePrefill(source, prefillReference, 3);
assert(four.whole);
assert.deepEqual(
  [
    four.whole.end,
    four.chunked.end,
    five.whole?.end,
    five.chunked.end,
    three.whole,
    three.chunked.end,
  ],
  [7, 5, 5, 5, null, 6],
);
assert.equal(three.wholeUnavailable?.minimum, 4);
assert.deepEqual(prefillAt(four.chunked, 1).allocations, [
  { id: "A", input: 0, decode: 1 },
  { id: "B", input: 3, decode: 0 },
]);
assert.deepEqual(
  [
    four.whole.summary.peak?.bill.required,
    four.chunked.summary.peak?.bill.required,
    four.difference.peak,
  ],
  [8_000_331_776, 8_000_626_688, 294_912],
);
console.log(
  JSON.stringify(
    {
      rule: four.rule,
      reference: { whole: four.whole.summary, chunked: four.chunked.summary },
      five: [five.whole?.end, five.chunked.end],
      three: three.wholeUnavailable,
    },
    null,
    2,
  ),
);
