import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultAdapterPlan, MIB } from "../src/adapter-memory.ts";
import {
  createAdapterSequenceSource,
  defaultAdapterSequence,
  estimateAdapterSequence,
} from "../src/adapter-sequence.ts";
import {
  estimateAdapterTransition,
  parseTransitionScratch,
  TRANSITION_ORDERS,
} from "../src/adapter-transition.ts";

const { source, nodes } = defaultAdapterSequence();
function item<T>(xs: readonly T[], n: number) {
  const x = xs[n];
  assert.ok(x !== undefined);
  return x;
}
const node = (n: number) => item(nodes, n - 1);
const pair = [node(5), node(6)];
const edge = (s: number | null, src = source, ns = pair) =>
  item(estimateAdapterTransition(src, ns, s).boundaries, 0);
const atBudget = (capacityBytes: number) =>
  createAdapterSequenceSource(source.layoutId, source.plan, {
    capacityBytes,
    reservedBytes: 0,
    otherBytes: 0,
  });
const withPlan = (overrides: Partial<typeof source.plan>) =>
  createAdapterSequenceSource(source.layoutId, { ...source.plan, ...overrides }, source.budget);
const nodePosition = (index: number) => ({ kind: "node", index });
const edgePosition = (fromIndex: number, toIndex: number) => ({
  kind: "transition",
  fromIndex,
  toIndex,
});
const endpoints = [5_396_504_576, 7_980_195_840];

test("P10-02/03: preserve steady contract; every actual adjacency, one to sixteen", () => {
  const original = structuredClone({ source, nodes });
  const whole = estimateAdapterTransition(source, nodes, 320);
  assert.deepEqual(whole.sequence, estimateAdapterSequence(source, nodes));
  assert.deepEqual({ source, nodes }, original);
  const single = estimateAdapterTransition(source, [node(5)], null);
  assert.deepEqual(single.boundaries, []);
  for (const order of TRANSITION_ORDERS) {
    assert.equal(single.paths[order].positions.length, 1);
    assert.equal(single.paths[order].maximum.peakBytes, endpoints[0]);
  }
  const repeats = Array.from({ length: 16 }, (_, i) => ({
    ...node(1),
    gradientAccumulation: i < 2 ? 8 : i + 8,
  }));
  const repeated = estimateAdapterTransition(source, repeats, 0);
  assert.deepEqual(repeated.sequence.transitions, []);
  assert.equal(repeated.boundaries.length, 15);
  assert.equal(repeated.paths["release-first"].positions.length, 31);
  assert.deepEqual(
    repeated.boundaries.map((x) => [x.fromIndex, x.toIndex]),
    repeats.slice(1).map((_, i) => [i + 1, i + 2]),
  );
  assert.equal(repeated.paths["allocate-first"].first.kind, "all-within");
  for (const rejected of [[], [...repeats, node(1)]])
    assert.throws(() => estimateAdapterTransition(source, rejected, 0), { field: "nodes" });
  assert.throws(() => estimateAdapterTransition(source, [{ ...node(1), microBatch: 0 }], 0), {
    field: "nodes[1].microBatch",
  });
});

test("P10-04: scratch has strict range and explicit unknown", () => {
  for (const invalid of [undefined, "", "320", -1, 1.2, 16_385, NaN, Infinity, -Infinity]) {
    assert.throws(() => edge(invalid as number), { field: "scratchMiB" });
  }
  for (const invalid of ["", " ", "  ", "1e2", "-1", "1.2", "16385", "Infinity"])
    assert.throws(() => parseTransitionScratch(invalid), { field: "scratchMiB" });
  assert.equal(parseTransitionScratch("0"), 0);
  assert.equal(parseTransitionScratch("16384"), 16_384);
  assert.equal(edge(16_384).range.upperBytes, 24_935_669_760);
  assert.equal(edge(16_384).range.lowerBytes, 24_801_452_032);
  assert.equal(edge(null).range.upperBytes, null);
});

