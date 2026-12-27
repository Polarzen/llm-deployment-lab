import assert from "node:assert/strict";
import { test } from "node:test";
import { type BalanceRun, compareBalance } from "../src/expert-balance.ts";
import { balanceExample } from "../src/expert-balance-examples.ts";
import { compareRebalance, locateRebalance, observeRebalance } from "../src/expert-rebalance.ts";
import { rebalanceExample } from "../src/expert-rebalance-examples.ts";
import { initialRebalance } from "../src/expert-rebalance-source.ts";
import { plannedHeat } from "../src/expert-replication.ts";

const copiesX = [
  { expert: 0, rank: 1 },
  { expert: 1, rank: 1 },
];
const copiesY = [
  { expert: 2, rank: 1 },
  { expert: 3, rank: 1 },
];
const copiesZ = [
  { expert: 4, rank: 0 },
  { expert: 5, rank: 0 },
];

function services(run: BalanceRun) {
  return (["assigned", "computed", "delivered"] as const).map((key) =>
    run.shares.reduce((sum, share) => sum + share[key], 0),
  );
}

test("RB07 one byte separates trial rejection, FIFO admission, and resident placement", () => {
  const low = compareRebalance(rebalanceExample("RB07").source).runs;
  assert.deepEqual(
    low.map(({ total }) => total),
    [4608, 4608, 4608, 4608],
  );
  assert.deepEqual(
    low.map(({ switches }) => switches),
    [0, 0, 0, 0],
  );
  for (const [column, index] of [
    [1, 1],
    [2, 0],
    [3, 1],
  ]) {
    const batch = low[column].batches[index];
    assert(batch.trial);
    assert.equal(batch.reason, "incomplete");
    assert.equal(batch.saving, null);
    assert.deepEqual(batch.run.layout.copies, copiesX);
    assert(batch.candidate);
    assert.deepEqual(batch.candidate.copies, copiesZ);
    assert.equal(batch.candidate.decisions[1].after, 548863);
    assert.deepEqual(
      batch.trial.result.rows.map(({ id, status, reason }) => [id, status, reason]),
      [
        ["A", "rejected", "alone-memory"],
        ["B", "rejected", "alone-memory"],
        ["C", "delivered", null],
        ["D", "delivered", null],
      ],
    );
    assert.deepEqual(services(batch.trial), [128, 128, 128]);
    assert.deepEqual(services(batch.run), [256, 256, 256]);
    assert.deepEqual(batch.counts, [0, 0, 0, 0, 128, 128, 0, 0]);
    assert.equal(batch.run.result.ranks[0].peak, 4_801_163_264);
    assert.equal(batch.trial.result.ranks[0].peak, 6_400_065_536);
    assert.deepEqual(batch.trial.result.ranks[0].peakRequests, []);
    assert.equal(low[column].batches[index + 1].remaining, 0);
  }

  const exact = compareRebalance(rebalanceExample("RB07-plus").source).runs;
  assert.deepEqual(
    exact.map(({ total }) => total),
    [4608, 4256, 3904, 4256],
  );
  const trial = exact[2].batches[0];
  assert(trial.trial);
  assert.equal(trial.saving, 352);
  assert.equal(trial.candidate?.decisions[1].after, 548864);
  assert.deepEqual(
    trial.trial.result.rows.map(({ id, start, end }) => [id, start, end]),
    [
      ["A", 0, 384],
      ["B", 384, 1184],
      ["C", 384, 1184],
      ["D", 384, 1184],
    ],
  );
  assert.equal(trial.trial.result.ranks[0].peak, 6_400_614_400);
  assert.deepEqual(trial.trial.result.ranks[0].peakRequests, ["A"]);
  assert.deepEqual(exact[2].batches[1].run.layout.copies, copiesZ);
  assert.deepEqual(
    observeRebalance(exact[2].batches[1], 384).active.map(({ request }) => request),
    ["B", "C", "D"],
  );

  const resident = compareRebalance(rebalanceExample("RB07-resident").source).runs[2].batches[0];
  assert.equal(resident.reason, "approved");
  assert(resident.candidate);
  assert.deepEqual(resident.candidate.copies, [copiesZ[0]]);
  assert.equal(resident.candidate.unused, 1);
  assert(resident.candidate.reasons.includes("resident-capacity"));
  assert.equal(resident.candidate.decisions[0].after, 799_999_999);
  assert.equal(resident.trial?.result.end, 992);
});

