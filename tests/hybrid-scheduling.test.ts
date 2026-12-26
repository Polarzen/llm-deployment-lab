import assert from "node:assert/strict";
import { test } from "node:test";
import { type HybridExample, hybridExample } from "../src/hybrid-examples.ts";
import {
  compareHybrid,
  compareHybridAsync,
  locateHybrid,
  observeHybrid,
} from "../src/hybrid-scheduling.ts";
import { hybridContributors } from "../src/hybrid-trace.ts";
import type { HybridRun } from "../src/hybrid-types.ts";

const column = "hybrid-pipeline";
const compare = (kind: HybridExample) => compareHybrid(hybridExample(kind).source);
const run = (kind: HybridExample) => compare(kind).runs[1];

function assertConservation(run: HybridRun) {
  assert.equal(run.sent, run.ring + run.forward + run.feedback);
  assert.equal(
    run.sent,
    run.directions.reduce((sum, direction) => sum + direction.sent, 0),
  );
  assert.equal(
    run.remote,
    run.directions.reduce((sum, direction) => sum + (direction.remote ? direction.sent : 0), 0),
  );
  assert.equal(
    run.sent,
    run.ranks.reduce((sum, rank) => sum + rank.sent, 0),
  );
  assert.equal(
    run.sent,
    run.ranks.reduce((sum, rank) => sum + rank.received, 0),
  );
  assert.equal(
    run.deliveredTokens + run.discardedTokens,
    run.rows.reduce((sum, row) => sum + row.outputs, 0),
  );
  for (const row of run.rows) {
    assert.equal(
      row.end - row.arrival,
      row.entrance + row.ready + row.compute + row.collective + row.forward + row.feedback,
      row.id,
    );
  }
  for (const stage of run.stages) {
    assert.equal(stage.compute + stage.collective, stage.busy);
    assert.ok(stage.busy <= run.exposure);
  }
}

test("HP02 requires all local ring messages and both corresponding forward sends", () => {
  const comparison = compare("HP02");
  const firstRound = observeHybrid(comparison, column, 8);
  assert.deepEqual(
    firstRound.messages.map((m) => [m.sender, m.receiver, m.block, m.start, m.bytes]),
    [
      [0, 1, 1, 8, 4096],
      [1, 0, 0, 8, 4096],
    ],
  );
  assert.deepEqual(
    firstRound.messages.map((m) => hybridContributors(m, 2)),
    [[0], [1]],
  );
  assert.equal(observeHybrid(comparison, column, 9).active[0]?.phase, "all-gather");
  assert.equal(observeHybrid(comparison, column, 10).active[0]?.part, "ffn");
  assert.equal(observeHybrid(comparison, column, 18).active[0]?.phase, "reduce-scatter");
  assert.equal(observeHybrid(comparison, column, 19).active[0]?.phase, "all-gather");
  assert.equal(observeHybrid(comparison, column, 20).active[0]?.layer, 2);

  const ready = observeHybrid(comparison, column, 320);
  assert.deepEqual(
    ready.messages.filter((m) => m.kind === "forward").map((m) => m.start),
    [320, null],
  );
  const oneArrival = observeHybrid(comparison, column, 325);
  assert.deepEqual(
    oneArrival.messages.map((m) => [m.complete, m.start, m.end, m.sent]),
    [
      [true, 320, 325, 8192],
      [false, 325, null, 0],
    ],
  );
  assert.deepEqual(oneArrival.active, []);
  const between = observeHybrid(comparison, column, 327);
  assert.deepEqual(
    [between.previous, between.next, between.messages.map((m) => m.sent)],
    [325, 330, [8192, 2048]],
  );
  const downstream = observeHybrid(comparison, column, 330);
  assert.deepEqual(
    downstream.active.map((work) => [work.stage, work.layer, work.start]),
    [[1, 17, 330]],
  );
  assert.equal(locateHybrid(comparison, column, { kind: "forward", sender: 1, receiver: 1 }), 320);
  assert.equal(locateHybrid(comparison, column, { kind: "forward", sender: 1, receiver: 0 }), null);

  const result = comparison.runs[1];
  assert.deepEqual(
    [
      result.firstToken,
      result.firstDelivery,
      result.end,
      result.collectives,
      result.rounds,
      result.messages,
      result.ring,
      result.forward,
      result.feedback,
      result.sent,
      result.remote,
    ],
    [652, 652, 652, 64, 128, 259, 1_048_576, 16_384, 4, 1_064_964, 16_388],
  );
  assert.deepEqual(observeHybrid(comparison, column, 650).admitted, ["A"]);
  assert.deepEqual(observeHybrid(comparison, column, 650).reserved, []);
  assert.deepEqual(observeHybrid(comparison, column, 652).admitted, []);
  assertConservation(result);
});

