import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  compareRebalance,
  compareRebalanceAsync,
  locateRebalance,
  observeRebalance,
} from "../src/expert-rebalance.ts";
import { rebalanceExample } from "../src/expert-rebalance-examples.ts";
import type { RebalanceComparison } from "../src/expert-rebalance-types.ts";
import { readBalanceSource } from "../src/expert-replication.ts";

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

for (const [example, expectedTotal, bytes, bandwidth, compute] of [
  ["RB12", 51_541_458_944, 3_145_728, 1, 72],
  ["RB12-fast", 14_434_304, 3_145_728, 4096, 72],
  ["RB12-primary", 68_721_524_736, 4_194_304, 1, 96],
] as const) {
  test(`${example} independent long-clock packet, service, and window arithmetic`, () => {
    const { source } = rebalanceExample(example);
    const { runs } = compareRebalance(source);
    const transfer = 64 + Math.ceil(bytes / bandwidth);
    const layer = 16 + transfer + compute + transfer + 8;
    const layers = 8 * 256;
    const batchEnd = 4096 + layers * layer;
    assert.equal(4 * batchEnd, expectedTotal);
    for (const { batches, total, switches } of runs) {
      assert.equal(total, expectedTotal);
      assert.equal(switches, 0);
      for (const [offset, batch] of batches.entries()) {
        assert.equal(batch.index, offset + 1);
        assert.equal(batch.valid, true);
        assert.equal(batch.validSamples, offset + 1);
        assert.equal(sum(batch.counts), (offset + 1) * 65536);
        assert.deepEqual(batch.heat, [16384, 16384, 16384, 16384, 0, 0, 0, 0]);
        assert.deepEqual(
          batch.counts,
          batch.heat.map((n) => n * (offset + 1)),
        );
        assert.equal(batch.run.result.end, batchEnd);
        assert.equal(batch.run.result.messages, 4096);
        assert.equal(batch.run.result.remote, 4096 * bytes);
        assert.deepEqual(batch.run.result.times, {
          idle: 4096,
          common: 16 * layers,
          dispatch: transfer * layers,
          compute: compute * layers,
          combine: transfer * layers,
          merge: 8 * layers,
        });
        assert.deepEqual(batch.work, compute === 72 ? [147456, 49152] : [196608, 0]);
        if (batch.candidate) {
          assert.deepEqual(batch.candidate.copies, source.base.copies);
          assert.equal(batch.reason, "same");
          assert.equal(batch.trial, null);
        }
      }
    }

    const column = runs[2].batches;
    assert.equal(column[3].reason, "end");
    assert.equal(column[3].candidate, null);
    if (example === "RB12-fast") return;

    // Absolute time maps to a local observation without iterating over empty steps.
    const absolute = 2 ** 32;
    const offset = Math.floor(absolute / batchEnd);
    const local = absolute % batchEnd;
    const state = observeRebalance(column[offset], local);
    const elapsedLayers = Math.floor((local - 4096) / layer);
    assert.equal(state.step, local);
    assert.equal(state.round, 1 + Math.floor(elapsedLayers / 256));
    assert.equal(state.layer, 1 + (elapsedLayers % 256));
    assert.equal(state.terminals.length, 0);

    const before = observeRebalance(column[0], batchEnd - 1);
    const boundary = observeRebalance(column[0], batchEnd);
    const following = observeRebalance(column[1], 1);
    assert.equal(before.terminals.length, 0);
    assert.equal(boundary.terminals.length, 8);
    assert(following.terminals.length === 0 && following.messages.length === 0);

    const beforeMerge = observeRebalance(column[3], batchEnd - 9);
    const lastPacket = beforeMerge.messages.find(({ phase }) => phase === "combine");
    assert(lastPacket);
    assert.deepEqual(
      [lastPacket.bytes, lastPacket.sent, lastPacket.complete],
      [bytes, bytes - 1, false],
    );
    const mergedStart = observeRebalance(column[3], batchEnd - 8);
    assert.equal(mergedStart.phase, "merge");
    assert.equal(mergedStart.since, batchEnd - 8);
    assert.equal(mergedStart.messages.find(({ phase }) => phase === "combine")?.complete, true);
    assert.equal(mergedStart.terminals.length, 0);
    assert.equal(observeRebalance(column[3], batchEnd).terminals.length, 8);

    if (example === "RB12")
      assert.throws(
        () =>
          readBalanceSource({
            ...source.base,
            heat: { ...source.base.heat, counts: column[3].counts },
          }),
        /total exceeds 65536/,
      );
  });
}

