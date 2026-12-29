import assert from "node:assert/strict";
import test from "node:test";
import { weightedExpertMerge } from "../src/expert-exchange.ts";
import { compareExpert, observeExpert } from "../src/expert-scheduling.ts";
import type { ExpertRank } from "../src/expert-types.ts";
import { type TEExample, tensorExpertExample } from "../src/tensor-expert-examples.ts";
import {
  compareTensorExpert,
  compareTensorExpertAsync,
  observeTensorExpert,
  tensorExpertSent,
} from "../src/tensor-expert-scheduling.ts";
import {
  type TELayer,
  type TEMessage,
  type TEProgress,
  type TERun,
  tePhases,
} from "../src/tensor-expert-types.ts";
import { tensorDemo, tensorPlan } from "../src/tensor-ring.ts";

const compare = (example: TEExample) => compareTensorExpert(tensorExpertExample(example));
const middle = (example: TEExample) => compare(example).runs[1];
const timing = (run: TERun) => tePhases.map((phase) => run.times[phase]);
const sum = (values: number[]) => values.reduce((acc, value) => acc + value, 0);
const packets = (layer: TELayer, phase: "dispatch" | "combine") =>
  layer.stages.filter((stage) => stage.phase === phase).flatMap((stage) => stage.messages);
const packetTimes = ({ sender, receiver, ready, start, end, bytes }: TEMessage) => [
  sender,
  receiver,
  ready,
  start,
  end,
  bytes,
];

test("TE01 and TE02 reverse the ranking at identical memory and byte counts", () => {
  const slow = compare("TE01");
  const fast = compare("TE02");
  assert.deepEqual(
    slow.runs.map(({ end }) => end),
    [27, 31, 33],
  );
  assert.deepEqual(
    fast.runs.map(({ end }) => end),
    [23, 19, 21],
  );
  assert.deepEqual(slow.runs.map(timing), [
    [8, 0, 3, 12, 0, 3, 1],
    [4, 4, 6, 6, 4, 6, 1],
    [2, 12, 0, 6, 12, 0, 1],
  ]);
  assert.deepEqual(fast.runs.map(timing), [
    [8, 0, 1, 12, 0, 1, 1],
    [4, 2, 2, 6, 2, 2, 1],
    [2, 6, 0, 6, 6, 0, 1],
  ]);
  for (const comparison of [slow, fast]) {
    assert.deepEqual(
      comparison.runs.map(({ plan, ranks, tpBytes, epBytes, choices }) => [
        plan.cards.map(({ weight }) => weight),
        Math.max(...ranks.map(({ peak }) => peak)),
        tpBytes,
        epBytes,
        choices,
      ]),
      [
        [[896, 896, 896, 896], 1072, 0, 32, 2],
        [[704, 704, 704, 704], 880, 96, 64, 2],
        [[608, 608, 608, 608], 752, 288, 0, 2],
      ],
    );
  }

  const observed = observeTensorExpert(slow.source, slow.runs[1], 1, 1);
  assert.deepEqual(observed.matrix, [
    [1, 1],
    [0, 0],
  ]);
  assert.deepEqual(
    observed.tickets.map(({ request, token, layer, choice, expert, home, owner }) => [
      request,
      token,
      layer,
      choice,
      expert,
      home,
      owner,
    ]),
    [
      ["A", 1, 1, 1, 0, 0, 0],
      ["A", 1, 1, 2, 2, 0, 1],
    ],
  );
  assert.deepEqual(packets(observed, "dispatch").map(packetTimes), [
    [0, 2, 8, 8, 11, 16],
    [1, 3, 8, 11, 14, 16],
  ]);
  assert.deepEqual(packets(observed, "combine").map(packetTimes), [
    [2, 0, 24, 24, 27, 16],
    [3, 1, 24, 27, 30, 16],
  ]);
  for (const phase of ["dispatch", "combine"] as const) {
    assert.deepEqual(
      packets(observed, phase).map(({ tickets, previous }) => [tickets, previous]),
      [
        [[1], null],
        [[1], 0],
      ],
    );
  }
});

