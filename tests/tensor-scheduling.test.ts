import assert from "node:assert/strict";
import { test } from "node:test";
import { tensorExample } from "../src/tensor-examples.ts";
import { compareTensor, compareTensorAsync, observeTensor } from "../src/tensor-scheduling.ts";
import type { TensorPoint } from "../src/tensor-types.ts";

const first: TensorPoint = {
  degree: 2,
  request: "A",
  token: 1,
  layer: 1,
  part: "attention",
  phase: "reduce-scatter",
  round: 0,
};

test("TP03 produces independent column totals and first-layer intervals", () => {
  const source = tensorExample("TP03").source;
  const input = structuredClone(source);
  const { runs } = compareTensor(source);
  assert.deepEqual(source, input);
  assert.deepEqual(
    runs.map(({ end }) => end),
    [1024, 640, 640],
  );
  assert.deepEqual(
    runs.map(({ compute }) => compute),
    [1024, 512, 256],
  );
  assert.deepEqual(
    runs.map(({ communication }) => communication),
    [0, 128, 384],
  );
  assert.deepEqual(
    runs.map(({ collectives }) => collectives),
    [0, 64, 64],
  );
  assert.deepEqual(
    runs.map(({ sent }) => sent),
    [0, 1_048_576, 3_145_728],
  );
  assert.deepEqual(
    runs.map(({ messages }) => messages),
    [0, 256, 1536],
  );
  assert.deepEqual(
    runs.map(({ speedup }) => speedup),
    [1, 1.6, 1.6],
  );
  assert.deepEqual(
    runs.map(({ efficiency }) => efficiency),
    [1, 0.8, 0.4],
  );
  assert.deepEqual(
    runs.map(({ ranks }) => ranks[0].peak),
    [8_000_532_480, 4_040_851_456, 2_061_006_848],
  );

  const two = runs[1];
  const gathers: TensorPoint = { ...first, phase: "all-gather" };
  const points: TensorPoint[] = [
    first,
    gathers,
    { ...first, part: "ffn" },
    { ...gathers, part: "ffn" },
    { ...first, layer: 2 },
  ];
  assert.deepEqual(
    points.map((point) => {
      const observation = observeTensor(two, point);
      assert.ok(observation?.complete);
      return [observation.start, observation.end];
    }),
    [
      [8, 9],
      [9, 10],
      [18, 19],
      [19, 20],
      [28, 29],
    ],
  );
  assert.equal(observeTensor(two, first, 7), null);
  assert.equal(observeTensor(two, first, 10_000), null);
  assert.deepEqual(
    observeTensor(two, first, 8)?.transfers.map((edge) => [
      edge.sender,
      edge.receiver,
      edge.start,
      edge.end,
      edge.block,
      edge.sent,
      edge.complete,
    ]),
    [
      [0, 1, 8, 8, 1, 0, false],
      [1, 0, 8, 8, 0, 0, false],
    ],
  );
  assert.equal(observeTensor(two, first, 9)?.complete, true);
});

test("TP04 distinguishes a slow card from a slow physical direction", () => {
  const source = tensorExample("TP04").source;
  const slowCard = compareTensor(source).runs[1];
  assert.deepEqual([slowCard.end, slowCard.compute, slowCard.communication], [1152, 1024, 128]);
  assert.deepEqual(
    slowCard.ranks.map(({ busy, wait, syncWait }) => [busy, wait, syncWait]),
    [
      [512, 512, 0],
      [1024, 0, 0],
    ],
  );

  source.settings.members[1].multiplier = 1;
  const slow = source.settings.links.find(
    (link) => link.fromGpu === "gpu-0" && link.toGpu === "gpu-1",
  );
  assert.ok(slow);
  slow.bandwidth = 1024;
  slow.latency = 1;
  const slowDirection = compareTensor(source).runs[1];
  assert.deepEqual(
    [slowDirection.end, slowDirection.compute, slowDirection.communication],
    [1152, 512, 640],
  );
  assert.deepEqual(
    slowDirection.ranks.map(({ wait, syncWait }) => [wait, syncWait]),
    [
      [0, 0],
      [0, 0],
    ],
  );
  assert.deepEqual(
    observeTensor(slowDirection, first, 9)?.transfers.map(({ start, end, sent, complete }) => [
      start,
      end,
      sent,
      complete,
    ]),
    [
      [8, 9, 0, false],
      [8, 9, 4096, true],
    ],
  );
  assert.equal(observeTensor(slowDirection, { ...first, phase: "all-gather" })?.start, 13);

  source.settings.offline = [{ node: "H1", gpu: "gpu-1", step: 10 }];
  const partial = compareTensor(source).runs[1];
  assert.equal(partial.rounds, 0);
  assert.equal(partial.sent, 5120);
  assert.deepEqual(
    partial.directions.map(({ completed }) => completed),
    [0, 1],
  );

  source.settings.members[1].multiplier = 2;
  const partialCompute = compareTensor(source).runs[1];
  assert.deepEqual(
    partialCompute.ranks.map(({ busy, wait }) => [busy, wait]),
    [
      [8, 2],
      [10, 0],
    ],
  );
});

