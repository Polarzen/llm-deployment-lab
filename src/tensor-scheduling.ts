import { ringBlock, tensorPlan } from "./tensor-ring.ts";
import { readTensorSource, tensorBudget } from "./tensor-source.ts";
import type {
  TensorComparison,
  TensorDirection,
  TensorEdge,
  TensorObservation,
  TensorPoint,
  TensorRun,
  TensorSource,
} from "./tensor-types.ts";

function transferBytes(chunk: number, edge: TensorEdge, elapsed: number): number {
  return Math.min(chunk, Math.max(0, elapsed - edge.latency) * edge.bandwidth);
}

function accumulateService(
  run: TensorRun,
  source: TensorSource,
  directions: Map<string, TensorDirection>,
  elapsed: number,
): void {
  const { degree, plan } = run;
  const layers = Math.floor(elapsed / plan.layerSteps);
  const remainder = elapsed % plan.layerSteps;
  const roundsPerCollective = 2 * (degree - 1);
  const collectiveSteps = roundsPerCollective * plan.roundSteps;
  const attention = Math.min(remainder, plan.attentionSteps);
  const ffn = Math.min(
    Math.max(0, remainder - plan.attentionSteps - collectiveSteps),
    plan.ffnSteps,
  );
  const compute = layers * (plan.attentionSteps + plan.ffnSteps) + attention + ffn;
  run.compute += compute;

  for (const stats of run.ranks) {
    const { multiplier } = run.budget.cards[stats.rank];
    const localAttention = Math.ceil(source.settings.attention / degree) * multiplier;
    const localFfn = Math.ceil(source.settings.feedForward / degree) * multiplier;
    const busy =
      layers * (localAttention + localFfn) +
      Math.min(attention, localAttention) +
      Math.min(ffn, localFfn);
    stats.busy += busy;
    stats.wait += compute - busy;
  }

  if (degree === 1) return;
  // Each collective uses the same round duration, even across the compute gaps.
  const communication = elapsed - compute;
  const rounds = Math.floor(communication / plan.roundSteps);
  const interrupted = communication % plan.roundSteps;
  run.communication += communication;
  run.rounds += rounds;
  run.collectives += Math.floor(rounds / roundsPerCollective);

  for (const edge of plan.edges) {
    const duration = edge.end - edge.start;
    const partial = Math.max(0, Math.min(interrupted, edge.end) - edge.start);
    const sent = rounds * plan.chunk + transferBytes(plan.chunk, edge, partial);
    run.sent += sent;
    if (edge.remote) run.remote += sent;
    run.messages += rounds + Number(partial > 0);
    run.ranks[edge.sender].sent += sent;
    run.ranks[edge.receiver].received += sent;
    const direction = directions.get(edge.direction);
    if (direction) {
      direction.sent += sent;
      direction.busy += rounds * duration + partial;
      direction.queued += rounds * edge.start + Math.min(interrupted, edge.start);
      direction.completed += rounds + Number(partial === duration);
    }
  }
  for (const stats of run.ranks) {
    const previous = (stats.rank + degree - 1) % degree;
    const ready = Math.max(plan.edges[stats.rank].end, plan.edges[previous].end);
    stats.syncWait += rounds * (plan.roundSteps - ready) + Math.max(0, interrupted - ready);
  }
}

function runTensor(source: TensorSource, degree: number): TensorRun {
  const plan = tensorPlan(source, degree);
  const budget = tensorBudget(source, degree);
  const blockers = [...new Set([...plan.blockers, ...budget.blockers])];
  const run: TensorRun = {
    degree,
    plan,
    budget,
    blockers,
    rows: [],
    ranks: [],
    directions: [],
    end: null,
    compute: 0,
    communication: 0,
    sent: 0,
    remote: 0,
    rounds: 0,
    collectives: 0,
    messages: 0,
    deliveredTokens: 0,
    discardedTokens: 0,
    speedup: null,
    efficiency: null,
  };
  if (blockers.length) return run;

  const directions = new Map(
    plan.edges.map((edge) => [
      edge.direction,
      { direction: edge.direction, remote: edge.remote, sent: 0, busy: 0, queued: 0, completed: 0 },
    ]),
  );
  run.directions = [...directions.values()].sort((a, b) =>
    a.direction < b.direction ? -1 : Number(a.direction > b.direction),
  );
  run.ranks = budget.cards.map(({ rank, weight }) => ({
    rank,
    peak: weight,
    peakStep: 0,
    busy: 0,
    wait: 0,
    syncWait: 0,
    sent: 0,
    received: 0,
  }));

  const { requests, context, engine, offline } = source.settings;
  // The first loss of a selected physical member makes this group permanently unavailable.
  const offlineAt = Math.min(
    ...offline
      .filter((fault) =>
        budget.cards.some(
          (card) => card.node === fault.node && (fault.gpu === null || card.gpu === fault.gpu),
        ),
      )
      .map(({ step }) => step),
  );
  const order = requests
    .map((request, index) => ({ request, index }))
    .sort((a, b) => a.request.arrivalStep - b.request.arrivalStep || a.index - b.index);
  const slotUnit = engine === "vllm" ? 16 : 1;
  let freeAt = 0;
  let terminal = 0;
  for (const { request, index } of order) {
    const { id, arrivalStep: arrival, inputTokens, outputTokens } = request;
    const logical = inputTokens + outputTokens;
    const slots = Math.ceil(logical / slotUnit) * slotUnit;
    const working = budget.cards.map(
      (card) => card.kvPerSlot * slots + card.activation + card.scratch,
    );
    const shortages = budget.cards.map((card, rank) =>
      Math.max(0, working[rank] - (card.available - card.weight)),
    );
    const row: TensorRun["rows"][number] = {
      id,
      arrival,
      start: null,
      end: arrival,
      status: "rejected",
      reason: null,
      slots,
      shortages,
      outputs: 0,
      wait: 0,
    };
    run.rows[index] = row;

    const start = Math.max(freeAt, arrival);
    if (arrival >= offlineAt) {
      row.reason = "tensor-offline";
    } else if (logical > context) {
      row.reason = "context";
    } else if (shortages.some((bytes) => bytes > 0)) {
      row.reason = "alone-memory";
    } else if (start >= offlineAt) {
      row.reason = "tensor-offline";
      row.end = offlineAt;
      row.wait = offlineAt - arrival;
    } else {
      row.start = start;
      row.wait = start - arrival;
      const delivery = start + outputTokens * plan.tokenSteps;
      row.end = Math.min(delivery, offlineAt);
      row.outputs = Math.floor((row.end - start) / plan.tokenSteps);
      if (delivery <= offlineAt) {
        row.status = "delivered";
        run.deliveredTokens += row.outputs;
      } else {
        row.status = "failed";
        row.reason = "tensor-offline";
        run.discardedTokens += row.outputs;
      }

      for (const stats of run.ranks) {
        const peak = budget.cards[stats.rank].weight + working[stats.rank];
        if (peak > stats.peak) {
          stats.peak = peak;
          stats.peakStep = start;
        }
      }
      accumulateService(run, source, directions, row.end - start);
      freeAt = row.end;
    }
    terminal = Math.max(terminal, row.end);
  }
  run.end = terminal;
  return run;
}

