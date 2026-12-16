import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeAdapterCapacity as analyze,
  capacityPositionEvidence,
  inspectAdapterCapacityLowerBound,
  ADAPTER_CAPACITY_MAX_BYTES as max,
  verifyAdapterCapacity as verify,
} from "../src/adapter-capacity.ts";
import {
  type AdapterBudget,
  DEFAULT_ADAPTER_BUDGET,
  defaultAdapterPlan,
  MIB,
} from "../src/adapter-memory.ts";
import { analyzeAdapterScratchSensitivity } from "../src/adapter-scratch-sensitivity.ts";
import { createAdapterSequenceSource, defaultAdapterSequence } from "../src/adapter-sequence.ts";
import {
  type AdapterTransitionScope,
  estimateAdapterTransition,
} from "../src/adapter-transition.ts";

const { source, nodes } = defaultAdapterSequence();
const full = { kind: "full" } as const,
  local = { kind: "adjacent", toIndex: 6 } as const;
const release = "release-first",
  allocate = "allocate-first";
const node = (index: number) => ({ kind: "node", index });
const cut = (fromIndex: number, toIndex: number) => ({ kind: "transition", fromIndex, toIndex });
const withBudget = (patch: Partial<AdapterBudget>) => ({
  ...source,
  budget: { ...source.budget, ...patch },
});
const asPairs = (
  r: ReturnType<typeof analyze>,
  key:
    | "minimumCapacityBytes"
    | "differenceBytes"
    | "capacityLowerBoundBytes"
    | "minimumCapacityMiB",
) => [r.orders[release][key], r.orders[allocate][key]];

test("P12-03/04 full and original 5→6 retain distinct exact requirements and evidence", () => {
  const f = analyze(source, nodes, 320, full),
    l = analyze(source, nodes, 320, local);
  assert.deepEqual(f.budget, {
    capacityBytes: 8_589_934_592,
    reservedBytes: 536_870_912,
    otherBytes: 0,
    effectiveBytes: 8_053_063_680,
  });
  assert.deepEqual(asPairs(f, "minimumCapacityBytes"), [8_886_165_504, 8_997_314_560]);
  assert.deepEqual(asPairs(f, "differenceBytes"), [-296_230_912, -407_379_968]);
  assert.deepEqual(asPairs(f, "minimumCapacityMiB"), [8_475, 8_581]);
  assert.deepEqual(asPairs(l, "minimumCapacityBytes"), [8_517_066_752, 8_628_215_808]);
  assert.deepEqual(asPairs(l, "differenceBytes"), [72_867_840, -38_281_216]);
  assert.deepEqual(asPairs(l, "minimumCapacityMiB"), [8_123, 8_229]);
  assert.deepEqual(f.orders[release].maximum.peakPositions, [node(7)]);
  assert.deepEqual(f.orders[allocate].maximum.peakPositions, [cut(6, 7)]);
  assert.deepEqual(l.orders[release].maximum.peakPositions, [node(6)]);
  assert.deepEqual(l.orders[allocate].maximum.peakPositions, [cut(5, 6)]);
  assert.deepEqual(f.orders[release].first.firstOver, cut(2, 3));
  assert.deepEqual(f.orders[allocate].first.firstOver, cut(2, 3));
  assert.equal(f.orders[release].first.excessBytes, 138_944_512);
  assert.equal(f.orders[allocate].first.excessBytes, 273_162_240);
  assert.equal(l.orders[release].first.kind, "all-within");
  assert.deepEqual(l.orders[allocate].first.firstOver, cut(5, 6));
  assert.deepEqual(
    l.transition.paths[release].positions.map((p) => p.position),
    [node(5), cut(5, 6), node(6)],
  );
  assert.equal(l.transition.sequence.rows.length, 7);
  assert.deepEqual(l.comparison, {
    eitherBytes: 8_517_066_752,
    bothBytes: 8_628_215_808,
    preferredOrder: release,
    differenceBytes: 111_149_056,
  });
  assert.deepEqual(
    [
      l.orders[release].increaseBytes,
      l.orders[release].reducibleBytes,
      l.orders[allocate].increaseBytes,
      l.orders[allocate].reducibleBytes,
    ],
    [0, 72_867_840, 38_281_216, 0],
  );
  const e = capacityPositionEvidence(f, allocate, { kind: "transition", fromIndex: 6, toIndex: 7 });
  assert(e?.kind === "transition");
  assert.deepEqual(
    e.steps.map((step) => step.index),
    [2],
  );
  assert.deepEqual(
    e.steps[0].objects.map((object) => object.kind),
    ["resident", "old-workspace", "new-activation", "scratch"],
  );
});

