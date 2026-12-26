import type { EditableNode, StoredClusterNode } from "./cluster-setup.ts";
import { clusterArray, clusterFields } from "./cluster-source.ts";
import {
  type BalanceChoicePoint,
  type BalanceComparison,
  type BalanceDecision,
  compareBalance,
  compareBalanceAsync,
  describeBalanceTickets,
  type ExpertShare,
  observeBalance,
  validateBalanceTickets,
} from "./expert-balance.ts";
import {
  type CompactObservation,
  type CompactRun,
  captureExpertSetup,
  committedAt,
  compactRun,
  compareFields,
  openExpertSetup,
  readExpected,
  readExpertPlanObservation,
  readExpertSetup,
} from "./expert-record.ts";
import {
  type BalanceColumn,
  type BalancePlan,
  type BalanceSource,
  balancePlans,
  plannedHeat,
  type ReplicationPlan,
  readBalanceSource,
} from "./expert-replication.ts";
import { captureExpert } from "./expert-source.ts";
import { routingInteger } from "./instance-routing-source.ts";

type Scene = "A" | "B";
export type BalancePoint = { column: BalanceColumn; step: number };
export type BalanceSetup = { scene: Scene; nodes: StoredClusterNode[]; source: BalanceSource };
export type ChoiceEvidence = {
  point: BalanceChoicePoint;
  observation: CompactObservation;
  decision: BalanceDecision;
};
export type BalanceEvidence = {
  column: BalanceColumn;
  metrics: CompactRun;
  shares: ExpertShare[];
  extraBytes: string;
  unusedExtraBytes: string;
  firstMultiple: ChoiceEvidence | null;
  divergence: ChoiceEvidence | null;
};
export type BalanceRecord = {
  id: string;
  name: string;
  scene: Scene;
  source: BalanceSource;
  selected: BalancePoint | null;
  automatic: ReplicationPlan;
  expected: BalanceEvidence[];
};
export type BalanceArchive = { version: 1; setups: BalanceSetup[]; records: BalanceRecord[] };

function readScene(raw: unknown, hasB: boolean): Scene {
  if (raw !== "A" && (raw !== "B" || !hasB)) throw Error("balance: invalid scene");
  return raw;
}

export function captureBalanceSetup(
  scene: Scene,
  nodes: readonly EditableNode[],
  raw: BalanceSource,
): BalanceSetup {
  const source = readBalanceSource(raw);
  const stored = captureExpertSetup(scene, nodes, source.source);
  return { scene, nodes: stored.nodes, source };
}

export function readBalanceSetup(raw: unknown, hasB: boolean): BalanceSetup {
  const item = clusterFields(raw, ["scene", "nodes", "source"], "balance.setup");
  const scene = readScene(item.scene, hasB);
  const source = readBalanceSource(item.source);
  const setup = readExpertSetup({ scene, nodes: item.nodes, source: source.source }, hasB);
  return { scene, nodes: setup.nodes, source };
}

export function openBalanceSetup(raw: BalanceSetup) {
  const setup = readBalanceSetup(raw, raw.scene === "B");
  return {
    nodes: openExpertSetup({ scene: setup.scene, nodes: setup.nodes, source: setup.source.source })
      .nodes,
    source: setup.source,
  };
}

function freezeChoice(
  comparison: BalanceComparison,
  column: BalanceColumn,
  point: BalanceChoicePoint | null,
): ChoiceEvidence | null {
  if (!point) return null;
  const run = comparison.runs.find((r) => r.column === column);
  if (!run) throw Error("missing balance column");
  const {
    previous: _,
    next: __,
    events: ___,
    decisions,
    ...state
  } = observeBalance(comparison, column, point.step);
  const decision = decisions.find(
    ({ ticket }) =>
      ticket.request === point.request &&
      ticket.token === point.token &&
      ticket.layer === point.layer &&
      ticket.choice === point.choice,
  );
  if (!decision || decision.ticket.owner !== point.owner)
    throw Error("missing balance choice evidence");
  return {
    point,
    observation: { ...state, committed: committedAt(run.result.rows, point.step) },
    decision,
  };
}

