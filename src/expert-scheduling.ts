import {
  type ExpertPacket,
  expertDispatchGroups,
  expertExecutionOrder,
  expertPackets,
  expertTransferredBytes,
  restoreExpertResults,
} from "./expert-exchange.ts";
import { expertDirection, expertPlans, readExpertSource } from "./expert-source.ts";
import type {
  ExpertColumn,
  ExpertComparison,
  ExpertDirection,
  ExpertMessage,
  ExpertObservation,
  ExpertPhase,
  ExpertPlan,
  ExpertRow,
  ExpertRun,
  ExpertSource,
  ExpertTicket,
} from "./expert-types.ts";

type RequestState = {
  index: number;
  row: ExpertRow;
  logical: number;
  planned: number;
  home: number;
  bytes: number;
  terminal: boolean;
};

type Exchange = {
  tickets: ExpertTicket[];
  groups: number[][][];
  execution: number[][];
  packets: ExpertPacket[];
  returned: number[];
};

type PhasePoint = { layer: number; phase: ExpertPhase };
type Work = PhasePoint & {
  round: number;
  start: number;
  end: number;
  exchange: Exchange | null;
  packets: ExpertPacket[];
  jobs: { cost: number; count: number; done: number }[];
};

type Replay = {
  step?: number;
  point?: PhasePoint & { request: string; token: number };
  observation?: ExpertObservation;
  match?: number;
};

function emptyRun(plan: ExpertPlan): ExpertRun {
  return {
    plan,
    rows: [],
    ranks: [],
    directions: [],
    firstToken: null,
    firstDelivery: null,
    lastDelivery: null,
    end: null,
    sent: 0,
    remote: 0,
    messages: 0,
    rounds: 0,
    local: 0,
    choices: 0,
    hits: [],
    times: { common: 0, dispatch: 0, compute: 0, combine: 0, merge: 0, idle: 0 },
    landmarks: {
      layer: null,
      packet: null,
      contention: null,
      skew: null,
      delivery: null,
      fault: null,
    },
  };
}

function isExchange(phase: ExpertPhase): phase is ExpertMessage["phase"] {
  return phase === "dispatch" || phase === "combine";
}

export type ExpertPlanHooks = {
  select: (ticket: Omit<ExpertTicket, "owner">, assigned: readonly number[]) => number;
  assigned?: (ticket: ExpertTicket, step: number) => void;
  computed?: (ticket: ExpertTicket) => void;
  deliveredRound?: () => void;
};

