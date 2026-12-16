import type { ByteEvidence } from "./resource-evidence.ts";

export const ADAPTER_MEMORY_RULE = "adapter-memory-v1";
export const ADAPTER_QUANTIZATION_RULE = "synthetic-int4-row64-v1";
export const MIB = 2 ** 20;
export const GIB = 2 ** 30;
export const ADAPTER_BUDGET_MAX_CAPACITY_BYTES = 128 * GIB;
export const TARGET_IDS = Object.freeze([
  "q_proj",
  "k_proj",
  "v_proj",
  "o_proj",
  "gate_proj",
  "up_proj",
  "down_proj",
] as const);
export type TargetId = (typeof TARGET_IDS)[number];
export type AdapterMethod = "lora" | "qlora";
export type ActivationStrategy = "layerwise" | "segment4" | null;

export const ADAPTER_LAYOUTS = Object.freeze({
  "small-mha-v1": Object.freeze({
    id: "small-mha-v1",
    name: "Synthetic Small MHA",
    layers: 2,
    hidden: 128,
    queryHeads: 4,
    kvHeads: 4,
    headDim: 32,
    intermediate: 288,
    vocab: 1024,
    maxSequenceLength: 2048,
  }),
  "wide-gqa-v1": Object.freeze({
    id: "wide-gqa-v1",
    name: "Synthetic Wide GQA",
    layers: 32,
    hidden: 4096,
    queryHeads: 32,
    kvHeads: 8,
    headDim: 128,
    intermediate: 11008,
    vocab: 32000,
    maxSequenceLength: 8192,
  }),
});
export type AdapterLayoutId = keyof typeof ADAPTER_LAYOUTS;
export type LayoutId = AdapterLayoutId;
export interface AdapterPlan {
  method: AdapterMethod;
  targets: TargetId[];
  firstLayer: number;
  lastLayer: number;
  rank: number;
  microBatch: number;
  sequenceLength: number;
  gradientAccumulation: number;
  adapterBytes: 2 | 4;
  gradientBytes: 2 | 4;
  fp32Master: boolean;
  activation: ActivationStrategy;
  dequantization: "single-matrix" | null;
  forwardWorkspaceMiB: number | null;
  updateWorkspaceMiB: number | null;
}

export interface AdapterBudget {
  capacityBytes: number;
  reservedBytes: number;
  otherBytes: number;
}

export const DEFAULT_ADAPTER_BUDGET: Readonly<AdapterBudget> = Object.freeze({
  capacityBytes: 8 * GIB,
  reservedBytes: 512 * MIB,
  otherBytes: 0,
});

export class AdapterInputError extends RangeError {
  readonly field: string;
  constructor(field: string, message: string) {
    super(field + ": " + message);
    this.name = "AdapterInputError";
    this.field = field;
  }
}

function integer(
  value: unknown,
  field: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): bigint {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new AdapterInputError(field, "must be an integer from " + min + " through " + max);
  return BigInt(value);
}

export function parseAdapterInteger(text: string, field: string): number {
  if (typeof text !== "string" || text.length === 0 || /[^0-9]/.test(text))
    throw new AdapterInputError(field, "must contain decimal digits only");
  const value = Number(text);
  integer(value, field, 0);
  return value;
}

function safe(value: bigint, field: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new AdapterInputError(field, "derived value is outside the safe integer range");
  return number;
}

function sum(values: readonly bigint[]): bigint {
  return values.reduce((total, value) => total + value, 0n);
}

