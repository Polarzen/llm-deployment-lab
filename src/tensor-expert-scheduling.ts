import { expertDispatchGroups, expertExecutionOrder } from "./expert-exchange.ts";
import type { ExpertRequest, ExpertRow, ExpertTicket } from "./expert-types.ts";
import { readTensorExpertSource, tensorExpertPlans } from "./tensor-expert-source.ts";
import type {
  TEActive,
  TEComparison,
  TEDirection,
  TELayer,
  TEOptions,
  TEPhase,
  TEPlan,
  TEProgress,
  TERound,
  TERun,
  TESource,
  TEStage,
} from "./tensor-expert-types.ts";
import { tePhases } from "./tensor-expert-types.ts";
import {
  tensorExpertCollective,
  tensorExpertDirections,
  tensorExpertExchange,
  tensorExpertSent,
} from "./tensor-expert-wire.ts";

export { tensorExpertSent } from "./tensor-expert-wire.ts";

function layerContext(source: TESource, plan: TEPlan) {
  const { settings } = source.expert;
  return {
    settings,
    plan,
    budgets: new Map(plan.requests.map((request) => [request.id, request])),
    requestById: new Map(settings.requests.map((request) => [request.id, request])),
    rowOrder: new Map(settings.requests.map(({ id }, index) => [id, index])),
    overrides: new Map(
      settings.overrides.map((item) => [
        `${item.request}/${item.token}/${item.layer}`,
        item.choices,
      ]),
    ),
    expertLayers: new Set(settings.layers),
    directions: tensorExpertDirections(source, plan),
  };
}

type LayerContext = ReturnType<typeof layerContext>;

function makeLayer(
  {
    settings,
    plan,
    budgets,
    requestById,
    rowOrder,
    overrides,
    expertLayers,
    directions,
  }: LayerContext,
  round: number,
  layer: number,
  start: number,
  active: TEActive[],
): TELayer {
  const { degree, groups, cards } = plan;
  const stages: TEStage[] = [];
  const isExpert = expertLayers.has(layer);
  const homes = Array<number>(groups).fill(0);
  const tickets: ExpertTicket[] = [];
  for (const { request, token } of active) {
    const budget = budgets.get(request);
    if (!budget) throw new Error(`Missing TP+EP budget for request ${request}`);
    const { home } = budget;
    homes[home]++;
    if (!isExpert) continue;
    const choices =
      overrides.get(`${request}/${token}/${layer}`) ?? requestById.get(request)?.choices;
    if (!choices) throw new Error(`Missing TP+EP choices for request ${request}`);
    for (const [index, { expert, weight }] of choices.entries()) {
      tickets.push({
        request,
        token,
        layer,
        choice: index + 1,
        expert,
        weight,
        home,
        owner: plan.owners[expert],
      });
    }
  }

  let step = start;
  function compute(phase: TEPhase, counts: number[], cost: number) {
    const work = cards.map(({ group, multiplier }) => counts[group] * cost * multiplier);
    const end = step + Math.max(...work);
    stages.push({ phase, start: step, end, work, messages: [], ring: null, iteration: null });
    step = end;
  }

  function append(wire: TEStage[]) {
    for (const stage of wire) {
      stages.push(stage);
      step = stage.end;
    }
  }

  compute("common", homes, Math.ceil(settings.common / degree));
  append(tensorExpertCollective("shared-ring", step, homes, null, plan, directions));

  let matrix: number[][] = [];
  let execution: number[][] = [];
  if (isExpert) {
    const cells = expertDispatchGroups(tickets, groups);
    matrix = cells.map((row) => row.map((cell) => cell.length));
    execution = expertExecutionOrder(tickets, groups, rowOrder);
    const counts = execution.map(({ length }) => length);
    append([tensorExpertExchange("dispatch", step, cells, plan, directions)]);
    compute("compute", counts, Math.ceil(settings.compute / degree));
    append(tensorExpertCollective("expert-ring", step, counts, execution, plan, directions));
    append([tensorExpertExchange("combine", step, cells, plan, directions)]);
    compute("merge", homes, settings.merge);
  }
  return { round, layer, start, end: step, active, tickets, matrix, execution, stages };
}