test("HP03 compares the same four cards and preserves shifted and window-one results", () => {
  const comparison = compare("HP03");
  assert.deepEqual(
    comparison.runs.map(({ rows }) => rows.map(({ end }) => end)),
    [
      [652, 1304],
      [652, 972],
      [1024, 2048],
      [1035, 1291],
    ],
  );
  assert.equal(comparison.speedup, 1304 / 972);
  assert.deepEqual(
    comparison.runs
      .slice(0, 2)
      .map(({ stages, exposure, sent, remote }) => [
        stages.map((stage) => [stage.compute, stage.collective, stage.busy]),
        exposure,
        exposure * 2 - stages.reduce((sum, stage) => sum + stage.busy, 0),
        sent,
        remote,
      ]),
    [
      [
        [
          [512, 128, 640],
          [512, 128, 640],
        ],
        1300,
        1320,
        2_129_928,
        32_776,
      ],
      [
        [
          [512, 128, 640],
          [512, 128, 640],
        ],
        970,
        660,
        2_129_928,
        32_776,
      ],
    ],
  );
  assert.deepEqual(
    comparison.runs.slice(2).map(({ sent, remote }) => [sent, remote]),
    [
      [6_291_456, 3_145_728],
      [49_160, 16_392],
    ],
  );
  assert.deepEqual(
    comparison.runs.slice(0, 2).map(({ rows }) => [rows[1].entrance, rows[1].ready]),
    [
      [652, 0],
      [0, 320],
    ],
  );

  const single = compare("HP03-window1");
  const { column: _serial, ...serialPlan } = single.runs[0].plan;
  const { column: _pipeline, ...pipelinePlan } = single.runs[1].plan;
  assert.deepEqual(
    { ...single.runs[0], plan: serialPlan },
    { ...single.runs[1], plan: pipelinePlan },
  );
  for (const step of [0, 8, 325, 650, 652, 1304]) {
    assert.deepEqual(
      observeHybrid(single, "hybrid-serial", step),
      observeHybrid(single, column, step),
    );
  }
  const shifted = compare("HP03-shifted");
  assert.equal(shifted.speedup, comparison.speedup);
  assert.deepEqual(
    shifted.runs.map(({ end, exposure }) => [end, exposure]),
    comparison.runs.map(({ end, exposure }) => [(end ?? 0) + 100, exposure]),
  );
  for (const candidate of comparison.runs) assertConservation(candidate);
});