test("RB08 exact service-step fault cutoffs and window recovery", () => {
  for (const [id, stop, assigned, computed, delivered, sent, busy] of [
    ["RB08-at13", 13, 8, 0, 0, 32768, 0],
    ["RB08-at14", 14, 8, 0, 0, 32768, 1],
    ["RB08", 16, 8, 1, 0, 32768, 3],
    ["RB08-at1535", 1535, 256, 256, 0, 2_097_152, 768],
    ["RB08-at1536", 1536, 256, 256, 256, 2_097_152, 768],
  ] as const) {
    const { runs } = compareRebalance(rebalanceExample(id).source);
    for (const run of runs) {
      const batch = run.batches[1];
      assert.deepEqual(services(batch.run), [assigned, computed, delivered]);
      assert.equal(batch.run.result.end, stop);
      assert.equal(batch.run.result.sent, sent);
      assert.equal(batch.work[0], computed * 3);
      assert.equal(batch.run.result.times.compute, busy);
      assert.equal(batch.valid, delivered > 0);
      assert.deepEqual(batch.heat, delivered ? [0, 0, 128, 128, 0, 0, 0, 0] : Array(8).fill(0));
      if (delivered === 0) {
        assert.deepEqual(batch.counts, [128, 128, 0, 0, 0, 0, 0, 0]);
        assert.equal(batch.validSamples, 1);
        assert.equal(batch.streak, 0);
        assert.equal(batch.candidate, null);
        assert.equal(run.total, null);
        assert.equal(run.batches[2].run.result.end, 1536);
        assert.equal(run.batches[2].validSamples, 1);
        assert.deepEqual(run.batches[2].counts, [0, 0, 128, 128, 0, 0, 0, 0]);
        assert.equal(run.batches[3].validSamples, 2);
      }
    }
    if (delivered === 0) assert.equal(runs[1].batches[2].reason, "period");
  }
  for (const { batches } of compareRebalance(rebalanceExample("RB08-holes").source).runs) {
    assert.deepEqual(
      batches.map(({ validSamples }) => validSamples),
      [1, 1, 0, 1],
    );
    assert.deepEqual(batches[2].counts, Array(8).fill(0));
    assert.deepEqual(batches[3].counts, [0, 0, 128, 128, 0, 0, 0, 0]);
  }
});

