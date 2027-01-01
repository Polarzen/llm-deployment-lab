import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { cutEvidence, summarizeRun } from "../src/cut-search.ts";
import {
  type CutWindowPreference,
  type CutWindowProgress,
  type CutWindowResult,
  cutWindowDelta,
  decideCutWindow,
  detailForWindow,
  searchCutWindows,
  searchCutWindowsAsync,
} from "../src/cut-window.ts";
import { cutWindowExample } from "../src/cut-window-examples.ts";
import { GiB } from "../src/domain.ts";
import { compareTriple, triplePreflight } from "../src/triple-scheduling.ts";
import { type TripleSource, tripleColumns } from "../src/triple-types.ts";

const at = (cut: number, window: number) => ({ cut, window });
const fastest: CutWindowPreference = { column: "pipeline", strategy: "fastest", peakLimit: null };

function cell(result: CutWindowResult, cut: number, window: number) {
  const entry = result.candidates.find(
    (candidate) => candidate.cut === cut && candidate.window === window,
  );
  assert.ok(entry);
  return entry;
}

test("P42-02 invalid inputs are rejected before candidate normalization", async () => {
  const source = cutWindowExample("JW01");
  const sparse = [...source.capacities];
  delete sparse[3];
  const custom = [...source.multipliers];
  Object.setPrototypeOf(custom, {});
  const cases: [Partial<TripleSource>, RegExp][] = [
    [{ cut: 4 }, /triple\.cut/],
    [{ window: 0 }, /triple\.window/],
    [{ window: 9 }, /triple\.window/],
    [{ window: 2.5 }, /triple\.window/],
    [{ capacities: sparse }, /triple\.capacities/],
    [{ multipliers: custom }, /triple\.multipliers/],
    [{ rows: [source.rows[0], source.rows[0]] }, /rows\[1\]\.id.*duplicate/],
    [{ rows: [{ ...source.rows[0], second: source.rows[0].first }] }, /rows\[0\]\.second/],
    [
      { rows: [Object.assign(Object.create({ inherited: true }), source.rows[0])] },
      /triple\.rows\[0\]/,
    ],
    [{ extra: true } as Partial<TripleSource>, /triple: invalid fields/],
  ];
  for (const [changes, path] of cases)
    assert.throws(() => searchCutWindows({ ...source, ...changes }), path);
  assert.throws(
    () => searchCutWindows(Object.assign(Object.create({ inherited: true }), source)),
    /triple: invalid fields/,
  );
  await assert.rejects(
    searchCutWindowsAsync({ ...source, cut: 4 }, { cancelled: false }, () =>
      assert.fail("invalid draft reported progress"),
    ),
    /triple\.cut/,
  );
});

test("P42-03/04 equivalent windows, frozen inputs, and reverse traversal agree with manual runs", () => {
  for (const [id, window, size] of [
    ["JW01-single", 1, 1],
    ["JW01-wide", 4, 12],
  ] as const) {
    const source = cutWindowExample(id);
    const plain = structuredClone(source);
    const result = searchCutWindows(source);
    assert.deepEqual(result.baseline, at(source.cut, window));
    assert.deepEqual(result.source, plain);
    assert.equal(result.candidates.length, size);
    assert.equal(
      result.candidates.filter((c) => c.cut === source.cut && c.window === window).length,
      1,
    );
    const { runs: originalRuns } = compareTriple(plain);
    assert.deepEqual(detailForWindow(result, result.baseline).runs, originalRuns);
    if (id === "JW01-single") {
      assert.equal(result.source.window, 2);
      assert.deepEqual(
        result.candidates[0].runs.map(({ end, peak }) => [end, peak]),
        [
          [68, 896],
          [68, 896],
          [65, 896],
        ],
      );
    } else {
      assert.equal(result.source.window, 8);
      assert.deepEqual(result.candidates, searchCutWindows(cutWindowExample("JW01")).candidates);
    }

    source.capacities[0] = 1;
    source.multipliers[0] = 8;
    source.rows[0].input = 120;
    source.window = 6;
    assert.deepEqual(result.source, plain);
    for (const frozen of [
      result.source,
      result.source.capacities,
      result.source.multipliers,
      result.source.rows,
      ...result.source.rows,
    ])
      assert.ok(Object.isFrozen(frozen));
    for (let index = size - 1; index >= 0; index--) {
      const cuts = plain.layers - 1;
      const coordinate = at((index % cuts) + 1, Math.floor(index / cuts) + 1);
      const candidate = result.candidates[index];
      assert.deepEqual(at(candidate.cut, candidate.window), coordinate);
      const details = detailForWindow(result, coordinate);
      assert.deepEqual(details.source, { ...plain, ...coordinate });
      assert.deepEqual(candidate.preflight, triplePreflight(details.source));
      assert.deepEqual(
        details.runs.map((run) => summarizeRun(candidate.cut, run, plain.rows.length)),
        candidate.runs,
      );
    }
    assert.throws(() => detailForWindow(result, at(plain.layers, 1)), /not part of this search/);
    assert.throws(() => detailForWindow(result, at(1, window + 1)), /not part of this search/);
  }
});