test("HP04 separates stage waiting, slow-Rank waiting, and direction queueing", () => {
  const comparison = compare("HP04");
  const unbalanced = comparison.runs[1];
  assert.deepEqual(
    unbalanced.rows.map(({ end }) => end),
    [652, 1132],
  );
  assert.equal(unbalanced.rows[1].ready, 160 + 320);
  const waiting = observeHybrid(comparison, column, 330);
  assert.deepEqual(waiting.ready, [
    { stage: 1, request: "B", token: 1, since: 330, feedback: false },
  ]);
  assert.equal(waiting.active[0].request, "A");
  assert.deepEqual(
    unbalanced.stages.map(({ busy }) => busy),
    [320, 960],
  );
  const slowCard = run("HP04-slow-card");
  assert.deepEqual(
    slowCard.rows.map(({ end }) => end),
    [908, 1484],
  );
  assert.equal(slowCard.ranks[0].wait, 512);
  assert.equal(slowCard.ranks[1].wait, 0);
  const slowLink = compare("HP04-slow-link");
  assert.deepEqual(
    slowLink.runs[1].rows.map(({ end }) => end),
    [1156, 1670],
  );
  const forward = observeHybrid(slowLink, column, 834).messages.find(
    (m) => m.kind === "forward" && m.request === "B" && m.sender === 0,
  );
  assert.deepEqual([forward?.ready, forward?.start], [640, 834]);
});

test("HP05 tests 1 B memory boundaries without partial allocation or early window release", () => {
  const fit = run("HP05-exact-two");
  assert.deepEqual(
    fit.rows.map(({ start, end }) => [start, end]),
    [
      [0, 652],
      [0, 972],
    ],
  );
  assert.ok(
    fit.ranks.every(
      ({ peak, peakStep, peakRequests }) =>
        peak === 2_020_575_232 && peakStep === 0 && peakRequests.join(",") === "A,B",
    ),
  );
  const comparison = compare("HP05");
  const result = comparison.runs[1];
  assert.deepEqual(
    result.rows.map(({ start, release, end }) => [start, release, end]),
    [
      [0, 650, 652],
      [650, 1300, 1302],
    ],
  );
  assert.ok(
    result.ranks.every(
      ({ peak, peakRequests }) => peak === 2_020_431_872 && peakRequests.join(",") === "A",
    ),
  );
  const released = observeHybrid(comparison, column, 650);
  assert.deepEqual(released.admitted, ["A", "B"]);
  assert.deepEqual(released.reserved, ["B"]);
  assert.ok(
    observeHybrid(comparison, column, 0).events.some(
      ({ type, detail }) => type === "entrance-wait" && detail.includes("3:1 B"),
    ),
  );
  assert.deepEqual(
    run("HP05-exact-one").rows.map(({ start, end }) => [start, end]),
    [
      [0, 652],
      [650, 1302],
    ],
  );

  const rejected = compare("HP05-rejected");
  assert.equal(rejected.speedup, null);
  assert.deepEqual(
    rejected.runs[1].rows.map(({ status, end, shortages }) => [status, end, shortages]),
    [
      ["rejected", 0, [0, 0, 0, 1]],
      ["rejected", 0, [0, 0, 0, 1]],
    ],
  );
  assert.ok(rejected.runs[1].ranks.every(({ peak }) => peak === 2_020_288_512));
  assert.equal(rejected.runs[1].messages, 0);
  assert.deepEqual(run("HP05-vllm-rejected").rows[0].shortages, [0, 0, 0, 393_216]);
  assert.ok(run("HP05-vllm-fit").ranks.every(({ peak }) => peak === 2_021_361_664));
  assertConservation(result);
});

