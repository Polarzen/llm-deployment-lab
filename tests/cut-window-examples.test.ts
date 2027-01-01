import assert from "node:assert/strict";
import test from "node:test";
import { cutEvidence, searchCuts } from "../src/cut-search.ts";
import {
  type Coordinate,
  type CutWindowResult,
  cutWindowDelta,
  decideCutWindow,
  searchCutWindows,
} from "../src/cut-window.ts";
import {
  type CutWindowExample,
  cutWindowExample,
  cutWindowExamples,
} from "../src/cut-window-examples.ts";
import { compareTriple } from "../src/triple-scheduling.ts";
import { type TripleColumn, tripleColumns } from "../src/triple-types.ts";

// GOAL §7.1–7.2, completed / blocked / interrupted across all three columns.
const expectedCounts: Record<CutWindowExample, [number, number, number]> = {
  JW01: [36, 0, 0],
  JW02: [24, 0, 0],
  JW03: [21, 15, 0],
  JW04: [18, 18, 0],
  JW05: [27, 0, 0],
  JW06: [36, 0, 0],
  JW07: [36, 0, 0],
  JW08: [0, 36, 0],
  JW09: [2, 0, 34],
  JW10: [0, 0, 36],
  JW11: [36, 0, 0],
  JW12: [360, 0, 0],
  "JW01-single": [3, 0, 0],
  "JW01-wide": [36, 0, 0],
  "JW03-fit": [24, 12, 0],
  "JW04-minus": [12, 24, 0],
  "JW08-off": [0, 36, 0],
  "JW09-zero": [0, 0, 36],
  "JW10-half": [0, 0, 36],
  "JW10-mixed": [4, 15, 17],
};

const coordinate = (cut: number, window: number): Coordinate => ({ cut, window });

function assertDecision(result: CutWindowResult, column: TripleColumn) {
  const columnIndex = tripleColumns.indexOf(column);
  const entries = result.candidates.map(({ cut, window, runs }) => ({
    coordinate: coordinate(cut, window),
    run: runs[columnIndex],
  }));
  const done = entries.flatMap(({ coordinate, run }) =>
    run.status === "completed" && run.end !== null
      ? [{ coordinate, time: run.end, peak: run.peak }]
      : [],
  );
  type Point = (typeof done)[number];
  const dominates = (a: Point, b: Point) =>
    a.time <= b.time && a.peak <= b.peak && (a.time < b.time || a.peak < b.peak);
  const frontier = done.filter((point) => done.every((other) => !dominates(other, point)));
  frontier.sort(
    (a, b) =>
      a.peak - b.peak ||
      a.time - b.time ||
      a.coordinate.window - b.coordinate.window ||
      a.coordinate.cut - b.coordinate.cut,
  );
  const decision = decideCutWindow(result, { column, strategy: "fastest", peakLimit: null });
  assert.deepEqual(
    decision.frontier,
    frontier.map((point) => point.coordinate),
  );
  assert.equal(decision.completed, done.length);
  assert.equal(decision.blocked, entries.filter(({ run }) => run.status === "blocked").length);
  assert.equal(
    decision.interrupted,
    entries.filter(({ run }) => run.status === "interrupted").length,
  );
  for (const [index, { coordinate, run }] of entries.entries()) {
    const point = done.find((point) => point.coordinate === coordinate);
    assert.deepEqual(
      decision.ranks[index],
      point
        ? {
            time: 1 + done.filter((other) => other.time < point.time).length,
            peak: 1 + done.filter((other) => other.peak < point.peak).length,
            witness: frontier.find((other) => dominates(other, point))?.coordinate ?? null,
          }
        : { time: null, peak: null, witness: null },
      [coordinate.cut, coordinate.window, run.column].join(","),
    );
  }
}