function comparison(source: TensorSource, runs: TensorRun[]): TensorComparison {
  const first = Math.min(...source.settings.requests.map(({ arrivalStep }) => arrivalStep));
  const requested = source.settings.requests.reduce((total, row) => total + row.outputTokens, 0);
  const baseline = runs[0];
  if (baseline.end !== null && baseline.deliveredTokens === requested) {
    for (const run of runs) {
      if (run.end !== null && run.deliveredTokens === requested) {
        run.speedup = (baseline.end - first) / (run.end - first);
        run.efficiency = run.speedup / run.degree;
      }
    }
  }
  return { source, runs };
}

export function compareTensor(raw: TensorSource): TensorComparison {
  const source = readTensorSource(raw);
  const degrees = source.settings.members.length === 4 ? [1, 2, 4] : [1, 2];
  return comparison(
    source,
    degrees.map((degree) => runTensor(source, degree)),
  );
}

export async function compareTensorAsync(
  raw: TensorSource,
  cancelled: () => boolean,
): Promise<TensorComparison> {
  if (cancelled()) throw new DOMException("Tensor comparison cancelled", "AbortError");
  const source = readTensorSource(raw);
  const degrees = source.settings.members.length === 4 ? [1, 2, 4] : [1, 2];
  const runs: TensorRun[] = [];
  for (const degree of degrees) {
    if (runs.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (cancelled()) throw new DOMException("Tensor comparison cancelled", "AbortError");
    }
    runs.push(runTensor(source, degree));
  }
  return comparison(source, runs);
}

export function observeTensor(
  run: TensorRun,
  point: TensorPoint,
  step?: number,
): TensorObservation | null {
  const { plan, degree } = run;
  if (
    run.end === null ||
    degree === 1 ||
    point.degree !== degree ||
    (point.part !== "attention" && point.part !== "ffn") ||
    (point.phase !== "reduce-scatter" && point.phase !== "all-gather") ||
    !Number.isSafeInteger(point.token) ||
    point.token < 1 ||
    !Number.isSafeInteger(point.layer) ||
    point.layer < 1 ||
    point.layer > plan.tokenSteps / plan.layerSteps ||
    !Number.isSafeInteger(point.round) ||
    point.round < 0 ||
    point.round >= degree - 1 ||
    (step !== undefined && (!Number.isSafeInteger(step) || step < 0 || step > run.end))
  ) {
    return null;
  }
  const row = run.rows.find((row) => row.id === point.request);
  if (!row || row.start === null || point.token > (row.end - row.start) / plan.tokenSteps + 1) {
    return null;
  }
  const collectiveSteps = 2 * (degree - 1) * plan.roundSteps;
  const roundIndex = point.round + (point.phase === "all-gather" ? degree - 1 : 0);
  const partOffset =
    point.part === "attention"
      ? plan.attentionSteps
      : plan.attentionSteps + collectiveSteps + plan.ffnSteps;
  const start =
    row.start +
    (point.token - 1) * plan.tokenSteps +
    (point.layer - 1) * plan.layerSteps +
    partOffset +
    roundIndex * plan.roundSteps;
  if (start >= row.end || (step !== undefined && step < start)) return null;

  const plannedEnd = start + plan.roundSteps;
  const end = Math.min(plannedEnd, row.end, step ?? plannedEnd);
  const transfers = plan.edges.flatMap((edge) => {
    const edgeStart = start + edge.start;
    if (edgeStart > end || edgeStart >= row.end) return [];
    const edgeEnd = Math.min(start + edge.end, end);
    return [
      {
        ...edge,
        start: edgeStart,
        end: edgeEnd,
        block: ringBlock(edge.sender, degree, point.phase, point.round),
        sent: transferBytes(plan.chunk, edge, edgeEnd - edgeStart),
        complete: edgeEnd === start + edge.end,
      },
    ];
  });
  return { ...point, start, end, complete: end === plannedEnd, transfers };
}
