import { clusterArray, clusterFields } from "./cluster-source.ts";
import { expertParameters } from "./domain.ts";
import { expertDirection, expertPlans, readExpertSource } from "./expert-source.ts";
import type { ExpertPlan, ExpertSource } from "./expert-types.ts";
import { type RoutingModel, routingInteger, routingSafe } from "./instance-routing-source.ts";
import { readTensorModel } from "./tensor-source.ts";

export const replicationRule = "expert-replication-v1" as const;
export const balanceRule = "expert-balance-v1" as const;
export const balanceColumns = [
  "primary",
  "manual-local",
  "manual-balanced",
  "auto-balanced",
] as const;
export type BalanceColumn = (typeof balanceColumns)[number];
export type ExpertCopy = { expert: number; rank: number };
export type ExpertHeat = {
  kind: "manual" | "planned" | "history";
  model: RoutingModel;
  layers: number[];
  active: number;
  counts: number[];
};
export type BalanceSource = {
  rule: typeof balanceRule;
  placementRule: typeof replicationRule;
  source: ExpertSource;
  budget: number;
  copies: ExpertCopy[];
  heat: ExpertHeat;
};
export type ReplicationDecision = ExpertCopy & {
  numerator: number;
  denominator: number;
  before: number;
  after: number;
};
export type ReplicationPlan = {
  copies: ExpertCopy[];
  decisions: ReplicationDecision[];
  unused: number;
  reasons: string[];
};
export type BalancePlan = {
  column: BalanceColumn;
  plan: ExpertPlan;
  primary: number[];
  copies: ExpertCopy[];
};
type PlacementFacts = {
  hosts: number[][];
  counts: number[];
  delta: number;
  base: ExpertPlan;
};

function shape(source: ExpertSource) {
  const moe = source.model.definition.moe;
  if (!moe) throw Error("balance: expected MoE model");
  return {
    count: moe.routedExperts,
    active: moe.activeExperts,
    group: source.settings.members.length,
  };
}

export function readBalanceSource(raw: unknown): BalanceSource {
  const value = clusterFields(
    raw,
    ["rule", "placementRule", "source", "budget", "copies", "heat"],
    "balance",
  );
  if (value.rule !== balanceRule || value.placementRule !== replicationRule)
    throw Error("balance: unsupported rule");
  const source = readExpertSource(value.source);
  const { count, active, group } = shape(source);
  const budget = routingInteger(
    value.budget,
    0,
    Math.min(64, count * (group - 1)),
    "balance.budget",
  );
  const seen = new Set<string>();
  const copies = Array.from(clusterArray(value.copies, 0, budget, "balance.copies"), (raw, i) => {
    const path = `balance.copies[${i}]`;
    const copy = clusterFields(raw, ["expert", "rank"], path);
    const expert = routingInteger(copy.expert, 0, count - 1, `${path}.expert`);
    const rank = routingInteger(copy.rank, 0, group - 1, `${path}.rank`);
    const key = `${expert}/${rank}`;
    if (source.settings.manual[expert] === rank || seen.has(key))
      throw Error(`${path}: duplicate physical placement E${expert}@R${rank}`);
    seen.add(key);
    return { expert, rank };
  }).sort((a, b) => a.expert - b.expert || a.rank - b.rank);
  const h = clusterFields(
    value.heat,
    ["kind", "model", "layers", "active", "counts"],
    "balance.heat",
  );
  if (h.kind !== "manual" && h.kind !== "planned" && h.kind !== "history")
    throw Error("balance.heat.kind: invalid source");
  const model = readTensorModel(h.model, "expert");
  const layers = Array.from(
    clusterArray(
      h.layers,
      source.settings.layers.length,
      source.settings.layers.length,
      "balance.heat.layers",
    ),
    (layer, i) =>
      routingInteger(layer, 1, source.model.definition.layers, `balance.heat.layers[${i}]`),
  );
  if (
    JSON.stringify(model) !== JSON.stringify(source.model) ||
    layers.some((layer, i) => layer !== source.settings.layers[i]) ||
    h.active !== active
  )
    throw Error("balance.heat: incompatible model revision, layer table or active experts");
  const counts = Array.from(clusterArray(h.counts, count, count, "balance.heat.counts"), (v, i) =>
    routingInteger(v, 0, 65536, `balance.heat.counts[${i}]`),
  );
  const total = counts.reduce((sum, v) => sum + v, 0);
  if (total > 65536) throw Error("balance.heat.counts: total exceeds 65536");
  const perPosition = source.settings.layers.length * active;
  if (h.kind !== "manual" && (total === 0 || total % perPosition !== 0 || total / perPosition > 64))
    throw Error("balance.heat.counts: sampled heat is not a complete logical position count");
  return {
    rule: balanceRule,
    placementRule: replicationRule,
    source,
    budget,
    copies,
    heat: { kind: h.kind, model, layers, active, counts },
  };
}

