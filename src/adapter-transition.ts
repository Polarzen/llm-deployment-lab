import {
  ADAPTER_UNKNOWN_REASONS,
  type AdapterBudgetStatus,
  AdapterInputError,
  MIB,
  parseAdapterInteger,
} from "./adapter-memory.ts";
import {
  type AdapterSequenceNode,
  type AdapterSequenceRow,
  type AdapterSequenceSource,
  estimateAdapterSequence,
} from "./adapter-sequence.ts";

export const ADAPTER_TRANSITION_RULE = "adapter-transition-v1";
export const TRANSITION_ORDERS = ["release-first", "allocate-first"] as const;
export type TransitionOrder = (typeof TRANSITION_ORDERS)[number];
export type TransitionPosition =
  | { kind: "node"; index: number }
  | { kind: "transition"; fromIndex: number; toIndex: number };

export interface TransitionPeak {
  peakBytes: number | null;
  lowerBoundBytes: number;
  status: AdapterBudgetStatus;
  marginBytes: number | null;
  minimumExcessBytes: number | null;
}

export type TransitionObjectKind = "resident" | "old-workspace" | "new-activation" | "scratch";
type Operation =
  | "enter"
  | "allocate-scratch"
  | "release-old-workspace"
  | "allocate-new-activation"
  | "release-scratch";

export interface TransitionObject {
  kind: TransitionObjectKind;
  bytes: number | null;
  sourceIndex: number | null;
  missing: string | null;
}
export interface TransitionStep {
  index: number;
  operation: Operation;
  objects: TransitionObject[];
  bytes: number | null;
  lowerBoundBytes: number;
}

type BoundaryOrder = TransitionPeak & {
  steps: TransitionStep[];
  peakSteps: number[];
  lowerBoundSteps: number[];
  local: TransitionPeak;
  onlyTransitionOver: boolean;
};

type RangeStatus = "both-within" | "both-over" | "order-dependent" | "insufficient-evidence";

export function parseTransitionScratch(text: string): number {
  return validateScratch(parseAdapterInteger(text, "scratchMiB"));
}

function validateScratch(scratchMiB: number): number {
  if (!Number.isSafeInteger(scratchMiB) || scratchMiB < 0 || scratchMiB > 16_384)
    throw new AdapterInputError(
      "scratchMiB",
      "must be an integer from 0 through 16384 MiB or null",
    );
  return scratchMiB;
}

function classify(
  peakBytes: number | null,
  lowerBoundBytes: number,
  budget: number,
): TransitionPeak {
  const marginBytes = peakBytes === null ? null : budget - peakBytes;
  const minimumExcessBytes =
    peakBytes === null && lowerBoundBytes > budget ? lowerBoundBytes - budget : null;
  const status =
    marginBytes === null
      ? minimumExcessBytes === null
        ? "insufficient-evidence"
        : "at-least-over-budget"
      : marginBytes === 0
        ? "exact-budget"
        : marginBytes > 0
          ? "within-budget"
          : "over-budget";
  return { peakBytes, lowerBoundBytes, marginBytes, minimumExcessBytes, status };
}

function isOver(status: AdapterBudgetStatus) {
  return status === "over-budget" || status === "at-least-over-budget";
}

function isWithin(status: AdapterBudgetStatus) {
  return status === "within-budget" || status === "exact-budget";
}

function summarize<P>(
  values: readonly { at: P; bytes: number | null; lower: number }[],
  budget: number,
) {
  let lower = 0;
  let isComplete = true;
  let sources: P[] = [];
  for (const value of values) {
    if (value.bytes === null) isComplete = false;
    if (value.lower > lower) {
      lower = value.lower;
      sources = [];
    }
    if (value.lower === lower) sources.push(value.at);
  }
  return { peak: classify(isComplete ? lower : null, lower, budget), sources };
}

