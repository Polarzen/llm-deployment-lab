import {
  type AdapterBudget,
  type AdapterBudgetStatus,
  type AdapterEstimate,
  AdapterInputError,
  type AdapterLayoutId,
  type AdapterPlan,
  compareAdapterMemory,
  DEFAULT_ADAPTER_BUDGET,
  defaultAdapterPlan,
  estimateAdapterMemory,
} from "./adapter-memory.ts";

export const ADAPTER_SEQUENCE_RULE = "adapter-sequence-v1";
export const ADAPTER_SEQUENCE_LIMIT = 16;
const NODE_FIELDS = ["microBatch", "sequenceLength", "gradientAccumulation", "activation"] as const;
export type AdapterSequenceNode = Pick<AdapterPlan, (typeof NODE_FIELDS)[number]>;

export interface AdapterSequenceSource {
  readonly layoutId: AdapterLayoutId;
  readonly plan: AdapterPlan;
  readonly budget: AdapterBudget;
}

export function createAdapterSequenceSource(
  layoutId: AdapterLayoutId,
  plan: AdapterPlan,
  budget: AdapterBudget,
): AdapterSequenceSource {
  if (plan === null || typeof plan !== "object" || Array.isArray(plan))
    throw new AdapterInputError("plan", "must be an object");
  if (budget === null || typeof budget !== "object" || Array.isArray(budget))
    throw new AdapterInputError("budget", "must be an object");
  const targets = plan.targets;
  if (!Array.isArray(targets))
    throw new AdapterInputError("targets", "select at least one projection");
  const snapshot: AdapterSequenceSource = {
    layoutId,
    plan: {
      method: plan.method,
      targets: [...targets],
      firstLayer: plan.firstLayer,
      lastLayer: plan.lastLayer,
      rank: plan.rank,
      microBatch: plan.microBatch,
      sequenceLength: plan.sequenceLength,
      gradientAccumulation: plan.gradientAccumulation,
      adapterBytes: plan.adapterBytes,
      gradientBytes: plan.gradientBytes,
      fp32Master: plan.fp32Master,
      activation: plan.activation,
      dequantization: plan.dequantization,
      forwardWorkspaceMiB: plan.forwardWorkspaceMiB,
      updateWorkspaceMiB: plan.updateWorkspaceMiB,
    },
    budget: {
      capacityBytes: budget.capacityBytes,
      reservedBytes: budget.reservedBytes,
      otherBytes: budget.otherBytes,
    },
  };
  estimateAdapterMemory(snapshot.layoutId, snapshot.plan, snapshot.budget);
  return snapshot;
}

export function adapterSequenceNodeFromPlan(plan: AdapterPlan): AdapterSequenceNode {
  const { microBatch, sequenceLength, gradientAccumulation, activation } = plan;
  return { microBatch, sequenceLength, gradientAccumulation, activation };
}

function readNode(value: unknown, index: number): AdapterSequenceNode {
  // Public diagnostics use the same one-based index as the displayed rows.
  const prefix = `nodes[${index}]`;
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new AdapterInputError(prefix, "must be a node object");
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    throw new AdapterInputError(prefix, "must be a plain node object");
  for (const field of NODE_FIELDS) {
    if (!Object.hasOwn(value, field)) throw new AdapterInputError(`${prefix}.${field}`, "required");
  }
  for (const field of Reflect.ownKeys(value)) {
    if (!NODE_FIELDS.some((allowed) => allowed === field))
      throw new AdapterInputError(`${prefix}.${String(field)}`, "unexpected field");
  }
  for (const field of NODE_FIELDS) {
    if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, field) ?? {}, "value"))
      throw new AdapterInputError(`${prefix}.${field}`, "must be a data property");
  }
  const { microBatch, sequenceLength, gradientAccumulation, activation } =
    value as AdapterSequenceNode;
  return { microBatch, sequenceLength, gradientAccumulation, activation };
}

type InputChange = {
  [K in keyof AdapterSequenceNode]: {
    field: K;
    before: AdapterSequenceNode[K];
    after: AdapterSequenceNode[K];
  };
}[keyof AdapterSequenceNode];

function inputChanges(before: AdapterSequenceNode, after: AdapterSequenceNode): InputChange[] {
  const changes: InputChange[] = [];
  for (const field of NODE_FIELDS) {
    if (before[field] !== after[field])
      changes.push({ field, before: before[field], after: after[field] } as InputChange);
  }
  return changes;
}

export interface AdapterSequenceRow {
  index: number;
  node: AdapterSequenceNode;
  estimate: AdapterEstimate;
  previous: {
    index: number;
    inputChanges: InputChange[];
    effectiveBatch: { before: number; after: number; delta: number };
    nominalTokens: { before: number; after: number; delta: number };
    comparison: ReturnType<typeof compareAdapterMemory>;
  } | null;
}

export interface AdapterSequenceTransition {
  fromIndex: number;
  toIndex: number;
  kind: "over" | "recovered";
}

type FirstKind =
  | "starts-over"
  | "first-over"
  | "first-uncertain"
  | "insufficient-evidence"
  | "all-within";

function change(before: number, after: number) {
  return { before, after, delta: after - before };
}

function over(status: AdapterBudgetStatus): boolean | null {
  if (status === "insufficient-evidence") return null;
  return status === "over-budget" || status === "at-least-over-budget";
}

