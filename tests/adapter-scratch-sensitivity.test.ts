import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { defaultAdapterPlan } from "../src/adapter-memory.ts";
import {
  analyzeAdapterScratchSensitivity as analyze,
  previewAdapterScratchSensitivity as preview,
} from "../src/adapter-scratch-sensitivity.ts";
import {
  type AdapterSequenceNode,
  type AdapterSequenceSource,
  defaultAdapterSequence,
} from "../src/adapter-sequence.ts";
import {
  type AdapterTransitionEstimate,
  estimateAdapterTransition,
  type TransitionPosition,
} from "../src/adapter-transition.ts";

const M = 1_048_576;
const END = 16_384;
const B = 8_053_063_680;
const C = 7_980_195_840;
const RELEASE_BASE = 7_621_582_848;
const ALLOCATE_BASE = 7_755_800_576;
const orders = ["release-first", "allocate-first"] as const;
const full = { kind: "full" } as const;
const adjacent = { kind: "adjacent", toIndex: 6 } as const;
type Scope = typeof full | { kind: "adjacent"; toIndex: number };
type Analysis = ReturnType<typeof analyze>;

const { source, nodes } = defaultAdapterSequence();
const node = (index: number) => nodes[index - 1];
const n = (index: number): TransitionPosition => ({ kind: "node", index });
const t = (fromIndex: number, toIndex: number): TransitionPosition => ({
  kind: "transition",
  fromIndex,
  toIndex,
});
const atBudget = (capacityBytes: number, src = source): AdapterSequenceSource => ({
  ...src,
  budget: { capacityBytes, reservedBytes: 0, otherBytes: 0 },
});
const withPlan = (overrides: Partial<typeof source.plan>): AdapterSequenceSource => ({
  ...source,
  plan: { ...source.plan, ...overrides },
});

function remapOldResult(result: AdapterTransitionEstimate, offset: number) {
  function position(value: TransitionPosition | null): void {
    if (value === null) return;
    if (value.kind === "node") value.index += offset;
    else {
      value.fromIndex += offset;
      value.toIndex += offset;
    }
  }
  for (const boundary of result.boundaries) {
    boundary.fromIndex += offset;
    boundary.toIndex += offset;
    // Phase 10 shares object instances across steps and orders, so adjust each origin once.
    const objects = new Set(
      orders.flatMap((order) => boundary.orders[order].steps.flatMap((step) => step.objects)),
    );
    for (const object of objects) if (object.sourceIndex !== null) object.sourceIndex += offset;
  }
  for (const { positions, first, maximum } of Object.values(result.paths)) {
    // The Phase 10 first and maximum entries refer to the same position objects.
    const allPositions = new Set([
      ...positions.map((x) => x.position),
      first.firstOver,
      first.firstUnknown,
      ...maximum.peakPositions,
      ...maximum.lowerBoundPositions,
    ]);
    for (const value of allPositions) position(value);
  }
  return result;
}

function point(
  scratch: number,
  src = source,
  ns: readonly AdapterSequenceNode[] = nodes,
  scope: Scope = adjacent,
) {
  // Phase 10 precedes the sensitivity feature and calculates complete per-step bills.
  // Evaluating exactly two sliced rows keeps external stable nodes from leaking into this oracle.
  const result = preview(src, ns, scope, scratch);
  const original = estimateAdapterTransition(src, ns, scratch);
  const old =
    scope.kind === "full"
      ? original
      : remapOldResult(
          estimateAdapterTransition(src, ns.slice(scope.toIndex - 2, scope.toIndex), scratch),
          scope.toIndex - 2,
        );
  // Adjacent bills appear over the full unchanged sequence, not a replacement sequence.
  assert.deepEqual(result, { ...old, sequence: original.sequence });
  return result;
}

type Status = Analysis["intervals"][number]["release-first"];
function interval(fromMiB: number, toMiB: number, release: Status, allocate: Status) {
  return { fromMiB, toMiB, "release-first": release, "allocate-first": allocate };
}

function assertIntervals(analysis: Analysis, expected: Analysis["intervals"]) {
  assert.deepEqual(analysis.intervals, expected);
  let next = 0;
  let previous: Status[] = [];
  for (const part of analysis.intervals) {
    assert.equal(part.fromMiB, next);
    assert.ok(Number.isInteger(part.toMiB) && part.toMiB >= part.fromMiB && part.toMiB <= END);
    const statuses = orders.map((order) => part[order]);
    assert.notDeepEqual(statuses, previous);
    assert.notDeepEqual(statuses, ["over", "within"]);
    previous = statuses;
    next = part.toMiB + 1;
  }
  assert.equal(next, END + 1);
}