test("TE03 and TE04 serialize physical directions across lanes and ring groups", () => {
  const mirrored = compare("TE03");
  const same = compare("TE03-same");
  assert.deepEqual(
    [timing(mirrored.runs[1]), timing(same.runs[1])],
    [
      [4, 4, 6, 12, 6, 6, 1],
      [8, 6, 10, 12, 6, 10, 2],
    ],
  );
  for (const [comparison, end, matrix, expected] of [
    [
      mirrored,
      39,
      [
        [1, 1],
        [1, 1],
      ],
      [
        [0, 2, 8, 8, 11, 16],
        [1, 3, 8, 11, 14, 16],
        [2, 0, 8, 8, 11, 16],
        [3, 1, 8, 11, 14, 16],
      ],
    ],
    [
      same,
      54,
      [
        [2, 2],
        [0, 0],
      ],
      [
        [0, 2, 14, 14, 19, 32],
        [1, 3, 14, 19, 24, 32],
      ],
    ],
  ] as const) {
    const run = comparison.runs[1];
    assert.deepEqual([run.end, run.tpBytes, run.epBytes], [end, 192, 128]);
    const layer = observeTensorExpert(comparison.source, run, 1, 1);
    assert.deepEqual(layer.matrix, matrix);
    assert.deepEqual(packets(layer, "dispatch").map(packetTimes), expected);
  }

  const interleaved = compare("TE04");
  const [, two, four] = interleaved.runs;
  assert.deepEqual(timing(two), [4, 4, 3, 6, 8, 3, 1]);
  assert.deepEqual([two.end, two.epBytes, four.end], [29, 64, 57]);
  assert.deepEqual(timing(four), [2, 24, 0, 6, 24, 0, 1]);
  const layer = observeTensorExpert(interleaved.source, two, 1, 1);
  assert.equal(packets(layer, "dispatch").filter(({ remote }) => remote).length, 0);
  const firstRing = layer.stages.find(({ phase }) => phase === "expert-ring");
  assert(firstRing);
  assert.deepEqual(firstRing.messages.map(packetTimes), [
    [0, 1, 17, 17, 19, 8],
    [1, 0, 17, 17, 19, 8],
    [2, 3, 17, 19, 21, 8],
    [3, 2, 17, 19, 21, 8],
  ]);
  assert.deepEqual(
    firstRing.messages.map(({ previous }) => previous),
    [null, null, 0, 1],
  );
  const manual = middle("TE04-manual");
  assert.deepEqual([manual.end, manual.epBytes, timing(manual)], [27, 0, [4, 4, 0, 12, 6, 0, 1]]);
});

test("TE05 and TE06 admit atomically on the tightest card and preserve FIFO", () => {
  const short = middle("TE05");
  assert.deepEqual(short.plan.blockers, []);
  assert.deepEqual(
    [short.plan.cards[1].available, short.plan.cards[1].resident, short.plan.requests[0].bytes],
    [879, 800, 80],
  );
  assert.deepEqual(
    short.rows.map(({ status, start, outputs }) => [status, start, outputs]),
    [["rejected", null, []]],
  );
  assert.equal(short.sent, 0);
  assert(short.ranks.every(({ peakRequests }) => peakRequests.length === 0));
  const fit = middle("TE05-fit");
  assert.equal(fit.rows[0].status, "delivered");
  assert.deepEqual(
    fit.ranks.map(({ peak }) => peak),
    [880, 880, 800, 800],
  );

  for (const [example, ends, starts, peak, active] of [
    ["TE06", [31, 70, 70], [0, 31, 31], 880, [["A"], ["B", "C"]]],
    ["TE06-wide", [54, 54, 85], [0, 0, 54], 960, [["A", "B"], ["C"]]],
  ] as const) {
    const run = middle(example);
    assert.deepEqual(
      run.rows.map(({ start }) => start),
      starts,
    );
    assert.deepEqual(
      run.rows.map(({ outputs }) => outputs),
      ends.map((end) => [end]),
    );
    assert.deepEqual(
      run.rounds.map(({ active }) => active.map(({ request }) => request)),
      active,
    );
    assert.equal(run.ranks[1].peak, peak);
  }
});

