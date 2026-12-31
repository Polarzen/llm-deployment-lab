import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  capacityInterval,
  cutDelta,
  cutEvidence,
  detailForCut,
  searchCuts,
  searchCutsAsync,
  sourceDifferences,
} from "../src/cut-search.ts";
import {
  type CutSearchExample,
  cutSearchExample,
  cutSearchExamples,
} from "../src/cut-search-examples.ts";
import {
  createCutSearchRecord,
  verifyCutSearchRecord,
  verifyCutSearchRecordAsync,
} from "../src/cut-search-record.ts";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { compareTriple, triplePreflight } from "../src/triple-scheduling.ts";
import { readTripleSource } from "../src/triple-source.ts";

// Fixed expectations transcribed from GOAL §7 (hand calculation and baseline
// single-cut cross-check at 1b06d2f). They are never derived from searchCuts.
const expectedEnds: Record<CutSearchExample, (number | null)[][]> = {
  CS01: [
    [260, 223, 223],
    [260, 192, 192],
    [260, 223, 220],
  ],
  CS02: [
    [322, 285, 285],
    [322, 254, 254],
    [322, 254, 251],
    [322, 285, 282],
  ],
  CS03: [
    [260, 260, 254],
    [260, 260, 254],
    [260, 260, 254],
  ],
  CS04: [
    [260, 223, 223],
    [null, null, null],
    [null, null, null],
  ],
  CS05: [
    [null, null, null],
    [null, null, null],
    [null, null, null],
  ],
  CS06: [
    [392, 355, 352],
    [348, 280, 277],
    [304, 245, 242],
  ],
  CS07: [
    [260, 223, 220],
    [260, 192, 189],
    [260, 223, 220],
  ],
  CS08: [
    [436, 312, 264],
    [436, 312, 233],
    [436, 312, 264],
  ],
  CS09: [
    [192, 192, 192],
    [192, 192, 192],
    [192, 192, 192],
  ],
  CS10: [
    [191, 191, 191],
    [191, 191, 191],
    [191, 191, 191],
  ],
  CS11: [
    [390, 353, 350],
    [390, 322, 319],
    [390, 353, 347],
  ],
  CS12: Array.from({ length: 15 }, (_, i) => {
    const cut = i + 1;
    const pipeline = 17904 + 1736 * Math.abs(cut - 8);
    return [32128, pipeline, cut < 8 ? pipeline : pipeline - 24];
  }),
  "CS01-only": [[136, 99, 99]],
  "CS02-current": [
    [322, 285, 285],
    [322, 254, 254],
    [322, 254, 251],
    [322, 285, 282],
  ],
  "CS04-fit": [
    [260, 223, 223],
    [260, 192, 192],
    [null, null, null],
  ],
  "CS05-off": [
    [null, null, null],
    [null, null, null],
    [null, null, null],
  ],
  "CS09-zero": [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ],
  "CS09-mixed": [
    [192, 192, 192],
    [null, null, null],
    [null, null, null],
  ],
  "CS10-half": [
    [33, 33, 33],
    [33, 33, 33],
    [33, 33, 33],
  ],
  "CS11-tail": [
    [520, 483, 477],
    [520, 452, 446],
    [520, 483, 474],
  ],
};

test("P41-03/09 twenty sources enumerate 72 cuts and 216 runs as 146/33/37", () => {
  const counts = { completed: 0, blocked: 0, interrupted: 0 };
  let candidates = 0;
  for (const id of cutSearchExamples) {
    const result = searchCuts(cutSearchExample(id));
    candidates += result.candidates.length;
    assert.deepEqual(
      result.candidates.map((candidate) => candidate.runs.map((run) => run.end)),
      expectedEnds[id],
      id,
    );
    for (const candidate of result.candidates)
      for (const run of candidate.runs) counts[run.status]++;
  }
  assert.equal(candidates, 72);
  assert.deepEqual(counts, { completed: 146, blocked: 33, interrupted: 37 });
});