test("HP06 arbitrates ring and forward messages on the same physical directions", () => {
  const comparison = compare("HP06");
  const directions = (step: number) =>
    observeHybrid(comparison, column, step)
      .messages.filter((m) => m.end === null)
      .map((m) => [m.kind, m.request, m.stage, m.ready, m.start]);
  const duplicatePair = (a: unknown[], b: unknown[]) => [a, a, b, b];
  assert.deepEqual(directions(9), duplicatePair(["ring", "B", 0, 9, 9], ["ring", "A", 1, 9, null]));
  assert.deepEqual(
    directions(11),
    duplicatePair(["ring", "B", 0, 11, 11], ["ring", "A", 1, 11, null]),
  );
  assert.deepEqual(
    directions(12),
    duplicatePair(["ring", "A", 1, 11, 12], ["ring", "B", 0, 12, null]),
  );
  assert.deepEqual(
    directions(14),
    duplicatePair(["forward", "B", 0, 14, 14], ["ring", "A", 1, 14, null]),
  );
  const result = comparison.runs[1];
  assert.deepEqual(
    result.rows.map(({ end }) => end),
    [19, 25],
  );
  assert.deepEqual(
    result.directions.map(({ sent, queued }) => [sent, queued]),
    [
      [160, 6],
      [168, 6],
    ],
  );
  assert.deepEqual(
    [
      result.ring,
      result.forward,
      result.feedback,
      result.exposure,
      result.stages.map(({ busy }) => busy),
    ],
    [256, 64, 8, 24, [14, 16]],
  );
  assert.ok(comparison.runs.slice(2).every(({ end }) => end === null));
  const reordered = structuredClone(comparison.source);
  reordered.nodes.reverse();
  reordered.settings.links.reverse();
  const reorderedComparison = compareHybrid(reordered);
  const collectResult = ({ plan: _plan, ...metrics }: HybridRun) => metrics;
  assert.deepEqual(reorderedComparison.runs.map(collectResult), comparison.runs.map(collectResult));
  assert.deepEqual(
    observeHybrid(reorderedComparison, column, 14),
    observeHybrid(comparison, column, 14),
  );
  assertConservation(result);
});

test("HP07 feedback grants same-step priority without interrupting existing stage service", () => {
  const comparison = compare("HP07");
  assert.deepEqual(
    comparison.runs[1].rows.map(({ release, end }) => [release, end]),
    [
      [1302, 1304],
      [1622, 1624],
    ],
  );
  for (const [step, request, token] of [
    [0, "A", 1],
    [320, "B", 1],
    [652, "A", 2],
    [972, "B", 2],
  ] as const) {
    const observation = observeHybrid(comparison, column, step);
    assert.ok(
      observation.events.some(
        (e) => e.type === "stage-start" && e.stage === 0 && e.request === request,
      ),
    );
    assert.equal(observation.active.find((work) => work.stage === 0)?.token, token);
  }
  assert.equal(comparison.runs[1].feedback, 16);
  assert.equal(observeHybrid(compare("HP07-simultaneous"), column, 652).active[0].request, "A");
  assert.equal(observeHybrid(compare("HP07-earlier"), column, 652).active[0].request, "C");
  const queued = run("HP07-queue");
  assert.deepEqual(
    queued.rows.map(({ start, end }) => [start, end]),
    [
      [0, 652],
      [650, 1302],
      [1300, 1952],
      [null, 1],
    ],
  );
  assertConservation(queued);
});

test("HP09 faults settle exact completions and account for partial and never-started messages", () => {
  const cases = [
    ["HP09-delay-end", 9, 4096, 0, 0, 0],
    ["HP09", 10, 5120, 0, 0, 0],
    ["HP09-forward-ready", 320, 524_288, 0, 32, 64],
    ["HP09-forward-first", 325, 532_480, 8192, 32, 64],
    ["HP09-forward-partial", 327, 534_528, 10_240, 32, 64],
    ["HP09-forward-last", 330, 540_672, 16_384, 32, 64],
  ] as const;
  for (const [fixture, step, sent, remote, collectives, rounds] of cases) {
    const comparison = compare(fixture);
    const result = comparison.runs[1];
    assert.deepEqual(
      [result.end, result.sent, result.remote, result.collectives, result.rounds],
      [step, sent, remote, collectives, rounds],
    );
    assert.equal(result.rows[0].status, "failed");
    const observation = observeHybrid(comparison, column, step);
    assert.ok(observation.events.some(({ type }) => type === "offline"));
    assert.deepEqual(observation.active, []);
    assert.deepEqual(observation.admitted, []);
    assert.deepEqual(observation.reserved, []);
    assertConservation(result);
  }
  const queued = observeHybrid(compare("HP09-forward-first"), column, 325);
  assert.deepEqual(
    queued.messages.map(({ start, end, complete, sent }) => [start, end, complete, sent]),
    [
      [320, 325, true, 8192],
      [null, 325, false, 0],
    ],
  );
  const inFlight = observeHybrid(compare("HP09-forward-partial"), column, 327);
  assert.deepEqual(
    inFlight.messages.map(({ start, end, complete, sent }) => [start, end, complete, sent]),
    [
      [320, 325, true, 8192],
      [325, 327, false, 2048],
    ],
  );
});

