import { architectureRules } from "./architecture-evidence.ts";
import { readStrictJson } from "./config-draft.ts";
import { faultRule } from "./faults.ts";
import { gpuPlacementRule, readGpuPlacement } from "./gpu-sharding.ts";
import { inferenceRules } from "./inference-frameworks.ts";
import { kvCoverageRule } from "./kv-coverage.ts";
import { prefillRule, prefixReuseRule } from "./prefill-scheduling.ts";
import { schedulingRule } from "./request-scheduling.ts";
import type { SchedulingInput } from "./scheduling-evidence.ts";
import { sharedPrefixRule } from "./shared-prefix.ts";
import { planLimit, pointLimit, readSweepPlan, type SweepPlan } from "./sweep-plan.ts";

type Dict = Record<string, unknown>;
function exact(raw: unknown, keys: readonly string[], path: string): Dict {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error(`${path}: expected an object`);
  const value = raw as Dict;
  for (const key of keys)
    if (!Object.hasOwn(value, key)) throw new Error(`${path}.${key}: missing`);
  for (const key of Object.keys(value))
    if (!keys.includes(key)) throw new Error(`${path}.${key}: unknown`);
  return value;
}
function positive(raw: unknown, path: string, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    Object.is(raw, -0) ||
    raw < min ||
    raw > max
  )
    throw new Error(`${path}: expected integer ${min}–${max}`);
  return raw;
}
function list(raw: unknown, path: string, max = pointLimit): unknown[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max)
    throw new Error(`${path}: expected 1–${max} explicit entries`);
  return raw;
}
function unique<T>(raw: unknown[], path: string, parse: (x: unknown, path: string) => T): T[] {
  const keys = new Set<string>();
  return raw.map((value, i) => {
    const at = `${path}[${i}]`;
    const parsed = parse(value, at);
    const key = JSON.stringify(parsed);
    if (keys.has(key)) throw new Error(`${at}: duplicate`);
    keys.add(key);
    return parsed;
  });
}

export function multiGpuWorkloadRules(
  view: SchedulingInput["view"],
  rule: SweepPlan["resourceRule"],
) {
  if (rule !== inferenceRules.vllm && rule !== inferenceRules.sglang)
    throw new Error("workload: requires vLLM or SGLang");
  return {
    placement: gpuPlacementRule,
    admission: "sharded-admission-v1",
    framework: rule,
    weights: architectureRules.weights,
    cache: architectureRules.cache,
    faults: faultRule,
    prefix: sharedPrefixRule,
    scheduling:
      view === "batch" ? schedulingRule : view === "prefill" ? prefillRule : prefixReuseRule,
    coverage: view === "batch" ? null : kvCoverageRule,
  };
}

export type MultiGpuSweepPlan = {
  kind: "llmlab-sweep";
  version: 5;
  projectSchema: 8;
  scene: SweepPlan["scene"];
  resourceRule: SweepPlan["resourceRule"];
  kvLayout: SweepPlan["kvLayout"];
  architectureRules: typeof architectureRules;
  sharedPrefixRule: typeof sharedPrefixRule;
  sharedPrefixTokens: number;
  placementRule: typeof gpuPlacementRule;
  deviceIds: string[];
  gpuLayers: number;
  grid: { contexts: number[]; parallels: number[]; layerSplits: number[][] };
  workload: SchedulingInput | null;
  workloadRules?: ReturnType<typeof multiGpuWorkloadRules>;
  budget: { maxPoints: number };
};

