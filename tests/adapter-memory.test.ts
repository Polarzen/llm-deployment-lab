import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activationSlots,
  compareAdapterMemory,
  DEFAULT_ADAPTER_BUDGET,
  defaultAdapterPlan,
  estimateAdapterMemory,
  findMaxMicroBatch,
  parseAdapterInteger,
  quantizeAdapterRows,
  TARGET_IDS,
} from "../src/adapter-memory.ts";

const wide = "wide-gqa-v1";
const small = "small-mha-v1";
const budget = DEFAULT_ADAPTER_BUDGET;
type Plan = ReturnType<typeof defaultAdapterPlan>;
const p = (overrides: Partial<Plan> = {}): Plan => ({
  ...defaultAdapterPlan(wide, "qlora"),
  ...overrides,
});
const estimate = (overrides: Partial<Plan> = {}) =>
  estimateAdapterMemory(wide, p(overrides), budget);
const bytes = (capacityBytes: number) => ({ capacityBytes, reservedBytes: 0, otherBytes: 0 });
const fbp = 4_456_980_480;

test("P8-01 default LoRA and QLoRA produce the complete independent paper bill", () => {
  assert.deepEqual(budget, {
    capacityBytes: 8_589_934_592,
    reservedBytes: 536_870_912,
    otherBytes: 0,
  });
  for (const [method, resident, dequantization, forward, update, margin, status] of [
    ["lora", 11_713_126_400, 0, 12_518_432_768, 11_847_344_128, -4_465_369_088, "over-budget"],
    ["qlora", 3_561_496_576, 90_177_536, fbp, 3_695_714_304, 3_596_083_200, "within-budget"],
  ] as const) {
    const result = estimateAdapterMemory(wide, defaultAdapterPlan(wide, method), budget);
    assert.equal(result.trainableParameters, 6_815_744);
    assert.deepEqual(result.components, {
      baseWeights: method === "lora" ? 11_604_074_496 : 3_452_444_672,
      adapterWeights: 13_631_488,
      gradients: 13_631_488,
      masterCopy: 27_262_976,
      optimizerStates: 54_525_952,
      resident,
      activations: 536_870_912,
      dequantization,
      forwardWorkspace: 268_435_456,
      updateWorkspace: 134_217_728,
    });
    assert.deepEqual(
      [
        result.forwardBackward.bytes,
        result.update.bytes,
        result.peakBytes,
        result.budgetBytes,
        result.marginBytes,
        result.dominantStage,
        result.status,
        result.unknowns,
      ],
      [forward, update, forward, 8_053_063_680, margin, "forward-backward", status, []],
    );
  }
});

test("P8-02/05/06 frozen tensors include exactly one embedding and quantify independently per row", () => {
  for (const [layout, L, H, Q, K, F, V, nlin, nother, weights16, weights4] of [
    [small, 2, 128, 128, 128, 288, 1024, 352_256, 131_712, 967_936, 466_176],
    [
      wide,
      32,
      4096,
      4096,
      1024,
      11008,
      32000,
      5_670_699_008,
      131_338_240,
      11_604_074_496,
      3_452_444_672,
    ],
  ] as const) {
    const shapes = [
      [Q, H],
      [K, H],
      [K, H],
      [H, Q],
      [F, H],
      [F, H],
      [H, F],
    ];
    const plan = defaultAdapterPlan(layout, "qlora");
    const q = estimateAdapterMemory(layout, { ...plan, targets: [...TARGET_IDS] }, budget);
    const single = estimateAdapterMemory(layout, { ...plan, targets: ["v_proj"] }, budget);
    const l = estimateAdapterMemory(
      layout,
      { ...plan, targets: [...TARGET_IDS], method: "lora" },
      budget,
    );
    let blocks = 0;
    let elements = 0;
    for (let layer = 1; layer <= L; layer++) {
      for (const [rows, columns] of shapes) {
        for (let row = 1; row <= rows; row++) {
          elements += columns;
          blocks += Math.floor((columns - 1) / 64) + 1;
        }
      }
    }
    assert.equal(elements, nlin);
    assert.equal(V * H + (2 * L + 1) * H, nother);
    assert.deepEqual(
      q.targets.map((row) => row.wShape),
      shapes,
    );
    const totals = q.base;
    assert.deepEqual(
      [totals.linearElements, totals.otherElements, totals.baseParameters],
      [nlin, nother, nlin + nother],
    );
    assert.deepEqual(
      [
        totals.blocks,
        totals.paddingSlots,
        totals.payloadBytes,
        totals.metadataBytes,
        totals.otherBytes,
        totals.weightBytes,
      ],
      [blocks, blocks * 64 - nlin, blocks * 32, blocks * 4, nother * 2, weights4],
    );
    assert.equal(l.base.weightBytes, weights16);
    assert.deepEqual(single.base, q.base);
    assert.equal(single.components.dequantization, q.components.dequantization);
    assert.equal(l.trainableParameters, q.trainableParameters);
    assert.equal(q.trainableParameters, layout === small ? 72_704 : 36_831_232);
  }
  for (const [input, blocks, slots] of [
    [63, 2, 2],
    [64, 2, 0],
    [65, 4, 126],
    [288, 640, 4096],
  ]) {
    const encoded = quantizeAdapterRows(input, input === 288 ? 128 : 2);
    assert.deepEqual(
      [encoded.blocks, encoded.paddingSlots, encoded.payloadBytes, encoded.metadataBytes],
      [blocks, slots, 32 * blocks, 4 * blocks],
    );
  }
});