test("P12-05 actual ±1 B replay checks both orders without mutation", () => {
  const before = structuredClone({ source, nodes });
  const immutable = {
    ...source,
    plan: Object.freeze({ ...source.plan }),
    budget: Object.freeze({ ...source.budget }),
  };
  const readonlyNodes = Object.freeze(nodes.map((n) => Object.freeze({ ...n })));
  for (const [order, required, peak, over] of [
    [release, 8_517_066_752, 7_980_195_840, node(6)],
    [allocate, 8_628_215_808, 8_091_344_896, cut(5, 6)],
  ] as const) {
    const got = verify(immutable, readonlyNodes, 320, local, order);
    assert(got?.every((p) => p.kind === "replayed"));
    for (const point of got) assert(point.kind === "replayed");
    assert.deepEqual(
      got.map((p) => p.capacityBytes),
      [required - 1, required, required + 1],
    );
    assert.deepEqual(
      got.map((p) => p.kind === "replayed" && p.maximum.marginBytes),
      [-1, 0, 1],
    );
    assert.deepEqual(
      got.map((p) => p.kind === "replayed" && p.maximum.status),
      ["over-budget", "exact-budget", "within-budget"],
    );
    assert.deepEqual(
      got.map((p) => p.kind === "replayed" && p.maximum.peakBytes),
      [peak, peak, peak],
    );
    assert.deepEqual(
      got.map((p) => p.kind === "replayed" && p.first.firstOver),
      [over, null, null],
    );
  }
  assert.deepEqual({ source: immutable, nodes: readonlyNodes }, before);
});

test("P12-06/07 fixed deductions and changing V do not change path physics", () => {
  const baseline = analyze(source, nodes, 320, local);
  const split = analyze(
    withBudget({ reservedBytes: 256 * MIB, otherBytes: 256 * MIB }),
    nodes,
    320,
    local,
  );
  assert.deepEqual(
    asPairs(split, "minimumCapacityBytes"),
    asPairs(baseline, "minimumCapacityBytes"),
  );
  const oneMore = analyze(
    withBudget({ reservedBytes: 256 * MIB, otherBytes: 256 * MIB + 1 }),
    nodes,
    320,
    local,
  );
  assert.deepEqual(asPairs(oneMore, "minimumCapacityBytes"), [8_517_066_753, 8_628_215_809]);
  assert.deepEqual(
    asPairs(
      analyze(withBudget({ capacityBytes: 8_628_215_808 }), nodes, 320, local),
      "differenceBytes",
    ),
    [111_149_056, 0],
  );
  const larger = analyze(withBudget({ capacityBytes: 8_628_215_808 }), nodes, 320, local);
  assert.deepEqual(
    larger.orders[allocate].maximum.peakPositions,
    baseline.orders[allocate].maximum.peakPositions,
  );
  assert.equal(larger.orders[allocate].first.firstOver, null);
  assert.notEqual(
    larger.transition.sequence.rows[0].estimate.base.otherBytes,
    oneMore.budget.otherBytes,
  );
});

test("P12-08 exact MiB, cross-boundary rounding and steady/step ties", () => {
  const plan = {
    ...defaultAdapterPlan("small-mha-v1", "lora"),
    forwardWorkspaceMiB: 0,
    updateWorkspaceMiB: 1,
  };
  const input = {
    microBatch: 1,
    sequenceLength: 2048,
    gradientAccumulation: 1,
    activation: "layerwise" as const,
  };
  const mk = (reservedBytes: number) =>
    createAdapterSequenceSource("small-mha-v1", plan, { ...DEFAULT_ADAPTER_BUDGET, reservedBytes });
  const exact = analyze(mk(537_737_984), [input, input], 0, full);
  assert.equal(exact.orders[release].minimumCapacityBytes, 540_016_640);
  assert.equal(exact.orders[release].minimumCapacityMiB, 515);
  assert.equal(analyze(mk(537_737_985), [input, input], 0).orders[release].minimumCapacityMiB, 516);
  assert.deepEqual(exact.orders[release].maximum.peakPositions, [node(1), cut(1, 2), node(2)]);
  assert.deepEqual(exact.transition.boundaries[0].orders[release].peakSteps, [0, 1, 3, 4]);
  assert.equal(exact.transition.sequence.rows[0].estimate.dominantStage, "both");
});

