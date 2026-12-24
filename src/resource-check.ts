import { allocate, type Config, type ModelProfile } from "./domain.ts";
import type { Fault } from "./faults.ts";
import { checkGpuShards, type ShardCapacity, type ShardingInput } from "./gpu-sharding.ts";
import { frameworkKv, type NewEngine } from "./inference-frameworks.ts";
import { estimateKv } from "./kv-layout.ts";
import type { Phase3KvProfile } from "./lab.ts";

export type PoolCheck = { requiredBytes: number; availableBytes: number; fits: boolean };
export type CapacityCheck = {
  gpu: PoolCheck;
  ram: PoolCheck;
  storage?: PoolCheck;
  gpuShards?: ShardCapacity[];
};

function checkPool(requiredBytes: number, availableBytes: number): PoolCheck {
  return { requiredBytes, availableBytes, fits: requiredBytes <= availableBytes };
}

/** Exact same pool check for the logical queue and read-only capacity candidates. */
export function checkResources(
  config: Config,
  model: ModelProfile,
  weightBytes: number,
  kvBytes: number,
  storageFileBytes: number | null,
  active: readonly Fault[],
  sharding?: ShardingInput,
  frameworkEngine?: NewEngine,
  kvProfile?: Phase3KvProfile,
): { capacity: CapacityCheck; gpuUnavailable: boolean } {
  const demand = allocate(config, model, weightBytes, kvBytes);
  const components = sharding
    ? frameworkEngine
      ? frameworkKv(frameworkEngine, config, model)
      : model.architecture !== "mla"
        ? estimateKv({
            layers: model.layers,
            kvHeads: model.kvHeads,
            headDim: model.headDim,
            context: config.context,
            parallel: config.parallel,
            ...(kvProfile ?? { layout: "f16-f16", basis: "unverified" }),
          })
        : undefined
    : undefined;
  const shards = sharding
    ? checkGpuShards(sharding, model.layers, weightBytes, kvBytes, active, components)
    : undefined;
  const gpuUnavailable = shards
    ? shards.some((row) => row.unavailable)
    : config.gpuLayers > 0 && active.some((fault) => fault.kind === "gpu-unavailable");
  // Apply each targeted, active pressure once. The queue and capacity snapshot
  // both pass the same once-per-ID fault list; it never mutates device reserves.
  const gpuAvailable = active.reduce(
    (bytes, fault) => (fault.kind === "vram-pressure" ? Math.max(0, bytes - fault.bytes) : bytes),
    config.hardware.vram,
  );
  const ramAvailable = active.reduce(
    (bytes, fault) => (fault.kind === "ram-pressure" ? Math.max(0, bytes - fault.bytes) : bytes),
    config.hardware.ram,
  );
  return {
    gpuUnavailable,
    capacity: {
      gpu: shards
        ? {
            requiredBytes: demand.gpu,
            availableBytes: Number(
              shards.reduce((sum, row) => {
                const next = sum + BigInt(row.availableBytes ?? 0);
                return next > BigInt(Number.MAX_SAFE_INTEGER)
                  ? BigInt(Number.MAX_SAFE_INTEGER)
                  : next;
              }, 0n),
            ),
            fits: shards.every((row) => row.fits),
          }
        : checkPool(demand.gpu, gpuUnavailable ? 0 : gpuAvailable),
      ...(shards ? { gpuShards: shards } : {}),
      ram: checkPool(demand.ram, ramAvailable),
      ...(config.hardware.storage === null || storageFileBytes === null
        ? {}
        : { storage: checkPool(storageFileBytes, config.hardware.storage) }),
    },
  };
}
