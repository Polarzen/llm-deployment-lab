import assert from "node:assert/strict";
import { test } from "node:test";
import { compareBalance } from "../src/expert-balance.ts";
import { balanceExample } from "../src/expert-balance-examples.ts";
import { compareRebalance, locateRebalance, observeRebalance } from "../src/expert-rebalance.ts";
import { rebalanceExample } from "../src/expert-rebalance-examples.ts";
import { initialRebalance } from "../src/expert-rebalance-source.ts";
import type { RebalanceRun } from "../src/expert-rebalance-types.ts";
import { compareExpert } from "../src/expert-scheduling.ts";

const lx = [
  { expert: 0, rank: 1 },
  { expert: 1, rank: 1 },
];
const ly = [
  { expert: 2, rank: 1 },
  { expert: 3, rank: 1 },
];
const lz = [
  { expert: 4, rank: 0 },
  { expert: 5, rank: 0 },
];
const lu = [
  { expert: 6, rank: 0 },
  { expert: 7, rank: 0 },
];
const batchTimes = (run: RebalanceRun) => run.batches.map((batch) => batch.run.result.end);
const approved = (run: RebalanceRun) =>
  run.batches.filter((batch) => batch.reason === "approved").map(({ index }) => index);

test("RB01 four columns switch after observing Y, with physical choices and old batches preserved", () => {
  const { source, nodes } = rebalanceExample("RB01");
  const drafts = structuredClone(source);
  const hardware = nodes.map((node) => structuredClone(node.workspace.snapshot));
  const { runs } = compareRebalance(source);
  assert.deepEqual(
    runs.map(({ column }) => column),
    ["static", "periodic", "threshold", "guarded"],
  );
  assert.deepEqual(
    runs.map(({ total }) => total),
    [7936, 6656, 6016, 6656],
  );
  assert.deepEqual(runs.map(batchTimes), [
    [896, 896, 1536, 1536, 1536, 1536],
    [896, 896, 1536, 1536, 896, 896],
    [896, 896, 1536, 896, 896, 896],
    [896, 896, 1536, 1536, 896, 896],
  ]);
  assert.deepEqual(runs.map(approved), [[], [4], [3], [4]]);
  assert.deepEqual(
    runs.map(({ switches }) => switches),
    [0, 1, 1, 1],
  );
  assert.deepEqual(
    runs[1].batches.map(({ reason }) => reason),
    ["period", "same", "period", "approved", "period", "end"],
  );
  const [first, , old, next, , last] = runs[2].batches;
  assert.deepEqual(old.run.layout.copies, lx);
  assert.deepEqual(old.candidate?.copies, ly);
  assert.deepEqual(old.added, ly);
  assert.deepEqual(old.removed, lx);
  assert.equal(old.trial?.result.end, 896);
  assert.equal(old.saving, 640);
  assert.equal(old.realized, null);
  assert.deepEqual(next.run.layout.copies, ly);
  assert.equal(next.retained?.result.end, 1536);
  assert.equal(next.realized, 640);
  assert.equal(last.candidate, null);
  assert.equal(last.trial, null);
  assert.deepEqual([runs[2].addedBytes, runs[2].removedBytes], ["1600000000", "1600000000"]);
  assert.equal((runs[0].total ?? 0) - (runs[2].total ?? 0) - 1919, 1);
  assert.equal(first.run.result.sent, 2_097_152);
  assert.equal(old.run.result.sent, 2_097_152);
  assert.deepEqual(first.work, [384, 384]);
  assert.deepEqual(old.work, [768, 0]);
  for (const [batch, ranks] of [
    [old, [0, 0]],
    [next, [1, 0]],
  ] as const) {
    const at = locateRebalance(batch, "C", 1, 1, "dispatch");
    assert.equal(at, 4);
    const observation = observeRebalance(batch, at);
    assert.deepEqual(
      observation.tickets.filter((row) => row.request === "C").map(({ owner }) => owner),
      ranks,
    );
    assert.deepEqual(
      observation.decisions
        .filter((row) => row.ticket.request === "C")
        .map(({ candidates }) => candidates.map(({ rank }) => rank)),
      batch === old
        ? [[0], [0]]
        : [
            [0, 1],
            [0, 1],
          ],
    );
  }
  assert.deepEqual(source, drafts);
  assert.deepEqual(
    nodes.map((node) => node.workspace.snapshot),
    hardware,
  );
});

