import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { standardClusterNode } from "../src/cluster-examples.ts";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { type HybridExample, hybridExample } from "../src/hybrid-examples.ts";
import {
  captureHybridSetup,
  createHybridRecord,
  previewHybridRecord,
  verifyHybridRecord,
} from "../src/hybrid-record.ts";
import { compareHybrid, observeHybrid } from "../src/hybrid-scheduling.ts";
import { captureHybrid } from "../src/hybrid-source.ts";
import type { HybridComparison, HybridMessage, HybridRun } from "../src/hybrid-types.ts";
import { comparePipeline } from "../src/pipeline-scheduling.ts";
import { capturePipeline } from "../src/pipeline-source.ts";
import { tensorExample } from "../src/tensor-examples.ts";
import { compareTensor } from "../src/tensor-scheduling.ts";

function comparison(kind: HybridExample) {
  return compareHybrid(hybridExample(kind).source);
}

const pipelined = (kind: HybridExample) => comparison(kind).runs[1];
const observation = (result: HybridComparison, step: number) =>
  observeHybrid(result, "hybrid-pipeline", step);
const ends = (run: HybridRun) => run.rows.map((row) => row.end);
const occupied = (run: HybridRun) =>
  run.stages.map(({ compute, collective, busy }) => [compute, collective, busy]);
const transfer = (message: HybridMessage) => [
  message.sender,
  message.receiver,
  message.ready,
  message.start,
  message.end,
  message.bytes,
  message.sent,
  message.complete,
];

function messagesAt(
  result: HybridComparison,
  steps: number[],
  predicate: (message: HybridMessage) => boolean,
) {
  const seen = new Map<string, HybridMessage>();
  for (const step of steps) {
    for (const message of observation(result, step).messages.filter(predicate)) {
      const key = JSON.stringify([
        message.kind,
        message.request,
        message.token,
        message.stage,
        message.sender,
        message.layer,
        message.part,
        message.phase,
        message.round,
      ]);
      seen.set(key, message);
    }
  }
  return [...seen.values()];
}

test("HP01 charges global layers once, then splits and replicates within each stage", () => {
  const run = pipelined("HP01");
  const { cards, geometry, layers } = run.plan;
  assert.deepEqual(layers, [16, 16]);
  assert.deepEqual(
    [geometry.split, geometry.replicated, geometry.vector],
    [3_959_422_976, 40_577_024, 8192],
  );
  assert.deepEqual(
    cards.map((card) => [card.node, card.gpu, card.stage, card.rank, card.global]),
    [
      ["H1", "gpu-0", 0, 0, 0],
      ["H1", "gpu-1", 0, 1, 1],
      ["H2", "gpu-0", 1, 0, 2],
      ["H2", "gpu-1", 1, 1, 3],
    ],
  );
  for (const card of cards) {
    assert.deepEqual(
      [card.split, card.replicated, card.weight, card.kvPerSlot, card.activation, card.scratch],
      [1_979_711_488, 20_288_512, 2_020_288_512, 32_768, 8192, 4096],
    );
  }
  assert.equal(
    cards.reduce((sum, card) => sum + card.weight, 0),
    8_081_154_048,
  );
  assert.equal(
    cards.reduce((sum, card) => sum + card.kvPerSlot, 0),
    131_072,
  );
  assert.deepEqual(
    run.ranks.map((rank) => rank.peak),
    Array(4).fill(2_020_431_872),
  );
  assert.deepEqual(
    pipelined("HP03").ranks.map((rank) => rank.peak),
    Array(4).fill(2_020_575_232),
  );
});

test("registered MHA and unequal query projection widths use their actual head geometry", () => {
  const reference = hybridExample("HP01").source.settings;
  for (const [modelId, ffn, layers, attention, vector, kv] of [
    ["dense", 4608, [16, 16], 2_147_483_648, 8192, 131_072],
    ["qwen3-0.6b", 3072, [14, 14], 176_160_768, 2048, 28_672],
  ] as const) {
    const nodes = ["H1", "H2"].map((id) =>
      standardClusterNode(id, id, [modelId], 8 * 1024 ** 3, 1, 2, 8192),
    );
    const source = captureHybrid(nodes, {
      ...reference,
      modelId,
      ffn,
      layers: [...layers],
      ffnSource: modelId === "dense" ? "teaching" : "manual",
    });
    const run = compareHybrid(source).runs[1];
    assert.deepEqual(run.plan.blockers, []);
    assert.deepEqual(
      [run.plan.geometry.attention, run.plan.geometry.vector, run.plan.cards[0].kvPerSlot],
      [attention, vector, kv],
    );
    if (modelId === "qwen3-0.6b") {
      assert.equal(run.plan.cards[0].weight, 531_431_424);
      assert.equal(run.plan.pools.find((pool) => pool.kind === "storage")?.required, null);
    }
  }
});