test("TE07 applies one exact sparse-layer override and merges by selection order", () => {
  const {
    source,
    runs: [, run],
  } = compare("TE07");
  assert.deepEqual([run.rows[0].outputs, run.tpBytes, run.epBytes], [[70, 136], 448, 192]);
  for (const [round, layer, start, end] of [
    [1, 1, 0, 31],
    [1, 2, 31, 39],
    [1, 3, 39, 70],
    [2, 1, 70, 101],
    [2, 2, 101, 109],
    [2, 3, 109, 136],
  ]) {
    const observed = observeTensorExpert(source, run, round, layer);
    assert.deepEqual([observed.start, observed.end], [start, end]);
    if (layer === 2) {
      assert.deepEqual(observed.tickets, []);
      assert.deepEqual(
        [...new Set(observed.stages.map(({ phase }) => phase))],
        ["common", "shared-ring"],
      );
    } else {
      assert.deepEqual(
        observed.tickets.map(({ expert }) => expert),
        round === 2 && layer === 3 ? [1, 0] : [0, 2],
      );
    }
  }
  const last = observeTensorExpert(source, run, 2, 3);
  const execution = last.execution[0].map((index) => last.tickets[index]);
  assert.deepEqual(
    execution.map(({ expert }) => expert),
    [0, 1],
  );
  const returned = execution.map((ticket) => ({ ticket, value: ticket.expert === 0 ? 10 : 20 }));
  assert.equal(weightedExpertMerge(last.tickets, returned), 16);
  const equal = structuredClone(source);
  equal.expert.settings.overrides[0].choices.forEach((choice) => {
    choice.weight = 5000;
  });
  const equalRun = compareTensorExpert(equal).runs[1];
  const equalLast = observeTensorExpert(equal, equalRun, 2, 3);
  assert.equal(
    weightedExpertMerge(
      equalLast.tickets,
      equalLast.tickets.map((ticket) => ({
        ticket,
        value: ticket.expert === 0 ? 10 : 20,
      })),
    ),
    15,
  );
  assert.deepEqual([equalRun.end, equalRun.sent], [run.end, run.sent]);
});

test("TE08 agrees with the old EP engine across supported layouts", () => {
  for (const [example, placements] of [
    [
      "TE08",
      [
        ["linear", 288],
        ["round-robin", 384],
        ["manual", 608],
      ],
    ],
    [
      "TE08-ep03",
      [
        ["linear", 1536],
        ["round-robin", 896],
      ],
    ],
  ] as const) {
    const source = tensorExpertExample(example);
    const expert = compareExpert(source.expert);
    for (const [placement, end] of placements) {
      const input = { ...source, placement };
      const [one, two] = compareTensorExpert(input).runs;
      const old = expert.runs.find(({ plan }) => plan.column === placement);
      assert(old);
      assert.equal(one.end, end);
      for (const key of [
        "end",
        "firstToken",
        "lastDelivery",
        "sent",
        "remote",
        "local",
        "choices",
        "rows",
      ] as const) {
        assert.deepEqual(one[key], old[key], `${example} ${placement} ${key}`);
      }
      // Legacy EP numbers every event. TP+EP numbers the admissions that change occupancy.
      for (const [rank, { peakOrder, ...occupancy }] of one.ranks.entries()) {
        const { peakOrder: oldPeakOrder, ...oldOccupancy }: ExpertRank = old.ranks[rank];
        assert.deepEqual(occupancy, oldOccupancy);
        if (occupancy.peakRequests.length === 0) {
          assert.deepEqual([peakOrder, oldPeakOrder], [0, 0]);
          continue;
        }
        const admissions = observeExpert(expert, placement, occupancy.peakStep).events.filter(
          ({ type }) => type === "admitted",
        );
        assert.equal(admissions[peakOrder]?.order, oldPeakOrder);
        assert(occupancy.peakRequests.includes(admissions[peakOrder].detail));
      }
      assert.deepEqual(
        one.directions.map(({ phase, direction, ...stats }) => [phase, direction, stats]),
        old.directions.map(({ phase, direction, ...stats }) => [phase, direction, stats]),
      );
      assert.deepEqual(one.plan.requests, old.plan.requests);
      assert.deepEqual(
        one.plan.cards.map(({ rank, node, gpu, experts, weight, buffer, kvPerSlot, available }) => [
          rank,
          node,
          gpu,
          experts,
          weight,
          buffer,
          kvPerSlot,
          available,
        ]),
        old.plan.cards.map(({ rank, node, gpu, experts, weight, buffer, kvPerSlot, available }) => [
          rank,
          node,
          gpu,
          experts,
          weight,
          buffer,
          kvPerSlot,
          available,
        ]),
      );
      assert.equal(one.tpBytes, 0);
      assert.equal(two.epBytes, 0);
      for (const round of one.rounds) {
        for (const [offset, start] of round.layers.entries()) {
          const next = observeTensorExpert(input, one, round.round, offset + 1);
          assert.equal(next.start, start);
          const dispatch = next.stages.find(({ phase }) => phase === "dispatch");
          const oldLayer = observeExpert(expert, placement, dispatch?.start ?? start);
          assert.deepEqual(
            [next.active, next.matrix, next.tickets, next.execution],
            [oldLayer.active, oldLayer.matrix, oldLayer.tickets, oldLayer.execution],
          );
          for (const phase of ["dispatch", "combine"] as const) {
            const nextPackets = packets(next, phase);
            const stage = next.stages.find((entry) => entry.phase === phase);
            const capture = observeExpert(expert, placement, stage?.end ?? start);
            const oldPackets = capture.messages.filter((message) => message.phase === phase);
            assert.deepEqual(
              nextPackets.map(packetTimes),
              oldPackets.map(({ sender, receiver, ready, start, end, bytes }) => [
                sender,
                receiver,
                ready,
                start,
                end,
                bytes,
              ]),
            );
            assert.deepEqual(
              nextPackets.map(({ direction, tickets }) => [direction, tickets]),
              oldPackets.map(({ direction, tickets, complete, sent, bytes }) => {
                assert(complete);
                assert.equal(sent, bytes);
                return [direction, tickets];
              }),
            );
          }
        }
      }
    }
  }
});