test("HP10 preserves a final handoff and cleans up simultaneous overlapping offline targets once", () => {
  const comparison = compare("HP10-late-arrival");
  assert.equal(comparison.speedup, null);
  assert.deepEqual(
    comparison.runs.slice(0, 2).map(({ rows }) => rows.map(({ status, end }) => [status, end])),
    [
      [
        ["delivered", 652],
        ["rejected", 650],
        ["rejected", 651],
      ],
      [
        ["delivered", 652],
        ["failed", 650],
        ["rejected", 651],
      ],
    ],
  );
  const atFault = observeHybrid(comparison, column, 650);
  assert.deepEqual(atFault.admitted, ["A"]);
  assert.deepEqual(atFault.reserved, []);
  const important = new Set(["handoff", "offline", "failed", "feedback-start"]);
  assert.deepEqual(
    atFault.events
      .filter(({ type }) => important.has(type))
      .map(({ type, request }) => [type, request]),
    [
      ["handoff", "A"],
      ["offline", null],
      ["failed", "B"],
      ["feedback-start", "A"],
    ],
  );
  assert.match(
    atFault.events.find(({ type }) => type === "offline")?.detail ?? "",
    /H2\/\*.*H2\/gpu-1/,
  );
  assert.equal(run("HP10-unfinished").discardedTokens, 1);
  assert.equal(run("HP10-unfinished").feedback, 0);
  assert.equal(run("HP10-final-feedback").feedback, 4);
  assert.equal(run("HP10-delivery").rows[0].status, "delivered");
  assertConservation(comparison.runs[1]);
});

test("HP12 handles long and maximum-grid simulations without per-step trace storage", () => {
  const comparison = compare("HP12");
  const result = comparison.runs[1];
  assert.deepEqual(
    [result.end, result.collectives, result.rounds, result.messages],
    [6_488_744_192, 32_768, 196_608, 786_432 + 256 + 64],
  );
  assert.deepEqual(
    [result.ring, result.forward, result.feedback],
    [25_769_803_776, 33_554_432, 256],
  );
  const above32Bits = observeHybrid(comparison, column, 2 ** 32);
  assert.deepEqual(
    [above32Bits.previous, above32Bits.next, above32Bits.active[0].token],
    [4_294_946_708, 4_294_979_540, 43],
  );
  const lastRound = observeHybrid(comparison, column, 6_488_744_123);
  assert.deepEqual(
    lastRound.active.map(({ token, layer, round }) => [token, layer, round]),
    [[64, 256, 2]],
  );
  assert.equal(
    lastRound.messages.reduce((sum, message) => sum + message.sent, 0),
    131_068,
  );
  assert.ok(lastRound.messages.every(({ complete }) => !complete));
  assert.equal(observeHybrid(comparison, column, 6_488_744_191).messages[0].sent, 3);
  assert.throws(() => observeHybrid(comparison, column, 6_488_744_193), RangeError);
  assert.throws(() => observeHybrid(comparison, column, 1.5), RangeError);
  const fast = run("HP12-fast");
  assert.equal(fast.messages, result.messages);
  assert.equal(fast.sent, result.sent);

  const grid = run("HP12-grid-256");
  assert.deepEqual(
    [grid.rows.length, grid.ranks.length, grid.deliveredTokens, grid.messages],
    [16, 16, 64, 786_432 + 768 + 64],
  );
  assert.equal(grid.plan.cards[15].weight, 4_121_731_072);
  assertConservation(result);
  assertConservation(grid);
});

