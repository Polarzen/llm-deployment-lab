import { expertParameters } from "./domain.ts";
import type {
  MigrationAction,
  MigrationColumn,
  MigrationMemory,
  MigrationOption,
  MigrationPhase,
  MigrationSource,
  MigrationTransfer,
} from "./expert-migration-types.ts";
import type { RebalanceBatch } from "./expert-rebalance-types.ts";
import { type ExpertCopy, replicaWeight } from "./expert-replication.ts";
import { expertDirection } from "./expert-source.ts";
import type { ExpertSource } from "./expert-types.ts";
import { tensorPoolAvailable } from "./tensor-source.ts";
import type { TensorLink } from "./tensor-types.ts";

type Boundary = Pick<RebalanceBatch, "index" | "reason" | "added" | "removed" | "saving">;

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);

function packetDuration(bytes: bigint, timing: Pick<TensorLink, "bandwidth" | "latency">) {
  const bandwidth = BigInt(timing.bandwidth);
  return BigInt(timing.latency) + (bytes + bandwidth - 1n) / bandwidth;
}

export function migrationPacket(transfer: MigrationTransfer, packet: bigint) {
  if (packet < 1n || packet > transfer.packets)
    throw new RangeError("migration packet out of range");
  const size = BigInt(transfer.packet);
  const preceding = packet - 1n;
  const start = transfer.start + preceding * packetDuration(size, transfer);
  const bytes = min(size, transfer.bytes - preceding * size);
  return { start, end: start + packetDuration(bytes, transfer), bytes };
}

export function migrationProgress(transfer: MigrationTransfer, step: bigint) {
  if (step <= transfer.start) return { sent: 0n, completedPackets: 0n };
  if (step >= transfer.end) return { sent: transfer.bytes, completedPackets: transfer.packets };
  const size = BigInt(transfer.packet);
  const elapsed = step - transfer.start;
  // Before completion even a short tail lies within one full-size packet interval.
  const duration = packetDuration(size, transfer);
  const completedPackets = elapsed / duration;
  const precedingBytes = completedPackets * size;
  const transmitting = max(0n, (elapsed % duration) - BigInt(transfer.latency));
  const sent = min(transfer.bytes, precedingBytes + transmitting * BigInt(transfer.bandwidth));
  return { sent, completedPackets };
}

function emptyPhase(): MigrationPhase {
  return {
    transfers: [],
    wire: 0n,
    elapsed: 0n,
    sent: 0n,
    completedPackets: 0n,
    interrupted: false,
    missing: [],
  };
}

function planPhase(
  source: ExpertSource,
  targets: readonly ExpertCopy[],
  readable: readonly ExpertCopy[],
  bytes: bigint,
  packet: number,
): MigrationPhase {
  const phase = emptyPhase();
  if (targets.length === 0) return phase;

  const { manual, members, links } = source.settings;
  const directions = new Map(
    links.map((link) => [JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu]), link]),
  );
  const holders = manual.map((rank) => [rank]);
  for (const copy of readable) holders[copy.expert].push(copy.rank);
  for (const ranks of holders) ranks.sort((a, b) => a - b);
  const tails = new Map<string, bigint>();
  const size = BigInt(packet);
  const full = bytes / size;
  const tail = bytes % size;
  const packets = full + (tail === 0n ? 0n : 1n);

  for (const { expert, rank } of [...targets].sort(
    (a, b) => a.expert - b.expert || a.rank - b.rank,
  )) {
    const options: MigrationOption[] = [];
    let chosen: { option: MigrationOption; link: TensorLink; end: bigint } | undefined;
    for (const from of holders[expert]) {
      if (from === rank) continue;
      const lane = expertDirection(members[from], members[rank]);
      const local = members[from].node === members[rank].node;
      const primary = manual[expert] === from;
      const link = directions.get(lane);
      const queued = tails.get(lane) ?? 0n;
      const option: MigrationOption = {
        rank: from,
        lane,
        local,
        primary,
        enabled: link?.enabled === true,
        queued,
        end: null,
      };
      options.push(option);
      if (!link?.enabled) continue;
      const end =
        queued + full * packetDuration(size, link) + (tail ? packetDuration(tail, link) : 0n);
      option.end = end;
      // Holders already appear by ascending rank, so a complete tie keeps the first.
      const preference = 2 * Number(local) + Number(primary);
      if (
        !chosen ||
        end < chosen.end ||
        (end === chosen.end &&
          preference > 2 * Number(chosen.option.local) + Number(chosen.option.primary))
      ) {
        chosen = { option, link, end };
      }
    }
    if (!chosen) {
      phase.missing.push({ expert, rank, options });
      continue;
    }
    const { option, link, end } = chosen;
    tails.set(option.lane, end);
    phase.wire = max(phase.wire, end);
    phase.transfers.push({
      expert,
      rank,
      options,
      from: option.rank,
      lane: option.lane,
      start: option.queued,
      end,
      bandwidth: link.bandwidth,
      latency: link.latency,
      bytes,
      packet,
      packets,
    });
  }
  return phase;
}