test("P41-09 every candidate matches manual single-cut compareTriple exactly", () => {
  for (const id of cutSearchExamples) {
    const source = cutSearchExample(id);
    const result = searchCuts(source);
    for (const candidate of result.candidates) {
      const manual = compareTriple({ ...source, cut: candidate.cut });
      for (const [index, run] of manual.runs.entries()) {
        const summary = candidate.runs[index];
        const label = `${id} cut ${candidate.cut} ${run.column}`;
        assert.equal(summary.status, run.status, label);
        assert.equal(summary.end, run.end, label);
        assert.equal(summary.delivered, run.deliveries.length, label);
        assert.equal(summary.peak, Math.max(0, ...run.cards.map((c) => c.peak)), label);
        assert.deepEqual(summary.busy, run.busy, label);
        assert.equal(summary.queued, run.queued, label);
        assert.deepEqual(
          [summary.tpBytes, summary.epBytes, summary.ppBytes],
          [run.tpBytes, run.epBytes, run.ppBytes],
          label,
        );
        assert.deepEqual(summary.blockers, run.blockers, label);
      }
      // Detail recomputation must agree with the compact summary.
      detailForCut(result, candidate.cut);
    }
  }
});

test("P41-04 candidates differ from the frozen source only in cut", () => {
  const source = cutSearchExample("CS07");
  const result = searchCuts(source);
  assert.equal(result.baseline, 1);
  for (const candidate of result.candidates) {
    const manual = compareTriple({ ...source, cut: candidate.cut }).source;
    assert.deepEqual(sourceDifferences(result.source, manual, true), []);
    assert.equal(manual.cut, candidate.cut);
  }
  // Mutating the caller's object after the search cannot reach the result.
  source.capacities[0] = 1;
  source.rows[0].input = 99;
  assert.notEqual(result.source.capacities[0], 1);
  assert.equal(result.source.rows[0].input, 3);
  // Reverse-order rerun gives the same ordered summary.
  const again = searchCuts(cutSearchExample("CS07"));
  assert.deepEqual(
    again.candidates.map((c) => c.runs.map((r) => [r.status, r.end, r.peak])),
    result.candidates.map((c) => c.runs.map((r) => [r.status, r.end, r.peak])),
  );
});

test("P41-10/11/12/13 ranking, ties, column isolation and deltas", () => {
  const cs01 = searchCuts(cutSearchExample("CS01"));
  assert.deepEqual(
    cs01.columns.map((c) => c.optimal),
    [[1, 2, 3], [2], [2]],
  );
  const base = cs01.candidates[0].runs[1];
  const best = cs01.candidates[1].runs[1];
  assert.deepEqual(
    [base.busy, best.busy],
    [
      [62, 186],
      [124, 124],
    ],
  );
  assert.deepEqual(
    [base.bubble, best.bubble],
    [
      [161, 37],
      [68, 68],
    ],
  );
  assert.deepEqual([base.peak, best.peak], [2512, 1744]);
  const delta = cutDelta(base, best);
  assert.equal(delta.kind, "compared");
  if (delta.kind === "compared") {
    assert.equal(delta.saved, 31);
    assert.equal(delta.ratio.toFixed(2), "1.16");
  }
  const cs02 = searchCuts(cutSearchExample("CS02"));
  assert.deepEqual(cs02.columns[1].optimal, [2, 3]);
  assert.deepEqual(cs02.columns[2].optimal, [3]);
  assert.deepEqual(
    cs02.candidates.map((c) => cs02.columns[1].ranks[c.cut]),
    [3, 1, 1, 3],
  );
  const current = searchCuts(cutSearchExample("CS02-current"));
  assert.equal(current.columns[1].defaultSelected, 3);
  const slower = cutDelta(current.candidates[2].runs[2], current.candidates[1].runs[2]);
  assert.equal(slower.kind, "compared");
  if (slower.kind === "compared") assert.equal(slower.saved, -3);
  const cs03 = searchCuts(cutSearchExample("CS03"));
  for (const column of cs03.columns) {
    assert.deepEqual(column.optimal, [1, 2, 3]);
    assert.equal(column.defaultSelected, 1);
  }
  assert.equal(cs03.candidates[1].runs[1].peak, 1632);
  const cs06 = searchCuts(cutSearchExample("CS06"));
  assert.deepEqual(
    cs06.columns.map((c) => c.optimal),
    [[3], [3], [3]],
  );
  assert.deepEqual(cs06.candidates[2].runs[1].busy, [186, 106]);
  assert.equal(cs06.candidates[1].runs[1].end, 280);
  assert.equal(cs06.candidates[2].runs[1].peak, 2512);
  const cs07 = searchCuts(cutSearchExample("CS07"));
  assert.equal(cs07.candidates[1].runs[1].peak, 1632);
  assert.deepEqual(
    cs07.candidates[1].runs.map((r) => [r.tpBytes, r.epBytes, r.ppBytes]),
    cs01.candidates[1].runs.map((r) => [r.tpBytes, r.epBytes, r.ppBytes]),
  );
});