test("one card per distinct host matches Phase 32 pipeline timing under the same costs", () => {
  const reference = hybridExample("HP03").source.settings;
  const nodes = ["H1", "H2", "H3", "H4"].map((id) => standardClusterNode(id, id, ["gqa"]));
  const bindings = nodes.map(({ id: node }) => ({
    node,
    engineDeviceId: "engine-0",
    modelDeviceId: "model-0",
  }));
  const links = nodes.map(({ id: from }, index) => ({
    from,
    to: nodes[(index + 1) % nodes.length].id,
    bandwidth: 2048,
    latency: 1,
    enabled: true,
  }));
  const source = captureHybrid(nodes, {
    ...reference,
    attention: 4,
    feedForward: 4,
    bindings,
    members: nodes.map(({ id: node }) => ({ node, gpu: "gpu-0", multiplier: 1 })),
    links: links.map((link) => ({ ...link, fromGpu: null, toGpu: null })),
  });
  const legacy = comparePipeline(
    capturePipeline(
      nodes,
      bindings.map((binding) => ({
        ...binding,
        shards: [{ deviceId: "gpu-0", layers: 8 }],
        stepsPerLayer: 8,
      })),
      "gqa",
      "sglang",
      8192,
      2,
      links,
      reference.requests,
      [],
    ),
  ).runs[1];
  const pp = compareHybrid(source).runs[3];
  assert.deepEqual(ends(pp), [273, 337]);
  assert.deepEqual(
    ends(pp),
    legacy.requests.map((row) => row.terminal),
  );
  assert.equal(pp.sent, legacy.totals.sent);
  assert.deepEqual(
    pp.stages.map((stage) => stage.busy),
    legacy.stages.map((stage) => stage.busy),
  );
});

test("HP02 ring commits and both physical forwards precede stage 1 service", () => {
  const result = comparison("HP02");
  const run = result.runs[1];
  assert.deepEqual(
    [
      run.lastDelivery,
      run.rounds,
      run.collectives,
      run.messages,
      run.ring,
      run.forward,
      run.feedback,
      run.sent,
      run.remote,
    ],
    [652, 128, 64, 259, 1_048_576, 16_384, 4, 1_064_964, 16_388],
  );
  assert.deepEqual(occupied(run), [
    [256, 64, 320],
    [256, 64, 320],
  ]);
  const firstLayer = messagesAt(
    result,
    [8, 9, 10, 18, 19, 20],
    (message) => message.kind === "ring" && message.stage === 0 && message.layer === 1,
  );
  assert.deepEqual(
    firstLayer.map((message) => [
      message.part,
      message.phase,
      message.sender,
      message.receiver,
      message.block,
      message.ready,
      message.start,
      message.end,
      message.bytes,
      message.sent,
      message.complete,
    ]),
    [
      ["attention", "reduce-scatter", 0, 1, 1, 8, 8, 9, 4096, 4096, true],
      ["attention", "reduce-scatter", 1, 0, 0, 8, 8, 9, 4096, 4096, true],
      ["attention", "all-gather", 0, 1, 0, 9, 9, 10, 4096, 4096, true],
      ["attention", "all-gather", 1, 0, 1, 9, 9, 10, 4096, 4096, true],
      ["ffn", "reduce-scatter", 0, 1, 1, 18, 18, 19, 4096, 4096, true],
      ["ffn", "reduce-scatter", 1, 0, 0, 18, 18, 19, 4096, 4096, true],
      ["ffn", "all-gather", 0, 1, 0, 19, 19, 20, 4096, 4096, true],
      ["ffn", "all-gather", 1, 0, 1, 19, 19, 20, 4096, 4096, true],
    ],
  );
  const forwards = messagesAt(result, [320, 325, 330], (message) => message.kind === "forward");
  assert.deepEqual(forwards.map(transfer), [
    [0, 0, 320, 320, 325, 8192, 8192, true],
    [1, 1, 320, 325, 330, 8192, 8192, true],
  ]);
  assert.deepEqual(observation(result, 325).active, []);
  assert.deepEqual(
    observation(result, 330).active.map(({ request, stage, layer, start }) => [
      request,
      stage,
      layer,
      start,
    ]),
    [["A", 1, 17, 330]],
  );
  assert.deepEqual([run.rows[0].release, run.rows[0].end], [650, 652]);
  assert.deepEqual(
    messagesAt(result, [650, 651, 652], (message) => message.kind === "feedback").map(transfer),
    [[0, 0, 650, 650, 652, 4, 4, true]],
  );
});