test("P42-05/06/07 recomputes tail batches, limiting cards and nonmonotonic admission", () => {
  const result = searchCutWindows(cutWindowExample("JW04"));
  assert.deepEqual(
    result.capacities.map(({ lo, hi }) => [lo, hi]),
    [
      [1, 2],
      [1, 1],
      [1, 2],
      [1, 1],
    ],
  );
  const second = cell(result, 2, 2).preflight.cards[1];
  const third = cell(result, 2, 3).preflight.cards[1];
  const fourth = cell(result, 2, 4).preflight.cards[1];
  assert.deepEqual(second.batches, [
    { batch: 1, rows: [], demand: 1520, gap: 0 },
    { batch: 2, rows: ["C", "D"], demand: 1744, gap: 112 },
  ]);
  assert.deepEqual(third.batches, [
    { batch: 1, rows: ["C"], demand: 1632, gap: 0 },
    { batch: 2, rows: ["D"], demand: 1632, gap: 0 },
  ]);
  assert.deepEqual(fourth.batches, [{ batch: 1, rows: ["C", "D"], demand: 1744, gap: 112 }]);
  assert.deepEqual(result.capacities[2].upperWitnesses, [
    { rank: 1, batch: 1, maxLayers: 2 },
    { rank: 1, batch: 2, maxLayers: 2 },
  ]);
  assert.deepEqual(cell(result, 2, 3).runs[1].peakCards, [2, 3, 6, 7]);
  assert.deepEqual(decideCutWindow(result, fastest).recommended, at(2, 3));
  const minus = searchCutWindows(cutWindowExample("JW04-minus"));
  assert.deepEqual(
    minus.capacities.map(({ feasible }) => feasible),
    [[1], [1], [1], [1]],
  );
  assert.deepEqual(decideCutWindow(minus, fastest).recommended, at(1, 4));
  const zero = searchCutWindows({ ...result.source, capacities: Array(8).fill(0) });
  assert.deepEqual(zero.capacities[2].stageMaxLayers, [-1, -1]);
  assert.equal(zero.capacities[2].upperWitnesses.length, 8);
  assert.equal(zero.capacities[2].lowerWitnesses.length, 8);
  assert.equal(
    zero.candidates.every((candidate) => !candidate.preflight.capacityFeasible),
    true,
  );

  const tail = searchCutWindows(cutWindowExample("JW05"));
  assert.deepEqual(cell(tail, 2, 2).preflight.cards[0].batches[1], {
    batch: 2,
    rows: ["C"],
    demand: 3504,
    gap: 0,
  });
  assert.deepEqual(cell(tail, 2, 3).preflight.cards[0].batches[0], {
    batch: 1,
    rows: ["A", "B", "C"],
    demand: 3744,
    gap: 0,
  });
  for (const [window, deliveries] of [
    [
      2,
      [
        ["A", 1, 130],
        ["B", 1, 192],
        ["A", 2, 322],
        ["C", 1, 452],
      ],
    ],
    [
      3,
      [
        ["A", 1, 130],
        ["B", 1, 192],
        ["C", 1, 254],
        ["A", 2, 384],
      ],
    ],
  ] as const) {
    const pipeline = detailForWindow(tail, at(2, window)).runs[1];
    assert.deepEqual(
      pipeline.deliveries.map(({ row, token, step }) => [row, token, step]),
      deliveries,
    );
    assert.ok(pipeline.cards.every((card) => card.peak === card.released));
  }
});