function steady(row: AdapterSequenceRow): TransitionPeak {
  const { peakBytes, lowerBoundBytes, status, marginBytes, minimumExcessBytes } = row.estimate;
  return { peakBytes, lowerBoundBytes, status, marginBytes, minimumExcessBytes };
}

function object(
  kind: TransitionObjectKind,
  bytes: number | null,
  sourceIndex: number | null,
  reason: string,
): TransitionObject {
  return { kind, bytes, sourceIndex, missing: bytes === null ? reason : null };
}

function step(index: number, operation: Operation, objects: TransitionObject[]): TransitionStep {
  const lowerBoundBytes = objects.reduce((sum, { bytes }) => sum + (bytes ?? 0), 0);
  if (!Number.isSafeInteger(lowerBoundBytes))
    throw new AdapterInputError("transition.bytes", "outside the safe integer range");
  return {
    index,
    operation,
    objects,
    bytes: objects.some(({ bytes }) => bytes === null) ? null : lowerBoundBytes,
    lowerBoundBytes,
  };
}

function evaluateOrder(
  order: TransitionOrder,
  components: {
    r: TransitionObject;
    w: TransitionObject;
    a: TransitionObject;
    s: TransitionObject;
  },
  source: TransitionPeak,
  target: TransitionPeak,
  budget: number,
): BoundaryOrder {
  const { r, w, a, s } = components;
  const releaseFirst = order === "release-first";
  const steps = [
    step(0, "enter", [r, w]),
    step(1, "allocate-scratch", [r, w, s]),
    releaseFirst
      ? step(2, "release-old-workspace", [r, s])
      : step(2, "allocate-new-activation", [r, w, a, s]),
    releaseFirst
      ? step(3, "allocate-new-activation", [r, a, s])
      : step(3, "release-old-workspace", [r, a, s]),
    step(4, "release-scratch", [r, a]),
  ];
  const { peak, sources } = summarize(
    steps.map(({ index, bytes, lowerBoundBytes }) => ({
      at: index,
      bytes,
      lower: lowerBoundBytes,
    })),
    budget,
  );
  const local = summarize(
    [source, peak, target].map(({ peakBytes, lowerBoundBytes }, at) => ({
      at,
      bytes: peakBytes,
      lower: lowerBoundBytes,
    })),
    budget,
  ).peak;
  return {
    ...peak,
    steps,
    peakSteps: peak.peakBytes === null ? [] : sources,
    lowerBoundSteps: sources,
    local,
    onlyTransitionOver: isOver(peak.status) && isWithin(source.status) && isWithin(target.status),
  };
}

function evaluateBoundary(
  from: AdapterSequenceRow,
  to: AdapterSequenceRow,
  scratchBytes: number | null,
  budget: number,
) {
  const source = steady(from);
  const target = steady(to);
  const components = {
    r: object("resident", from.estimate.components.resident, null, ""),
    w: object(
      "old-workspace",
      from.estimate.components.updateWorkspace,
      from.index,
      ADAPTER_UNKNOWN_REASONS.updateWorkspace,
    ),
    a: object(
      "new-activation",
      to.estimate.components.activations,
      to.index,
      ADAPTER_UNKNOWN_REASONS.activations,
    ),
    s: object("scratch", scratchBytes, null, "Transition scratch size was not specified"),
  };
  const l = evaluateOrder("release-first", components, source, target, budget);
  const h = evaluateOrder("allocate-first", components, source, target, budget);
  const lowerBytes = l.peakBytes;
  const upperBytes = h.peakBytes;
  const status: RangeStatus =
    isOver(l.status) && isOver(h.status)
      ? "both-over"
      : lowerBytes === null || upperBytes === null
        ? "insufficient-evidence"
        : upperBytes <= budget
          ? "both-within"
          : "order-dependent";
  return {
    fromIndex: from.index,
    toIndex: to.index,
    source,
    target,
    orders: { "release-first": l, "allocate-first": h } satisfies Record<
      TransitionOrder,
      BoundaryOrder
    >,
    range: {
      lowerBytes,
      upperBytes,
      savingsBytes: lowerBytes === null || upperBytes === null ? null : upperBytes - lowerBytes,
      status,
    },
  };
}