test("TE08 shared ring reproduces the old TP blocks, source snapshots, and direction costs", () => {
  const { source, runs } = compare("TE04");
  const run = runs[2];
  const vector = run.plan.vector / 2;
  const demo = tensorDemo(
    "all-reduce",
    Array.from({ length: 4 }, (_, rank) => Array(vector).fill(rank + 1)),
  );
  const old = tensorPlan(
    {
      rule: "tensor-decode-v1",
      ringRule: source.ringRule,
      model: source.expert.model,
      nodes: source.expert.nodes,
      settings: {
        ...source.expert.settings,
        ffn: 1,
        attention: source.expert.settings.common,
        feedForward: source.expert.settings.compute,
      },
    },
    4,
  );
  const observed = observeTensorExpert(source, run, 1, 1);
  const shared = observed.stages.filter(({ phase }) => phase === "shared-ring");
  assert.equal(shared.length, demo.rounds.length);
  for (const [index, stage] of shared.entries()) {
    const { phase, blocks } = demo.rounds[index];
    assert.equal(stage.ring, phase);
    assert.equal(stage.end - stage.start, old.roundSteps);
    for (const {
      sender,
      receiver,
      direction,
      start,
      end,
      bytes,
      block,
      sources,
    } of stage.messages) {
      const edge = old.edges[sender];
      const contributors =
        index === 0 ? [sender] : demo.rounds[index - 1].contributors[sender][blocks[sender]];
      assert.deepEqual(
        [
          receiver,
          direction,
          start - stage.start,
          end - stage.start,
          bytes,
          block,
          [...sources].sort((a, b) => a - b),
        ],
        [
          edge.receiver,
          edge.direction,
          edge.start,
          edge.end,
          old.chunk,
          blocks[sender],
          contributors,
        ],
      );
    }
  }
  const small = tensorDemo("all-reduce", [
    [1, 2, 3, 4],
    [5, 6, 7, 8],
  ]);
  assert.deepEqual(
    small.rounds[0].after.map((row, rank) => row.slice(2 * rank, 2 * rank + 2)),
    [
      [6, 8],
      [10, 12],
    ],
  );
  assert.deepEqual(small.output, [
    [6, 8, 10, 12],
    [6, 8, 10, 12],
  ]);
});

const offlineAt = (step: number) => {
  const source = tensorExpertExample("TE09");
  const [target] = source.expert.settings.offline;
  source.expert.settings.offline = [{ ...target, step }];
  return source;
};