test("P42-08/10/12/13/15 exact byte thresholds affect recommendations independently of physical admission", () => {
  const result = searchCutWindows(cutWindowExample("JW01"));
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.runs[1].end),
    [520, 520, 520, 446, 384, 446, 446, 384, 446, 409, 316, 409],
  );
  const full = decideCutWindow(result, fastest);
  assert.deepEqual(full.frontier, [at(2, 1), at(2, 2), at(2, 4)]);
  assert.deepEqual(full.ranks[7], { time: 2, peak: 3, witness: at(2, 2) });
  assert.deepEqual(decideCutWindow(result, { ...fastest, column: "shared" }).frontier, [
    at(2, 1),
    at(2, 2),
    at(2, 3),
    at(2, 4),
  ]);
  assert.deepEqual(decideCutWindow(result, { ...fastest, column: "serial" }).frontier, [at(2, 1)]);
  for (const [peakLimit, recommended] of [
    [0, null],
    [1631, null],
    [1632, at(2, 1)],
    [1743, at(2, 1)],
    [1744, at(2, 2)],
    [1967, at(2, 2)],
    [1968, at(2, 4)],
    [8 * GiB, at(2, 4)],
    [null, at(2, 4)],
  ] as const) {
    const decision = decideCutWindow(result, { ...fastest, peakLimit });
    assert.deepEqual(decision.recommended, recommended);
    assert.equal(decision.minimumPeak, 1632);
    assert.deepEqual(decision.ranks, full.ranks);
    assert.deepEqual(decision.frontier, full.frontier);
    assert.deepEqual([decision.completed, decision.blocked, decision.interrupted], [12, 0, 0]);
  }
  for (const peakLimit of [-1, 0.5, 8 * GiB + 1, Infinity])
    assert.throws(
      () => decideCutWindow(result, { ...fastest, peakLimit }),
      /preference\.peakLimit/,
    );
  assert.deepEqual(
    decideCutWindow(result, { ...fastest, strategy: "min-peak" }).recommended,
    at(2, 1),
  );

  const tie = searchCutWindows(cutWindowExample("JW02"));
  const tied = [at(2, 2), at(3, 2)];
  assert.deepEqual(decideCutWindow(tie, fastest).optimal, tied);
  assert.deepEqual(decideCutWindow(tie, fastest).recommended, at(2, 2));
  assert.deepEqual(
    decideCutWindow(searchCutWindows({ ...tie.source, cut: 3 }), fastest).recommended,
    at(3, 2),
  );
  assert.deepEqual(decideCutWindow(tie, { ...fastest, column: "shared" }).fastest, [at(3, 2)]);
  const windowTie = decideCutWindow(searchCutWindows(cutWindowExample("JW11")), {
    ...fastest,
    column: "serial",
  });
  assert.deepEqual(windowTie.optimal, [at(2, 1), at(2, 2)]);
  assert.deepEqual(windowTie.recommended, at(2, 1));

  const blocked = searchCutWindows(cutWindowExample("JW03"));
  const fit = searchCutWindows(cutWindowExample("JW03-fit"));
  assert.deepEqual(
    cell(blocked, 2, 4).preflight.overCapacity.map(({ rank, gap }) => [rank, gap]),
    [[1, 1]],
  );
  assert.deepEqual(
    cell(fit, 2, 4).runs.map(({ status }) => status),
    ["completed", "completed", "completed"],
  );
  assert.deepEqual(decideCutWindow(blocked, fastest).fastest, [at(2, 2), at(2, 3)]);
  assert.deepEqual(decideCutWindow(blocked, fastest).optimal, [at(2, 2)]);
  assert.deepEqual(decideCutWindow(fit, { ...fastest, peakLimit: 1967 }).recommended, at(2, 2));
  assert.deepEqual(decideCutWindow(fit, fastest).recommended, at(2, 4));

  const slow = searchCutWindows(cutWindowExample("JW06"));
  for (const [peakLimit, recommended] of [
    [2000, at(2, 4)],
    [2512, at(3, 2)],
    [null, at(3, 4)],
  ] as const)
    assert.deepEqual(decideCutWindow(slow, { ...fastest, peakLimit }).recommended, recommended);
});