test("P8-03 GQA shapes, selected layer ranges, and trainable fraction", () => {
  const qv = estimate();
  assert.deepEqual(
    qv.targets.map((row) => [
      row.id,
      row.wShape,
      row.aShape,
      row.bShape,
      row.aParameters,
      row.bParameters,
      row.perLayerParameters,
      row.layerCount,
      row.totalParameters,
    ]),
    [
      ["q_proj", [4096, 4096], [16, 4096], [4096, 16], 65536, 65536, 131072, 32, 4194304],
      ["v_proj", [1024, 4096], [16, 4096], [1024, 16], 65536, 16384, 81920, 32, 2621440],
    ],
  );
  assert.equal(qv.totalParameters, 5_808_852_992);
  assert.ok(Math.abs(qv.trainablePercent - 681574400 / 5808852992) < 1e-14);
  for (const [targets, firstLayer, lastLayer, count, params] of [
    [["v_proj"], 32, 32, 1, 81_920],
    [["v_proj"], 1, 32, 32, 2_621_440],
    [["q_proj", "v_proj"], 2, 4, 6, 638_976],
    [["q_proj", "k_proj", "v_proj", "o_proj"], 1, 32, 128, 13_631_488],
    [[...TARGET_IDS], 1, 32, 224, 36_831_232],
  ] as [Plan["targets"], number, number, number, number][]) {
    const result = estimate({ targets, firstLayer, lastLayer });
    assert.deepEqual([result.matrixCount, result.trainableParameters], [count, params]);
    assert.equal(result.components.baseWeights, 3_452_444_672);
  }
});

test("P8-04 rank changes trainable count linearly; invalid target, rank and layer selections throw", () => {
  for (const rank of [1, 16, 32, 256]) {
    assert.equal(estimate({ rank }).trainableParameters, 425_984 * rank);
    assert.equal(estimate({ rank }).components.baseWeights, 3_452_444_672);
  }
  const sp = defaultAdapterPlan(small, "qlora");
  assert.equal(
    estimateAdapterMemory(small, { ...sp, rank: 128 }, budget).trainableParameters,
    131_072,
  );
  assert.throws(() => estimateAdapterMemory(small, { ...sp, rank: 129 }, budget));
  for (const bad of [
    { rank: 0 },
    { rank: 257 },
    { targets: [] },
    { targets: ["v_proj", "v_proj"] },
    { targets: ["mystery"] },
    { firstLayer: 5, lastLayer: 4 },
    { firstLayer: 0 },
    { lastLayer: 33 },
  ]) {
    assert.throws(() => estimate(bad as Partial<Plan>));
  }
});
test("P8-07 precision widths independently change resident parts; FP32 has no duplicate master", () => {
  for (const adapterBytes of [2, 4] as const) {
    for (const gradientBytes of [2, 4] as const) {
      for (const fp32Master of [false, true]) {
        const c = estimate({ adapterBytes, gradientBytes, fp32Master }).components;
        const master = adapterBytes === 2 && fp32Master ? 27_262_976 : 0;
        assert.deepEqual(
          [c.adapterWeights, c.gradients, c.masterCopy, c.optimizerStates, c.resident],
          [
            6_815_744 * adapterBytes,
            6_815_744 * gradientBytes,
            master,
            54_525_952,
            3_506_970_624 + master + 6_815_744 * (adapterBytes + gradientBytes),
          ],
        );
      }
    }
  }
});