function assertAnchors(id: CutWindowExample, result: CutWindowResult) {
  const run = (cut: number, window: number, column: TripleColumn = "pipeline") => {
    const cell = result.candidates.find((entry) => entry.cut === cut && entry.window === window);
    assert.ok(cell);
    return cell.runs[tripleColumns.indexOf(column)];
  };
  const recommend = (column: TripleColumn = "pipeline", peakLimit: number | null = null) =>
    decideCutWindow(result, { column, strategy: "fastest", peakLimit }).recommended;
  const capacities = result.capacities.map(({ lo, hi }) => [lo, hi]);
  switch (id) {
    case "JW01": {
      assert.deepEqual(
        result.candidates.map(({ runs }) => runs[1].end),
        [520, 520, 520, 446, 384, 446, 446, 384, 446, 409, 316, 409],
      );
      assert.deepEqual(
        [1, 2, 3, 4].map((window) => run(2, window).peak),
        [1632, 1744, 1856, 1968],
      );
      assert.equal(run(2, 3, "shared").end, 381);
      const delta = cutWindowDelta(result, coordinate(2, 4), "pipeline");
      assert.deepEqual(
        [delta.cutSaved, delta.windowSaved, delta.jointSaved, delta.interaction, delta.peakSaved],
        [62, 37, 130, 31, 544],
      );
      assert.deepEqual(
        [1631, 1632, 1743, 1744, 1967, 1968].map((limit) => recommend("pipeline", limit)),
        [
          null,
          coordinate(2, 1),
          coordinate(2, 1),
          coordinate(2, 2),
          coordinate(2, 2),
          coordinate(2, 4),
        ],
      );
      assert.deepEqual(
        decideCutWindow(result, { column: "pipeline", strategy: "min-peak", peakLimit: null })
          .recommended,
        coordinate(2, 1),
      );
      break;
    }
    case "JW02":
      assert.deepEqual(
        [run(2, 2).end, run(3, 2).end, run(2, 2).peak, run(3, 2).peak],
        [254, 254, 2512, 2512],
      );
      assert.deepEqual(recommend(), coordinate(2, 2));
      assert.deepEqual(recommend("shared"), coordinate(3, 2));
      assert.equal(run(3, 2, "shared").end, 251);
      break;
    case "JW03":
      assert.equal(run(2, 4).status, "blocked");
      assert.deepEqual(recommend(), coordinate(2, 2));
      assert.deepEqual(recommend("shared"), coordinate(2, 3));
      assert.equal(cutWindowDelta(result, coordinate(2, 2), "pipeline").jointSaved, null);
      break;
    case "JW04":
      assert.deepEqual(capacities, [
        [1, 2],
        [1, 1],
        [1, 2],
        [1, 1],
      ]);
      assert.deepEqual(
        [run(2, 3).end, run(2, 3).peak, run(2, 3).peakCards],
        [384, 1744, [2, 3, 6, 7]],
      );
      break;
    case "JW05":
      assert.deepEqual(
        [run(2, 2).end, run(2, 2).peak, run(2, 3).end, run(2, 3).peak],
        [452, 3504, 384, 3744],
      );
      break;
    case "JW06":
      assert.deepEqual(
        [recommend("pipeline", 2000), recommend("pipeline", 2512), recommend()],
        [coordinate(2, 4), coordinate(3, 2), coordinate(3, 4)],
      );
      assert.deepEqual([run(2, 4).end, run(3, 2).end, run(3, 4).end], [492, 490, 431]);
      break;
    case "JW07":
      assert.deepEqual(
        [1, 2, 3].map((cut) => run(cut, 4).end),
        [500, 500, 500],
      );
      assert.equal(run(2, 4).queued, 668);
      assert.equal(run(2, 4, "shared").end, 357);
      break;
    case "JW08":
    case "JW08-off":
      assert.ok(result.capacities.every(({ feasible }) => feasible.length === 0));
      assert.ok(tripleColumns.every((column) => recommend(column) === null));
      if (id === "JW08-off") assert.equal(run(2, 1).blockers.length, 3);
      break;
    case "JW09":
      assert.deepEqual(
        [run(2, 4).status, run(2, 4).end, run(2, 4, "shared").end],
        ["completed", 316, 316],
      );
      break;
    case "JW10":
      assert.deepEqual(
        [run(2, 4).delivered, run(2, 4).tpBytes, run(2, 4).epBytes, run(2, 4).ppBytes],
        [3, 1536, 1024, 128],
      );
      break;
    case "JW11":
      assert.deepEqual([run(2, 1).peak, run(2, 2).peak], [1632, 1632]);
      assert.deepEqual([run(2, 4).end, run(2, 4, "shared").end, run(2, 4).peak], [316, 313, 1744]);
      break;
    case "JW12":
      assert.equal(result.candidates.length, 120);
      assert.deepEqual(
        tripleColumns.map((column) => run(8, 8, column).end),
        [32128, 17904, 17880],
      );
      assert.deepEqual([run(8, 8).peak, run(8, 8).delivered], [38704, 64]);
      assert.deepEqual(
        decideCutWindow(result, { column: "pipeline", strategy: "fastest", peakLimit: null })
          .frontier,
        [coordinate(8, 2), coordinate(8, 4), coordinate(8, 8)],
      );
      break;
    case "JW01-single":
      assert.equal(result.source.window, 2);
      assert.deepEqual(result.baseline, coordinate(1, 1));
      assert.deepEqual(
        tripleColumns.map((column) => run(1, 1, column).end),
        [68, 68, 65],
      );
      assert.equal(run(1, 1).peak, 896);
      break;
    case "JW01-wide":
      assert.equal(result.source.window, 8);
      assert.deepEqual(result.baseline, coordinate(1, 4));
      assert.equal(result.candidates.length, 12);
      break;
    case "JW03-fit":
      assert.deepEqual(
        tripleColumns.map((column) => run(2, 4, column).status),
        ["completed", "completed", "completed"],
      );
      assert.equal(run(2, 4).end, 316);
      break;
    case "JW04-minus":
      assert.deepEqual(capacities, [
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
      ]);
      assert.deepEqual([run(1, 4).end, run(1, 4).peak], [409, 2512]);
      break;
    case "JW09-zero":
      assert.deepEqual(
        [run(2, 4).end, run(2, 4).peak, run(2, 4).delivered, run(2, 4).ppBytes],
        [0, 0, 0, 0],
      );
      break;
    case "JW10-half":
      assert.deepEqual(
        tripleColumns.map((column) => run(1, 4, column).ppBytes),
        [8, 8, 16],
      );
      assert.equal(run(2, 4).ppBytes, 0);
      break;
    case "JW10-mixed":
      assert.deepEqual(recommend(), coordinate(2, 2));
      assert.deepEqual(recommend("shared"), coordinate(2, 3));
      break;
  }
}

