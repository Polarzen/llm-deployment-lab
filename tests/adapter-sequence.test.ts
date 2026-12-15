import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_ADAPTER_BUDGET,
  defaultAdapterPlan,
  estimateAdapterMemory,
  GIB,
  MIB,
} from "../src/adapter-memory.ts";
import {
  adapterSequenceNodeFromPlan,
  createAdapterSequenceSource,
  defaultAdapterSequence,
  estimateAdapterSequence,
} from "../src/adapter-sequence.ts";

const { source, nodes } = defaultAdapterSequence();
type SequenceNode = ReturnType<typeof adapterSequenceNodeFromPlan>;
const at = <T>(items: readonly T[], i: number): T => {
  const item = items[i];
  assert.ok(item !== undefined);
  return item;
};
const node = (i: number) => at(nodes, i - 1);
const unknown = (i: number): SequenceNode => ({ ...node(i), activation: null });
const measure = (items: readonly SequenceNode[] = nodes, src = source) =>
  estimateAdapterSequence(src, items);
const budgetAt = (capacityBytes: number, otherBytes = 0) =>
  createAdapterSequenceSource(source.layoutId, source.plan, {
    capacityBytes,
    reservedBytes: 0,
    otherBytes,
  });
const peak1 = 4_456_980_480;
const lower1 = 3_920_109_568;

test("P9-01: single-node estimates preserve the full Phase 8 contract", () => {
  for (const layoutId of ["small-mha-v1", "wide-gqa-v1"] as const) {
    for (const method of ["lora", "qlora"] as const) {
      const plan = defaultAdapterPlan(layoutId, method);
      const src = createAdapterSequenceSource(layoutId, plan, DEFAULT_ADAPTER_BUDGET);
      const result = measure([adapterSequenceNodeFromPlan(plan)], src);
      assert.equal(result.rows.length, 1);
      assert.equal(at(result.rows, 0).index, 1);
      assert.equal(at(result.rows, 0).previous, null);
      assert.deepEqual(
        at(result.rows, 0).estimate,
        estimateAdapterMemory(layoutId, plan, DEFAULT_ADAPTER_BUDGET),
      );
    }
  }
});

test("P9-02: size bounds, sparse arrays, and independent source/result copies", () => {
  const plan = defaultAdapterPlan("wide-gqa-v1", "qlora");
  const budget = { ...DEFAULT_ADAPTER_BUDGET };
  const src = createAdapterSequenceSource("wide-gqa-v1", plan, budget);
  plan.targets.push("k_proj");
  plan.rank = 8;
  budget.capacityBytes = 1;
  assert.deepEqual(src.plan.targets, ["q_proj", "v_proj"]);
  assert.equal(src.plan.rank, 16);
  assert.equal(src.budget.capacityBytes, 8 * GIB);
  const repeated = Array.from({ length: 16 }, () => ({ ...node(1) }));
  const result = measure(repeated, src);
  assert.equal(result.rows.length, 16);
  assert.equal(at(result.rows, 15).index, 16);
  at(repeated, 0).microBatch = 2;
  assert.equal(at(result.rows, 0).node.microBatch, 1);
  assert.notStrictEqual(result.source.plan.targets, src.plan.targets);
  assert.notStrictEqual(result.source.budget, src.budget);
  assert.notStrictEqual(at(result.rows, 0).node, at(result.rows, 1).node);
  assert.throws(() => measure([]), /nodes|sequence/i);
  assert.throws(() => measure([...repeated, node(1)]), /nodes|sequence/i);
  const sparse: SequenceNode[] = [node(1)];
  sparse.length = 2;
  assert.throws(() => measure(sparse), /nodes\[2\]/);
  assert.throws(() => measure(null as unknown as SequenceNode[]), /nodes|sequence/i);
  assert.throws(() => measure([node(1), null as unknown as SequenceNode]), /nodes\[2\]/);
});