test("P8-08 accumulation does not increase micro-batch memory", () => {
  const x = estimate({ microBatch: 4, sequenceLength: 4096 });
  const y = estimate({ microBatch: 2, sequenceLength: 4096, gradientAccumulation: 16 });
  const z = estimate({ microBatch: 4, sequenceLength: 4096, gradientAccumulation: 16 });
  assert.deepEqual([x.effectiveBatch, y.effectiveBatch, z.effectiveBatch], [32, 32, 64]);
  assert.deepEqual(
    [x.nominalTokens, y.nominalTokens, z.nominalTokens],
    [131_072, 131_072, 262_144],
  );
  assert.equal(y.components.resident, 3_561_496_576);
  assert.equal(y.components.activations, 2_147_483_648);
  assert.equal(x.components.activations, 4_294_967_296);
  assert.deepEqual(z.components, x.components);
  assert.deepEqual(
    findMaxMicroBatch(wide, p({ sequenceLength: 4096 }), budget),
    findMaxMicroBatch(wide, p({ sequenceLength: 4096, gradientAccumulation: 128 }), budget),
  );
  assert.equal(
    estimate({ microBatch: 4, sequenceLength: 2048 }).components.activations,
    2_147_483_648,
  );
});

test("P8-09 segmented recomputation handles both layouts and nonmultiples of four", () => {
  const rec = estimate({ activation: "segment4", microBatch: 4, sequenceLength: 4096 });
  assert.deepEqual(
    [
      rec.activationSlots,
      rec.components.activations,
      rec.trainableParameters,
      rec.peakBytes,
      rec.marginBytes,
    ],
    [11, 1_476_395_008, 6_815_744, 5_396_504_576, 2_656_559_104],
  );
  for (const activation of ["layerwise", "segment4"] as const) {
    const s = estimateAdapterMemory(
      small,
      { ...defaultAdapterPlan(small, "qlora"), activation },
      budget,
    );
    assert.deepEqual(
      [s.activationSlots, s.components.activations, s.trainableParameters],
      [2, 1_048_576, 16_384],
    );
  }
  assert.equal(activationSlots(1, "segment4"), 1);
  assert.equal(activationSlots(5, "segment4"), 5);
  assert.equal(activationSlots(9, "segment4"), 6);
});

test("P8-10 peak is max of mutually exclusive phases, including ties", () => {
  const up = estimate({ updateWorkspaceMiB: 2048 });
  assert.deepEqual(
    [up.forwardBackward.bytes, up.update.bytes, up.peakBytes, up.dominantStage],
    [fbp, 5_708_980_224, 5_708_980_224, "update"],
  );
  const tie = estimate({
    method: "lora",
    sequenceLength: 2048,
    forwardWorkspaceMiB: 0,
    updateWorkspaceMiB: 512,
  });
  assert.deepEqual(
    [tie.forwardBackward.bytes, tie.update.bytes, tie.peakBytes, tie.dominantStage],
    [12_249_997_312, 12_249_997_312, 12_249_997_312, "both"],
  );
  assert.equal(estimate().dominantStage, "forward-backward");
});

test("P8-11 one byte either side of exact and effective zero versus invalid budget", () => {
  for (const [margin, status] of [
    [-1, "over-budget"],
    [0, "exact-budget"],
    [1, "within-budget"],
  ] as const) {
    const result = estimateAdapterMemory(wide, p(), bytes(fbp + margin));
    assert.deepEqual([result.peakBytes, result.marginBytes, result.status], [fbp, margin, status]);
  }
  assert.equal(
    estimateAdapterMemory(wide, p(), { ...bytes(4096), reservedBytes: 4096 }).budgetBytes,
    0,
  );
  assert.throws(() =>
    estimateAdapterMemory(wide, p(), { ...bytes(4096), reservedBytes: 4096, otherBytes: 1 }),
  );
});