test("P42-09: all 330 coordinates and 990 column results match both prior entry points", () => {
  let candidates = 0;
  const totals = { completed: 0, blocked: 0, interrupted: 0 };
  for (const id of cutWindowExamples) {
    const source = cutWindowExample(id);
    const result = searchCutWindows(source);
    const counts = { completed: 0, blocked: 0, interrupted: 0 };
    assert.deepEqual(result.source, source, id);
    assert.deepEqual(
      result.baseline,
      coordinate(source.cut, Math.min(source.window, source.rows.length)),
      id,
    );
    const cuts = source.layers - 1;
    assert.equal(result.candidates.length, cuts * source.rows.length, id);
    assert.equal(result.capacities.length, source.rows.length, id);

    // Walk the older entry points in descending window and cut order while
    // checking every position in the joint search's canonical window-major array.
    for (let window = source.rows.length; window >= 1; window--) {
      const old = searchCuts({ ...source, window });
      assert.deepEqual(result.capacities[window - 1], old.capacity, id);
      for (let cut = cuts; cut >= 1; cut--) {
        const cell = result.candidates[(window - 1) * cuts + cut - 1];
        const { window: actualWindow, ...candidate } = cell;
        const label = [id, cut, window].join(" ");
        assert.equal(actualWindow, window, label);
        assert.deepEqual(candidate, old.candidates[cut - 1], label);
        const manual = compareTriple({ ...source, cut, window });
        const expectedDeliveries = source.rows.reduce((sum, row) => sum + row.output, 0);
        for (const [index, run] of manual.runs.entries()) {
          const summary = candidate.runs[index];
          const key = [label, run.column].join(" ");
          const peak = Math.max(0, ...run.cards.map((card) => card.peak));
          assert.deepEqual(
            summary,
            {
              cut,
              column: run.column,
              status: run.status,
              end: run.end,
              delivered: run.deliveries.length,
              expectedDeliveries,
              peak,
              peakCards: run.cards
                .filter((card) => card.peak === peak && peak > 0)
                .map((card) => card.rank),
              busy: run.busy,
              bubble:
                run.end === null
                  ? [null, null]
                  : run.busy.map((busy) => (run.end as number) - busy),
              queued: run.queued,
              tpBytes: run.tpBytes,
              epBytes: run.epBytes,
              ppBytes: run.ppBytes,
              blockers: run.blockers,
              firstDelivery: run.deliveries[0]?.step ?? null,
              lastDelivery: run.deliveries.at(-1)?.step ?? null,
            },
            key,
          );
          assert.ok(
            run.cards.every((card) => card.peak === card.released),
            key,
          );
          if (run.status === "completed") {
            assert.equal(summary.delivered, expectedDeliveries, key);
            assert.equal(summary.ppBytes, 32 * expectedDeliveries, key);
          }
          counts[run.status]++;
          totals[run.status]++;
          if (cut === 2 && window === 4 && id === "JW07" && run.column === "pipeline") {
            const packet = cutEvidence(run).handoffs.find((handoff) => handoff.row === "D")
              ?.packets[0];
            assert.ok(packet, key);
            assert.deepEqual([packet.ready, packet.start], [248, 344], key);
          }
        }
      }
    }
    assert.deepEqual(Object.values(counts), expectedCounts[id], id);
    candidates += result.candidates.length;
    assertAnchors(id, result);
    for (const column of tripleColumns) assertDecision(result, column);
  }
  assert.equal(candidates, 330);
  assert.deepEqual(totals, { completed: 675, blocked: 156, interrupted: 159 });
});
