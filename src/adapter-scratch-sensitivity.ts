import { AdapterInputError, MIB } from "./adapter-memory.ts";
import type { AdapterSequenceNode, AdapterSequenceSource } from "./adapter-sequence.ts";
import {
  ADAPTER_TRANSITION_MAX_SCRATCH_MIB,
  type AdapterTransitionEstimate,
  type AdapterTransitionScope,
  estimateAdapterTransition,
  TRANSITION_ORDERS,
  type TransitionOrder,
  type TransitionPosition,
} from "./adapter-transition.ts";

export const ADAPTER_SCRATCH_SENSITIVITY_RULE = "adapter-scratch-sensitivity-v1";
export type ScratchScope = AdapterTransitionScope;
export type ScratchStatus = "within" | "over" | "unknown";
type Classification = "bounded" | "all-within" | "none-within" | "lower-bound" | "insufficient";
type Domain = { fromMiB: number; toMiB: number };
type Sources = {
  peakBytes: number | null;
  lowerBoundBytes: number;
  peakPositions: TransitionPosition[];
  lowerBoundPositions: TransitionPosition[];
};
type Dominance = Domain & {
  kind: "stable" | "tied" | "transition" | "unknown";
  positions: TransitionPosition[];
};
type Missing = { position: TransitionPosition; field: string; originNode: number | null };
type OrderEvidence = {
  classification: Classification;
  maxFeasibleMiB: number | null;
  minOverMiB: number | null;
  guaranteedOverFromMiB: number | null;
  domainLimited: boolean;
  stable: Sources;
  cut: Sources | null;
  dominance: Dominance[];
  missing: Missing[];
};
const end = ADAPTER_TRANSITION_MAX_SCRATCH_MIB;
const stepBytes = BigInt(MIB);
type Evidence = AdapterTransitionEstimate["paths"][TransitionOrder]["positions"][number];

function sources(positions: Evidence[]): Sources {
  let allKnown = true;
  let lowerBoundBytes = 0;
  let lowerBoundPositions: TransitionPosition[] = [];
  for (const entry of positions) {
    if (entry.peakBytes === null) allKnown = false;
    if (entry.lowerBoundBytes > lowerBoundBytes) {
      lowerBoundBytes = entry.lowerBoundBytes;
      lowerBoundPositions = [];
    }
    if (entry.lowerBoundBytes === lowerBoundBytes) lowerBoundPositions.push(entry.position);
  }
  return {
    peakBytes: allKnown ? lowerBoundBytes : null,
    lowerBoundBytes,
    peakPositions: allKnown ? lowerBoundPositions.slice() : [],
    lowerBoundPositions,
  };
}

function ordinal(position: TransitionPosition) {
  return position.kind === "node" ? position.index * 2 : position.toIndex * 2 - 1;
}

function dominance(stable: Sources, cut: Sources | null): Dominance[] {
  const c = stable.peakBytes;
  const d = cut?.peakBytes;
  if (c === null || (cut && d === null))
    return [{ fromMiB: 0, toMiB: end, kind: "unknown", positions: [] }];
  if (!cut || d === undefined || d === null)
    return [{ fromMiB: 0, toMiB: end, kind: "stable", positions: stable.peakPositions }];
  const delta = BigInt(c) - BigInt(d);
  if (delta < 0n)
    return [{ fromMiB: 0, toMiB: end, kind: "transition", positions: cut.peakPositions }];
  const q = Number(delta / stepBytes);
  const tied = delta % stepBytes === 0n;
  if (q > end || (q === end && !tied))
    return [{ fromMiB: 0, toMiB: end, kind: "stable", positions: stable.peakPositions }];
  const result: Dominance[] = [];
  const stableEnd = tied ? q - 1 : q;
  if (stableEnd >= 0)
    result.push({ fromMiB: 0, toMiB: stableEnd, kind: "stable", positions: stable.peakPositions });
  if (tied)
    result.push({
      fromMiB: q,
      toMiB: q,
      kind: "tied",
      positions: [...stable.peakPositions, ...cut.peakPositions].sort(
        (a, b) => ordinal(a) - ordinal(b),
      ),
    });
  if (q < end)
    result.push({ fromMiB: q + 1, toMiB: end, kind: "transition", positions: cut.peakPositions });
  return result;
}

function missingFor(
  base: AdapterTransitionEstimate,
  order: TransitionOrder,
  positions: Evidence[],
) {
  const missing: Missing[] = [];
  const boundaries = new Map(base.boundaries.map((boundary) => [boundary.toIndex, boundary]));
  for (const { position } of positions) {
    if (position.kind === "node") {
      const row = base.sequence.rows[position.index - 1];
      for (const field of row?.estimate.unknowns ?? [])
        missing.push({ position, field, originNode: position.index });
      continue;
    }
    const boundary = boundaries.get(position.toIndex);
    const seen = new Set<string>();
    for (const step of boundary?.orders[order].steps ?? []) {
      for (const part of step.objects) {
        if (part.bytes !== null || seen.has(part.kind)) continue;
        seen.add(part.kind);
        const field = part.kind === "old-workspace" ? "updateWorkspace" : "activations";
        missing.push({ position, field, originNode: part.sourceIndex });
      }
    }
  }
  return missing;
}

