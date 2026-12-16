import assert from "node:assert/strict";
import {
  type AdapterLayoutDraft,
  compareAdapterMemory,
  DEFAULT_ADAPTER_BUDGET,
  defaultAdapterPlan,
  estimateAdapterMemory,
  inspectAdapterLayout,
} from "../src/adapter-memory.ts";

const current = "wide-gqa-v1",
  next = "small-mha-v1";
const original: AdapterLayoutDraft = {
  firstLayer: "1",
  lastLayer: "32",
  rank: "16",
  sequenceLength: "2048",
  targets: ["q_proj", "v_proj"],
};
const sides = ["lora", "qlora"] as const;
const preview = sides.map((side) => ({
  side,
  issues: inspectAdapterLayout(next, original).issues,
}));
assert.deepEqual(
  preview.map((p) => p.issues.map((i) => [i.field, i.raw, i.max])),
  [[["lastLayer", "32", 2]], [["lastLayer", "32", 2]]],
);
const before = sides.map((method) =>
  estimateAdapterMemory(current, defaultAdapterPlan(current, method), DEFAULT_ADAPTER_BUDGET),
);
const corrected = { ...original, lastLayer: "2" };
assert.equal(original.lastLayer, "32");
assert.deepEqual(inspectAdapterLayout(next, corrected).issues, []);
const after = sides.map((method) =>
  estimateAdapterMemory(
    next,
    { ...defaultAdapterPlan(next, method), lastLayer: Number(corrected.lastLayer) },
    DEFAULT_ADAPTER_BUDGET,
  ),
);
const delta = compareAdapterMemory(after[0]!, after[1]!).find(
  (row) => row.field === "peakBytes",
)?.delta;
assert.deepEqual(
  before.map((e) => e.peakBytes),
  [12518432768, 4456980480],
);
assert.deepEqual(
  after.map((e) => e.peakBytes),
  [270714112, 270286080],
);
assert.equal(delta, -428032);
console.log(
  JSON.stringify(
    {
      current,
      next,
      original,
      preview,
      explicitChange: { lastLayer: corrected.lastLayer },
      beforeBytes: before.map((e) => e.peakBytes),
      afterBytes: after.map((e) => e.peakBytes),
      rightMinusLeftBytes: delta,
    },
    null,
    2,
  ),
);