test("P10-05/06: lifecycle five exact steps independently derived", () => {
  const out = estimateAdapterTransition(source, pair, 320);
  const boundary = item(out.boundaries, 0);
  const release = boundary.orders["release-first"],
    allocate = boundary.orders["allocate-first"];
  assert.deepEqual([boundary.source.peakBytes, boundary.target.peakBytes], endpoints);
  assert.deepEqual(
    release.steps.map((s) => s.bytes),
    [3_695_714_304, 4_031_258_624, 3_897_040_896, 7_957_127_168, 7_621_582_848],
  );
  assert.deepEqual(
    allocate.steps.map((s) => s.bytes),
    [3_695_714_304, 4_031_258_624, 8_091_344_896, 7_957_127_168, 7_621_582_848],
  );
  const [r, w, a, s] = ["resident", "old-workspace", "new-activation", "scratch"];
  assert.deepEqual(
    release.steps.map((step) => step.objects.map((x) => x.kind)),
    [
      [r, w],
      [r, w, s],
      [r, s],
      [r, a, s],
      [r, a],
    ],
  );
  assert.deepEqual(
    allocate.steps.map((step) => step.objects.map((x) => x.kind)),
    [
      [r, w],
      [r, w, s],
      [r, w, a, s],
      [r, a, s],
      [r, a],
    ],
  );
  assert.deepEqual(
    allocate.steps.map((s) => s.operation),
    [
      "enter",
      "allocate-scratch",
      "allocate-new-activation",
      "release-old-workspace",
      "release-scratch",
    ],
  );
  assert.deepEqual(release.peakSteps, [3]);
  assert.deepEqual(allocate.peakSteps, [2]);
  assert.equal(release.local.peakBytes, endpoints[1]);
  assert.equal(allocate.local.peakBytes, 8_091_344_896);
  assert.equal(allocate.onlyTransitionOver, true);
  assert.equal(release.onlyTransitionOver, false);
  assert.equal(allocate.minimumExcessBytes, null);
  assert.equal(allocate.marginBytes, -38_281_216);
});

test("P10-07: four sandboxes, distinguish window and full-path difference", () => {
  const expected = [
    [0, 7_621_582_848, 7_755_800_576, 431_480_832, 297_263_104, "both-within", 0],
    [256, 7_890_018_304, 8_024_236_032, 163_045_376, 28_827_648, "both-within", 44_040_192],
    [320, 7_957_127_168, 8_091_344_896, 95_936_512, -38_281_216, "order-dependent", 111_149_056],
    [448, 8_091_344_896, 8_225_562_624, -38_281_216, -172_498_944, "both-over", 134_217_728],
  ] as const;
  for (const [s, l, h, lm, hm, status, pathDiff] of expected) {
    const out = estimateAdapterTransition(source, pair, s);
    const { range, orders } = item(out.boundaries, 0);
    assert.deepEqual(range, { lowerBytes: l, upperBytes: h, savingsBytes: 134_217_728, status });
    assert.deepEqual(
      [orders["release-first"].marginBytes, orders["allocate-first"].marginBytes],
      [lm, hm],
    );
    const lMax = out.paths["release-first"].maximum.peakBytes;
    const hMax = out.paths["allocate-first"].maximum.peakBytes;
    assert.ok(lMax !== null && hMax !== null);
    assert.equal(hMax - lMax, pathDiff);
  }
});

test("P10-08: directed target activation; g does not affect allocation; small layouts LoRA and QLoRA", () => {
  const reverse = edge(320, source, [node(6), node(5)]);
  assert.deepEqual(reverse.range, {
    lowerBytes: 5_373_435_904,
    upperBytes: 5_507_653_632,
    savingsBytes: 134_217_728,
    status: "both-within",
  });
  assert.deepEqual(
    edge(320, source, [node(5), { ...node(6), gradientAccumulation: 1 }]).range,
    edge(320).range,
  );
  for (const [method, resident, l, h] of [
    ["lora", 1_230_080, 470_992_128, 473_089_280],
    ["qlora", 728_320, 470_490_368, 472_587_520],
  ] as const) {
    const base = defaultAdapterPlan("small-mha-v1", method);
    const mini = createAdapterSequenceSource("small-mha-v1", base, source.budget);
    const small = edge(320, mini, [
      { ...node(1), activation: "layerwise" },
      { ...node(1), microBatch: 2, activation: "segment4" },
    ]);
    assert.deepEqual([small.range.lowerBytes, small.range.upperBytes], [l, h]);
    const live = item(small.orders["allocate-first"].steps, 2).objects;
    assert.deepEqual(
      live.map((x) => x.bytes),
      [resident, 128 * MIB, 2_097_152, 320 * MIB],
    );
  }
});