test("P9-03: reject malformed nodes at the specific field and one-based position", () => {
  for (const [field, badValues] of [
    ["microBatch", [0, 65, 1.5, NaN, Infinity, "2"]],
    ["sequenceLength", [0, 8193, 1.5, NaN, Infinity]],
    ["gradientAccumulation", [0, 129, 1.5, Infinity]],
    ["activation", [undefined, 0, "unknown"]],
  ] as const) {
    for (const value of badValues) {
      assert.throws(
        () => measure([node(1), { ...node(2), [field]: value } as SequenceNode]),
        (e: unknown) => e instanceof Error && e.message.includes(`nodes[2].${field}`),
      );
    }
    const missing: Record<string, unknown> = { ...node(2) };
    delete missing[field];
    assert.throws(() => measure([node(1), missing as unknown as SequenceNode]), new RegExp(field));
  }
  for (const field of ["rank", "budget", "capacityBytes", "foo"]) {
    assert.throws(() => measure([node(1), { ...node(2), [field]: 0 }]), new RegExp(field));
  }
  const small = createAdapterSequenceSource(
    "small-mha-v1",
    defaultAdapterPlan("small-mha-v1", "qlora"),
    source.budget,
  );
  for (const src of [source, small]) {
    const max = src.layoutId === "wide-gqa-v1" ? 8192 : 2048;
    const result = measure(
      [
        { microBatch: 1, sequenceLength: 1, gradientAccumulation: 1, activation: null },
        { microBatch: 64, sequenceLength: max, gradientAccumulation: 128, activation: "segment4" },
      ],
      src,
    );
    assert.equal(result.rows.length, 2);
    assert.throws(() => measure([{ ...node(1), sequenceLength: max + 1 }], src), /sequenceLength/);
  }
});

test("P9-04: independent seven-row golden numbers and ordered crossings", () => {
  const result = measure();
  assert.deepEqual(
    result.rows.map(({ estimate: x }) => [
      x.effectiveBatch,
      x.nominalTokens,
      x.peakBytes,
      x.marginBytes,
    ]),
    [
      [8, 16_384, 4_456_980_480, 3_596_083_200],
      [8, 32_768, 6_067_593_216, 1_985_470_464],
      [8, 32_768, 8_215_076_864, -162_013_184],
      [8, 32_768, 5_396_504_576, 2_656_559_104],
      [32, 131_072, 5_396_504_576, 2_656_559_104],
      [88, 360_448, 7_980_195_840, 72_867_840],
      [96, 393_216, 8_349_294_592, -296_230_912],
    ],
  );
  assert.ok(
    result.rows.every(
      ({ estimate: x }) =>
        x.dominantStage === "forward-backward" &&
        x.peakBytes === x.forwardBackward.bytes &&
        x.update.bytes === 3_695_714_304 &&
        x.budgetBytes === 8_053_063_680 &&
        x.trainableParameters === 6_815_744 &&
        x.components.resident === 3_561_496_576 &&
        x.components.dequantization === 90_177_536,
    ),
  );
  assert.equal(result.first.kind, "first-over");
  assert.equal(result.first.firstOverIndex, 3);
  assert.equal(result.first.excessBytes, 162_013_184);
  assert.equal(result.first.excessIsLowerBound, false);
  assert.deepEqual(result.transitions, [
    { fromIndex: 2, toIndex: 3, kind: "over" },
    { fromIndex: 3, toIndex: 4, kind: "recovered" },
    { fromIndex: 6, toIndex: 7, kind: "over" },
  ]);
  assert.equal(result.maximum.peakBytes, 8_349_294_592);
  assert.deepEqual(result.maximum.peakIndexes, [7]);
  assert.equal(result.maximum.minimumMarginBytes, -296_230_912);
  assert.equal(measure([node(1), node(2), node(3)]).first.firstOverIndex, 3);
  assert.equal(measure([node(6), node(7)]).first.firstOverIndex, 2);
  assert.equal(measure([node(1), node(2), node(2), ...nodes.slice(3)]).first.firstOverIndex, 7);
});

function difference(result: ReturnType<typeof measure>, row: number, field: string) {
  const previous = at(result.rows, row - 1).previous;
  assert.ok(previous);
  const change = previous.comparison.find((item) => item.field === field);
  assert.ok(change);
  return change;
}

