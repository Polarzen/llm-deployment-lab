import assert from "node:assert/strict";
import { test } from "node:test";
import { compareBalance } from "../src/expert-balance.ts";
import { balanceExample, setBalanceAvailable } from "../src/expert-balance-examples.ts";
import { planReplication } from "../src/expert-replication.ts";
import { captureExpert } from "../src/expert-source.ts";

test("LB04 one-byte destination decision and no room for the remaining copies", () => {
  for (const all of [false, true]) {
    const { source, nodes } = balanceExample("LB04");
    const original = source.source;
    for (const [rank, member] of original.settings.members.entries()) {
      if (all || rank === 1) setBalanceAvailable(nodes, member, 4_000_065_535);
    }
    source.source = captureExpert(nodes, original.settings);
    const actual = planReplication(source);
    if (all) {
      assert.equal(actual.copies.length, 0);
      assert.equal(actual.unused, 4);
      assert(actual.reasons.includes("resident-capacity"));
    } else assert.deepEqual([actual.decisions[0].expert, actual.decisions[0].rank], [0, 2]);
  }
});

test("LB06 exact one-byte boundaries separate residency, permanent rejection and FIFO", () => {
  const cases = [
    [6_400_065_535, null],
    [6_400_065_536, 576],
    [6_400_614_399, 576],
    [6_400_614_400, 864],
    [6_401_163_263, 864],
    [6_401_163_264, 576],
  ] as const;
  for (const [available, expected] of cases) {
    const { nodes, source } = balanceExample("LB02");
    setBalanceAvailable(nodes, source.source.settings.members[1], available);
    source.source = captureExpert(nodes, source.source.settings);
    const result = compareBalance(source);
    const local = result.runs[1].result;
    // A/B only take 576? With only two rows on R0, the common, compute,
    // and merge stages remain 4+12+2, so 576 still applies.
    assert.equal(local.end, expected, String(available));
    if (available === 6_400_065_535) {
      assert.match(local.plan.blockers[0], /1 B resident shortage/);
      assert.equal(result.automatic.copies.length, 1);
    }
    if (available === 6_400_065_536 || available === 6_400_614_399)
      assert.deepEqual(
        local.rows.slice(2).map((r) => [r.status, r.end]),
        [
          ["rejected", 0],
          ["rejected", 0],
        ],
      );
    if (available === 6_400_614_400 || available === 6_401_163_263) {
      assert.equal(local.rows[3].start, 576);
      assert.equal(local.rows[3].end, 864);
    }
    if (available === 6_401_163_264) assert.equal(local.ranks[1].peak, available);
  }
});