test("P41-05/06/07/08 capacity interval, witnesses and 1 B boundary", () => {
  const cs04 = searchCuts(cutSearchExample("CS04"));
  assert.deepEqual([cs04.capacity.lo, cs04.capacity.hi, cs04.capacity.feasible], [1, 1, [1]]);
  assert.deepEqual(
    cs04.candidates.map((c) => c.preflight.overCapacity.map((card) => [card.rank, card.gap])),
    [[], [[1, 1]], [[1, 769]]],
  );
  assert.equal(cs04.candidates[1].preflight.cards[1].required, 1744);
  assert.equal(cs04.candidates[1].preflight.cards[1].capacity, 1743);
  assert.deepEqual(cs04.columns[1].optimal, [1]);
  assert.equal(cutDelta(cs04.candidates[1].runs[1], cs04.candidates[0].runs[1]).kind, "recovered");
  const fit = searchCuts(cutSearchExample("CS04-fit"));
  assert.deepEqual([fit.capacity.lo, fit.capacity.hi], [1, 2]);
  assert.equal(fit.candidates[1].runs[1].end, 192);
  assert.deepEqual(
    fit.candidates[2].preflight.overCapacity.map((c) => c.gap),
    [768],
  );
  const cs05 = searchCuts(cutSearchExample("CS05"));
  assert.deepEqual([cs05.capacity.lo, cs05.capacity.hi, cs05.capacity.feasible], [3, 1, []]);
  assert.deepEqual(
    cs05.candidates.map((c) => c.preflight.overCapacity.map((card) => [card.rank, card.gap])),
    [
      [[5, 769]],
      [
        [1, 1],
        [5, 1],
      ],
      [[1, 769]],
    ],
  );
  for (const column of cs05.columns) {
    assert.deepEqual([column.completed, column.blocked, column.interrupted], [0, 3, 0]);
    assert.deepEqual(column.optimal, []);
    assert.equal(column.defaultSelected, null);
  }
  const off = searchCuts(cutSearchExample("CS05-off"));
  for (const candidate of off.candidates) {
    assert.equal(candidate.preflight.handoff, false);
    assert.equal(candidate.preflight.capacityFeasible, false);
    assert.equal(candidate.runs[0].blockers[0], "Missing handoff");
    assert.ok(candidate.runs[0].blockers.length > 1);
  }
  // Analytic interval must match direct per-batch preflight for every cut,
  // including disabled handoff, zero capacity and empty groups.
  for (const id of cutSearchExamples) {
    const source = cutSearchExample(id);
    const interval = capacityInterval(source);
    for (let cut = 1; cut < source.layers; cut++) {
      const direct = triplePreflight({ ...source, cut });
      assert.equal(direct.capacityFeasible, interval.feasible.includes(cut), `${id} cut ${cut}`);
    }
  }
  const zero = { ...cutSearchExample("CS01"), capacities: Array(8).fill(0) };
  const zeroInterval = capacityInterval(zero);
  assert.ok(zeroInterval.stageMaxLayers[0] < 0, "negative numerator floors below zero");
  assert.deepEqual(zeroInterval.feasible, []);
  assert.equal(triplePreflight(zero).cards[0].batches[0].demand, 976);
});