export function initialBalance(raw: ExpertSource, primary?: readonly number[]): BalanceSource {
  const source = readExpertSource(
    primary ? { ...raw, settings: { ...raw.settings, manual: [...primary] } } : raw,
  );
  const { count, active } = shape(source);
  return readBalanceSource({
    rule: balanceRule,
    placementRule: replicationRule,
    source,
    budget: 0,
    copies: [],
    heat: {
      kind: "manual",
      model: source.model,
      layers: source.settings.layers,
      active,
      counts: Array<number>(count).fill(0),
    },
  });
}

function plannedSelections(source: ExpertSource) {
  const overrides = new Map(
    source.settings.overrides.map((o) => [`${o.request}/${o.token}/${o.layer}`, o.choices]),
  );
  return function* () {
    for (const request of source.settings.requests) {
      const home = source.settings.members.findIndex(
        (m) => m.node === request.home.node && m.gpu === request.home.gpu,
      );
      for (let token = 1; token <= request.outputTokens; token++)
        for (const layer of source.settings.layers) {
          const choices = overrides.get(`${request.id}/${token}/${layer}`) ?? request.choices;
          for (const [choice, { expert }] of choices.entries())
            yield { request: request.id, token, layer, choice: choice + 1, expert, home };
        }
    }
  };
}

export function plannedHeat(raw: ExpertSource): ExpertHeat {
  const source = readExpertSource(raw);
  const { count, active } = shape(source);
  const counts = Array<number>(count).fill(0);
  for (const { expert } of plannedSelections(source)()) counts[expert]++;
  return {
    kind: "planned",
    model: source.model,
    layers: [...source.settings.layers],
    active,
    counts,
  };
}

function hostsFor(source: ExpertSource, copies: readonly ExpertCopy[]): number[][] {
  const hosts = source.settings.manual.map((rank) => [rank]);
  for (const { expert, rank } of copies) hosts[expert].push(rank);
  for (const ranks of hosts) ranks.sort((a, b) => a - b);
  return hosts;
}

function makeFacts(source: ExpertSource): PlacementFacts {
  const parameters = expertParameters(source.model.definition);
  if (!parameters) throw Error("balance: requires MoE");
  const delta = routingSafe(
    2n * BigInt(parameters.expertLayers) * BigInt(parameters.parametersPerExpert),
    "balance replica weight",
  );
  const hosts = hostsFor(source, []);
  const counts = source.settings.members.map(
    (_, rank) => hosts.filter((ranks) => ranks.includes(rank)).length,
  );
  // Empty extra table; ignore transfer reachability while planning static placement.
  const base = expertPlans(source, {
    hosted: counts.map((_, rank) =>
      hosts.flatMap((ranks, expert) => (ranks.includes(rank) ? [expert] : [])),
    ),
    blockers: [],
  })[0];
  return { hosts, counts, delta, base };
}

export function planReplication(raw: BalanceSource): ReplicationPlan {
  const value = readBalanceSource(raw);
  const { hosts, counts, delta, base } = makeFacts(value.source);
  const q = value.heat.counts;
  const decisions: ReplicationDecision[] = [];
  const resident = base.cards.map((card) => BigInt(card.weight) + BigInt(card.buffer));
  const reasons = new Set<string>();
  if (base.blockers.length) {
    reasons.add("primary-resident-blocked");
    return { copies: [], decisions, unused: value.budget, reasons: [...reasons] };
  }
  while (decisions.length < value.budget) {
    const feasible = hosts.flatMap((ranks, expert) => {
      if (q[expert] === 0) {
        reasons.add("cold");
        return [];
      }
      if (ranks.length === resident.length) {
        reasons.add("all-ranks");
        return [];
      }
      const targets = resident.flatMap((bytes, rank) =>
        !ranks.includes(rank) && bytes + BigInt(delta) <= BigInt(base.cards[rank].available)
          ? [rank]
          : [],
      );
      if (targets.length === 0) {
        reasons.add("resident-capacity");
        return [];
      }
      targets.sort((a, b) => counts[a] - counts[b] || a - b);
      return [
        {
          expert,
          rank: targets[0],
          numerator: q[expert],
          denominator: ranks.length * (ranks.length + 1),
        },
      ];
    });
    feasible.sort((a, b) => {
      const difference =
        BigInt(b.numerator) * BigInt(a.denominator) - BigInt(a.numerator) * BigInt(b.denominator);
      return difference < 0n ? -1 : difference > 0n ? 1 : a.expert - b.expert;
    });
    const next = feasible[0];
    if (!next) break;
    const { expert, rank } = next;
    const before = routingSafe(
      BigInt(base.cards[rank].available) - resident[rank],
      "balance placement free bytes",
    );
    resident[rank] += BigInt(delta);
    hosts[expert].push(rank);
    counts[rank]++;
    decisions.push({ ...next, before, after: before - delta });
  }
  const copies = decisions
    .map(({ expert, rank }) => ({ expert, rank }))
    .sort((a, b) => a.expert - b.expert || a.rank - b.rank);
  const unused = value.budget - copies.length;
  return { copies, decisions, unused, reasons: unused ? [...reasons].sort() : [] };
}

