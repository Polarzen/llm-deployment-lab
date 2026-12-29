import assert from "node:assert/strict";
import { test } from "node:test";
import { compareMigration } from "../src/expert-migration.ts";
import { type MigrationExample, migrationExample } from "../src/expert-migration-examples.ts";
import type { MigrationComparison, MigrationRun } from "../src/expert-migration-types.ts";
import { compareRebalance, locateRebalance, observeRebalance } from "../src/expert-rebalance.ts";

const hotX = [
  { expert: 0, rank: 1 },
  { expert: 1, rank: 1 },
];
const hotY = [
  { expert: 2, rank: 1 },
  { expert: 3, rank: 1 },
];

function compare(kind: MigrationExample) {
  return compareMigration(migrationExample(kind).source);
}

function totals(comparison: MigrationComparison) {
  return comparison.runs.map((run) => run.total);
}

function commits(run: MigrationRun) {
  return run.batches
    .filter(({ action }) => action.status === "committed")
    .map(({ index }) => index);
}

test("WM01 reconciles the ideal saving, wire time, atomic commit and first changed selection", () => {
  const example = compare("WM01");
  assert.deepEqual(totals(example), [5376n, 4224n, 5760n, 5760n]);
  const [stationary, ideal] = example.runs;
  assert.equal(stationary.total - ideal.total, 1152n);
  const oldRuns = compareRebalance(example.source.flow).runs;
  for (const [run, old] of [
    [stationary, oldRuns[0]],
    [ideal, oldRuns[2]],
  ] as const)
    assert.deepEqual(
      run.batches.map(({ run }) => run),
      old.batches.map(({ run }) => run),
    );

  for (const run of example.runs.slice(2)) {
    assert.equal(stationary.total - run.total, -384n);
    assert.deepEqual(commits(run), [3]);
    const { batches } = run;
    assert.deepEqual(
      batches.map(({ service }) => service),
      [640n, 640n, 1024n, 640n, 640n, 640n],
    );
    assert.deepEqual(
      batches.map(({ start }) => start),
      [0n, 640n, 1280n, 3840n, 4480n, 5120n],
    );
    const boundary = batches[2];
    assert.equal(boundary.start + boundary.service, 2304n);
    assert.deepEqual(boundary.run.layout.copies, hotX);
    assert.deepEqual(boundary.added, hotY);
    assert.deepEqual(boundary.removed, hotX);
    assert.equal(boundary.action.downtime, 1536n);
    assert.equal(boundary.action.forward.wire, 1526n);
    assert.equal(boundary.action.forward.sent, 1_600_000_000n);
    assert.equal(boundary.action.forward.completedPackets, 382n);
    assert.equal(boundary.action.recovery.sent, 0n);
    assert.deepEqual(
      boundary.action.forward.transfers.map(
        ({ expert, from, rank, start, end, packets, bytes }) => [
          expert,
          from,
          rank,
          start,
          end,
          packets,
          bytes,
        ],
      ),
      [
        [2, 0, 1, 0n, 763n, 191n, 800_000_000n],
        [3, 0, 1, 763n, 1526n, 191n, 800_000_000n],
      ],
    );
    assert.equal(boundary.start + boundary.service + boundary.action.forward.wire, 3830n);
    assert.equal(boundary.end, 3840n);
    assert.deepEqual(batches[3].run.layout.copies, hotY);
    for (const [i, batch] of batches.slice(2, 4).entries()) {
      const at = locateRebalance(batch, "C", 1, 1, "dispatch");
      assert.notEqual(at, null);
      assert.deepEqual(
        observeRebalance(batch, at ?? 0)
          .decisions.filter(({ ticket }) => ticket.request === "C")
          .map(({ ticket: { expert, owner } }) => [expert, owner]),
        [
          [2, i],
          [3, 0],
        ],
      );
    }
  }
  assert.deepEqual(totals(compare("WM01-h5")), totals(example));
});

