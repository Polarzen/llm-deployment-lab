import {
  ADAPTER_BUDGET_MAX_CAPACITY_BYTES,
  type AdapterBudget,
  AdapterInputError,
  MIB,
} from "./adapter-memory.ts";
import type { AdapterSequenceSource } from "./adapter-sequence.ts";
import {
  type AdapterTransitionDraft,
  type AdapterTransitionEstimate,
  type AdapterTransitionScope,
  estimateAdapterTransitionDraft,
  type TransitionOrder,
  type TransitionPosition,
  transitionMissingReasons,
} from "./adapter-transition.ts";

export const ADAPTER_CAPACITY_RULE = "adapter-capacity-v1";
export const ADAPTER_CAPACITY_MAX_BYTES = ADAPTER_BUDGET_MAX_CAPACITY_BYTES;
type Path = AdapterTransitionEstimate["paths"][TransitionOrder];

function safeBytes(bytes: bigint): number {
  if (bytes < BigInt(Number.MIN_SAFE_INTEGER) || bytes > BigInt(Number.MAX_SAFE_INTEGER))
    throw new AdapterInputError("capacityBytes", "capacity diagnosis exceeds safe integer bytes");
  return Number(bytes);
}

function orderEvidence(path: Path, offset: bigint, capacity: bigint, minimum: number) {
  const { maximum } = path;
  const exact = maximum.peakBytes !== null;
  const required = BigInt(maximum.lowerBoundBytes) + offset;
  const domainOverage = required - BigInt(ADAPTER_CAPACITY_MAX_BYTES);
  const difference = capacity - required;
  const inDomain = exact && domainOverage <= 0n && required >= BigInt(minimum);
  return {
    maximum,
    first: path.first,
    minimumCapacityBytes: exact ? safeBytes(required) : null,
    minimumCapacityMiB: exact ? safeBytes((required + BigInt(MIB - 1)) / BigInt(MIB)) : null,
    capacityLowerBoundBytes: safeBytes(required),
    differenceBytes: exact ? safeBytes(difference) : null,
    increaseBytes: exact ? safeBytes(difference < 0n ? -difference : 0n) : null,
    reducibleBytes: exact ? safeBytes(difference > 0n ? difference : 0n) : null,
    minimumIncreaseBytes: !exact && difference < 0n ? safeBytes(-difference) : null,
    domainStatus:
      domainOverage > 0n
        ? ("impossible" as const)
        : exact
          ? ("feasible" as const)
          : ("unknown" as const),
    domainOverageBytes: domainOverage > 0n ? safeBytes(domainOverage) : null,
    canVerify: inDomain,
    canInspectLowerBound: !exact && domainOverage <= 1n && required + 1n >= BigInt(minimum),
  };
}

/** Invert one fixed synthetic path, not a hardware recommendation or allocator benchmark. */
export function analyzeAdapterCapacity(
  source: AdapterSequenceSource,
  nodes: AdapterTransitionDraft,
  scratchMiB: number | null,
  scope: AdapterTransitionScope = { kind: "full" },
) {
  const transition = estimateAdapterTransitionDraft(source, nodes, scratchMiB, scope);
  const { capacityBytes, reservedBytes, otherBytes } = transition.sequence.source.budget;
  const offset = BigInt(reservedBytes) + BigInt(otherBytes);
  const capacity = BigInt(capacityBytes);
  const minimum = Math.max(1, safeBytes(offset));
  if (safeBytes(capacity - offset) !== transition.budgetBytes)
    throw new AdapterInputError(
      "capacityBytes",
      "transition budget disagrees with fixed deductions",
    );
  const release = orderEvidence(transition.paths["release-first"], offset, capacity, minimum);
  const allocate = orderEvidence(transition.paths["allocate-first"], offset, capacity, minimum);
  const l = release.minimumCapacityBytes,
    a = allocate.minimumCapacityBytes;
  const comparison =
    l === null || a === null
      ? null
      : {
          eitherBytes: Math.min(l, a),
          bothBytes: Math.max(l, a),
          preferredOrder:
            l === a ? null : l < a ? ("release-first" as const) : ("allocate-first" as const),
          differenceBytes: Math.abs(a - l),
        };
  return {
    ruleId: ADAPTER_CAPACITY_RULE,
    scratchMiB,
    scope,
    budget: { capacityBytes, reservedBytes, otherBytes, effectiveBytes: transition.budgetBytes },
    domain: { minimumBytes: minimum, maximumBytes: ADAPTER_CAPACITY_MAX_BYTES },
    orders: {
      "release-first": {
        ...release,
        missing: transitionMissingReasons(transition, "release-first"),
      },
      "allocate-first": {
        ...allocate,
        missing: transitionMissingReasons(transition, "allocate-first"),
      },
    },
    comparison,
    transition,
  };
}

