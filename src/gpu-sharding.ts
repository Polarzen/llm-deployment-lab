import type { Fault } from "./faults.ts";

export const gpuPlacementRule = "layer-shard-v1";
export const maxWorkspaceGpus = 4;

export type GpuShard = { deviceId: string; layers: number };
export type GpuPlacement = { rule: typeof gpuPlacementRule; shards: GpuShard[] };
export type LayerCost = {
  layers: number;
  firstLayer: number | null;
  lastLayer: number | null;
  weightBytes: number;
  kvBytes: number;
  requiredBytes: number;
};
export type GpuPool = GpuShard & {
  name: string;
  capacityBytes: number;
  reservedBytes: number;
  otherBytes: number;
};
export type ShardCapacity = GpuPool &
  LayerCost & {
    pressureBytes: string;
    faultIds: string[];
    kBytes: number | null;
    vBytes: number | null;
    latentBytes: number | null;
    ropeKeyBytes: number | null;
    availableBytes: number | null;
    marginBytes: number | null;
    fits: boolean;
    unavailable: boolean;
  };
export type ShardingInput = { rule: typeof gpuPlacementRule; pools: GpuPool[] };

function object(raw: unknown, fields: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid GPU placement object");
  const value = raw as Record<string, unknown>;
  if (
    Object.keys(value).length !== fields.length ||
    fields.some((key) => !Object.hasOwn(value, key))
  )
    throw new Error("Unknown or missing GPU placement field");
  return value;
}

function integer(n: unknown, label: string, min = 0): number {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < min)
    throw new RangeError(`${label} must be a safe integer ≥ ${min}`);
  return n;
}

export function readGpuPlacement(raw: unknown, gpuLayers: number): GpuPlacement {
  const placement = object(raw, ["rule", "shards"]);
  if (placement.rule !== gpuPlacementRule) throw new Error("Unsupported GPU placement rule");
  if (
    !Array.isArray(placement.shards) ||
    placement.shards.length < 1 ||
    placement.shards.length > maxWorkspaceGpus
  )
    throw new Error("Select one to four distinct GPU devices");
  const seen = new Set<string>();
  const shards = placement.shards.map((rawShard) => {
    const row = object(rawShard, ["deviceId", "layers"]);
    const id = row.deviceId;
    if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id) || seen.has(id))
      throw new Error("Invalid or duplicate GPU device ID");
    seen.add(id);
    return { deviceId: id, layers: integer(row.layers, "Shard layers", 1) };
  });
  if (
    shards.reduce((sum, row) => sum + BigInt(row.layers), 0n) !==
    BigInt(integer(gpuLayers, "GPU layers", 1))
  )
    throw new Error("GPU shard layer sum must match gpuLayers");
  return { rule: gpuPlacementRule, shards };
}

export function equalShardLayers(gpuLayers: number, cards: number): number[] {
  const total = integer(gpuLayers, "GPU layers", 1);
  const count = integer(cards, "GPU count", 1);
  if (count > maxWorkspaceGpus || count > total)
    throw new Error("GPU count exceeds assignable layers");
  const each = Math.floor(total / count);
  const remainder = total % count;
  return Array.from({ length: count }, (_, index) => each + Number(index < remainder));
}

/** Exact cumulative boundaries, independent for weight and cache; RAM owns the suffix. */
export function splitLayerCosts(
  totalLayers: number,
  shards: readonly number[],
  weights: number,
  kv: number,
) {
  const layerCount = BigInt(integer(totalLayers, "Model layers", 1));
  const w = BigInt(integer(weights, "Weight bytes"));
  const k = BigInt(integer(kv, "KV bytes"));
  let previous = 0n;
  const cost = (first: bigint, end: bigint): LayerCost => {
    const layers = Number(end - first);
    const weight = (w * end) / layerCount - (w * first) / layerCount;
    const cache = (k * end) / layerCount - (k * first) / layerCount;
    return {
      layers,
      firstLayer: layers === 0 ? null : Number(first + 1n),
      lastLayer: layers === 0 ? null : Number(end),
      weightBytes: Number(weight),
      kvBytes: Number(cache),
      requiredBytes: integer(Number(weight + cache), "Shard demand"),
    };
  };
  if (shards.length > maxWorkspaceGpus) throw new Error("Too many GPU shards");
  const gpu = shards.map((n) => {
    const end = previous + BigInt(integer(n, "Shard layers", 1));
    if (end > layerCount) throw new Error("GPU shard layers exceed model layers");
    const row = cost(previous, end);
    previous = end;
    return row;
  });
  return { gpu, ram: cost(previous, layerCount) };
}

export function checkGpuShards(
  input: ShardingInput,
  totalLayers: number,
  weights: number,
  kv: number,
  active: readonly Fault[],
  components?: { kBytes: number; vBytes: number } | { latentBytes: number; ropeKeyBytes: number },
) {
  const costs = splitLayerCosts(
    totalLayers,
    input.pools.map(({ layers }) => layers),
    weights,
    kv,
  );
  const perLayer = (a: number, b: number) =>
    Number.isSafeInteger(a) &&
    Number.isSafeInteger(b) &&
    a >= 0 &&
    b >= 0 &&
    a + b === kv &&
    a % totalLayers === 0 &&
    b % totalLayers === 0
      ? ([a / totalLayers, b / totalLayers] as const)
      : null;
  const traditional =
    components && "kBytes" in components ? perLayer(components.kBytes, components.vBytes) : null;
  const latent =
    components && "latentBytes" in components
      ? perLayer(components.latentBytes, components.ropeKeyBytes)
      : null;
  return input.pools.map((pool, index): ShardCapacity => {
    const targeted = new Map(
      active
        .filter(
          (f) =>
            f.enabled &&
            f.target === pool.deviceId &&
            (f.kind === "vram-pressure" || f.kind === "gpu-unavailable"),
        )
        .map((f) => [f.id, f]),
    );
    let pressure = 0n;
    let unavailable = false;
    const base =
      BigInt(integer(pool.capacityBytes, "GPU capacity")) -
      BigInt(integer(pool.reservedBytes, "GPU reserve")) -
      BigInt(integer(pool.otherBytes, "GPU occupation"));
    for (const fault of targeted.values()) {
      if (fault.kind === "vram-pressure") pressure += BigInt(integer(fault.bytes, "GPU pressure"));
      else if (fault.kind === "gpu-unavailable") unavailable = true;
    }
    const net = base - pressure;
    const availableBytes = unavailable ? null : Number(net < 0n ? 0n : net);
    const marginBytes =
      availableBytes === null ? null : availableBytes - costs.gpu[index].requiredBytes;
    return {
      ...pool,
      ...costs.gpu[index],
      pressureBytes: pressure.toString(),
      faultIds: [...targeted.keys()],
      kBytes: traditional ? traditional[0] * pool.layers : null,
      vBytes: traditional ? traditional[1] * pool.layers : null,
      latentBytes: latent ? latent[0] * pool.layers : null,
      ropeKeyBytes: latent ? latent[1] * pool.layers : null,
      availableBytes,
      marginBytes,
      fits: marginBytes !== null && marginBytes >= 0,
      unavailable,
    };
  });
}