test("P12-09 Phase 11 thresholds validate the opposite direction", () => {
  const scratch = analyzeAdapterScratchSensitivity(source, nodes, local);
  const lookup = [
    { order: allocate, max: 283 },
    { order: release, max: 411 },
  ] as const;
  for (const { order, max } of lookup) {
    assert.equal(scratch.orders[order].maxFeasibleMiB, max);
    assert.equal(scratch.orders[order].minOverMiB, max + 1);
    const known = analyze(source, nodes, max, local).orders[order];
    const next = analyze(source, nodes, max + 1, local).orders[order];
    assert.deepEqual(
      [known.minimumCapacityBytes, known.differenceBytes, known.minimumCapacityMiB],
      [8_589_418_496, 516_096, 8_192],
    );
    assert.deepEqual(
      [next.minimumCapacityBytes, next.differenceBytes, next.minimumCapacityMiB],
      [8_590_467_072, -532_480, 8_193],
    );
  }
  const zero = analyze(source, nodes, 0);
  assert.deepEqual(asPairs(zero, "minimumCapacityBytes"), [8_886_165_504, 8_886_165_504]);
  assert.equal(zero.comparison?.preferredOrder, null);
  assert.deepEqual(zero.orders[allocate].first.firstOver, node(3));
  assert.deepEqual(zero.orders[release].first.firstOver, node(3));
});

test("P12-10 ordered repeated peaks at two dominance changes", () => {
  const repeat = [nodes[4], nodes[5], nodes[4], nodes[5]];
  for (const [order, s] of [
    [allocate, 214],
    [release, 342],
  ] as const) {
    const single = analyze(source, nodes, s, local).orders[order];
    assert.equal(single.minimumCapacityBytes, 8_517_066_752);
    assert.equal(single.maximum.status, "within-budget");
    assert.deepEqual(single.maximum.peakPositions, [cut(5, 6), node(6)]);
    assert.deepEqual(analyze(source, repeat, s).orders[order].maximum.peakPositions, [
      cut(1, 2),
      node(2),
      cut(3, 4),
      node(4),
    ]);
  }
});

test("P12-11/12 unknown evidence distinguishes equality, lower deficits and exact zero", () => {
  const indeterminate = analyze(source, nodes, null, local);
  assert.deepEqual(asPairs(indeterminate, "minimumCapacityBytes"), [null, null]);
  assert.deepEqual(
    asPairs(indeterminate, "capacityLowerBoundBytes"),
    [8_517_066_752, 8_517_066_752],
  );
  assert(!indeterminate.comparison);
  for (const order of [release, allocate] as const) {
    assert.deepEqual(indeterminate.orders[order].missing, [
      { position: cut(5, 6), field: "scratchMiB", originNode: null },
    ]);
    assert.equal(verify(source, nodes, null, local, order), null);
    const around = inspectAdapterCapacityLowerBound(source, nodes, null, local, order);
    assert(around?.every((point) => point.kind === "replayed"));
    assert.deepEqual(
      around.map((point) => point.capacityBytes),
      [8_517_066_751, 8_517_066_752, 8_517_066_753],
    );
    assert.deepEqual(
      around.map((point) => point.maximum.status),
      ["at-least-over-budget", "insufficient-evidence", "insufficient-evidence"],
    );
    assert.deepEqual(
      around.map((point) => point.maximum.marginBytes),
      [null, null, null],
    );
    assert.deepEqual(
      around.map((point) => point.maximum.minimumExcessBytes),
      [1, null, null],
    );
    const equality = analyze(withBudget({ capacityBytes: 8_517_066_752 }), nodes, null, local)
      .orders[order];
    assert.equal(equality.maximum.status, "insufficient-evidence");
    assert.equal(equality.reducibleBytes, null);
    assert.equal(equality.minimumIncreaseBytes, null);
    const low = analyze(withBudget({ capacityBytes: 8_517_066_751 }), nodes, null, local).orders[
      order
    ];
    assert.equal(low.maximum.status, "at-least-over-budget");
    assert.equal(low.minimumIncreaseBytes, 1);
    assert.equal(low.differenceBytes, null);
  }
  assert.deepEqual(
    asPairs(analyze(source, nodes, 320, local), "minimumCapacityBytes"),
    [8_517_066_752, 8_628_215_808],
  );
  const firstMissing = nodes.map((n, i) => (i === 4 ? { ...n, activation: null } : n));
  const early = analyze(source, firstMissing, 320, local).orders[allocate];
  assert.equal(early.first.kind, "first-uncertain");
  assert.deepEqual(early.missing, [{ position: node(5), field: "activations", originNode: 5 }]);
  assert.equal(early.capacityLowerBoundBytes, 8_628_215_808);
  const secondMissing = nodes.map((n, i) => (i === 5 ? { ...n, activation: null } : n));
  assert.deepEqual(
    asPairs(analyze(source, secondMissing, 320, local), "capacityLowerBoundBytes"),
    [5_933_375_488, 5_933_375_488],
  );
  assert.deepEqual(
    analyze(source, secondMissing, 320, local).orders[allocate].missing.map((m) => m.position),
    [cut(5, 6), node(6)],
  );
  for (const [field, reason] of [
    ["forwardWorkspaceMiB", "forwardWorkspace"],
    ["dequantization", "dequantization"],
    ["updateWorkspaceMiB", "updateWorkspace"],
  ] as const) {
    const changed = { ...source, plan: { ...source.plan, [field]: null } };
    const output = analyze(changed, nodes, 320, local).orders[allocate];
    assert.equal(output.minimumCapacityBytes, null);
    assert.deepEqual(
      output.missing.map((r) => r.field),
      field === "updateWorkspaceMiB" ? [reason, reason, reason] : [reason, reason],
    );
  }
});