test("TE09 settles complete packets at the fault step and keeps delivered positions", () => {
  for (const [step, tp, ep, shared, dispatch, compute, expert, combine, merge] of [
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [5, 0, 0, 1, 0, 0, 0, 0, 0],
    [6, 16, 0, 2, 0, 0, 0, 0, 0],
    [13, 32, 24, 4, 5, 0, 0, 0, 0],
    [14, 32, 32, 4, 6, 0, 0, 0, 0],
    [22, 64, 32, 4, 6, 6, 2, 0, 0],
    [29, 96, 56, 4, 6, 6, 4, 5, 0],
    [30, 96, 64, 4, 6, 6, 4, 6, 0],
    [31, 96, 64, 4, 6, 6, 4, 6, 1],
  ]) {
    const [one, run] = compareTensorExpert(offlineAt(step)).runs;
    assert.deepEqual([run.tpBytes, run.epBytes, run.sent], [tp, ep, tp + ep], `fault at ${step}`);
    assert.deepEqual(timing(run), [
      Math.min(step, 4),
      shared,
      dispatch,
      compute,
      expert,
      combine,
      merge,
    ]);
    const [{ start, status, outputs }] = run.rows;
    assert.deepEqual(
      [start, status, outputs, run.duration],
      [
        step === 0 ? null : 0,
        step === 31 ? "delivered" : step === 0 ? "rejected" : "failed",
        step === 31 ? [31] : [],
        step === 31 ? 31 : null,
      ],
    );
    if (step >= 29) assert.deepEqual(one.rows[0].outputs, [27]);
  }

  for (const [step, phase, complete, queued, sent] of [
    [5, "shared-ring", 0, 0, 0],
    [6, "shared-ring", 2, 0, 16],
    [11, "dispatch", 1, 3, 16],
    [13, "dispatch", 1, 3, 24],
    [14, "dispatch", 2, 3, 32],
    [22, "expert-ring", 4, 0, 32],
    [29, "combine", 1, 3, 24],
  ] as const) {
    const {
      source,
      runs: [, run],
    } = compareTensorExpert(offlineAt(step));
    const observed = observeTensorExpert(source, run, 1, 1);
    const latest = observed.stages.at(-1);
    assert(latest);
    assert.deepEqual([observed.end, latest.phase], [step, phase]);
    assert(observed.stages.every(({ start }) => start < step));
    const directions = run.directions.filter((row) => row.phase === phase);
    assert.deepEqual(
      [
        sum(directions.map((row) => row.completed)),
        sum(directions.map((row) => row.queued)),
        sum(directions.map((row) => row.sent)),
      ],
      [complete, queued, sent],
    );
    const planned = observed.stages
      .filter((stage) => stage.phase === phase)
      .flatMap((stage) => stage.messages);
    assert.equal(sum(directions.map((row) => row.messages)), planned.length);
    assert.equal(sum(planned.map((packet) => tensorExpertSent(packet, step))), sent);
  }

  const partial = offlineAt(32);
  const settings = partial.expert.settings;
  const [first] = settings.requests;
  settings.window = 1;
  first.outputTokens = 2;
  settings.requests.push(
    { ...first, id: "Waiting", arrivalStep: 0, outputTokens: 1 },
    { ...first, id: "Same", arrivalStep: 32, outputTokens: 1 },
    { ...first, id: "Future", arrivalStep: 35, outputTokens: 1 },
  );
  const run = compareTensorExpert(partial).runs[1];
  assert.deepEqual(
    run.rows.map(({ id, status, start, end, outputs }) => [id, status, start, end, outputs]),
    [
      ["A", "failed", 0, 32, [31]],
      ["Waiting", "rejected", null, 32, []],
      ["Same", "rejected", null, 32, []],
      ["Future", "rejected", null, 35, []],
    ],
  );
  assert.deepEqual([run.fault, run.lastDelivery, run.duration], [32, 31, null]);
  assert(run.rows.every(({ reason }) => reason !== null));
  assert(run.ranks.every(({ peakRequests }) => peakRequests.every((request) => request === "A")));
});