test("P42-11 every frontier member and deterministic witness agree with direct pairwise comparisons", () => {
  for (const id of ["JW01", "JW02", "JW06", "JW08-off", "JW10-mixed", "JW11"] as const) {
    const result = searchCutWindows(cutWindowExample(id));
    for (const [index, column] of tripleColumns.entries()) {
      const decision = decideCutWindow(result, { ...fastest, column });
      const completions = result.candidates.flatMap(({ cut, window, runs }, i) => {
        const run = runs[index];
        return run.status === "completed" && run.end !== null
          ? [{ i, cut, window, time: run.end, peak: run.peak }]
          : [];
      });
      const better = completions.map((x) =>
        completions.filter(
          (y) => (y.time === x.time && y.peak < x.peak) || (y.time < x.time && y.peak <= x.peak),
        ),
      );
      const expected = completions
        .filter((_, i) => better[i].length === 0)
        .sort((a, b) => {
          for (const metric of ["peak", "time", "window", "cut"] as const) {
            if (a[metric] !== b[metric]) return a[metric] - b[metric];
          }
          return 0;
        });
      assert.deepEqual(
        decision.frontier,
        expected.map(({ cut, window }) => at(cut, window)),
        `${id} ${column}`,
      );
      for (const [i, options] of better.entries()) {
        const x = completions[i];
        const witness = expected.find((y) => options.includes(y));
        assert.deepEqual(decision.ranks[x.i], {
          time: 1 + completions.filter((y) => y.time < x.time).length,
          peak: 1 + completions.filter((y) => y.peak < x.peak).length,
          witness: witness ? at(witness.cut, witness.window) : null,
        });
      }
      for (const [candidateIndex, candidate] of result.candidates.entries())
        if (candidate.runs[index].status !== "completed")
          assert.deepEqual(decision.ranks[candidateIndex], {
            time: null,
            peak: null,
            witness: null,
          });
    }
  }
});

test("P42-14 four corners retain their own status and only completed pairs yield savings", () => {
  const normal = searchCutWindows(cutWindowExample("JW01"));
  const { corners, ...delta } = cutWindowDelta(normal, at(2, 4), "pipeline");
  assert.deepEqual(
    corners.map(({ cut, window, end, peak }) => [cut, window, end, peak]),
    [
      [1, 2, 446, 2512],
      [2, 2, 384, 1744],
      [1, 4, 409, 2800],
      [2, 4, 316, 1968],
    ],
  );
  assert.deepEqual(delta, {
    cutSaved: 62,
    windowSaved: 37,
    jointSaved: 130,
    interaction: 31,
    peakSaved: 544,
    ratio: 446 / 316,
  });
  assert.equal(cutWindowDelta(normal, at(1, 4), "pipeline").peakSaved, -288);
  assert.equal(cutWindowDelta(normal, at(2, 2), "pipeline").interaction, 0);
  assert.equal(cutWindowDelta(normal, at(1, 1), "pipeline").jointSaved, -74);

  const blocked = searchCutWindows(cutWindowExample("JW03"));
  const { corners: stopped, ...recovered } = cutWindowDelta(blocked, at(2, 2), "pipeline");
  assert.deepEqual(
    stopped.map(({ status }) => status),
    ["blocked", "blocked", "completed", "completed"],
  );
  assert.ok(Object.values(recovered).every((value) => value === null));
  const partial = searchCutWindows({ ...cutWindowExample("JW04"), window: 1 });
  const parts = cutWindowDelta(partial, at(1, 2), "pipeline");
  assert.deepEqual(
    [parts.cutSaved, parts.windowSaved, parts.jointSaved, parts.interaction],
    [0, null, 74, null],
  );
});

