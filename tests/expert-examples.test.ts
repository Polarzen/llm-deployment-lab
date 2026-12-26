import assert from "node:assert/strict";
import test from "node:test";
import { expertParameters } from "../src/domain.ts";
import { type ExpertExample, expertExample } from "../src/expert-examples.ts";
import { weightedExpertMerge } from "../src/expert-exchange.ts";
import { compareExpert, observeExpert } from "../src/expert-scheduling.ts";
import type { ExpertRun } from "../src/expert-types.ts";

const comparison = (kind: ExpertExample) => compareExpert(expertExample(kind).source);
const linear = (kind: ExpertExample) => comparison(kind).runs[1];
const timing = (run: ExpertRun) => {
  const { common, dispatch, compute, combine, merge } = run.times;
  return [common, dispatch, compute, combine, merge];
};
const ends = (kind: ExpertExample) => comparison(kind).runs.map(({ end }) => end);

test("EP01 charges cold experts, reserves one buffer per rank, and attributes KV to the home", () => {
  const result = comparison("EP01");
  const parameters = expertParameters(result.source.model.definition);
  assert(parameters);
  assert.deepEqual(
    [parameters.totalRouted, parameters.common, parameters.active],
    [3_200_000_000, 800_000_000, 1_600_000_000],
  );
  for (const [index, run] of result.runs.entries()) {
    const weight = index === 0 ? 8_000_000_000 : 4_800_000_000;
    assert.equal(run.plan.vector, 8192);
    assert.deepEqual(
      run.plan.cards.map((card) => [card.weight, card.buffer, card.kvPerSlot]),
      [
        [weight, 65_536, 131_072],
        [weight, 65_536, 131_072],
      ],
    );
    assert.deepEqual(
      run.plan.requests.map((request) => [request.home, request.slots, request.bytes]),
      [
        [0, 4, 548_864],
        [0, 4, 548_864],
        [1, 4, 548_864],
        [1, 4, 548_864],
      ],
    );
    assert.deepEqual(
      run.ranks.map((rank) => [rank.peakStep, rank.peak, rank.peakRequests]),
      [
        [0, weight + 1_163_264, ["A", "B"]],
        [0, weight + 1_163_264, ["C", "D"]],
      ],
    );
  }
  const replicaBlocked = comparison("EP01-replica-blocked").runs;
  assert(replicaBlocked[0].plan.blockers.some((issue) => /\b1557614592 B\b/.test(issue)));
  assert.deepEqual(
    replicaBlocked.map(({ end }) => end),
    [null, 1536, 896, 1536],
  );
  const manualBlocked = comparison("EP01-manual-blocked").runs;
  assert.equal(manualBlocked[3].plan.cards[1].weight, 7_200_000_000);
  assert.equal(manualBlocked[3].end, null);
  assert.deepEqual(
    manualBlocked.slice(1, 3).map(({ end }) => end),
    [1536, 896],
  );
});

test("EP02 runs layer stages in order, aggregates tickets, and keys homes by physical device", () => {
  const result = comparison("EP02");
  assert.deepEqual(
    result.runs.map(({ end }) => end),
    [288, 288, 384, 608],
  );
  assert.deepEqual(
    result.runs
      .slice(1)
      .map((run) => [timing(run).map((steps) => steps / 32), run.messages, run.remote]),
    [
      [[2, 0, 6, 0, 1], 0, 0],
      [[2, 3, 3, 3, 1], 64, 524_288],
      [[2, 5, 6, 5, 1], 64, 1_048_576],
    ],
  );
  assert.deepEqual(
    [0, 2, 5, 8, 11].map((step) => observeExpert(result, "round-robin", step).phase),
    ["common", "dispatch", "compute", "combine", "merge"],
  );
  const manual = observeExpert(result, "manual", 4);
  assert.deepEqual(manual.matrix, [
    [0, 2],
    [0, 0],
  ]);
  assert.deepEqual(
    manual.messages
      .filter((packet) => packet.phase === "dispatch")
      .map(({ sender, receiver, ready, start, bytes, tickets }) => [
        sender,
        receiver,
        ready,
        start,
        bytes,
        tickets,
      ]),
    [[0, 1, 2, 2, 16_384, [0, 1]]],
  );
  const local = comparison("EP02-local").runs[3];
  assert.deepEqual([local.end, local.messages, local.sent, local.remote], [416, 64, 1_048_576, 0]);
  assert.deepEqual(ends("EP02-reordered"), [288, 608, 384, 288]);
  const targeted = comparison("EP02-physical-target");
  assert.deepEqual(
    targeted.runs[1].plan.cards.map(({ node, gpu, available }) => [node, gpu, available]),
    [
      ["N1", "gpu-0", 8_589_934_592],
      ["N0", "gpu-0", 7_516_192_768],
    ],
  );
  assert.deepEqual(targeted.source.settings.offline, [{ node: "N0", gpu: "gpu-0", step: 7 }]);
  assert.equal(targeted.runs[1].plan.requests[0].home, 1);
});