function max(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

function getLayout(id: AdapterLayoutId) {
  if (typeof id !== "string" || !Object.hasOwn(ADAPTER_LAYOUTS, id))
    throw new AdapterInputError("layout", "unknown synthetic layout");
  return ADAPTER_LAYOUTS[id];
}

function checkMethod(method: AdapterMethod) {
  if (method !== "lora" && method !== "qlora")
    throw new AdapterInputError("method", "must be lora or qlora");
}

export function defaultAdapterPlan(layoutId: AdapterLayoutId, method: AdapterMethod): AdapterPlan {
  const layout = getLayout(layoutId);
  checkMethod(method);
  return {
    method,
    targets: ["q_proj", "v_proj"],
    firstLayer: 1,
    lastLayer: layout.layers,
    rank: 16,
    microBatch: 1,
    sequenceLength: 2048,
    gradientAccumulation: 8,
    adapterBytes: 2,
    gradientBytes: 2,
    fp32Master: true,
    activation: "layerwise",
    dequantization: "single-matrix",
    forwardWorkspaceMiB: 256,
    updateWorkspaceMiB: 128,
  };
}

function ceil(n: bigint, d: bigint) {
  return (n + d - 1n) / d;
}

function rowEncoding(i: bigint, o: bigint) {
  const blocks = o * ceil(i, 64n);
  return {
    blocks,
    paddingSlots: blocks * 64n - i * o,
    payloadBytes: blocks * 32n,
    metadataBytes: blocks * 4n,
  };
}

export function quantizeAdapterRows(input: number, output: number) {
  const q = rowEncoding(integer(input, "input", 1), integer(output, "output", 1));
  return {
    blocks: safe(q.blocks, "blocks"),
    paddingSlots: safe(q.paddingSlots, "paddingSlots"),
    payloadBytes: safe(q.payloadBytes, "payloadBytes"),
    metadataBytes: safe(q.metadataBytes, "metadataBytes"),
  };
}

export function activationSlots(layers: number, strategy: ActivationStrategy): number | null {
  const l = integer(layers, "layers", 1);
  if (strategy === null) return null;
  if (strategy === "layerwise") return layers;
  if (strategy === "segment4") return safe(ceil(l, 4n) + (l < 4n ? l : 4n) - 1n, "activationSlots");
  throw new AdapterInputError("activation", "unknown activation strategy");
}

function requireObject(x: unknown, field: string): void {
  if (typeof x !== "object" || x === null || Array.isArray(x))
    throw new AdapterInputError(field, "must be an object");
}

function workspace(value: number | null, field: string): bigint | null {
  return value === null ? null : integer(value, field, 0, 16384) * BigInt(MIB);
}

function budgetFor(budget: AdapterBudget): bigint {
  requireObject(budget, "budget");
  const capacity = integer(
    budget.capacityBytes,
    "capacityBytes",
    1,
    ADAPTER_BUDGET_MAX_CAPACITY_BYTES,
  );
  const reserved = integer(budget.reservedBytes, "reservedBytes", 0, budget.capacityBytes);
  const other = integer(budget.otherBytes, "otherBytes", 0, budget.capacityBytes);
  if (reserved + other > capacity)
    throw new AdapterInputError("otherBytes", "reservedBytes plus otherBytes exceeds capacity");
  return capacity - reserved - other;
}

const UNKNOWN_REASONS = {
  activations: "Saved activation strategy was not specified",
  dequantization: "QLoRA temporary dequantization buffer was not specified",
  forwardWorkspace: "Extra forward/backward workspace was not specified",
  updateWorkspace: "Extra update workspace was not specified",
};
export type AdapterUnknown = keyof typeof UNKNOWN_REASONS;
export const ADAPTER_UNKNOWN_REASONS = Object.freeze(UNKNOWN_REASONS);
export type AdapterStage = "forward-backward" | "update" | "both";
export type AdapterBudgetStatus =
  | "within-budget"
  | "exact-budget"
  | "over-budget"
  | "at-least-over-budget"
  | "insufficient-evidence";
export const ADAPTER_ASSUMPTIONS = Object.freeze([
  "Only synthetic geometry; shared tied embeddings counted once, two normalization vectors per layer plus one final vector.",
  "Synthetic row-local four-bit blocks: 64 slots, 32 payload bytes and 4 metadata bytes; other frozen elements use 2 B.",
  "Frozen base resident; adapter gradients are reused; two FP32 AdamW-style states; no extra FP32 copy for 4 B adapter weights.",
  "One virtual GPU; full equal-length batches; activation slots represent hidden-state buffers only.",
  "Forward/backward activation, dequantization and extra workspace coexist; they are released before the update workspace.",
  "No attention intermediates, paging, double quantization, allocator overhead, measured hardware peak, performance or training outcome is inferred.",
]);

function evidence(
  bytes: number | null,
  component: string,
  confidence: "Exact Metadata" | "Analytical Estimate",
  missing?: string,
): ByteEvidence {
  const rule = ADAPTER_MEMORY_RULE;
  const source = "Synthetic layout and explicit assumptions: " + component;
  if (bytes === null)
    return {
      confidence: "Unknown",
      bytes,
      rule,
      source,
      missing: missing ?? "One or more components were not specified",
    };
  return { confidence, bytes, rule, source, assumptions: [...ADAPTER_ASSUMPTIONS] };
}

function phase(resident: bigint, items: readonly [AdapterUnknown, bigint | null][]) {
  const unknowns: AdapterUnknown[] = [];
  let lowerBound = resident;
  for (const [key, bytes] of items) {
    if (bytes === null) unknowns.push(key);
    else lowerBound += bytes;
  }
  return {
    bytes: unknowns.length === 0 ? safe(lowerBound, "phase.bytes") : null,
    lowerBoundBytes: safe(lowerBound, "phase.lowerBoundBytes"),
    unknowns,
  };
}

const MAX_ADAPTER_RANK = 256;

function adapterGeometry(layout: ReturnType<typeof getLayout>) {
  const l = integer(layout.layers, "layout.layers", 1);
  const h = integer(layout.hidden, "layout.hidden", 1);
  const qh = integer(layout.queryHeads, "layout.queryHeads", 1);
  const kh = integer(layout.kvHeads, "layout.kvHeads", 1);
  if (qh % kh !== 0n)
    throw new AdapterInputError("layout.kvHeads", "must divide the query head count");
  const d = integer(layout.headDim, "layout.headDim", 1);
  const q = qh * d,
    k = kh * d;
  const f = integer(layout.intermediate, "layout.intermediate", 1);
  const v = integer(layout.vocab, "layout.vocab", 1);
  integer(layout.maxSequenceLength, "layout.maxSequenceLength", 1);
  const shapes = {
    q_proj: [h, q],
    k_proj: [h, k],
    v_proj: [h, k],
    o_proj: [q, h],
    gate_proj: [h, f],
    up_proj: [h, f],
    down_proj: [f, h],
  } as const satisfies Record<TargetId, readonly [bigint, bigint]>;
  return { l, h, v, shapes };
}

export type AdapterLayoutField = "firstLayer" | "lastLayer" | "rank" | "sequenceLength";
const layoutFields = ["firstLayer", "lastLayer", "rank", "sequenceLength"] as const;
export type AdapterLayoutDraft = Record<AdapterLayoutField, string | null> & {
  targets: readonly TargetId[];
};
export type AdapterLayoutIssue = {
  field: AdapterLayoutField | "targets";
  kind: "text" | "below" | "above" | "inverted" | "targets";
  raw: string | null;
  max?: number;
};
const rankFits = (rank: bigint, [input, output]: readonly [bigint, bigint]) =>
  rank <= input && rank <= output;

export function adapterLayoutLimits(id: AdapterLayoutId, targets: readonly TargetId[]) {
  const layout = getLayout(id);
  const { shapes } = adapterGeometry(layout);
  const valid =
    targets.length > 0 &&
    new Set(targets).size === targets.length &&
    targets.every((target) => Object.hasOwn(shapes, target));
  const rank = valid
    ? targets.reduce(
        (limit, target) => Math.min(limit, ...shapes[target].map(Number)),
        MAX_ADAPTER_RANK,
      )
    : null;
  const rankTargets =
    rank === null
      ? []
      : TARGET_IDS.filter(
          (target) => targets.includes(target) && Math.min(...shapes[target].map(Number)) === rank,
        );
  return { layers: layout.layers, sequenceLength: layout.maxSequenceLength, rank, rankTargets };
}

/** Structural checks only: never mutates draft text, sets a budget, or calculates a result. */
export function inspectAdapterLayout(id: AdapterLayoutId, draft: AdapterLayoutDraft) {
  const limits = adapterLayoutLimits(id, draft.targets);
  const maxes = {
    firstLayer: limits.layers,
    lastLayer: limits.layers,
    rank: limits.rank ?? MAX_ADAPTER_RANK,
    sequenceLength: limits.sequenceLength,
  };
  const values: Record<AdapterLayoutField, number | null> = {
    firstLayer: null,
    lastLayer: null,
    rank: null,
    sequenceLength: null,
  };
  const issues: AdapterLayoutIssue[] = [];
  for (const field of layoutFields) {
    const raw = draft[field];
    if (raw !== null) {
      try {
        values[field] = parseAdapterInteger(raw, field);
      } catch (error) {
        if (!(error instanceof AdapterInputError)) throw error;
      }
    }
    const n = values[field];
    if (n === null) issues.push({ field, kind: "text", raw });
    else if (n < 1) issues.push({ field, kind: "below", raw });
    else if (n > maxes[field]) issues.push({ field, kind: "above", raw, max: maxes[field] });
    if (field === "lastLayer" && n !== null && values.firstLayer !== null && values.firstLayer > n)
      issues.push({ field, kind: "inverted", raw });
  }
  if (limits.rank === null) issues.push({ field: "targets", kind: "targets", raw: null });
  return { limits, values, issues };
}

export function estimateAdapterMemory(
  layoutId: AdapterLayoutId,
  plan: AdapterPlan,
  budget: AdapterBudget,
) {
  const layout = getLayout(layoutId);
  const budgetBig = budgetFor(budget);
  requireObject(plan, "plan");
  checkMethod(plan.method);
  const { l, h, v, shapes } = adapterGeometry(layout);
  const first = integer(plan.firstLayer, "firstLayer", 1, layout.layers);
  const last = integer(plan.lastLayer, "lastLayer", plan.firstLayer, layout.layers);
  const layerCount = last - first + 1n;
  const rank = integer(plan.rank, "rank", 1, MAX_ADAPTER_RANK);
  const b = integer(plan.microBatch, "microBatch", 1, 64);
  const s = integer(plan.sequenceLength, "sequenceLength", 1, layout.maxSequenceLength);
  const g = integer(plan.gradientAccumulation, "gradientAccumulation", 1, 128);
  if (!Array.isArray(plan.targets) || plan.targets.length === 0)
    throw new AdapterInputError("targets", "select at least one projection");
  const selected = new Set<TargetId>();
  for (const id of plan.targets) {
    if (typeof id !== "string" || !Object.hasOwn(shapes, id))
      throw new AdapterInputError("targets", "unknown projection");
    if (selected.has(id)) throw new AdapterInputError("targets", "duplicate projection: " + id);
    selected.add(id);
    if (!rankFits(rank, shapes[id]))
      throw new AdapterInputError("rank", "exceeds min(input, output) for " + id);
  }
  if (plan.adapterBytes !== 2 && plan.adapterBytes !== 4)
    throw new AdapterInputError("adapterBytes", "must be 2 or 4");
  if (plan.gradientBytes !== 2 && plan.gradientBytes !== 4)
    throw new AdapterInputError("gradientBytes", "must be 2 or 4");
  if (typeof plan.fp32Master !== "boolean")
    throw new AdapterInputError("fp32Master", "must be boolean");
  if (plan.dequantization !== "single-matrix" && plan.dequantization !== null)
    throw new AdapterInputError("dequantization", "must be single-matrix or null");
  const slots = activationSlots(layout.layers, plan.activation);
  const forwardWorkspace = workspace(plan.forwardWorkspaceMiB, "forwardWorkspaceMiB");
  const updateWorkspace = workspace(plan.updateWorkspaceMiB, "updateWorkspaceMiB");

  let linear = 0n,
    blocks = 0n,
    largest = 0n,
    trainable = 0n;
  const targets = TARGET_IDS.flatMap((id) => {
    const [i, o] = shapes[id];
    linear += i * o * l;
    largest = max(largest, i * o);
    blocks += rowEncoding(i, o).blocks * l;
    if (!selected.has(id)) return [];
    const a = rank * i,
      bb = rank * o,
      total = (a + bb) * layerCount;
    trainable += total;
    const input = safe(i, "input"),
      output = safe(o, "output"),
      r = plan.rank;
    return [
      {
        id,
        input,
        output,
        rank: r,
        wShape: [output, input],
        aShape: [r, input],
        bShape: [output, r],
        aParameters: safe(a, "aParameters"),
        bParameters: safe(bb, "bParameters"),
        perLayerParameters: safe(a + bb, "perLayerParameters"),
        layerCount: safe(layerCount, "layerCount"),
        totalParameters: safe(total, "target.totalParameters"),
      },
    ];
  });
  const other = v * h + (2n * l + 1n) * h;
  const baseParameters = linear + other;
  const quant = plan.method === "qlora";
  const weights = quant ? blocks * 36n + other * 2n : baseParameters * 2n;
  const base = {
    linearElements: safe(linear, "linearElements"),
    otherElements: safe(other, "otherElements"),
    baseParameters: safe(baseParameters, "baseParameters"),
    blocks: safe(quant ? blocks : 0n, "blocks"),
    paddingSlots: safe(quant ? blocks * 64n - linear : 0n, "paddingSlots"),
    payloadBytes: safe(quant ? blocks * 32n : linear * 2n, "payloadBytes"),
    metadataBytes: safe(quant ? blocks * 4n : 0n, "metadataBytes"),
    otherBytes: safe(other * 2n, "otherBytes"),
    weightBytes: safe(weights, "weightBytes"),
    encoding: quant ? ADAPTER_QUANTIZATION_RULE : "synthetic-frozen-2byte-v1",
    tiedEmbeddingElements: safe(v * h, "tiedEmbeddingElements"),
    normalizationElements: safe((2n * l + 1n) * h, "normalizationElements"),
  };
  const w = trainable * BigInt(plan.adapterBytes),
    grad = trainable * BigInt(plan.gradientBytes);
  const master = plan.adapterBytes === 2 && plan.fp32Master ? trainable * 4n : 0n;
  const opt = trainable * 8n,
    resident = sum([weights, w, grad, master, opt]);
  const activations = slots === null ? null : BigInt(slots) * b * s * h * 2n;
  const dequantization = !quant ? 0n : plan.dequantization === null ? null : 2n * largest;
  const forwardBackward = phase(resident, [
    ["activations", activations],
    ["dequantization", dequantization],
    ["forwardWorkspace", forwardWorkspace],
  ]);
  const update = phase(resident, [["updateWorkspace", updateWorkspace]]);
  const unknowns = [...forwardBackward.unknowns, ...update.unknowns];
  const lower = max(BigInt(forwardBackward.lowerBoundBytes), BigInt(update.lowerBoundBytes));
  const peak = forwardBackward.bytes === null || update.bytes === null ? null : lower;
  const margin = peak === null ? null : budgetBig - peak;
  const excess = peak === null && lower > budgetBig ? lower - budgetBig : null;
  const dominantStage: AdapterStage | null =
    peak === null
      ? null
      : forwardBackward.bytes === update.bytes
        ? "both"
        : forwardBackward.lowerBoundBytes > update.lowerBoundBytes
          ? "forward-backward"
          : "update";
  const status: AdapterBudgetStatus =
    margin === null
      ? excess === null
        ? "insufficient-evidence"
        : "at-least-over-budget"
      : margin === 0n
        ? "exact-budget"
        : margin > 0n
          ? "within-budget"
          : "over-budget";
  const nullable = (value: bigint | null, field: string) =>
    value === null ? null : safe(value, field);
  const components = {
    baseWeights: base.weightBytes,
    adapterWeights: safe(w, "adapterWeights"),
    gradients: safe(grad, "gradients"),
    masterCopy: safe(master, "masterCopy"),
    optimizerStates: safe(opt, "optimizerStates"),
    resident: safe(resident, "resident"),
    activations: nullable(activations, "activations"),
    dequantization: nullable(dequantization, "dequantization"),
    forwardWorkspace: nullable(forwardWorkspace, "forwardWorkspace"),
    updateWorkspace: nullable(updateWorkspace, "updateWorkspace"),
  };
  const trainableParameters = safe(trainable, "trainableParameters");
  const totalParameters = safe(baseParameters + trainable, "totalParameters");
  const componentEvidence = Object.entries(components).map(([field, bytes]) => ({
    field,
    ...evidence(
      bytes,
      field,
      field === "baseWeights" ? "Exact Metadata" : "Analytical Estimate",
      Object.hasOwn(UNKNOWN_REASONS, field) ? UNKNOWN_REASONS[field as AdapterUnknown] : undefined,
    ),
  }));
  return {
    layoutId,
    rule: ADAPTER_MEMORY_RULE,
    method: plan.method,
    assumptions: ADAPTER_ASSUMPTIONS,
    targets,
    base,
    trainableParameters,
    totalParameters,
    trainablePercent: (100 * trainableParameters) / totalParameters,
    matrixCount: safe(layerCount * BigInt(targets.length), "matrixCount"),
    effectiveBatch: safe(b * g, "effectiveBatch"),
    nominalTokens: safe(b * g * s, "nominalTokens"),
    activationSlots: slots,
    components,
    componentEvidence,
    forwardBackward,
    update,
    peakBytes: nullable(peak, "peakBytes"),
    lowerBoundBytes: safe(lower, "lowerBoundBytes"),
    budgetBytes: safe(budgetBig, "budgetBytes"),
    marginBytes: nullable(margin, "marginBytes"),
    minimumExcessBytes: nullable(excess, "minimumExcessBytes"),
    dominantStage,
    status,
    unknowns,
    realHardwarePeak: evidence(
      null,
      "realHardwarePeak",
      "Analytical Estimate",
      "No real hardware or framework measured",
    ),
  };
}

export type AdapterEstimate = ReturnType<typeof estimateAdapterMemory>;
function boundaryPoint(microBatch: number, estimate: AdapterEstimate) {
  const { peakBytes, marginBytes, dominantStage, lowerBoundBytes, minimumExcessBytes } = estimate;
  return { microBatch, peakBytes, marginBytes, dominantStage, lowerBoundBytes, minimumExcessBytes };
}
export type AdapterBoundaryPoint = ReturnType<typeof boundaryPoint>;
export interface AdapterBoundary {
  kind: "bounded" | "range-limit" | "none" | "unknown";
  maxMicroBatch: number | null;
  passing: AdapterBoundaryPoint | null;
  failing: AdapterBoundaryPoint | null;
  unknowns: AdapterUnknown[];
}
export function findMaxMicroBatch(
  layoutId: AdapterLayoutId,
  plan: AdapterPlan,
  budget: AdapterBudget,
): AdapterBoundary {
  requireObject(plan, "plan");
  integer(plan.microBatch, "microBatch", 1, 64);
  let passing: AdapterBoundaryPoint | null = null;
  for (let batch = 1; batch <= 64; batch++) {
    const estimate = estimateAdapterMemory(layoutId, { ...plan, microBatch: batch }, budget);
    const point = boundaryPoint(batch, estimate);
    const { marginBytes, minimumExcessBytes, unknowns } = estimate;
    if (marginBytes === null)
      return minimumExcessBytes === null
        ? { kind: "unknown", maxMicroBatch: null, passing: null, failing: null, unknowns }
        : { kind: "none", maxMicroBatch: null, passing: null, failing: point, unknowns };
    if (marginBytes < 0)
      return {
        kind: passing === null ? "none" : "bounded",
        maxMicroBatch: passing?.microBatch ?? null,
        passing,
        failing: point,
        unknowns: [],
      };
    passing = point;
  }
  return {
    kind: "range-limit",
    maxMicroBatch: passing?.microBatch ?? null,
    passing,
    failing: null,
    unknowns: [],
  };
}

type CompareField =
  | keyof AdapterEstimate["components"]
  | "trainableParameters"
  | "totalParameters"
  | "matrixCount"
  | "forwardBackward"
  | "update"
  | "peakBytes"
  | "budgetBytes"
  | "marginBytes";
export interface AdapterDifference {
  field: CompareField;
  left: number | null;
  right: number | null;
  delta: number | null;
  unknowns: AdapterUnknown[];
}
export function compareAdapterMemory(
  left: AdapterEstimate,
  right: AdapterEstimate,
): AdapterDifference[] {
  const entries = (x: AdapterEstimate): Record<CompareField, number | null> => ({
    trainableParameters: x.trainableParameters,
    totalParameters: x.totalParameters,
    matrixCount: x.matrixCount,
    ...x.components,
    forwardBackward: x.forwardBackward.bytes,
    update: x.update.bytes,
    peakBytes: x.peakBytes,
    budgetBytes: x.budgetBytes,
    marginBytes: x.marginBytes,
  });
  const l = entries(left),
    r = entries(right);
  const unknown = (x: AdapterEstimate, field: CompareField): AdapterUnknown[] => {
    if (field === "forwardBackward") return x.forwardBackward.unknowns;
    if (field === "update") return x.update.unknowns;
    if (field === "peakBytes" || field === "marginBytes") return x.unknowns;
    if (Object.hasOwn(UNKNOWN_REASONS, field)) return [field as AdapterUnknown];
    return [];
  };
  return (Object.keys(l) as CompareField[]).map((field) => {
    const a = l[field],
      b = r[field];
    return {
      field,
      left: a,
      right: b,
      delta: a === null || b === null ? null : safe(BigInt(b) - BigInt(a), field),
      unknowns: [
        ...new Set([
          ...(a === null ? unknown(left, field) : []),
          ...(b === null ? unknown(right, field) : []),
        ]),
      ],
    };
  });
}