test("TP05 serializes shared directions and accounts for queue and barrier time separately", () => {
  const source = tensorExample("TP05").source;
  const interleaved = compareTensor(source).runs[2];
  const [a0, b0, a1, b1] = source.settings.members;
  source.settings.members = [a0, a1, b0, b1];
  const grouped = compareTensor(source).runs[2];
  assert.deepEqual(
    [grouped, interleaved].map(({ end, sent, remote, plan }) => [
      end,
      sent,
      remote,
      plan.roundSteps,
    ]),
    [
      [1024, 3_145_728, 1_572_864, 2],
      [1792, 3_145_728, 3_145_728, 4],
    ],
  );
  assert.deepEqual(
    interleaved.directions.map(({ sent, busy, queued, completed }) => [
      sent,
      busy,
      queued,
      completed,
    ]),
    [
      [1_572_864, 1536, 768, 768],
      [1_572_864, 1536, 768, 768],
    ],
  );
  assert.deepEqual(
    interleaved.ranks.map(({ syncWait }) => syncWait),
    [0, 768, 0, 0],
  );

  const point = { ...first, degree: 4 };
  const firstRound = observeTensor(interleaved, point);
  assert.deepEqual(
    firstRound?.transfers.map(({ sender, receiver, start, end, block }) => [
      sender,
      receiver,
      start,
      end,
      block,
    ]),
    [
      [0, 1, 4, 6, 3],
      [1, 2, 4, 6, 0],
      [2, 3, 6, 8, 1],
      [3, 0, 6, 8, 2],
    ],
  );
  assert.deepEqual(
    observeTensor(interleaved, point, 6)?.transfers.map(({ sent }) => sent),
    [2048, 2048, 0, 0],
  );
  assert.equal(observeTensor(interleaved, { ...point, round: 1 })?.start, 8);

  source.settings.members = [a0, b0, a1, b1];
  source.settings.offline = [{ node: "H2", gpu: "gpu-1", step: 6 }];
  const interrupted = compareTensor(source).runs[2];
  assert.deepEqual([interrupted.rounds, interrupted.messages, interrupted.sent], [0, 2, 4096]);
  assert.deepEqual(
    observeTensor(interrupted, point, 6)?.transfers.map(({ sender, complete }) => [
      sender,
      complete,
    ]),
    [
      [0, true],
      [1, true],
    ],
  );
  assert.equal(observeTensor(interrupted, { ...point, round: 1 }), null);
  assert.deepEqual(
    interrupted.directions.map(({ busy, queued }) => [busy, queued]),
    [
      [2, 2],
      [2, 2],
    ],
  );

  source.settings.offline[0].step = 7;
  const waiting = compareTensor(source).runs[2];
  assert.deepEqual(
    waiting.ranks.map(({ syncWait }) => syncWait),
    [0, 1, 0, 0],
  );
  assert.deepEqual([waiting.rounds, waiting.messages, waiting.sent], [0, 4, 4096]);
});

