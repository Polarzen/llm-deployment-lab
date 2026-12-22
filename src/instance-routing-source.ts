import { assertSettings, type DeploymentSettings, prepareDeployment } from "./deployment.ts";
import { allocate, type Config, type ModelProfile, parseModel, weightBytes } from "./domain.ts";
import { checkFault, type Fault, faultLimit, targetFaults } from "./faults.ts";
import {
  type GpuShard,
  gpuPlacementRule,
  readGpuPlacement,
  splitLayerCosts,
} from "./gpu-sharding.ts";
import {
  frameworkKv,
  isNewEngine,
  type NewEngine,
  simulationEngineVersions,
} from "./inference-frameworks.ts";
import { referenceModels, workspaceModels } from "./model-registry.ts";
import { virtualStorageEvidence } from "./resource-evidence.ts";
import type { Device, WorkspaceSnapshot } from "./workspace.ts";

export const routingRule = "instance-routing-v1" as const;
export type RoutingInstance = {
  engineDeviceId: string;
  modelDeviceId: string;
  model: string;
  engine: NewEngine;
  context: number;
  parallel: number;
  precision: "fp16";
  sharedPrefixTokens: 0;
  shards: GpuShard[];
};
export type RoutingModel = { definition: ModelProfile; revision: string | null };
export type RoutingPool = {
  id: string;
  kind: "gpu" | "ram" | "storage";
  capacity: number;
  reserved: number;
  owners: { id: string; ownerId: string; bytes: number }[];
};
export type RoutingFacts = {
  rule: typeof routingRule;
  models: RoutingModel[];
  instances: RoutingInstance[];
  pools: RoutingPool[];
  faults: Fault[];
};
export function routingInteger(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(`${field}: expected integer ${min}–${max}`);
  return value;
}
export function routingSafe(value: bigint, field: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error(`${field}: byte overflow`);
  return Number(value);
}
const maximum = Number.MAX_SAFE_INTEGER;
export function modelFacts(model: ModelProfile): RoutingModel {
  const { id, architecture, parameters, layers, hidden, heads, maxContext, moe } = model;
  const base = {
    id,
    parameters,
    layers,
    hidden,
    heads,
    maxContext,
    ...(moe ? { moe: { ...moe } } : {}),
  };
  const definition: ModelProfile =
    architecture === "mla"
      ? { ...base, architecture, kvLatentDim: model.kvLatentDim, ropeKeyDim: model.ropeKeyDim }
      : { ...base, architecture, kvHeads: model.kvHeads, headDim: model.headDim };
  const revision =
    referenceModels.find((m) => m.id === id)?.revision ??
    (workspaceModels.some((m) => m.id === id) ? "workspace-models-v1" : null);
  return { definition, revision };
}
export function routingSettings(row: RoutingInstance, model: ModelProfile): DeploymentSettings {
  return {
    engineDeviceId: row.engineDeviceId,
    modelDeviceId: row.modelDeviceId,
    engine: row.engine,
    model: row.model,
    context: row.context,
    parallel: row.parallel,
    precision: row.precision,
    sharedPrefixTokens: row.sharedPrefixTokens,
    gpuLayers: model.layers,
    gpuPlacement: { rule: gpuPlacementRule, shards: row.shards },
  };
}
function config(row: RoutingInstance, model: ModelProfile): Config {
  return {
    hardware: {
      cpu: "Virtual CPU",
      gpu: "Virtual GPU",
      os: "Virtual OS",
      vram: 0,
      ram: 0,
      storage: null,
    },
    model: model.id,
    context: row.context,
    parallel: row.parallel,
    precision: row.precision,
    gpuLayers: model.layers,
    sharedPrefixTokens: row.sharedPrefixTokens,
  };
}
export function captureRoutingFacts(
  state: WorkspaceSnapshot,
  rows: readonly RoutingInstance[],
): RoutingFacts {
  if (state.deployment && state.deployment.status !== "idle")
    throw new Error("Stop the formal deployment first");
  if (rows.length < 1 || rows.length > 4) throw new Error("instances: select 1–4 instances");
  const models = [...workspaceModels, ...state.customModels].map(modelFacts);
  const poolMap = new Map<string, RoutingPool>();
  const faultMap = new Map<string, Fault>();
  const selectedEngines = new Set<string>();
  const add = (d: Device, kind: RoutingPool["kind"]) => {
    const pool: RoutingPool = {
      id: d.id,
      kind,
      capacity: d.capacityBytes ?? 0,
      reserved: d.reservedBytes ?? 0,
      owners: state.allocations
        .filter((a) => a.deviceId === d.id)
        .map((a) => ({ id: a.id, ownerId: a.ownerId, bytes: a.allocatedBytes })),
    };
    poolMap.set(d.id, pool);
  };
  for (const row of rows) {
    try {
      if (selectedEngines.has(row.engineDeviceId)) throw new Error("duplicate engine");
      selectedEngines.add(row.engineDeviceId);
      if (state.allocations.some((a) => a.ownerId === row.engineDeviceId))
        throw new Error("residual instance allocation");
      if (
        state.connections.filter((e) => e.kind === "LOADS" && e.from === row.engineDeviceId)
          .length !== 1
      )
        throw new Error("LOADS: exactly one model binding required");
      if (!isNewEngine(row.engine) || row.precision !== "fp16" || row.sharedPrefixTokens !== 0)
        throw new Error("only full GPU FP16 vLLM/SGLang, S=0");
      const model = models.find((m) => m.definition.id === row.model)?.definition;
      if (!model) throw new Error("model: unknown definition");
      const plan = routingSettings(row, model);
      const prepared = prepareDeployment(state, plan);
      if (!prepared.sharding || !prepared.frameworkEngine)
        throw new Error("explicit card placement required");
      for (const { device } of prepared.binding.selectedGpus) add(device, "gpu");
      add(prepared.ram, "ram");
      if (prepared.storage[0]) add(prepared.storage[0], "storage");
      for (const f of prepared.faultRun ? targetFaults(prepared.faultRun) : [])
        faultMap.set(f.id, f);
    } catch (e) {
      throw new Error(`${row.engineDeviceId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const facts: RoutingFacts = structuredClone({
    rule: routingRule,
    models,
    instances: [...rows],
    pools: [...poolMap.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    faults: [...faultMap.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  });
  deriveRoutingGroup(facts);
  return facts;
}
export type RoutingCardCost = {
  deviceId: string;
  layers: number;
  weights: number;
  perSlot: number;
};
export function deriveRoutingGroup(raw: RoutingFacts) {
  const facts = readRoutingFacts(raw);
  if (facts.rule !== routingRule) throw new Error("routing rule");
  if (facts.instances.length < 1 || facts.instances.length > 4) throw new Error("instances: 1–4");
  const modelMap = new Map(facts.models.map((m) => [m.definition.id, m]));
  if (modelMap.size !== facts.models.length) throw new Error("conflicting model definitions");
  const poolMap = new Map(facts.pools.map((p) => [p.id, p]));
  if (poolMap.size !== facts.pools.length) throw new Error("duplicate physical resource");
  const ram = facts.pools.filter((p) => p.kind === "ram");
  const storage = facts.pools.filter((p) => p.kind === "storage");
  const gpus = facts.pools.filter((p) => p.kind === "gpu");
  if (ram.length !== 1 || storage.length > 1 || gpus.length < 1 || gpus.length > 4)
    throw new Error("independent pool topology");
  const uniqueEngines = new Set<string>();
  const usedCards = new Set<string>();
  const issues: string[] = [];
  const instances = facts.instances.map((row, index) => {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(row.engineDeviceId) ||
      uniqueEngines.has(row.engineDeviceId)
    )
      throw new Error(`invalid or duplicate engine: ${row.engineDeviceId}`);
    uniqueEngines.add(row.engineDeviceId);
    if (!isNewEngine(row.engine) || row.precision !== "fp16" || row.sharedPrefixTokens !== 0)
      throw new Error(`${row.engineDeviceId}: unsupported framework/precision/prefix`);
    const entry = modelMap.get(row.model);
    if (!entry) throw new Error(`${row.engineDeviceId}: unknown model`);
    const model = entry.definition;
    assertSettings(
      routingSettings(row, model),
      workspaceModels.some((m) => m.id === model.id) ? [] : [model],
    );
    const placement = readGpuPlacement(
      { rule: gpuPlacementRule, shards: row.shards },
      model.layers,
    );
    for (const s of placement.shards) {
      if (poolMap.get(s.deviceId)?.kind !== "gpu")
        throw new Error(`${row.engineDeviceId}: missing GPU ${s.deviceId}`);
      usedCards.add(s.deviceId);
    }
    const c = config(row, model);
    const weights = weightBytes(c, model);
    const perSlot = frameworkKv(
      row.engine,
      { context: 1, parallel: 1 },
      model,
    ).bytesPerTokenPerSequence;
    const costs = splitLayerCosts(
      model.layers,
      placement.shards.map((s) => s.layers),
      weights,
      perSlot,
    );
    const cards: RoutingCardCost[] = placement.shards.map((s, i) => ({
      deviceId: s.deviceId,
      layers: s.layers,
      weights: costs.gpu[i].weightBytes,
      perSlot: costs.gpu[i].kvBytes,
    }));
    const fullSlots = frameworkKv(row.engine, c, model).slots;
    const file = virtualStorageEvidence(model.id, model.parameters, row.precision);
    for (const f of facts.faults) {
      if (!f.enabled) continue;
      if (
        f.kind === "engine-conflict" &&
        f.target === row.engineDeviceId &&
        f.version !== simulationEngineVersions[row.engine]
      )
        issues.push(`${row.engineDeviceId}: engine-conflict ${f.id}`);
      if (
        f.kind === "metadata-missing" &&
        f.target === row.modelDeviceId &&
        Object.hasOwn(model, f.field)
      )
        issues.push(`${row.engineDeviceId}: metadata-missing ${f.field}`);
    }
    return {
      ...row,
      index,
      modelDefinition: model,
      weights,
      perSlot,
      cards,
      fullSlots,
      ram: allocate(c, model, weights, 0).ram,
      file,
      fileKey: JSON.stringify([model.id, entry.revision, row.precision, file.rule]),
    };
  });
  if (usedCards.size !== gpus.length) throw new Error("unused GPU in frozen pool table");
  const seenFaults = new Set<string>();
  for (const f of facts.faults) {
    if (seenFaults.has(f.id)) throw new Error("duplicate fault");
    seenFaults.add(f.id);
  }
  const bills = facts.pools.map((pool) => {
    routingInteger(pool.capacity, 0, maximum, `${pool.id}.capacity`);
    routingInteger(pool.reserved, 0, maximum, `${pool.id}.reserved`);
    const ids = new Set<string>();
    let other = 0n;
    for (const a of pool.owners) {
      if (ids.has(a.id) || uniqueEngines.has(a.ownerId))
        throw new Error(`${pool.id}: invalid original allocation`);
      ids.add(a.id);
      other += BigInt(routingInteger(a.bytes, 0, maximum, `${pool.id}.other`));
    }
    const pressure = facts.faults
      .filter(
        (f) =>
          f.enabled &&
          f.target === pool.id &&
          (f.kind === "vram-pressure" || f.kind === "ram-pressure"),
      )
      .reduce(
        (n, f) => n + BigInt("bytes" in f ? routingInteger(f.bytes, 1, maximum, f.id) : 0),
        0n,
      );
    const budget = BigInt(pool.capacity) - BigInt(pool.reserved) - other - pressure;
    const unavailable =
      pool.kind === "gpu" &&
      facts.faults.some((f) => f.enabled && f.target === pool.id && f.kind === "gpu-unavailable");
    const available = unavailable ? null : routingSafe(budget < 0n ? 0n : budget, "available");
    const files = new Set<string>();
    const contributions = instances.map((i) => {
      let bytes: number | null = 0;
      if (pool.kind === "gpu") bytes = i.cards.find((c) => c.deviceId === pool.id)?.weights ?? 0;
      else if (pool.kind === "ram") bytes = i.ram;
      else if (!files.has(i.fileKey)) {
        files.add(i.fileKey);
        bytes = i.file.bytes;
      }
      return { instance: i.engineDeviceId, bytes };
    });
    const required = routingSafe(
      contributions.reduce((n, i) => n + BigInt(i.bytes ?? 0), 0n),
      "resident",
    );
    const unknown = pool.kind === "storage" && contributions.some((c) => c.bytes === null);
    const full =
      pool.kind === "gpu"
        ? routingSafe(
            instances.reduce(
              (n, i) =>
                n +
                BigInt(i.cards.find((c) => c.deviceId === pool.id)?.perSlot ?? 0) *
                  BigInt(i.fullSlots),
              BigInt(required),
            ),
            "full upper bound",
          )
        : required;
    const fits = available !== null && required <= available;
    return {
      ...pool,
      other: routingSafe(other, "other"),
      pressure: routingSafe(pressure, "pressure"),
      available,
      unavailable,
      contributions,
      required,
      full,
      unknown,
      fits,
      shortage: available === null ? null : Math.max(0, required - available),
    };
  });
  return {
    rule: routingRule,
    instances,
    bills,
    issues,
    scope: storage.length && bills.every((b) => !b.unknown) ? "modeled-pools" : "memory-only",
    ok: issues.length === 0 && bills.every((b) => b.fits),
  };
}
function fields(value: unknown, keys: string[], path: string): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(value, k))
  )
    throw new Error(`${path}: invalid fields`);
  return value as Record<string, unknown>;
}
function array(value: unknown, min: number, max: number, path: string): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    throw new Error(`${path}: invalid length`);
  return value;
}
function id(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value))
    throw new Error(`${path}: invalid device reference`);
  return value;
}
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) ||
    Array.isArray(b)
  )
    return false;
  const lhs = Object.entries(a),
    rhs = b as Record<string, unknown>;
  return (
    lhs.length === Object.keys(rhs).length &&
    lhs.every(([k, v]) => Object.hasOwn(rhs, k) && equal(v, rhs[k]))
  );
}
/** Decode frozen facts without trusting a derived cost or allowing a forged catalog definition. */
export function readRoutingFacts(value: unknown): RoutingFacts {
  const raw = fields(value, ["rule", "models", "instances", "pools", "faults"], "routing.source");
  if (raw.rule !== routingRule) throw new Error("unsupported routing rule");
  const modelIds = new Set<string>();
  const models = array(raw.models, 1, 256, "routing.models").map((v, i) => {
    const entry = fields(v, ["definition", "revision"], `models[${i}]`);
    if (
      !entry.definition ||
      typeof entry.definition !== "object" ||
      Array.isArray(entry.definition)
    )
      throw new Error("invalid model definition");
    const key = (entry.definition as { id?: unknown }).id;
    if (
      typeof key !== "string" ||
      !/^[a-z0-9][a-z0-9.:-]{0,79}$/.test(key) ||
      key.includes("..") ||
      modelIds.has(key)
    )
      throw new Error("duplicate or invalid model key");
    modelIds.add(key);
    const builtin = workspaceModels.find((m) => m.id === key);
    const expected = modelFacts(builtin ?? parseModel(entry.definition));
    if (entry.revision !== expected.revision || !equal(expected.definition, entry.definition))
      throw new Error(`model ${key}: definition or revision differs`);
    return expected;
  });
  const devices: Device[] = [];
  const deviceIds = new Set<string>();
  const add = (deviceId: string, kind: Device["kind"]) => {
    if (deviceIds.has(deviceId)) throw new Error(`duplicate device: ${deviceId}`);
    deviceIds.add(deviceId);
    devices.push({ id: deviceId, kind, enabled: true, name: deviceId });
  };
  const allocationIds = new Set<string>();
  const pools = array(raw.pools, 2, 6, "routing.pools").map((v, i): RoutingPool => {
    const p = fields(v, ["id", "kind", "capacity", "reserved", "owners"], `pools[${i}]`);
    const key = id(p.id, "pool.id");
    if (p.kind !== "gpu" && p.kind !== "ram" && p.kind !== "storage")
      throw new Error("invalid pool kind");
    add(key, p.kind);
    const owners = array(p.owners, 0, 512, "pool.owners").map((v) => {
      const a = fields(v, ["id", "ownerId", "bytes"], "pool.owner");
      const key = id(a.id, "allocation.id");
      if (allocationIds.has(key)) throw new Error("duplicate original allocation");
      allocationIds.add(key);
      return {
        id: key,
        ownerId: id(a.ownerId, "allocation.ownerId"),
        bytes: routingInteger(a.bytes, 0, maximum, "allocation.bytes"),
      };
    });
    return {
      id: key,
      kind: p.kind,
      capacity: routingInteger(p.capacity, 0, maximum, "capacity"),
      reserved: routingInteger(p.reserved, 0, maximum, "reserved"),
      owners,
    };
  });
  const modelDevices = new Map<string, string>();
  const instances = array(raw.instances, 1, 4, "routing.instances").map((v, i): RoutingInstance => {
    const r = fields(
      v,
      [
        "engineDeviceId",
        "modelDeviceId",
        "model",
        "engine",
        "context",
        "parallel",
        "precision",
        "sharedPrefixTokens",
        "shards",
      ],
      `instances[${i}]`,
    );
    const engineDeviceId = id(r.engineDeviceId, "instance.engineDeviceId");
    const modelDeviceId = id(r.modelDeviceId, "instance.modelDeviceId");
    add(engineDeviceId, "engine");
    const definition = models.find((m) => m.definition.id === r.model)?.definition;
    if (!definition) throw new Error("unknown model reference");
    if (modelDevices.has(modelDeviceId)) {
      if (modelDevices.get(modelDeviceId) !== definition.id)
        throw new Error("conflicting model device binding");
    } else {
      add(modelDeviceId, "model");
      modelDevices.set(modelDeviceId, definition.id);
    }
    if (!isNewEngine(r.engine) || r.precision !== "fp16" || r.sharedPrefixTokens !== 0)
      throw new Error("unsupported routing configuration");
    const placement = readGpuPlacement(
      { rule: gpuPlacementRule, shards: r.shards },
      definition.layers,
    );
    for (const s of placement.shards)
      if (!pools.some((p) => p.id === s.deviceId && p.kind === "gpu"))
        throw new Error("unknown shard");
    return {
      engineDeviceId,
      modelDeviceId,
      model: definition.id,
      engine: r.engine,
      context: routingInteger(r.context, 1, definition.maxContext, "context"),
      parallel: routingInteger(r.parallel, 1, 65536, "parallel"),
      precision: "fp16",
      sharedPrefixTokens: 0,
      shards: placement.shards,
    };
  });
  const faultIds = new Set<string>();
  const faults = array(raw.faults, 0, faultLimit, "routing.faults")
    .map((v) => {
      const f = v as Fault;
      checkFault(f, devices);
      if (!f.enabled || faultIds.has(f.id)) throw new Error("inactive or duplicate routing fault");
      faultIds.add(f.id);
      return f;
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return structuredClone({ rule: routingRule, models, instances, pools, faults });
}