test("asynchronous comparison can cancel within a column and retry from the same source", async () => {
  const source = hybridExample("HP12").source;
  let stop = false;
  const pending = compareHybridAsync(source, () => stop);
  setTimeout(() => {
    stop = true;
  }, 0);
  assert.equal(await pending, null);
  const again = hybridExample("HP03").source;
  assert.deepEqual(await compareHybridAsync(again, () => false), compareHybrid(again));
});

test("early and between-event observations preserve FIFO, independent terminal timing, and absolute bounds", () => {
  const source = hybridExample("HP05").source;
  source.settings.window = 1;
  source.settings.requests[0].arrivalStep = 100;
  source.settings.requests[1].arrivalStep = 100;
  source.settings.offline = [{ node: "H2", gpu: null, step: 1900 }];
  const comparison = compareHybrid(source);
  const early = observeHybrid(comparison, column, 55);
  assert.deepEqual([early.previous, early.next, early.events, early.messages], [0, 100, [], []]);
  assert.deepEqual([early.admitted, early.terminals], [[], []]);
  assert.equal(comparison.runs[1].end, 1404);
  assert.equal(comparison.runs[1].landmarks.fault, null);
  const waiting = observeHybrid(comparison, column, 101);
  assert.deepEqual(waiting.entry, [
    { request: "B", since: 100, window: true, shortages: [0, 0, 0, 1], behind: null },
  ]);
  assert.deepEqual(waiting.terminals, []);
  const released = observeHybrid(comparison, column, 750);
  assert.deepEqual(released.entry, [
    { request: "B", since: 100, window: true, shortages: [0, 0, 0, 0], behind: null },
  ]);
  assert.deepEqual(released.admitted, ["A"]);
  assert.deepEqual(released.reserved, []);
  assert.deepEqual(observeHybrid(comparison, column, 752).terminals, [
    { request: "A", status: "delivered", step: 752 },
  ]);
  assert.deepEqual(observeHybrid(comparison, column, 55), early);
});

test("fault at step zero rejects arrivals after residency and starts no work", () => {
  const source = hybridExample("HP03").source;
  source.settings.requests[1].arrivalStep = 6;
  source.settings.offline = [{ node: "H1", gpu: "gpu-1", step: 0 }];
  const comparison = compareHybrid(source);
  const { rows, ranks, sent, end } = comparison.runs[1];
  assert.equal(end, 6);
  assert.equal(sent, 0);
  assert.deepEqual(
    rows.map(({ status, end }) => [status, end]),
    [
      ["rejected", 0],
      ["rejected", 6],
    ],
  );
  assert.deepEqual(
    ranks.map(({ peak, peakRequests }) => [peak, peakRequests]),
    Array.from({ length: 4 }, () => [2_020_288_512, []]),
  );
  assert.deepEqual(
    observeHybrid(comparison, column, 0).events.map(({ type }) => type),
    ["resident", "offline", "unload", "arrival", "rejected"],
  );
});

test("failure details retain the first unmet dependency at the cutoff step", () => {
  const ring = observeHybrid(compare("HP09"), column, 10);
  assert.equal(
    ring.events.find(({ type }) => type === "failed")?.detail,
    "stage 0, token 1, layer 1, attention, reduce-scatter 0: 1/2 complete",
  );
  const handoff = observeHybrid(compare("HP09-forward-first"), column, 325);
  assert.equal(
    handoff.events.find(({ type }) => type === "failed")?.detail,
    "forward stage 0, token 1: 1/2 complete",
  );
  const stage = observeHybrid(compare("HP09-forward-last"), column, 330);
  assert.equal(
    stage.events.find(({ type }) => type === "failed")?.detail,
    "waiting for stage 1, token 1",
  );
});