test("clock accounting begins with the first arrival and includes gaps exactly once", () => {
  const source = tensorExpertExample("TE01");
  const { requests } = source.expert.settings;
  requests[0].arrivalStep = 10;
  requests.push({ ...requests[0], id: "B", arrivalStep: 50 });
  let run = compareTensorExpert(source).runs[1];
  assert.deepEqual(
    run.rows.map(({ start, end }) => [start, end]),
    [
      [10, 41],
      [50, 81],
    ],
  );
  assert.deepEqual([run.end, run.duration, run.times.idle], [81, 71, 9]);
  assert.equal(sum(Object.values(run.times)), 71);

  const { node, gpu } = source.expert.settings.members[3];
  source.expert.settings.offline = [{ node, gpu, step: 5 }];
  run = compareTensorExpert(source).runs[1];
  assert.deepEqual(
    run.rows.map(({ start, end, status }) => [start, end, status]),
    [
      [null, 10, "rejected"],
      [null, 50, "rejected"],
    ],
  );
  assert.deepEqual(
    [run.fault, run.end, run.duration, run.times.idle, sum(timing(run))],
    [5, 50, null, 40, 0],
  );
});

test("TE10 prechecks only used directions and applies card multipliers only to compute", () => {
  const missing = compare("TE10").runs;
  assert.deepEqual(
    missing.map(({ end }) => end),
    [27, null, 33],
  );
  assert.deepEqual([missing[1].sent, missing[1].rounds.length], [0, 0]);
  assert(missing[1].plan.blockers.length > 0);
  const slow = compare("TE10-slow").runs;
  assert.deepEqual(
    slow.map(({ end }) => end),
    [27, 37, 42],
  );
  assert.deepEqual(slow.map(timing), [
    [8, 0, 3, 12, 0, 3, 1],
    [4, 4, 6, 12, 4, 6, 1],
    [4, 12, 0, 12, 12, 0, 2],
  ]);

  const local = tensorExpertExample("TE01");
  const { requests, links, overrides } = local.expert.settings;
  const baseline = requests[0].choices.map((choice) => ({ ...choice }));
  requests[0].choices[1].expert = 1;
  for (const link of links) {
    if (link.from === "N1" && link.to === "N1") link.enabled = false;
  }
  assert.equal(compareTensorExpert(local).runs[1].end, 27);
  overrides.push({ request: "A", token: 1, layer: 1, choices: baseline });
  const blocked = compareTensorExpert(local).runs[1];
  assert.equal(blocked.end, null);
  assert(blocked.plan.blockers.length > 0);
});

test("TE11 preserves the frozen baseline and changes only the configured outbound direction", () => {
  const baseline = compare("TE11");
  const locallyEdited = middle("TE11-slow");
  assert.deepEqual([locallyEdited.end, locallyEdited.epBytes], [27, 0]);
  const slow = middle("TE11-slow-restored");
  assert.deepEqual(
    [baseline.runs[1].end, slow.end, baseline.runs[1].sent, slow.sent],
    [31, 35, 160, 160],
  );
  assert.deepEqual(timing(slow), [4, 4, 10, 6, 4, 6, 1]);
  assert.deepEqual(compareTensorExpert(baseline.source), baseline);
});