test("HP03 compares all four columns, stage exposure and invariance under translation", () => {
  const result = comparison("HP03");
  assert.deepEqual(result.runs.map(ends), [
    [652, 1304],
    [652, 972],
    [1024, 2048],
    [1035, 1291],
  ]);
  const [serial, parallel, tp, pp] = result.runs;
  assert.deepEqual(
    result.runs.map(({ sent, remote }) => [sent, remote]),
    [
      [2_129_928, 32_776],
      [2_129_928, 32_776],
      [6_291_456, 3_145_728],
      [49_160, 16_392],
    ],
  );
  assert.deepEqual(occupied(serial), [
    [512, 128, 640],
    [512, 128, 640],
  ]);
  assert.deepEqual(occupied(parallel), occupied(serial));
  assert.deepEqual(
    [
      serial.exposure,
      parallel.exposure,
      serial.rows[1].start,
      parallel.rows[1].start,
      parallel.rows[1].ready,
    ],
    [1300, 970, 652, 0, 320],
  );
  assert.deepEqual([pp.forward, pp.feedback], [49_152, 8]);
  assert.equal(result.speedup, 1304 / 972);
  assert.deepEqual(
    messagesAt(result, [320, 325, 330, 640, 645, 650], (message) => message.kind === "forward").map(
      (message) => [message.request, ...transfer(message)],
    ),
    [
      ["A", 0, 0, 320, 320, 325, 8192, 8192, true],
      ["A", 1, 1, 320, 325, 330, 8192, 8192, true],
      ["B", 0, 0, 640, 640, 645, 8192, 8192, true],
      ["B", 1, 1, 640, 645, 650, 8192, 8192, true],
    ],
  );
  const translated = comparison("HP03-shifted");
  assert.deepEqual(
    translated.runs.map((run) => ends(run).map((step) => step - 100)),
    result.runs.map(ends),
  );
  assert.deepEqual(
    translated.runs.map((run) => run.exposure),
    result.runs.map((run) => run.exposure),
  );
  assert.equal(translated.speedup, result.speedup);

  const single = comparison("HP03-window1");
  assert.deepEqual(single.runs[0], {
    ...single.runs[1],
    plan: { ...single.runs[1].plan, column: "hybrid-serial" },
  });
  for (const step of [0, 8, 320, 325, 650, 652, 972, 1304]) {
    assert.deepEqual(observeHybrid(single, "hybrid-serial", step), observation(single, step));
  }

  const tensor = tensorExample("TP05");
  const [a0, b0, a1, b1] = tensor.source.settings.members;
  tensor.source.settings.members = [a0, a1, b0, b1];
  const original = compareTensor(tensor.source).runs[2];
  assert.equal(tp.rows[0].end, original.end);
  assert.equal(tp.sent / 2, original.sent);
  assert.deepEqual(
    tp.plan.cards.map((card) => card.weight),
    original.budget.cards.map((card) => card.weight),
  );
});

test("HP04 isolates downstream queue, rank wait, and link contention", () => {
  const layers = pipelined("HP04");
  assert.deepEqual(ends(layers), [652, 1132]);
  assert.deepEqual(occupied(layers), [
    [256, 64, 320],
    [768, 192, 960],
  ]);
  assert.equal(layers.rows[1].ready, 480);
  const card = pipelined("HP04-slow-card");
  assert.deepEqual(ends(card), [908, 1484]);
  assert.deepEqual(
    card.ranks.map((rank) => rank.wait),
    [512, 0, 0, 0],
  );
  assert.deepEqual(occupied(card), [
    [1024, 128, 1152],
    [512, 128, 640],
  ]);
  const link = comparison("HP04-slow-link");
  assert.deepEqual(ends(link.runs[1]), [1156, 1670]);
  assert.deepEqual(
    messagesAt(link, [320, 577, 640, 834, 1091, 1348], (message) => message.kind === "forward").map(
      (message) => [message.request, ...transfer(message)],
    ),
    [
      ["A", 0, 0, 320, 320, 577, 8192, 8192, true],
      ["A", 1, 1, 320, 577, 834, 8192, 8192, true],
      ["B", 0, 0, 640, 834, 1091, 8192, 8192, true],
      ["B", 1, 1, 640, 1091, 1348, 8192, 8192, true],
    ],
  );
});

