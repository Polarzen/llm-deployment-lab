import {
  type BalanceColumn,
  type BalancePlan,
  type BalanceSource,
  balancePlans,
  enabledBalanceDirections,
  fixedBalancePlan,
  type ReplicationPlan,
  reachableRanks,
  replicaWeight,
} from "./expert-replication.ts";
import {
  type ExpertPlanHooks,
  locateExpertPlan,
  locateExpertPlanAsync,
  observeExpertPlan,
  observeExpertPlanAsync,
  simulateExpertPlan,
  simulateExpertPlanAsync,
} from "./expert-scheduling.ts";
import { expertDirection } from "./expert-source.ts";
import type {
  ExpertObservation,
  ExpertPhase,
  ExpertRun,
  ExpertSource,
  ExpertTicket,
} from "./expert-types.ts";

type ChoiceInput = Omit<ExpertTicket, "owner">;
export type BalanceCandidate = {
  rank: number;
  primary: boolean;
  locality: number;
  prefix: number;
  projected: number;
  key: number[];
  missing: ("dispatch" | "combine")[];
};
export type BalanceDecision = {
  ticket: ExpertTicket;
  primary: number;
  candidates: BalanceCandidate[];
};
export type ExpertShare = {
  expert: number;
  rank: number;
  primary: boolean;
  assigned: number;
  computed: number;
  delivered: number;
};
export type BalanceChoicePoint = {
  request: string;
  token: number;
  layer: number;
  choice: number;
  step: number;
  owner: number;
};
export type BalanceDivergence = { local: BalanceChoicePoint; balanced: BalanceChoicePoint };
export type BalanceRun = {
  column: BalanceColumn;
  layout: BalancePlan;
  result: ExpertRun;
  shares: ExpertShare[];
  extraBytes: string;
  unusedExtraBytes: string;
  firstMultiple: BalanceChoicePoint | null;
  peakImbalance?: { step: number; layer: number; work: number[] };
};
export type BalanceComparison = {
  source: BalanceSource;
  automatic: ReplicationPlan;
  runs: BalanceRun[];
  firstDifference: BalanceDivergence | null;
};

function compareKey(a: readonly number[], b: readonly number[]) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function chooser(source: ExpertSource, layout: BalancePlan) {
  const members = source.settings.members;
  const links = enabledBalanceDirections(source);
  const placements = layout.primary.map((_, expert) =>
    layout.plan.cards.flatMap((card) => (card.experts.includes(expert) ? [card.rank] : [])),
  );
  const reachable = members.map((_, home) =>
    placements.map((hosts) => reachableRanks(source, hosts, home, links)),
  );
  const details = members.map((_, home) =>
    placements.map((hosts, expert) =>
      hosts.map((rank) => {
        const primary = layout.primary[expert] === rank;
        const locality = rank === home ? 0 : members[home].node === members[rank].node ? 1 : 2;
        const missing: BalanceCandidate["missing"] = [];
        if (rank !== home) {
          if (!links.has(expertDirection(members[home], members[rank]))) missing.push("dispatch");
          if (!links.has(expertDirection(members[rank], members[home]))) missing.push("combine");
        }
        return { rank, primary, locality, missing };
      }),
    ),
  );
  const balanced = layout.column === "auto-balanced" || layout.column === "manual-balanced";
  const key = (ticket: ChoiceInput, rank: number, assigned: readonly number[]) => {
    const locality =
      ticket.home === rank ? 0 : members[ticket.home].node === members[rank].node ? 1 : 2;
    const primary = Number(layout.primary[ticket.expert] !== rank);
    return [
      ...(balanced
        ? [(assigned[rank] + 1) * source.settings.compute * members[rank].multiplier]
        : []),
      locality,
      primary,
      rank,
    ];
  };
  function select(ticket: ChoiceInput, assigned: readonly number[]) {
    const candidates = reachable[ticket.home][ticket.expert];
    let selected = candidates[0];
    if (selected === undefined) throw Error(`No reachable holder for E${ticket.expert}`);
    for (const rank of candidates.slice(1)) {
      if (compareKey(key(ticket, rank, assigned), key(ticket, selected, assigned)) < 0)
        selected = rank;
    }
    return selected;
  }
  function describe(ticket: ExpertTicket, assigned: readonly number[]): BalanceDecision {
    const candidates = details[ticket.home][ticket.expert].map((item) => {
      const { rank } = item;
      return {
        ...item,
        prefix: assigned[rank],
        projected: (assigned[rank] + 1) * source.settings.compute * members[rank].multiplier,
        key: key(ticket, rank, assigned),
      };
    });
    if (select(ticket, assigned) !== ticket.owner) throw Error("Balance replay decision mismatch");
    return { ticket, primary: layout.primary[ticket.expert], candidates };
  }
  return {
    select,
    describe,
    count: (ticket: ChoiceInput) => reachable[ticket.home][ticket.expert].length,
  };
}