export type AdapterCapacity = ReturnType<typeof analyzeAdapterCapacity>;

export function capacityPositionEvidence(
  result: AdapterCapacity,
  order: TransitionOrder,
  position: TransitionPosition,
) {
  if (position.kind === "node") {
    const node = result.transition.sequence.rows.find((row) => row.index === position.index);
    return node
      ? { kind: "node" as const, stage: node.estimate.dominantStage, estimate: node.estimate }
      : null;
  }
  const orderEvidence = result.transition.boundaries.find(
    (cut) => cut.fromIndex === position.fromIndex && cut.toIndex === position.toIndex,
  )?.orders[order];
  if (!orderEvidence) return null;
  const steps =
    orderEvidence.peakBytes === null ? orderEvidence.lowerBoundSteps : orderEvidence.peakSteps;
  return {
    kind: "transition" as const,
    steps: orderEvidence.steps.filter((step) => steps.includes(step.index)),
  };
}

function validOrder(order: TransitionOrder) {
  if (order !== "release-first" && order !== "allocate-first")
    throw new AdapterInputError("order", "unknown allocation order");
}

function replayAround(
  source: AdapterSequenceSource,
  nodes: AdapterTransitionDraft,
  diagnosis: AdapterCapacity,
  order: TransitionOrder,
  center: number,
  exact: boolean,
) {
  const report = diagnosis.orders[order];
  return ([-1, 0, 1] as const).map((delta) => {
    const capacityBytes = safeBytes(BigInt(center) + BigInt(delta));
    if (
      capacityBytes < diagnosis.domain.minimumBytes ||
      capacityBytes > diagnosis.domain.maximumBytes
    )
      return { delta, capacityBytes, kind: "outside-domain" as const };
    const budget: AdapterBudget = { ...source.budget, capacityBytes };
    const replay = estimateAdapterTransitionDraft(
      { ...source, budget },
      nodes,
      diagnosis.scratchMiB,
      diagnosis.scope,
    );
    const { maximum, first } = replay.paths[order];
    if (
      maximum.peakBytes !== report.maximum.peakBytes ||
      maximum.lowerBoundBytes !== report.maximum.lowerBoundBytes ||
      (exact && maximum.marginBytes !== delta)
    )
      throw new Error("Capacity replay disagrees with unchanged path demand");
    return {
      delta,
      capacityBytes,
      kind: "replayed" as const,
      effectiveBytes: replay.budgetBytes,
      maximum,
      first,
    };
  });
}

/** Replay at most three legitimate capacities through the Phase 10 estimator. */
export function verifyAdapterCapacity(
  source: AdapterSequenceSource,
  nodes: AdapterTransitionDraft,
  scratchMiB: number | null,
  scope: AdapterTransitionScope,
  order: TransitionOrder,
) {
  validOrder(order);
  const diagnosis = analyzeAdapterCapacity(source, nodes, scratchMiB, scope);
  const report = diagnosis.orders[order];
  const required = report.minimumCapacityBytes;
  if (!report.canVerify || required === null) return null;
  return replayAround(source, nodes, diagnosis, order, required, true);
}

/** Inspect evidence around K without treating K as sufficient or as a threshold. */
export function inspectAdapterCapacityLowerBound(
  source: AdapterSequenceSource,
  nodes: AdapterTransitionDraft,
  scratchMiB: number | null,
  scope: AdapterTransitionScope,
  order: TransitionOrder,
) {
  validOrder(order);
  const diagnosis = analyzeAdapterCapacity(source, nodes, scratchMiB, scope);
  const report = diagnosis.orders[order];
  if (!report.canInspectLowerBound) return null;
  return replayAround(source, nodes, diagnosis, order, report.capacityLowerBoundBytes, false);
}