test("HP05 one-byte transitions preserve atomic admission and framework slot rounding", () => {
  const fits = pipelined("HP05-exact-two");
  assert.deepEqual(ends(fits), [652, 972]);
  assert.deepEqual(
    fits.rows.map((row) => row.start),
    [0, 0],
  );
  assert.equal(fits.plan.cards[3].available, 2_020_575_232);
  for (const kind of ["HP05", "HP05-exact-one"] as const) {
    const result = comparison(kind);
    const run = result.runs[1];
    assert.deepEqual(
      run.rows.map((row) => [row.start, row.release, row.end]),
      [
        [0, 650, 652],
        [650, 1300, 1302],
      ],
    );
    assert.deepEqual(observation(result, 650).reserved, ["B"]);
    assert.deepEqual(observation(result, 650).admitted, ["A", "B"]);
    assert.deepEqual(
      run.ranks.map((rank) => rank.peak),
      Array(4).fill(2_020_431_872),
    );
  }
  const rejected = comparison("HP05-rejected");
  assert.deepEqual(
    rejected.runs[1].rows.map((row) => [row.status, row.end, row.shortages[3]]),
    [
      ["rejected", 0, 1],
      ["rejected", 0, 1],
    ],
  );
  assert.equal(rejected.runs[1].sent, 0);
  assert.equal(rejected.speedup, null);
  assert.deepEqual(
    rejected.runs[1].ranks.map((rank) => rank.peak),
    Array(4).fill(2_020_288_512),
  );
  const vllm = pipelined("HP05-vllm-rejected");
  assert.deepEqual(
    vllm.rows.map((row) => [row.slots, row.shortages[3]]),
    [
      [16, 393_216],
      [16, 393_216],
    ],
  );
  assert.deepEqual(
    pipelined("HP05-vllm-fit").ranks.map((rank) => rank.peak),
    Array(4).fill(2_021_361_664),
  );

  const local = pipelined("HP05-local-fit");
  assert.deepEqual(local.plan.blockers, []);
  assert.equal(local.plan.cards[3].available, 2 * 1024 ** 3 - 17);
  assert.deepEqual(
    local.plan.pools
      .filter((pool) => pool.kind === "storage")
      .map((pool) => [pool.available, pool.required]),
    [[8_000_000_064, 8_000_000_064]],
  );
  assert(pipelined("HP05-local-blocked").plan.blockers.length);
});

