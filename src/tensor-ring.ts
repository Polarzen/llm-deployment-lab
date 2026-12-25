import type { RingPhase, TensorEdge, TensorPlan, TensorSource } from "./tensor-types.ts";

export function tensorPlan(source: TensorSource, p: number): TensorPlan {
  const { settings, model } = source;
  if ((p !== 1 && p !== 2 && p !== 4) || settings.members.length < p) {
    throw new Error(`Unsupported tensor degree ${p}`);
  }

  const members = settings.members.slice(0, p);
  const hidden = model.definition.hidden;
  const aligned = hidden % p === 0;
  const chunk = p > 1 && aligned ? (2 * hidden) / p : 0;
  const multiplier = Math.max(...members.map((member) => member.multiplier));
  const attentionSteps = Math.ceil(settings.attention / p) * multiplier;
  const ffnSteps = Math.ceil(settings.feedForward / p) * multiplier;
  const edges: TensorEdge[] = [];
  const blockers: string[] = [];
  const directionEnd = new Map<string, number>();

  if (!aligned) {
    blockers.push(`Vector of ${hidden} FP16 elements cannot be divided evenly among ${p} ranks`);
  }
  for (let sender = 0; p > 1 && sender < p; sender++) {
    const receiver = (sender + 1) % p;
    const from = members[sender];
    const to = members[receiver];
    const remote = from.node !== to.node;
    const fromGpu = remote ? null : from.gpu;
    const toGpu = remote ? null : to.gpu;
    const direction = JSON.stringify([from.node, fromGpu, to.node, toGpu]);
    const link = settings.links.find(
      (link) =>
        link.from === from.node &&
        link.to === to.node &&
        link.fromGpu === fromGpu &&
        link.toGpu === toGpu &&
        link.enabled,
    );
    if (!link) {
      blockers.push(`Missing enabled direction ${direction} (Rank ${sender} → Rank ${receiver})`);
      continue;
    }
    if (!aligned) continue;

    const { bandwidth, latency } = link;
    const start = directionEnd.get(direction) ?? 0;
    const end = start + latency + Math.ceil(chunk / bandwidth);
    edges.push({ sender, receiver, direction, remote, start, end, bandwidth, latency });
    directionEnd.set(direction, end);
  }

  const computable = blockers.length === 0;
  const roundSteps = computable ? Math.max(0, ...directionEnd.values()) : 0;
  const collectiveSteps = 2 * (p - 1) * roundSteps;
  const layerSteps = computable ? attentionSteps + ffnSteps + 2 * collectiveSteps : 0;
  const tokenSteps = model.definition.layers * layerSteps;
  const lastArrival = Math.max(0, ...settings.requests.map((request) => request.arrivalStep));
  const outputs = settings.requests.reduce((total, request) => total + request.outputTokens, 0);
  const bound = computable ? lastArrival + outputs * tokenSteps : 0;
  return {
    degree: p,
    chunk,
    edges,
    roundSteps,
    attentionSteps,
    ffnSteps,
    layerSteps,
    tokenSteps,
    bound,
    blockers,
  };
}

export function ringBlock(sender: number, p: number, phase: RingPhase, round: number): number {
  const block = sender - round - (phase === "reduce-scatter" ? 1 : 0);
  return ((block % p) + p) % p;
}

type DemoOperation = "all-reduce" | "all-gather" | "reduce-scatter";

type DemoRound = {
  phase: RingPhase;
  round: number;
  blocks: number[];
  before: number[][];
  after: number[][];
  contributors: number[][][];
};

export function tensorDemo(operation: DemoOperation, input: number[][]) {
  if (operation !== "all-reduce" && operation !== "all-gather" && operation !== "reduce-scatter") {
    throw new Error("Unsupported collective operation");
  }
  if (!Array.isArray(input) || (input.length !== 2 && input.length !== 4)) {
    throw new Error("Expected 2 or 4 ranks");
  }

  const p = input.length;
  const gatherOnly = operation === "all-gather";
  const rowSize = input[0]?.length;
  const vectorSize = gatherOnly ? rowSize * p : rowSize;
  if ((vectorSize !== 4 && vectorSize !== 8 && vectorSize !== 16) || vectorSize % p !== 0) {
    throw new Error(
      "Rank 0: expected a full vector of 4, 8, or 16 elements evenly split among ranks",
    );
  }
  for (const [rank, row] of input.entries()) {
    if (!Array.isArray(row) || row.length !== rowSize) {
      throw new Error(`Rank ${rank}: expected ${rowSize} elements`);
    }
    for (const [index, value] of row.entries()) {
      if (!Number.isSafeInteger(value) || value < -16 || value > 16) {
        throw new Error(`Rank ${rank}, element ${index}: expected an integer from -16 to 16`);
      }
    }
  }

  return runDemo(operation, input, vectorSize);
}

export function tensorDemoPreset(operation: "all-reduce" | "reduce-scatter") {
  if (operation !== "all-reduce" && operation !== "reduce-scatter") {
    throw new Error("Unsupported TP02 preset operation");
  }
  const input = [
    [1, 2, 3, 4],
    [10, 20, 30, 40],
  ] as const;
  return runDemo(operation, input, input[0].length);
}

function runDemo(
  operation: DemoOperation,
  input: readonly (readonly number[])[],
  vectorSize: number,
): { rounds: DemoRound[]; output: number[][] } {
  const p = input.length;
  const gatherOnly = operation === "all-gather";
  const blockSize = vectorSize / p;
  let values = input.map((row, rank) =>
    gatherOnly
      ? Array.from({ length: vectorSize }, (_, index) =>
          Math.floor(index / blockSize) === rank ? row[index % blockSize] : 0,
        )
      : row.slice(),
  );
  let contributors = input.map((_, rank) =>
    Array.from({ length: p }, (_, block) => (!gatherOnly || block === rank ? [rank] : [])),
  );
  const phases: RingPhase[] =
    operation === "all-reduce" ? ["reduce-scatter", "all-gather"] : [operation];
  const rounds: DemoRound[] = [];

  for (const phase of phases) {
    for (let round = 0; round < p - 1; round++) {
      const before = values;
      const after = before.map((vector) => vector.slice());
      const updated = contributors.map((rank) => rank.map((block) => block.slice()));
      const blocks = input.map((_, sender) => ringBlock(sender, p, phase, round));

      for (const [sender, block] of blocks.entries()) {
        const receiver = (sender + 1) % p;
        const start = block * blockSize;
        for (let index = start; index < start + blockSize; index++) {
          after[receiver][index] =
            phase === "reduce-scatter"
              ? before[sender][index] + before[receiver][index]
              : before[sender][index];
        }
        const sent = contributors[sender][block];
        updated[receiver][block] =
          phase === "reduce-scatter"
            ? [...sent, ...contributors[receiver][block]].sort((a, b) => a - b)
            : sent.slice();
      }

      values = after;
      contributors = updated;
      rounds.push({ phase, round, blocks, before, after, contributors });
    }
  }

  const output = values.map((vector, rank) =>
    operation === "reduce-scatter"
      ? vector.slice(rank * blockSize, (rank + 1) * blockSize)
      : vector.slice(),
  );
  return { rounds, output };
}
