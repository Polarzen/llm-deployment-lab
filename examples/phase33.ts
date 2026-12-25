import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { type TensorExample, tensorExample } from "../src/tensor-examples.ts";
import {
  captureTensorSetup,
  createTensorRecord,
  verifyTensorRecord,
} from "../src/tensor-record.ts";
import { tensorDemo, tensorDemoPreset } from "../src/tensor-ring.ts";
import { compareTensor } from "../src/tensor-scheduling.ts";
import { captureTensor } from "../src/tensor-source.ts";
import type { TensorRun } from "../src/tensor-types.ts";
import { routingFixture } from "./phase30.ts";

const expectedEnds = {
  TP01: [1024, 640, 640],
  TP02: [1024, 640, 640],
  TP03: [1024, 640, 640],
  TP04: [1024, 1152],
  TP05: [1024, 896, 1792],
  TP06: [null, 640],
  TP07: [1024, 640, null],
  TP08: [1024, 10],
  TP09: [1024, 640, 640],
  TP10: [69632, 34115584, 51924992],
  MAX: [65536, 40960, 40960],
} satisfies Record<TensorExample, (number | null)[]>;

function assertCollectiveDemo() {
  assert.deepEqual(tensorDemoPreset("reduce-scatter").output, [
    [11, 22],
    [33, 44],
  ]);
  assert.deepEqual(tensorDemoPreset("all-reduce").output, [
    [11, 22, 33, 44],
    [11, 22, 33, 44],
  ]);
  const input = [
    [1, 2, 3, 4],
    [10, -2, 0, 10],
  ];
  const split = tensorDemo("reduce-scatter", input);
  assert.deepEqual(split.output, [
    [11, 0],
    [3, 14],
  ]);
  assert.deepEqual(tensorDemo("all-gather", split.output).output, [
    [11, 0, 3, 14],
    [11, 0, 3, 14],
  ]);
  assert.deepEqual(
    tensorDemo("all-gather", [
      [1, 2],
      [10, -2],
    ]).output,
    [
      [1, 2, 10, -2],
      [1, 2, 10, -2],
    ],
  );

  const all = tensorDemo("all-reduce", [
    [1, 2, 3, 4],
    [5, 6, 7, 8],
    [9, 10, 11, 12],
    [13, 14, 15, 16],
  ]);
  assert.deepEqual(
    all.output,
    Array.from({ length: 4 }, () => [28, 32, 36, 40]),
  );
  assert.deepEqual(
    all.rounds.map((round) => round.blocks),
    [
      [3, 0, 1, 2],
      [2, 3, 0, 1],
      [1, 2, 3, 0],
      [0, 1, 2, 3],
      [3, 0, 1, 2],
      [2, 3, 0, 1],
    ],
  );
}

function assertMetrics(kind: TensorExample, runs: TensorRun[]) {
  const [one, two, four] = runs;
  switch (kind) {
    case "TP01":
      assert.deepEqual(
        runs.map((run) => run.budget.cards[0].weight),
        [8_000_000_000, 4_040_577_024, 2_060_865_536],
      );
      assert.deepEqual(
        runs.map((run) => run.budget.cards[0].kvPerSlot),
        [131_072, 65_536, 32_768],
      );
      assert.deepEqual(
        runs.map((run) => run.ranks[0].peak),
        [8_000_532_480, 4_040_851_456, 2_061_006_848],
      );
      break;
    case "TP03":
      assert.deepEqual(
        runs.map((run) => run.compute),
        [1024, 512, 256],
      );
      assert.deepEqual(
        runs.map((run) => run.communication),
        [0, 128, 384],
      );
      assert.deepEqual(
        runs.map((run) => run.sent),
        [0, 1_048_576, 3_145_728],
      );
      break;
    case "TP04":
      assert.deepEqual([two.compute, two.communication], [1024, 128]);
      assert.deepEqual(
        two.ranks.map((rank) => rank.wait),
        [512, 0],
      );
      break;
    case "TP05":
      assert.deepEqual([four.plan.roundSteps, four.sent, four.remote], [4, 3_145_728, 3_145_728]);
      assert.deepEqual(
        four.plan.edges.map((edge) => [edge.start, edge.end]),
        [
          [0, 2],
          [0, 2],
          [2, 4],
          [2, 4],
        ],
      );
      break;
    case "TP06":
      assert(one.blockers.length);
      assert.deepEqual(
        two.ranks.map((rank) => rank.peak),
        [4_294_934_528, 4_294_934_528],
      );
      assert.equal(two.speedup, null);
      break;
    case "TP07":
      assert(four.blockers.length);
      break;
    case "TP08":
      assert.deepEqual(
        [two.compute, two.communication, two.sent, two.rounds, two.collectives],
        [8, 2, 2048, 0, 0],
      );
      assert.equal(two.rows[0].status, "failed");
      break;
    case "TP10":
      assert.deepEqual([four.deliveredTokens, four.sent], [64, 201_326_592]);
      break;
    case "MAX":
      assert.deepEqual(
        [four.rows.length, four.deliveredTokens, four.collectives, four.rounds, four.messages],
        [16, 64, 4096, 24_576, 98_304],
      );
      break;
  }
}