test("TP06 permits a fitting two-card candidate and rejects an atomic 1 B shortage", () => {
  const source = tensorExample("TP06").source;
  const [one, two] = compareTensor(source).runs;
  assert.equal(one.end, null);
  assert.deepEqual(one.rows, []);
  assert.equal(two.end, 640);
  assert.equal(two.speedup, null);
  assert.equal(two.rows[0].slots, 3881);
  assert.deepEqual(
    two.ranks.map(({ peak }) => peak),
    [4_294_934_528, 4_294_934_528],
  );

  source.nodes[0].faults.push({
    id: "pressure",
    target: "gpu-1",
    kind: "vram-pressure",
    bytes: 32_768,
    enabled: true,
    duration: "run",
  });
  const exact = compareTensor(source).runs[1];
  assert.equal(exact.rows[0].status, "delivered");
  assert.equal(exact.budget.cards[1].available, 4_294_934_528);
  const pressure = source.nodes[0].faults[0];
  assert.equal(pressure.kind, "vram-pressure");
  if (pressure.kind === "vram-pressure") pressure.bytes += 1;
  const short = compareTensor(source).runs[1];
  assert.equal(short.rows[0].status, "rejected");
  assert.equal(short.rows[0].start, null);
  assert.deepEqual(short.rows[0].shortages, [0, 1]);
  assert.deepEqual(
    short.ranks.map(({ peak }) => peak),
    [4_040_577_024, 4_040_577_024],
  );
  assert.deepEqual([short.compute, short.sent, short.end], [0, 0, 0]);
});

test("TP06 rejects an independent oversized row at arrival and services eligible rows in order", () => {
  const source = tensorExample("TP06").source;
  source.settings.requests = [
    { id: "A", arrivalStep: 0, inputTokens: 3, outputTokens: 1 },
    { id: "B", arrivalStep: 0, inputTokens: 3881, outputTokens: 1 },
    { id: "C", arrivalStep: 1, inputTokens: 3, outputTokens: 1 },
  ];
  const run = compareTensor(source).runs[1];
  assert.deepEqual(
    run.rows.map(({ id, status, start, end, wait, shortages }) => [
      id,
      status,
      start,
      end,
      wait,
      shortages,
    ]),
    [
      ["A", "delivered", 0, 640, 0, [0, 0]],
      ["B", "rejected", null, 0, 0, [32_768, 32_768]],
      ["C", "delivered", 640, 1280, 639, [0, 0]],
    ],
  );
  assert.deepEqual(
    run.ranks.map(({ peak, peakStep }) => [peak, peakStep]),
    [
      [4_040_851_456, 0],
      [4_040_851_456, 0],
    ],
  );

  source.settings.requests[0].arrivalStep = 3;
  source.settings.requests[0].inputTokens = 9;
  const afterIdle = compareTensor(source).runs[1];
  assert.deepEqual(
    afterIdle.rows.map(({ id, start, end }) => [id, start, end]),
    [
      ["A", 641, 1281],
      ["B", null, 0],
      ["C", 1, 641],
    ],
  );
  assert.deepEqual(
    afterIdle.ranks.map(({ peak, peakStep }) => [peak, peakStep]),
    [
      [4_041_244_672, 641],
      [4_041_244_672, 641],
    ],
  );
});

test("TP08 settles completion before offline and never starts a message at the fault step", () => {
  const source = tensorExample("TP08").source;
  const cases = [
    [0, "rejected", 0, 0, 0, 0, 0, 0],
    [6, "failed", 6, 0, 0, 0, 0, 0],
    [9, "failed", 8, 1, 0, 0, 0, 2],
    [10, "failed", 8, 2, 2048, 0, 0, 2],
    [13, "failed", 8, 5, 8192, 1, 0, 2],
    [18, "failed", 8, 10, 16384, 2, 1, 4],
    [1152, "delivered", 512, 640, 1_048_576, 128, 64, 256],
  ] as const;
  for (const [step, status, compute, communication, sent, rounds, collectives, messages] of cases) {
    source.settings.offline[0].step = step;
    const [one, two] = compareTensor(source).runs;
    assert.equal(one.end, 1024);
    assert.deepEqual(
      [
        two.end,
        two.rows[0].status,
        two.compute,
        two.communication,
        two.sent,
        two.rounds,
        two.collectives,
        two.messages,
      ],
      [step, status, compute, communication, sent, rounds, collectives, messages],
    );
    assert.equal(
      two.ranks.reduce((total, rank) => total + rank.sent, 0),
      sent,
    );
    assert.equal(
      two.ranks.reduce((total, rank) => total + rank.received, 0),
      sent,
    );
    assert.equal(
      two.directions.reduce((total, direction) => total + direction.sent, 0),
      sent,
    );
    const firstRound = observeTensor(two, first);
    if (step < 8) {
      assert.equal(firstRound, null);
    } else {
      assert.equal(firstRound?.end, Math.min(step, 13));
      assert.equal(firstRound?.complete, step >= 13);
    }
    assert.equal(observeTensor(two, { ...first, phase: "all-gather" }) !== null, step > 13);
    assert.equal(observeTensor(two, { ...first, part: "ffn" }) !== null, step > 18);
  }
});