test("HP06 matches every shared-direction send in the independent tiny event table", () => {
  const result = comparison("HP06");
  const run = result.runs[1];
  assert.deepEqual(ends(run), [19, 25]);
  assert.equal(run.exposure, 24);
  assert.deepEqual(occupied(run), [
    [4, 10, 14],
    [4, 12, 16],
  ]);
  assert.deepEqual(
    [run.ring, run.forward, run.feedback, run.sent, run.remote],
    [256, 64, 8, 328, 328],
  );
  assert.deepEqual(
    run.directions
      .filter((direction) => direction.sent)
      .map((direction) => direction.sent)
      .sort((a, b) => a - b),
    [160, 168],
  );
  assert.equal(
    run.directions.reduce((sum, direction) => sum + direction.queued, 0),
    12,
  );
  assert(result.runs.slice(2).every((reference) => reference.plan.blockers.length));
  const events = messagesAt(
    result,
    Array.from({ length: 26 }, (_, step) => step),
    () => true,
  );
  const ring = events.filter((message) => message.kind === "ring");
  const table = [
    [
      "A",
      0,
      [
        [1, 1],
        [2, 2],
        [4, 4],
        [5, 5],
      ],
    ],
    [
      "B",
      0,
      [
        [7, 8],
        [9, 9],
        [11, 11],
        [12, 13],
      ],
    ],
    [
      "A",
      1,
      [
        [9, 10],
        [11, 12],
        [14, 16],
        [17, 17],
      ],
    ],
    [
      "B",
      1,
      [
        [19, 19],
        [20, 20],
        [22, 22],
        [23, 23],
      ],
    ],
  ] as const;
  for (const [id, stage, rounds] of table) {
    const actual = ring.filter((message) => message.request === id && message.stage === stage);
    assert.equal(actual.length, 8);
    for (const [index, [ready, start]] of rounds.entries()) {
      const part = index < 2 ? "attention" : "ffn";
      const phase = index % 2 === 0 ? "reduce-scatter" : "all-gather";
      assert.deepEqual(
        actual.filter((message) => message.part === part && message.phase === phase).map(transfer),
        [
          [0, 1, ready, start, start + 1, 8, 8, true],
          [1, 0, ready, start, start + 1, 8, 8, true],
        ],
      );
    }
  }
  assert.deepEqual(events.filter((message) => message.kind !== "ring").map(transfer), [
    [0, 0, 6, 6, 8, 16, 16, true],
    [1, 1, 6, 6, 8, 16, 16, true],
    [0, 0, 14, 14, 16, 16, 16, true],
    [1, 1, 14, 14, 16, 16, 16, true],
    [0, 0, 18, 18, 19, 4, 4, true],
    [0, 0, 24, 24, 25, 4, 4, true],
  ]);
  for (const direction of run.directions) {
    const actual = events
      .filter((message) => message.direction === direction.direction)
      .sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
    for (let index = 1; index < actual.length; index++) {
      assert((actual[index - 1].end ?? 0) <= (actual[index].start ?? 0), direction.direction);
    }
  }

  const { nodes, source } = hybridExample("HP06");
  const reordered = compareHybrid(
    captureHybrid([...nodes].reverse(), {
      ...source.settings,
      links: [...source.settings.links].reverse(),
    }),
  );
  assert.deepEqual(reordered.runs, result.runs);
  assert(
    pipelined("HP06-grouped").directions.every(
      (direction) => !direction.remote || direction.ring === 0,
    ),
  );
});

test("HP07 consumes feedback before producing another position and respects FIFO", () => {
  const result = comparison("HP07");
  assert.deepEqual(ends(result.runs[1]), [1304, 1624]);
  for (const [step, request, token] of [
    [0, "A", 1],
    [320, "B", 1],
    [652, "A", 2],
    [972, "B", 2],
  ] as const) {
    assert.deepEqual(
      observation(result, step)
        .active.filter((item) => item.stage === 0)
        .map((item) => [item.request, item.token, item.layer, item.start]),
      [[request, token, 1, step]],
    );
  }
  assert.deepEqual(
    result.runs[1].rows.map((row) => row.release),
    [1302, 1622],
  );
  assert.equal(result.runs[1].feedback, 16);
  assert.deepEqual(observation(result, 652).reserved, ["A", "B"]);
  for (const [kind, step, id] of [
    ["HP07-simultaneous", 652, "A"],
    ["HP07-simultaneous", 972, "C"],
    ["HP07-earlier", 651, "C"],
    ["HP07-earlier", 971, "A"],
  ] as const) {
    assert.deepEqual(
      observation(comparison(kind), step)
        .active.filter((item) => item.stage === 0)
        .map((item) => [item.request, item.start]),
      [[id, step]],
    );
  }
  const queue = pipelined("HP07-queue").rows;
  assert.deepEqual(
    queue.map((row) => [row.id, row.start, row.status]),
    [
      ["A", 0, "delivered"],
      ["B", 650, "delivered"],
      ["C", 1300, "delivered"],
      ["D", null, "rejected"],
    ],
  );
  assert.equal(queue[3].end, 1);
});