function assertLimits(
  actual: Analysis["orders"][(typeof orders)[number]],
  classification: Analysis["orders"][(typeof orders)[number]]["classification"],
  max: number | null,
  over: number | null,
  guaranteed: number | null = null,
  domainLimited = false,
) {
  assert.deepEqual(
    [
      actual.classification,
      actual.maxFeasibleMiB,
      actual.minOverMiB,
      actual.guaranteedOverFromMiB,
      actual.domainLimited,
    ],
    [classification, max, over, guaranteed, domainLimited],
  );
}

const segment = (
  fromMiB: number,
  toMiB: number,
  kind: Analysis["orders"]["release-first"]["dominance"][number]["kind"],
  positions: TransitionPosition[],
) => ({ fromMiB, toMiB, kind, positions });

test("P11-02: seven nodes and original 5→6 are distinct; maximum is not first over", () => {
  const a = analyze(source, nodes);
  assert.equal(a.ruleId, "adapter-scratch-sensitivity-v1");
  assert.equal(a.budgetBytes, B);
  assert.equal(a.maxMiB, END);
  assert.deepEqual(a.scope, full);
  assert.equal(a.upperDifferenceMiB, null);
  for (const order of orders) {
    assertLimits(a.orders[order], "none-within", null, 0);
    assert.deepEqual(a.orders[order].stable.peakPositions, [n(7)]);
    assert.deepEqual(a.orders[order].cut?.peakPositions, [t(6, 7)]);
    const zero = point(0, source, nodes, full).paths[order];
    assert.deepEqual(zero.first.firstOver, n(3));
    assert.equal(zero.first.excessBytes, 162_013_184);
    assert.equal(zero.maximum.peakBytes, 8_349_294_592);
    assert.deepEqual(zero.maximum.peakPositions, [n(7)]);
  }
  assertIntervals(a, [interval(0, END, "over", "over")]);
  const s320 = point(320, source, nodes, full);
  for (const order of orders) assert.deepEqual(s320.paths[order].first.firstOver, t(2, 3));
  assert.deepEqual(s320.paths["release-first"].maximum.peakPositions, [n(7)]);
  assert.equal(s320.paths["release-first"].maximum.peakBytes, 8_349_294_592);
  assert.deepEqual(s320.paths["allocate-first"].maximum.peakPositions, [t(6, 7)]);
  assert.equal(s320.paths["allocate-first"].maximum.peakBytes, 8_460_443_648);

  const local = analyze(source, nodes, adjacent);
  assert.deepEqual(local.scope, adjacent);
  const originalPositions = [n(5), t(5, 6), n(6)];
  const localPreview = point(320);
  assert.equal(localPreview.sequence.rows.length, 7);
  assert.deepEqual(
    localPreview.sequence.rows
      .slice(4, 6)
      .map((row) => [
        row.index,
        row.node.microBatch,
        row.node.sequenceLength,
        row.node.gradientAccumulation,
        row.node.activation,
      ]),
    [
      [5, 4, 4096, 8, "segment4"],
      [6, 11, 4096, 8, "segment4"],
    ],
  );
  assert.deepEqual(
    localPreview.paths["release-first"].positions.map((x) => x.position),
    originalPositions,
  );
  assert.deepEqual(localPreview.paths["allocate-first"].first.firstOver, t(5, 6));
  assert.equal(localPreview.paths["release-first"].first.kind, "all-within");
});