function* simulate(
  source: ExpertSource,
  plan: ExpertPlan,
  replay?: Replay,
  hooks?: ExpertPlanHooks,
): Generator<void, ExpertRun> {
  const run = emptyRun(plan);
  const { settings } = source;
  const { cards, vector } = plan;
  const { layers, moe } = source.model.definition;
  if (!moe) throw new Error("Expert scheduling requires MoE metadata");
  run.hits = Array.from({ length: moe.routedExperts }, () => 0);
  if (plan.blockers.length > 0) return run;

  const expertLayers = new Set(settings.layers);
  const overrides = new Map(
    settings.overrides.map((item) => [`${item.request}/${item.token}/${item.layer}`, item.choices]),
  );
  const rowOrder = new Map(settings.requests.map(({ id }, index) => [id, index]));
  const owners: number[] = [];
  for (const card of cards) {
    for (const expert of card.experts) owners[expert] = card.rank;
  }

  const residentBytes = cards.map(({ weight, buffer }) => weight + buffer);
  const usage = [...residentBytes];
  const directionStats = new Map<string, ExpertDirection>();
  const directions = cards.map((from) =>
    cards.map((to) => ({
      direction: from === to ? "" : expertDirection(from, to),
      link: settings.links.find(
        (link) =>
          link.enabled &&
          link.from === from.node &&
          link.to === to.node &&
          link.fromGpu === (from.node === to.node ? from.gpu : null) &&
          link.toGpu === (from.node === to.node ? to.gpu : null),
      ),
    })),
  );

  const plansByRequest = new Map(plan.requests.map((request) => [request.id, request]));
  const requests = settings.requests.map((request, index): RequestState => {
    const budget = plansByRequest.get(request.id);
    if (budget === undefined) throw new Error(`Missing expert request plan for ${request.id}`);
    return {
      index,
      row: {
        id: request.id,
        arrival: request.arrivalStep,
        start: null,
        end: -1,
        status: "rejected",
        reason: null,
        outputs: [],
      },
      logical: request.inputTokens + request.outputTokens,
      planned: request.outputTokens,
      home: budget.home,
      bytes: budget.bytes,
      terminal: false,
    };
  });
  const arrivals = [...requests].sort((a, b) => a.row.arrival - b.row.arrival || a.index - b.index);
  const active: RequestState[] = [];
  const entry: RequestState[] = [];
  const firstOffline = Math.min(...settings.offline.map(({ step }) => step));
  let arrivalIndex = 0;
  let remaining = requests.length;
  let viable = true;
  let resident = true;
  let round = 0;
  let skewMaximum = 0;
  let skewTotal = 1;
  let step = 0;
  let previous: number | null = null;
  let action = 0;
  let pending: PhasePoint | null = null;
  let work: Work | null = null;
  let display: Work | null = null;
  let events: ExpertObservation["events"] = [];

  run.rows = requests.map(({ row }) => row);
  run.ranks = cards.map(({ rank }) => ({
    rank,
    peak: residentBytes[rank],
    peakStep: 0,
    peakOrder: 0,
    peakRequests: [],
    busy: 0,
    wait: 0,
    choices: 0,
  }));

  function emit(type: string, detail: string | (() => string) = ""): number {
    const order = action++;
    if (replay?.step === step) {
      events.push({ order, type, detail: typeof detail === "string" ? detail : detail() });
    }
    return order;
  }

  function terminal(
    request: RequestState,
    status: ExpertRow["status"],
    reason: string | null,
  ): void {
    const { row } = request;
    request.terminal = true;
    row.status = status;
    row.reason = reason;
    row.end = step;
    remaining--;
    emit(status, () => [row.id, reason].filter(Boolean).join(" "));
    if (row.start !== null) {
      usage[request.home] -= request.bytes;
      emit("release", row.id);
    }
    if (status === "delivered") {
      run.firstDelivery ??= step;
      run.lastDelivery = step;
    }
  }

  function unload(): void {
    if (!resident) return;
    resident = false;
    for (const [rank, bytes] of residentBytes.entries()) usage[rank] -= bytes;
    emit("unload");
    if (usage.some((bytes) => bytes !== 0))
      throw new Error("Expert resources remained after unload");
  }

  function deliverRound(): void {
    hooks?.deliveredRound?.();
    for (const request of active) {
      request.row.outputs.push(step);
      emit("token", () => `${request.row.id}/${request.row.outputs.length}`);
      run.firstToken ??= step;
      run.landmarks.delivery = step;
      if (request.row.outputs.length === request.planned) terminal(request, "delivered", null);
    }
    for (let index = active.length - 1; index >= 0; index--) {
      if (active[index].terminal) active.splice(index, 1);
    }
    emit("round-complete", () => String(round));
  }

  function arrive(request: RequestState): void {
    emit("arrival", request.row.id);
    if (!viable) {
      terminal(request, "rejected", "expert-offline");
      return;
    }
    const context = Math.max(0, request.logical - settings.context);
    const memory = Math.max(
      0,
      request.bytes - (cards[request.home].available - residentBytes[request.home]),
    );
    if (context || memory) {
      emit("permanent-shortage", () =>
        [
          request.row.id,
          context ? `context: +${context}` : "",
          memory ? `memory: Rank ${request.home} +${memory} B` : "",
        ]
          .filter(Boolean)
          .join(", "),
      );
      terminal(request, "rejected", context > 0 ? "context" : "alone-memory");
    } else {
      entry.push(request);
    }
  }

  function memoryShortage(request: RequestState): number {
    return Math.max(0, request.bytes - (cards[request.home].available - usage[request.home]));
  }

  function admit(): void {
    while (entry.length > 0) {
      const request = entry[0];
      if (active.length >= settings.window || memoryShortage(request) > 0) break;
      entry.shift();
      request.row.start = step;
      active.push(request);
      active.sort((a, b) => a.index - b.index);
      usage[request.home] += request.bytes;
      const admitted = emit("admitted", request.row.id);
      const rank = run.ranks[request.home];
      if (usage[request.home] <= rank.peak) continue;
      rank.peak = usage[request.home];
      rank.peakStep = step;
      rank.peakOrder = admitted;
      rank.peakRequests = active
        .filter(({ home }) => home === request.home)
        .map(({ row }) => row.id);
    }
  }

  function buildExchange(layer: number): Exchange {
    const tickets: ExpertTicket[] = [];
    const assigned = cards.map(() => 0);
    for (const { index, row, home } of active) {
      const token = row.outputs.length + 1;
      const choices =
        overrides.get(`${row.id}/${token}/${layer}`) ?? settings.requests[index].choices;
      for (const [choice, { expert, weight }] of choices.entries()) {
        const requestTicket = {
          request: row.id,
          token,
          layer,
          choice: choice + 1,
          expert,
          weight,
          home,
        };
        const owner = hooks
          ? hooks.select(requestTicket, assigned)
          : plan.column === "replica"
            ? home
            : owners[expert];
        if (owner === undefined || !cards[owner]?.experts.includes(expert))
          throw new Error(`Missing owner of expert ${expert}`);
        const ticket = { ...requestTicket, owner };
        assigned[owner]++;
        tickets.push(ticket);
        hooks?.assigned?.(ticket, step);
        run.hits[expert]++;
        run.ranks[owner].choices++;
        run.choices++;
        if (owner === home) run.local++;
      }
    }
    run.landmarks.layer ??= step;
    return {
      tickets,
      groups: expertDispatchGroups(tickets, cards.length),
      execution: expertExecutionOrder(tickets, cards.length, rowOrder),
      packets: [],
      returned: [],
    };
  }

  function statsFor(packet: ExpertPacket): ExpertDirection {
    const { phase, direction, sender, receiver } = packet.message;
    const key = `${phase}/${direction}`;
    const previous = directionStats.get(key);
    if (previous) return previous;
    const stats: ExpertDirection = {
      direction,
      phase,
      remote: cards[sender].node !== cards[receiver].node,
      sent: 0,
      busy: 0,
      queued: 0,
      messages: 0,
      completed: 0,
    };
    directionStats.set(key, stats);
    return stats;
  }

  function startPackets({ packets }: Work): void {
    for (const packet of packets) {
      if (packet.start !== step) continue;
      const { message } = packet;
      message.start = step;
      const stats = statsFor(packet);
      stats.queued += step - message.ready;
      stats.messages++;
      run.messages++;
      run.landmarks.packet ??= step;
      emit(
        `${message.phase}-start`,
        () => `R${message.sender} -> R${message.receiver} ${message.bytes} B`,
      );
    }
  }

  function settlePacket(packet: ExpertPacket, complete: boolean): void {
    const { message } = packet;
    if (message.start === null) return;
    message.end = step;
    message.complete = complete;
    message.sent = expertTransferredBytes(packet, step);
    const stats = statsFor(packet);
    stats.sent += message.sent;
    stats.busy += step - message.start;
    stats.completed += Number(complete);
    run.sent += message.sent;
    if (stats.remote) run.remote += message.sent;
    emit(
      `${message.phase}-${complete ? "complete" : "cancel"}`,
      () => `R${message.sender} -> R${message.receiver} ${message.sent}/${message.bytes} B`,
    );
  }

  function accountCompute(current: Work): void {
    const elapsed = step - current.start;
    for (const [rank, { cost, count }] of current.jobs.entries()) {
      const served = Math.min(cost * count, elapsed);
      run.ranks[rank].busy += served;
      run.ranks[rank].wait += elapsed - served;
    }
  }

  function nextLayer(layer: number): void {
    emit("layer-complete", () => String(layer));
    if (layer === layers) deliverRound();
    else pending = { layer: layer + 1, phase: "common" };
  }

  function finishPhase(current: Work): void {
    const { layer, phase } = current;
    work = null;
    emit("phase-complete", () => `${current.round}/${layer} ${phase}`);
    if (phase === "common") {
      if (expertLayers.has(layer)) pending = { layer, phase: "dispatch" };
      else nextLayer(layer);
    } else if (phase === "merge") {
      nextLayer(layer);
    } else {
      const next = { dispatch: "compute", compute: "combine", combine: "merge" } as const;
      pending = { layer, phase: next[phase] };
    }
  }

  function settle(current: Work): void {
    const { start, end, phase, exchange, packets, jobs } = current;
    for (const packet of packets) {
      if (packet.finish !== step) continue;
      settlePacket(packet, true);
      if (phase === "combine") exchange?.returned.push(...packet.message.tickets);
    }
    for (const [rank, job] of jobs.entries()) {
      if (job.done >= job.count || start + (job.done + 1) * job.cost !== step) continue;
      if (phase === "compute" && exchange?.execution) {
        const ticket = exchange.execution[rank][job.done];
        hooks?.computed?.(exchange.tickets[ticket]);
        if (exchange.tickets[ticket].home === rank) exchange.returned.push(ticket);
      }
      job.done++;
      emit("compute-item-complete", () => `${phase} R${rank} #${job.done}`);
    }
    if (end === step) {
      accountCompute(current);
      finishPhase(current);
    }
  }

  function stop(): void {
    viable = false;
    run.landmarks.fault = step;
    const targets = settings.offline
      .filter((fault) => fault.step === step)
      .map(({ node, gpu }) => `${node}/${gpu ?? "*"}`);
    emit("offline", targets.join(", "));
    if (work !== null) {
      accountCompute(work);
      for (const packet of work.packets) {
        if (packet.message.start !== null && packet.message.end === null)
          settlePacket(packet, false);
        if (packet.message.start === null) {
          emit(
            `${packet.message.phase}-queue-cancel`,
            () => `R${packet.message.sender} -> R${packet.message.receiver}`,
          );
        }
      }
    }
    for (const request of active) {
      emit(
        "discarded",
        () =>
          `${request.row.id}/${request.row.outputs.length + 1} layer ${display?.layer ?? 1} ${display?.phase ?? "common"}`,
      );
      terminal(request, "failed", "expert-offline");
    }
    active.length = 0;
    for (const request of entry) terminal(request, "rejected", "expert-offline");
    entry.length = 0;
    pending = null;
    work = null;
    unload();
  }

  function startPhase({ layer, phase }: PhasePoint): Work {
    const exchange =
      phase === "common"
        ? null
        : phase === "dispatch"
          ? buildExchange(layer)
          : (display?.exchange ?? null);
    if (phase !== "common" && !exchange) throw new Error(`Missing expert exchange for ${phase}`);
    const current: Work = {
      round,
      layer,
      phase,
      start: step,
      end: step,
      exchange,
      packets: [],
      jobs: [],
    };
    emit("phase-start", () => `${round}/${layer} ${phase}`);
    const point = replay?.point;
    if (
      replay &&
      point?.phase === phase &&
      point.layer === layer &&
      active.some(({ row }) => row.id === point.request && row.outputs.length + 1 === point.token)
    ) {
      replay.match = step;
    }
    if (exchange && isExchange(phase)) {
      current.packets = expertPackets(
        exchange.groups,
        phase,
        step,
        vector,
        exchange.packets.length,
        (sender, receiver) => {
          const { direction, link } = directions[sender][receiver];
          if (!link) throw new Error(`Missing prechecked expert direction ${direction}`);
          return { direction, link };
        },
      );
      for (const packet of current.packets) {
        current.end = Math.max(current.end, packet.finish);
        if (packet.message.previous !== null) run.landmarks.contention ??= step;
        emit(
          `${phase}-ready`,
          () =>
            `R${packet.message.sender} -> R${packet.message.receiver} ${packet.message.bytes} B`,
        );
      }
      exchange.packets.push(...current.packets);
    } else {
      if (exchange && phase === "merge") {
        restoreExpertResults(
          exchange.tickets,
          exchange.returned.map((index) => ({ ticket: exchange.tickets[index], value: index })),
        );
      }
      const counts = cards.map(() => 0);
      for (const { home } of active) counts[home]++;
      const cost =
        phase === "compute"
          ? settings.compute
          : phase === "merge"
            ? settings.merge
            : settings.common;
      current.jobs = cards.map(({ rank, multiplier }) => ({
        cost: cost * multiplier,
        count:
          exchange?.execution && phase === "compute"
            ? exchange.execution[rank].length
            : counts[rank],
        done: 0,
      }));
      for (const job of current.jobs)
        current.end = Math.max(current.end, step + job.cost * job.count);
      if (phase === "compute") {
        const maximum = Math.max(...current.jobs.map(({ count }) => count));
        const total = current.jobs.reduce((sum, { count }) => sum + count, 0);
        if (maximum * skewTotal > skewMaximum * total) {
          skewMaximum = maximum;
          skewTotal = total;
          run.landmarks.skew = step;
        }
      }
    }
    display = current;
    return current;
  }

  function nextBoundary(current: Work): number {
    let next = current.end;
    for (const packet of current.packets) {
      if (packet.start > step) next = Math.min(next, packet.start);
      if (packet.finish > step) next = Math.min(next, packet.finish);
    }
    for (const { cost, count, done } of current.jobs) {
      if (done < count) next = Math.min(next, current.start + (done + 1) * cost);
    }
    return next;
  }

  function snapshot(next: number | null): void {
    const at = replay?.step;
    if (at === undefined || !replay) return;
    const state =
      work ?? (at === run.landmarks.fault || (viable && at === display?.end) ? display : null);
    const exchange = state?.exchange;
    replay.observation = {
      step: at,
      previous: at === step ? previous : step,
      next,
      events: at === step ? events : [],
      round: state?.round ?? null,
      layer: state?.layer ?? null,
      phase: state?.phase ?? null,
      since: state?.start ?? null,
      active: active.map(({ row }) => ({ request: row.id, token: row.outputs.length + 1 })),
      entry: entry.map((request, index) => {
        const shortage = memoryShortage(request);
        return {
          request: request.row.id,
          reason: [
            work ? "round" : "",
            active.length >= settings.window ? "window" : "",
            shortage ? `memory: Rank ${request.home} +${shortage} B` : "",
            index > 0 ? `fifo: ${entry[0].row.id}` : "",
          ]
            .filter(Boolean)
            .join(", "),
        };
      }),
      terminals: requests
        .filter(({ terminal }) => terminal)
        .map(({ row }) => ({
          request: row.id,
          status: row.status,
          step: row.end,
        })),
      tickets: exchange?.tickets ?? [],
      matrix: exchange?.groups.map((byOwner) => byOwner.map(({ length }) => length)) ?? [],
      messages:
        exchange?.packets.map((packet) => ({
          ...packet.message,
          sent:
            packet.message.end === null ? expertTransferredBytes(packet, at) : packet.message.sent,
        })) ?? [],
      execution: exchange?.execution ?? [],
    };
  }

  emit("resident");
  for (;;) {
    if (work) settle(work);
    if (viable && remaining > 0 && step === firstOffline) stop();
    while (arrivals[arrivalIndex]?.row.arrival === step) arrive(arrivals[arrivalIndex++]);
    if (remaining === 0) {
      unload();
      run.end = step;
      if (replay?.step === step) snapshot(null);
      break;
    }

    if (viable && work === null && pending === null) {
      admit();
      if (active.length > 0) {
        round++;
        run.rounds++;
        emit("round-start", () => String(round));
        pending = { layer: 1, phase: "common" };
      }
    }
    while (pending !== null) {
      const point: PhasePoint = pending;
      pending = null;
      const current = startPhase(point);
      if (current.end === step) finishPhase(current);
      else work = current;
    }
    if (work) startPackets(work);
    if (replay?.match !== undefined) return run;

    const next: number = Math.min(
      arrivals[arrivalIndex]?.row.arrival ?? Infinity,
      viable ? firstOffline : Infinity,
      work ? nextBoundary(work) : Infinity,
    );
    if (!Number.isSafeInteger(next) || next <= step || next > plan.bound) {
      throw new Error(
        `Expert column ${plan.column} cannot progress after step ${step}: next ${next}`,
      );
    }
    if (replay?.step !== undefined && replay.step < next) {
      snapshot(next);
      return run;
    }
    run.times[work?.phase ?? "idle"] += next - step;
    previous = step;
    step = next;
    action = 0;
    events = [];
    yield;
  }

  run.directions = [...directionStats.values()].sort(
    (a, b) =>
      Number(a.phase === "combine") - Number(b.phase === "combine") ||
      (a.direction < b.direction ? -1 : Number(a.direction > b.direction)),
  );
  return run;
}