test("P41-14/15/16/17/18 contention, slow handoff, fault edges, feedback", () => {
  const cs08 = searchCuts(cutSearchExample("CS08"));
  assert.deepEqual(cs08.columns[1].optimal, [1, 2, 3]);
  assert.deepEqual(cs08.columns[2].optimal, [2]);
  assert.equal(cs08.candidates[1].runs[1].queued, 206);
  const detail = detailForCut(cs08, 2);
  const evidence = cutEvidence(detail.comparison.runs[1]);
  assert.ok(evidence.firstHandoff);
  assert.deepEqual(
    evidence.firstHandoff.packets.map((p) => [p.ready, p.start, p.end]),
    [
      [62, 62, 109],
      [62, 109, 156],
    ],
  );
  const cs09 = searchCuts(cutSearchExample("CS09"));
  assert.deepEqual(
    cs09.columns.map((c) => [c.completed, c.interrupted]),
    [
      [0, 3],
      [1, 2],
      [1, 2],
    ],
  );
  assert.deepEqual(cs09.columns[1].optimal, [2]);
  for (const candidate of cs09.candidates)
    for (const run of candidate.runs)
      assert.equal(run.delivered, run.status === "completed" ? 2 : 1);
  const cs10 = searchCuts(cutSearchExample("CS10"));
  for (const column of cs10.columns) assert.deepEqual(column.optimal, []);
  assert.deepEqual(
    [
      cs10.candidates[1].runs[1].tpBytes,
      cs10.candidates[1].runs[1].epBytes,
      cs10.candidates[1].runs[1].ppBytes,
    ],
    [768, 512, 64],
  );
  const zero = searchCuts(cutSearchExample("CS09-zero"));
  for (const candidate of zero.candidates)
    for (const run of candidate.runs) {
      assert.equal(run.status, "interrupted");
      assert.deepEqual(
        [run.end, run.delivered, run.peak, run.queued, run.tpBytes, run.epBytes, run.ppBytes],
        [0, 0, 0, 0, 0, 0, 0],
      );
    }
  const mixed = searchCuts(cutSearchExample("CS09-mixed"));
  for (const column of mixed.columns)
    assert.deepEqual([column.completed, column.blocked, column.interrupted], [0, 2, 1]);
  assert.deepEqual(mixed.capacity.feasible, [1]);
  const half = searchCuts(cutSearchExample("CS10-half"));
  assert.deepEqual(
    half.candidates.map((c) => c.runs.map((r) => r.ppBytes)),
    [
      [8, 8, 16],
      [0, 0, 0],
      [0, 0, 0],
    ],
  );
  const cs11 = searchCuts(cutSearchExample("CS11"));
  const cs11Detail = detailForCut(cs11, 2);
  assert.deepEqual(cs11Detail.comparison.runs[1].deliveries, [
    { row: "A", token: 1, step: 130 },
    { row: "B", token: 1, step: 192 },
    { row: "A", token: 2, step: 322 },
  ]);
  assert.equal(cs11.candidates[1].runs[1].peak, 1760);
  const tail = searchCuts(cutSearchExample("CS11-tail"));
  assert.equal(tail.candidates[1].preflight.cards[0].required, 3504);
  assert.deepEqual(tail.candidates[1].preflight.cards[0].limitingBatches, [2]);
  const tailDetail = detailForCut(tail, 2);
  assert.deepEqual(tailDetail.comparison.runs[1].deliveries.at(-1), {
    row: "C",
    token: 1,
    step: 452,
  });
});