test("P42-16/17/18/19 on-demand evidence covers link queues, blockers and exact fault boundaries", () => {
  const slow = searchCutWindows(cutWindowExample("JW07"));
  const pipelined = detailForWindow(slow, at(2, 4)).runs[1];
  const chain = cutEvidence(pipelined).handoffs;
  assert.deepEqual(
    chain.map(({ packets }) => [packets[0].ready, packets[0].start]),
    [
      [62, 62],
      [124, 156],
      [186, 250],
      [248, 344],
    ],
  );
  assert.equal(chain[3].packets[0].previousPacket?.end, 344);
  assert.equal(chain[3].end, 438);
  assert.deepEqual([pipelined.end, pipelined.queued], [500, 668]);
  assert.deepEqual(decideCutWindow(slow, fastest).recommended, at(2, 4));
  const alternating = searchCutWindows(cutWindowExample("JW11"));
  assert.deepEqual(decideCutWindow(alternating, fastest).ranks[1].witness, at(2, 2));
  assert.deepEqual(
    decideCutWindow(alternating, { ...fastest, strategy: "min-peak" }).recommended,
    at(2, 2),
  );
  const shared = detailForWindow(alternating, at(2, 4)).runs[2];
  const dispatch = shared.events.filter(({ phase, layer }) => phase === "dispatch" && layer === 1);
  assert.deepEqual(
    dispatch.map(({ row, packets }) => [
      row,
      ...packets.map((index) => [shared.packets[index].from, shared.packets[index].to]),
    ]),
    [
      ["A", [0, 2], [1, 3]],
      ["B", [2, 0], [3, 1]],
      ["C", [0, 2], [1, 3]],
      ["D", [2, 0], [3, 1]],
    ],
  );

  const none = searchCutWindows(cutWindowExample("JW08-off"));
  const noRecommendation = decideCutWindow(none, fastest);
  assert.deepEqual(
    [noRecommendation.completed, noRecommendation.blocked, noRecommendation.interrupted],
    [0, 12, 0],
  );
  assert.deepEqual(
    [noRecommendation.frontier, noRecommendation.recommended, noRecommendation.minimumPeak],
    [[], null, null],
  );
  for (const candidate of none.candidates) {
    assert.equal(candidate.preflight.handoff, false);
    assert.ok(candidate.preflight.overCapacity.length > 0);
    for (const run of candidate.runs) {
      assert.equal(run.blockers[0], "Missing handoff");
      assert.deepEqual(
        [run.end, run.delivered, run.peak, run.tpBytes, run.epBytes, run.ppBytes],
        [null, 0, 0, 0, 0, 0],
      );
    }
  }

  const onTime = searchCutWindows(cutWindowExample("JW09"));
  const tooLate = searchCutWindows(cutWindowExample("JW10"));
  assert.deepEqual(
    tripleColumns.map((column) => decideCutWindow(onTime, { ...fastest, column }).completed),
    [0, 1, 1],
  );
  assert.deepEqual(
    tripleColumns.map((column) => decideCutWindow(tooLate, { ...fastest, column }).interrupted),
    [12, 12, 12],
  );
  const run = cell(tooLate, 2, 4).runs[1];
  assert.deepEqual(
    [run.end, run.delivered, run.tpBytes, run.epBytes, run.ppBytes],
    [315, 3, 1536, 1024, 128],
  );
  const mixed = searchCutWindows(cutWindowExample("JW10-mixed"));
  assert.deepEqual(
    tripleColumns.map((column) => {
      const { completed, blocked, interrupted } = decideCutWindow(mixed, { ...fastest, column });
      return [completed, blocked, interrupted];
    }),
    [
      [0, 5, 7],
      [2, 5, 5],
      [2, 5, 5],
    ],
  );
  assert.deepEqual(decideCutWindow(mixed, fastest).recommended, at(2, 2));
  assert.deepEqual(decideCutWindow(mixed, { ...fastest, column: "shared" }).recommended, at(2, 3));

  const zero = searchCutWindows(cutWindowExample("JW09-zero"));
  for (const candidate of zero.candidates)
    for (const run of candidate.runs)
      assert.deepEqual(
        [
          run.status,
          run.end,
          run.delivered,
          run.peak,
          run.queued,
          run.tpBytes,
          run.epBytes,
          run.ppBytes,
        ],
        ["interrupted", 0, 0, 0, 0, 0, 0, 0],
      );
  const half = searchCutWindows(cutWindowExample("JW10-half"));
  assert.deepEqual(
    cell(half, 1, 4).runs.map(({ ppBytes }) => ppBytes),
    [8, 8, 16],
  );
  for (const run of detailForWindow(half, at(1, 4)).runs) {
    assert.equal(run.events.find(({ phase }) => phase === "handoff")?.committed, false);
    assert.ok(run.cards.every((card) => card.released === card.peak));
  }
});

