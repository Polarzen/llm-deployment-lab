import assert from "node:assert/strict";
import { test } from "node:test";
import type { MigrationSource } from "../src/expert-migration-types.ts";
import {
  migrationAction,
  migrationPacket,
  migrationProgress,
} from "../src/expert-migration-wire.ts";
import { rebalanceExample } from "../src/expert-rebalance-examples.ts";
import type { RebalanceBatch } from "../src/expert-rebalance-types.ts";
import type { ExpertCopy } from "../src/expert-replication.ts";

function fixture(id: "RB01" | "RB09-lb" | "RB12-grid" = "RB09-lb"): MigrationSource {
  const { source: flow } = rebalanceExample(id);
  const { model, settings } = flow.base.source;
  if (id !== "RB12-grid") {
    model.definition.parameters = 100;
    model.definition.moe = {
      expertLayers: 1,
      routedExperts: 8,
      activeExperts: 2,
      parametersPerExpert: 5,
    };
  }
  for (const link of settings.links) {
    link.bandwidth = 3;
    link.latency = 2;
  }
  return {
    rule: "expert-migration-v1",
    flow,
    driver: "threshold",
    packet: 4,
    commit: 10,
    rollback: 4,
    horizon: 0,
    faults: [],
  };
}

function approval(
  added: ExpertCopy[],
  removed: ExpertCopy[] = [],
  saving = 21,
): Pick<RebalanceBatch, "index" | "reason" | "added" | "removed" | "saving"> {
  return { index: 1, reason: "approved", added, removed, saving };
}

test("migration packets use half-open intervals, a short tail, and no empty tail", () => {
  const source = fixture("RB01");
  const batch = approval([
    { expert: 0, rank: 1 },
    { expert: 1, rank: 1 },
  ]);
  const [first, second] = migrationAction(source, "build-first", batch, []).forward.transfers;

  assert.equal(first.packets, 3n);
  assert.deepEqual(
    [1n, 2n, 3n].map((i) => migrationPacket(first, i)),
    [
      { start: 0n, end: 4n, bytes: 4n },
      { start: 4n, end: 8n, bytes: 4n },
      { start: 8n, end: 11n, bytes: 2n },
    ],
  );
  assert.deepEqual(migrationPacket(second, 3n), { start: 19n, end: 22n, bytes: 2n });
  assert.throws(() => migrationPacket(first, 0n), RangeError);
  assert.throws(() => migrationPacket(first, 4n), RangeError);

  for (const [packet, count, wire, last] of [
    [5, 2n, 8n, { start: 4n, end: 8n, bytes: 5n }],
    [16, 1n, 6n, { start: 0n, end: 6n, bytes: 10n }],
  ] as const) {
    source.packet = packet;
    const { forward } = migrationAction(source, "build-first", batch, []);
    assert.equal(forward.wire, 2n * wire);
    assert.equal(forward.transfers[0].packets, count);
    assert.deepEqual(migrationPacket(forward.transfers[0], count), last);
  }
});

test("closed-form prefixes match every observation step on opposite and queued directions", () => {
  const source = fixture();
  source.commit = 0;
  source.rollback = 0;
  const reverse = source.flow.base.source.settings.links.find(
    (link) => link.from === "N1" && link.to === "N0",
  );
  assert.ok(reverse);
  reverse.bandwidth = 2;
  reverse.latency = 1;
  const added = [
    { expert: 4, rank: 0 },
    { expert: 1, rank: 3 },
    { expert: 0, rank: 2 },
  ];
  const batch = approval(added);
  const normal = migrationAction(source, "drop-first", batch, []);
  assert.deepEqual(
    normal.forward.transfers.map(({ expert, start, end }) => [expert, start, end]),
    [
      [0, 0n, 11n],
      [1, 11n, 22n],
      [4, 0n, 8n],
    ],
  );
  const directions = normal.forward.transfers.map(({ lane }) => lane);
  assert.equal(directions[0], directions[1]);
  assert.notEqual(directions[0], directions[2]);
  assert.equal(normal.downtime, 22n);
  assert.deepEqual(
    normal,
    migrationAction(source, "drop-first", approval([...added].reverse()), []),
  );

  const timelines = [
    // Bytes sent in each interval leading to the observation step.
    [0, 0, 3, 1, 0, 0, 3, 1, 0, 0, 2],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 1, 0, 0, 3, 1, 0, 0, 2],
    [0, 2, 2, 0, 2, 2, 0, 2],
  ];
  const packetEnds = [
    [4, 8, 11],
    [15, 19, 22],
    [3, 6, 8],
  ];
  for (let step = 0; step <= 24; step++) {
    let sent = 0n;
    let completedPackets = 0n;
    for (const [i, transfer] of normal.forward.transfers.entries()) {
      const want = {
        sent: BigInt(timelines[i].slice(0, step).reduce((sum, bytes) => sum + bytes, 0)),
        completedPackets: BigInt(packetEnds[i].filter((end) => end <= step).length),
      };
      assert.deepEqual(migrationProgress(transfer, BigInt(step)), want);
      sent += want.sent;
      completedPackets += want.completedPackets;
    }
    source.faults = [{ boundary: 1, forward: String(step), recovery: "0" }];
    const action = migrationAction(source, "drop-first", batch, []);
    assert.equal(action.status, step < 22 ? "rolled-back" : "committed");
    assert.equal(action.downtime, BigInt(Math.min(step, 22)));
    assert.equal(action.forward.sent, sent);
    assert.equal(action.forward.completedPackets, completedPackets);
    assert.equal(action.recovery.elapsed, 0n);
  }
});