test("P11-03: single node statuses, original adjacent indexes, maximum path length and validation", () => {
  const singleCases = [
    {
      row: node(6),
      classification: "all-within",
      max: END,
      over: null,
      status: "within",
      bytes: C,
    },
    {
      row: node(3),
      classification: "none-within",
      max: null,
      over: 0,
      status: "over",
      bytes: 8_215_076_864,
    },
    {
      row: { ...node(6), activation: null },
      classification: "insufficient",
      max: null,
      over: null,
      status: "unknown",
      bytes: null,
    },
  ] as const;
  for (const { row, classification, max, over, status, bytes } of singleCases) {
    const a = analyze(source, [row]);
    assertIntervals(a, [interval(0, END, status, status)]);
    for (const order of orders) {
      assertLimits(a.orders[order], classification, max, over);
      assert.equal(a.orders[order].cut, null);
      assert.equal(a.orders[order].stable.peakBytes, bytes);
      assert.ok(
        a.orders[order].dominance.every(({ kind }) => kind === "stable" || kind === "unknown"),
      );
    }
    for (const s of [0, END]) {
      const p = point(s, source, [row], full);
      assert.deepEqual(p.boundaries, []);
      assert.deepEqual(
        p.paths["release-first"].positions.map((x) => x.position),
        [n(1)],
      );
      assert.equal(p.paths["release-first"].maximum.peakBytes, bytes);
    }
  }

  const repeated = Array.from({ length: 16 }, (_, index) => ({
    ...node(1),
    gradientAccumulation: index + 1,
  }));
  const a = analyze(source, repeated);
  assert.equal(a.orders["allocate-first"].stable.peakPositions.length, 16);
  assert.equal(a.orders["allocate-first"].cut?.peakPositions.length, 15);
  const p = point(END, source, repeated, full);
  for (const order of orders) {
    assert.equal(p.paths[order].positions.length, 31);
    assert.deepEqual(p.paths[order].positions.at(-1)?.position, n(16));
  }
  assert.deepEqual(
    point(0, source, repeated, { kind: "adjacent", toIndex: 16 }).boundaries.map(
      ({ fromIndex, toIndex }) => [fromIndex, toIndex],
    ),
    [[15, 16]],
  );
  for (const invalid of [0, 1, -1, 8, 1.5, NaN, Infinity, "6", undefined]) {
    const scope = { kind: "adjacent", toIndex: invalid as number } as const;
    assert.throws(() => analyze(source, nodes, scope), { field: "scope.toIndex" });
    assert.throws(() => preview(source, nodes, scope, 0), { field: "scope.toIndex" });
  }
  assert.throws(() => analyze(source, [node(1)], { kind: "adjacent", toIndex: 2 }), {
    field: "scope.toIndex",
  });
  for (const invalid of [[], [...repeated, node(1)]]) {
    assert.throws(() => analyze(source, invalid), { field: "nodes" });
    assert.throws(() => preview(source, invalid, full, 0), { field: "nodes" });
  }
  for (const index of [2, 6]) {
    const invalid = nodes.map((row, i) => (i + 1 === index ? { ...row, microBatch: 0 } : row));
    assert.throws(() => analyze(source, invalid, adjacent), {
      field: `nodes[${index}].microBatch`,
    });
    assert.throws(() => preview(source, invalid, adjacent, 0), {
      field: `nodes[${index}].microBatch`,
    });
  }
  for (const invalid of [null, undefined, "0", -1, 1.5, END + 1, NaN, Infinity, -Infinity])
    assert.throws(() => preview(source, nodes, adjacent, invalid as number), {
      field: "scratchMiB",
    });
});

test("P11-03/17: analysis and preview do not mutate input or alias prior outputs", () => {
  const input = structuredClone({ source, nodes });
  const before = structuredClone(input);
  for (const row of input.nodes) Object.freeze(row);
  Object.freeze(input.nodes);
  Object.freeze(input.source.plan.targets);
  Object.freeze(input.source.plan);
  Object.freeze(input.source.budget);
  Object.freeze(input.source);
  const a = analyze(input.source, input.nodes, adjacent);
  const p = point(320, input.source, input.nodes);
  assert.deepEqual(input, before);
  assert.notEqual(p.sequence.source, input.source);
  assert.notEqual(p.sequence.source.plan.targets, input.source.plan.targets);
  assert.notEqual(p.sequence.source.budget, input.source.budget);
  assert.notEqual(p.sequence.rows[4].node, input.nodes[4]);
  assert.deepEqual(analyze(input.source, input.nodes, adjacent), a);
});