function emptyRun(plan: TEPlan): TERun {
  return {
    plan,
    rows: [],
    ranks: [],
    directions: [],
    times: {
      common: 0,
      "shared-ring": 0,
      dispatch: 0,
      compute: 0,
      "expert-ring": 0,
      combine: 0,
      merge: 0,
      idle: 0,
    },
    rounds: [],
    end: null,
    fault: null,
    firstToken: null,
    lastDelivery: null,
    sent: 0,
    remote: 0,
    tpBytes: 0,
    epBytes: 0,
    local: 0,
    choices: 0,
    worst: null,
    duration: null,
  };
}

function accountChoices(run: TERun, { round, layer, tickets, execution }: TELayer) {
  const total = tickets.length;
  const max = Math.max(...execution.map(({ length }) => length));
  run.choices += total;
  run.local += tickets.filter(({ home, owner }) => home === owner).length;
  for (const card of run.plan.cards) {
    run.ranks[card.rank].choices += execution[card.group].length;
  }
  if (!run.worst || max * run.worst.total > run.worst.max * total) {
    run.worst = { round, layer, max, total };
  }
}

function accountStage(run: TERun, stats: Map<string, TEDirection>, stage: TEStage, cutoff: number) {
  const { phase, start, end } = stage;
  const until = Math.min(end, cutoff);
  const elapsed = until - start;
  run.times[phase] += elapsed;
  if (phase === "common" || phase === "compute" || phase === "merge") {
    for (const [rank, work] of stage.work.entries()) {
      const served = Math.min(work, elapsed);
      run.ranks[rank].busy += served;
      run.ranks[rank].wait += elapsed - served;
    }
    return;
  }

  const lastTransfer = new Map<number, number>();
  for (const message of stage.messages) {
    const { direction, remote, sender, receiver } = message;
    const key = JSON.stringify([phase, direction]);
    let row = stats.get(key);
    if (!row) {
      row = { direction, remote, phase, sent: 0, busy: 0, queued: 0, messages: 0, completed: 0 };
      stats.set(key, row);
    }
    const sent = tensorExpertSent(message, until);
    row.sent += sent;
    row.busy += Math.max(0, Math.min(message.end, until) - message.start);
    row.queued += Math.min(message.start, until) - message.ready;
    // A fault can leave packets queued in a stage that has already started.
    row.messages++;
    row.completed += Number(message.end <= until);
    run.sent += sent;
    if (remote) run.remote += sent;
    if (stage.ring) {
      run.tpBytes += sent;
      lastTransfer.set(sender, Math.max(lastTransfer.get(sender) ?? start, message.end));
      lastTransfer.set(receiver, Math.max(lastTransfer.get(receiver) ?? start, message.end));
    } else {
      run.epBytes += sent;
    }
  }
  for (const [rank, last] of lastTransfer) run.ranks[rank].wait += Math.max(0, until - last);
}

type RequestState = {
  index: number;
  request: ExpertRequest;
  row: ExpertRow;
  home: number;
  bytes: number;
};