test("HP08 preserves parameter remainders and blocks only affected columns", () => {
  const run = pipelined("HP08");
  assert.deepEqual(run.plan.layers, [11, 10, 11]);
  assert.deepEqual(
    run.plan.cards.map((card) => [card.replicated, card.weight, card.kvPerSlot]),
    [
      [13_948_352, 1_388_948_352, 22_528],
      [13_948_352, 1_388_948_352, 22_528],
      [12_680_320, 1_262_680_320, 20_480],
      [12_680_320, 1_262_680_320, 20_480],
      [13_948_353, 1_388_948_354, 22_528],
      [13_948_353, 1_388_948_354, 22_528],
    ],
  );
  assert.equal(
    run.plan.cards.reduce((sum, card) => sum + card.weight, 0),
    8_081_154_052,
  );
  for (const [kind, available] of [
    ["HP08", [true, true, false, false]],
    ["HP08-ffn", [true, true, false, true]],
    ["HP08-odd-kv", [false, false, false, true]],
    ["HP08-disabled", [false, false, true, true]],
    ["HP08-missing", [false, false, false, false]],
    ["HP08-residency", [true, true, false, true]],
  ] as const) {
    assert.deepEqual(
      comparison(kind).runs.map((run) => run.plan.blockers.length === 0),
      available,
      kind,
    );
  }
  const scarce = comparison("HP08-residency").runs[2];
  assert.equal(scarce.plan.cards[3].weight - scarce.plan.cards[3].available, 40_290_304);
  const { nodes, source } = hybridExample("HP03");
  assert.throws(() =>
    captureHybrid(nodes, { ...source.settings, ffn: 262_144, ffnSource: "manual" }),
  );
});

test("HP09 settles completed and partial messages at the precise offline boundary", () => {
  const faults = [
    ["HP09-delay-end", 9, 4096, 0, 0, 0],
    ["HP09", 10, 5120, 0, 0, 0],
    ["HP09-forward-ready", 320, 524_288, 0, 32, 64],
    ["HP09-forward-first", 325, 532_480, 8192, 32, 64],
    ["HP09-forward-partial", 327, 534_528, 10_240, 32, 64],
    ["HP09-forward-last", 330, 540_672, 16_384, 32, 64],
  ] as const;
  for (const [kind, step, sent, remote, collectives, rounds] of faults) {
    const result = comparison(kind);
    const run = result.runs[1];
    assert.deepEqual(
      [run.end, run.sent, run.remote, run.collectives, run.rounds],
      [step, sent, remote, collectives, rounds],
      kind,
    );
    assert.deepEqual(
      run.rows.map((row) => [row.status, row.release, row.outputs]),
      [["failed", step, 0]],
    );
    assert.equal(run.feedback, 0);
    const state = observation(result, step);
    assert(state.active.every((item) => item.stage === 0));
    assert.deepEqual(state.reserved, []);
    assert.deepEqual(state.admitted, []);
  }
  const partial = observation(comparison("HP09-forward-partial"), 327);
  assert(
    partial.messages.some(
      (message) =>
        message.kind === "forward" &&
        message.sender === 1 &&
        message.start === 325 &&
        message.sent === 2048 &&
        !message.complete,
    ),
  );
  const { nodes, source } = hybridExample("HP02");
  for (const [step, sent, collectives, rounds] of [
    [0, 0, 0, 0],
    [9, 8192, 0, 1],
    [10, 16_384, 1, 2],
  ]) {
    const result = compareHybrid(
      captureHybrid(nodes, {
        ...source.settings,
        offline: [{ node: "H1", gpu: "gpu-1", step }],
      }),
    );
    assert.deepEqual(
      [result.runs[1].sent, result.runs[1].collectives, result.runs[1].rounds],
      [sent, collectives, rounds],
    );
  }
});

test("HP10 protects transferred final feedback and finalizes each affected request once", () => {
  const result = comparison("HP10-late-arrival");
  const [serial, parallel] = result.runs;
  const terminal = (run: HybridRun) =>
    run.rows.map(({ id, status, release, end, outputs }) => [id, status, release, end, outputs]);
  assert.deepEqual(terminal(parallel), [
    ["A", "delivered", 650, 652, 1],
    ["B", "failed", 650, 650, 0],
    ["C", "rejected", null, 651, 0],
  ]);
  assert.deepEqual(terminal(serial), [
    ["A", "delivered", 650, 652, 1],
    ["B", "rejected", null, 650, 0],
    ["C", "rejected", null, 651, 0],
  ]);
  assert.equal(result.speedup, null);
  assert.equal(parallel.feedback, 4);
  assert.deepEqual(observation(result, 650).reserved, []);
  assert.deepEqual(observation(result, 650).admitted, ["A"]);
  const unfinished = pipelined("HP10-unfinished");
  assert.deepEqual(
    [
      unfinished.end,
      unfinished.rows[0].status,
      unfinished.rows[0].outputs,
      unfinished.discardedTokens,
      unfinished.feedback,
    ],
    [651, "failed", 1, 1, 0],
  );
  for (const kind of ["HP10-final-feedback", "HP10-delivery"] as const) {
    assert.deepEqual(terminal(pipelined(kind)), [["A", "delivered", 650, 652, 1]]);
  }
  const { nodes, source } = hybridExample("HP02");
  const late = compareHybrid(
    captureHybrid(nodes, {
      ...source.settings,
      offline: [{ node: "H2", gpu: "gpu-1", step: 653 }],
    }),
  );
  assert.equal(late.runs[1].end, 652);
});