test("P11-04/05/17: published byte table, rational bounds, and distinct 106/128 MiB differences", () => {
  assert.equal(B - ALLOCATE_BASE, 283 * M + 516_096);
  assert.equal(B - RELEASE_BASE, 411 * M + 516_096);
  const a = analyze(source, nodes, adjacent);
  assertLimits(a.orders["allocate-first"], "bounded", 283, 284);
  assertLimits(a.orders["release-first"], "bounded", 411, 412);
  assert.equal(a.upperDifferenceMiB, 128);
  for (const [order, cut] of [
    ["release-first", RELEASE_BASE],
    ["allocate-first", ALLOCATE_BASE],
  ] as const) {
    assert.deepEqual(a.orders[order].stable, {
      peakBytes: C,
      lowerBoundBytes: C,
      peakPositions: [n(6)],
      lowerBoundPositions: [n(6)],
    });
    assert.deepEqual(a.orders[order].cut, {
      peakBytes: cut,
      lowerBoundBytes: cut,
      peakPositions: [t(5, 6)],
      lowerBoundPositions: [t(5, 6)],
    });
  }

  // Columns: S, release path peak, release margin, allocate path peak, allocate margin.
  const table = [
    [0, 7_980_195_840, 72_867_840, 7_980_195_840, 72_867_840],
    [214, 7_980_195_840, 72_867_840, 7_980_195_840, 72_867_840],
    [215, 7_980_195_840, 72_867_840, 7_981_244_416, 71_819_264],
    [283, 7_980_195_840, 72_867_840, 8_052_547_584, 516_096],
    [284, 7_980_195_840, 72_867_840, 8_053_596_160, -532_480],
    [320, 7_980_195_840, 72_867_840, 8_091_344_896, -38_281_216],
    [342, 7_980_195_840, 72_867_840, 8_114_413_568, -61_349_888],
    [343, 7_981_244_416, 71_819_264, 8_115_462_144, -62_398_464],
    [411, 8_052_547_584, 516_096, 8_186_765_312, -133_701_632],
    [412, 8_053_596_160, -532_480, 8_187_813_888, -134_750_208],
    [END, 24_801_452_032, -16_748_388_352, 24_935_669_760, -16_882_606_080],
  ] as const;
  for (const [s, rel, relMargin, alloc, allocMargin] of table) {
    assert.equal(rel, Math.max(C, RELEASE_BASE + s * M));
    assert.equal(alloc, Math.max(C, ALLOCATE_BASE + s * M));
    const p = point(s);
    assert.deepEqual(
      orders.map((order) => p.paths[order].maximum.peakBytes),
      [rel, alloc],
    );
    assert.deepEqual(
      orders.map((order) => p.paths[order].maximum.marginBytes),
      [relMargin, allocMargin],
    );
    if (s === 320) assert.equal(alloc - rel, 111_149_056);
  }
  assert.equal(106 * M, 111_149_056);
});

test("P11-06: joint integer intervals and zero update workspace", () => {
  assertIntervals(analyze(source, nodes, adjacent), [
    interval(0, 283, "within", "within"),
    interval(284, 411, "within", "over"),
    interval(412, END, "over", "over"),
  ]);
  const zero = withPlan({ updateWorkspaceMiB: 0 });
  const a = analyze(zero, nodes, adjacent);
  assertIntervals(a, [interval(0, 411, "within", "within"), interval(412, END, "over", "over")]);
  assert.equal(a.upperDifferenceMiB, 0);
  for (const order of orders) {
    assertLimits(a.orders[order], "bounded", 411, 412);
    assert.equal(a.orders[order].cut?.peakBytes, RELEASE_BASE);
  }
  for (const scratch of [0, 411, 412, END]) {
    const p = point(scratch, zero);
    assert.deepEqual(p.paths["release-first"].maximum, p.paths["allocate-first"].maximum);
    assert.equal(p.boundaries[0].range.savingsBytes, 0);
  }
});

test("P11-07: exact budget and ±1 B around the same peaks; fixed capacity debits budget once", () => {
  const exactPeak = 8_052_547_584;
  for (const [delta, status] of [
    [-1, "over-budget"],
    [0, "exact-budget"],
    [1, "within-budget"],
  ] as const) {
    const src = atBudget(exactPeak + delta);
    const a = analyze(src, nodes, adjacent);
    for (const [order, scratch] of [
      ["release-first", 411],
      ["allocate-first", 283],
    ] as const) {
      const last = scratch - Number(delta < 0);
      assertLimits(a.orders[order], "bounded", last, last + 1);
      for (const s of [scratch - 1, scratch, scratch + 1]) {
        const p = point(s, src).paths[order];
        assert.equal(p.maximum.marginBytes, delta + (scratch - s) * M);
        assert.equal(
          p.maximum.status,
          s < scratch ? "within-budget" : s > scratch ? "over-budget" : status,
        );
      }
    }
  }
  const oneByteOver = atBudget(8_053_596_159);
  for (const [order, scratch] of [
    ["release-first", 412],
    ["allocate-first", 284],
  ] as const) {
    const p = point(scratch, oneByteOver).paths[order];
    assert.equal(p.maximum.status, "over-budget");
    assert.equal(p.maximum.marginBytes, -1);
    assert.deepEqual(p.first, {
      kind: "first-over",
      firstOver: t(5, 6),
      firstUnknown: null,
      excessBytes: 1,
      excessIsLowerBound: false,
    });
  }

  const shared = {
    ...source,
    budget: {
      capacityBytes: 8 * 1_073_741_824,
      reservedBytes: 536_870_912 + 516_096,
      otherBytes: 1,
    },
  };
  const a = analyze(shared, nodes, adjacent);
  assert.equal(a.budgetBytes, exactPeak - 1);
  assertLimits(a.orders["allocate-first"], "bounded", 282, 283);
  assertLimits(a.orders["release-first"], "bounded", 410, 411);
  assert.equal(point(411, shared).paths["release-first"].maximum.marginBytes, -1);
});

