import assert from "node:assert/strict";
import test from "node:test";
import { expertExample } from "../src/expert-examples.ts";
import { expertTransferDuration, weightedExpertMerge } from "../src/expert-exchange.ts";
import {
  compareExpert,
  compareExpertAsync,
  locateExpert,
  observeExpert,
} from "../src/expert-scheduling.ts";

test("observation keeps packet predecessor indices and reveals progress only at the observed step", () => {
  const result = compareExpert(expertExample("EP06").source);
  const before = observeExpert(result, "linear", 1);
  assert.deepEqual(
    [before.previous, before.next, before.phase, before.events, before.tickets, before.messages],
    [0, 2, "common", [], [], []],
  );
  const dispatch = observeExpert(result, "linear", 5);
  const firstDirection = dispatch.messages
    .filter(({ sender }) => sender < 2)
    .map(({ previous, start, end, sent, complete }) => [previous, start, end, sent, complete]);
  assert.deepEqual(firstDirection, [
    [null, 2, 5, 8192, true],
    [0, 5, null, 0, false],
    [1, null, null, 0, false],
    [2, null, null, 0, false],
  ]);
  assert.deepEqual([dispatch.previous, dispatch.next], [2, 8]);
  assert.equal(dispatch.events.filter(({ type }) => type === "dispatch-complete").length, 2);
  assert.equal(dispatch.events.filter(({ type }) => type === "dispatch-start").length, 2);

  const combine = observeExpert(result, "linear", 20);
  assert.equal(combine.messages.length, 16);
  for (const reverse of combine.messages.filter(({ phase }) => phase === "combine")) {
    const forward = combine.messages.find(
      ({ phase, sender, receiver }) =>
        phase === "dispatch" && sender === reverse.receiver && receiver === reverse.sender,
    );
    assert(forward?.complete);
    assert.deepEqual(reverse.tickets, forward.tickets);
    if (reverse.previous !== null) {
      assert(reverse.previous >= 8);
      assert.equal(combine.messages[reverse.previous].direction, reverse.direction);
    }
  }
  assert.deepEqual(observeExpert(result, "linear", 1), before);
});

test("original row order controls work and normalized ticket positions across arrivals", () => {
  const { source } = expertExample("EP03");
  source.settings.requests[0].arrivalStep = 1;
  source.settings.requests[1].outputTokens = 2;
  const result = compareExpert(source);
  const run = result.runs[1];
  assert.deepEqual(
    run.rows.map(({ id, start, outputs }) => [id, start, outputs]),
    [
      ["A", 1344, [1920]],
      ["B", 0, [1344, 1920]],
      ["C", 0, [1344]],
      ["D", 0, [1344]],
    ],
  );
  assert.deepEqual(
    [run.firstToken, run.firstDelivery, run.lastDelivery, run.landmarks.delivery],
    [1344, 1344, 1920, 1920],
  );
  const at = locateExpert(result, "linear", "A", 1, 1, "compute");
  assert.equal(at, 1348);
  const state = observeExpert(result, "linear", 1348);
  assert.deepEqual(state.active, [
    { request: "A", token: 1 },
    { request: "B", token: 2 },
  ]);
  assert.deepEqual(
    state.tickets.map(({ request, token, choice }) => [request, token, choice]),
    [
      ["A", 1, 1],
      ["A", 1, 2],
      ["B", 2, 1],
      ["B", 2, 2],
    ],
  );
  assert.deepEqual(state.execution, [[0, 2, 1, 3], []]);
  assert.equal(locateExpert(result, "linear", "A", 2, 1, "compute"), null);
});

test("a later layer with higher imbalance supersedes an earlier lower ratio", () => {
  const result = compareExpert(expertExample("EP08-override").source);
  const run = result.runs[1];
  // Layer 1 takes 10 steps, layer 2 takes 2, and the local layer 3 has no dispatch delay.
  assert.equal(run.landmarks.skew, 14);
  const state = observeExpert(result, "linear", run.landmarks.skew);
  assert.equal(state.layer, 3);
  assert.deepEqual(
    state.execution.map(({ length }) => length),
    [2, 0],
  );
});

test("a faster direction completes at the offline step while the other retains partial bytes", () => {
  const { source } = expertExample("EP06");
  const faster = source.settings.links.find(({ from, to }) => from === "N0" && to === "N1");
  assert(faster);
  faster.bandwidth = 8192;
  source.settings.offline = [{ node: "N1", gpu: null, step: 10 }];
  const result = compareExpert(source);
  const run = result.runs[1];
  assert.deepEqual([run.end, run.sent, run.messages, run.landmarks.fault], [10, 53_248, 7, 10]);
  assert.deepEqual(run.times, {
    common: 2,
    dispatch: 8,
    compute: 0,
    combine: 0,
    merge: 0,
    idle: 0,
  });
  const before = observeExpert(result, "linear", 9);
  assert.equal(before.next, 10);
  assert.equal(before.terminals.length, 0);
  const fault = observeExpert(result, "linear", 10);
  assert.deepEqual(fault.active, []);
  assert.equal(fault.next, null);
  assert.deepEqual(
    fault.events.slice(0, 2).map(({ type }) => type),
    ["dispatch-complete", "offline"],
  );
  assert.deepEqual(
    fault.messages
      .filter(({ sender }) => sender >= 2)
      .map(({ start, end, sent, complete }) => [start, end, sent, complete]),
    [
      [2, 5, 8192, true],
      [5, 8, 8192, true],
      [8, 10, 4096, false],
      [null, null, 0, false],
    ],
  );
  assert.equal(locateExpert(result, "linear", "A", 1, 1, "compute"), null);
});