test("P41-20 CS12 maximum search: 15 cuts, 45 completed, 64 deliveries", () => {
  const started = Date.now();
  const result = searchCuts(cutSearchExample("CS12"));
  const elapsed = Date.now() - started;
  assert.equal(result.candidates.length, 15);
  assert.deepEqual(
    result.columns.map((c) => c.completed),
    [15, 15, 15],
  );
  assert.deepEqual(result.columns[1].optimal, [8]);
  assert.deepEqual(result.columns[2].optimal, [8]);
  const best = result.candidates[7].runs[1];
  assert.equal(best.delivered, 64);
  assert.equal(best.peak, 38704);
  assert.deepEqual([best.tpBytes, best.epBytes, best.ppBytes], [98304, 65536, 2048]);
  assert.ok(elapsed < 30000, `CS12 search took ${elapsed} ms`);
  const evidence = cutEvidence(detailForCut(result, 8).comparison.runs[1]);
  assert.deepEqual(evidence.lastDelivery, { row: "H", token: 8, step: 17904 });
  assert.equal(evidence.lastEvent?.layer, 16);
});

test("P41-02 invalid sources are rejected with field paths, never masked", () => {
  const source = cutSearchExample("CS01");
  assert.throws(() => searchCuts({ ...source, cut: 4 }), /triple\.cut/);
  assert.throws(
    () => searchCuts({ ...source, rows: [source.rows[0], { ...source.rows[1], id: "A" }] }),
    /rows\[1\]\.id.*duplicate/,
  );
  assert.throws(() => readTripleSource({ ...source, capacities: [1, 2] }), /capacities/);
  const sparse = [...source.capacities];
  delete sparse[3];
  assert.throws(() => readTripleSource({ ...source, capacities: sparse }), /capacities/);
  assert.throws(
    () => readTripleSource({ ...source, extra: 1 } as never),
    /triple: invalid fields|extra/,
  );
});

test("P41-21 async search cancels at first, middle and last candidate", async () => {
  for (const cancelAt of [0, 1, 2]) {
    const control = { cancelled: false };
    const seen: number[] = [];
    const result = await searchCutsAsync(cutSearchExample("CS01"), control, (progress) => {
      seen.push(progress.done);
      if (progress.done === cancelAt) control.cancelled = true;
    });
    assert.equal(result, null, `cancel at ${cancelAt}`);
    assert.ok(seen.length > 0);
  }
  const complete = await searchCutsAsync(cutSearchExample("CS01"), { cancelled: false });
  assert.equal(complete?.candidates.length, 3);
});