test("RB02 window width, unequal samples, full position coverage and deterministic ties", () => {
  const { source } = rebalanceExample("RB02");
  const normal = compareRebalance(source).runs;
  assert.deepEqual(
    normal.map(({ total }) => total),
    [7936, 6656, 6656, 6656],
  );
  assert.deepEqual(
    normal[2].batches.map(({ reason }) => reason),
    ["low", "low", "same", "approved", "low", "end"],
  );
  assert.deepEqual(
    normal[2].batches.map(({ counts }) => counts.slice(0, 4)),
    [
      [128, 128, 0, 0],
      [256, 256, 0, 0],
      [256, 256, 128, 128],
      [128, 128, 256, 256],
      [0, 0, 384, 384],
      [0, 0, 384, 384],
    ],
  );
  const prior = normal[2].batches[2].counts;
  const next = normal[2].batches[3].counts;
  assert.equal(next.reduce((d, q, e) => d + Math.abs(q - prior[e]), 0) / (2 * 768), 1 / 3);
  for (const window of [1, 2, 3, 8]) {
    source.policy.window = window;
    for (const run of compareRebalance(source).runs) {
      for (const [index, batch] of run.batches.entries()) {
        const prefix = source.sequence.slice(Math.max(0, index + 1 - window), index + 1);
        const x = prefix.filter((id) => id === "X").length * 128;
        const y = prefix.filter((id) => id === "Y").length * 128;
        assert.deepEqual(batch.counts, [x, x, y, y, 0, 0, 0, 0]);
        assert.equal(batch.validSamples, prefix.length);
      }
    }
  }
  const unequal = compareRebalance(rebalanceExample("RB02-short").source).runs[0].batches[1];
  const total = unequal.counts.reduce((sum, n) => sum + n, 0);
  assert.equal(total, 320);
  assert.deepEqual(
    unequal.counts.slice(0, 4).map((q) => q / total),
    [0.1, 0.1, 0.4, 0.4],
  );
  const variant = rebalanceExample("RB02-override").source;
  assert.deepEqual(
    compareRebalance(variant).runs[0].batches[1].counts.slice(0, 4),
    [33, 32, 127, 128],
  );
  for (const { choices } of variant.templates[1].overrides) {
    choices[0].weight = 1000;
    choices[1].weight = 9000;
  }
  assert.deepEqual(
    compareRebalance(variant).runs[0].batches[1].counts.slice(0, 4),
    [33, 32, 127, 128],
  );
  const tie = rebalanceExample("RB02-tie").source;
  for (const sequence of [
    ["Y", "X", "Y", "Y"],
    ["X", "Y", "Y", "Y"],
  ]) {
    tie.sequence = sequence;
    const batch = compareRebalance(tie).runs[1].batches[1];
    assert.deepEqual(batch.counts.slice(0, 4), [128, 128, 128, 128]);
    assert.deepEqual(batch.candidate?.copies, lx);
    assert.equal(batch.reason, "same");
    assert.equal(batch.trial, null);
  }
});

