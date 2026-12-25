import assert from "node:assert/strict";
import { test } from "node:test";
import { tensorDemo, tensorDemoPreset, tensorPlan } from "../src/tensor-ring.ts";
import type { TensorSource } from "../src/tensor-types.ts";

function localSource(): TensorSource {
  const gpus = ["G0", "G1", "G2", "G3"];
  return {
    rule: "tensor-decode-v1",
    ringRule: "ring-collective-v1",
    model: {
      definition: {
        id: "gqa",
        architecture: "gqa",
        parameters: 4_000_000_000,
        layers: 32,
        hidden: 4096,
        heads: 32,
        kvHeads: 8,
        headDim: 128,
        maxContext: 32768,
      },
      revision: null,
    },
    settings: {
      modelId: "gqa",
      engine: "sglang",
      context: 32768,
      ffn: 6656,
      attention: 16,
      feedForward: 16,
      members: gpus.map((gpu) => ({ node: "H1", gpu, multiplier: 1 })),
      bindings: [],
      links: gpus.flatMap((fromGpu) =>
        gpus
          .filter((toGpu) => toGpu !== fromGpu)
          .map((toGpu) => ({
            from: "H1",
            fromGpu,
            to: "H1",
            toGpu,
            enabled: true,
            bandwidth: 4096,
            latency: 0,
          })),
      ),
      requests: [{ id: "A", arrivalStep: 0, inputTokens: 1, outputTokens: 1 }],
      offline: [],
    },
    nodes: [],
  };
}

test("TP02 fixed two-rank preset uses the roadmap vectors", () => {
  const reduced = tensorDemoPreset("reduce-scatter");
  assert.deepEqual(reduced.output, [
    [11, 22],
    [33, 44],
  ]);
  assert.deepEqual(reduced.rounds[0].before, [
    [1, 2, 3, 4],
    [10, 20, 30, 40],
  ]);
  assert.deepEqual(reduced.rounds[0].blocks, [1, 0]);
  const complete = tensorDemoPreset("all-reduce");
  assert.deepEqual(complete.rounds[1].blocks, [0, 1]);
  assert.deepEqual(complete.output, [
    [11, 22, 33, 44],
    [11, 22, 33, 44],
  ]);
  assert.throws(() => tensorDemo("all-reduce", reduced.rounds[0].before), /Rank 1, element 1/);
  reduced.rounds[0].before[0][0] = 0;
  assert.deepEqual(tensorDemoPreset("reduce-scatter").output, [
    [11, 22],
    [33, 44],
  ]);
});

test("TP02 two ranks sum signed values and gather each owned block in rank order", () => {
  const inputs = [
    [1, -2, 0, 4],
    [10, -13, 16, -4],
  ];
  const reduced = tensorDemo("reduce-scatter", inputs);
  assert.deepEqual(reduced.output, [
    [11, -15],
    [16, 0],
  ]);
  assert.deepEqual(reduced.rounds, [
    {
      phase: "reduce-scatter",
      round: 0,
      blocks: [1, 0],
      before: inputs,
      after: [
        [11, -15, 0, 4],
        [10, -13, 16, 0],
      ],
      contributors: [
        [[0, 1], [0]],
        [[1], [0, 1]],
      ],
    },
  ]);
  const gathered = tensorDemo("all-gather", reduced.output);
  assert.deepEqual(gathered.rounds, [
    {
      phase: "all-gather",
      round: 0,
      blocks: [0, 1],
      before: [
        [11, -15, 0, 0],
        [0, 0, 16, 0],
      ],
      after: [
        [11, -15, 16, 0],
        [11, -15, 16, 0],
      ],
      contributors: [
        [[0], [1]],
        [[0], [1]],
      ],
    },
  ]);
  assert.deepEqual(tensorDemo("all-reduce", inputs).output, gathered.output);
  assert.deepEqual(
    tensorDemo("all-gather", [
      [0, -2],
      [10, -16],
    ]).output,
    [
      [0, -2, 10, -16],
      [0, -2, 10, -16],
    ],
  );
});

test("TP02 four ranks freeze sends and carry each contributor exactly once", () => {
  const inputs = [
    [1, -2, 0, 4],
    [5, 6, -7, 8],
    [9, 10, 11, -12],
    [-13, 14, 15, 16],
  ];
  const result = tensorDemo("all-reduce", inputs);
  assert.deepEqual(
    result.rounds.map(({ phase, round, blocks }) => [phase, round, blocks]),
    [
      ["reduce-scatter", 0, [3, 0, 1, 2]],
      ["reduce-scatter", 1, [2, 3, 0, 1]],
      ["reduce-scatter", 2, [1, 2, 3, 0]],
      ["all-gather", 0, [0, 1, 2, 3]],
      ["all-gather", 1, [3, 0, 1, 2]],
      ["all-gather", 2, [2, 3, 0, 1]],
    ],
  );
  assert.deepEqual(result.rounds[1].after, [
    [1, 22, 15, 4],
    [5, 6, 8, 12],
    [14, 10, 11, 0],
    [1, 24, 15, 16],
  ]);
  assert.deepEqual(result.rounds[1].contributors[2], [[1, 2], [2], [2], [0, 1, 2]]);
  assert.deepEqual(tensorDemo("reduce-scatter", inputs).output, [[2], [28], [19], [16]]);
  assert.deepEqual(
    result.output,
    Array.from({ length: 4 }, () => [2, 28, 19, 16]),
  );
  assert.deepEqual(
    result.rounds[5].contributors,
    Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => [0, 1, 2, 3])),
  );
  assert.equal(inputs[0][1], -2);
});