test("WM02 distinguishes a short tail from exact division without affecting service", () => {
  const short = compare("WM02");
  assert.deepEqual(totals(short), [7936n, 6016n, 397034n, 397034n]);
  const exact = compare("WM02-exact");
  assert.deepEqual(totals(exact), [7936n, 6016n, 397226n, 397226n]);
  for (const [example, pack, packets, oneCopy] of [
    [short, 4_194_304, 191n, 195504n],
    [exact, 4_000_000, 200n, 195600n],
  ] as const) {
    for (const run of example.runs.slice(2)) {
      assert.deepEqual(
        run.batches.map(({ service }) => service),
        [896n, 896n, 1536n, 896n, 896n, 896n],
      );
      const action = run.batches[2].action;
      assert.equal(action.downtime, oneCopy * 2n + 10n);
      assert.equal(action.forward.sent, 1_600_000_000n);
      assert.equal(action.forward.completedPackets, 2n * packets);
      for (const transfer of action.forward.transfers) {
        assert.equal(transfer.latency, 1);
        assert.equal(transfer.bandwidth, 4096);
        assert.equal(transfer.packets, packets);
        assert.equal(transfer.packet, pack);
        assert.equal(transfer.end - transfer.start, oneCopy);
      }
    }
  }
});

test("WM03 planned reservation exactly fits or is rejected by one byte", () => {
  for (const [kind, available, total, expectedStatus, actual] of [
    ["WM03", 8_000_065_536n, 5760n, "committed", 8_000_065_536n],
    ["WM03-minus", 8_000_065_535n, 5376n, "capacity", 6_400_065_536n],
  ] as const) {
    const example = compare(kind);
    const [, , build, drop] = example.runs;
    assert.equal(build.total, total);
    assert.equal(drop.total, 5760n);
    const action = build.batches[2].action;
    const memory = action.memory.find(({ rank }) => rank === 1);
    assert.equal(action.status, expectedStatus);
    assert.deepEqual(memory, {
      rank: 1,
      available,
      before: 6_400_065_536n,
      after: 6_400_065_536n,
      planned: 8_000_065_536n,
      actual,
    });
    assert.equal(drop.batches[2].action.memory[1].planned, 6_400_065_536n);
    assert.equal(drop.batches[2].run.result.ranks[1].peak, 6_401_163_264);
    if (kind === "WM03-minus") {
      assert.deepEqual(
        build.batches
          .filter(({ action }) => action.status === "capacity")
          .map(({ index }) => index),
        [3, 4, 5],
      );
      assert.equal(build.downtime, 0n);
      assert.equal(
        build.batches.reduce((sum, { action }) => sum + action.forward.sent, 0n),
        0n,
      );
    }
  }
});

test("WM04 shares a host direction across two cards and runs opposite directions concurrently", () => {
  const same = compare("WM04");
  const opposite = compare("WM04-reverse");
  const interrupted = compare("WM04-reverse-interrupt");
  assert.deepEqual(totals(same), [1472n, 1152n, 2688n, 2688n]);
  assert.deepEqual(totals(opposite), [1216n, 1120n, 1893n, 1893n]);
  for (const { batches } of same.runs.slice(2)) {
    const { forward } = batches[0].action;
    const [first, second] = forward.transfers;
    assert.deepEqual([first.expert, first.from, first.rank, first.start], [4, 2, 0, 0n]);
    assert.deepEqual([second.expert, second.from, second.rank, second.start], [6, 3, 1, 763n]);
    assert.equal(first.lane, second.lane);
    assert.equal(forward.sent, 1_600_000_000n);
    assert.equal(forward.wire, 1526n);
  }
  for (const { batches } of opposite.runs.slice(2)) {
    const { forward } = batches[0].action;
    const [first, second] = forward.transfers;
    assert.deepEqual([first.expert, first.from, first.rank, first.start], [0, 0, 2, 0n]);
    assert.deepEqual([second.expert, second.from, second.rank, second.start], [4, 2, 1, 0n]);
    assert.notEqual(first.lane, second.lane);
    assert.equal(forward.sent, 1_600_000_000n);
    assert.equal(forward.wire, 763n);
  }
  for (const { batches } of interrupted.runs.slice(2)) {
    const { action } = batches[0];
    assert.equal(action.status, "rolled-back");
    assert.equal(action.forward.sent, 2_097_152n);
    assert.equal(action.forward.completedPackets, 0n);
    assert.equal(action.recovery.sent, 0n);
    assert.equal(action.downtime, 5n);
  }
});