function orderEvidence(base: AdapterTransitionEstimate, order: TransitionOrder): OrderEvidence {
  const { positions, maximum } = base.paths[order];
  const stable = sources(positions.filter((entry) => entry.position.kind === "node"));
  const cutPositions = positions.filter((entry) => entry.position.kind === "transition");
  const cut = cutPositions.length ? sources(cutPositions) : null;
  const known = maximum.peakBytes !== null;
  const evidence = {
    stable,
    cut,
    dominance: dominance(stable, cut),
    missing: known ? [] : missingFor(base, order, positions),
  };
  const state = {
    maxFeasibleMiB: null,
    minOverMiB: null,
    guaranteedOverFromMiB: null,
    domainLimited: false,
  };
  // Reuse Phase 10 classification at zero; exact and lower-bound over both prove the whole domain over.
  if (maximum.status === "over-budget" || maximum.status === "at-least-over-budget")
    return {
      ...evidence,
      ...state,
      classification: "none-within",
      minOverMiB: 0,
      guaranteedOverFromMiB: known ? null : 0,
    };
  if (!cut)
    return {
      ...evidence,
      ...state,
      classification: known ? "all-within" : "insufficient",
      maxFeasibleMiB: known ? end : null,
    };
  // If not already over, B−D (or B−D_low) is guaranteed nonnegative.
  const q = Number((BigInt(base.budgetBytes) - BigInt(cut.lowerBoundBytes)) / stepBytes);
  if (!known)
    return q >= end
      ? { ...evidence, ...state, classification: "insufficient" }
      : { ...evidence, ...state, classification: "lower-bound", guaranteedOverFromMiB: q + 1 };
  return q >= end
    ? {
        ...evidence,
        ...state,
        classification: "all-within",
        maxFeasibleMiB: end,
        domainLimited: true,
      }
    : { ...evidence, ...state, classification: "bounded", maxFeasibleMiB: q, minOverMiB: q + 1 };
}

type Interval = Domain & Record<TransitionOrder, ScratchStatus>;
function at(evidence: OrderEvidence, s: number): ScratchStatus {
  if (evidence.maxFeasibleMiB !== null && s <= evidence.maxFeasibleMiB) return "within";
  const overFrom = evidence.minOverMiB ?? evidence.guaranteedOverFromMiB;
  return overFrom !== null && s >= overFrom ? "over" : "unknown";
}

function joint(orders: Record<TransitionOrder, OrderEvidence>): Interval[] {
  const marks = new Set([0, end + 1]);
  for (const order of TRANSITION_ORDERS) {
    const o = orders[order];
    for (const mark of [
      o.maxFeasibleMiB === null ? null : o.maxFeasibleMiB + 1,
      o.minOverMiB,
      o.guaranteedOverFromMiB,
    ])
      if (mark !== null) marks.add(mark);
  }
  const sorted = [...marks].sort((a, b) => a - b);
  const result: Interval[] = [];
  let previous: number | undefined;
  for (const mark of sorted) {
    if (previous !== undefined && mark > previous) {
      const release = at(orders["release-first"], previous);
      const allocate = at(orders["allocate-first"], previous);
      const last = result.at(-1);
      if (last && last["release-first"] === release && last["allocate-first"] === allocate)
        last.toMiB = mark - 1;
      else
        result.push({
          fromMiB: previous,
          toMiB: mark - 1,
          "release-first": release,
          "allocate-first": allocate,
        });
    }
    previous = mark;
  }
  return result;
}

/** One zero-scratch transition evaluation; thresholds come from integer division, not sweep/search. */
export function analyzeAdapterScratchSensitivity(
  source: AdapterSequenceSource,
  nodes: readonly AdapterSequenceNode[],
  scope: ScratchScope = { kind: "full" },
) {
  const base = estimateAdapterTransition(source, nodes, 0, scope);
  const release = orderEvidence(base, "release-first");
  const allocate = orderEvidence(base, "allocate-first");
  const orders = { "release-first": release, "allocate-first": allocate };
  const upperDifferenceMiB =
    release.maxFeasibleMiB === null || allocate.maxFeasibleMiB === null
      ? null
      : release.maxFeasibleMiB - allocate.maxFeasibleMiB;
  return {
    ruleId: ADAPTER_SCRATCH_SENSITIVITY_RULE,
    scope:
      scope.kind === "full"
        ? ({ kind: "full" } as const)
        : ({ kind: "adjacent", toIndex: scope.toIndex } as const),
    budgetBytes: base.budgetBytes,
    maxMiB: end,
    orders,
    intervals: joint(orders),
    upperDifferenceMiB,
  };
}

export type AdapterScratchSensitivity = ReturnType<typeof analyzeAdapterScratchSensitivity>;

/** A concrete preview evaluates the unchanged Phase 10 lifetimes with one in-domain scratch value. */
export function previewAdapterScratchSensitivity(
  source: AdapterSequenceSource,
  nodes: readonly AdapterSequenceNode[],
  scope: ScratchScope,
  scratchMiB: number,
) {
  if (typeof scratchMiB !== "number")
    throw new AdapterInputError("scratchMiB", "preview requires a concrete integer");
  return estimateAdapterTransition(source, nodes, scratchMiB, scope);
}
