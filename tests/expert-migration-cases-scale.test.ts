import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { compareMigration, compareMigrationAsync } from "../src/expert-migration.ts";
import { migrationExample } from "../src/expert-migration-examples.ts";
import type { MigrationTransfer } from "../src/expert-migration-types.ts";
import {
  migrationAction,
  migrationPacket,
  migrationProgress,
} from "../src/expert-migration-wire.ts";
import { locateRebalance, observeRebalance } from "../src/expert-rebalance.ts";

test("WM02 compressed queries match explicit latency and bandwidth at every small step", () => {
  for (const [packet, bandwidth, latency, packets, duration] of [
    [4, 3, 2, [4, 4, 2], 11],
    [16, 3, 2, [10], 6],
    [5, 3, 2, [5, 5], 8],
    [1, 1, 0, Array<number>(10).fill(1), 10],
    [3, 2, 1, [3, 3, 3, 1], 11],
  ] as const) {
    const start = 7;
    const transfer: MigrationTransfer = {
      expert: 0,
      rank: 1,
      from: 0,
      lane: "small",
      start: BigInt(start),
      end: BigInt(start + duration),
      options: [],
      bandwidth,
      latency,
      packet,
      packets: BigInt(packets.length),
      bytes: 10n,
    };
    const sentOnStep = Array<number>(start + 1).fill(0);
    const completed = new Set<number>();
    for (const [index, bytes] of packets.entries()) {
      const begin = sentOnStep.length - 1;
      for (let delay = 0; delay < latency; delay++) sentOnStep.push(0);
      for (let unsent = bytes; unsent > 0; unsent -= bandwidth)
        sentOnStep.push(Math.min(bandwidth, unsent));
      const end = sentOnStep.length - 1;
      completed.add(end);
      assert.deepEqual(migrationPacket(transfer, BigInt(index + 1)), {
        start: BigInt(begin),
        end: BigInt(end),
        bytes: BigInt(bytes),
      });
    }
    assert.equal(sentOnStep.length - 1, start + duration);
    assert.throws(() => migrationPacket(transfer, 0n), /range/);
    assert.throws(() => migrationPacket(transfer, transfer.packets + 1n), /range/);
    let sent = 0n;
    let completedPackets = 0n;
    for (const [step, bytes] of sentOnStep.entries()) {
      sent += BigInt(bytes);
      if (completed.has(step)) completedPackets++;
      assert.deepEqual(migrationProgress(transfer, BigInt(step)), { sent, completedPackets });
    }
  }
});

test("WM05 equal completion times prefer local, main and lower-rank holders", () => {
  const { source } = migrationExample("WM12-grid");
  const settings = source.flow.base.source.settings;
  for (const link of settings.links) {
    link.bandwidth = 1_048_576;
    link.latency = 0;
  }
  for (const [expert, rank, extra, winner] of [
    [0, 7, [1, 2, 3, 4, 5, 6], 6],
    [1, 3, [0, 4], 1],
    [2, 7, [0, 1], 0],
  ] as const) {
    const holders = extra.map((rank) => ({ expert, rank }));
    if (expert === 2) {
      const unavailable = settings.links.find(({ from, to }) => from === "N1" && to === "N3");
      assert(unavailable);
      unavailable.enabled = false;
    }
    const boundary = {
      index: 1,
      reason: "approved" as const,
      added: [{ expert, rank }],
      removed: [],
      saving: 1,
    };
    const [transfer] = migrationAction(source, "build-first", { ...boundary, removed: [] }, holders)
      .forward.transfers;
    assert.equal(transfer.from, winner);
    assert.equal(transfer.options.length, holders.length + 1);
    const times = transfer.options.filter(({ enabled }) => enabled).map(({ end }) => end);
    assert.equal(new Set(times).size, 1);
  }
});