test("FIFO finish time and locality, primary and rank ties choose the prescribed sources", () => {
  const source = fixture();
  const retiring = [{ expert: 6, rank: 0 }];
  const additions = [
    { expert: 6, rank: 1 },
    { expert: 4, rank: 0 },
  ];
  const batch = approval(additions, retiring);
  const build = migrationAction(source, "build-first", batch, retiring);
  const drop = migrationAction(source, "drop-first", batch, retiring);
  assert.deepEqual(
    build.forward.transfers.map(({ from, start, end }) => [from, start, end]),
    [
      [2, 0n, 11n],
      [0, 0n, 11n],
    ],
  );
  assert.deepEqual(
    build.forward.transfers[1].options.map(({ rank, queued, end }) => [rank, queued, end]),
    [
      [0, 0n, 11n],
      [3, 11n, 22n],
    ],
  );
  assert.deepEqual(
    drop.forward.transfers.map(({ from, start, end }) => [from, start, end]),
    [
      [2, 0n, 11n],
      [3, 11n, 22n],
    ],
  );

  const local = source.flow.base.source.settings.links.find(
    (link) => link.from === "N0" && link.to === "N0" && link.fromGpu === "gpu-0",
  );
  assert.ok(local);
  const lastOnly = approval([additions[0]]);
  const tiedLocal = migrationAction(source, "build-first", lastOnly, retiring).forward.transfers[0];
  assert.deepEqual(
    tiedLocal.options.map(({ rank, local, primary, end }) => [rank, local, primary, end]),
    [
      [0, true, false, 11n],
      [3, false, true, 11n],
    ],
  );
  assert.equal(tiedLocal.from, 0);

  local.bandwidth = 1;
  local.latency = 6;
  assert.equal(
    migrationAction(source, "build-first", batch, retiring).forward.transfers[1].from,
    3,
  );

  const sameLane = [{ expert: 6, rank: 2 }];
  const primaryTie = migrationAction(source, "build-first", lastOnly, sameLane).forward
    .transfers[0];
  assert.deepEqual(
    primaryTie.options.map(({ rank, end }) => [rank, end]),
    [
      [2, 11n],
      [3, 11n],
    ],
  );
  assert.equal(primaryTie.from, 3);

  const copies = [
    { expert: 0, rank: 3 },
    { expert: 0, rank: 2 },
  ];
  local.enabled = false;
  const rankTie = migrationAction(
    source,
    "build-first",
    approval([{ expert: 0, rank: 1 }]),
    copies,
  );
  assert.equal(rankTie.forward.transfers[0].from, 2);
  assert.deepEqual(
    rankTie,
    migrationAction(
      source,
      "build-first",
      approval([{ expert: 0, rank: 1 }]),
      [...copies].reverse(),
    ),
  );
});

test("disabled directions reject required phases, with one-way transfers accepted when sufficient", () => {
  const source = fixture();
  const links = source.flow.base.source.settings.links;
  const toN0 = links.find((link) => link.from === "N1" && link.to === "N0");
  const toN1 = links.find((link) => link.from === "N0" && link.to === "N1");
  assert.ok(toN0 && toN1);
  const added = [{ expert: 4, rank: 0 }];
  const onN0 = [{ expert: 4, rank: 1 }];
  toN0.enabled = false;
  const move = approval(added, onN0);
  assert.equal(migrationAction(source, "build-first", move, onN0).status, "committed");
  const absent = migrationAction(source, "drop-first", move, onN0);
  assert.equal(absent.status, "no-source");
  assert.deepEqual(absent.forward.missing, [
    {
      ...added[0],
      options: [
        {
          rank: 2,
          lane: '["N1",null,"N0",null]',
          local: false,
          primary: true,
          enabled: false,
          queued: 0n,
          end: null,
        },
      ],
    },
  ]);
  assert.equal(absent.downtime, 0n);
  assert.equal(absent.forward.sent, 0n);

  toN0.enabled = true;
  toN1.enabled = false;
  const onN1 = [{ expert: 0, rank: 2 }];
  source.faults = [{ boundary: 1, forward: "0" }];
  const blocked = migrationAction(source, "drop-first", approval(added, onN1), onN1);
  assert.equal(blocked.status, "no-recovery");
  assert.equal(blocked.forward.wire, 11n);
  assert.equal(blocked.forward.elapsed, 0n);
  assert.equal(blocked.forward.interrupted, false);
  assert.equal(blocked.downtime, 0n);
  assert.deepEqual(
    blocked.recovery.missing.map(({ expert, rank }) => ({ expert, rank })),
    onN1,
  );
  assert.ok(blocked.memory.every(({ actual, before }) => actual === before));

  source.faults = [];
  assert.equal(migrationAction(source, "drop-first", approval(added), []).status, "committed");
});

