import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareMigration,
  compareMigrationAsync,
  replayMigrationColumn,
} from "../src/expert-migration.ts";
import { migrationExample } from "../src/expert-migration-examples.ts";
import {
  initialMigration,
  loadMigrationFlow,
  readMigrationSource,
} from "../src/expert-migration-source.ts";
import type { MigrationComparison } from "../src/expert-migration-types.ts";
import { compareRebalance } from "../src/expert-rebalance.ts";
import { rebalanceExample } from "../src/expert-rebalance-examples.ts";

test("P38-02/03 copied flow, bounded exact parameters and ordered interruptions", () => {
  const input = rebalanceExample("RB01").source;
  const source = initialMigration(input);
  input.sequence.pop();
  input.base.copies.length = 0;
  assert.equal(source.flow.sequence.length, 6);
  assert.equal(source.flow.base.copies.length, 2);
  const max = String(64n * 65n * 800000000n);
  const limits = {
    ...source,
    packet: 1,
    commit: 0,
    rollback: 4096,
    horizon: 32,
    faults: [
      { boundary: 5, forward: max, recovery: "0" },
      { boundary: 1, forward: "0" },
    ],
  };
  assert.deepEqual(readMigrationSource(limits).faults, limits.faults.toReversed());
  for (const invalid of [
    { unknown: 1 },
    { driver: "static" },
    { rule: "expert-migration-v2" },
    { packet: 0 },
    { packet: 4194305 },
    { packet: 2.5 },
    { commit: -1 },
    { commit: 4097 },
    { rollback: 4097 },
    { horizon: -1 },
    { horizon: 33 },
    { horizon: "1" },
    { faults: [{ boundary: 0, forward: "0" }] },
    { faults: [{ boundary: 6, forward: "0" }] },
    { faults: [limits.faults[0], limits.faults[0]] },
    { faults: [{ boundary: 3, recovery: "0" }] },
    { faults: [{ boundary: 3, forward: "0", x: 1 }] },
  ])
    assert.throws(() => readMigrationSource({ ...source, ...invalid }), /migration/);
  for (const step of [
    1,
    undefined,
    null,
    "",
    "-0",
    "-1",
    "01",
    " 1",
    "1.0",
    "1e1",
    "+1",
    String(BigInt(max) + 1n),
  ]) {
    for (const key of ["forward", "recovery"])
      assert.throws(
        () =>
          readMigrationSource({ ...source, faults: [{ boundary: 1, forward: "1", [key]: step }] }),
        /migration.faults/,
      );
  }
});

test("P38-23 loading traffic is atomic and preserves local network, horizon and interruption boundaries", () => {
  const current = migrationExample("WM08").source;
  current.driver = "guarded";
  current.horizon = 5;
  const baseline = structuredClone(current);
  const incoming = initialMigration(rebalanceExample("RB04").source);
  const loaded = loadMigrationFlow(current, incoming);
  assert.deepEqual(loaded, {
    ...current,
    flow: { ...current.flow, templates: incoming.flow.templates, sequence: incoming.flow.sequence },
  });
  incoming.flow.sequence.length = 3;
  assert.throws(() => loadMigrationFlow(current, incoming), /boundary/);
  assert.deepEqual(current, baseline);
});

test("P38-04 ideal preserves the chosen RB driver including streak, trial, timing, table and retained replay", () => {
  const input = migrationExample("WM07").source;
  const rb = compareRebalance(input.flow);
  for (const driver of ["periodic", "threshold", "guarded"] as const) {
    const [fixed, ideal] = compareMigration({
      ...input,
      driver,
      faults: [{ boundary: 2, forward: "0" }],
      horizon: 1,
    }).runs;
    for (const [run, policy] of [
      [fixed, "static"],
      [ideal, driver],
    ] as const) {
      const control = rb.runs.find((r) => r.column === policy);
      assert(control);
      assert.equal(run.total, BigInt(control.total ?? -1));
      for (const [index, batch] of run.batches.entries()) {
        const { action, start, service, end, ...evidence } = batch;
        assert.equal(action.downtime, 0n);
        assert.equal(start + service, end);
        assert.deepEqual(evidence, control.batches[index]);
      }
    }
  }
});

test("P38-05/21 replay prefix preserves the real boundary; cancellation cannot leak subsequent facts", async () => {
  const source = migrationExample("WM01").source;
  let cancelled = false;
  const snapshots: MigrationComparison[] = [];
  const result = await compareMigrationAsync(
    source,
    () => cancelled,
    (prefix) => {
      snapshots.push(prefix);
      if (snapshots.length === 3) cancelled = true;
    },
  );
  assert.equal(result, null);
  assert.deepEqual(
    snapshots.map((p) => p.runs[2].batches.length),
    [1, 2, 3],
  );
  assert.equal(snapshots[2].runs[2].batches[2].action.status, "committed");
  const full = compareMigration(source);
  for (const [i, run] of snapshots[2].runs.entries())
    assert.deepEqual(run.batches, full.runs[i].batches.slice(0, 3));
  const shortened = structuredClone(source);
  shortened.flow.sequence.length = 3;
  const terminal = compareMigration(shortened).runs[2].batches[2];
  assert.equal(terminal.reason, "end");
  assert.equal(terminal.candidate, null);
  assert.equal(terminal.action.downtime, 0n);
  assert.deepEqual(await compareMigrationAsync(source, () => false), full);
});

test("P38-04 isolated columns reconstruct reference routes and discard progress callback edits", async () => {
  const { source } = migrationExample("WM08");
  const baseline = compareMigration(source);
  for (const run of baseline.runs.toReversed()) {
    assert.deepEqual(replayMigrationColumn(source, run.column, 6), run);
    assert.deepEqual(replayMigrationColumn(source, run.column, 3).batches, run.batches.slice(0, 3));
  }
  assert.throws(() => replayMigrationColumn(source, "ideal", 7), RangeError);
  const completed = await compareMigrationAsync(
    source,
    () => false,
    (progress) => {
      progress.source.commit = 100;
      progress.source.faults.length = 0;
      for (const run of progress.runs) {
        const last = run.batches.at(-1);
        assert(last);
        last.counts.fill(0);
        last.run.layout.copies.length = 0;
        if (last.candidate) last.candidate.copies.length = 0;
      }
    },
  );
  assert.deepEqual(completed, baseline);
});