test("RB08 interrupted packages, partial rounds, double fault, queued and future arrivals", () => {
  const { source } = rebalanceExample("RB08");
  const target = source.templates.find(({ id }) => id === "Y-fault");
  assert(target);
  for (const [step, assigned, sent] of [
    [0, 0, 0],
    [5, 8, 0],
    [8, 8, 12288],
    [45, 8, 61440],
  ]) {
    target.offline[0].step = step;
    const failed = compareRebalance(source).runs[0].batches[1];
    assert.equal(failed.run.result.end, step);
    assert.deepEqual(
      services(failed.run).filter((_, i) => i !== 1),
      [assigned, 0],
    );
    assert.equal(failed.run.result.sent, sent);
    if (step === 8) {
      const packet = observeRebalance(failed, step - 1).messages[0];
      assert.equal(packet.bytes, 32768);
      assert.equal(packet.sent, 8192);
      assert.equal(packet.complete, false);
    }
  }

  const partial = compareRebalance(rebalanceExample("RB08-partial").source).runs[2];
  const batch = partial.batches[1];
  assert.equal(batch.valid, false);
  assert.equal(batch.run.result.lastDelivery, 896);
  assert.equal(batch.run.result.end, 1000);
  assert.deepEqual(batch.heat, [128, 128, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(batch.counts, batch.heat);
  assert.equal(batch.validSamples, 1);
  assert.deepEqual(services(batch.run), [256, 256, 256]);
  assert.deepEqual(
    batch.run.result.rows.map(({ id, status, start, end, outputs }) => [
      id,
      status,
      start,
      end,
      outputs,
    ]),
    [
      ["A", "failed", 0, 896, [896]],
      ["B", "failed", 0, 896, [896]],
      ["C", "delivered", 0, 896, [896]],
      ["D", "delivered", 0, 896, [896]],
      ["E", "rejected", null, 896, []],
      ["F", "rejected", null, 1000, []],
    ],
  );
  const { events } = observeRebalance(batch, 896);
  assert.deepEqual(
    events.filter(({ type }) => type === "offline").map(({ detail }) => detail),
    ["N1/*, N1/gpu-0"],
  );
  const faultOrder = events.find(({ type }) => type === "offline")?.order ?? -1;
  assert.equal(
    events.filter(({ type, order }) => type === "token" && order < faultOrder).length,
    4,
  );
  assert.deepEqual(
    events
      .filter(({ type }) => type === "release")
      .map(({ detail }) => detail)
      .sort(),
    ["A", "B", "C", "D"],
  );
  assert.equal(partial.batches[2].run.result.end, 896);
  assert.deepEqual(
    partial.batches[2].run.result.rows.map(({ start }) => start),
    [0, 0, 0, 0],
  );
});

test("fault exactly on an ordinary final layer commits output before shutdown", () => {
  const { source } = balanceExample("LB08");
  source.source.settings.layers = [1, 2];
  source.heat = plannedHeat(source.source);
  const draft = initialRebalance(source);
  for (const step of [21, 22]) {
    draft.templates[0].offline = [{ node: "N1", gpu: null, step }];
    const batch = compareRebalance(draft).runs[0].batches[0];
    assert.equal(batch.run.result.end, step);
    assert.deepEqual(services(batch.run), [4, 4, step === 22 ? 4 : 0]);
    assert.equal(batch.valid, step === 22);
  }
});

test("an invalid batch clears the guarded streak and consumes a cooldown boundary", () => {
  const { source } = rebalanceExample("RB05");
  const x = source.templates.find(({ id }) => id === "X");
  assert(x);
  source.templates.push({
    ...structuredClone(x),
    id: "fault",
    offline: [{ node: "N1", gpu: null, step: 16 }],
  });
  source.sequence[2] = "fault";
  const run = compareRebalance(source).runs[3];
  assert.equal(run.total, null);
  assert.deepEqual(
    run.batches.map(({ reason }) => reason),
    ["streak", "approved", "invalid", "streak", "approved", "end"],
  );
  assert.deepEqual(
    run.batches.map(({ remaining }) => remaining),
    [0, 0, 2, 1, 0, 2],
  );
  assert.deepEqual(
    run.batches.map(({ streak }) => streak),
    [1, 2, 0, 1, 2, 0],
  );
  assert.deepEqual(run.batches[2].run.layout.copies, copiesY);
  assert.equal(run.batches[2].realized, null);
  assert.deepEqual(run.batches[3].run.layout.copies, copiesY);
  assert.deepEqual(run.batches[5].run.layout.copies, copiesX);
});

test("RB09 expert service work weights and inclusive integer threshold", () => {
  for (const [id, high] of [
    ["RB09", true],
    ["RB09-above", false],
  ] as const) {
    const { runs } = compareRebalance(rebalanceExample(id).source);
    const batch = runs[2].batches[0];
    const obs = observeRebalance(batch, 8);
    assert.deepEqual(
      obs.tickets.map(({ owner }) => owner),
      [0, 0, 1, 0, 0, 1, 0, 0],
    );
    assert.deepEqual(batch.work, [18 * 32, 12 * 32]);
    assert.equal(batch.high, high);
    assert.equal(batch.reason, high ? "same" : "low");
    assert.equal(batch.trial, null);
    assert.equal(batch.run.result.end, (8 + 5 + 18 + 5 + 4) * 32);
  }
  const unmatched = compareRebalance(rebalanceExample("RB06").source).runs[2].batches[0];
  assert.deepEqual(unmatched.work, [768, 0]);
  assert.equal(unmatched.high, true);
  for (const [entry, lb, oldTime] of [
    ["RB09-lb", "LB09", 1248],
    ["RB09-table", "LB09-table", 1152],
  ] as const) {
    const seed = balanceExample(lb).source;
    const { source } = rebalanceExample(entry);
    const frozen = structuredClone(source);
    const first = compareBalance(seed);
    assert.equal(first.runs[1].result.end, oldTime);
    for (const r of compareRebalance(source).runs) {
      assert.equal(r.total, 1152);
      const { peakImbalance, ...equivalent } = r.batches[0].run;
      assert(peakImbalance);
      assert.deepEqual(equivalent, first.runs[2]);
    }
    assert.deepEqual(source, frozen);
    assert.deepEqual(compareBalance(seed), first);
  }
});

test("RB10 divergent future tails preserve the four-boundary causal prefix", () => {
  const { runs: a } = compareRebalance(rebalanceExample("RB10").source);
  const { runs: b } = compareRebalance(rebalanceExample("RB10-tail").source);
  for (const [i, run] of a.entries())
    assert.deepEqual(run.batches.slice(0, 4), b[i].batches.slice(0, 4));
  assert.notDeepEqual(a[2].batches[4].counts, b[2].batches[4].counts);
  const source = rebalanceExample("RB01").source;
  const full = compareRebalance(source).runs;
  source.sequence = source.sequence.slice(0, 3);
  const partial = compareRebalance(source).runs;
  for (const [i, run] of partial.entries()) {
    assert.deepEqual(run.batches.slice(0, 2), full[i].batches.slice(0, 2));
    assert.deepEqual(run.batches[2].run, full[i].batches[2].run);
    assert.deepEqual(run.batches[2].counts, full[i].batches[2].counts);
    assert.equal(run.batches[2].reason, "end");
    assert.equal(run.batches[2].candidate, null);
    assert.deepEqual(observeRebalance(full[i].batches[2], 4), observeRebalance(run.batches[2], 4));
  }
});

test("RB10 disabled future direction fails only the column that changed tables", () => {
  const { runs } = compareRebalance(rebalanceExample("RB10-link").source);
  assert.deepEqual(
    runs.map(({ total }) => total),
    [2304, 2304, null, 2304],
  );
  const [before, failed] = runs[2].batches;
  assert.equal(before.reason, "approved");
  assert.equal(before.saving, 0);
  assert.equal(before.trial?.result.end, 1152);
  assert.deepEqual(before.trial?.result.plan.blockers, []);
  assert.deepEqual(failed.run.layout.copies, copiesY);
  assert.deepEqual(failed.run.result.plan.blockers, [
    "No reachable holder: request A, token 1, layer 1, choice 1, E0; candidates R0 missing dispatch",
  ]);
  const { members, links, requests } = failed.source.source.settings;
  assert.equal(members[0].node, "N0");
  assert.equal(members[1].node, "N1");
  assert.deepEqual(requests[0].home, { node: members[1].node, gpu: members[1].gpu });
  const link = links.find(({ from, to }) => from === members[1].node && to === members[0].node);
  assert.equal(link?.enabled, false);
  assert.equal(failed.run.result.end, null);
  assert.equal(failed.run.result.rows.length, 0);
  assert.equal(failed.validSamples, 0);
  assert.equal(failed.retained?.result.end, 1152);
  assert.equal(failed.realized, null);
  assert.equal(locateRebalance(failed, "A", 1, 1, "compute"), null);
});

test("preflight missing directions precede individual Ctx rejection", () => {
  const { source } = rebalanceExample("RB01");
  source.sequence = ["Y"];
  source.templates[1].requests[2].inputTokens = source.base.source.settings.context;
  const link = source.base.source.settings.links.find(
    ({ from, to }) => from === "N1" && to === "N0",
  );
  assert(link);
  link.enabled = false;
  const blocked = compareRebalance(source).runs[0].batches[0];
  assert.equal(blocked.run.result.end, null);
  assert.equal(blocked.run.result.rows.length, 0);
  assert.equal(blocked.run.result.ranks.length, 0);
  link.enabled = true;
  const rejected = compareRebalance(source).runs[0].batches[0];
  assert.equal(rejected.valid, false);
  assert.equal(rejected.run.result.rows[2].status, "rejected");
  assert.equal(rejected.run.result.rows[2].reason, "context");
  assert.equal(rejected.run.result.rows[2].end, 0);
  assert.deepEqual(services(rejected.run), [192, 192, 192]);
  assert.deepEqual(rejected.heat.slice(0, 4), [0, 0, 96, 96]);
  assert.deepEqual(rejected.counts, Array(8).fill(0));
});