test("P12-13 one through sixteen rows, adjacent input isolation and original identity", () => {
  const single = analyze(source, [nodes[5]], null);
  assert.deepEqual(asPairs(single, "minimumCapacityBytes"), [8_517_066_752, 8_517_066_752]);
  assert.equal(single.transition.boundaries.length, 0);
  const sixteen = Array.from({ length: 16 }, () => nodes[5]);
  assert.equal(analyze(source, sixteen, 0).transition.paths[release].positions.length, 31);
  const flawed = nodes.map((n, i) => (i === 0 ? null : n));
  assert.throws(() => analyze(source, flawed, 320), /invalid sequence/);
  const adjacent = analyze(source, flawed, 320, local);
  assert.deepEqual(
    adjacent.transition.sequence.rows.map((r) => r.index),
    [5, 6],
  );
  assert.deepEqual(asPairs(adjacent, "minimumCapacityBytes"), [8_517_066_752, 8_628_215_808]);
  assert.deepEqual(adjacent.orders[allocate].maximum.peakPositions, [cut(5, 6)]);
  const actual = verify(source, flawed, 320, local, allocate);
  assert(actual?.every((point) => point.kind === "replayed"));
  assert.throws(() => analyze(source, flawed, 320, { kind: "adjacent", toIndex: 2 }), /nodes\[1\]/);
  const invalid = nodes.map((n, i) => (i === 0 ? { ...n, microBatch: 0 } : n));
  assert.deepEqual(analyze(source, invalid, 320, local), adjacent);
  assert.throws(() => analyze(source, invalid, 320, full), /microBatch/);
  assert.throws(
    () => analyze(source, invalid, 320, { kind: "adjacent", toIndex: 2 }),
    /microBatch/,
  );
  assert.throws(() => analyze(source, [...Array(5), nodes[5]], 320, local), /nodes/);
  assert.throws(() => estimateAdapterTransition(source, invalid, 320, local), /microBatch/);
  assert.throws(
    () => analyze(source, nodes, 320, { kind: "adjacent", toIndex: 1 }),
    /scope.toIndex/,
  );
  assert.throws(
    () => analyze(source, nodes, 320, { kind: "garbage" } as unknown as AdapterTransitionScope),
    /scope/,
  );
});