function readWorkload(raw: unknown): SchedulingInput | null {
  if (raw === null) return null;
  const view = (raw as { view?: unknown })?.view;
  if (view !== "batch" && view !== "prefill" && view !== "reuse")
    throw new Error("workload.view: unsupported");
  const row = exact(
    raw,
    view === "batch" ? ["view", "rows", "prefix"] : ["view", "rows", "prefix", "budget"],
    "workload",
  );
  const prefix = positive(row.prefix, "workload.prefix", 0);
  const seenIds = new Set<string>();
  const rows = list(row.rows, "workload.rows", 32).map((value, i) => {
    const path = `workload.rows[${i}]`;
    const r = exact(value, ["id", "arrivalStep", "inputTokens", "outputTokens"], path);
    if (typeof r.id !== "string" || !/^[A-Z][A-Z0-9]{0,7}$/.test(r.id) || seenIds.has(r.id))
      throw new Error(`${path}.id: invalid or duplicate`);
    seenIds.add(r.id);
    const inputTokens = positive(r.inputTokens, `${path}.inputTokens`);
    if (inputTokens < prefix) throw new Error(`${path}.inputTokens: below prefix`);
    return {
      id: r.id,
      arrivalStep: positive(r.arrivalStep, `${path}.arrivalStep`, 0, 4096),
      inputTokens,
      outputTokens: positive(r.outputTokens, `${path}.outputTokens`, 1, 512),
    };
  });
  return view === "batch"
    ? { view, rows, prefix }
    : { view, rows, prefix, budget: positive(row.budget, "workload.budget", 1, 32768) };
}

export function readMultiGpuSweepPlan(text: string): MultiGpuSweepPlan {
  const input = readStrictJson(text, planLimit, 8) as { workload?: unknown } | null;
  const row = exact(
    input,
    [
      "kind",
      "version",
      "projectSchema",
      "scene",
      "resourceRule",
      "kvLayout",
      "architectureRules",
      "sharedPrefixRule",
      "sharedPrefixTokens",
      "placementRule",
      "deviceIds",
      "gpuLayers",
      "grid",
      "workload",
      "budget",
      ...(input?.workload !== null ? ["workloadRules"] : []),
    ],
    "plan",
  );
  for (const [token] of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g)) {
    if (token[0] !== '"' && (/[.Ee]/.test(token) || token === "-0"))
      throw new Error("plan: decimal, exponent and negative-zero literals are not allowed");
  }
  if (row.kind !== "llmlab-sweep" || row.version !== 5 || row.projectSchema !== 8)
    throw new Error("plan: expected llmlab-sweep v5, projectSchema 8");
  if (row.placementRule !== gpuPlacementRule) throw new Error("placementRule: unsupported");
  // Reuse the existing strict resource, geometry, prefix and layout rule checks.
  const legacy = readSweepPlan(
    JSON.stringify({
      kind: row.kind,
      version: 4,
      projectSchema: 6,
      scene: row.scene,
      resourceRule: row.resourceRule,
      kvLayout: row.kvLayout,
      architectureRules: row.architectureRules,
      sharedPrefixRule: row.sharedPrefixRule,
      sharedPrefixTokens: row.sharedPrefixTokens,
      axis: "context",
      values: [1],
      budget: { maxPoints: 1 },
    }),
  );
  const ids = list(row.deviceIds, "deviceIds", 4);
  if (ids.length < 2) throw new Error("deviceIds: expected 2–4 cards");
  const deviceIds = unique(ids, "deviceIds", (v, p) => {
    if (typeof v !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(v))
      throw new Error(`${p}: invalid virtual device ID`);
    return v;
  });
  const gpuLayers = positive(row.gpuLayers, "gpuLayers");
  const maxPoints = positive(
    exact(row.budget, ["maxPoints"], "budget").maxPoints,
    "budget.maxPoints",
    1,
    pointLimit,
  );
  const grid = exact(row.grid, ["contexts", "parallels", "layerSplits"], "grid");
  const c = list(grid.contexts, "grid.contexts", planLimit);
  const p = list(grid.parallels, "grid.parallels", planLimit);
  const g = list(grid.layerSplits, "grid.layerSplits", planLimit);
  const count = c.length * p.length * g.length;
  if (count > maxPoints)
    throw new Error(
      `grid: ${c.length} × ${p.length} × ${g.length} = ${count} exceeds ${maxPoints}`,
    );
  const contexts = unique(c, "grid.contexts", positive);
  const parallels = unique(p, "grid.parallels", positive);
  const layerSplits = unique(g, "grid.layerSplits", (v, at) => {
    if (!Array.isArray(v) || v.length !== deviceIds.length)
      throw new Error(`${at}: incorrect card count`);
    const layers = v.map((value, i) => positive(value, `${at}[${i}]`));
    try {
      readGpuPlacement(
        {
          rule: gpuPlacementRule,
          shards: deviceIds.map((deviceId, i) => ({ deviceId, layers: layers[i] })),
        },
        gpuLayers,
      );
    } catch (error) {
      throw new Error(`${at}: ${error instanceof Error ? error.message : "invalid split"}`);
    }
    return layers;
  });
  const workload = readWorkload(row.workload);
  const workloadRules = workload
    ? multiGpuWorkloadRules(workload.view, legacy.resourceRule)
    : undefined;
  if (workloadRules) {
    const actual = exact(row.workloadRules, Object.keys(workloadRules), "workloadRules");
    for (const [key, expected] of Object.entries(workloadRules))
      if (actual[key] !== expected) throw new Error(`workloadRules.${key}: unsupported reference`);
  }
  return {
    kind: "llmlab-sweep",
    version: 5,
    projectSchema: 8,
    scene: legacy.scene,
    resourceRule: legacy.resourceRule,
    kvLayout: legacy.kvLayout,
    architectureRules,
    sharedPrefixRule,
    sharedPrefixTokens: legacy.sharedPrefixTokens ?? 0,
    placementRule: gpuPlacementRule,
    deviceIds,
    gpuLayers,
    grid: { contexts, parallels, layerSplits },
    workload,
    ...(workloadRules ? { workloadRules } : {}),
    budget: { maxPoints },
  };
}