function trackLayerWork(source: ExpertSource) {
  const costs = source.settings.members.map(
    ({ multiplier }) => source.settings.compute * multiplier,
  );
  const work = costs.map(() => 0);
  let current: { step: number; layer: number } | null = null;
  let peak: BalanceRun["peakImbalance"];
  let peakMax = 0n;
  let peakTotal = 1n;

  function settle() {
    if (!current) return;
    const max = BigInt(Math.max(...work));
    const total = BigInt(work.reduce((sum, value) => sum + value, 0));
    if (max * peakTotal > peakMax * total) {
      peak = { ...current, work: [...work] };
      peakMax = max;
      peakTotal = total;
    }
  }

  return {
    assigned({ layer, owner }: ExpertTicket, step: number) {
      if (current?.step !== step) {
        settle();
        current = { step, layer };
        work.fill(0);
      }
      work[owner] += costs[owner];
    },
    finish() {
      settle();
      return peak;
    },
  };
}

function ledger(
  source: ExpertSource,
  layout: BalancePlan,
  observe?: (point: BalanceChoicePoint) => void,
  captureLayerWork = false,
) {
  const { select, count } = chooser(source, layout);
  const layerWork = captureLayerWork ? trackLayerWork(source) : undefined;
  let firstMultiple: BalanceChoicePoint | null = null;
  const shares: ExpertShare[] = layout.plan.cards
    .flatMap((card) =>
      card.experts.map((expert) => ({
        expert,
        rank: card.rank,
        primary: layout.primary[expert] === card.rank,
        assigned: 0,
        computed: 0,
        delivered: 0,
      })),
    )
    .sort((a, b) => a.expert - b.expert || a.rank - b.rank);
  const index = new Map(shares.map((s) => [`${s.expert}/${s.rank}`, s]));
  const round = new Map<ExpertShare, number>();
  function share(ticket: ExpertTicket) {
    const row = index.get(`${ticket.expert}/${ticket.owner}`);
    if (!row) throw Error("Balance allocation without physical weight");
    return row;
  }
  const hooks: ExpertPlanHooks = {
    select,
    assigned(ticket, step) {
      const { request, token, layer, choice, owner } = ticket;
      const point = { request, token, layer, choice, owner, step };
      if (firstMultiple === null && count(ticket) > 1) firstMultiple = point;
      observe?.(point);
      layerWork?.assigned(ticket, step);
      const row = share(ticket);
      row.assigned++;
      round.set(row, (round.get(row) ?? 0) + 1);
    },
    computed(ticket) {
      share(ticket).computed++;
    },
    deliveredRound() {
      for (const [row, count] of round) row.delivered += count;
      round.clear();
    },
  };
  function finish(result: ExpertRun): BalanceRun {
    for (const row of shares) {
      if (row.delivered > row.computed || row.computed > row.assigned)
        throw Error("Balance logical contribution conservation failed");
    }
    if (shares.reduce((sum, share) => sum + share.assigned, 0) !== result.choices)
      throw Error("Balance physical share conservation failed");
    const bytes = replicaWeight(source);
    const peakImbalance = layerWork?.finish();
    return {
      column: layout.column,
      layout,
      result,
      shares,
      firstMultiple,
      ...(peakImbalance && { peakImbalance }),
      extraBytes: String(bytes * BigInt(layout.copies.length)),
      unusedExtraBytes: String(
        bytes *
          BigInt(
            result.end === null
              ? 0
              : shares.filter((share) => !share.primary && share.assigned === 0).length,
          ),
      ),
    };
  }
  return { hooks, finish, shares };
}