test("EP03 separates direction service and load skew while EP04 reverses the local preference", () => {
  const result = comparison("EP03");
  const expected = [
    [
      "replica",
      [
        [4, 0],
        [0, 4],
      ],
      [4, 0, 12, 0, 2],
      576,
      0,
      0,
      256,
      [128, 128],
    ],
    [
      "linear",
      [
        [4, 0],
        [4, 0],
      ],
      [4, 9, 24, 9, 2],
      1536,
      2_097_152,
      64,
      128,
      [256, 0],
    ],
    [
      "round-robin",
      [
        [2, 2],
        [2, 2],
      ],
      [4, 5, 12, 5, 2],
      896,
      2_097_152,
      128,
      128,
      [128, 128],
    ],
    [
      "manual",
      [
        [0, 4],
        [0, 4],
      ],
      [4, 9, 24, 9, 2],
      1536,
      2_097_152,
      64,
      128,
      [0, 256],
    ],
  ] as const;
  for (const [
    index,
    [column, matrix, stages, end, remote, messages, local, load],
  ] of expected.entries()) {
    const run = result.runs[index];
    assert.equal(run.plan.column, column);
    assert.deepEqual(observeExpert(result, column, 4).matrix, matrix);
    assert.deepEqual(
      timing(run).map((steps) => steps / 32),
      stages,
    );
    assert.deepEqual(
      [run.end, run.remote, run.messages, run.local, run.hits.slice(0, 2)],
      [end, remote, messages, local, [128, 128]],
    );
    assert.deepEqual(
      run.ranks.map((rank) => rank.choices),
      load,
    );
    assert.deepEqual(
      run.rows.map(({ outputs }) => outputs),
      [[end], [end], [end], [end]],
    );
  }
  assert.deepEqual(
    comparison("EP04").runs.map((run) => [run.end, run.remote]),
    [
      [576, 0],
      [576, 0],
      [896, 2_097_152],
      [1152, 4_194_304],
    ],
  );
  assert.deepEqual(ends("EP04-disabled"), [576, 576, null, null]);
  const missing = comparison("EP04-return-missing").runs[2];
  assert.equal(missing.end, null);
  assert.equal(missing.sent, 0);
  assert.match(missing.plan.blockers.join(" "), /combine|return|回送/i);
});

test("EP05 distinguishes one-byte residency, permanent rejection, waiting, and page rounding", () => {
  const noResidency = linear("EP05");
  assert.equal(noResidency.end, null);
  assert.equal(noResidency.plan.cards[1].available, 4_800_065_535);
  assert.equal(linear("EP05-residency-fit").end, 288);
  const rejected = linear("EP05-rejected");
  assert.deepEqual(
    rejected.rows.map(({ status, start, end }) => [status, start, end]),
    [["rejected", null, 0]],
  );
  const exact = linear("EP05-exact-one");
  assert.equal(exact.ranks[0].peak, 4_800_614_400);
  assert.equal(exact.ranks[0].peak, exact.plan.cards[0].available);
  const waiting = linear("EP05-wait");
  assert.deepEqual(
    waiting.rows.map(({ start, end }) => [start, end]),
    [
      [0, 288],
      [288, 576],
    ],
  );
  const both = linear("EP05-exact-two");
  assert.deepEqual(
    both.rows.map(({ start, end }) => [start, end]),
    [
      [0, 576],
      [0, 576],
    ],
  );
  assert.deepEqual(
    [both.ranks[0].peak, both.ranks[0].peakStep, both.ranks[0].peakRequests],
    [4_801_163_264, 0, ["A", "B"]],
  );
  const mla = linear("EP05-mla");
  assert.deepEqual(
    [mla.plan.cards[0].weight, mla.plan.cards[0].kvPerSlot, mla.plan.requests[0].bytes],
    [4_800_000_000, 36_864, 172_032],
  );
  const vllm = linear("EP05-vllm");
  assert.deepEqual(
    vllm.plan.requests.map(({ slots, bytes }) => [slots, bytes]),
    [[16, 2_121_728]],
  );
  const context = linear("EP05-vllm-context");
  assert.deepEqual(
    context.plan.requests.slice(0, 2).map(({ slots }) => slots),
    [16, 32],
  );
  assert.deepEqual(
    context.rows.map(({ status, end }) => [status, end]),
    [
      ["delivered", 576],
      ["delivered", 576],
      ["rejected", 0],
    ],
  );
});

