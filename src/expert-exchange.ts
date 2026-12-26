import type { ExpertMessage, ExpertTicket } from "./expert-types.ts";
import type { TensorLink } from "./tensor-types.ts";

type LinkTiming = Pick<TensorLink, "bandwidth" | "latency">;

export type ExpertPacket = {
  message: ExpertMessage;
  link: LinkTiming;
  start: number;
  finish: number;
};

export function expertTransferDuration(bytes: number, { bandwidth, latency }: LinkTiming): number {
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > 4_194_304) {
    throw new RangeError("Expert packet bytes must be an integer between 1 and 4194304");
  }
  if (
    !Number.isInteger(bandwidth) ||
    bandwidth < 1 ||
    bandwidth > 1_048_576 ||
    !Number.isInteger(latency) ||
    latency < 0 ||
    latency > 64
  ) {
    throw new RangeError("Invalid expert direction bandwidth or latency");
  }
  return latency + Math.ceil(bytes / bandwidth);
}

export function expertTransferredBytes(packet: ExpertPacket, step: number): number {
  if (packet.message.start === null) return 0;
  const { link, start, finish } = packet;
  const elapsed = Math.min(finish, step) - start;
  return Math.min(packet.message.bytes, Math.max(0, elapsed - link.latency) * link.bandwidth);
}

export function expertDispatchGroups(tickets: ExpertTicket[], degree: number): number[][][] {
  const groups: number[][][] = Array.from({ length: degree }, () =>
    Array.from({ length: degree }, () => []),
  );
  for (const [index, { home, owner }] of tickets.entries()) groups[home][owner].push(index);
  return groups;
}

export function expertExecutionOrder(
  tickets: ExpertTicket[],
  degree: number,
  rowOrder: ReadonlyMap<string, number>,
): number[][] {
  const execution: number[][] = Array.from({ length: degree }, () => []);
  for (const [index, { owner }] of tickets.entries()) execution[owner].push(index);
  for (const indices of execution) {
    indices.sort((left, right) => {
      const a = tickets[left];
      const b = tickets[right];
      return (
        a.expert - b.expert ||
        a.home - b.home ||
        (rowOrder.get(a.request) ?? 0) - (rowOrder.get(b.request) ?? 0) ||
        a.choice - b.choice
      );
    });
  }
  return execution;
}

export function expertPackets(
  groups: number[][][],
  phase: ExpertMessage["phase"],
  ready: number,
  vector: number,
  offset: number,
  resolve: (sender: number, receiver: number) => { direction: string; link: LinkTiming },
): ExpertPacket[] {
  const packets: ExpertPacket[] = [];
  const tails = new Map<string, { offset: number; end: number }>();
  for (let sender = 0; sender < groups.length; sender++) {
    for (let receiver = 0; receiver < groups.length; receiver++) {
      if (sender === receiver) continue;
      const tickets = phase === "dispatch" ? groups[sender][receiver] : groups[receiver][sender];
      if (tickets.length === 0) continue;
      const { direction, link } = resolve(sender, receiver);
      const tail = tails.get(direction);
      const bytes = tickets.length * vector;
      const start = tail?.end ?? ready;
      const finish = start + expertTransferDuration(bytes, link);
      const message: ExpertMessage = {
        phase,
        sender,
        receiver,
        direction,
        ready,
        start: null,
        end: null,
        bytes,
        sent: 0,
        complete: false,
        tickets,
        previous: tail?.offset ?? null,
      };
      tails.set(direction, { offset: offset + packets.length, end: finish });
      packets.push({ message, link, start, finish });
    }
  }
  return packets;
}

type ExpertResult<T> = { ticket: ExpertTicket; value: T };

function slot({ request, token, layer, choice }: ExpertTicket): string {
  return `${request}/${token}/${layer}/${choice}`;
}

export function restoreExpertResults<T>(
  tickets: readonly ExpertTicket[],
  returned: readonly ExpertResult<T>[],
): T[] {
  const results = new Map<string, ExpertResult<T>>();
  for (const result of returned) {
    const key = slot(result.ticket);
    if (results.has(key)) throw new Error(`Duplicate expert result for ${key}`);
    results.set(key, result);
  }
  const ordered = tickets.map((ticket) => {
    const key = slot(ticket);
    const result = results.get(key);
    if (!result) throw new Error(`Missing expert result for ${key}`);
    const actual = result.ticket;
    if (
      actual.expert !== ticket.expert ||
      actual.weight !== ticket.weight ||
      actual.home !== ticket.home ||
      actual.owner !== ticket.owner
    ) {
      throw new Error(`Mismatched expert result for ${key}`);
    }
    results.delete(key);
    return result.value;
  });
  if (results.size) throw new Error("Unexpected expert result");
  return ordered;
}

export function weightedExpertMerge(
  tickets: readonly ExpertTicket[],
  returned: readonly ExpertResult<number>[],
): number {
  const first = tickets[0];
  if (
    !first ||
    tickets.some(
      ({ request, token, layer, choice, weight }, index) =>
        request !== first.request ||
        token !== first.token ||
        layer !== first.layer ||
        choice !== index + 1 ||
        !Number.isSafeInteger(weight) ||
        weight <= 0,
    ) ||
    tickets.reduce((sum, { weight }) => sum + weight, 0) !== 10_000
  ) {
    throw new Error("Invalid ticket set for one weighted expert merge");
  }
  const values = restoreExpertResults(tickets, returned);
  return values.reduce((sum, value, index) => sum + tickets[index].weight * value, 0) / 10_000;
}