export function trackBalanceChoices(source: ExpertSource) {
  const reference = new Map<string, BalanceChoicePoint>();
  const order = new Map(source.settings.requests.map((r, i) => [r.id, i]));
  const key = (p: BalanceChoicePoint) => JSON.stringify([p.request, p.token, p.layer, p.choice]);
  const coordinate = (p: BalanceChoicePoint) => [
    order.get(p.request) ?? 0,
    p.token,
    p.layer,
    p.choice,
  ];
  return {
    observeReference(point: BalanceChoicePoint) {
      reference.set(key(point), point);
    },
    comparison() {
      let first: BalanceDivergence | null = null;
      return {
        observe(point: BalanceChoicePoint) {
          const other = reference.get(key(point));
          if (
            other &&
            other.owner !== point.owner &&
            (!first || compareKey(coordinate(point), coordinate(first.balanced)) < 0)
          )
            first = { local: other, balanced: point };
        },
        result: () => first,
      };
    },
  };
}

function trackDivergence(source: ExpertSource) {
  const tracking = trackBalanceChoices(source);
  const comparison = tracking.comparison();
  return {
    observe(column: BalanceColumn) {
      if (column === "manual-local") return tracking.observeReference;
      if (column === "manual-balanced") return comparison.observe;
      return undefined;
    },
    result: comparison.result,
  };
}

export function runFixedBalance(
  source: BalanceSource,
  observe?: (point: BalanceChoicePoint) => void,
): BalanceRun {
  const layout = fixedBalancePlan(source);
  const state = ledger(source.source, layout, observe, true);
  return state.finish(simulateExpertPlan(source.source, layout.plan, state.hooks));
}

export async function runFixedBalanceAsync(
  source: BalanceSource,
  cancelled: () => boolean,
  observe?: (point: BalanceChoicePoint) => void,
): Promise<BalanceRun | null> {
  if (cancelled()) return null;
  const layout = fixedBalancePlan(source);
  const state = ledger(source.source, layout, observe, true);
  const result = await simulateExpertPlanAsync(source.source, layout.plan, state.hooks, cancelled);
  return result && !cancelled() ? state.finish(result) : null;
}

export function compareBalance(raw: BalanceSource): BalanceComparison {
  const { source, automatic, plans } = balancePlans(raw);
  const tracking = trackDivergence(source.source);
  const runs = plans.map((layout) => {
    const state = ledger(source.source, layout, tracking.observe(layout.column));
    return state.finish(simulateExpertPlan(source.source, layout.plan, state.hooks));
  });
  return { source, automatic, runs, firstDifference: tracking.result() };
}

export async function compareBalanceAsync(
  raw: BalanceSource,
  cancelled: () => boolean,
): Promise<BalanceComparison | null> {
  if (cancelled()) return null;
  const { source, automatic, plans } = balancePlans(raw);
  const runs: BalanceRun[] = [];
  const tracking = trackDivergence(source.source);
  for (const layout of plans) {
    const state = ledger(source.source, layout, tracking.observe(layout.column));
    const result = await simulateExpertPlanAsync(
      source.source,
      layout.plan,
      state.hooks,
      cancelled,
    );
    if (!result || cancelled()) return null;
    runs.push(state.finish(result));
  }
  return { source, automatic, runs, firstDifference: tracking.result() };
}

export function observeBalance(
  comparison: BalanceComparison,
  column: BalanceColumn,
  step: number,
): ExpertObservation & { decisions: BalanceDecision[] } {
  const run = comparison.runs.find((r) => r.column === column);
  if (!run) throw Error("Balance column has no timeline");
  const source = comparison.source.source;
  return observeBalanceTimeline(source, run, step, { select: chooser(source, run.layout).select });
}

export function observeBalanceRun(
  source: ExpertSource,
  run: BalanceRun,
  step: number,
): ExpertObservation & { decisions: BalanceDecision[]; shares: ExpertShare[] } {
  const { hooks, shares } = ledger(source, run.layout);
  return { ...observeBalanceTimeline(source, run, step, hooks), shares };
}

export async function observeBalanceRunAsync(
  source: ExpertSource,
  run: BalanceRun,
  step: number,
  cancelled: () => boolean,
): Promise<(ExpertObservation & { decisions: BalanceDecision[]; shares: ExpertShare[] }) | null> {
  if (cancelled()) return null;
  const { hooks, shares } = ledger(source, run.layout);
  const observation = await observeExpertPlanAsync(
    source,
    run.layout.plan,
    hooks,
    step,
    balanceTimelineEnd(run),
    cancelled,
  );
  return observation && !cancelled()
    ? { ...describeObservation(source, run.layout, observation), shares }
    : null;
}

function balanceTimelineEnd(run: BalanceRun): number {
  if (run.result.end === null) throw Error("Balance column has no timeline");
  return run.result.end;
}