test("P8-12 unknowns preserve phase and overall lower bounds; explicit zero stays known", () => {
  for (const [field, fb, update] of [
    ["forwardWorkspaceMiB", 4_188_545_024, 3_695_714_304],
    ["activation", 3_920_109_568, 3_695_714_304],
    ["dequantization", 4_366_802_944, 3_695_714_304],
    ["updateWorkspaceMiB", fbp, 3_561_496_576],
  ] as const) {
    const x = estimate({ [field]: null });
    assert.deepEqual(
      [x.status, x.peakBytes, x.marginBytes, x.dominantStage],
      ["insufficient-evidence", null, null, null],
    );
    assert.deepEqual(
      [x.forwardBackward.lowerBoundBytes, x.update.lowerBoundBytes, x.lowerBoundBytes],
      [fb, update, Math.max(fb, update)],
    );
    assert.equal(x.unknowns.length, 1);
  }
  const zero = estimate({ forwardWorkspaceMiB: 0 });
  assert.deepEqual(
    [zero.peakBytes, zero.components.forwardWorkspace, zero.unknowns],
    [4_188_545_024, 0, []],
  );
  const unknown = estimate({
    method: "lora",
    activation: null,
    dequantization: null,
    forwardWorkspaceMiB: null,
    updateWorkspaceMiB: null,
  });
  assert.deepEqual(
    [
      unknown.components.dequantization,
      unknown.status,
      unknown.lowerBoundBytes,
      unknown.minimumExcessBytes,
      unknown.peakBytes,
      unknown.marginBytes,
      unknown.unknowns.length,
    ],
    [0, "at-least-over-budget", 11_713_126_400, 3_660_062_720, null, null, 3],
  );
  const all = estimate({
    activation: null,
    dequantization: null,
    forwardWorkspaceMiB: null,
    updateWorkspaceMiB: null,
  });
  assert.deepEqual(
    [all.status, all.lowerBoundBytes, all.unknowns.length],
    ["insufficient-evidence", 3_561_496_576, 4],
  );
});

test("P8-13 verified neighboring boundary points and unchanged plan", () => {
  for (const [activation, max, pass, fail, passMargin, failMargin] of [
    ["layerwise", 3, 7_141_335_040, 8_215_076_864, 911_728_640, -162_013_184],
    ["segment4", 11, 7_980_195_840, 8_349_294_592, 72_867_840, -296_230_912],
  ] as const) {
    const plan = p({ activation, sequenceLength: 4096, microBatch: 8 });
    Object.freeze(plan.targets);
    Object.freeze(plan);
    const boundary = findMaxMicroBatch(wide, plan, budget);
    const point = (x: typeof boundary.passing) => [
      x?.microBatch,
      x?.peakBytes,
      x?.marginBytes,
      x?.dominantStage,
    ];
    assert.deepEqual([boundary.kind, boundary.maxMicroBatch], ["bounded", max]);
    assert.deepEqual(point(boundary.passing), [max, pass, passMargin, "forward-backward"]);
    assert.deepEqual(point(boundary.failing), [max + 1, fail, failMargin, "forward-backward"]);
    assert.equal(plan.microBatch, 8);
  }
  assert.equal(findMaxMicroBatch(wide, p(), bytes(fbp)).maxMicroBatch, 1);
});