function readChoiceEvidence(
  raw: unknown,
  source: BalanceSource,
  layout: BalancePlan,
  metrics: CompactRun,
  multiple: boolean,
): ChoiceEvidence | null {
  if (raw === null) return null;
  const value = clusterFields(raw, ["point", "observation", "decision"], "balance.choice evidence");
  const point = clusterFields(
    value.point,
    ["request", "token", "layer", "choice", "step", "owner"],
    "balance.choice point",
  );
  const observation = readExpertPlanObservation(
    value.observation,
    source.source,
    layout.plan,
    metrics,
    (tickets) => validateBalanceTickets(source.source, layout, tickets),
  );
  if (!observation || point.step !== observation.step) throw Error("balance: invalid choice step");
  const actual = describeBalanceTickets(source.source, layout, observation.tickets).find(
    ({ ticket }) =>
      ticket.request === point.request &&
      ticket.token === point.token &&
      ticket.layer === point.layer &&
      ticket.choice === point.choice,
  );
  if (
    !actual ||
    actual.ticket.owner !== point.owner ||
    compareFields(actual, value.decision, "balance.choice.decision", 1).length
  )
    throw Error("balance: invalid archived candidate decision");
  if (
    multiple &&
    actual.candidates.filter((candidate) => candidate.missing.length === 0).length < 2
  )
    throw Error("balance: not a multiple-holder decision");
  const { request, token, layer, choice, owner } = actual.ticket;
  return {
    point: { request, token, layer, choice, owner, step: observation.step },
    observation,
    decision: actual,
  };
}

function freezeEvidence(
  comparison: BalanceComparison,
  selected: BalancePoint | null,
): BalanceEvidence[] {
  return comparison.runs.map((run) => {
    const metrics = compactRun(
      { source: comparison.source.source, runs: [run.result] },
      run.result,
      selected?.column === run.column ? { column: "manual", step: selected.step } : null,
      (step) => {
        const { decisions: _, ...observation } = observeBalance(comparison, run.column, step);
        return observation;
      },
    );
    return {
      column: run.column,
      metrics,
      shares: run.shares,
      extraBytes: run.extraBytes,
      unusedExtraBytes: run.unusedExtraBytes,
      firstMultiple: freezeChoice(comparison, run.column, run.firstMultiple),
      divergence: freezeChoice(
        comparison,
        run.column,
        run.column === "manual-local"
          ? (comparison.firstDifference?.local ?? null)
          : run.column === "manual-balanced"
            ? (comparison.firstDifference?.balanced ?? null)
            : null,
      ),
    };
  });
}

export function createBalanceRecord(
  id: string,
  name: string,
  scene: Scene,
  comparison: BalanceComparison,
  selected: BalancePoint | null = null,
): BalanceRecord {
  return readBalanceRecord(
    {
      id,
      name,
      scene,
      source: comparison.source,
      selected,
      automatic: comparison.automatic,
      expected: freezeEvidence(comparison, selected),
    },
    scene === "B",
  );
}