test("P11-08: only 0 feasible, already over at 0, exact at 16384, and 32 GiB range truncation", () => {
  const onCut = 8_158_453_760;
  assert.equal(onCut, RELEASE_BASE + 512 * M);
  const ext = withPlan({ updateWorkspaceMiB: 512 });
  const justZero = atBudget(onCut, ext);
  const a = analyze(justZero, nodes, adjacent);
  assertLimits(a.orders["allocate-first"], "bounded", 0, 1);
  assertLimits(a.orders["release-first"], "bounded", 512, 513);
  assertIntervals(a, [
    interval(0, 0, "within", "within"),
    interval(1, 512, "within", "over"),
    interval(513, END, "over", "over"),
  ]);
  assert.equal(point(0, justZero).paths["allocate-first"].maximum.status, "exact-budget");
  assert.equal(point(1, justZero).paths["allocate-first"].first.excessBytes, M);
  const none = atBudget(onCut - 1, ext);
  assertLimits(analyze(none, nodes, adjacent).orders["allocate-first"], "none-within", null, 0);
  assert.equal(point(0, none).paths["allocate-first"].first.excessBytes, 1);

  const exactEnd = 24_935_669_760;
  assert.equal(exactEnd, ALLOCATE_BASE + END * M);
  const edge = atBudget(exactEnd);
  for (const src of [edge, atBudget(32 * 1_073_741_824)]) {
    const domain = analyze(src, nodes, adjacent);
    for (const order of orders)
      assertLimits(domain.orders[order], "all-within", END, null, null, true);
    assertIntervals(domain, [interval(0, END, "within", "within")]);
    assert.equal(domain.upperDifferenceMiB, 0);
    assert.equal(point(END - 1, src).paths["allocate-first"].maximum.status, "within-budget");
    assert.equal(
      point(END, src).paths["allocate-first"].maximum.status,
      src === edge ? "exact-budget" : "within-budget",
    );
  }
  const belowEnd = atBudget(exactEnd - 1);
  assertLimits(
    analyze(belowEnd, nodes, adjacent).orders["allocate-first"],
    "bounded",
    END - 1,
    END,
  );
  assert.equal(point(END, belowEnd).paths["allocate-first"].maximum.marginBytes, -1);
});

test("P11-09: integer ties at 214 and 342 are independent of budget crossings", () => {
  const a = analyze(source, nodes, adjacent);
  for (const [order, tie, crossing] of [
    ["allocate-first", 214, 284],
    ["release-first", 342, 412],
  ] as const) {
    assert.deepEqual(a.orders[order].dominance, [
      segment(0, tie - 1, "stable", [n(6)]),
      segment(tie, tie, "tied", [t(5, 6), n(6)]),
      segment(tie + 1, END, "transition", [t(5, 6)]),
    ]);
    for (const [s, locations, peak] of [
      [tie - 1, [n(6)], C],
      [tie, [t(5, 6), n(6)], C],
      [tie + 1, [t(5, 6)], C + M],
    ] as const) {
      const p = point(s).paths[order];
      assert.deepEqual(p.maximum.peakPositions, locations);
      assert.equal(p.maximum.peakBytes, peak);
      assert.equal(p.first.kind, "all-within");
    }
    assert.equal(a.orders[order].minOverMiB, crossing);
  }
});