test("WM05 accounts for queue tails, retiring holders, and unavailable recovery directions", () => {
  const example = compare("WM05");
  assert.deepEqual(totals(example), [1344n, 1088n, 1861n, 2624n]);
  const [, , build, drop] = example.runs;
  const local = build.batches[0].action.forward.transfers[1];
  const remote = drop.batches[0].action.forward.transfers[1];
  assert.deepEqual(
    [local.expert, local.from, local.rank, local.start, local.end],
    [6, 0, 1, 0n, 763n],
  );
  assert.deepEqual(
    [remote.expert, remote.from, remote.rank, remote.start, remote.end],
    [6, 3, 1, 763n, 1526n],
  );
  assert.deepEqual(local.options.map(({ rank, queued, end }) => [rank, queued, end]).sort(), [
    [0, 0n, 763n],
    [3, 763n, 1526n],
  ]);
  const slow = compare("WM05-slow-local").runs[2].batches[0].action.forward.transfers[1];
  assert.equal(slow.from, 3);
  assert.equal(slow.options.find(({ rank }) => rank === 0)?.end, 3052n);

  for (const [kind, expected] of [
    ["WM05-missing-forward", "no-source"],
    ["WM05-missing-recovery", "no-recovery"],
  ] as const) {
    const [, , earlier, later] = compare(kind).runs;
    assert.equal(earlier.batches[0].action.status, "committed");
    const action = later.batches[0].action;
    assert.equal(action.status, expected);
    assert.equal(action.forward.sent, 0n);
    assert.equal(action.recovery.sent, 0n);
    assert.equal(action.downtime, 0n);
    assert.deepEqual(later.batches[0].run.layout.copies, later.batches[1].run.layout.copies);
  }

  for (const [kind, expected] of [
    ["WM05-zero-gain", "committed"],
    ["WM05-zero-gain-h1", "cost"],
  ] as const) {
    for (const run of compare(kind).runs.slice(2)) {
      assert.equal(run.batches[0].service, 832n);
      assert.equal(run.batches[0].saving, 0);
      assert.equal(run.batches[0].action.status, expected);
    }
  }

  for (const [kind, downtime] of [
    ["WM05-delete", 10n],
    ["WM05-delete-zero", 0n],
  ] as const) {
    for (const run of compare(kind).runs.slice(2)) {
      const [first, next] = run.batches;
      assert.equal(first.action.status, "committed");
      assert.deepEqual(first.added, []);
      assert.deepEqual(first.removed, [{ expert: 2, rank: 1 }]);
      assert.equal(first.action.forward.sent, 0n);
      assert.equal(first.action.forward.completedPackets, 0n);
      assert.equal(first.action.downtime, downtime);
      assert.equal(next.start, first.start + first.service + downtime);
      assert.deepEqual(next.run.layout.copies, hotX);
    }
  }
});

test("WM06 computes strict break-even and preserves outcome across all three switches", () => {
  for (const [kind, last, switched] of [
    ["WM06-commit9", 18557n, true],
    ["WM06", 18560n, true],
    ["WM06-commit11", 18563n, true],
    ["WM06-h4", 18560n, false],
    ["WM06-h5", 18560n, true],
  ] as const) {
    const example = compare(kind);
    assert.deepEqual(totals(example), [18560n, 13952n, last, last]);
    const [stationary, , ...execution] = example.runs;
    const commit = BigInt(example.source.commit);
    for (const run of execution) {
      assert.deepEqual(commits(run), switched ? [6, 11, 16] : []);
      for (const i of [6, 11, 16]) {
        const batch = run.batches[i - 1];
        assert.equal(batch.saving, 384);
        assert.equal(batch.action.planned, 1526n + commit);
        assert.equal(batch.action.downtime, switched ? 1526n + commit : 0n);
        assert.equal(batch.action.status, switched ? "committed" : "cost");
      }
      assert.equal(stationary.total - run.total, 18560n - last);
    }
  }
});