test("RB03 independent batch table and break-even across twenty actual batches", () => {
  const { runs } = compareRebalance(rebalanceExample("RB03").source);
  const edges = [[], [6, 12, 16], [6, 11, 16], [7, 12, 17]];
  const bad = [
    [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
    [6, 11, 12, 16],
    [6, 11, 16],
    [6, 7, 11, 12, 16, 17],
  ];
  assert.deepEqual(runs.map(approved), edges);
  assert.deepEqual(
    runs.map(({ total }) => total),
    [27520, 20480, 19840, 21760],
  );
  for (const [index, run] of runs.entries()) {
    assert.deepEqual(
      batchTimes(run),
      Array.from({ length: 20 }, (_, offset) => (bad[index].includes(offset + 1) ? 1536 : 896)),
    );
    assert.equal(run.total, 20 * 896 + 640 * bad[index].length);
    assert.deepEqual(
      [run.addedBytes, run.removedBytes],
      Array(2).fill(index === 0 ? "0" : "4800000000"),
    );
  }
  assert.deepEqual(
    [7, 12, 17].map((batch) => runs[2].batches[batch - 1].run.layout.copies),
    [ly, lz, lu],
  );
  const saved = 27520 - (runs[2].total ?? 0);
  assert.equal(saved - 2560 * runs[2].switches, 0);
  assert.equal(saved - 2559 * runs[2].switches, 3);
});

test("RB04 same-batch savings can become six next-batch losses", () => {
  const { runs } = compareRebalance(rebalanceExample("RB04").source);
  assert.deepEqual(
    runs.map(({ total, switches, addedBytes }) => [total, switches, addedBytes]),
    [
      [9728, 0, "0"],
      [9728, 1, "1600000000"],
      [11648, 6, "9600000000"],
      [9728, 0, "0"],
    ],
  );
  assert.deepEqual(runs.map(approved), [[], [2], [2, 3, 4, 5, 6, 7], []]);
  for (const batch of runs[2].batches.slice(1, 7)) assert.equal(batch.saving, 640);
  for (const batch of runs[2].batches.slice(2, 8)) {
    assert.equal(batch.run.result.end, 1536);
    assert.equal(batch.retained?.result.end, 896);
    assert.equal(batch.realized, -640);
  }
  assert.equal(runs[2].batches[7].reason, "end");
  assert.equal(runs[2].batches[7].candidate, null);
  assert.deepEqual(
    runs[3].batches.map(({ streak }) => streak),
    [0, 1, 0, 1, 0, 1, 0, 1],
  );
});

test("RB05 guarded streak and cooldown, exact gains and thresholds", () => {
  const guarded = compareRebalance(rebalanceExample("RB05").source).runs[3];
  assert.equal(guarded.total, 8576);
  assert.deepEqual(approved(guarded), [2, 5]);
  assert.deepEqual(batchTimes(guarded), [1536, 1536, 1536, 1536, 1536, 896]);
  assert.deepEqual(
    guarded.batches.map(({ reason }) => reason),
    ["streak", "approved", "streak", "cooldown", "approved", "end"],
  );
  assert.deepEqual(
    guarded.batches.map(({ streak }) => streak),
    [1, 2, 1, 2, 3, 0],
  );
  assert(guarded.batches[2].remaining > 0);
  assert(guarded.batches[3].remaining > 0);
  assert.equal(guarded.batches[4].remaining, 0);
  const { source } = rebalanceExample("RB05-edge");
  source.policy.period = 1;
  const at = compareRebalance(source).runs;
  assert.deepEqual(
    at[1].batches.map(({ reason }) => reason),
    ["approved", "same", "end"],
  );
  assert.equal(at[1].batches[1].trial, null);
  assert.equal(at[3].batches[0].high, true);
  assert.equal(at[3].batches[0].reason, "approved");
  assert.equal(at[3].batches[0].saving, 640);
  source.policy.minGain = 4167;
  let first = compareRebalance(source).runs[3].batches;
  assert.deepEqual(
    first.map(({ reason }) => reason),
    ["gain", "gain", "end"],
  );
  assert.deepEqual(
    first.map(({ remaining }) => remaining),
    [0, 0, 0],
  );
  source.policy.threshold = 20001;
  first = compareRebalance(source).runs[3].batches;
  assert.equal(first[0].high, false);
  assert.equal(first[0].reason, "low");
});

test("RB06 worse and break-even trials are valid but fail the guarded gate", () => {
  const slow = compareRebalance(rebalanceExample("RB06").source).runs;
  assert.deepEqual(
    slow.map(({ total }) => total),
    [4608, 4992, 5184, 4608],
  );
  assert.deepEqual(slow.map(approved), [[], [2], [1], []]);
  const gate = slow[3].batches[1];
  assert.equal(gate.reason, "gain");
  assert.equal(gate.run.result.end, (8 + 24 + 4) * 32);
  assert.equal(gate.trial?.result.end, (8 + 9 + 12 + 9 + 4) * 32);
  assert.equal(gate.trial?.result.remote, 2 * 32768 * 32);
  assert.equal(gate.saving, -192);
  const fast = compareRebalance(rebalanceExample("RB06-fast").source).runs[3];
  assert.equal(fast.total, 4096);
  assert.deepEqual(approved(fast), [2]);
  assert.equal(fast.batches[1].saving, 256);
  const zero = compareRebalance(rebalanceExample("RB06-zero").source).runs[3];
  assert.equal(zero.batches[1].saving, 0);
  assert.equal(zero.batches[1].reason, "gain");
  assert.equal(zero.switches, 0);
});

test("one batch matches Phase 36's fixed table, primary-only matches Phase 35", () => {
  const { source } = balanceExample("LB02");
  const fixed = compareBalance(source).runs[2];
  const manual = initialRebalance(source);
  const auto = initialRebalance(source, "auto");
  const main = initialRebalance(source, "primary");
  main.base.budget = 0;
  assert.deepEqual(auto.base.copies, fixed.layout.copies);
  for (const input of [manual, auto]) {
    for (const run of compareRebalance(input).runs) {
      const [batch] = run.batches;
      const { peakImbalance, ...equivalent } = batch.run;
      assert(peakImbalance);
      assert.deepEqual(equivalent, fixed);
      assert.strictEqual(batch.reason, "end");
      assert.equal(batch.candidate, null);
      assert.equal(run.switches, 0);
    }
  }
  const old = compareExpert(source.source).runs[3];
  for (const run of compareRebalance(main).runs) assert.deepEqual(run.batches[0].run.result, old);
  assert.deepEqual(source.copies, lx);
});

test("per-batch work, logical/physical service, clock, layout, and rolling counts conserve", () => {
  const source = rebalanceExample("RB03").source;
  source.policy.window = 3;
  source.base.copies.reverse();
  const { runs } = compareRebalance(source);
  for (const run of runs) {
    let table = lx;
    let prior = Array<number>(8).fill(0);
    let elapsed = 0;
    for (const [offset, batch] of run.batches.entries()) {
      assert.equal(batch.index, offset + 1);
      const { result, shares, layout } = batch.run;
      assert.deepEqual(layout.copies, table);
      assert.equal(result.plan.blockers.length, 0);
      assert.equal(result.rows.length, 4);
      assert(result.rows.every(({ status }) => status === "delivered"));
      const logical = Array<number>(8).fill(0);
      const work = [0, 0];
      for (const share of shares) {
        assert.equal(share.assigned, share.computed);
        assert.equal(share.assigned, share.delivered);
        logical[share.expert] += share.delivered;
        work[share.rank] += share.computed * 3;
      }
      assert.deepEqual(batch.heat, logical);
      assert.deepEqual(batch.work, work);
      assert.equal(
        logical.reduce((total, value) => total + value, 0),
        256,
      );
      const outgoing = run.batches[offset - 3];
      assert.deepEqual(
        batch.counts,
        prior.map((q, e) => q + logical[e] - (outgoing?.heat[e] ?? 0)),
      );
      prior = batch.counts;
      assert.equal(
        result.directions.reduce((sum, dir) => sum + dir.sent, 0),
        result.sent,
      );
      assert.equal(
        result.directions.reduce((sum, dir) => sum + dir.completed, 0),
        result.messages,
      );
      assert.equal(
        Object.values(result.times).reduce((sum, t) => sum + t, 0),
        result.end,
      );
      elapsed += result.end ?? 0;
      if (batch.reason === "approved") {
        table = table
          .filter(
            (copy) => !batch.removed.some((r) => r.expert === copy.expert && r.rank === copy.rank),
          )
          .concat(batch.added)
          .sort((a, b) => a.expert - b.expert || a.rank - b.rank);
      }
    }
    assert.equal(run.total, elapsed);
  }
});