function runPhase(phase: MigrationPhase, fault: string | undefined): void {
  if (phase.wire === 0n) return;
  const step = fault === undefined ? phase.wire : BigInt(fault);
  phase.interrupted = step >= 0n && step < phase.wire;
  phase.elapsed = phase.interrupted ? step : phase.wire;
  for (const transfer of phase.transfers) {
    const progress = migrationProgress(transfer, phase.elapsed);
    phase.sent += progress.sent;
    phase.completedPackets += progress.completedPackets;
  }
}

function memoryPlan(
  source: ExpertSource,
  column: MigrationColumn,
  current: readonly ExpertCopy[],
  added: readonly ExpertCopy[],
  removed: readonly ExpertCopy[],
  bytes: bigint,
): MigrationMemory[] {
  const {
    model: { definition },
    settings,
  } = source;
  const experts = expertParameters(definition);
  if (!experts) throw Error("migration requires a MoE model");

  const common = 2n * BigInt(experts.common);
  const buffer =
    2n * BigInt(definition.hidden) * BigInt(settings.window) * BigInt(experts.activeExperts);
  const nodes = new Map(source.nodes.map((node) => [node.node, node]));
  const before = settings.members.map(() => common + buffer);
  for (const rank of settings.manual) before[rank] += bytes;
  for (const { rank } of current) before[rank] += bytes;
  const reserved = settings.members.map(() => 0n);
  for (const { rank } of added) reserved[rank] += bytes;
  const released = settings.members.map(() => 0n);
  for (const { rank } of removed) released[rank] += bytes;

  return settings.members.map((member, rank) => {
    const node = nodes.get(member.node);
    const pool = node?.pools.find((pool) => pool.kind === "gpu" && pool.id === member.gpu);
    if (!node || !pool) throw Error(`Rank ${rank}: missing GPU facts`);
    const available = BigInt(tensorPoolAvailable(pool, node.faults));
    const after = before[rank] + reserved[rank] - released[rank];
    const planned =
      column === "build-first" ? before[rank] + reserved[rank] : max(before[rank], after);
    return { rank, available, before: before[rank], after, planned, actual: before[rank] };
  });
}

export function migrationAction(
  source: MigrationSource,
  column: MigrationColumn,
  batch: Boundary,
  current: readonly ExpertCopy[],
): MigrationAction {
  const base = source.flow.base.source;
  const bytes = replicaWeight(base);
  const approved =
    column !== "static" &&
    batch.reason === "approved" &&
    batch.added.length + batch.removed.length > 0;
  const added = approved ? batch.added : [];
  const removed = approved ? batch.removed : [];
  const action: MigrationAction = {
    status: "held",
    memory: memoryPlan(base, column, current, added, removed, bytes),
    forward: emptyPhase(),
    recovery: emptyPhase(),
    planned: 0n,
    downtime: 0n,
  };
  if (!approved) return action;

  if (column === "ideal") {
    action.status = "ideal";
    for (const card of action.memory) card.actual = card.planned;
    return action;
  }
  const dropFirst = column === "drop-first";
  const retained = current.filter(
    (copy) => !removed.some(({ expert, rank }) => copy.expert === expert && copy.rank === rank),
  );
  action.forward = planPhase(base, added, dropFirst ? retained : current, bytes, source.packet);
  if (dropFirst && added.length !== 0) {
    action.recovery = planPhase(base, removed, retained, bytes, source.packet);
  }
  action.planned = action.forward.wire + BigInt(source.commit);

  if (action.memory.some(({ available, planned }) => planned > available)) {
    action.status = "capacity";
    return action;
  }
  if (action.forward.missing.length !== 0) {
    action.status = "no-source";
    return action;
  }
  if (action.recovery.missing.length !== 0) {
    action.status = "no-recovery";
    return action;
  }
  if (
    source.horizon > 0 &&
    (batch.saving === null ||
      batch.saving <= 0 ||
      BigInt(source.horizon) * BigInt(batch.saving) <= action.planned)
  ) {
    action.status = "cost";
    return action;
  }

  for (const card of action.memory) card.actual = card.planned;
  const fault = source.faults.find(({ boundary }) => boundary === batch.index);
  runPhase(action.forward, fault?.forward);
  if (!action.forward.interrupted) {
    action.status = "committed";
    action.downtime = action.planned;
    return action;
  }
  runPhase(action.recovery, fault?.recovery);
  action.downtime = action.forward.elapsed + action.recovery.elapsed;
  if (action.recovery.interrupted) {
    action.status = "failed";
    return action;
  }
  action.status = "rolled-back";
  action.downtime += BigInt(source.rollback);
  return action;
}