test("P12-14 four upper-domain outcomes and skipped out-of-domain replay", () => {
  const below = withBudget({ capacityBytes: max, reservedBytes: 129_458_757_632 });
  const above = withBudget({ capacityBytes: max, reservedBytes: 129_458_757_633 });
  const exact = analyze(below, [nodes[5]], null).orders[release];
  assert.deepEqual(
    [exact.minimumCapacityBytes, exact.domainStatus, exact.maximum.status],
    [137_438_953_472, "feasible", "exact-budget"],
  );
  assert.deepEqual(
    verify(below, [nodes[5]], null, full, release)?.map((p) => p.kind),
    ["replayed", "replayed", "outside-domain"],
  );
  const out = analyze(above, [nodes[5]], null).orders[release];
  assert.deepEqual(
    [out.minimumCapacityBytes, out.domainStatus, out.domainOverageBytes],
    [137_438_953_473, "impossible", 1],
  );
  assert.equal(verify(above, [nodes[5]], null, full, release), null);
  const unknown = analyze(below, nodes, null, local).orders[release];
  assert.deepEqual(
    [unknown.minimumCapacityBytes, unknown.capacityLowerBoundBytes, unknown.domainStatus],
    [null, 137_438_953_472, "unknown"],
  );
  const upperEvidence = inspectAdapterCapacityLowerBound(below, nodes, null, local, release);
  assert.deepEqual(
    upperEvidence?.map((point) => (point.kind === "replayed" ? point.maximum.status : point.kind)),
    ["at-least-over-budget", "insufficient-evidence", "outside-domain"],
  );
  const ruledOut = analyze(above, nodes, null, local).orders[release];
  assert.deepEqual(
    [
      ruledOut.minimumCapacityBytes,
      ruledOut.capacityLowerBoundBytes,
      ruledOut.domainStatus,
      ruledOut.domainOverageBytes,
    ],
    [null, 137_438_953_473, "impossible", 1],
  );
});

test("P12-15 zero-budget and invalid values reject safely", () => {
  const input = withBudget({ capacityBytes: 1, reservedBytes: 1, otherBytes: 0 });
  const exact = analyze(input, [nodes[5]], null);
  assert.equal(exact.budget.effectiveBytes, 0);
  assert.equal(exact.orders[release].increaseBytes, 7_980_195_840);
  for (const [p, message] of [
    [{ capacityBytes: 0 }, /capacityBytes/],
    [{ capacityBytes: max + 1 }, /capacityBytes/],
    [{ capacityBytes: 1, reservedBytes: 1, otherBytes: 1 }, /otherBytes/],
    [{ reservedBytes: -1 }, /reservedBytes/],
    [{ capacityBytes: 1.5 }, /capacityBytes/],
    [{ otherBytes: Number.MAX_SAFE_INTEGER + 1 }, /otherBytes/],
  ] as const)
    assert.throws(() => analyze(withBudget(p), nodes, 0), message);
  for (const invalidOrder of ["constructor", "__proto__", "toString"] as const) {
    assert.throws(() => verify(source, nodes, 320, local, invalidOrder as never), /order/);
    assert.throws(
      () => inspectAdapterCapacityLowerBound(source, nodes, null, local, invalidOrder as never),
      /order/,
    );
  }
  for (const s of [-1, 16_385, 0.5]) assert.throws(() => analyze(source, nodes, s), /scratchMiB/);
  assert(analyze(source, nodes, 16_384).orders[allocate].minimumCapacityBytes !== null);
});

test("P12-16 both layouts and both methods match independent integer examples", () => {
  const n = [
    {
      microBatch: 1,
      sequenceLength: 2048,
      gradientAccumulation: 1,
      activation: "layerwise" as const,
    },
    {
      microBatch: 3,
      sequenceLength: 2048,
      gradientAccumulation: 1,
      activation: "segment4" as const,
    },
  ];
  const vectors = [
    ["small-mha-v1", "lora", 1_007_863_040, 1_011_008_768],
    ["small-mha-v1", "qlora", 1_007_361_280, 1_010_507_008],
    ["wide-gqa-v1", "lora", 13_139_189_760, 13_273_407_488],
    ["wide-gqa-v1", "qlora", 5_010_628_608, 5_121_777_664],
  ] as const;
  for (const [layout, method, l, h] of vectors) {
    const source = createAdapterSequenceSource(
      layout,
      defaultAdapterPlan(layout, method),
      DEFAULT_ADAPTER_BUDGET,
    );
    assert.deepEqual(asPairs(analyze(source, n, 320), "minimumCapacityBytes"), [l, h]);
  }
});