export function readBalanceRecord(raw: unknown, hasB: boolean): BalanceRecord {
  const item = clusterFields(
    raw,
    ["id", "name", "scene", "source", "selected", "automatic", "expected"],
    "balance.record",
  );
  if (
    typeof item.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(item.id) ||
    typeof item.name !== "string" ||
    !item.name.trim() ||
    item.name.trim().length > 64
  )
    throw Error("balance: invalid record id or name");
  const scene = readScene(item.scene, hasB);
  const { source, automatic, plans } = balancePlans(readBalanceSource(item.source));
  if (compareFields(item.automatic, automatic, "balance.automatic", 1).length)
    throw Error("balance: impossible automatic placement");
  let selected: BalancePoint | null = null;
  if (item.selected !== null) {
    const point = clusterFields(item.selected, ["column", "step"], "balance.selected");
    const plan = plans.find((p) => p.column === point.column);
    if (!plan || plan.plan.blockers.length) throw Error("balance: invalid selected column");
    selected = {
      column: plan.column,
      step: routingInteger(point.step, 0, plan.plan.bound, "balance.selected.step"),
    };
  }
  const model = source.source.model.definition.moe;
  if (!model) throw Error("balance: missing model");
  const delta = 2n * BigInt(model.expertLayers) * BigInt(model.parametersPerExpert);
  const planned = plannedHeat(source.source).counts;
  const replacements = new Map(
    source.source.settings.overrides.map((o) => [
      JSON.stringify([o.request, o.token, o.layer]),
      o.choices,
    ]),
  );
  const expected = Array.from(
    clusterArray(item.expected, 4, 4, "balance.expected"),
    (raw, index): BalanceEvidence => {
      const entry = clusterFields(
        raw,
        [
          "column",
          "metrics",
          "shares",
          "extraBytes",
          "unusedExtraBytes",
          "firstMultiple",
          "divergence",
        ],
        "balance.expected.column",
      );
      const layout = plans[index];
      if (entry.column !== layout.column) throw Error("balance: invalid column order");
      const metrics = readExpected(
        entry.metrics,
        source.source,
        layout.plan,
        selected?.column === layout.column ? { column: "manual", step: selected.step } : null,
        (tickets) => validateBalanceTickets(source.source, layout, tickets),
      );
      const placements = layout.plan.cards
        .flatMap((card) =>
          card.experts.map((expert) => ({
            expert,
            rank: card.rank,
            primary: layout.primary[expert] === card.rank,
          })),
        )
        .sort((a, b) => a.expert - b.expert || a.rank - b.rank);
      const shares = Array.from(
        clusterArray(entry.shares, placements.length, placements.length, "balance.shares"),
        (raw, i): ExpertShare => {
          const v = clusterFields(
            raw,
            ["expert", "rank", "primary", "assigned", "computed", "delivered"],
            "balance.share",
          );
          const placement = placements[i];
          if (
            v.expert !== placement.expert ||
            v.rank !== placement.rank ||
            v.primary !== placement.primary
          )
            throw Error("balance: impossible physical share");
          const assigned = routingInteger(v.assigned, 0, metrics.choices, "balance.assigned");
          const computed = routingInteger(v.computed, 0, assigned, "balance.computed");
          const delivered = routingInteger(v.delivered, 0, computed, "balance.delivered");
          return { ...placement, assigned, computed, delivered };
        },
      );
      for (const [expert, hits] of metrics.hits.entries()) {
        if (
          shares.filter((s) => s.expert === expert).reduce((total, s) => total + s.assigned, 0) !==
          hits
        )
          throw Error("balance: expert assignment count mismatch");
      }
      for (const rank of metrics.ranks) {
        if (
          shares.filter((s) => s.rank === rank.rank).reduce((total, s) => total + s.assigned, 0) !==
          rank.choices
        )
          throw Error("balance: rank assignment count mismatch");
      }
      const committedByExpert = Array<number>(model.routedExperts).fill(0);
      for (const [index, row] of metrics.rows.entries()) {
        const request = source.source.settings.requests[index];
        for (let token = 1; token <= row.outputs.length; token++)
          for (const layer of source.source.settings.layers) {
            const choices =
              replacements.get(JSON.stringify([row.id, token, layer])) ?? request.choices;
            for (const { expert } of choices) committedByExpert[expert]++;
          }
      }
      for (const [expert, hits] of metrics.hits.entries()) {
        if (
          hits > planned[expert] ||
          shares.filter((s) => s.expert === expert).reduce((sum, s) => sum + s.delivered, 0) !==
            committedByExpert[expert]
        )
          throw Error("balance: logical expert delivery or planned count mismatch");
      }
      const committed =
        metrics.rows.reduce((total, row) => total + row.outputs.length, 0) *
        model.expertLayers *
        model.activeExperts;
      if (shares.reduce((total, s) => total + s.delivered, 0) !== committed)
        throw Error("balance: delivery contribution mismatch");
      if (
        metrics.end !== null &&
        metrics.rows.every((row) => row.status === "delivered") &&
        shares.some((s) => s.computed !== s.assigned || s.delivered !== s.assigned)
      )
        throw Error("balance: complete run has missing expert work");
      if (
        entry.extraBytes !== String(delta * BigInt(layout.copies.length)) ||
        entry.unusedExtraBytes !==
          String(
            delta *
              BigInt(
                metrics.end === null ? 0 : shares.filter((s) => !s.primary && !s.assigned).length,
              ),
          )
      )
        throw Error("balance: replica weight mismatch");
      return {
        column: layout.column,
        metrics,
        shares,
        extraBytes: entry.extraBytes as string,
        unusedExtraBytes: entry.unusedExtraBytes as string,
        firstMultiple: readChoiceEvidence(entry.firstMultiple, source, layout, metrics, true),
        divergence: readChoiceEvidence(entry.divergence, source, layout, metrics, false),
      };
    },
  );
  const a = expected[1].divergence?.point,
    b = expected[2].divergence?.point;
  if (
    expected[0].divergence ||
    expected[3].divergence ||
    Boolean(a) !== Boolean(b) ||
    (a &&
      b &&
      (a.request !== b.request ||
        a.token !== b.token ||
        a.layer !== b.layer ||
        a.choice !== b.choice ||
        a.owner === b.owner))
  )
    throw Error("balance: invalid paired divergence");
  return { id: item.id, name: item.name.trim(), scene, source, selected, automatic, expected };
}