test("EP06 serializes same-direction packets, independently of the reverse direction", () => {
  const result = comparison("EP06");
  const run = result.runs[1];
  assert.deepEqual([run.end, run.messages, run.remote], [1056, 512, 4_194_304]);
  const capture = observeExpert(result, "linear", 13);
  const packets = capture.messages.filter(
    (packet) => packet.phase === "dispatch" && packet.sender < 2,
  );
  assert.deepEqual(
    packets.map(({ sender, receiver, ready, start, end, bytes }) => [
      sender,
      receiver,
      ready,
      start,
      end,
      bytes,
    ]),
    [
      [0, 2, 2, 2, 5, 8192],
      [0, 3, 2, 5, 8, 8192],
      [1, 2, 2, 8, 11, 8192],
      [1, 3, 2, 11, null, 8192],
    ],
  );
  assert.equal(
    capture.messages.filter(
      ({ phase, sender, complete }) => phase === "dispatch" && sender >= 2 && complete,
    ).length,
    3,
  );
  assert.deepEqual(
    timing(run).map((steps) => steps / 32),
    [2, 12, 6, 12, 1],
  );
  assert.equal(run.directions.length, 4);
  for (const direction of run.directions) {
    assert.deepEqual(
      [direction.busy, direction.queued, direction.messages, direction.completed, direction.sent],
      [384, 576, 128, 128, 1_048_576],
    );
  }
  const slow = linear("EP06-slow");
  assert.deepEqual([slow.end, slow.messages, slow.remote], [1568, 512, 4_194_304]);
  assert.deepEqual(
    timing(slow).map((steps) => steps / 32),
    [2, 20, 6, 20, 1],
  );
});

test("EP07 admits only between rounds, preserves KV, and enforces the entry queue", () => {
  const rowTimes = (kind: ExpertExample) =>
    linear(kind).rows.map(({ id, start, end, outputs }) => [id, start, end, outputs]);
  assert.deepEqual(rowTimes("EP07"), [
    ["A", 0, 864, [288, 864]],
    ["B", 288, 864, [864]],
    ["C", 864, 1152, [1152]],
  ]);
  const queued = rowTimes("EP07-queue");
  assert.deepEqual(queued.slice(0, 1), [["A", 0, 576, [288, 576]]]);
  assert.deepEqual(
    queued.slice(1).map((row) => row.slice(0, 2)),
    [
      ["B", 576],
      ["C", 576],
    ],
  );
  const invalid = linear("EP07-invalid").rows;
  const [extra] = invalid.filter(({ id }) => id === "D");
  assert.deepEqual([extra.status, extra.start, extra.end], ["rejected", null, 3]);
  assert.deepEqual(
    invalid.filter(({ id }) => id === "B" || id === "C").map(({ start }) => start),
    [576, 576],
  );
});

test("EP08 accounts for non-divisible placement, sparse layers, and one replacement script", () => {
  const result = comparison("EP08");
  const run = result.runs[1];
  assert.deepEqual(
    run.plan.cards.map(({ experts, weight, kvPerSlot, buffer }) => [
      experts,
      weight,
      kvPerSlot,
      buffer,
    ]),
    [
      [[0, 1], 1280, 48, 128],
      [[2, 3, 4], 1536, 48, 128],
    ],
  );
  assert.deepEqual(
    result.runs[2].plan.cards.map(({ weight }) => weight),
    [1536, 1280],
  );
  assert.equal(run.plan.requests[0].bytes, 240);
  assert.equal(run.plan.vector, 16);
  assert.deepEqual([run.end, run.remote, timing(run)], [22, 64, [6, 4, 6, 4, 2]]);
  const override = comparison("EP08-override");
  assert.deepEqual([override.runs[1].end, override.runs[1].remote], [21, 32]);
  assert.deepEqual(
    observeExpert(override, "linear", 16).tickets.map(({ layer, expert }) => [layer, expert]),
    [
      [3, 0],
      [3, 1],
    ],
  );
  const one = linear("EP08-one");
  assert.deepEqual(
    [one.end, one.plan.cards.map(({ weight }) => weight), one.ranks.map(({ choices }) => choices)],
    [20, [1024, 1024], [1, 0]],
  );
  const all = linear("EP08-all");
  assert.deepEqual(
    [all.end, all.remote, all.ranks.map(({ choices }) => choices)],
    [24, 32, [1, 1]],
  );
});

