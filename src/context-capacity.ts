import { type Config, kvBytes, type ModelProfile, weightBytes } from "./domain.ts";
import { type FaultRun, targetFaults } from "./faults.ts";
import type { ShardingInput } from "./gpu-sharding.ts";
import { frameworkKv, type NewEngine } from "./inference-frameworks.ts";
import { estimateKv } from "./kv-layout.ts";
import type { Phase3KvProfile } from "./lab.ts";
import { type CapacityCheck, checkResources } from "./resource-check.ts";

export interface ContextCapacityInput {
  config: Config;
  model: ModelProfile;
  storageFileBytes: number | null;
  faultRun?: FaultRun;
  sharding?: ShardingInput;
  kvProfile?: Phase3KvProfile;
  frameworkEngine?: NewEngine;
}
type Reason = "gpu" | "ram";
export interface CapacityPoint {
  context: number;
  weightBytes: number;
  kvBytes: number;
  capacity: CapacityCheck;
  limitingPools: Reason[];
}
export type ContextCapacity =
  | {
      status: "indeterminate";
      reason:
        | "engine-conflict"
        | "metadata-missing"
        | "gpu-unavailable"
        | "storage-capacity"
        | "unrepresentable"
        | "invalid-prefix";
      detail: string;
    }
  | { status: "no-feasible-context"; first: CapacityPoint; scope: "memory-only" | "modeled-pools" }
  | {
      status: "bounded";
      max: CapacityPoint;
      next: CapacityPoint | null;
      limitedBy: Reason[] | ["model-limit"];
      scope: "memory-only" | "modeled-pools";
    };

/** Bounded, read-only inverse of the same arithmetic and pool checks used by the Lab. */
export function queryContextCapacity(input: ContextCapacityInput): ContextCapacity {
  const { faultRun } = input;
  const blocked = capacityBlocker(input);
  if (blocked) return blocked;
  const faults = faultRun ? targetFaults(faultRun) : [];
  return solveContextCapacity(input, faults);
}

type Blocked = Extract<ContextCapacity, { status: "indeterminate" }>;
export function capacityBlocker(input: ContextCapacityInput): Blocked | undefined {
  const { config, model, faultRun, storageFileBytes } = input;
  const faults = faultRun ? targetFaults(faultRun) : [];
  const conflict = faults.find(
    (f) => f.kind === "engine-conflict" && f.version !== faultRun?.engineVersion,
  );
  if (conflict?.kind === "engine-conflict")
    return {
      status: "indeterminate",
      reason: "engine-conflict",
      detail:
        "Virtual engine override " +
        conflict.version +
        " conflicts with " +
        faultRun?.engineVersion,
    };
  const metadata = faults.flatMap((f) =>
    f.kind === "metadata-missing" && Object.hasOwn(model, f.field) ? [f.field] : [],
  );
  if (metadata.length > 0)
    return {
      status: "indeterminate",
      reason: "metadata-missing",
      detail: `Masked model fields: ${metadata.join(", ")}`,
    };
  if (config.gpuLayers > 0 && faults.some((f) => f.kind === "gpu-unavailable"))
    return {
      status: "indeterminate",
      reason: "gpu-unavailable",
      detail: "Virtual GPU unavailable for the requested layer placement",
    };
  if (
    config.hardware.storage !== null &&
    storageFileBytes !== null &&
    storageFileBytes > config.hardware.storage
  )
    return {
      status: "indeterminate",
      reason: "storage-capacity",
      detail: "Independent virtual storage requirement exceeds available bytes",
    };
}
function solveContextCapacity(
  input: ContextCapacityInput,
  faults: ReturnType<typeof targetFaults>,
): ContextCapacity {
  const { config, model, kvProfile, storageFileBytes, frameworkEngine } = input;
  const scope =
    config.hardware.storage === null || storageFileBytes === null ? "memory-only" : "modeled-pools";
  try {
    if (!Number.isSafeInteger(model.maxContext) || model.maxContext < 1)
      throw new RangeError("Model context limit is not representable");
    const weights = weightBytes(config, model);
    const probe = (context: number): CapacityPoint => {
      const candidate = { ...config, context };
      const cache = frameworkEngine
        ? frameworkKv(frameworkEngine, candidate, model).kvBytes
        : kvProfile && model.architecture !== "mla"
          ? estimateKv({
              layers: model.layers,
              kvHeads: model.kvHeads,
              headDim: model.headDim,
              context,
              parallel: config.parallel,
              ...kvProfile,
            }).kvBytes
          : kvBytes(candidate, model);
      const { capacity } = checkResources(
        candidate,
        model,
        weights,
        cache,
        storageFileBytes,
        faults,
        input.sharding,
        frameworkEngine,
        kvProfile,
      );
      const limitingPools: Reason[] = [];
      if (!capacity.gpu.fits) limitingPools.push("gpu");
      if (!capacity.ram.fits) limitingPools.push("ram");
      return { context, weightBytes: weights, kvBytes: cache, capacity, limitingPools };
    };
    const fixedPrefix = config.sharedPrefixTokens ?? 0;
    const start = Math.max(1, fixedPrefix);
    if (
      !Number.isSafeInteger(fixedPrefix) ||
      fixedPrefix < 0 ||
      start > model.maxContext ||
      (fixedPrefix > 0 && !frameworkEngine)
    )
      return {
        status: "indeterminate",
        reason: "invalid-prefix",
        detail: "Fixed prefix outside model or framework scope",
      };
    const first = probe(start);
    if (first.limitingPools.length) return { status: "no-feasible-context", first, scope };

    // Weight/storage/faults are fixed. Whole-layer KV billing keeps each ordered GPU share and RAM's
    // complementary share are both nondecreasing with increasing KV bytes.
    let lower = first;
    let high = model.maxContext;
    while (lower.context < high) {
      const middle = lower.context + Math.ceil((high - lower.context) / 2);
      try {
        const candidate = probe(middle);
        if (candidate.limitingPools.length === 0) lower = candidate;
        else high = middle - 1;
      } catch (error) {
        if (!isOverflow(error)) throw error;
        high = middle - 1;
      }
    }
    const next = lower.context === model.maxContext ? null : probe(lower.context + 1);
    return {
      status: "bounded",
      max: lower,
      next,
      limitedBy: next?.limitingPools ?? ["model-limit"],
      scope,
    };
  } catch (error) {
    if (!isOverflow(error)) throw error;
    return { status: "indeterminate", reason: "unrepresentable", detail: error.message };
  }
}
function isOverflow(error: unknown): error is Error {
  return (
    error instanceof RangeError ||
    (error instanceof Error && "code" in error && error.code === "RESOURCE_ESTIMATE_OVERFLOW")
  );
}
type PrefixPoint = {
  prefix: number;
  evidence: ReturnType<typeof frameworkKv>;
  weightBytes: number;
  capacity: CapacityCheck;
  limitingPools: ("gpu" | "ram" | "storage")[];
};
export type PrefixCapacity =
  | Blocked
  | {
      status: "no-feasible-prefix";
      maximumSharing: PrefixPoint;
      scope: "memory-only" | "modeled-pools";
    }
  | {
      status: "bounded";
      minimum: PrefixPoint;
      previous: PrefixPoint | null;
      next: PrefixPoint | null;
      scope: "memory-only" | "modeled-pools";
    };