test("collective demo rejects unsupported sizes, ragged rows and invalid values", () => {
  assert.throws(() => tensorDemo("all-reduce", []), /2 or 4 ranks/);
  assert.throws(() => tensorDemo("all-gather", [[1], [2]]), /Rank 0/);
  assert.throws(
    () =>
      tensorDemo("reduce-scatter", [
        [1, 2, 3],
        [1, 2, 3],
      ]),
    /Rank 0/,
  );
  assert.throws(
    () =>
      tensorDemo("all-reduce", [
        [1, 2, 3, 4],
        [1, 2, 3],
      ]),
    /Rank 1/,
  );
  for (const invalid of [-17, 17, 1.5, Infinity, NaN]) {
    assert.throws(
      () =>
        tensorDemo("all-reduce", [
          [1, 2, 3, 4],
          [1, invalid, 0, 0],
        ]),
      /Rank 1, element 1/,
    );
  }
});

test("TP03 and TP04 plan durations use full element chunks, ceiling and slowest rank", () => {
  const source = localSource();
  assert.deepEqual(
    [1, 2, 4].map((p) => {
      const plan = tensorPlan(source, p);
      return [plan.chunk, plan.roundSteps, plan.attentionSteps, plan.layerSteps, plan.bound];
    }),
    [
      [0, 0, 16, 32, 1024],
      [4096, 1, 8, 20, 640],
      [2048, 1, 4, 20, 640],
    ],
  );
  assert.deepEqual(tensorPlan(source, 1).edges, []);

  source.settings.members[1].multiplier = 2;
  assert.equal(tensorPlan(source, 2).tokenSteps, 1152);
  source.settings.members[1].multiplier = 1;
  const forward = source.settings.links[0];
  forward.bandwidth = 1024;
  forward.latency = 1;
  assert.equal(tensorPlan(source, 2).tokenSteps, 1152);
  forward.bandwidth = 1500;
  const plan = tensorPlan(source, 2);
  assert.deepEqual(
    plan.edges.map(({ start, end }) => [start, end]),
    [
      [0, 4],
      [0, 1],
    ],
  );
  assert.equal(plan.tokenSteps, 1024);
});

test("TP05 same host directions serialize by sender while reverse directions overlap", () => {
  const source = localSource();
  source.settings.members[2].node = "H2";
  source.settings.members[3].node = "H2";
  const h2Local = source.settings.links.find(
    (link) => link.fromGpu === "G2" && link.toGpu === "G3",
  );
  assert.ok(h2Local);
  h2Local.from = "H2";
  h2Local.to = "H2";
  source.settings.links.push(
    {
      from: "H1",
      fromGpu: null,
      to: "H2",
      toGpu: null,
      enabled: true,
      bandwidth: 2048,
      latency: 1,
    },
    {
      from: "H2",
      fromGpu: null,
      to: "H1",
      toGpu: null,
      enabled: true,
      bandwidth: 2048,
      latency: 1,
    },
  );
  const grouped = tensorPlan(source, 4);
  assert.equal(grouped.roundSteps, 2);
  assert.equal(grouped.bound, 1024);
  assert.deepEqual(
    grouped.edges.map((edge) => edge.remote),
    [false, true, false, true],
  );
  const [a0, a1, b0, b1] = source.settings.members;
  source.settings.members = [a0, b0, a1, b1];
  const interleaved = tensorPlan(source, 4);
  assert.equal(interleaved.roundSteps, 4);
  assert.equal(interleaved.bound, 1792);
  const outbound = JSON.stringify(["H1", null, "H2", null]);
  const inbound = JSON.stringify(["H2", null, "H1", null]);
  assert.deepEqual(
    interleaved.edges.map(({ sender, receiver, direction, start, end }) => [
      sender,
      receiver,
      direction,
      start,
      end,
    ]),
    [
      [0, 1, outbound, 0, 2],
      [1, 2, inbound, 0, 2],
      [2, 3, outbound, 2, 4],
      [3, 0, inbound, 2, 4],
    ],
  );
});

test("TP07 disabled directions block only the candidate that needs them", () => {
  const source = localSource();
  const disabled = source.settings.links.find(
    (link) => link.fromGpu === "G1" && link.toGpu === "G0",
  );
  assert.ok(disabled);
  disabled.enabled = false;
  assert.equal(tensorPlan(source, 1).bound, 1024);
  const blocked = tensorPlan(source, 2);
  assert.match(blocked.blockers[0], /G1.*G0/);
  assert.equal(blocked.bound, 0);
  assert.equal(tensorPlan(source, 4).bound, 640);
  source.model.definition.hidden = 4098;
  const misaligned = tensorPlan(source, 4);
  assert.match(misaligned.blockers[0], /4098 FP16 elements/);
  assert.equal(misaligned.chunk, 0);
  assert.equal(misaligned.bound, 0);
});

test("TP10 clock bound uses the maximum arrival plus all requested output positions", () => {
  const source = localSource();
  for (const link of source.settings.links) {
    link.bandwidth = 1;
    link.latency = 64;
  }
  source.settings.requests = [
    { id: "A", arrivalStep: 4096, inputTokens: 1, outputTokens: 60 },
    { id: "B", arrivalStep: 0, inputTokens: 300, outputTokens: 4 },
  ];
  assert.deepEqual(
    [1, 2, 4].map((p) => tensorPlan(source, p).bound),
    [69_632, 34_115_584, 51_924_992],
  );
  const plan = tensorPlan(source, 4);
  assert.equal(plan.roundSteps, 2112);
  assert.equal(plan.layerSteps, 25352);
  assert.equal(plan.tokenSteps, 811264);
});
