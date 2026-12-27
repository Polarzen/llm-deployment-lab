import assert from "node:assert/strict";
import { test } from "node:test";
import { compareBalance, type ExpertShare, observeBalance } from "../src/expert-balance.ts";
import {
  compareRebalance,
  compareRebalanceAsync,
  locateRebalance,
  observeRebalance,
} from "../src/expert-rebalance.ts";
import { rebalanceExample } from "../src/expert-rebalance-examples.ts";

const counts = ({ assigned, computed, delivered }: ExpertShare) => [assigned, computed, delivered];
function totals(shares: ExpertShare[]) {
  return shares.reduce(
    ([assigned, computed, delivered], share) => [
      assigned + share.assigned,
      computed + share.computed,
      delivered + share.delivered,
    ],
    [0, 0, 0],
  );
}

test("RB08 prefix shares settle exactly at dispatch, expert completion and fault boundaries", () => {
  const batch = compareRebalance(rebalanceExample("RB08").source).runs[0].batches[1];
  for (const [step, expected] of [
    [0, [0, 0, 0]],
    [3, [0, 0, 0]],
    [4, [8, 0, 0]],
    [12, [8, 0, 0]],
    [13, [8, 0, 0]],
    [14, [8, 0, 0]],
    [15, [8, 0, 0]],
    [16, [8, 1, 0]],
  ] as const) {
    assert.deepEqual(totals(observeRebalance(batch, step).shares), expected, `step ${step}`);
  }
  const atFault = observeRebalance(batch, 16);
  assert.deepEqual(
    atFault.shares
      .filter(({ assigned }) => assigned > 0)
      .map((share) => [share.expert, share.rank, ...counts(share)]),
    [
      [2, 0, 4, 1, 0],
      [3, 0, 4, 0, 0],
    ],
  );
  assert.deepEqual(atFault.shares, batch.run.shares);
  assert.deepEqual(totals(observeRebalance(batch, 13).shares), [8, 0, 0]);
});

test("RB08 partial batch preserves a prior round's delivered contributions after failure", () => {
  const batch = compareRebalance(rebalanceExample("RB08-partial").source).runs[0].batches[1];
  assert.equal(batch.valid, false);
  assert.deepEqual(totals(observeRebalance(batch, 895).shares), [256, 256, 0]);
  assert.deepEqual(totals(observeRebalance(batch, 896).shares), [256, 256, 256]);
  const end = batch.run.result.end;
  assert.equal(end, 1000);
  assert.deepEqual(observeRebalance(batch, end).shares, batch.run.shares);
});

test("RB01 prefix shares preserve the fixed table and commit only at the final barrier", () => {
  const { source } = rebalanceExample("RB01");
  const batch = compareRebalance(source).runs[0].batches[0];
  const first = observeRebalance(batch, 4);
  assert.deepEqual(
    first.shares
      .filter(({ assigned }) => assigned > 0)
      .map((share) => [share.expert, share.rank, share.primary, ...counts(share)]),
    [
      [0, 0, true, 2, 0, 0],
      [0, 1, false, 2, 0, 0],
      [1, 0, true, 2, 0, 0],
      [1, 1, false, 2, 0, 0],
    ],
  );
  assert.deepEqual(totals(observeRebalance(batch, 895).shares), [256, 256, 0]);
  assert.deepEqual(totals(observeRebalance(batch, 896).shares), [256, 256, 256]);
  const legacy = observeBalance(compareBalance(batch.source), "manual-balanced", 4);
  const { shares: _, ...trace } = first;
  assert.deepEqual(trace, legacy);
  assert.equal(Object.hasOwn(legacy, "shares"), false);
});

test("RB12 long-step replay retains computed and committed counts while a packet is in flight", () => {
  const batch = compareRebalance(rebalanceExample("RB12").source).runs[0].batches[0];
  const end = batch.run.result.end;
  assert.equal(end, 12_885_364_736);
  assert.deepEqual(totals(observeRebalance(batch, 4096).shares), [0, 0, 0]);
  const middle = observeRebalance(batch, 2 ** 32);
  assert.equal(middle.step, 2 ** 32);
  assert.equal(middle.phase, "combine");
  assert.deepEqual(totals(middle.shares), [21856, 21856, 16384]);
  const last = observeRebalance(batch, end - 9);
  const packet = last.messages.find(({ phase }) => phase === "combine");
  assert(packet);
  assert.equal(packet.bytes - packet.sent, 1);
  assert.deepEqual(totals(last.shares), [65536, 65536, 7 * 8192]);
  assert.deepEqual(observeRebalance(batch, end).shares, batch.run.shares);
});

test("RB09 peak layer uses assigned work, with exact ratios and earliest ties", async () => {
  const { source } = rebalanceExample("RB09");
  const batch = compareRebalance(source).runs[0].batches[0];
  assert.deepEqual(batch.run.peakImbalance, { step: 8, layer: 1, work: [18, 12] });
  assert.equal(Object.hasOwn(compareBalance(batch.source).runs[2], "peakImbalance"), false);

  const [template] = source.templates;
  template.overrides = template.requests.flatMap(({ id, choices }) =>
    [2, 3].map((layer) => ({
      request: id,
      token: 1,
      layer,
      choices: choices.map(({ weight }, i) => ({ expert: 4 + i, weight })),
    })),
  );
  const changed = compareRebalance(source).runs[0].batches[0];
  assert.deepEqual(changed.run.peakImbalance, {
    step: locateRebalance(changed, "A", 1, 2, "dispatch"),
    layer: 2,
    work: [0, 48],
  });
  const asynchronous = await compareRebalanceAsync(source, () => false);
  assert.deepEqual(asynchronous?.runs[0].batches[0].run.peakImbalance, changed.run.peakImbalance);
});