test("P9-05: equal E and T can have different activations; doubling length alone", () => {
  assert.equal(difference(measure(), 3, "activations").delta, 2_147_483_648);
  const result = measure([node(2), { ...node(2), sequenceLength: 8192 }]);
  const a = at(result.rows, 0).estimate;
  const b = at(result.rows, 1).estimate;
  assert.equal(b.effectiveBatch, a.effectiveBatch);
  assert.equal(b.nominalTokens, 65_536);
  assert.equal(b.components.activations, 4_294_967_296);
  assert.equal(difference(result, 2, "resident").delta, 0);
  assert.equal(difference(result, 2, "update").delta, 0);
});

test("P9-06/07: segment recovery, equivalent small-layout strategies, and accumulation only", () => {
  const result = measure();
  assert.equal(difference(result, 4, "activations").delta, -2_818_572_288);
  assert.equal(difference(result, 7, "activations").delta, 369_098_752);
  const small = createAdapterSequenceSource(
    "small-mha-v1",
    defaultAdapterPlan("small-mha-v1", "lora"),
    source.budget,
  );
  const strategies = measure([node(1), { ...node(1), activation: "segment4" }], small);
  assert.deepEqual(
    strategies.rows.map(({ estimate }) => estimate.activationSlots),
    [2, 2],
  );
  assert.equal(difference(strategies, 2, "activations").delta, 0);
  assert.equal(difference(strategies, 2, "peakBytes").delta, 0);
  assert.equal(at(strategies.rows, 1).previous?.inputChanges.length, 1);
  const duplicate = measure([node(4), node(5), node(5)]);
  for (const row of duplicate.rows.slice(1)) {
    assert.ok(row.previous);
    assert.ok(row.previous.comparison.every(({ delta }) => delta === 0));
  }
  assert.equal(at(duplicate.rows, 1).previous?.inputChanges.length, 1);
  assert.equal(at(duplicate.rows, 2).previous?.inputChanges.length, 0);
  assert.deepEqual(
    duplicate.rows.map(({ estimate: x }) => [x.effectiveBatch, x.nominalTokens]),
    [
      [8, 32_768],
      [32, 131_072],
      [32, 131_072],
    ],
  );
});

test("P9-08: distinguish exact budget from each single-byte side", () => {
  for (const [budget, status, margin, kind] of [
    [budgetAt(peak1), "exact-budget", 0, "all-within"],
    [budgetAt(peak1, 1), "over-budget", -1, "starts-over"],
    [budgetAt(peak1 + 1), "within-budget", 1, "all-within"],
  ] as const) {
    const result = measure([node(1)], budget);
    assert.equal(at(result.rows, 0).estimate.status, status);
    assert.equal(at(result.rows, 0).estimate.marginBytes, margin);
    assert.equal(result.first.kind, kind);
    if (margin < 0) assert.equal(result.first.excessBytes, 1);
  }
  const afterExact = measure([node(1), node(2)], budgetAt(peak1));
  assert.equal(afterExact.first.kind, "first-over");
  assert.deepEqual(afterExact.transitions, [{ fromIndex: 1, toIndex: 2, kind: "over" }]);
});

test("P9-09: unknowns preserve ordering and interrupt only adjacent crossings", () => {
  const early = measure([node(1), unknown(2), ...nodes.slice(2)]);
  assert.equal(early.first.kind, "first-uncertain");
  assert.equal(early.first.firstUnknownIndex, 2);
  assert.equal(early.first.firstOverIndex, 3);
  assert.equal(early.first.excessBytes, 162_013_184);
  assert.deepEqual(early.transitions, [
    { fromIndex: 3, toIndex: 4, kind: "recovered" },
    { fromIndex: 6, toIndex: 7, kind: "over" },
  ]);
  const value = at(early.rows, 1).estimate;
  assert.equal(value.forwardBackward.bytes, null);
  assert.equal(value.peakBytes, null);
  assert.equal(value.marginBytes, null);
  assert.equal(value.lowerBoundBytes, lower1);
  assert.equal(value.update.bytes, 3_695_714_304);
  const late = measure([...nodes.slice(0, 3), unknown(4), ...nodes.slice(4)]);
  assert.equal(late.first.kind, "first-over");
  assert.equal(late.first.firstOverIndex, 3);
  assert.equal(late.first.firstUnknownIndex, 4);
  assert.deepEqual(late.transitions, [
    { fromIndex: 2, toIndex: 3, kind: "over" },
    { fromIndex: 6, toIndex: 7, kind: "over" },
  ]);
  for (const items of [
    [unknown(1), unknown(2)],
    [node(1), unknown(2)],
  ]) {
    const result = measure(items);
    assert.equal(result.first.kind, "insufficient-evidence");
    assert.equal(result.first.firstUnknownIndex, items[0]?.activation === null ? 1 : 2);
    assert.equal(result.first.firstOverIndex, null);
    assert.deepEqual(result.transitions, []);
  }
  assert.deepEqual(measure([node(3), unknown(2), node(1)]).transitions, []);
});