test("RB12-grid reaches 32 batches and eight-template window with identical per-expert counts", async () => {
  const { source } = rebalanceExample("RB12-grid");
  assert.equal(source.templates.length, 8);
  assert.equal(source.sequence.length, 32);
  assert.equal(sum(source.templates.map(({ overrides }) => overrides.length)), 256);
  assert.equal(
    sum(
      source.sequence.map((id) =>
        sum(
          source.templates
            .find((t) => t.id === id)
            ?.requests.map(({ outputTokens }) => outputTokens) ?? [],
        ),
      ),
    ),
    256,
  );
  const input = structuredClone(source);
  const cancelled = new AbortController();
  const snapshots: RebalanceComparison[] = [];
  const interrupted = await compareRebalanceAsync(
    source,
    () => cancelled.signal.aborted,
    (prefix) => {
      snapshots.push(prefix);
      cancelled.abort();
    },
  );
  assert.equal(interrupted, null);
  assert.equal(snapshots.length, 1);
  const { runs } = compareRebalance(source);
  for (const [i, run] of runs.entries()) {
    assert.deepEqual(snapshots[0].runs[i].batches, run.batches.slice(0, 1));
    assert.equal(run.batches.length, 32);
    assert.equal(sum(run.batches.map(({ heat }) => sum(heat))), 262144);
    assert.equal(sum(run.batches.map(({ run }) => run.result.end ?? 0)), run.total);
    for (const [offset, batch] of run.batches.entries()) {
      const group = offset % 8;
      const next = (group + 1) % 8;
      assert.equal(batch.valid, true);
      assert.equal(batch.validSamples, Math.min(offset + 1, 8));
      assert.deepEqual(
        batch.heat,
        Array.from({ length: 64 }, (_, expert) => {
          const block = Math.floor(expert / 8);
          return block === group ? 4 * 252 : block === next ? 4 * 4 : 0;
        }),
      );
      if (offset >= 7) assert.deepEqual(batch.counts, Array(64).fill(1024));
    }
  }
  const last = runs[0].batches[31];
  const at = locateRebalance(last, "R8", 1, 256, "dispatch");
  assert(at !== null);
  const lastLayer = observeRebalance(last, at);
  assert.equal(lastLayer.tickets.length, 32);
  assert.deepEqual(
    lastLayer.tickets.filter(({ request }) => request === "R8").map(({ expert }) => expert),
    [56, 57, 58, 59],
  );
  assert.deepEqual(source, input);
});

test("RB12 preserves the 16-row coverage case and exposes eight reachable holders", () => {
  const { source: grid } = rebalanceExample("RB12-rows");
  assert.equal(grid.templates[0].requests.length, 16);
  assert.equal(grid.templates[0].overrides.length, 256);
  assert.equal(sum(grid.templates[0].requests.map(({ outputTokens }) => outputTokens)), 64);
  const { source } = rebalanceExample("RB12-candidates");
  const batch = compareRebalance(source).runs[0].batches[0];
  const at = locateRebalance(batch, "R1", 1, 1, "dispatch");
  assert(at !== null);
  const [pick] = observeRebalance(batch, at).decisions;
  assert.equal(pick.ticket.expert, 0);
  assert.equal(pick.ticket.owner, 0);
  assert.deepEqual(
    pick.candidates.map(({ rank, missing }) => [rank, missing]),
    Array.from({ length: 8 }, (_, rank) => [rank, []]),
  );
});

test("cooperative cancellation can stop within a batch and between batches, then replay", async () => {
  const { source: long } = rebalanceExample("RB12");
  const controller = new AbortController();
  let published = 0;
  const running = compareRebalanceAsync(
    long,
    () => controller.signal.aborted,
    () => {
      published++;
    },
  );
  await setImmediate();
  controller.abort();
  assert.equal(await running, null);
  assert.equal(published, 0);

  const { source } = rebalanceExample("RB04");
  const input = structuredClone(source);
  const snapshots: RebalanceComparison[] = [];
  const expected = compareRebalance(source);
  const completed = await compareRebalanceAsync(
    source,
    () => false,
    (prefix) => {
      snapshots.push(prefix);
    },
  );
  assert.deepEqual(completed, expected);
  assert.deepEqual(source, input);
  assert.equal(snapshots.length, source.sequence.length);
  for (const [offset, snapshot] of snapshots.entries()) {
    for (const [i, run] of snapshot.runs.entries())
      assert.deepEqual(run.batches, expected.runs[i].batches.slice(0, offset + 1));
  }
  const threshold = snapshots[1].runs[2].batches;
  assert.equal(threshold[1].reason, "approved");
  assert.equal(threshold[1].realized, null);
  assert.equal(snapshots[2].runs[2].batches[2].realized, -640);
});
