import assert from "node:assert/strict";
import test from "node:test";
import { estimateKv, type KvEstimateInput } from "../src/kv-layout.ts";

const base: KvEstimateInput = {
  layers: 32,
  kvHeads: 8,
  headDim: 128,
  context: 8192,
  parallel: 1,
  layout: "f16-f16",
  basis: "synthetic-equal-width-full-window",
};
test("P3-04: fixed geometry verifies three K/V layouts with no weight or runtime inference", () => {
  for (const [layout, k, v, perToken, gpu, delta] of [
    ["f16-f16", 536870912, 536870912, 131072, 9073741824, -483807232],
    ["q8_0-f16", 285212672, 536870912, 100352, 8822083584, -232148992],
    ["q8_0-q8_0", 285212672, 285212672, 69632, 8570425344, 19509248],
  ] as const) {
    const est = estimateKv({ ...base, layout });
    assert.equal(est.kBytes, k);
    assert.equal(est.vBytes, v);
    assert.equal(est.kvBytes, k + v);
    assert.equal(est.rowWidth, 1024);
    assert.equal(est.bytesPerTokenPerSequence, perToken);
    assert.equal(8_000_000_000 + est.kvBytes, gpu);
    assert.equal(8 * 2 ** 30 - gpu, delta);
    assert.equal(est.backend, "Unknown");
  }
});
test("P3-05: independent context, parallel, head geometry and invalid input", () => {
  const q = { ...base, layout: "q8_0-q8_0" } as const;
  assert.equal(estimateKv({ ...q, context: 4096 }).kvBytes, 285212672);
  assert.equal(estimateKv({ ...q, parallel: 2 }).kvBytes, 1140850688);
  for (const [kvHeads, bytes] of [
    [32, 2281701376],
    [8, 570425344],
    [1, 71303168],
  ] as const) {
    assert.equal(estimateKv({ ...q, kvHeads }).kvBytes, bytes);
  }
  assert.throws(() => estimateKv({ ...q, kvHeads: 1, headDim: 48, context: 2 }), /divisible/);
  assert.throws(() => estimateKv({ ...q, basis: "unverified" }), /requires/);
  assert.throws(() => estimateKv({ ...q, parallel: 0 }), /positive/);
  assert.throws(() => estimateKv({ ...q, context: Number.MAX_SAFE_INTEGER }), /safe integer/);
});