test("P9-10: only strictly greater lower bounds prove an overage", () => {
  const equal = measure([unknown(1)], budgetAt(lower1));
  assert.equal(equal.first.kind, "insufficient-evidence");
  const one = measure([unknown(1)], budgetAt(lower1 - 1));
  assert.equal(one.first.kind, "starts-over");
  assert.equal(one.first.excessBytes, 1);
  assert.equal(one.first.excessIsLowerBound, true);
  assert.equal(at(one.rows, 0).estimate.status, "at-least-over-budget");
  assert.equal(at(one.rows, 0).estimate.minimumExcessBytes, 1);
  assert.equal(at(one.rows, 0).estimate.marginBytes, null);
  assert.equal(one.maximum.peakBytes, null);
  const lora = createAdapterSequenceSource(
    "wide-gqa-v1",
    defaultAdapterPlan("wide-gqa-v1", "lora"),
    source.budget,
  );
  const result = measure([unknown(1)], lora);
  assert.equal(result.first.kind, "starts-over");
  assert.equal(result.first.excessBytes, 3_928_498_176);
  assert.equal(result.maximum.lowerBoundBytes, 11_981_561_856);
});

test("P9-11: isolated missing components preserve other stage evidence and null deltas", () => {
  for (const [override, key, stage, knownStage, knownBytes] of [
    [{ forwardWorkspaceMiB: null }, "forwardWorkspace", "forwardBackward", "update", 3_695_714_304],
    [{ updateWorkspaceMiB: null }, "updateWorkspace", "update", "forwardBackward", peak1],
    [{ dequantization: null }, "dequantization", "forwardBackward", "update", 3_695_714_304],
  ] as const) {
    const src = createAdapterSequenceSource(
      source.layoutId,
      { ...source.plan, ...override },
      source.budget,
    );
    const result = measure([node(1), node(2)], src);
    const estimate = at(result.rows, 0).estimate;
    assert.deepEqual(estimate.unknowns, [key]);
    assert.deepEqual(estimate[stage].unknowns, [key]);
    assert.equal(estimate[stage].bytes, null);
    assert.equal(estimate[knownStage].bytes, knownBytes);
    assert.equal(difference(result, 2, key).delta, null);
    assert.deepEqual(difference(result, 2, key).unknowns, [key]);
    assert.equal(difference(result, 2, "marginBytes").delta, null);
    assert.equal(difference(result, 2, "resident").delta, 0);
  }
  const zero = createAdapterSequenceSource(
    source.layoutId,
    { ...source.plan, forwardWorkspaceMiB: 0, updateWorkspaceMiB: 0 },
    source.budget,
  );
  assert.equal(at(measure([node(1)], zero).rows, 0).estimate.components.updateWorkspace, 0);
});

