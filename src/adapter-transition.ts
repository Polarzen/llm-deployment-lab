import {
  ADAPTER_UNKNOWN_REASONS,
  type AdapterBudgetStatus,
  AdapterInputError,
  MIB,
  parseAdapterInteger,
} from "./adapter-memory.ts";
import {
  ADAPTER_SEQUENCE_LIMIT,
  type AdapterSequenceNode,
  type AdapterSequenceRow,
  type AdapterSequenceSource,
  estimateAdapterSequence,
} from "./adapter-sequence.ts";

export const ADAPTER_TRANSITION_RULE = "adapter-transition-v1";
export const ADAPTER_TRANSITION_MAX_SCRATCH_MIB = 16_384;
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
  if (
    !Number.isSafeInteger(scratchMiB) ||
    scratchMiB < 0 ||
    scratchMiB > ADAPTER_TRANSITION_MAX_SCRATCH_MIB
  )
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
  const arrivals = new Map(boundaries.map((boundary) => [boundary.toIndex, boundary]));
  for (const row of rows) {
    const boundary = arrivals.get(row.index);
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

export type AdapterTransitionScope = { kind: "full" } | { kind: "adjacent"; toIndex: number };

function rowsForScope(rows: AdapterSequenceRow[], scope: AdapterTransitionScope) {
  if (typeof scope !== "object" || scope === null)
    throw new AdapterInputError("scope", "must be full or adjacent");
  if (scope.kind === "full") return rows;
  if (scope.kind !== "adjacent")
    throw new AdapterInputError("scope.kind", "must be full or adjacent");
  if (!Number.isSafeInteger(scope.toIndex) || scope.toIndex < 2 || scope.toIndex > rows.length)
    throw new AdapterInputError("scope.toIndex", "must identify a row with a direct predecessor");
  return rows.slice(scope.toIndex - 2, scope.toIndex);
}

type Sequence = ReturnType<typeof estimateAdapterSequence>;

/** Evaluate only the two declared whole-object lifetimes; this is not an allocator simulation. */
export function estimateAdapterTransition(
  source: AdapterSequenceSource,
  nodes: readonly AdapterSequenceNode[],
  scratchMiB: number | null,
  scope: AdapterTransitionScope = { kind: "full" },
) {
  const scratchBytes = scratchMiB === null ? null : validateScratch(scratchMiB) * MIB;
  const sequence = estimateAdapterSequence(source, nodes);
  return evaluateTransitionRows(
    sequence,
    rowsForScope(sequence.rows, scope),
    scratchMiB,
    scratchBytes,
  );
}

export type AdapterTransitionDraft = readonly (AdapterSequenceNode | null)[];

/** A missing draft row outside an adjacent window cannot affect its path. */
export function estimateAdapterTransitionDraft(
  source: AdapterSequenceSource,
  nodes: AdapterTransitionDraft,
  scratchMiB: number | null,
  scope: AdapterTransitionScope = { kind: "full" },
  strictCompleteDraft = false,
) {
  if (
    !Array.isArray(nodes) ||
    nodes.length < 1 ||
    nodes.length > ADAPTER_SEQUENCE_LIMIT ||
    Array.from(nodes).some((n) => n !== null && (typeof n !== "object" || Array.isArray(n)))
  )
    throw new AdapterInputError("nodes", "must contain from 1 through 16 draft rows");
  // Preserve full sequence context for valid drafts, including the seven-row UI.
  if (!nodes.includes(null)) {
    try {
      return estimateAdapterTransition(
        source,
        nodes as readonly AdapterSequenceNode[],
        scratchMiB,
        scope,
      );
    } catch (error) {
      if (
        strictCompleteDraft ||
        scope?.kind !== "adjacent" ||
        !(error instanceof AdapterInputError)
      )
        throw error;
    }
  }
  if (!scope || scope.kind !== "adjacent")
    throw new AdapterInputError(
      "nodes",
      "repair the invalid sequence draft before analyzing the full path",
    );
  const j = scope.toIndex;
  if (!Number.isSafeInteger(j) || j < 2 || j > nodes.length)
    throw new AdapterInputError("scope.toIndex", "must identify a row with a direct predecessor");
  const scratchBytes = scratchMiB === null ? null : validateScratch(scratchMiB) * MIB;
  const local = nodes.slice(j - 2, j).map((draft, offset) => {
    if (!draft)
      throw new AdapterInputError("nodes[" + (j - 1 + offset) + "]", "repair this draft row");
    return draft;
  });
  const sequence = estimateAdapterSequence(source, local, j - 1);
  return evaluateTransitionRows(sequence, sequence.rows, scratchMiB, scratchBytes);
}

function evaluateTransitionRows(
  sequence: Sequence,
  rows: AdapterSequenceRow[],
  scratchMiB: number | null,
  scratchBytes: number | null,
) {
  const budgetBytes = sequence.rows[0]?.estimate.budgetBytes ?? 0;
  const boundaries: ReturnType<typeof evaluateBoundary>[] = [];
  let previous: AdapterSequenceRow | undefined;
  for (const row of rows) {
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
      "release-first": evaluatePath(rows, boundaries, "release-first", budgetBytes),
      "allocate-first": evaluatePath(rows, boundaries, "allocate-first", budgetBytes),
    },
  };
}

export type AdapterTransitionEstimate = ReturnType<typeof estimateAdapterTransition>;

/** Actual unknowns in chronological path order, without duplicates within a cut. */
export function transitionMissingReasons(base: AdapterTransitionEstimate, order: TransitionOrder) {
  const missing: { position: TransitionPosition; field: string; originNode: number | null }[] = [];
  for (const { position } of base.paths[order].positions) {
    if (position.kind === "node") {
      const row = base.sequence.rows.find((row) => row.index === position.index);
      for (const field of row?.estimate.unknowns ?? [])
        missing.push({ position, field, originNode: position.index });
    } else {
      const boundary = base.boundaries.find((cut) => cut.toIndex === position.toIndex);
      const seen = new Set<TransitionObjectKind>();
      for (const step of boundary?.orders[order].steps ?? []) {
        for (const part of step.objects) {
          if (part.bytes !== null || seen.has(part.kind)) continue;
          seen.add(part.kind);
          const field =
            part.kind === "old-workspace"
              ? "updateWorkspace"
              : part.kind === "scratch"
                ? "scratchMiB"
                : part.kind === "resident"
                  ? "resident"
                  : "activations";
          missing.push({ position, field, originNode: part.sourceIndex });
        }
      }
    }
  }
  return missing;
}