function describeObservation(source: ExpertSource, layout: BalancePlan, obs: ExpertObservation) {
  return { ...obs, decisions: describeBalanceTickets(source, layout, obs.tickets) };
}

function observeBalanceTimeline(
  source: ExpertSource,
  run: BalanceRun,
  step: number,
  hooks: ExpertPlanHooks,
): ExpertObservation & { decisions: BalanceDecision[] } {
  const obs = observeExpertPlan(source, run.layout.plan, hooks, step, balanceTimelineEnd(run));
  return describeObservation(source, run.layout, obs);
}

export function locateBalance(
  comparison: BalanceComparison,
  column: BalanceColumn,
  request: string,
  token: number,
  layer: number,
  phase: ExpertPhase,
): number | null {
  const run = comparison.runs.find((r) => r.column === column);
  return run ? locateBalanceRun(comparison.source.source, run, request, token, layer, phase) : null;
}

export function locateBalanceRun(
  source: ExpertSource,
  run: BalanceRun,
  request: string,
  token: number,
  layer: number,
  phase: ExpertPhase,
): number | null {
  if (run.result.end === null) return null;
  return locateExpertPlan(
    source,
    run.layout.plan,
    { select: chooser(source, run.layout).select },
    request,
    token,
    layer,
    phase,
  );
}

export async function locateBalanceRunAsync(
  source: ExpertSource,
  run: BalanceRun,
  request: string,
  token: number,
  layer: number,
  phase: ExpertPhase,
  cancelled: () => boolean,
): Promise<number | null> {
  if (run.result.end === null || cancelled()) return null;
  return locateExpertPlanAsync(
    source,
    run.layout.plan,
    { select: chooser(source, run.layout).select },
    request,
    token,
    layer,
    phase,
    cancelled,
  );
}

export function describeBalanceTickets(
  source: ExpertSource,
  layout: BalancePlan,
  tickets: readonly ExpertTicket[],
): BalanceDecision[] {
  const selection = chooser(source, layout);
  const assigned = source.settings.members.map(() => 0);
  return tickets.map((ticket) => {
    const decision = selection.describe(ticket, assigned);
    assigned[ticket.owner]++;
    return decision;
  });
}

export function validateBalanceTickets(
  source: ExpertSource,
  layout: BalancePlan,
  tickets: readonly ExpertTicket[],
): void {
  const select = chooser(source, layout).select;
  const assigned = source.settings.members.map(() => 0);
  const order = new Map(source.settings.requests.map((r, i) => [r.id, i]));
  let priorRow = -1;
  let priorChoice = 0;
  for (const ticket of tickets) {
    const row = order.get(ticket.request);
    if (
      row === undefined ||
      row < priorRow ||
      (row === priorRow && ticket.choice !== priorChoice + 1) ||
      (row > priorRow && ticket.choice !== 1)
    )
      throw Error("balance: invalid logical selection order");
    if (select(ticket, assigned) !== ticket.owner)
      throw Error("balance: impossible selected replica");
    assigned[ticket.owner]++;
    priorRow = row;
    priorChoice = ticket.choice;
  }
}

export function completeBalanceEnd(run: BalanceRun): number | null {
  return run.result.rows.length > 0 && run.result.rows.every((row) => row.status === "delivered")
    ? run.result.end
    : null;
}

export function compareBalanceTiming(a: BalanceRun, b: BalanceRun) {
  const same =
    JSON.stringify(
      a.result.rows.filter((row) => row.status === "delivered").map((row) => row.id),
    ) ===
    JSON.stringify(b.result.rows.filter((row) => row.status === "delivered").map((row) => row.id));
  const phases = ["idle", "common", "dispatch", "compute", "combine", "merge"] as const;
  const comparable = completeBalanceEnd(a) !== null && completeBalanceEnd(b) !== null && same;
  const deltas = Object.fromEntries(
    phases.map((phase) => [phase, b.result.times[phase] - a.result.times[phase]]),
  );
  const elapsed =
    a.result.end === null || b.result.end === null ? null : b.result.end - a.result.end;
  if (elapsed !== null && Object.values(deltas).reduce((n, v) => n + v, 0) !== elapsed)
    throw Error("Balance wall clock difference mismatch");
  return {
    from: a.column,
    to: b.column,
    comparable,
    sameSuccessSet: same,
    elapsed,
    deltas,
    bytes: b.result.sent - a.result.sent,
    packets: b.result.messages - a.result.messages,
  };
}