test("P8-14 no fit, range limit, and missing evidence with a strictly greater lower bound", () => {
  const no = findMaxMicroBatch(wide, p({ method: "lora" }), budget);
  assert.deepEqual(
    [no.kind, no.maxMicroBatch, no.failing?.microBatch, no.failing?.marginBytes],
    ["none", null, 1, -4_465_369_088],
  );
  const limit = findMaxMicroBatch(small, defaultAdapterPlan(small, "qlora"), budget);
  assert.deepEqual(
    [limit.kind, limit.maxMicroBatch, limit.passing?.microBatch, limit.failing],
    ["range-limit", 64, 64, null],
  );
  const plan = p({
    activation: null,
    dequantization: null,
    forwardWorkspaceMiB: null,
    updateWorkspaceMiB: null,
  });
  const equality = findMaxMicroBatch(wide, plan, bytes(3_561_496_576));
  assert.deepEqual(
    [equality.kind, equality.maxMicroBatch, equality.unknowns.length],
    ["unknown", null, 4],
  );
  const below = findMaxMicroBatch(wide, plan, bytes(3_561_496_575));
  assert.deepEqual(
    [below.kind, below.maxMicroBatch, below.failing?.peakBytes, below.failing?.minimumExcessBytes],
    ["none", null, null, 1],
  );
});

test("P8-15 comparison uses actual peaks, changes sign, and never fills unknown values with zero", () => {
  const l = estimate({ method: "lora" });
  const r = estimate();
  const peak = (a: typeof l, b: typeof r) =>
    compareAdapterMemory(a, b).find((row) => row.field === "peakBytes");
  const same = compareAdapterMemory(l, l);
  assert.ok(same.length > 0 && same.every((row) => row.delta === 0));
  assert.equal(peak(l, r)?.delta, -8_061_452_288);
  assert.equal(peak(r, l)?.delta, 8_061_452_288);
  assert.equal(peak(l, estimate({ updateWorkspaceMiB: 2048 }))?.delta, -6_809_452_544);
  const missing = peak(l, estimate({ updateWorkspaceMiB: null }));
  assert.deepEqual([missing?.left, missing?.right, missing?.delta], [12_518_432_768, null, null]);
  assert.ok(missing?.unknowns.length);
});

test("P8-16 validates numeric domain and accepts independently configured layout extrema", () => {
  for (const value of [
    "",
    "1.5",
    "1e2",
    "+4",
    -1,
    1.5,
    Number.NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(() => estimate({ microBatch: value as number }));
    assert.throws(() => estimateAdapterMemory(wide, p(), bytes(value as number)));
  }
  for (const bad of [
    { microBatch: 65 },
    { sequenceLength: 8193 },
    { gradientAccumulation: 129 },
    { adapterBytes: 8 },
    { gradientBytes: 0 },
    { forwardWorkspaceMiB: 16385 },
  ]) {
    assert.throws(() => estimate(bad as Partial<Plan>));
  }
  for (const [layout, maxContext, maxRank] of [
    [small, 2048, 128],
    [wide, 8192, 256],
  ] as const) {
    const plan = {
      ...defaultAdapterPlan(layout, "qlora"),
      rank: maxRank,
      sequenceLength: maxContext,
      microBatch: 64,
      gradientAccumulation: 128,
      forwardWorkspaceMiB: 16384,
      updateWorkspaceMiB: 16384,
    };
    const max = estimateAdapterMemory(layout, plan, bytes(128 * 2 ** 30));
    assert.equal(max.nominalTokens, 64 * 128 * maxContext);
    assert.equal(
      max.components.activations,
      (layout === small ? 2 * 128 : 32 * 4096) * 64 * maxContext * 2,
    );
    assert.ok(Number.isSafeInteger(max.peakBytes));
    assert.throws(() =>
      estimateAdapterMemory(layout, { ...plan, sequenceLength: maxContext + 1 }, budget),
    );
  }
  assert.throws(() => estimateAdapterMemory(wide, p(), bytes(128 * 2 ** 30 + 1)));
  assert.equal(estimate().peakBytes, fbp);
});

test("P8-16 exact decimal input rejects coercion and identifies the offending field", () => {
  assert.equal(parseAdapterInteger("0", "capacity"), 0);
  assert.equal(parseAdapterInteger("4456980481", "capacity"), 4_456_980_481);
  for (const raw of [
    "",
    " ",
    " 0",
    "0 ",
    "1.5",
    "1e2",
    "+1",
    "-1",
    "0x10",
    "１２",
    "1\n",
    "9007199254740992",
  ]) {
    assert.throws(() => parseAdapterInteger(raw, "capacity"), /capacity/);
  }
});