export function reachableRanks(
  source: ExpertSource,
  hosts: readonly number[],
  home: number,
): number[] {
  const members = source.settings.members;
  const enabled = new Set(
    source.settings.links
      .filter((link) => link.enabled)
      .map((link) => JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu])),
  );
  return hosts.filter(
    (rank) =>
      rank === home ||
      (enabled.has(expertDirection(members[home], members[rank])) &&
        enabled.has(expertDirection(members[rank], members[home]))),
  );
}

export function balancePlans(raw: BalanceSource): {
  source: BalanceSource;
  automatic: ReplicationPlan;
  plans: BalancePlan[];
} {
  const value = readBalanceSource(raw);
  const source = value.source;
  const automatic = planReplication(value);
  const primary = source.settings.manual;
  const plans = balanceColumns.map((column): BalancePlan => {
    const copies =
      column === "primary" ? [] : column === "auto-balanced" ? automatic.copies : value.copies;
    const hosts = hostsFor(source, copies);
    const hosted = source.settings.members.map((_, rank) =>
      hosts.flatMap((ranks, expert) => (ranks.includes(rank) ? [expert] : [])),
    );
    const blockers: string[] = [];
    const reachable = source.settings.members.map((_, rank) =>
      hosts.map((ranks) => reachableRanks(source, ranks, rank)),
    );
    for (const selection of plannedSelections(source)()) {
      if (reachable[selection.home][selection.expert].length === 0) {
        blockers.push(
          `No reachable holder: request ${selection.request}, token ${selection.token}, layer ${selection.layer}, choice ${selection.choice}, E${selection.expert}; candidates ${hosts[
            selection.expert
          ]
            .map((rank) => {
              const members = source.settings.members;
              const enabled = new Set(
                source.settings.links
                  .filter((link) => link.enabled)
                  .map((link) => JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu])),
              );
              const missing = [
                !enabled.has(expertDirection(members[selection.home], members[rank]))
                  ? "dispatch"
                  : null,
                !enabled.has(expertDirection(members[rank], members[selection.home]))
                  ? "combine"
                  : null,
              ].filter(Boolean);
              return `R${rank} missing ${missing.join("+")}`;
            })
            .join(", ")}`,
        );
        break;
      }
    }
    return {
      column,
      primary: [...primary],
      copies,
      plan: expertPlans(source, { hosted, blockers })[0],
    };
  });
  return { source: value, automatic, plans };
}

/** Reconstruct the candidate table for one planning step, without archiving every table. */
export function explainReplication(raw: BalanceSource, index: number) {
  const source = readBalanceSource(raw);
  const planned = planReplication(source);
  const winner = planned.decisions[index];
  if (!Number.isSafeInteger(index) || index < 0 || !winner) throw Error("Unknown replication step");
  const { hosts, counts, delta, base } = makeFacts(source.source);
  const resident = base.cards.map((card) => BigInt(card.weight) + BigInt(card.buffer));
  for (const { expert, rank } of planned.decisions.slice(0, index)) {
    hosts[expert].push(rank);
    counts[rank]++;
    resident[rank] += BigInt(delta);
  }
  return hosts.map((ranks, expert) => {
    const numerator = source.heat.counts[expert];
    const denominator = ranks.length * (ranks.length + 1);
    const destinations = resident.map((bytes, rank) => {
      const free = BigInt(base.cards[rank].available) - bytes;
      const reason = !numerator
        ? "cold"
        : ranks.includes(rank)
          ? "already-hosted"
          : free < BigInt(delta)
            ? "resident-capacity"
            : null;
      return {
        rank,
        held: counts[rank],
        free: String(free),
        after: String(free - BigInt(delta)),
        reason,
      };
    });
    const feasible = destinations
      .filter((d) => d.reason === null)
      .sort((a, b) => a.held - b.held || a.rank - b.rank);
    const tied =
      BigInt(numerator) * BigInt(winner.denominator) ===
      BigInt(winner.numerator) * BigInt(denominator);
    return {
      expert,
      numerator,
      denominator,
      holders: [...ranks].sort((a, b) => a - b),
      candidateRank: feasible[0]?.rank ?? null,
      tied,
      chosen: expert === winner.expert,
      destinations,
    };
  });
}
