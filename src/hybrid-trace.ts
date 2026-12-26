import type { HybridMessage, HybridTransfer } from "./hybrid-types.ts";

// The sender has reduced its own contribution and the contiguous predecessor contributions.
// All-Gather starts after every block has all local rank contributions.
export function hybridContributors(message: HybridMessage, degree: number): number[] {
  if (message.phase === null || message.round === null) return [];
  const length = message.phase === "reduce-scatter" ? message.round + 1 : degree;
  return Array.from({ length }, (_, offset) => (message.sender - offset + degree) % degree).sort(
    (a, b) => a - b,
  );
}

// Observation carries entire groups, including siblings that arrived at earlier steps.
export function hybridTransfers(messages: HybridMessage[]): HybridTransfer[] {
  const groups = new Map<string, { message: HybridMessage; index: number }[]>();
  for (const [index, message] of messages.entries()) {
    const { kind, request, token, stage, layer, part, phase, round } = message;
    const key = JSON.stringify([kind, request, token, stage, layer, part, phase, round]);
    const member = { message, index };
    const group = groups.get(key);
    if (group) group.push(member);
    else groups.set(key, [member]);
  }
  return Array.from(groups.values(), (group) => {
    const [{ message: first }] = group;
    const complete = group.filter(({ message }) => message.complete);
    const last =
      complete.length === group.length
        ? Math.max(...complete.map(({ message }) => message.end ?? 0))
        : null;
    const critical = last === null ? [] : complete.filter(({ message }) => message.end === last);
    const representative = critical[0]?.message;
    return {
      messages: group.map(({ index }) => index),
      arrived: complete.map(({ message }) => message.receiver).sort((a, b) => a - b),
      planned: group.reduce((sum, { message }) => sum + message.bytes, 0),
      sent: group.reduce((sum, { message }) => sum + message.sent, 0),
      logical: first.kind === "forward" ? first.bytes : null,
      critical: critical.map(({ index }) => index),
      elapsed: last === null ? null : last - first.ready,
      queue: representative?.start == null ? null : representative.start - first.ready,
      service: last === null || representative?.start == null ? null : last - representative.start,
    };
  });
}