export type SweepCoordinate = { context: number; parallel: number; layers: number[] };
export type SweepGridPoint = {
  coordinate: SweepCoordinate;
  inputIndices: [number, number, number] | null;
};
export function coordinateKey(c: SweepCoordinate) {
  return JSON.stringify([c.context, c.parallel, ...c.layers]);
}
export function compareCoordinates(a: SweepCoordinate, b: SweepCoordinate) {
  const left = [a.context, a.parallel, ...a.layers],
    right = [b.context, b.parallel, ...b.layers];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] < right[i]) return -1;
    if (left[i] > right[i]) return 1;
  }
  return left.length - right.length;
}
export function expandMultiGpuGrid(plan: MultiGpuSweepPlan): SweepGridPoint[] {
  const { contexts, parallels, layerSplits } = plan.grid;
  if (
    contexts.length * parallels.length * layerSplits.length >
    Math.min(pointLimit, plan.budget.maxPoints)
  )
    throw new Error("grid: exceeds point limit");
  return contexts
    .flatMap((context, c) =>
      parallels.flatMap((parallel, p) =>
        layerSplits.map(
          (layers, g): SweepGridPoint => ({
            coordinate: { context, parallel, layers: [...layers] },
            inputIndices: [c, p, g],
          }),
        ),
      ),
    )
    .sort((a, b) => compareCoordinates(a.coordinate, b.coordinate));
}

export function proportionalLayers(total: number, weights: readonly number[]): number[] {
  positive(total, "gpuLayers");
  if (weights.length < 2 || weights.length > 4) throw new Error("ratio: expected 2–4 weights");
  const values = weights.map((w, i) => BigInt(positive(w, `ratio[${i}]`)));
  const sum = values.reduce((a, b) => a + b, 0n);
  const rows = values.map((w, i) => ({
    i,
    layers: (BigInt(total) * w) / sum,
    remainder: (BigInt(total) * w) % sum,
  }));
  const remaining = Number(BigInt(total) - rows.reduce((a, r) => a + r.layers, 0n));
  const ranked = [...rows].sort((a, b) =>
    a.remainder === b.remainder ? a.i - b.i : a.remainder > b.remainder ? -1 : 1,
  );
  for (const row of ranked.slice(0, remaining)) row.layers++;
  if (rows.some((r) => r.layers === 0n)) throw new Error("ratio: a card would receive zero layers");
  return rows.map((r) => Number(r.layers));
}