test("capacity and strict economics prevent attempts while preserving the plan", () => {
  const source = fixture("RB01");
  const old = [{ expert: 0, rank: 1 }];
  const batch = approval([{ expert: 1, rank: 1 }], old);
  const gpu = source.flow.base.source.nodes[1].pools.find(({ kind }) => kind === "gpu");
  assert.ok(gpu);
  gpu.capacity = 65724;
  gpu.reserved = 8;
  const fit = migrationAction(source, "build-first", batch, old);
  assert.equal(fit.status, "committed");
  assert.deepEqual(fit.memory[1], {
    rank: 1,
    available: 65716n,
    before: 65706n,
    after: 65706n,
    planned: 65716n,
    actual: 65716n,
  });
  gpu.capacity -= 1;
  const shortage = migrationAction(source, "build-first", batch, old);
  assert.equal(shortage.status, "capacity");
  assert.equal(shortage.forward.wire, 11n);
  assert.equal(shortage.forward.elapsed, 0n);
  assert.equal(shortage.forward.sent, 0n);
  assert.equal(shortage.memory[1].actual, 65706n);
  assert.equal(shortage.downtime, 0n);
  assert.equal(migrationAction(source, "drop-first", batch, old).memory[1].actual, 65706n);

  source.horizon = 1;
  const exact = migrationAction(source, "drop-first", batch, old);
  assert.equal(exact.status, "cost");
  assert.equal(exact.planned, 21n);
  assert.equal(exact.forward.elapsed, 0n);
  assert.equal(exact.downtime, 0n);
  source.horizon = 2;
  assert.equal(migrationAction(source, "drop-first", batch, old).status, "committed");
  for (const saving of [0, -1]) {
    const rejected = migrationAction(source, "drop-first", { ...batch, saving }, old);
    assert.equal(rejected.status, "cost");
  }
  assert.equal(migrationAction(source, "ideal", batch, old).status, "ideal");
  assert.equal(migrationAction(source, "static", batch, old).status, "held");
  const terminal = migrationAction(source, "build-first", { ...batch, reason: "end" }, old);
  assert.equal(terminal.status, "held");
  assert.equal(terminal.forward.transfers.length, 0);
  assert.equal(terminal.memory[1].planned, 65706n);
});

test("zero-step fault reserves before rollback and an exact recovery endpoint completes", () => {
  const source = fixture("RB01");
  const old = [{ expert: 0, rank: 1 }];
  const batch = approval([{ expert: 1, rank: 1 }], old);
  source.faults = [{ boundary: 1, forward: "0", recovery: "11" }];
  const build = migrationAction(source, "build-first", batch, old);
  const recovered = migrationAction(source, "drop-first", batch, old);
  assert.equal(build.status, "rolled-back");
  assert.equal(build.downtime, 4n);
  assert.equal(build.forward.sent, 0n);
  assert.equal(build.forward.interrupted, true);
  assert.equal(build.memory[1].actual, 65716n);
  assert.equal(recovered.status, "rolled-back");
  assert.equal(recovered.downtime, 15n);
  assert.equal(recovered.forward.elapsed, 0n);
  assert.equal(recovered.recovery.elapsed, 11n);
  assert.equal(recovered.recovery.sent, 10n);
  assert.equal(recovered.recovery.completedPackets, 3n);
  assert.equal(recovered.recovery.interrupted, false);

  source.faults = [{ boundary: 1, forward: "3", recovery: "3" }];
  const failed = migrationAction(source, "drop-first", batch, old);
  assert.equal(failed.status, "failed");
  assert.equal(failed.downtime, 6n);
  assert.equal(failed.forward.sent, 3n);
  assert.equal(failed.recovery.sent, 3n);
  assert.equal(failed.recovery.interrupted, true);
  source.faults[0].forward = "11";
  const complete = migrationAction(source, "drop-first", batch, old);
  assert.equal(complete.status, "committed");
  assert.equal(complete.forward.interrupted, false);
  assert.equal(complete.recovery.elapsed, 0n);

  for (const link of source.flow.base.source.settings.links) link.enabled = false;
  source.faults = [{ boundary: 1, forward: "0", recovery: "0" }];
  for (const commit of [10, 0]) {
    source.commit = commit;
    const deletion = migrationAction(source, "drop-first", approval([], old), old);
    assert.equal(deletion.status, "committed");
    assert.equal(deletion.downtime, BigInt(commit));
    assert.equal(deletion.forward.transfers.length, 0);
    assert.equal(deletion.recovery.transfers.length, 0);
    assert.equal(deletion.memory[1].before - deletion.memory[1].after, 10n);
  }
});