test("P11-10: 512 B crossover is never rounded into a tie; transition or stable can dominate the whole domain", () => {
  const tinyLayout = "small-mha-v1";
  const tiny: AdapterSequenceSource = {
    layoutId: tinyLayout,
    plan: {
      ...defaultAdapterPlan(tinyLayout, "lora"),
      forwardWorkspaceMiB: 0,
      updateWorkspaceMiB: 0,
    },
    budget: source.budget,
  };
  const small: AdapterSequenceNode[] = [
    { ...node(1), sequenceLength: 2048, activation: "layerwise" },
    { ...node(1), sequenceLength: 2047, activation: "layerwise" },
  ];
  // Two activation slots, 128 hidden units, 2 B, microBatch=1, and resident 1,230,080 B.
  const c = 1_230_080 + 2048 * 2 * 128 * 2;
  const d = 1_230_080 + 2047 * 2 * 128 * 2;
  assert.equal(c - d, 512);
  const forwardHeavy = { ...tiny, plan: { ...tiny.plan, forwardWorkspaceMiB: END } };
  const atLeast = withPlan({ updateWorkspaceMiB: 512 });
  const dom0 = analyze(atLeast, nodes, adjacent);
  assert.deepEqual(dom0.orders["allocate-first"].dominance, [
    segment(0, END, "transition", [t(5, 6)]),
  ]);
  assert.deepEqual(point(0, atLeast).paths["allocate-first"].maximum.peakPositions, [t(5, 6)]);
  for (const order of orders) {
    const sets = analyze(tiny, small).orders[order];
    assert.equal(sets.stable.peakBytes, c);
    assert.equal(sets.cut?.peakBytes, d);
    assert.deepEqual(sets.dominance, [
      segment(0, 0, "stable", [n(1)]),
      segment(1, END, "transition", [t(1, 2)]),
    ]);
    assert.equal(point(0, tiny, small, full).paths[order].maximum.peakBytes, c);
    assert.equal(point(1, tiny, small, full).paths[order].maximum.peakBytes, d + M);
    assert.deepEqual(analyze(forwardHeavy, small).orders[order].dominance, [
      segment(0, END, "stable", [n(1)]),
    ]);
    const edge = point(END, forwardHeavy, small, full).paths[order];
    assert.equal(edge.maximum.peakBytes, c + END * M);
    assert.deepEqual(edge.maximum.peakPositions, [n(1)]);
  }
});

test("P11-11: [5,6,5,6] keeps all ties in path order and the earliest distinct exceedance", () => {
  const repeats = [node(5), node(6), node(5), node(6)];
  const a = analyze(source, repeats);
  for (const [order, tie, cut, firstOver] of [
    ["release-first", 342, RELEASE_BASE, 412],
    ["allocate-first", 214, ALLOCATE_BASE, 284],
  ] as const) {
    const p = point(tie, source, repeats, full).paths[order];
    const stablePositions = [n(2), n(4)];
    const cutPositions = [t(1, 2), t(3, 4)];
    const allPositions = [t(1, 2), n(2), t(3, 4), n(4)];
    assert.deepEqual(a.orders[order].stable.peakPositions, stablePositions);
    assert.deepEqual(a.orders[order].stable.lowerBoundPositions, stablePositions);
    assert.deepEqual(a.orders[order].cut?.peakPositions, cutPositions);
    assert.equal(a.orders[order].cut?.peakBytes, cut);
    assert.deepEqual(a.orders[order].dominance, [
      segment(0, tie - 1, "stable", stablePositions),
      segment(tie, tie, "tied", allPositions),
      segment(tie + 1, END, "transition", cutPositions),
    ]);
    assert.equal(p.maximum.peakBytes, C);
    assert.deepEqual(p.maximum.peakPositions, allPositions);
    const over = point(firstOver, source, repeats, full).paths[order];
    assert.deepEqual(over.maximum.peakPositions, cutPositions);
    assert.deepEqual(over.first.firstOver, t(1, 2));
    assert.equal(over.first.excessBytes, 532_480);
  }
});