function* simulate(
  source: TESource,
  plan: TEPlan,
  stageProgress: boolean,
): Generator<TEProgress, TERun> {
  const run = emptyRun(plan);
  if (plan.blockers.length > 0) return run;
  const context = layerContext(source, plan);
  const { settings } = context;
  const { cards, degree, groups } = plan;
  const requests = settings.requests.map((request, index): RequestState => {
    const budget = context.budgets.get(request.id);
    if (!budget) throw new Error(`Missing TP+EP budget for request ${request.id}`);
    return {
      index,
      request,
      row: {
        id: request.id,
        arrival: request.arrivalStep,
        start: null,
        end: -1,
        status: "rejected",
        reason: null,
        outputs: [],
      },
      home: budget.home,
      bytes: budget.bytes,
    };
  });

  run.rows = requests.map(({ row }) => row);
  run.ranks = cards.map(({ rank, resident }) => ({
    rank,
    peak: resident,
    peakStep: 0,
    peakOrder: 0,
    peakRequests: [],
    busy: 0,
    wait: 0,
    choices: 0,
  }));
  const arrivals = requests
    .slice()
    .sort((a, b) => a.row.arrival - b.row.arrival || a.index - b.index);
  const firstArrival = arrivals[0].row.arrival;
  const firstOffline = Math.min(Infinity, ...settings.offline.map(({ step }) => step));
  const usage = cards.map(({ resident }) => resident);
  const groupCards = Array.from({ length: groups }, (_, group) =>
    cards.filter((card) => card.group === group),
  );
  const directionStats = new Map<string, TEDirection>();
  const active: RequestState[] = [];
  const waiting: RequestState[] = [];

  let remaining = requests.length;
  let arrival = 0;
  let admissionOrder = 0;
  let step = 0;

  function terminal(
    state: RequestState,
    status: ExpertRow["status"],
    at: number,
    reason: string | null,
  ) {
    const { row, home, bytes } = state;
    row.status = status;
    row.end = at;
    row.reason = reason;
    if (row.start !== null) {
      for (const { rank } of groupCards[home]) usage[rank] -= bytes;
    }
    remaining--;
  }

  function arriveThrough(limit: number) {
    while (arrival < arrivals.length && arrivals[arrival].row.arrival <= limit) {
      const state = arrivals[arrival++];
      const { row, request, home, bytes } = state;
      if (request.inputTokens + request.outputTokens > settings.context) {
        terminal(state, "rejected", row.arrival, "context");
        continue;
      }
      let deficit = 0;
      let tightest = -1;
      for (const { rank, available, resident } of groupCards[home]) {
        const shortage = bytes - (available - resident);
        if (shortage > deficit) {
          deficit = shortage;
          tightest = rank;
        }
      }
      if (deficit > 0) {
        terminal(state, "rejected", row.arrival, `alone-memory: Rank ${tightest} +${deficit} B`);
      } else {
        waiting.push(state);
      }
    }
  }

  function admit() {
    while (active.length < settings.window && waiting.length > 0) {
      const state = waiting[0];
      const { home, bytes } = state;
      const members = groupCards[home];
      if (members.some(({ rank, available }) => bytes > available - usage[rank])) break;
      waiting.shift();
      state.row.start = step;
      active.push(state);
      active.sort((a, b) => a.index - b.index);
      const order = admissionOrder++;
      for (const { rank } of members) {
        usage[rank] += bytes;
        const stats = run.ranks[rank];
        if (usage[rank] > stats.peak) {
          stats.peak = usage[rank];
          stats.peakStep = step;
          stats.peakOrder = order;
          stats.peakRequests = active.filter((item) => item.home === home).map(({ row }) => row.id);
        }
      }
    }
  }

  function deliver() {
    run.firstToken ??= step;
    run.lastDelivery = step;
    for (const state of active) {
      state.row.outputs.push(step);
      if (state.row.outputs.length === state.request.outputTokens) {
        terminal(state, "delivered", step, null);
      }
    }
    for (let index = active.length - 1; index >= 0; index--) {
      if (active[index].row.status === "delivered") active.splice(index, 1);
    }
  }

  function stop() {
    const reason = "expert-offline";
    run.fault = step;
    for (const state of active) terminal(state, "failed", step, reason);
    for (const state of waiting) terminal(state, "rejected", step, reason);
    for (; arrival < arrivals.length; arrival++) {
      const state = arrivals[arrival];
      terminal(state, "rejected", state.row.arrival, reason);
    }
    const end = Math.max(step, arrivals[arrivals.length - 1].row.arrival);
    run.times.idle += end - Math.max(firstArrival, step);
    step = end;
  }

  while (remaining > 0) {
    if (step === firstOffline) {
      stop();
      break;
    }
    arriveThrough(step);
    if (remaining === 0) break;
    admit();

    if (active.length === 0) {
      const next = Math.min(firstOffline, arrivals[arrival]?.row.arrival ?? Infinity);
      if (next <= step || !Number.isSafeInteger(next)) {
        throw new Error(`TP+EP column ${degree} cannot progress after step ${step}`);
      }
      run.times.idle += Math.max(0, next - Math.max(step, firstArrival));
      step = next;
      continue;
    }

    const round: TERound = {
      round: run.rounds.length + 1,
      start: step,
      end: step,
      active: active.map(({ row }) => ({ request: row.id, token: row.outputs.length + 1 })),
      layers: [],
    };
    run.rounds.push(round);

    for (let layer = 1; layer <= source.expert.model.definition.layers; layer++) {
      if (step === firstOffline) break;
      arriveThrough(step);
      round.layers.push(step);
      const progress = { degree, round: round.round, layer, step };
      if (!stageProgress) yield progress;
      const timeline = makeLayer(context, round.round, layer, step, round.active);
      const cutoff = Math.min(firstOffline, timeline.end);
      if (cutoff > plan.bound || !Number.isSafeInteger(cutoff)) {
        throw new Error(`TP+EP column ${degree} exceeded its clock bound`);
      }
      for (const stage of timeline.stages) {
        if (stage.start >= cutoff) break;
        if (stageProgress) {
          yield {
            ...progress,
            step: stage.start,
            phase: stage.phase,
            ring: stage.ring,
            iteration: stage.iteration,
          };
        }
        if (stage.phase === "dispatch") accountChoices(run, timeline);
        accountStage(run, directionStats, stage, cutoff);
      }
      arriveThrough(cutoff - 1);
      step = cutoff;
      round.end = step;
      if (step < timeline.end) break;
      if (layer === source.expert.model.definition.layers) deliver();
    }
  }

  for (const { rank, resident } of cards) {
    usage[rank] -= resident;
    if (usage[rank] !== 0) throw new Error(`TP+EP Rank ${rank} resources remained after release`);
  }
  run.end = step;
  run.directions = [...directionStats.values()].sort(
    (a, b) =>
      tePhases.indexOf(a.phase) - tePhases.indexOf(b.phase) ||
      (a.direction < b.direction ? -1 : Number(a.direction > b.direction)),
  );
  if (run.rows.every(({ status }) => status === "delivered")) run.duration = step - firstArrival;
  return run;
}