test("packet lookups and interruption remain exact beyond the safe integer clock", () => {
  const source = fixture("RB01");
  const { model, nodes, settings } = source.flow.base.source;
  assert.ok(model.definition.moe);
  model.definition.parameters = 6_000_000_000_000_000;
  model.definition.moe.parametersPerExpert = 700_000_000_000_000;
  for (const node of nodes) {
    for (const pool of node.pools) if (pool.kind === "gpu") pool.capacity = 8_000_000_000_000_000;
  }
  for (const link of settings.links) {
    link.bandwidth = 1;
    link.latency = 64;
  }
  source.packet = 1;
  const packets = 1_400_000_000_000_000n;
  const wire = 91_000_000_000_000_000n;
  source.faults = [{ boundary: 1, forward: String(wire - 1n) }];
  const action = migrationAction(source, "build-first", approval([{ expert: 0, rank: 1 }]), []);
  assert.equal(action.status, "rolled-back");
  assert.equal(action.forward.wire, wire);
  assert.equal(action.forward.sent, packets - 1n);
  assert.equal(action.forward.completedPackets, packets - 1n);
  assert.equal(action.downtime, 91_000_000_000_000_003n);
  const [transfer] = action.forward.transfers;
  assert.equal(transfer.packets, packets);
  assert.deepEqual(migrationPacket(transfer, packets), { start: wire - 65n, end: wire, bytes: 1n });
  assert.deepEqual(migrationProgress(transfer, wire), { sent: packets, completedPackets: packets });
});

test("eight ranks plan 64 additions and 64 recoveries with seven eligible holders", () => {
  const source = fixture("RB12-grid");
  source.packet = 4_000_000;
  for (const link of source.flow.base.source.settings.links) {
    link.bandwidth = 1_000_000;
    link.latency = 0;
  }

  const removed = [
    ...Array.from({ length: 6 }, (_, i) => ({ expert: 0, rank: i + 1 })),
    ...Array.from({ length: 58 }, (_, i) => ({ expert: i + 1, rank: (i + 2) % 8 })),
  ];
  const added = [
    { expert: 0, rank: 7 },
    ...Array.from({ length: 63 }, (_, i) => ({ expert: i + 1, rank: (i + 3) % 8 })),
  ];
  const batch = approval([...added].reverse(), [...removed].reverse());

  const build = migrationAction(source, "build-first", batch, removed);
  assert.equal(build.status, "committed");
  assert.equal(build.forward.transfers.length, 64);
  const first = build.forward.transfers[0];
  assert.deepEqual(
    first.options.map(({ rank, end }) => [rank, end]),
    [
      [0, 52n],
      [1, 52n],
      [2, 52n],
      [3, 52n],
      [4, 52n],
      [5, 52n],
      [6, 52n],
    ],
  );
  assert.equal(first.from, 6);
  assert.deepEqual(migrationPacket(first, 1n), { start: 0n, end: 4n, bytes: 4_000_000n });

  source.faults = [{ boundary: 1, forward: "831", recovery: "519" }];
  const drop = migrationAction(source, "drop-first", batch, removed);
  assert.equal(drop.status, "failed");
  assert.equal(drop.downtime, 1350n);
  assert.equal(drop.forward.transfers.length, 64);
  assert.equal(drop.forward.transfers[0].from, 0);
  assert.equal(drop.forward.wire, 832n);
  assert.equal(drop.forward.sent, 3_276_200_000n);
  assert.equal(drop.forward.completedPackets, 829n);
  const last = drop.forward.transfers[63];
  assert.deepEqual([last.expert, last.start, last.end], [63, 780n, 832n]);
  assert.deepEqual(migrationPacket(last, 13n), { start: 828n, end: 832n, bytes: 3_200_000n });
  assert.equal(drop.recovery.transfers.length, 64);
  assert.equal(drop.recovery.wire, 520n);
  assert.equal(drop.recovery.sent, 3_276_600_000n);
  assert.equal(drop.recovery.completedPackets, 831n);
});
