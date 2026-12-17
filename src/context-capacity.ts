import { type Config, kvBytes, type ModelProfile, weightBytes } from "./domain.ts";
import { type FaultRun, targetFaults } from "./faults.ts";
import { frameworkKv, type NewEngine } from "./inference-frameworks.ts";
import { estimateKv } from "./kv-layout.ts";
import type { Phase3KvProfile } from "./lab.ts";
import { type CapacityCheck, checkResources } from "./resource-check.ts";

export interface ContextCapacityInput {
  config: Config;
  model: ModelProfile;
  storageFileBytes: number | null;
  faultRun?: FaultRun;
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
        | "unrepresentable";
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
  const { config, model, faultRun, kvProfile, storageFileBytes, frameworkEngine } = input;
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
      );
      const limitingPools: Reason[] = [];
      if (!capacity.gpu.fits) limitingPools.push("gpu");
      if (!capacity.ram.fits) limitingPools.push("ram");
      return { context, weightBytes: weights, kvBytes: cache, capacity, limitingPools };
    };
    const first = probe(1);
    if (first.limitingPools.length) return { status: "no-feasible-context", first, scope };

    // Weight/storage/faults are fixed. GPU's floored KV share and RAM's
    // complementary share are both nondecreasing with increasing KV bytes.
    let lower = first;
    let high = model.maxContext;
    while (lower.context < high) {
      const middle = lower.context + Math.ceil((high - lower.context) / 2);
      const candidate = probe(middle);
      if (candidate.limitingPools.length === 0) lower = candidate;
      else high = middle - 1;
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
    if (
      !(error instanceof RangeError) &&
      !(error instanceof Error && "code" in error && error.code === "RESOURCE_ESTIMATE_OVERFLOW")
    )
      throw error;
    return { status: "indeterminate", reason: "unrepresentable", detail: error.message };
  }
}