test("HP11 opens two hybrid records alongside v13 histories and detects a valid evidence edit", () => {
  const legacy = decodeExperiment(readFileSync("examples/phase33-reference/TP09.llmlab", "utf8"));
  const first = comparison("HP03");
  const current = hybridExample("HP11");
  const slow = compareHybrid(current.source);
  const records = [
    createHybridRecord("HP03", "四列对照", "A", first, { column: "hybrid-pipeline", step: 325 }),
    createHybridRecord("HP04-slow-link", "慢方向", "A", slow),
  ];
  const sourceProject = {
    ...legacy,
    hybrid: {
      version: 1 as const,
      setups: [captureHybridSetup("A", current.nodes, current.source)],
      records,
    },
  };
  const blob = encodeExperiment(sourceProject, false);
  const reopened = decodeExperiment(blob);
  assert.equal(reopened.fileSchema, 14);
  assert.equal(reopened.preHybridSchemaVersion, 13);
  assert(reopened.hybrid);
  assert.deepEqual(reopened.tensor, legacy.tensor);
  assert.deepEqual(reopened.pipeline, legacy.pipeline);
  assert.deepEqual(reopened.cluster, legacy.cluster);
  assert.deepEqual(reopened.routingRecords, legacy.routingRecords);
  assert.deepEqual(reopened.schedulingRecords, legacy.schedulingRecords);
  assert.deepEqual(
    reopened.hybrid.records.map((record) => {
      const verification = verifyHybridRecord(record);
      assert.equal(verification.status, "consistent");
      return verification.computed?.runs[1].lastDelivery;
    }),
    [972, 1670],
  );
  const emptySetups = { ...reopened, hybrid: { ...reopened.hybrid, setups: [] } };
  assert.equal(decodeExperiment(encodeExperiment(emptySetups, false)).hybrid?.records.length, 2);
  assert.equal(
    decodeExperiment(encodeExperiment({ ...reopened, hybrid: undefined }, false)).fileSchema,
    13,
  );

  const edited = structuredClone(current.source.settings);
  edited.links = edited.links.map((link) =>
    link.from === "H1" && link.to === "H2" ? { ...link, bandwidth: 1024, latency: 1 } : link,
  );
  edited.requests[1].outputTokens = 2;
  const preview = previewHybridRecord(current.nodes, edited, records[0]);
  assert.equal(edited.requests[1].outputTokens, 2);
  assert.equal(preview.settings.requests[1].outputTokens, 1);
  assert.equal(
    preview.settings.links.find((link) => link.from === "H1" && link.to === "H2")?.bandwidth,
    1024,
  );
  assert.deepEqual(ends(compareHybrid(preview.source).runs[1]), [660, 980]);

  const changed = { ...sourceProject, hybrid: structuredClone(sourceProject.hybrid) };
  const target = changed.hybrid.records[0].expected[1].observations.selected?.messages.find(
    (message) => message.kind === "forward" && message.sender === 1,
  );
  assert(target);
  assert.equal(target.ready, 320);
  target.ready = 321;
  const changedOpened = decodeExperiment(encodeExperiment(changed, false));
  assert(changedOpened.hybrid);
  const verification = verifyHybridRecord(changedOpened.hybrid.records[0]);
  assert.equal(verification.status, "different");
  assert.match(
    verification.firstDifference?.path ?? "",
    /hybrid-pipeline.*step 325.*forward.*ready/,
  );
  assert.deepEqual(
    [verification.firstDifference?.expected, verification.firstDifference?.actual],
    [321, 320],
  );

  for (const attempt of [{ stage: 8 }, { receiver: 0 }, { bytes: 8193 }]) {
    Object.assign(target, attempt);
    assert.throws(() =>
      decodeExperiment(
        JSON.stringify({
          ...JSON.parse(blob),
          hybrid: changed.hybrid,
        }),
      ),
    );
    Object.assign(target, { stage: 0, receiver: 1, bytes: 8192 });
  }
  const exact = blob.padEnd(blob.length + 2 ** 20 - Buffer.byteLength(blob));
  assert.equal(Buffer.byteLength(exact), 2 ** 20);
  assert.equal(decodeExperiment(exact).fileSchema, 14);
  assert.throws(() => decodeExperiment(`${exact} `), /size|byte|large|limit/i);
  assert.throws(() => decodeExperiment(blob.replace("{", '{"schemaVersion":14,')), /duplicate/i);
});

