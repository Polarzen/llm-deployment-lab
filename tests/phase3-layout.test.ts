import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describePhase3Manifest,
  phase3ResourceRules,
  tensorPayload,
} from "../src/resource-evidence.ts";

const mixed = [
  { shape: [64, 3], encoding: "Q4_1" },
  { shape: [64, 3], encoding: "Q5_0" },
  { shape: [3, 2], encoding: "FP16" },
];

test("P3-02: verified block formats account for data and metadata by row", () => {
  for (const [encoding, bytes, data, fields] of [
    ["Q4_0", 108, 96, 12],
    ["Q4_1", 120, 96, 24],
    ["Q5_0", 132, 120, 12],
    ["Q8_0", 204, 192, 12],
  ] as const) {
    const input = { shape: [64, 3], encoding };
    const estimate = describePhase3Manifest({ complete: true, tensors: [input] });
    const row = estimate.rows[0];
    assert.equal(row.payload.bytes, bytes);
    assert.equal(row.payload.rule, phase3ResourceRules);
    assert.deepEqual(row.layout, {
      blockElements: 32,
      blockBytes: bytes / 6,
      blockCount: 6,
      quantBytes: data,
      fieldBytes: fields,
    });
    if (encoding === "Q4_1" || encoding === "Q5_0") assert.equal(tensorPayload(input).bytes, null);
    assert.throws(
      () => tensorPayload({ shape: [48, 2], encoding }, phase3ResourceRules),
      /divisible/,
    );
  }
});

test("P3-03: mixed payload, header and padding stay independent, including incomplete evidence", () => {
  const workspace = {
    complete: true,
    tensors: mixed,
    synthetic: { headerBytes: 77, alignment: 32 },
  };
  const result = describePhase3Manifest(workspace);
  assert.deepEqual(
    result.rows.map((r) => r.payload.bytes),
    [120, 132, 12],
  );
  assert.deepEqual(
    result.rows.map((r) => r.paddedBytes),
    [128, 160, 32],
  );
  assert.equal(result.encodedTensors.bytes, 264);
  assert.equal(result.headerPadded, 96);
  assert.equal(result.paddingBytes, 75);
  assert.equal(result.containerFile.bytes, 416);
  const missingHeader = describePhase3Manifest({ complete: true, tensors: mixed });
  assert.equal(missingHeader.encodedTensors.bytes, 264);
  assert.equal(missingHeader.containerFile.bytes, null);
  assert.equal(missingHeader.paddingBytes, null);
  const partial = describePhase3Manifest({ ...workspace, complete: false });
  assert.equal(partial.rows[1].payload.bytes, 132);
  assert.equal(partial.encodedTensors.bytes, null);
  assert.equal(partial.containerFile.bytes, null);
  const unknown = describePhase3Manifest({
    ...workspace,
    tensors: [...mixed, { shape: [32], encoding: "Q5_K" }],
  });
  assert.equal(unknown.rows[0].payload.bytes, 120);
  assert.equal(unknown.rows[3].payload.bytes, null);
  assert.equal(unknown.containerFile.bytes, null);
  assert.throws(
    () => describePhase3Manifest({ ...workspace, synthetic: { headerBytes: 77, alignment: 24 } }),
    /power of two/,
  );
  assert.throws(
    () => describePhase3Manifest({ ...workspace, tensors: Array(4097).fill(mixed[0]) }),
    /limit/,
  );
  for (const bad of [0, -1, 1.5, NaN]) {
    assert.throws(
      () =>
        describePhase3Manifest({ complete: false, tensors: [{ shape: [bad], encoding: "FP16" }] }),
      /integer/,
    );
  }
  assert.throws(
    () =>
      describePhase3Manifest({
        complete: true,
        tensors: [{ shape: [Number.MAX_SAFE_INTEGER, 3], encoding: "FP16" }],
      }),
    /safe integer/,
  );
});