test("P9-12: stage switch, exact phase tie, and update alone beyond budget", () => {
  const src = createAdapterSequenceSource(
    source.layoutId,
    { ...source.plan, updateWorkspaceMiB: 2048 },
    source.budget,
  );
  const switched = measure([node(3), node(4)], src);
  assert.deepEqual(
    switched.rows.map(({ estimate: x }) => x.dominantStage),
    ["forward-backward", "update"],
  );
  assert.ok(switched.rows.every(({ estimate: x }) => x.update.bytes === 5_708_980_224));
  assert.equal(difference(switched, 2, "forwardBackward").delta, -2_818_572_288);
  assert.equal(difference(switched, 2, "peakBytes").delta, -2_506_096_640);
  assert.equal(at(switched.rows, 1).estimate.marginBytes, 2_344_083_456);
  const tieSource = createAdapterSequenceSource(
    source.layoutId,
    { ...defaultAdapterPlan(source.layoutId, "lora"), updateWorkspaceMiB: 768 },
    { capacityBytes: 16 * GIB, reservedBytes: 512 * MIB, otherBytes: 0 },
  );
  const tie = at(measure([node(1)], tieSource).rows, 0).estimate;
  assert.equal(tie.dominantStage, "both");
  assert.equal(tie.peakBytes, 12_518_432_768);
  assert.equal(tie.peakBytes, tie.forwardBackward.bytes);
  assert.equal(tie.peakBytes, tie.update.bytes);
  const updateOver = createAdapterSequenceSource(src.layoutId, src.plan, {
    capacityBytes: 5_708_980_223,
    reservedBytes: 0,
    otherBytes: 0,
  });
  const result = measure([unknown(1), node(1), node(4)], updateOver);
  assert.equal(result.first.kind, "starts-over");
  assert.equal(result.first.excessBytes, 1);
  assert.equal(result.first.excessIsLowerBound, true);
  assert.deepEqual(
    result.rows.map(({ estimate: x }) => x.status),
    ["at-least-over-budget", "over-budget", "over-budget"],
  );
  assert.deepEqual(result.transitions, []);
});

test("P9-13: retain all maxima and only claim a lower bound when any peak is unknown", () => {
  const tied = measure([node(7), node(1), node(7), node(7)]);
  assert.equal(tied.first.kind, "starts-over");
  assert.deepEqual(tied.maximum.peakIndexes, [1, 3, 4]);
  assert.deepEqual(tied.maximum.lowerBoundIndexes, [1, 3, 4]);
  assert.equal(difference(tied, 4, "peakBytes").delta, 0);
  const previous = at(tied.rows, 1).previous;
  assert.ok(previous);
  for (const item of previous.comparison) {
    const reverse = difference(tied, 3, item.field);
    assert.equal(reverse.left, item.right);
    assert.equal(reverse.right, item.left);
    assert.ok(item.delta !== null);
    assert.equal(reverse.delta, item.delta === 0 ? 0 : -item.delta);
  }
  const mixed = measure([node(7), unknown(2), node(7)]);
  assert.equal(mixed.maximum.peakBytes, null);
  assert.equal(mixed.maximum.minimumMarginBytes, null);
  assert.deepEqual(mixed.maximum.peakIndexes, []);
  assert.equal(mixed.maximum.lowerBoundBytes, 8_349_294_592);
  assert.deepEqual(mixed.maximum.lowerBoundIndexes, [1, 3]);
  assert.equal(difference(mixed, 2, "peakBytes").delta, null);
  assert.equal(difference(mixed, 3, "peakBytes").delta, null);
  assert.deepEqual(difference(mixed, 2, "peakBytes").unknowns, ["activations"]);
});

test("P10-01: creation validates the detached named snapshot and copies targets", () => {
  const inheritedPlan = Object.create(source.plan) as typeof source.plan;
  const inheritedBudget = Object.create(source.budget) as typeof source.budget;
  const created = createAdapterSequenceSource(source.layoutId, inheritedPlan, inheritedBudget);
  assert.deepEqual(created, source);
  assert.notEqual(created.plan.targets, source.plan.targets);
  inheritedBudget.capacityBytes = 1;
  inheritedPlan.targets = [];
  assert.deepEqual(measure(nodes, created), measure());
  const targets = [...source.plan.targets];
  const ordinary = createAdapterSequenceSource(
    source.layoutId,
    { ...source.plan, targets },
    source.budget,
  );
  targets.length = 0;
  assert.deepEqual(ordinary, source);
  const budget = { ...source.budget };
  let reads = 0;
  Object.defineProperty(budget, "capacityBytes", {
    get: () => (++reads === 1 ? source.budget.capacityBytes : undefined),
  });
  const once = createAdapterSequenceSource(source.layoutId, source.plan, budget);
  assert.equal(reads, 1);
  assert.deepEqual(once, source);
  assert.throws(
    () =>
      createAdapterSequenceSource(source.layoutId, source.plan, {
        ...source.budget,
        capacityBytes: NaN,
      }),
    { name: "AdapterInputError", field: "capacityBytes" },
  );
});