test("P41-25/26/27 v21 record, downgrade bytes and first difference", () => {
  const tr11 = readFileSync("examples/phase40-reference/TR11.llmlab");
  const te11 = readFileSync("examples/phase39-reference/TE11.llmlab");
  const base = decodeExperiment(tr11.toString("utf8"));
  assert.equal(base.fileSchema, 20);
  const record = createCutSearchRecord(
    "CS01",
    "切点搜索 CS01",
    "A",
    searchCuts(cutSearchExample("CS01")),
  );
  const upgraded = encodeExperiment(
    { ...base, cutSearch: { version: 1, records: [record] } },
    false,
  );
  const parsed = JSON.parse(upgraded);
  assert.deepEqual([parsed.schemaVersion, parsed.preCutSearchSchemaVersion], [21, 20]);
  const reopened = decodeExperiment(upgraded);
  assert.equal(reopened.fileSchema, 21);
  assert.equal(verifyCutSearchRecord(reopened.cutSearch?.records[0] as never).difference, null);
  // Removing the search restores TR11 byte for byte.
  assert.deepEqual(
    Buffer.from(encodeExperiment({ ...reopened, cutSearch: undefined }, false)),
    tr11,
  );
  // Removing triple first keeps v21 with pre-version 19 and no triple fields.
  const noTriple = encodeExperiment({ ...reopened, triple: undefined }, false);
  const noTripleParsed = JSON.parse(noTriple);
  assert.deepEqual(
    [noTripleParsed.schemaVersion, noTripleParsed.preCutSearchSchemaVersion],
    [21, 19],
  );
  assert.equal("triple" in noTripleParsed, false);
  assert.equal("preTripleSchemaVersion" in noTripleParsed, false);
  const reopenedNoTriple = decodeExperiment(noTriple);
  assert.equal(
    verifyCutSearchRecord(reopenedNoTriple.cutSearch?.records[0] as never).difference,
    null,
  );
  assert.deepEqual(
    Buffer.from(encodeExperiment({ ...reopenedNoTriple, cutSearch: undefined }, false)),
    te11,
  );
  // Legal-but-wrong queued 55 is readable and located by recomputation.
  const tampered = JSON.parse(upgraded);
  tampered.cutSearch.records[0].expected[1].runs[1].queued = 55;
  const tamperedProject = decodeExperiment(JSON.stringify(tampered));
  const difference = verifyCutSearchRecord(
    tamperedProject.cutSearch?.records[0] as never,
  ).difference;
  assert.deepEqual(
    [difference?.path, difference?.stored, difference?.recomputed],
    ["expected[1].runs[1].queued", 55, 54],
  );
  // Structural negatives are rejected at read time.
  const negatives: ((draft: Record<string, never>) => void)[] = [
    (d) => {
      (d as never as { preCutSearchSchemaVersion: number }).preCutSearchSchemaVersion = 21;
    },
    (d) => {
      (d as never as { cutSearch: { records: unknown[] } }).cutSearch.records = [];
    },
    (d) => {
      const p = d as never as { cutSearch: { records: { expected: unknown[] }[] } };
      p.cutSearch.records[0].expected.pop();
    },
    (d) => {
      const p = d as never as {
        cutSearch: { records: { expected: { runs: { column: string }[] }[] }[] };
      };
      p.cutSearch.records[0].expected[0].runs[0].column = "shared";
    },
    (d) => {
      const p = d as never as { cutSearch: { records: { rule: string }[] } };
      p.cutSearch.records[0].rule = "cut-search-v2";
    },
    (d) => {
      const p = d as never as {
        cutSearch: { records: { expected: { runs: { delivered: number }[] }[] }[] };
      };
      p.cutSearch.records[0].expected[0].runs[0].delivered = 99;
    },
    (d) => {
      const p = d as never as { cutSearch: { records: { scene: string }[] } };
      p.cutSearch.records[0].scene = "B";
    },
    (d) => {
      (d as never as Record<string, unknown>).surprise = 1;
    },
  ];
  for (const mutate of negatives) {
    const draft = JSON.parse(upgraded);
    mutate(draft);
    assert.throws(() => decodeExperiment(JSON.stringify(draft)));
  }
  // Two records coexist; a third is refused by the archive reader.
  const second = createCutSearchRecord(
    "CS02",
    "切点搜索 CS02",
    "A",
    searchCuts(cutSearchExample("CS02")),
  );
  const two = encodeExperiment(
    { ...base, cutSearch: { version: 1, records: [record, second] } },
    false,
  );
  assert.equal(decodeExperiment(two).cutSearch?.records.length, 2);
  assert.throws(() =>
    encodeExperiment(
      { ...base, cutSearch: { version: 1, records: [record, second, record] } },
      false,
    ),
  );
  // No search record: encoding stays at the pre-existing version.
  assert.equal(JSON.parse(encodeExperiment(base, false)).schemaVersion, 20);
  assert.equal(
    JSON.parse(encodeExperiment({ ...base, cutSearch: { version: 1, records: [] } }, false))
      .schemaVersion,
    20,
  );
});