test("P42-20 JW12 enumerates 120 coordinates and keeps full traces on demand", (t) => {
  const started = performance.now();
  const result = searchCutWindows(cutWindowExample("JW12"));
  t.diagnostic(`JW12 search took ${Math.round(performance.now() - started)} ms`);
  assert.equal(result.candidates.length, 120);
  const last = result.candidates.at(-1);
  assert.ok(last);
  assert.deepEqual(at(last.cut, last.window), at(15, 8));
  const runs = result.candidates.flatMap((candidate) => candidate.runs);
  assert.equal(runs.length, 360);
  for (const run of runs) {
    assert.deepEqual([run.status, run.delivered, run.ppBytes], ["completed", 64, 2048]);
    assert.equal("events" in run || "packets" in run, false);
  }
  assert.deepEqual(decideCutWindow(result, fastest).frontier, [at(8, 2), at(8, 4), at(8, 8)]);
  for (const [window, end, peak] of [
    [2, 24000, 13984],
    [4, 19936, 22224],
    [8, 17904, 38704],
  ]) {
    const run = cell(result, 8, window).runs[1];
    assert.deepEqual([run.end, run.peak, run.tpBytes, run.epBytes], [end, peak, 98304, 65536]);
  }
  const detail = detailForWindow(result, at(8, 8));
  assert.deepEqual(
    detail.runs.map(({ end }) => end),
    [32128, 17904, 17880],
  );
  const evidence = cutEvidence(detail.runs[1]);
  assert.deepEqual(evidence.lastDelivery, { row: "H", token: 8, step: 17904 });
  assert.equal(evidence.lastEvent?.layer, 16);
  assert.ok(detail.runs.every((run) => run.cards.every((card) => card.peak === card.released)));
});

test("P42-21 async progress is global and the source is frozen before the first progress event", async () => {
  const source = cutWindowExample("JW01");
  const sync = searchCutWindows(source);
  const seen: CutWindowProgress[] = [];
  const asyncResult = await searchCutWindowsAsync(source, { cancelled: false }, (progress) => {
    seen.push(progress);
    if (progress.done === 0) source.rows[0].input = 120;
  });
  assert.deepEqual(asyncResult, sync);
  const expected = sync.candidates.map(({ cut, window }, done) => ({
    cut,
    window,
    done,
    total: 12,
  }));
  assert.deepEqual(seen, [...expected, { cut: 3, window: 4, done: 12, total: 12 }]);
});

test("P42-21 scheduler errors report coordinate and column, and cancellation starts no further candidate", () => {
  // The subprocess enables Node's module mock without changing the regular test command.
  execFileSync(
    process.execPath,
    [
      "--experimental-test-module-mocks",
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import { mock } from "node:test";
    import { cutWindowExample } from "./src/cut-window-examples.ts";
    const scheduling = await import("./src/triple-scheduling.ts");
    let failure = "exception";
    const calls = [];
    mock.module("./src/triple-scheduling.ts", { namedExports: {
      ...scheduling,
      runTripleColumn(source, column) {
        calls.push([source.cut, source.window, column]);
        if (!failure || source.cut !== 2 || source.window !== 2 || column !== "pipeline")
          return scheduling.runTripleColumn(source, column);
        if (failure === "exception") throw new Error("injected scheduler failure");
        const run = scheduling.runTripleColumn(source, column);
        return { ...run, deliveries: run.deliveries.slice(1) };
      }
    } });
    const { searchCutWindows, searchCutWindowsAsync } = await import("./src/cut-window.ts");
    const source = cutWindowExample("JW01");
    assert.throws(() => searchCutWindows(source), /window 2: cut 2 pipeline: injected scheduler failure/);
    assert.deepEqual(calls.at(-1), [2, 2, "pipeline"]);
    failure = "deliveries";
    const progress = [];
    await assert.rejects(searchCutWindowsAsync(source, { cancelled: false }, (p) => progress.push(p)),
      new RegExp("window 2: cut 2 pipeline: completed with 3/4 deliveries"));
    assert.deepEqual(progress.at(-1), { cut: 2, window: 2, done: 4, total: 12 });
    assert.deepEqual(calls.at(-1), [2, 2, "pipeline"]);
    failure = null;
    for (const cancelAt of [0, 2, 3, 12]) {
      calls.length = 0;
      progress.length = 0;
      const control = { cancelled: false };
      const result = await searchCutWindowsAsync(source, control, (event) => {
        progress.push(event.done);
        if (event.done === cancelAt) setTimeout(() => { control.cancelled = true; }, 0);
      });
      assert.equal(result, null);
      assert.equal(calls.length, 3 * cancelAt);
      assert.deepEqual(progress, Array.from({ length: cancelAt + 1 }, (_, i) => i));
    }
  `,
    ],
    { cwd: new URL("../", import.meta.url), stdio: "pipe" },
  );
});

test("on-demand trace verifies derived fields before returning its comparison", () => {
  const result = searchCutWindows(cutWindowExample("JW01"));
  const inspected = at(2, 3);
  cell(result, 2, 3).runs[1].firstDelivery = 131;
  assert.throws(
    () => detailForWindow(result, inspected),
    /cut 2, window 3 pipeline: recomputed firstDelivery 130 != search 131/,
  );
});