test("WM12 locates independent packet coordinates in a six-migration run with 9.6 billion packets", () => {
  const { source } = migrationExample("WM12");
  const { runs } = compareMigration(source);
  assert.deepEqual(
    runs.map(({ total }) => total),
    [12621824n, 15768704n, 624015768764n, 624015768764n],
  );
  for (const { batches, service, downtime } of runs.slice(2)) {
    assert.equal(service, 15_768_704n);
    assert.equal(downtime, 624_000_000_060n);
    assert.deepEqual(
      batches.map(({ service }) => service),
      [1_053_248n, ...Array<bigint>(7).fill(2_102_208n)],
    );
    const phases = batches.filter(({ action }) => action.status === "committed");
    assert.deepEqual(
      phases.map(({ index }) => index),
      [2, 3, 4, 5, 6, 7],
    );
    for (const { action } of phases) {
      assert.equal(action.downtime, 104_000_000_010n);
      assert.equal(action.forward.transfers.length, 2);
      assert.equal(action.forward.completedPackets, 1_600_000_000n);
    }
    assert.equal(
      phases.reduce((count, { action }) => count + action.forward.completedPackets, 0n),
      9_600_000_000n,
    );

    const boundary = phases[0];
    const firstOffset = 2n ** 32n - (boundary.start + boundary.service);
    const first = boundary.action.forward.transfers[0];
    assert.equal(firstOffset, 4_291_811_840n);
    assert.deepEqual(migrationProgress(first, firstOffset), {
      sent: 66_027_874n,
      completedPackets: 66_027_874n,
    });

    const crossing = phases[2].action.forward.transfers[1];
    assert.equal(4_294_967_297n - 2n * 1_600_000_000n - 800_000_000n, 294_967_297n);
    const crossingPacket = migrationPacket(crossing, 294_967_297n);
    assert.deepEqual(crossingPacket, { start: 71_172_874_240n, end: 71_172_874_305n, bytes: 1n });

    const last = phases[5].action.forward.transfers[1];
    const point = migrationPacket(last, 800_000_000n);
    assert.deepEqual(point, { start: 103_999_999_935n, end: 104_000_000_000n, bytes: 1n });
    assert.equal(migrationProgress(last, point.end - 1n).sent, 799_999_999n);
    assert.equal(migrationProgress(last, point.end).sent, 800_000_000n);
  }
});

test("WM12 long service clocks and dense windows reproduce Phase 37 without weight changes", () => {
  for (const [kind, total] of [
    ["WM12-service", 51_541_458_944n],
    ["WM12-service-fast", 14_434_304n],
  ] as const) {
    const { source } = migrationExample(kind);
    for (const run of compareMigration(source).runs) {
      assert.equal(run.total, total);
      assert.equal(run.switches, 0);
      assert.equal(run.downtime, 0n);
      for (const [i, batch] of run.batches.entries())
        assert.equal(
          batch.counts.reduce((sum, value) => sum + value, 0),
          (i + 1) * 65_536,
        );
    }
  }

  const { source } = migrationExample("WM12-grid");
  const { flow } = source;
  assert.equal(flow.templates.length, 8);
  assert.equal(flow.sequence.length, 32);
  assert.equal(flow.policy.window, 8);
  assert.equal(flow.base.source.settings.members.length, 8);
  assert.equal(flow.base.source.settings.layers.length, 256);
  assert.equal(flow.base.budget, 64);
  assert.equal(flow.base.copies.length, 64);
  assert.equal(flow.templates.flatMap(({ overrides }) => overrides).length, 256);
  assert.equal(
    flow.sequence.reduce((sum, id) => {
      const template = flow.templates.find(({ id: templateId }) => templateId === id);
      assert(template);
      return sum + template.requests.reduce((tokens, row) => tokens + row.outputTokens, 0);
    }, 0),
    256,
  );

  for (const run of compareMigration(source).runs) {
    assert.equal(run.batches.length, 32);
    for (const [i, batch] of run.batches.entries()) {
      assert.equal(batch.valid, true);
      assert.equal(
        batch.heat.reduce((sum, value) => sum + value, 0),
        8192,
      );
      assert.equal(batch.counts.length, 64);
      assert.equal(
        batch.counts.reduce((sum, value) => sum + value, 0),
        8192 * Math.min(i + 1, 8),
      );
      if (i >= 7) assert.deepEqual(batch.counts, Array<number>(64).fill(1024));
    }
  }
  const rows = migrationExample("WM12-rows").source.flow.templates[0];
  assert.equal(rows.requests.length, 16);
  assert.equal(rows.overrides.length, 256);
  assert.equal(
    rows.requests.reduce((sum, row) => sum + row.outputTokens, 0),
    64,
  );
});

test("WM12 cases preserve the eight service routing candidates", () => {
  const { source } = migrationExample("WM12-candidates");
  const batch = compareMigration(source).runs[0].batches[0];
  const at = locateRebalance(batch, "R1", 1, 1, "dispatch");
  assert(at !== null);
  const [first] = observeRebalance(batch, at).decisions;
  assert.equal(first.ticket.expert, 0);
  assert.equal(first.ticket.owner, 0);
  assert.deepEqual(
    first.candidates.map(({ rank, missing }) => [rank, missing]),
    Array.from({ length: 8 }, (_, rank) => [rank, []]),
  );
});

test("WM12 cancellation during service leaves no result, and the comparison can be replayed", async () => {
  const { source } = migrationExample("WM12-grid");
  const controller = new AbortController();
  let published = 0;
  const pending = compareMigrationAsync(
    source,
    () => controller.signal.aborted,
    () => {
      published++;
    },
  );
  await setImmediate();
  controller.abort();
  assert.equal(await pending, null);
  assert.equal(published, 0);

  const { source: long } = migrationExample("WM12");
  const original = structuredClone(long);
  const expected = compareMigration(long);
  const completed = await compareMigrationAsync(long, () => false);
  assert.deepEqual(completed, expected);
  assert.deepEqual(long, original);
});