test("P11-12: only whole known cuts or lower bounds are used for each missing component", () => {
  const targetUnknown = nodes.map((row, index) =>
    index === 5 ? { ...row, activation: null } : row,
  );
  const cutForActivation = 3_561_496_576 + 128 * M;
  const activationGuarantee = 4156;
  assert.equal(Math.floor((B - cutForActivation) / M) + 1, activationGuarantee);
  const cases = [
    {
      src: withPlan({ forwardWorkspaceMiB: null }),
      ns: nodes,
      field: "forwardWorkspace",
      stableLower: C - 256 * M,
      cutIsKnown: true,
      lower: [RELEASE_BASE, ALLOCATE_BASE],
      bound: [412, 284],
      origins: [n(5), n(6)],
    },
    {
      src: withPlan({ dequantization: null }),
      ns: nodes,
      field: "dequantization",
      stableLower: C - 90_177_536,
      cutIsKnown: true,
      lower: [RELEASE_BASE, ALLOCATE_BASE],
      bound: [412, 284],
      origins: [n(5), n(6)],
    },
    {
      src: source,
      ns: targetUnknown,
      field: "activations",
      stableLower: 5_396_504_576,
      cutIsKnown: false,
      lower: [cutForActivation, cutForActivation],
      bound: [activationGuarantee, activationGuarantee],
      origins: [t(5, 6), n(6)],
    },
    {
      src: withPlan({ updateWorkspaceMiB: null }),
      ns: nodes,
      field: "updateWorkspace",
      stableLower: C,
      cutIsKnown: false,
      lower: [RELEASE_BASE, RELEASE_BASE],
      bound: [412, 412],
      origins: [n(5), t(5, 6), n(6)],
    },
  ] as const;
  for (const { src, ns, field, stableLower, cutIsKnown, lower, bound, origins } of cases) {
    const a = analyze(src, ns, adjacent);
    assert.equal(a.upperDifferenceMiB, null);
    const [rel, alloc] = bound;
    assertIntervals(
      a,
      rel === alloc
        ? [interval(0, alloc - 1, "unknown", "unknown"), interval(alloc, END, "over", "over")]
        : [
            interval(0, alloc - 1, "unknown", "unknown"),
            interval(alloc, rel - 1, "unknown", "over"),
            interval(rel, END, "over", "over"),
          ],
    );
    for (const [index, order] of orders.entries()) {
      const result = a.orders[order];
      const k = bound[index];
      assertLimits(result, "lower-bound", null, null, k);
      assert.equal(result.stable.peakBytes, null);
      assert.equal(result.stable.lowerBoundBytes, stableLower);
      assert.deepEqual(result.stable.peakPositions, []);
      assert.deepEqual(result.stable.lowerBoundPositions, [field === "activations" ? n(5) : n(6)]);
      assert.equal(result.cut?.peakBytes, cutIsKnown ? lower[index] : null);
      assert.deepEqual(result.cut?.peakPositions, cutIsKnown ? [t(5, 6)] : []);
      assert.equal(result.cut?.lowerBoundBytes, lower[index]);
      assert.deepEqual(result.cut?.lowerBoundPositions, [t(5, 6)]);
      assert.ok(result.dominance.every(({ kind }) => kind === "unknown"));
      assert.ok(result.missing.length > 0);
      assert.deepEqual(new Set(result.missing.map((x) => x.field)), new Set([field]));
      for (const position of origins)
        assert.ok(
          result.missing.some((x) => x.field === field && isDeepStrictEqual(x.position, position)),
        );
      if (!cutIsKnown)
        assert.ok(
          result.missing.some(
            (x) =>
              x.position.kind === "transition" &&
              x.originNode === (field === "activations" ? 6 : 5),
          ),
        );

      const before = point(k - 1, src, ns).paths[order];
      const after = point(k, src, ns).paths[order];
      const lowerBefore = Math.max(stableLower, lower[index] + (k - 1) * M);
      const lowerAfter = Math.max(stableLower, lower[index] + k * M);
      assert.equal(before.maximum.status, "insufficient-evidence");
      assert.equal(before.maximum.lowerBoundBytes, lowerBefore);
      assert.equal(after.maximum.status, "at-least-over-budget");
      assert.equal(after.maximum.peakBytes, null);
      assert.equal(after.maximum.marginBytes, null);
      assert.equal(after.maximum.minimumExcessBytes, lowerAfter - B);
      assert.deepEqual(after.maximum.peakPositions, []);
      assert.deepEqual(after.maximum.lowerBoundPositions, [t(5, 6)]);
      assert.equal(after.first.kind, field === "activations" ? "first-over" : "first-uncertain");
      assert.deepEqual(after.first.firstOver, t(5, 6));
      assert.equal(after.first.excessBytes, lowerAfter - B);
      assert.equal(after.first.excessIsLowerBound, !cutIsKnown);
      if (field === "activations") assert.deepEqual(after.first.firstUnknown, n(6));
      else assert.deepEqual(after.first.firstUnknown, n(5));
    }
  }
  const outside = nodes.map((row, i) => (i === 6 ? { ...row, activation: null } : row));
  assert.ok(analyze(source, outside).orders["release-first"].missing.length > 0);
  assert.deepEqual(analyze(source, outside, adjacent), analyze(source, nodes, adjacent));
  point(320, source, outside);
});