export function compareTensorExpert(raw: TESource): TEComparison {
  const source = readTensorExpertSource(raw);
  const runs = tensorExpertPlans(source).map((plan) => {
    const iterator = simulate(source, plan, false);
    for (;;) {
      const event = iterator.next();
      if (event.done) return event.value;
    }
  });
  return { source, runs };
}

async function pauseForProgress(progress: Promise<void>, signal: AbortSignal | undefined) {
  if (!signal) return progress;
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    await Promise.race([progress, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function compareTensorExpertAsync(
  raw: TESource,
  options: TEOptions = {},
): Promise<TEComparison> {
  const { progress, signal, stages = false } = options;
  signal?.throwIfAborted();
  const source = readTensorExpertSource(raw);
  const runs: TERun[] = [];
  let boundaries = 0;
  for (const plan of tensorExpertPlans(source)) {
    const iterator = simulate(source, plan, stages);
    for (;;) {
      signal?.throwIfAborted();
      const event = iterator.next();
      if (event.done) {
        runs.push(event.value);
        break;
      }
      if (boundaries++ % 32 === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        signal?.throwIfAborted();
      }
      const pause = progress?.(event.value);
      if (pause) await pauseForProgress(pause, signal);
    }
  }
  return { source, runs };
}

export function observeTensorExpert(
  source: TESource,
  run: TERun,
  round: number,
  layer: number,
): TELayer {
  if (!Number.isSafeInteger(round) || round < 1 || !Number.isSafeInteger(layer) || layer < 1) {
    throw new RangeError("TP+EP round and layer must be positive integers");
  }
  const selected = run.rounds[round - 1];
  const start = selected?.layers[layer - 1];
  if (start === undefined) throw new RangeError(`No started TP+EP round ${round} layer ${layer}`);
  const timeline = makeLayer(
    layerContext(source, run.plan),
    round,
    layer,
    start,
    selected.active.map((item) => ({ ...item })),
  );
  if (timeline.end <= selected.end) return timeline;

  // Preserve planned packet intervals for the interrupted stage so the
  // observer can reconstruct partial service at the actual layer cutoff.
  return {
    ...timeline,
    end: selected.end,
    stages: timeline.stages.filter((stage) => stage.start < selected.end),
  };
}
