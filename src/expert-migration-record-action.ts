import { clusterFields } from "./cluster-source.ts";
import type {
  MigrationAction,
  MigrationPhase,
  MigrationTransfer,
} from "./expert-migration-types.ts";
import { migrationProgress } from "./expert-migration-wire.ts";
import { same } from "./expert-rebalance-record-metrics.ts";
import type { ExpertCopy } from "./expert-replication.ts";

export function encodeCopies(copies: readonly ExpertCopy[], cards: number) {
  return copies.map(({ expert, rank }) => expert * cards + rank).sort((a, b) => a - b);
}

export function readDecimal(raw: unknown, max: bigint, field: string) {
  if (
    typeof raw !== "string" ||
    raw.length > String(max).length ||
    !/^(0|[1-9][0-9]*)$/.test(raw) ||
    BigInt(raw) > max
  )
    throw Error(`migration: invalid ${field}`);
  return raw;
}

type TransferEvidence = [
  expert: number,
  rank: number,
  from: number,
  lane: string,
  start: string,
  end: string,
  bandwidth: number,
  latency: number,
  bytes: string,
  packet: number,
  packets: string,
];

function freezeTransfer(item: MigrationTransfer): TransferEvidence {
  const { expert, rank, from, lane, start, end, bandwidth, latency, bytes, packet, packets } = item;
  return [
    expert,
    rank,
    from,
    lane,
    String(start),
    String(end),
    bandwidth,
    latency,
    String(bytes),
    packet,
    String(packets),
  ];
}

type DirectionEvidence = [
  lane: string,
  sent: string,
  complete: string,
  partial: string,
  finished: number,
];

function directionLedger(phase: MigrationPhase): DirectionEvidence[] {
  const totals = new Map<
    string,
    { sent: bigint; complete: bigint; partial: bigint; finished: number }
  >();
  for (const transfer of phase.transfers) {
    const { end, lane, packet } = transfer;
    const total = totals.get(lane) ?? { sent: 0n, complete: 0n, partial: 0n, finished: 0 };
    totals.set(lane, total);
    const progress = migrationProgress(transfer, phase.elapsed);
    total.sent += progress.sent;
    total.complete += progress.completedPackets;
    if (phase.elapsed >= end) total.finished++;
    else total.partial += progress.sent % BigInt(packet);
  }
  let sent = 0n;
  let complete = 0n;
  const evidence: DirectionEvidence[] = [];
  for (const [lane, totalsForLane] of totals) {
    sent += totalsForLane.sent;
    complete += totalsForLane.complete;
    evidence.push([
      lane,
      String(totalsForLane.sent),
      String(totalsForLane.complete),
      String(totalsForLane.partial),
      totalsForLane.finished,
    ]);
  }
  same(
    [sent.toString(), complete.toString()],
    [String(phase.sent), String(phase.completedPackets)],
    "migration direction conservation",
  );
  return evidence;
}

function freezePhase(phase: MigrationPhase, cards: number) {
  return {
    transfers: phase.transfers.map(freezeTransfer),
    wire: String(phase.wire),
    elapsed: String(phase.elapsed),
    sent: String(phase.sent),
    packets: String(phase.completedPackets),
    interrupted: phase.interrupted,
    missing: encodeCopies(phase.missing, cards),
    directions: directionLedger(phase),
  };
}

export function freezeAction(action: MigrationAction) {
  return {
    status: action.status,
    memory: action.memory.map(
      ({ rank, available, before, after, planned, actual }) =>
        [
          rank,
          String(available),
          String(before),
          String(after),
          String(planned),
          String(actual),
        ] as const,
    ),
    planned: String(action.planned),
    downtime: String(action.downtime),
    forward: freezePhase(action.forward, action.memory.length),
    recovery: freezePhase(action.recovery, action.memory.length),
  };
}

export type ActionEvidence = ReturnType<typeof freezeAction>;

export function readAction(raw: unknown, action: MigrationAction) {
  // This checks bounded physical facts against the current table and validated batch decision.
  // It uses only per-copy directional plans and never runs service or enumerates packets.
  const expected = freezeAction(action);
  const item = clusterFields(raw, Object.keys(expected), "migration action");
  same(item.status, expected.status, "migration outcome");
  same(item.memory, expected.memory, "migration memory reservations or peak");
  same(item.planned, expected.planned, "migration planned downtime");
  same(item.downtime, expected.downtime, "migration downtime");
  for (const name of ["forward", "recovery"] as const) {
    const phase = expected[name];
    const stored = clusterFields(item[name], Object.keys(phase), `migration ${name} phase`);
    for (const key of [
      "transfers",
      "wire",
      "elapsed",
      "sent",
      "packets",
      "interrupted",
      "missing",
      "directions",
    ] as const) {
      same(stored[key], phase[key], `migration ${name}.${key}`);
    }
  }
  return expected;
}