type PositionPeak = { position: TransitionPosition } & TransitionPeak;
type FirstKind =
  | "starts-over"
  | "first-over"
  | "first-uncertain"
  | "insufficient-evidence"
  | "all-within";

function evaluatePath(
  rows: AdapterSequenceRow[],
  boundaries: ReturnType<typeof evaluateBoundary>[],
  order: TransitionOrder,
  budget: number,
) {
  const positions: PositionPeak[] = [];
  for (const row of rows) {
    const boundary = boundaries[row.index - 2];
    if (boundary) {
      const { peakBytes, lowerBoundBytes, marginBytes, minimumExcessBytes, status } =
        boundary.orders[order];
      positions.push({
        position: { kind: "transition", fromIndex: boundary.fromIndex, toIndex: boundary.toIndex },
        peakBytes,
        lowerBoundBytes,
        marginBytes,
        minimumExcessBytes,
        status,
      });
    }
    positions.push({ position: { kind: "node", index: row.index }, ...steady(row) });
  }
  const overIndex = positions.findIndex((entry) => isOver(entry.status));
  const unknownIndex = positions.findIndex((entry) => entry.status === "insufficient-evidence");
  const firstOver = positions[overIndex];
  const firstUnknown = positions[unknownIndex];
  const kind: FirstKind =
    overIndex === 0
      ? "starts-over"
      : firstOver
        ? unknownIndex !== -1 && unknownIndex < overIndex
          ? "first-uncertain"
          : "first-over"
        : firstUnknown
          ? "insufficient-evidence"
          : "all-within";
  const { peak, sources } = summarize(
    positions.map(({ position, peakBytes, lowerBoundBytes }) => ({
      at: position,
      bytes: peakBytes,
      lower: lowerBoundBytes,
    })),
    budget,
  );
  return {
    positions,
    first: {
      kind,
      firstOver: firstOver?.position ?? null,
      firstUnknown: firstUnknown?.position ?? null,
      excessBytes: firstOver
        ? firstOver.marginBytes === null
          ? firstOver.minimumExcessBytes
          : -firstOver.marginBytes
        : null,
      excessIsLowerBound: firstOver?.minimumExcessBytes != null,
    },
    maximum: {
      ...peak,
      peakPositions: peak.peakBytes === null ? [] : sources,
      lowerBoundPositions: sources,
    },
  };
}

/** Evaluate only the two declared whole-object lifetimes; this is not an allocator simulation. */
export function estimateAdapterTransition(
  source: AdapterSequenceSource,
  nodes: readonly AdapterSequenceNode[],
  scratchMiB: number | null,
) {
  const scratchBytes = scratchMiB === null ? null : validateScratch(scratchMiB) * MIB;
  const sequence = estimateAdapterSequence(source, nodes);
  const budgetBytes = sequence.rows[0]?.estimate.budgetBytes ?? 0;
  const boundaries: ReturnType<typeof evaluateBoundary>[] = [];
  let previous: AdapterSequenceRow | undefined;
  for (const row of sequence.rows) {
    if (previous) boundaries.push(evaluateBoundary(previous, row, scratchBytes, budgetBytes));
    previous = row;
  }
  return {
    ruleId: ADAPTER_TRANSITION_RULE,
    sequence,
    budgetBytes,
    scratchMiB,
    boundaries,
    paths: {
      "release-first": evaluatePath(sequence.rows, boundaries, "release-first", budgetBytes),
      "allocate-first": evaluatePath(sequence.rows, boundaries, "allocate-first", budgetBytes),
    },
  };
}

export type AdapterTransitionEstimate = ReturnType<typeof estimateAdapterTransition>;