test("EP09 retains exact pre-fault bytes and resolves equal-time completions first", () => {
  for (const [kind, end, bytes] of [
    ["EP09-at-2", 2, 0],
    ["EP09", 7, 24_576],
    ["EP09-at-14", 14, 65_536],
    ["EP09-at-25", 25, 90_112],
    ["EP09-at-33", 33, 131_072],
    ["EP09-at-1055", 1055, 4_194_304],
    ["EP09-at-1056", 1056, 4_194_304],
  ] as const) {
    const result = comparison(kind);
    const run = result.runs[1];
    assert.deepEqual([run.end, run.sent, run.remote], [end, bytes, bytes], kind);
    assert(
      run.rows.every(({ status, outputs }) =>
        end === 1056
          ? status === "delivered" && outputs.length === 1
          : status === "failed" && outputs.length === 0,
      ),
    );
    if (end === 7) {
      const observation = observeExpert(result, "linear", 7);
      assert.deepEqual(
        observation.messages.map(({ sent }) => sent).sort((a, b) => a - b),
        [0, 0, 0, 0, 4096, 4096, 8192, 8192],
      );
      assert.equal(observation.terminals.length, 4);
    }
  }
  assert.deepEqual(
    linear("EP07-fault-at-864").rows.map(({ id, status, outputs, start }) => [
      id,
      status,
      outputs,
      start,
    ]),
    [
      ["A", "delivered", [288, 864], 0],
      ["B", "delivered", [864], 288],
      ["C", "rejected", [], null],
    ],
  );
  for (const kind of ["EP07-fault-at-288", "EP07-fault-arrival"] as const)
    assert.deepEqual(
      linear(kind).rows.map(({ id, status, outputs, end }) => [id, status, outputs, end]),
      [
        ["A", "failed", [288], 288],
        ["B", "rejected", [], 288],
        ["C", "rejected", [], 289],
      ],
    );
});

test("EP10 restores selection order before applying asymmetric weights", () => {
  for (const [kind, expected] of [
    ["EP10", 16],
    ["EP10-equal", 15],
  ] as const) {
    const result = comparison(kind);
    const observed = observeExpert(result, "manual", 8);
    assert.deepEqual(
      observed.tickets.map(({ expert }) => expert),
      [1, 0],
    );
    const execution = observed.execution[1].map((offset) => observed.tickets[offset]);
    assert.deepEqual(
      execution.map(({ expert }) => expert),
      [0, 1],
    );
    const returned = execution.map((ticket) => ({ ticket, value: ticket.expert === 0 ? 10 : 20 }));
    assert.equal(weightedExpertMerge(observed.tickets, returned), expected);
    assert.throws(
      () => weightedExpertMerge(observed.tickets, [returned[0], returned[0]]),
      /duplicate/i,
    );
    assert.throws(() => weightedExpertMerge(observed.tickets, [returned[0]]), /missing/i);
    const manual = result.runs[3];
    assert.deepEqual([manual.end, manual.messages, manual.remote], [608, 64, 1_048_576]);
  }
});

test("EP12 supports 4 MiB packets, exact partial bytes beyond uint32, and the full editor grid", () => {
  const result = comparison("EP12");
  const run = result.runs[1];
  assert.deepEqual(
    [run.end, run.messages, run.remote, run.rounds, run.choices],
    [17_180_381_184, 4096, 17_179_869_184, 8, 65_536],
  );
  assert.deepEqual(
    timing(run).map((steps) => steps / 2048),
    [16, 4_194_368, 96, 4_194_368, 8],
  );
  for (const [step, sent] of [
    [4112, 0],
    [4176, 0],
    [4177, 1],
  ]) {
    const state = observeExpert(result, "linear", step);
    const first = state.messages.find(({ phase }) => phase === "dispatch");
    assert.deepEqual(first && [first.start, first.bytes, first.sent], [4112, 4_194_304, sent]);
  }
  assert.equal(observeExpert(result, "linear", 2 ** 32).step, 2 ** 32);
  const finalPartial = observeExpert(result, "linear", 17_180_381_175);
  assert.equal(finalPartial.layer, 256);
  const packet = finalPartial.messages.find(({ phase }) => phase === "combine");
  assert.deepEqual(packet && [packet.bytes, packet.sent, packet.complete], [
    4_194_304,
    4_194_303,
    false,
  ]);
  const before = observeExpert(result, "linear", 17_180_381_183);
  assert.equal(before.phase, "merge");
  assert.equal(before.terminals.length, 0);
  assert.equal(observeExpert(result, "linear", 17_180_381_184).terminals.length, 8);
  const fast = linear("EP12-fast");
  assert.deepEqual([fast.end, fast.messages, fast.remote], [4_706_304, 4096, 17_179_869_184]);
  const max = comparison("EP12-grid");
  const grid = max.runs[2];
  assert.deepEqual(
    [
      grid.plan.cards.length,
      grid.plan.cards[7].experts.at(-1),
      grid.rows.length,
      max.source.settings.overrides.length,
      grid.rounds,
      grid.rows.reduce((sum, row) => sum + row.outputs.length, 0),
      grid.choices,
      grid.local,
      grid.messages,
      grid.sent,
      grid.rows[15].status,
    ],
    [8, 63, 16, 256, 8, 64, 65_536, 0, 131_072, 1_073_741_824, "delivered"],
  );
});