test("WM07 charges reactive migration, while failure does not start protected cooldown", () => {
  for (const [kind, ideal, actual, switched] of [
    ["WM07-periodic", 6656n, 8192n, [2]],
    ["WM07", 7808n, 17024n, [2, 3, 4, 5, 6, 7]],
    ["WM07-guarded", 6656n, 6656n, []],
  ] as const) {
    const example = compare(kind);
    assert.deepEqual(totals(example), [6656n, ideal, actual, actual]);
    for (const run of example.runs.slice(2)) {
      assert.deepEqual(commits(run), switched);
      if (kind === "WM07") {
        assert.equal(run.total - example.runs[0].total, 10368n);
        assert.equal(run.batches[1].saving, 384);
        assert.equal(run.batches[2].retained?.result.end, 640);
        assert.equal(run.batches[2].realized, -384);
        assert.equal(BigInt(run.batches[2].realized) - run.batches[1].action.downtime, -1920n);
      }
    }
  }

  const example = compare("WM07-retry");
  for (const { batches } of example.runs.slice(2)) {
    assert.equal(batches[3].streak, 2);
    assert.equal(batches[3].action.forward.sent, 0n);
    assert.equal(batches[3].action.status, "rolled-back");
    assert.equal(batches[4].streak, 3);
    assert.equal(batches[4].action.status, "committed");
    assert.deepEqual(
      batches.slice(5, 8).map(({ remaining }) => remaining),
      [2, 1, 0],
    );
    assert.deepEqual(
      batches.slice(5, 8).map(({ reason }) => reason),
      ["streak", "cooldown", "approved"],
    );
  }
});

test("WM08 releases partial and complete targets, restores the old table and retries", () => {
  const example = compare("WM08");
  assert.deepEqual(totals(example), [5376n, 4224n, 6912n, 8438n]);
  for (const [run, downtime, nextStart, restored] of [
    [example.runs[2], 768n, 3072n, 0n],
    [example.runs[3], 2294n, 4598n, 1_600_000_000n],
  ] as const) {
    const { batches } = run;
    const action = batches[2].action;
    assert.equal(run.service, 4608n);
    assert.equal(action.status, "rolled-back");
    assert.equal(action.forward.sent, 801_048_576n);
    assert.equal(action.forward.elapsed, 764n);
    assert.equal(action.forward.completedPackets, 191n);
    assert.equal(action.recovery.sent, restored);
    assert.equal(action.downtime, downtime);
    assert.deepEqual(batches[3].run.layout.copies, hotX);
    assert.equal(batches[3].start, nextStart);
    assert.equal(batches[3].service, 1024n);
    assert.deepEqual(commits(run), [4]);
    assert.deepEqual(batches[4].run.layout.copies, hotY);
    assert.equal(
      batches.reduce((sum, { action }) => sum + action.forward.sent, 0n),
      2_401_048_576n,
    );
  }
  assert.equal(example.runs[3].downtime, 3830n);
  assert.equal(example.runs[3].service - example.runs[1].service, 384n);
});

test("WM09 interrupts before completion and stops the column if recovery fails", () => {
  const example = compare("WM09");
  assert.deepEqual(totals(example), [5376n, 4224n, 6912n, 3069n]);
  const failed = example.runs[3];
  assert.equal(failed.comparable, false);
  assert.equal(failed.switches, 0);
  assert.equal(failed.batches.length, 3);
  const { action } = failed.batches[2];
  assert.equal(action.status, "failed");
  assert.equal(action.forward.sent, 801_048_576n);
  assert.equal(action.recovery.sent, 1_048_576n);
  assert.equal(action.downtime, 765n);
  assert.deepEqual(
    action.recovery.transfers.map(({ expert, rank }) => ({ expert, rank })),
    hotX,
  );
  for (const [kind, sent, status, completePackets] of [
    ["WM09-at0", 0n, "rolled-back", 0n],
    ["WM09-at763", 800_000_000n, "rolled-back", 191n],
    ["WM09-at1525", 1_599_014_912n, "rolled-back", 381n],
    ["WM09-at1526", 1_600_000_000n, "committed", 382n],
    ["WM09-recovery-end", 801_048_576n, "rolled-back", 191n],
  ] as const) {
    const example = compare(kind);
    for (const run of example.runs.slice(2)) {
      const { action } = run.batches[2];
      assert.equal(action.status, status);
      assert.equal(action.forward.sent, sent);
      assert.equal(action.forward.completedPackets, completePackets);
      if (status === "rolled-back") assert.deepEqual(run.batches[3].run.layout.copies, hotX);
    }
    if (kind === "WM09-recovery-end")
      assert.deepEqual(totals(example), [5376n, 4224n, 6912n, 8438n]);
  }
});