export function queryPrefixCapacity(input: ContextCapacityInput): PrefixCapacity {
  const { config, model, frameworkEngine, storageFileBytes, faultRun } = input;
  if (!frameworkEngine)
    return {
      status: "indeterminate",
      reason: "invalid-prefix",
      detail: "Positive prefix requires vLLM or SGLang",
    };
  const blocked = capacityBlocker(input);
  if (blocked) return blocked;
  const active = faultRun ? targetFaults(faultRun) : [];
  const scope =
    config.hardware.storage === null || storageFileBytes === null ? "memory-only" : "modeled-pools";
  const weights = weightBytes(config, model);
  const probe = (prefix: number): PrefixPoint | null => {
    try {
      const candidate = { ...config, sharedPrefixTokens: prefix };
      const evidence = frameworkKv(frameworkEngine, candidate, model);
      const { capacity } = checkResources(
        candidate,
        model,
        weights,
        evidence.kvBytes,
        storageFileBytes,
        active,
      );
      const limitingPools = (["gpu", "ram", "storage"] as const).filter(
        (name) => capacity[name]?.fits === false,
      );
      return { prefix, evidence, weightBytes: weights, capacity, limitingPools };
    } catch (error) {
      if (!isOverflow(error)) throw error;
      return null;
    }
  };
  const fits = (p: PrefixPoint | null): p is PrefixPoint => !!p && p.limitingPools.length === 0;
  const zero = probe(0);
  if (fits(zero))
    return { status: "bounded", minimum: zero, previous: null, next: probe(1), scope };
  const end = probe(config.context);
  if (end === null)
    return {
      status: "indeterminate",
      reason: "unrepresentable",
      detail: "Maximum sharing is not representable",
    };
  if (!fits(end)) return { status: "no-feasible-prefix", maximumSharing: end, scope };
  let low = 1,
    high = config.context;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (fits(probe(mid))) high = mid;
    else low = mid + 1;
  }
  const minimum = probe(low);
  if (!fits(minimum)) throw new Error("Prefix inverse could not verify boundary");
  return {
    status: "bounded",
    minimum,
    previous: probe(low - 1),
    next: low < config.context ? probe(low + 1) : null,
    scope,
  };
}