export function readBalanceArchive(raw: unknown, hasB: boolean): BalanceArchive {
  const value = clusterFields(raw, ["version", "setups", "records"], "balance.archive");
  if (value.version !== 1) throw Error("balance: unknown archive version");
  const setups = Array.from(clusterArray(value.setups, 0, 2, "balance.setups"), (v) =>
    readBalanceSetup(v, hasB),
  );
  const records = Array.from(clusterArray(value.records, 0, 2, "balance.records"), (v) =>
    readBalanceRecord(v, hasB),
  );
  if (
    (!setups.length && !records.length) ||
    new Set(setups.map((s) => s.scene)).size !== setups.length ||
    new Set(records.map((r) => r.id)).size !== records.length
  )
    throw Error("balance: empty or duplicate archive");
  return { version: 1, setups, records };
}

function verifyEvidence(
  saved: BalanceRecord,
  computed: BalanceComparison,
  actual = freezeEvidence(computed, saved.selected),
) {
  const differences = compareFields(saved.expected, actual, `${saved.id}.expected`);
  return {
    status: differences.length ? ("different" as const) : ("consistent" as const),
    firstDifference: differences[0] ?? null,
    differences,
    computed,
  };
}

function unavailable(error: unknown) {
  return {
    status: "unavailable" as const,
    reason: error instanceof Error ? error.message : String(error),
    firstDifference: null,
    differences: [],
    computed: null,
  };
}

export function verifyBalanceRecord(raw: BalanceRecord) {
  try {
    const saved = readBalanceRecord(raw, raw.scene === "B");
    return verifyEvidence(saved, compareBalance(saved.source));
  } catch (error) {
    return unavailable(error);
  }
}

export async function verifyBalanceRecordAsync(raw: BalanceRecord, cancelled: () => boolean) {
  try {
    if (cancelled()) throw new DOMException("Balance replay cancelled", "AbortError");
    const saved = readBalanceRecord(raw, raw.scene === "B");
    const computed = await compareBalanceAsync(saved.source, cancelled);
    if (!computed || cancelled()) throw new DOMException("Balance replay cancelled", "AbortError");
    const actual: BalanceEvidence[] = [];
    for (const run of computed.runs) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (cancelled()) throw new DOMException("Balance replay cancelled", "AbortError");
      actual.push(...freezeEvidence({ ...computed, runs: [run] }, saved.selected));
    }
    const result = verifyEvidence(saved, computed, actual);
    if (cancelled()) throw new DOMException("Balance replay cancelled", "AbortError");
    return result;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return unavailable(error);
  }
}

export function previewBalanceRecord(
  nodes: readonly EditableNode[],
  current: BalanceSource,
  history: BalanceRecord,
): BalanceSource {
  const source = readBalanceSource(current);
  const saved = readBalanceRecord(history, history.scene === "B");
  if (
    compareFields(source.source.model, saved.source.source.model, "model", 1).length ||
    compareFields(source.source.settings.layers, saved.source.source.settings.layers, "layers", 1)
      .length
  )
    throw Error("balance: incompatible history model or expert layers");
  const old = saved.source.source.settings;
  return readBalanceSource({
    ...source,
    source: captureExpert(nodes, {
      ...source.source.settings,
      requests: structuredClone(old.requests),
      overrides: structuredClone(old.overrides),
      offline: structuredClone(old.offline),
    }),
  });
}