test("HP12 supports a clock above uint32, partial final transfers, and both maximum grids", () => {
  const result = comparison("HP12");
  const run = result.runs[1];
  assert.deepEqual(
    [
      run.lastDelivery,
      run.collectives,
      run.rounds,
      run.messages,
      run.ring,
      run.forward,
      run.feedback,
    ],
    [6_488_744_192, 32_768, 196_608, 786_752, 25_769_803_776, 33_554_432, 256],
  );
  assert.deepEqual(
    run.plan.cards.map((card) => [card.weight, card.kvPerSlot, card.activation, card.scratch]),
    Array.from({ length: 8 }, () => [554_101_112_832, 65_536, 131_072, 32_768]),
  );
  const finalRound = observation(result, 6_488_744_123).messages.filter(
    (message) => message.kind === "ring",
  );
  assert.equal(finalRound.length, 4);
  assert(
    finalRound.every(
      (message) => message.token === 64 && message.end === null && !message.complete,
    ),
  );
  assert.equal(
    finalRound.reduce((sum, message) => sum + message.sent, 0),
    131_068,
  );
  const finalFeedback = observation(result, 6_488_744_191).messages.find(
    (message) => message.kind === "feedback",
  );
  assert.deepEqual(
    finalFeedback && [finalFeedback.bytes, finalFeedback.sent, finalFeedback.complete],
    [4, 3, false],
  );
  assert.equal(observation(result, 2 ** 32).step, 2 ** 32);
  assert.throws(() => observation(result, 6_488_744_193), /step|clock|range/i);
  for (const [kind, collectives, rounds, sends] of [
    ["HP12-grid", 4096, 24_576, 98_304],
    ["HP12-grid-256", 32_768, 196_608, 786_432],
  ] as const) {
    const grid = pipelined(kind);
    assert.deepEqual(
      [
        grid.plan.cards.length,
        grid.rows.length,
        grid.deliveredTokens,
        grid.collectives,
        grid.rounds,
        grid.messages,
      ],
      [16, 16, 64, collectives, rounds, sends + 768 + 64],
    );
    assert.equal(grid.rows[15].status, "delivered");
    assert.equal(grid.ranks[15].global, 15);
    assert.equal(grid.stages[3].busy, (kind === "HP12-grid" ? 160 : 1280) * 64);
    if (kind === "HP12-grid-256") assert.equal(grid.plan.cards[15].weight, 4_121_731_072);
  }
});

test("rejects unsafe or invalid Phase 34 workload limits", () => {
  const { nodes, source } = hybridExample("HP03");
  const s = source.settings;
  const requests = Array.from({ length: 17 }, (_, index) => ({
    id: `A${index}`,
    arrivalStep: 0,
    inputTokens: 1,
    outputTokens: 1,
  }));
  for (const patch of [
    { requests },
    { requests: [{ ...s.requests[0], outputTokens: 64 }, s.requests[1]] },
    { window: 0 },
    { window: 9 },
    { window: 2.5 },
    { links: [{ ...s.links[0], bandwidth: 0 }, ...s.links.slice(1)] },
    { links: [...s.links, s.links[0]] },
    { layers: [0, 32] },
    { members: s.members.slice(1) },
    { members: [s.members[1], ...s.members.slice(1)] },
    { offline: [{ node: "H2", gpu: null, step: Number.MAX_SAFE_INTEGER + 1 }] },
    { offline: [{ node: "H2", gpu: null, step: -1 }] },
    { requests: [{ ...s.requests[0], arrivalStep: 0.5 }] },
  ]) {
    assert.throws(() => captureHybrid(nodes, { ...s, ...patch }), JSON.stringify(patch));
  }
});