/** Compare independently evaluated update windows in the supplied order. */
export function estimateAdapterSequence(
  input: AdapterSequenceSource,
  nodes: readonly AdapterSequenceNode[],
  firstIndex = 1,
) {
  if (!Array.isArray(nodes) || nodes.length < 1 || nodes.length > ADAPTER_SEQUENCE_LIMIT)
    throw new AdapterInputError("nodes", "must contain from 1 through 16 nodes");
  if (
    !Number.isSafeInteger(firstIndex) ||
    firstIndex < 1 ||
    firstIndex + nodes.length - 1 > ADAPTER_SEQUENCE_LIMIT
  )
    throw new AdapterInputError("firstIndex", "must preserve original node indexes");
  const source = createAdapterSequenceSource(input.layoutId, input.plan, input.budget);
  const rows: AdapterSequenceRow[] = [];
  const transitions: AdapterSequenceTransition[] = [];
  let firstOver: AdapterSequenceRow | null = null;
  let firstUnknownIndex: number | null = null;
  let allPeaksKnown = true;
  let lowerBoundBytes = 0;
  let lowerBoundIndexes: number[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const index = i + firstIndex;
    if (!Object.hasOwn(nodes, i)) throw new AdapterInputError(`nodes[${index}]`, "missing node");
    const node = readNode(nodes[i], index);
    let estimate: AdapterEstimate;
    try {
      estimate = estimateAdapterMemory(source.layoutId, { ...source.plan, ...node }, source.budget);
    } catch (error) {
      if (!(error instanceof AdapterInputError)) throw error;
      throw new AdapterInputError(
        `nodes[${index}].${error.field}`,
        error.message.slice(error.field.length + 2),
      );
    }
    const previous = rows.at(-1);
    const row: AdapterSequenceRow = {
      index,
      node,
      estimate,
      previous: previous
        ? {
            index: previous.index,
            inputChanges: inputChanges(previous.node, node),
            effectiveBatch: change(previous.estimate.effectiveBatch, estimate.effectiveBatch),
            nominalTokens: change(previous.estimate.nominalTokens, estimate.nominalTokens),
            comparison: compareAdapterMemory(previous.estimate, estimate),
          }
        : null,
    };
    rows.push(row);
    const currentOver = over(estimate.status);
    if (currentOver === null) firstUnknownIndex ??= index;
    if (currentOver === true) firstOver ??= row;
    if (previous) {
      const previousOver = over(previous.estimate.status);
      if (previousOver !== null && currentOver !== null && previousOver !== currentOver)
        transitions.push({
          fromIndex: previous.index,
          toIndex: index,
          kind: currentOver ? "over" : "recovered",
        });
    }
    // With complete evidence each node's lower bound equals its exact peak.
    if (estimate.peakBytes === null) allPeaksKnown = false;
    if (estimate.lowerBoundBytes > lowerBoundBytes) {
      lowerBoundBytes = estimate.lowerBoundBytes;
      lowerBoundIndexes = [];
    }
    if (estimate.lowerBoundBytes === lowerBoundBytes) lowerBoundIndexes.push(index);
  }
  const firstOverIndex = firstOver?.index ?? null;
  let kind: FirstKind;
  if (firstOverIndex === firstIndex) kind = "starts-over";
  else if (firstOverIndex !== null)
    kind =
      firstUnknownIndex !== null && firstUnknownIndex < firstOverIndex
        ? "first-uncertain"
        : "first-over";
  else kind = firstUnknownIndex === null ? "all-within" : "insufficient-evidence";
  const overMargin = firstOver?.estimate.marginBytes;
  const minimumExcess = firstOver?.estimate.minimumExcessBytes ?? null;
  const effectiveBudget = rows[0]?.estimate.budgetBytes ?? 0;

  return {
    ruleId: ADAPTER_SEQUENCE_RULE,
    source,
    rows,
    first: {
      kind,
      firstOverIndex,
      firstUnknownIndex,
      excessBytes: typeof overMargin === "number" ? -overMargin : minimumExcess,
      excessIsLowerBound: minimumExcess !== null,
    },
    transitions,
    maximum: {
      peakBytes: allPeaksKnown ? lowerBoundBytes : null,
      peakIndexes: allPeaksKnown ? [...lowerBoundIndexes] : [],
      minimumMarginBytes: allPeaksKnown ? effectiveBudget - lowerBoundBytes : null,
      lowerBoundBytes,
      lowerBoundIndexes,
    },
  };
}

export type AdapterSequenceEstimate = ReturnType<typeof estimateAdapterSequence>;

export function defaultAdapterSequence(): {
  source: AdapterSequenceSource;
  nodes: AdapterSequenceNode[];
} {
  const layoutId = "wide-gqa-v1";
  const source = createAdapterSequenceSource(
    layoutId,
    defaultAdapterPlan(layoutId, "qlora"),
    DEFAULT_ADAPTER_BUDGET,
  );
  const values = [
    [1, 2048, 8, "layerwise"],
    [2, 4096, 4, "layerwise"],
    [4, 4096, 2, "layerwise"],
    [4, 4096, 2, "segment4"],
    [4, 4096, 8, "segment4"],
    [11, 4096, 8, "segment4"],
    [12, 4096, 8, "segment4"],
  ] as const;
  const nodes = values.map(([microBatch, sequenceLength, gradientAccumulation, activation]) => ({
    microBatch,
    sequenceLength,
    gradientAccumulation,
    activation,
  }));
  return { source, nodes };
}