test("P11-13: equality of incomplete lower bound stays unknown; a 1 B lower gap proves over from 0", () => {
  const unknown = withPlan({ forwardWorkspaceMiB: null });
  const equal = atBudget(ALLOCATE_BASE, unknown);
  const equalA = analyze(equal, nodes, adjacent);
  assertIntervals(equalA, [
    interval(0, 0, "unknown", "unknown"),
    interval(1, 128, "unknown", "over"),
    interval(129, END, "over", "over"),
  ]);
  assertLimits(equalA.orders["allocate-first"], "lower-bound", null, null, 1);
  const zero = point(0, equal).paths["allocate-first"];
  assert.equal(zero.maximum.peakBytes, null);
  assert.equal(zero.maximum.lowerBoundBytes, ALLOCATE_BASE);
  assert.equal(zero.maximum.status, "insufficient-evidence");
  assert.equal(zero.maximum.minimumExcessBytes, null);

  const oneByteLower = atBudget(ALLOCATE_BASE - 1, unknown);
  const a = analyze(oneByteLower, nodes, adjacent);
  assertLimits(a.orders["allocate-first"], "none-within", null, 0, 0);
  assertLimits(a.orders["release-first"], "lower-bound", null, null, 128);
  assertIntervals(a, [interval(0, 127, "unknown", "over"), interval(128, END, "over", "over")]);
  const p = point(0, oneByteLower).paths["allocate-first"];
  assert.equal(p.maximum.peakBytes, null);
  assert.equal(p.maximum.marginBytes, null);
  assert.equal(p.maximum.minimumExcessBytes, 1);
  assert.equal(p.maximum.status, "at-least-over-budget");
  assert.deepEqual(p.first, {
    kind: "first-uncertain",
    firstOver: t(5, 6),
    firstUnknown: n(5),
    excessBytes: 1,
    excessIsLowerBound: false,
  });
  const high = atBudget(32 * 1_073_741_824, unknown);
  const h = analyze(high, nodes, adjacent);
  for (const order of orders) assertLimits(h.orders[order], "insufficient", null, null);
  assertIntervals(h, [interval(0, END, "unknown", "unknown")]);
  assert.equal(point(END, high).paths["allocate-first"].maximum.status, "insufficient-evidence");

  const stableProof = atBudget(C - 1, withPlan({ updateWorkspaceMiB: null }));
  for (const order of orders) {
    assertLimits(analyze(stableProof, nodes, adjacent).orders[order], "none-within", null, 0, 0);
    const result = point(0, stableProof).paths[order];
    assert.equal(result.maximum.peakBytes, null);
    assert.equal(result.maximum.minimumExcessBytes, 1);
    assert.deepEqual(result.first.firstOver, n(6));
  }
});

test("P11-16/17: both layouts and methods, exact bytes and a Phase 10 cross-check at all key points", () => {
  const capacity = 16 * 1_073_741_824;
  const effective = capacity - (256 + 333) * M - 1;
  // Phase 8 synthetic geometry gives the four resident totals and QLoRA decompression sizes.
  const cases = [
    ["small-mha-v1", "lora", 1_230_080, 0, 2, 128],
    ["small-mha-v1", "qlora", 728_320, 73_728, 2, 128],
    ["wide-gqa-v1", "lora", 11_713_126_400, 0, 32, 4096],
    ["wide-gqa-v1", "qlora", 3_561_496_576, 90_177_536, 32, 4096],
  ] as const;
  for (const [layoutId, method, resident, dequantization, slots, hidden] of cases) {
    const plan = { ...defaultAdapterPlan(layoutId, method), updateWorkspaceMiB: 2 };
    const src = {
      layoutId,
      plan,
      budget: { capacityBytes: capacity, reservedBytes: 256 * M, otherBytes: 333 * M + 1 },
    };
    const ns = [
      { ...node(1), sequenceLength: 512 },
      { ...node(1), sequenceLength: 1024, microBatch: 2 },
    ];
    const activation = 2 * 1024 * 2 * hidden * slots;
    const stable = resident + activation + 256 * M + dequantization;
    const cuts = [resident + Math.max(2 * M, activation), resident + 2 * M + activation];
    const a = analyze(src, ns);
    assert.deepEqual(a, analyze(atBudget(effective, src), ns));
    assert.equal(a.budgetBytes, effective);
    for (const [i, order] of orders.entries()) {
      const cut = cuts[i];
      const max = Number((BigInt(effective) - BigInt(cut)) / BigInt(M));
      assert.equal(a.orders[order].stable.peakBytes, stable);
      assert.equal(a.orders[order].cut?.peakBytes, cut);
      assertLimits(a.orders[order], "bounded", max, max + 1);
      for (const s of [0, 1, max - 1, max, max + 1, max + 2, END]) {
        const p = point(s, src, ns, full).paths[order];
        const peak = Math.max(stable, cut + s * M);
        assert.equal(p.maximum.peakBytes, peak);
        assert.equal(p.maximum.marginBytes, effective - peak);
        assert.equal(p.maximum.status, s > max ? "over-budget" : "within-budget");
      }
    }
  }
});