test("TP08 ends waiting at the fault, discards completed intermediate tokens, and rejects future arrivals in place", () => {
  const source = tensorExample("TP08").source;
  source.settings.requests.push(
    { id: "B", arrivalStep: 1, inputTokens: 3, outputTokens: 1 },
    { id: "C", arrivalStep: 12, inputTokens: 3, outputTokens: 1 },
  );
  const run = compareTensor(source).runs[1];
  assert.deepEqual(
    run.rows.map(({ status, end, wait }) => [status, end, wait]),
    [
      ["failed", 10, 0],
      ["rejected", 10, 9],
      ["rejected", 12, 0],
    ],
  );
  assert.equal(run.end, 12);
  assert.equal(run.speedup, null);
  assert.deepEqual(
    observeTensor(run, first, 12)?.transfers.map(({ sent }) => sent),
    [1024, 1024],
  );

  source.settings.requests = [{ id: "A", arrivalStep: 0, inputTokens: 3, outputTokens: 2 }];
  source.settings.offline = [
    { node: "H1", gpu: null, step: 1153 },
    { node: "H1", gpu: "gpu-1", step: 1153 },
  ];
  const later = compareTensor(source).runs[1];
  assert.equal(later.rows[0].outputs, 1);
  assert.deepEqual([later.end, later.discardedTokens, later.deliveredTokens], [1153, 1, 0]);
  assert.equal(observeTensor(later, { ...first, token: 2 }), null);
  source.settings.offline.reverse();
  assert.deepEqual(compareTensor(source).runs[1], later);
});

test("TP10 jumps directly to the last round on the large clock and supports the maximum queue", () => {
  const { runs } = compareTensor(tensorExample("TP10").source);
  assert.deepEqual(
    runs.map(({ end }) => end),
    [69_632, 34_115_584, 51_924_992],
  );
  const four = runs[2];
  assert.deepEqual(
    [four.sent, four.collectives, four.rounds, four.messages],
    [201_326_592, 4096, 24_576, 98_304],
  );
  const last: TensorPoint = {
    ...first,
    degree: 4,
    token: 64,
    layer: 32,
    part: "ffn",
    phase: "all-gather",
    round: 2,
  };
  const before = observeTensor(four, last, 51_924_991);
  assert.deepEqual([before?.start, before?.end, before?.complete], [51_922_880, 51_924_991, false]);
  assert.deepEqual(
    before?.transfers.map(({ block, sent }) => [block, sent]),
    [
      [2, 2047],
      [3, 2047],
      [0, 2047],
      [1, 2047],
    ],
  );
  assert.equal(observeTensor(four, last, 51_924_992)?.complete, true);
  assert.equal(observeTensor(four, last, 51_924_993), null);
  assert.equal(observeTensor(four, { ...last, request: "X" }), null);
  assert.equal(observeTensor(four, { ...last, token: 65 }), null);
  assert.equal(observeTensor(four, { ...last, layer: 33 }), null);
  assert.equal(observeTensor(four, { ...last, round: 3 }), null);
  assert.equal(observeTensor(four, last, 51_924_991.5), null);
  const maximum = compareTensor(tensorExample("MAX").source).runs[2];
  assert.deepEqual(
    [
      maximum.rows.length,
      maximum.deliveredTokens,
      maximum.collectives,
      maximum.rounds,
      maximum.messages,
    ],
    [16, 64, 4096, 24_576, 98_304],
  );
});

test("asynchronous comparison yields between columns and cancels without a partial comparison", async () => {
  const source = tensorExample("TP03").source;
  assert.deepEqual(await compareTensorAsync(source, () => false), compareTensor(source));
  let cancelled = false;
  const timer = setTimeout(() => {
    cancelled = true;
  }, 0);
  try {
    await assert.rejects(
      compareTensorAsync(source, () => cancelled),
      { name: "AbortError" },
    );
  } finally {
    clearTimeout(timer);
  }
});
