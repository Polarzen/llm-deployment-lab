import {
  type BalanceColumn,
  type BalancePlan,
  type BalanceSource,
  balancePlans,
  type ReplicationPlan,
  reachableRanks,
} from "./expert-replication.ts";
import {
  type ExpertPlanHooks,
  locateExpertPlan,
  observeExpertPlan,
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
export type BalanceRun = {
  column: BalanceColumn;
  layout: BalancePlan;
  result: ExpertRun;
  shares: ExpertShare[];
  extraBytes: string;
  unusedExtraBytes: string;
};
export type BalanceComparison = {
  source: BalanceSource;
  automatic: ReplicationPlan;
  runs: BalanceRun[];
};

function compareKey(a: readonly number[], b: readonly number[]) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function chooser(source: ExpertSource, layout: BalancePlan) {
  const members = source.settings.members;
  const links = new Set(
    source.settings.links
      .filter((link) => link.enabled)
      .map((link) => JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu])),
  );
  const placements = layout.primary.map((_, expert) =>
    layout.plan.cards.flatMap((card) => (card.experts.includes(expert) ? [card.rank] : [])),
  );
  const reachable = members.map((_, home) =>
    placements.map((hosts) => reachableRanks(source, hosts, home)),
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
  return { select, describe };
}

function ledger(source: ExpertSource, layout: BalancePlan) {
  const { select } = chooser(source, layout);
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
    assigned(ticket) {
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
    const moe = source.model.definition.moe;
    if (!moe) throw Error("Missing MoE metadata");
    const bytes = 2n * BigInt(moe.expertLayers) * BigInt(moe.parametersPerExpert);
    return {
      column: layout.column,
      layout,
      result,
      shares,
      extraBytes: String(bytes * BigInt(layout.copies.length)),
      unusedExtraBytes: String(
        bytes * BigInt(shares.filter((share) => !share.primary && share.assigned === 0).length),
      ),
    };
  }
  return { hooks, finish };
}

export function compareBalance(raw: BalanceSource): BalanceComparison {
  const { source, automatic, plans } = balancePlans(raw);
  const runs = plans.map((layout) => {
    const state = ledger(source.source, layout);
    return state.finish(simulateExpertPlan(source.source, layout.plan, state.hooks));
  });
  return { source, automatic, runs };
}

export async function compareBalanceAsync(
  raw: BalanceSource,
  cancelled: () => boolean,
): Promise<BalanceComparison | null> {
  if (cancelled()) return null;
  const { source, automatic, plans } = balancePlans(raw);
  const runs: BalanceRun[] = [];
  for (const layout of plans) {
    const state = ledger(source.source, layout);
    const result = await simulateExpertPlanAsync(
      source.source,
      layout.plan,
      state.hooks,
      cancelled,
    );
    if (!result || cancelled()) return null;
    runs.push(state.finish(result));
  }
  return { source, automatic, runs };
}

export function observeBalance(
  comparison: BalanceComparison,
  column: BalanceColumn,
  step: number,
): ExpertObservation & { decisions: BalanceDecision[] } {
  const run = comparison.runs.find((r) => r.column === column);
  if (!run || run.result.end === null) throw Error("Balance column has no timeline");
  const source = comparison.source.source;
  const selection = chooser(source, run.layout);
  const obs = observeExpertPlan(
    source,
    run.layout.plan,
    { select: selection.select },
    step,
    run.result.end,
  );
  const assigned = source.settings.members.map(() => 0);
  const decisions = obs.tickets.map((ticket) => {
    const result = selection.describe(ticket, assigned);
    assigned[ticket.owner]++;
    return result;
  });
  return { ...obs, decisions };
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
  if (!run || run.result.end === null) return null;
  const source = comparison.source.source;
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