test("WM10 isolates the decision from future batches and transmission scripts", () => {
  const ordinary = compare("WM10");
  const tail = compare("WM10-tail");
  const futureFault = compareMigration({ ...tail.source, faults: [{ boundary: 5, forward: "0" }] });
  const prefix = (result: MigrationComparison) =>
    result.runs.map(({ batches }) => batches.slice(0, 4));
  assert.deepEqual(prefix(tail), prefix(ordinary));
  assert.deepEqual(prefix(futureFault), prefix(tail));
  assert.equal(ordinary.runs[2].batches[3].action.status, "committed");
  assert.equal(ordinary.runs[2].batches[3].realized, null);
  assert.equal(ordinary.runs[2].batches[4].realized, -384);
  assert.equal(tail.runs[2].batches[4].realized, 0);

  const firstThree = compareMigration({
    ...ordinary.source,
    flow: { ...ordinary.source.flow, sequence: ["X", "X", "Y"] },
    driver: "threshold",
  });
  const full = compare("WM01");
  for (const [i, run] of firstThree.runs.entries()) {
    assert.deepEqual(run.batches.slice(0, 2), full.runs[i].batches.slice(0, 2));
    assert.equal(run.batches[2].reason, "end");
    assert.equal(run.batches[2].candidate, null);
    assert.equal(run.batches[2].action.downtime, 0n);
  }
  assert.equal(full.runs[2].batches[2].action.status, "committed");
});

test("WM10 service faults keep their activation bytes and zero heat separate from migration", () => {
  const result = compare("WM10-fault");
  for (const run of result.runs) {
    assert.equal(run.comparable, false);
    const batch = run.batches[1];
    assert.equal(batch.valid, false);
    assert.equal(batch.reason, run.column === "static" ? "static" : "invalid");
    assert.equal(batch.run.result.sent, 32_768);
    assert.deepEqual(
      (["assigned", "computed", "delivered"] as const).map((field) =>
        batch.run.shares.reduce((sum, part) => sum + part[field], 0),
      ),
      [8, 1, 0],
    );
    assert.deepEqual(batch.counts.slice(0, 4), [128, 128, 0, 0]);
    assert.equal(
      batch.heat.reduce((sum, value) => sum + value, 0),
      0,
    );
    assert.equal(batch.action.forward.sent, 0n);
    assert.equal(batch.action.downtime, 0n);
  }

  const link = compare("WM10-link");
  assert.equal(link.runs[0].comparable, true);
  for (const run of link.runs.slice(2)) {
    assert.equal(run.batches[0].saving, 0);
    assert.equal(run.batches[0].action.status, "committed");
    assert.equal(run.batches[0].action.forward.sent, 1_600_000_000n);
    assert.equal(run.batches[1].valid, false);
    assert.equal(run.comparable, false);
  }
  for (const run of compare("WM10-link-h1").runs.slice(2)) {
    assert.equal(run.batches[0].action.status, "cost");
    assert.equal(run.comparable, true);
  }
});

test("WM10 stable, empty-budget and single-batch layouts never cause a transaction", () => {
  for (const kind of ["WM10-single", "WM10-primary", "WM10-same"] as const) {
    for (const run of compare(kind).runs) {
      assert.equal(run.switches, 0);
      assert.equal(run.total, run.service);
      const last = run.batches.at(-1);
      assert.equal(last?.reason, "end");
      assert.equal(last?.candidate, null);
      for (const { action, remaining } of run.batches) {
        assert.equal(action.status, "held");
        assert.deepEqual(action.forward.transfers, []);
        assert.deepEqual(action.recovery.transfers, []);
        assert.equal(remaining, 0);
      }
    }
  }
});

test("WM11 slow network charges weights again while leaving frozen fast totals intact", () => {
  const slower = compare("WM11-slow");
  assert.deepEqual(totals(slower), [5376n, 4224n, 7286n, 7286n]);
  const original = compare("WM11");
  assert.deepEqual(totals(original), [5376n, 4224n, 5760n, 5760n]);
  for (const run of slower.runs.slice(2)) {
    const { action } = run.batches[2];
    assert.equal(action.forward.wire, 3052n);
    assert.equal(action.downtime, 3062n);
    assert.equal(action.forward.sent, 1_600_000_000n);
  }
});
