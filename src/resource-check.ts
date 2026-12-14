import { allocate, type Config, type ModelProfile } from "./domain.ts";
import type { Fault } from "./faults.ts";

export type PoolCheck = { requiredBytes: number; availableBytes: number; fits: boolean };
export type CapacityCheck = { gpu: PoolCheck; ram: PoolCheck; storage?: PoolCheck };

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
): { capacity: CapacityCheck; gpuUnavailable: boolean } {
  const demand = allocate(config, model, weightBytes, kvBytes);
  const gpuUnavailable =
    config.gpuLayers > 0 && active.some((fault) => fault.kind === "gpu-unavailable");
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
      gpu: checkPool(demand.gpu, gpuUnavailable ? 0 : gpuAvailable),
      ram: checkPool(demand.ram, ramAvailable),
      ...(config.hardware.storage === null || storageFileBytes === null
        ? {}
        : { storage: checkPool(storageFileBytes, config.hardware.storage) }),
    },
  };
}