function finish(iterator: Generator<void, ExpertRun>): ExpertRun {
  for (;;) {
    const event = iterator.next();
    if (event.done) return event.value;
  }
}

async function finishAsync(
  iterator: Generator<void, ExpertRun>,
  cancelled: () => boolean,
): Promise<ExpertRun | null> {
  for (;;) {
    if (cancelled()) return null;
    let event = iterator.next();
    for (let i = 1; i < 2048 && !event.done; i++) event = iterator.next();
    if (cancelled()) return null;
    if (event.done) return event.value;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

function validateObservationStep(step: number, end: number) {
  if (!Number.isSafeInteger(step) || step < 0 || step > end)
    throw new RangeError(`Expert step must be an integer between 0 and ${end}`);
}

export function compareExpert(raw: ExpertSource): ExpertComparison {
  const source = readExpertSource(raw);
  return { source, runs: expertPlans(source).map((plan) => finish(simulate(source, plan))) };
}

export async function compareExpertAsync(
  raw: ExpertSource,
  cancelled: () => boolean,
): Promise<ExpertComparison | null> {
  if (cancelled()) return null;
  const source = readExpertSource(raw);
  const runs: ExpertRun[] = [];
  for (const plan of expertPlans(source)) {
    const iterator = simulate(source, plan);
    for (;;) {
      let event = iterator.next();
      for (let count = 1; count < 2048 && !event.done; count++) event = iterator.next();
      if (cancelled()) return null;
      if (event.done) {
        runs.push(event.value);
        break;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (cancelled()) return null;
    }
  }
  return { source, runs };
}

export function observeExpert(
  comparison: ExpertComparison,
  column: ExpertColumn,
  step: number,
): ExpertObservation {
  const run = comparison.runs.find(({ plan }) => plan.column === column);
  if (run?.end == null) throw new RangeError(`Expert column ${column} has no simulation timeline`);
  validateObservationStep(step, run.end);
  const replay: Replay = { step };
  finish(simulate(comparison.source, run.plan, replay));
  if (!replay.observation)
    throw new Error(`Missing expert observation for ${column} at step ${step}`);
  return replay.observation;
}

export function locateExpert(
  comparison: ExpertComparison,
  column: ExpertColumn,
  request: string,
  token: number,
  layer: number,
  phase: ExpertPhase,
): number | null {
  const run = comparison.runs.find(({ plan }) => plan.column === column);
  if (run?.end == null) return null;
  const replay: Replay = { point: { request, token, layer, phase } };
  finish(simulate(comparison.source, run.plan, replay));
  return replay.match ?? null;
}

/** Same event scheduler with a validated static placement and one selected owner per ticket. */
export function simulateExpertPlan(
  source: ExpertSource,
  plan: ExpertPlan,
  hooks: ExpertPlanHooks,
): ExpertRun {
  return finish(simulate(source, plan, undefined, hooks));
}

export function simulateExpertPlanAsync(
  source: ExpertSource,
  plan: ExpertPlan,
  hooks: ExpertPlanHooks,
  cancelled: () => boolean,
): Promise<ExpertRun | null> {
  return finishAsync(simulate(source, plan, undefined, hooks), cancelled);
}

function balanceObservation(replay: Replay): ExpertObservation {
  if (!replay.observation) throw Error("Missing balance observation");
  return replay.observation;
}

export function observeExpertPlan(
  source: ExpertSource,
  plan: ExpertPlan,
  hooks: ExpertPlanHooks,
  step: number,
  end: number,
): ExpertObservation {
  validateObservationStep(step, end);
  const replay: Replay = { step };
  finish(simulate(source, plan, replay, hooks));
  return balanceObservation(replay);
}

export async function observeExpertPlanAsync(
  source: ExpertSource,
  plan: ExpertPlan,
  hooks: ExpertPlanHooks,
  step: number,
  end: number,
  cancelled: () => boolean,
): Promise<ExpertObservation | null> {
  if (cancelled()) return null;
  validateObservationStep(step, end);
  const replay: Replay = { step };
  const completed = await finishAsync(simulate(source, plan, replay, hooks), cancelled);
  return completed && !cancelled() ? balanceObservation(replay) : null;
}

export function locateExpertPlan(
  source: ExpertSource,
  plan: ExpertPlan,
  hooks: ExpertPlanHooks,
  request: string,
  token: number,
  layer: number,
  phase: ExpertPhase,
): number | null {
  if (plan.blockers.length) return null;
  const replay: Replay = { point: { request, token, layer, phase } };
  finish(simulate(source, plan, replay, hooks));
  return replay.match ?? null;
}

export async function locateExpertPlanAsync(
  source: ExpertSource,
  plan: ExpertPlan,
  hooks: ExpertPlanHooks,
  request: string,
  token: number,
  layer: number,
  phase: ExpertPhase,
  cancelled: () => boolean,
): Promise<number | null> {
  if (plan.blockers.length) return null;
  const replay: Replay = { point: { request, token, layer, phase } };
  const completed = await finishAsync(simulate(source, plan, replay, hooks), cancelled);
  return completed && !cancelled() ? (replay.match ?? null) : null;
}