test("TE12 accounts for 4 MiB packets, uint32 crossing, and the last selected layer", () => {
  const {
    source,
    runs: [, , run],
  } = compare("TE12");
  const layerSteps = 41_420_080;
  const end = 84_828_323_840;
  assert.deepEqual(
    [
      run.end,
      run.tpBytes,
      run.epBytes,
      run.sent,
      run.choices,
      sum(run.ranks.map(({ choices }) => choices)),
    ],
    [end, 64_424_509_440, 68_719_476_736, 133_143_986_176, 65_536, 262_144],
  );
  assert.deepEqual(
    timing(run).map((steps) => steps / 2048),
    [
      8,
      6 * (262_144 + 64),
      4 * (4_194_304 + 64),
      32,
      6 * (1_048_576 + 64),
      4 * (4_194_304 + 64),
      8,
    ],
  );
  assert.deepEqual(
    run.rounds.map(({ layers }) => layers.length),
    Array(8).fill(256),
  );
  const boundary = 2 ** 32;
  const layerNumber = 1 + Math.floor(boundary / layerSteps);
  assert.equal(layerNumber, 104);
  const layerStart = (layerNumber - 1) * layerSteps;
  const containing = observeTensorExpert(source, run, 1, layerNumber);
  assert.deepEqual([containing.start, containing.end], [layerStart, layerStart + layerSteps]);
  const activeStage = containing.stages.find(
    ({ start, end }) => start <= boundary && boundary < end,
  );
  assert(activeStage);
  const combineStart =
    layerStart + 8 + 6 * (262_144 + 64) + 4 * (4_194_304 + 64) + 32 + 6 * (1_048_576 + 64);
  assert.deepEqual([activeStage.phase, activeStage.start], ["combine", combineStart]);
  assert.deepEqual(
    activeStage.messages.map((packet) => tensorExpertSent(packet, boundary)),
    [boundary - combineStart - 64, 0, 0, 0],
  );
  assert.equal(boundary - combineStart - 64, 4_056_392);

  const last = observeTensorExpert(source, run, 8, 256);
  assert.deepEqual([last.start, last.end], [end - layerSteps, end]);
  assert.equal(last.tickets.length, 32);
  const { request, token, layer, choice, expert } = last.tickets[31];
  assert.deepEqual([request, token, layer, choice, expert], ["A16", 4, 256, 4, 35]);
  const lastPacket = packets(last, "combine").at(-1);
  assert(lastPacket);
  assert.deepEqual([lastPacket.end, lastPacket.bytes], [end - 8, 4_194_304]);
  assert.equal(tensorExpertSent(lastPacket, lastPacket.end - 1), 4_194_303);
  assert.equal(tensorExpertSent(lastPacket, lastPacket.end), 4_194_304);
  assert.deepEqual(
    run.rows.at(-1)?.outputs,
    [5, 6, 7, 8].map((round) => round * 256 * layerSteps),
  );
});

test(
  "staged comparison waits for each boundary and resumes to the same result",
  { timeout: 5_000 },
  async () => {
    const source = tensorExpertExample("TE03");
    const first = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    const observed: TEProgress[] = [];
    const comparison = compareTensorExpertAsync(source, {
      stages: true,
      progress(event) {
        observed.push(event);
        if (observed.length === 1) {
          first.resolve();
          return resumed.promise;
        }
      },
    });

    await first.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(observed, [
      { degree: 1, round: 1, layer: 1, step: 0, phase: "common", ring: null, iteration: null },
    ]);
    resumed.resolve();
    const full = await comparison;
    assert.deepEqual(full, compareTensorExpert(source));
    assert.deepEqual(
      observed,
      full.runs.flatMap((run) =>
        run.rounds.flatMap(({ round, layers }) =>
          layers.flatMap((_, index) => {
            const layer = index + 1;
            return observeTensorExpert(source, run, round, layer).stages.map(
              ({ start, phase, ring, iteration }) => ({
                degree: run.plan.degree,
                round,
                layer,
                step: start,
                phase,
                ring,
                iteration,
              }),
            );
          }),
        ),
      ),
    );
  },
);

test(
  "cancelling a paused stage rejects promptly and publishes no more progress",
  { timeout: 5_000 },
  async () => {
    const source = tensorExpertExample("TE01");
    const controller = new AbortController();
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let boundaries = 0;
    const comparison = compareTensorExpertAsync(source, {
      stages: true,
      signal: controller.signal,
      progress() {
        boundaries++;
        if (boundaries === 2) {
          paused.resolve();
          return resume.promise;
        }
      },
    });

    await paused.promise;
    controller.abort(new DOMException("Cancelled paused stage", "AbortError"));
    await assert.rejects(comparison, { name: "AbortError", message: "Cancelled paused stage" });
    resume.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(boundaries, 2);
  },
);

test("TE12 async comparison aborts during progress and matches synchronous results when rerun", async () => {
  const source = tensorExpertExample("TE12");
  const previous = compare("TE02");
  const controller = new AbortController();
  let interruptedAt = 0;
  let interrupt: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(
      compareTensorExpertAsync(source, {
        signal: controller.signal,
        progress: ({ step }) => {
          interruptedAt = step;
          if (step > 0 && !interrupt) {
            interrupt = setTimeout(() => {
              controller.abort(new DOMException("Cancelled test run", "AbortError"));
            }, 0);
          }
        },
      }),
      { name: "AbortError" },
    );
  } finally {
    clearTimeout(interrupt);
  }
  assert.equal(previous.runs[1].end, 19);
  assert(interruptedAt > 0 && interruptedAt < 84_828_323_840);
  assert.deepEqual(await compareTensorExpertAsync(source), compareTensorExpert(source));
});