test("P0 async cancel scheduled at final progress is honoured", async () => {
  const control = { cancelled: false };
  const result = await searchCutsAsync(cutSearchExample("CS01"), control, (progress) => {
    if (progress.done === progress.total)
      setTimeout(() => {
        control.cancelled = true;
      }, 0);
  });
  assert.equal(result, null, "cancel after last candidate must not report complete");
});

test("P0 frozen baseline, candidate isolation and interval cross-check", () => {
  const raw = cutSearchExample("CS04");
  const result = searchCuts(raw);
  raw.capacities[1] = 999999;
  raw.rows[0].input = 120;
  assert.equal(result.source.capacities[1], 1743, "raw mutation cannot reach frozen source");
  assert.equal(result.source.rows[0].input, 3);
  assert.ok(Object.isFrozen(result.source));
  assert.ok(Object.isFrozen(result.source.rows));
  assert.ok(Object.isFrozen(result.source.capacities));
  for (const candidate of result.candidates)
    assert.equal(
      candidate.preflight.capacityFeasible,
      result.capacity.feasible.includes(candidate.cut),
      `cut ${candidate.cut} interval/preflight agreement is checked in finish`,
    );
});

test("P0 evidence exposes CS08 B handoff chain and CS02 queue waits", () => {
  const cs08 = searchCuts(cutSearchExample("CS08"));
  const evidence = cutEvidence(detailForCut(cs08, 2).comparison.runs[1]);
  assert.deepEqual(
    evidence.handoffs.map((h) => h.row),
    ["A", "B"],
  );
  const b = evidence.handoffs[1];
  assert.equal(b.ready, 124);
  assert.deepEqual(
    b.packets.map((packet) => [packet.ready, packet.start, packet.end]),
    [
      [124, 156, 203],
      [124, 203, 250],
    ],
  );
  assert.ok(b.packets.every((packet) => packet.previousPacket !== null));
  assert.deepEqual(
    b.packets.map((packet) => [packet.previousPacket?.start, packet.previousPacket?.end]),
    [
      [109, 156],
      [156, 203],
    ],
  );
  const cs02 = searchCuts(cutSearchExample("CS02"));
  for (const cut of [2, 3]) {
    const waits = cutEvidence(detailForCut(cs02, cut).comparison.runs[1]).waits;
    assert.ok(waits.length > 0, `CS02 cut ${cut} exposes queue waits`);
    assert.ok(
      waits.some((wait) => wait.wait === 3),
      `CS02 cut ${cut} has a 3-step wait: ${JSON.stringify(waits)}`,
    );
  }
});

test("P0 async verify four outcomes and record immutability", async () => {
  const record = createCutSearchRecord(
    "CS01",
    "切点搜索 CS01",
    "A",
    searchCuts(cutSearchExample("CS01")),
  );
  const before = JSON.stringify(record);
  const consistent = await verifyCutSearchRecordAsync(record, { cancelled: false });
  assert.equal(consistent.outcome, "consistent");
  const tampered = JSON.parse(before);
  tampered.expected[1].runs[1].queued = 55;
  const difference = await verifyCutSearchRecordAsync(tampered, { cancelled: false });
  assert.equal(difference.outcome, "difference");
  if (difference.outcome === "difference")
    assert.deepEqual(
      [difference.difference.path, difference.difference.stored, difference.difference.recomputed],
      ["expected[1].runs[1].queued", 55, 54],
    );
  const control = { cancelled: false };
  const cancelled = await verifyCutSearchRecordAsync(record, control, (progress) => {
    if (progress.done === progress.total)
      setTimeout(() => {
        control.cancelled = true;
      }, 0);
  });
  assert.equal(cancelled.outcome, "cancelled");
  const failed = await verifyCutSearchRecordAsync({ ...record, rule: "cut-search-v2" } as never, {
    cancelled: false,
  });
  assert.equal(failed.outcome, "failed");
  if (failed.outcome === "failed") assert.match(failed.error, /rule/);
  assert.equal(JSON.stringify(record), before, "verify never mutates the stored record");
});