test("P10-09: zero workspace, maximizer before release, and tied peaks", () => {
  const rev = [node(6), node(5)];
  const zero = edge(320, withPlan({ updateWorkspaceMiB: 0 }), rev);
  assert.equal(zero.range.savingsBytes, 0);
  assert.deepEqual(zero.orders["allocate-first"].peakSteps, [2, 3]);
  const big = edge(320, withPlan({ updateWorkspaceMiB: 2048 }), rev);
  assert.deepEqual(
    [big.range.lowerBytes, big.range.upperBytes, big.range.savingsBytes],
    [6_044_524_544, 7_520_919_552, 1_476_395_008],
  );
  assert.deepEqual(big.orders["release-first"].peakSteps, [1]);
  assert.deepEqual(
    edge(320, withPlan({ updateWorkspaceMiB: 1408 }), rev).orders["release-first"].peakSteps,
    [1, 3],
  );
  assert.deepEqual(edge(0).orders["release-first"].peakSteps, [3, 4]);
});

test("P10-10: exact edge budget ±1 B for both orders; endpoint remains independent", () => {
  for (const [order, peak] of [
    ["release-first", 7_957_127_168],
    ["allocate-first", 8_091_344_896],
  ] as const) {
    for (const [delta, status] of [
      [-1, "over-budget"],
      [0, "exact-budget"],
      [1, "within-budget"],
    ] as const) {
      const b = edge(320, atBudget(peak + delta));
      assert.equal(b.orders[order].status, status);
      assert.equal(b.orders[order].marginBytes, delta);
      assert.equal(b.target.status, order === "release-first" ? "over-budget" : "within-budget");
    }
  }
});

test("P10-11: unknown scratch reports lower bound, no fabricated upper/difference or exact gap", () => {
  for (const [delta, status] of [
    [0, "insufficient-evidence"],
    [-1, "at-least-over-budget"],
  ] as const) {
    const b = edge(null, atBudget(7_755_800_576 + delta));
    assert.deepEqual(b.range, {
      lowerBytes: null,
      upperBytes: null,
      savingsBytes: null,
      status: "insufficient-evidence",
    });
    const a = b.orders["allocate-first"];
    assert.deepEqual(
      [a.peakBytes, a.lowerBoundBytes, a.marginBytes, a.minimumExcessBytes, a.status],
      [null, 7_755_800_576, null, delta === -1 ? 1 : null, status],
    );
    assert.deepEqual(
      a.steps.map((s) => s.bytes),
      [3_695_714_304, null, null, null, 7_621_582_848],
    );
    assert.equal(b.target.status, "over-budget");
  }
  const small = createAdapterSequenceSource(
    "small-mha-v1",
    { ...defaultAdapterPlan("small-mha-v1", "lora"), forwardWorkspaceMiB: 0 },
    { capacityBytes: 135_447_808, reservedBytes: 0, otherBytes: 0 },
  );
  const b = edge(null, small, [node(1), { ...node(1), microBatch: 2, activation: "segment4" }]);
  assert.equal(b.source.status, "exact-budget");
  assert.equal(b.target.status, "exact-budget");
  assert.equal(b.orders["release-first"].status, "insufficient-evidence");
  assert.equal(b.orders["allocate-first"].minimumExcessBytes, 2_097_152);
  assert.equal(b.orders["allocate-first"].onlyTransitionOver, true);
  assert.equal(b.range.status, "insufficient-evidence");
});

test("P10-12: unknown propagates only when object is alive and used; source and target stay independent", () => {
  const w = edge(320, withPlan({ updateWorkspaceMiB: null }));
  assert.deepEqual(
    w.orders["release-first"].steps.map((s) => s.bytes),
    [null, null, 3_897_040_896, 7_957_127_168, 7_621_582_848],
  );
  assert.deepEqual(
    w.orders["allocate-first"].steps.map((s) => s.bytes),
    [null, null, null, 7_957_127_168, 7_621_582_848],
  );
  assert.equal(w.orders["allocate-first"].lowerBoundBytes, 7_957_127_168);
  assert.equal(item(item(w.orders["allocate-first"].steps, 2).objects, 1).sourceIndex, 1);
  const a = edge(320, source, [node(5), { ...node(6), activation: null }]);
  assert.deepEqual(
    a.orders["release-first"].steps.map((s) => s.bytes),
    [3_695_714_304, 4_031_258_624, 3_897_040_896, null, null],
  );
  assert.equal(a.orders["release-first"].lowerBoundBytes, 4_031_258_624);
  assert.equal(item(item(a.orders["allocate-first"].steps, 2).objects, 2).sourceIndex, 2);
  const old = edge(320, source, [{ ...node(5), activation: null }, node(6)]);
  assert.equal(old.source.peakBytes, null);
  assert.equal(old.orders["allocate-first"].onlyTransitionOver, false);
  for (const b of [
    old,
    edge(320, withPlan({ dequantization: null })),
    edge(320, withPlan({ forwardWorkspaceMiB: null })),
  ]) {
    assert.equal(b.source.peakBytes, null);
    assert.deepEqual(b.range, edge(320).range);
    assert.equal(b.orders["release-first"].local.peakBytes, null);
  }
  const low = edge(null, atBudget(7_621_582_847));
  assert.equal(low.range.status, "both-over");
  assert.equal(low.range.upperBytes, null);
});

