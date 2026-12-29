import { expertTransferDuration } from "./expert-exchange.ts";
import { expertDirection } from "./expert-source.ts";
import type { TEMessage, TEPlan, TESource, TEStage, TEWirePhase } from "./tensor-expert-types.ts";
import { ringBlock } from "./tensor-ring.ts";
import type { RingPhase, TensorLink } from "./tensor-types.ts";

type ResolvedDirection = {
  direction: string;
  remote: boolean;
  link: TensorLink | undefined;
};

type Packet = Pick<TEMessage, "sender" | "receiver" | "bytes" | "tickets" | "block" | "sources">;

export function tensorExpertDirections(source: TESource, plan: TEPlan): ResolvedDirection[][] {
  const enabled = new Map(
    source.expert.settings.links
      .filter(({ enabled }) => enabled)
      .map((link) => [JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu]), link]),
  );
  return plan.cards.map((from) =>
    plan.cards.map((to) => {
      const direction = expertDirection(from, to);
      return { direction, remote: from.node !== to.node, link: enabled.get(direction) };
    }),
  );
}

function wireStage(
  phase: TEWirePhase,
  start: number,
  packets: Packet[],
  directions: ResolvedDirection[][],
  ring: RingPhase | null = null,
  iteration: number | null = null,
): TEStage {
  const tails = new Map<string, { index: number; end: number }>();
  let end = start;
  const messages = packets.map((packet, index): TEMessage => {
    const { direction, remote, link } = directions[packet.sender][packet.receiver];
    if (!link) throw new Error(`Missing prechecked TP+EP direction ${direction}`);
    const previous = tails.get(direction);
    const serviceStart = previous?.end ?? start;
    const serviceEnd = serviceStart + expertTransferDuration(packet.bytes, link);
    end = Math.max(end, serviceEnd);
    tails.set(direction, { index, end: serviceEnd });
    return {
      ...packet,
      direction,
      remote,
      ready: start,
      start: serviceStart,
      end: serviceEnd,
      latency: link.latency,
      bandwidth: link.bandwidth,
      previous: previous?.index ?? null,
    };
  });
  return { phase, start, end, work: directions.map(() => 0), messages, ring, iteration };
}

export function tensorExpertExchange(
  phase: "dispatch" | "combine",
  start: number,
  groups: number[][][],
  { degree, cards, vector }: TEPlan,
  directions: ResolvedDirection[][],
): TEStage {
  const packets: Packet[] = [];
  for (const { rank: sender, group: home, lane } of cards) {
    for (let owner = 0; owner < groups.length; owner++) {
      if (owner === home) continue;
      const tickets = phase === "dispatch" ? groups[home][owner] : groups[owner][home];
      if (tickets.length === 0) continue;
      packets.push({
        sender,
        receiver: owner * degree + lane,
        bytes: tickets.length * vector,
        tickets,
        block: null,
        sources: [],
      });
    }
  }
  return wireStage(phase, start, packets, directions);
}

export function tensorExpertCollective(
  phase: "shared-ring" | "expert-ring",
  start: number,
  counts: number[],
  tickets: number[][] | null,
  { degree, cards, vector }: TEPlan,
  directions: ResolvedDirection[][],
): TEStage[] {
  const stages: TEStage[] = [];
  const lanes = Array.from({ length: degree }, (_, lane) => lane);
  for (const ring of ["reduce-scatter", "all-gather"] as const) {
    for (let iteration = 0; iteration < degree - 1; iteration++) {
      const packets: Packet[] = [];
      for (const { rank: sender, group, lane } of cards) {
        const count = counts[group];
        if (count === 0) continue;
        // At scatter iteration s, this block already includes the sender and
        // its s predecessors. Gather sends an already fully reduced block.
        const sources =
          ring === "reduce-scatter"
            ? lanes.filter((source) => (lane - source + degree) % degree <= iteration)
            : lanes.slice();
        packets.push({
          sender,
          receiver: group * degree + ((lane + 1) % degree),
          bytes: count * (vector / degree),
          tickets: tickets?.[group] ?? [],
          block: ringBlock(lane, degree, ring, iteration),
          sources,
        });
      }
      if (packets.length === 0) continue;
      const stage = wireStage(phase, start, packets, directions, ring, iteration);
      stages.push(stage);
      start = stage.end;
    }
  }
  return stages;
}

export function tensorExpertSent(message: TEMessage, step: number): number {
  const elapsed = Math.min(message.end, step) - message.start;
  return Math.min(message.bytes, Math.max(0, elapsed - message.latency) * message.bandwidth);
}