function assertTopologyVariants() {
  const slow = tensorExample("TP04");
  const links = slow.source.settings.links.map((link) =>
    link.fromGpu === "gpu-0" ? { ...link, bandwidth: 1024, latency: 1 } : link,
  );
  const members = slow.source.settings.members.map((member) => ({ ...member, multiplier: 1 }));
  const two = compareTensor(captureTensor(slow.nodes, { ...slow.source.settings, links, members }))
    .runs[1];
  assert.deepEqual(
    [two.end, two.compute, two.communication, two.plan.roundSteps],
    [1152, 512, 640, 5],
  );

  const grouped = tensorExample("TP05");
  const [a0, b0, a1, b1] = grouped.source.settings.members;
  const four = compareTensor(
    captureTensor(grouped.nodes, {
      ...grouped.source.settings,
      members: [a0, a1, b0, b1],
    }),
  ).runs[2];
  assert.deepEqual(
    [four.end, four.sent, four.remote, four.plan.roundSteps],
    [1024, 3_145_728, 1_572_864, 2],
  );
}

assertCollectiveDemo();
assertTopologyVariants();
const dir = process.argv.includes("--reference") ? "examples/phase33-reference" : "dist/phase33";
mkdirSync(dir, { recursive: true });
for (const kind of Object.keys(expectedEnds) as TensorExample[]) {
  const sample = tensorExample(kind);
  const comparison = compareTensor(sample.source);
  assert.deepEqual(
    comparison.runs.map((run) => run.end),
    expectedEnds[kind],
    kind,
  );
  assertMetrics(kind, comparison.runs);

  const isMixed = kind === "TP09";
  const base = isMixed
    ? decodeExperiment(readFileSync("examples/phase32-reference/PP09.llmlab", "utf8"))
    : routingFixture().project;
  const id = isMixed ? "TP03" : kind;
  const records = [createTensorRecord(id, `${id} tensor decode`, "A", comparison)];
  const current = isMixed ? tensorExample("TP05") : sample;
  if (isMixed) {
    const second = compareTensor(current.source);
    assert.deepEqual(
      second.runs.map((run) => run.end),
      expectedEnds.TP05,
    );
    records.push(createTensorRecord("TP05", "TP05 interleaved ranks", "A", second));
  }
  const setup = captureTensorSetup("A", current.nodes, current.source);
  const disk = encodeExperiment(
    {
      ...base,
      tensor: { version: 1, setups: [setup], records },
    },
    false,
  );
  const loaded = decodeExperiment(disk);
  assert.equal(loaded.fileSchema, 13);
  assert(loaded.tensor);
  assert.deepEqual(
    loaded.tensor.setups[0].source.settings.members,
    current.source.settings.members,
  );
  assert.equal(loaded.tensor.records.length, isMixed ? 2 : 1);
  if (isMixed) {
    assert.equal(loaded.preTensorSchemaVersion, 12);
    assert(
      base.pipeline?.records.length && base.cluster?.records.length && base.routingRecords?.length,
    );
    assert.deepEqual(loaded.pipeline?.records, base.pipeline.records);
    assert.deepEqual(loaded.cluster?.records, base.cluster.records);
    assert.deepEqual(loaded.routingRecords, base.routingRecords);
    assert.equal(
      JSON.parse(encodeExperiment({ ...loaded, tensor: undefined }, false)).schemaVersion,
      12,
    );
  }
  for (const record of loaded.tensor.records) {
    assert.equal(verifyTensorRecord(record).status, "consistent", record.id);
  }
  writeFileSync(`${dir}/${kind}.llmlab`, disk);
  console.log(
    JSON.stringify({
      kind,
      bytes: Buffer.byteLength(disk),
      results: comparison.runs.map((run) => ({
        degree: run.degree,
        end: run.end,
        communication: run.communication,
        sent: run.sent,
        collectives: run.collectives,
        messages: run.messages,
      })),
    }),
  );
}