test("P10-13/14: ordered location, incomplete prefixes, later unknown, all maximum ties", () => {
  const whole = estimateAdapterTransition(source, nodes, 320);
  assert.equal(whole.sequence.first.firstOverIndex, 3);
  for (const order of TRANSITION_ORDERS)
    assert.deepEqual(whole.paths[order].first.firstOver, edgePosition(2, 3));
  assert.deepEqual(whole.paths["release-first"].maximum.peakPositions, [nodePosition(7)]);
  assert.equal(whole.paths["release-first"].maximum.peakBytes, 8_349_294_592);
  assert.deepEqual(whole.paths["allocate-first"].maximum.peakPositions, [edgePosition(6, 7)]);
  assert.equal(whole.paths["allocate-first"].maximum.peakBytes, 8_460_443_648);
  const extract = estimateAdapterTransition(source, pair, 320);
  assert.deepEqual(extract.paths["allocate-first"].first.firstOver, edgePosition(1, 2));
  assert.equal(extract.paths["release-first"].first.kind, "all-within");
  assert.equal(
    estimateAdapterTransition(atBudget(1), nodes, 320).paths["allocate-first"].first.kind,
    "starts-over",
  );
  const early = estimateAdapterTransition(
    source,
    nodes.map((n, i) => (i === 1 ? { ...n, activation: null } : n)),
    320,
  );
  const late = estimateAdapterTransition(
    source,
    nodes.map((n, i) => (i === 6 ? { ...n, activation: null } : n)),
    320,
  );
  for (const order of TRANSITION_ORDERS) {
    assert.equal(early.paths[order].first.kind, "first-uncertain");
    assert.deepEqual(early.paths[order].first.firstUnknown, edgePosition(1, 2));
    assert.deepEqual(early.paths[order].first.firstOver, edgePosition(2, 3));
    assert.equal(late.paths[order].first.kind, "first-over");
    assert.equal(late.paths[order].maximum.peakBytes, null);
    assert.deepEqual(late.paths[order].maximum.peakPositions, []);
  }
  assert.equal(late.paths["release-first"].maximum.lowerBoundBytes, 8_215_076_864);
  assert.deepEqual(late.paths["release-first"].maximum.lowerBoundPositions, [nodePosition(3)]);
  assert.equal(late.paths["allocate-first"].maximum.lowerBoundBytes, 8_326_225_920);
  assert.deepEqual(late.paths["allocate-first"].maximum.lowerBoundPositions, [edgePosition(2, 3)]);
  const ties = estimateAdapterTransition(source, [...pair, node(6)], 320);
  assert.deepEqual(ties.paths["release-first"].maximum.peakPositions, [
    nodePosition(2),
    nodePosition(3),
  ]);
  assert.deepEqual(ties.paths["allocate-first"].maximum.peakPositions, [
    edgePosition(1, 2),
    edgePosition(2, 3),
  ]);
  const small = createAdapterSequenceSource(
    "small-mha-v1",
    {
      ...defaultAdapterPlan("small-mha-v1", "lora"),
      forwardWorkspaceMiB: 0,
      updateWorkspaceMiB: 0,
    },
    source.budget,
  );
  const all = estimateAdapterTransition(small, [node(1), node(1)], 0);
  for (const order of TRANSITION_ORDERS)
    assert.deepEqual(all.paths[order].maximum.peakPositions, [
      nodePosition(1),
      edgePosition(1, 2),
      nodePosition(2),
    ]);
});