test("zero-step multi-target failure releases residency once and rejects later arrivals at their own step", () => {
  const { source } = expertExample("EP06");
  const { node, gpu } = source.settings.members[2];
  source.settings.requests[3].arrivalStep = 3;
  source.settings.offline = [
    { node, gpu: null, step: 0 },
    { node, gpu, step: 0 },
  ];
  const result = compareExpert(source);
  const run = result.runs[1];
  assert.deepEqual([run.end, run.landmarks.fault, run.rounds, run.messages], [3, 0, 0, 0]);
  assert.deepEqual(
    run.rows.map(({ status, start, end }) => [status, start, end]),
    [
      ["rejected", null, 0],
      ["rejected", null, 0],
      ["rejected", null, 0],
      ["rejected", null, 3],
    ],
  );
  assert.deepEqual(run.times, {
    common: 0,
    dispatch: 0,
    compute: 0,
    combine: 0,
    merge: 0,
    idle: 3,
  });
  const fault = observeExpert(result, "linear", 0);
  assert.deepEqual(
    fault.events.slice(0, 3).map(({ type }) => type),
    ["resident", "offline", "unload"],
  );
  assert.equal(fault.events[1].detail, `${node}/*, ${node}/${gpu}`);
  assert.equal(
    observeExpert(result, "linear", 3).events.some(({ type }) => type === "unload"),
    false,
  );
});

test("normal final layers deliver before an equal-time fault and slow merge barriers never pre-deliver", () => {
  const sparse = expertExample("EP08").source;
  sparse.settings.layers = [1, 2];
  sparse.settings.offline = [{ node: "N1", gpu: null, step: 22 }];
  const normal = compareExpert(sparse);
  assert.deepEqual(normal.runs[1].rows[0].outputs, [22]);
  assert.equal(normal.runs[1].landmarks.fault, null);
  assert.equal(observeExpert(normal, "linear", 21).phase, "common");
  assert.equal(
    observeExpert(normal, "linear", 22).events.some(({ type }) => type === "offline"),
    false,
  );

  const slow = expertExample("EP03").source;
  slow.settings.members[1].multiplier = 2;
  slow.settings.offline = [{ node: "N1", gpu: null, step: 53 }];
  const partial = compareExpert(slow);
  const run = partial.runs[1];
  assert.deepEqual(run.times, {
    common: 8,
    dispatch: 9,
    compute: 24,
    combine: 9,
    merge: 3,
    idle: 0,
  });
  assert.deepEqual(
    run.ranks.map(({ busy, wait }) => [busy, wait]),
    [
      [30, 5],
      [11, 24],
    ],
  );
  assert(run.rows.every(({ status, outputs }) => status === "failed" && outputs.length === 0));
  const observed = observeExpert(partial, "linear", 53);
  assert.deepEqual([observed.phase, observed.since, observed.terminals.length], ["merge", 50, 4]);
});

test("blocked entry lists include their head and peak actions refer to the actual admission", () => {
  const result = compareExpert(expertExample("EP07-queue").source);
  const observation = observeExpert(result, "linear", 2);
  assert.deepEqual(
    observation.entry.map(({ request }) => request),
    ["B", "C"],
  );
  assert.match(observation.entry[0].reason, /memory: Rank 0/);
  assert.match(observation.entry[1].reason, /fifo: B/);
  assert.doesNotMatch(observation.entry[1].reason, /memory/);
  for (const rank of result.runs[1].ranks) {
    const state = observeExpert(result, "linear", rank.peakStep);
    const action = state.events.find(({ order }) => order === rank.peakOrder);
    const request = rank.peakRequests.at(-1);
    assert.deepEqual([action?.type, action?.detail], ["admitted", request]);
  }
});

test("cancellation yields to queued application work and does not publish a partial comparison", async () => {
  const { source } = expertExample("EP12");
  const snapshot = structuredClone(source);
  assert.equal(await compareExpertAsync(source, () => true), null);
  let cancelled = false;
  const pending = compareExpertAsync(source, () => cancelled);
  queueMicrotask(() => {
    cancelled = true;
  });
  assert.equal(await pending, null);
  assert.deepEqual(source, snapshot);
  const small = expertExample("EP03").source;
  assert.deepEqual(await compareExpertAsync(small, () => false), compareExpert(small));
});

test("one packet latency applies to the full max-size payload and wrong return identity fails merge", () => {
  assert.equal(expertTransferDuration(4_194_304, { bandwidth: 1, latency: 64 }), 4_194_368);
  assert.throws(() => expertTransferDuration(4_194_305, { bandwidth: 1, latency: 64 }), RangeError);
  const result = compareExpert(expertExample("EP10").source);
  const observed = observeExpert(result, "manual", 8);
  const [first, second] = observed.tickets;
  assert.throws(
    () =>
      weightedExpertMerge(observed.tickets, [
        { ticket: { ...first, weight: second.weight }, value: 20 },
        { ticket: second, value: 10 },
      ]),
    /mismatched/i,
  );
  assert.throws(
    () =>
      weightedExpertMerge(observed.tickets, [
        { ticket: { ...first, layer: first.layer + 1 }, value: 20 },
        { ticket: second, value: 10 },
      ]),
    /missing/i,
  );
});
