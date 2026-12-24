import { capacityBlocker } from "./context-capacity.ts";
import { assertSettings, type DeploymentSettings, prepareDeployment } from "./deployment.ts";
import { allocate, type Config, type ModelProfile, parseModel, weightBytes } from "./domain.ts";
import { checkFault, type Fault, type FaultRun, faultLimit, targetFaults } from "./faults.ts";
import { checkGpuShards, readGpuPlacement, type ShardingInput } from "./gpu-sharding.ts";
import {
  frameworkKv,
  inferenceRules,
  isNewEngine,
  type NewEngine,
  simulationEngineVersions,
} from "./inference-frameworks.ts";
import type { KvLayout } from "./kv-layout.ts";
import { referenceModels, workspaceModels } from "./model-registry.ts";
import { checkResources } from "./resource-check.ts";
import { virtualStorageEvidence } from "./resource-evidence.ts";
import type { Device, WorkspaceSnapshot } from "./workspace.ts";

export type SchedulingPool = { id: string; capacity: number; reserved: number; other: number };
export type SchedulingFacts = {
  settings: DeploymentSettings & { engine: NewEngine };
  model: ModelProfile;
  modelRevision: string | null;
  fileProof: { rule: string; bytes: number | null };
  sharding?: ShardingInput;
  gpu: SchedulingPool;
  ram: SchedulingPool;
  storage: SchedulingPool | null;
  kvLayout: KvLayout | null;
  faults: Fault[];
};

function catalogRevision(id: string): string | null {
  return (
    referenceModels.find((model) => model.id === id)?.revision ??
    (workspaceModels.some((model) => model.id === id) ? "workspace-models-v1" : null)
  );
}

function available(pool: SchedulingPool): number {
  const available = pool.capacity - pool.reserved - pool.other;
  if (!Number.isSafeInteger(available) || available < 0)
    throw new Error("Invalid scheduling pool budget");
  return available;
}

/** Recalculate from validated historical facts; never accept saved derived weights or budgets. */
export function deriveSchedulingSource(facts: SchedulingFacts, revision: number | null) {
  const { settings, model, gpu, ram, storage } = facts;
  const { engine } = settings;
  const config: Config = {
    hardware: {
      cpu: "Virtual CPU",
      gpu: gpu.id,
      os: "Virtual OS",
      vram: available(gpu),
      ram: available(ram),
      storage: storage ? available(storage) : null,
    },
    model: settings.model,
    context: settings.context,
    parallel: settings.parallel,
    gpuLayers: settings.gpuLayers,
    precision: settings.precision,
    ...(settings.sharedPrefixTokens ? { sharedPrefixTokens: settings.sharedPrefixTokens } : {}),
  };
  const faults: FaultRun = {
    plan: facts.faults,
    engineVersion: simulationEngineVersions[engine],
    targets: {
      engine: settings.engineDeviceId,
      model: settings.modelDeviceId,
      gpu: gpu.id,
      gpuIds: facts.sharding?.pools.map((p) => p.deviceId),
      ram: ram.id,
      storage: storage?.id,
    },
  };
  const computedFile = virtualStorageEvidence(model.id, model.parameters, config.precision);
  if (computedFile.rule !== facts.fileProof.rule || computedFile.bytes !== facts.fileProof.bytes)
    throw new Error("source.fileProof: file evidence differs from the recognized rule");
  const storageFileBytes = computedFile.bytes;
  const sharding = facts.sharding;
  const unavailable = targetFaults(faults).find((f) => f.kind === "gpu-unavailable");
  if (sharding && unavailable) throw new Error(unavailable.target + " GPU 不可用，请解除故障");
  const blocker = capacityBlocker({ config, model, faultRun: faults, storageFileBytes });
  if (blocker) throw new Error(blocker.detail);
  const weights = weightBytes(config, model);
  const kv = frameworkKv(engine, config, model);
  allocate(config, model, weights, kv.kvBytes);
  const active = targetFaults(faults);
  const { capacity } = checkResources(
    config,
    model,
    weights,
    0,
    storageFileBytes,
    active,
    sharding,
    engine,
  );
  const unit = frameworkKv(engine, { context: 1, parallel: 1 }, model);
  const cards = sharding
    ? checkGpuShards(sharding, model.layers, weights, unit.kvBytes, active, unit).map((c) => {
        if (c.availableBytes === null || c.availableBytes < c.weightBytes)
          throw new Error(c.deviceId + " 权重超出预算，请调整分片");
        const perSlot = c.kvBytes / unit.slots;
        if (!Number.isSafeInteger(perSlot) || perSlot <= 0)
          throw new Error("Invalid per-slot cost");
        const maxSlots = Math.floor((c.availableBytes - c.weightBytes) / perSlot);
        return {
          ...c,
          availableBytes: c.availableBytes,
          perSlot,
          maxSlots,
          pages: Math.floor(maxSlots / unit.slots),
          fullMargin: c.availableBytes - c.weightBytes - kv.slots * perSlot,
        };
      })
    : undefined;
  if (!capacity.gpu.fits || !capacity.ram.fits || capacity.storage?.fits === false)
    throw new Error("权重本身或独立资源条件超预算。");
  return {
    cards,
    revision,
    engine,
    rule: inferenceRules[engine],
    model,
    device: gpu.id,
    gpuCapacity: gpu.capacity,
    gpuReserved: gpu.reserved,
    gpuOther: gpu.other,
    gpuPressure: cards
      ? cards.reduce((n, c) => n + Number(c.pressureBytes), 0)
      : config.hardware.vram - capacity.gpu.availableBytes,
    binding: { engine: settings.engineDeviceId, model: settings.modelDeviceId },
    context: config.context,
    parallel: config.parallel,
    prefix: config.sharedPrefixTokens ?? 0,
    weights,
    budget: capacity.gpu.availableBytes,
    scope: capacity.storage ? "modeled-pools" : "memory-only",
    config,
    fileBytes: storageFileBytes,
    faults: active,
  } as const;
}

export function captureSchedulingFacts(state: WorkspaceSnapshot): SchedulingFacts {
  const plan = state.deployment;
  if (!plan) throw new Error("实验需要已应用的部署。");
  if (plan.status !== "idle") throw new Error("请先停止部署，使其回到 idle。");
  const residual = state.allocations.find((entry) => entry.ownerId === plan.engineDeviceId);
  if (residual)
    throw new Error(
      `空闲引擎 ${plan.engineDeviceId} 在 ${residual.deviceId} 仍有分配 ${residual.id}。请从工程菜单打开无残留分配的工程，或加载参考实验。`,
    );
  const prepared = prepareDeployment(state, plan);
  const engine = prepared.frameworkEngine;

  if (plan.gpuLayers !== prepared.model.layers)
    throw new Error(
      `${plan.engine} 已卸载到 GPU 的层数为 ${plan.gpuLayers}/${prepared.model.layers}。请在部署设置中应用全层 vLLM 或 SGLang 方案。`,
    );
  if (!engine || !prepared.gpu)
    throw new Error(`当前框架 ${plan.engine}。请求调度仅支持已应用的 vLLM 或 SGLang 模拟。`);
  const pool = (device: Device): SchedulingPool => ({
    id: device.id,
    capacity: device.capacityBytes ?? 0,
    reserved: device.reservedBytes ?? 0,
    other: state.allocations
      .filter((entry) => entry.deviceId === device.id)
      .reduce((total, entry) => total + entry.allocatedBytes, 0),
  });
  const { status: _, events: __, gpuPlacement: _placement, ...settings } = plan;
  return structuredClone({
    settings: { ...settings, engine, sharedPrefixTokens: settings.sharedPrefixTokens ?? 0 },
    model: modelGeometry(prepared.model),
    modelRevision: catalogRevision(prepared.model.id),
    fileProof: { rule: prepared.fileEvidence.rule, bytes: prepared.fileEvidence.bytes },
    gpu: pool(prepared.gpu),
    ...(prepared.sharding && prepared.sharding.pools.length > 1
      ? { sharding: prepared.sharding }
      : {}),
    ram: pool(prepared.ram),
    storage: prepared.storage.length === 1 ? pool(prepared.storage[0]) : null,
    kvLayout: state.resourceProfile?.kvLayout ?? null,
    faults: prepared.faultRun ? targetFaults(prepared.faultRun) : [],
  });
}

function objectFields(
  value: unknown,
  fields: readonly string[],
  path: string,
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    fields.some((key) => !Object.hasOwn(value, key))
  )
    throw new Error(`${path}: invalid fields`);
  return value as Record<string, unknown>;
}
function integer(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`${path}: expected a nonnegative safe integer`);
  return value;
}
function identity(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value))
    throw new Error(`${path}: invalid virtual device ID`);
  return value;
}
function readPool(value: unknown, path: string): SchedulingPool {
  const raw = objectFields(value, ["id", "capacity", "reserved", "other"], path);
  const pool = {
    id: identity(raw.id, path),
    capacity: integer(raw.capacity, `${path}.capacity`),
    reserved: integer(raw.reserved, `${path}.reserved`),
    other: integer(raw.other, `${path}.other`),
  };
  available(pool);
  return pool;
}
function modelGeometry(model: ModelProfile): ModelProfile {
  const { id, architecture, parameters, layers, hidden, heads, maxContext, moe } = model;
  const base = { id, parameters, layers, hidden, heads, maxContext, ...(moe ? { moe } : {}) };
  return architecture === "mla"
    ? { ...base, architecture, kvLatentDim: model.kvLatentDim, ropeKeyDim: model.ropeKeyDim }
    : { ...base, architecture, kvHeads: model.kvHeads, headDim: model.headDim };
}

function sameDefinition(expected: unknown, actual: unknown): boolean {
  if (expected === actual) return true;
  if (
    !expected ||
    !actual ||
    typeof expected !== "object" ||
    typeof actual !== "object" ||
    Array.isArray(expected) ||
    Array.isArray(actual)
  )
    return false;
  const entries = Object.entries(expected);
  const value = actual as Record<string, unknown>;
  return (
    Object.keys(value).length === entries.length &&
    entries.every(([key, field]) => Object.hasOwn(value, key) && sameDefinition(field, value[key]))
  );
}

export function readSchedulingFacts(value: unknown): SchedulingFacts {
  const multi = !!value && typeof value === "object" && Object.hasOwn(value, "sharding");
  const input = objectFields(
    value,
    [
      ...(multi ? ["sharding"] : []),
      "settings",
      "model",
      "modelRevision",
      "fileProof",
      "gpu",
      "ram",
      "storage",
      "kvLayout",
      "faults",
    ],
    "source",
  );
  const raw = objectFields(
    input.settings,
    [
      "engineDeviceId",
      "modelDeviceId",
      "engine",
      "model",
      "context",
      "parallel",
      "sharedPrefixTokens",
      "gpuLayers",
      "precision",
    ],
    "source.settings",
  );
  if (!isNewEngine(raw.engine) || raw.precision !== "fp16")
    throw new Error("source.settings: unsupported engine or precision");
  const builtin = workspaceModels.find(({ id }) => id === raw.model);
  const model = builtin ? modelGeometry(builtin) : modelGeometry(parseModel(input.model));
  if (raw.model !== model.id)
    throw new Error("source.settings.model: does not match source.model.id");
  if (builtin) {
    // Pinned catalog entries can have explicit head dimensions unlike custom metadata.
    if (!sameDefinition(model, input.model))
      throw new Error("source.model: built-in definition differs");
  } else if (!/^[a-z0-9][a-z0-9.-]{0,79}$/.test(model.id) || model.id.includes("..")) {
    throw new Error("source.model.id: invalid custom model ID");
  }
  const modelRevision = catalogRevision(model.id);
  if (input.modelRevision !== modelRevision)
    throw new Error("source.modelRevision: unsupported model definition revision");
  const file = objectFields(input.fileProof, ["rule", "bytes"], "source.fileProof");
  const computed = virtualStorageEvidence(model.id, model.parameters, "fp16");
  if (file.rule !== computed.rule || file.bytes !== computed.bytes)
    throw new Error("source.fileProof: file evidence differs from the recognized rule");
  const fileProof = { rule: computed.rule, bytes: computed.bytes };
  const settings = {
    engineDeviceId: identity(raw.engineDeviceId, "source.settings.engineDeviceId"),
    modelDeviceId: identity(raw.modelDeviceId, "source.settings.modelDeviceId"),
    engine: raw.engine,
    model: model.id,
    context: integer(raw.context, "source.settings.context"),
    parallel: integer(raw.parallel, "source.settings.parallel"),
    sharedPrefixTokens: integer(raw.sharedPrefixTokens, "source.settings.sharedPrefixTokens"),
    gpuLayers: integer(raw.gpuLayers, "source.settings.gpuLayers"),
    precision: "fp16" as const,
  };
  if (input.kvLayout !== null && input.kvLayout !== "f16-f16")
    throw new Error("source.kvLayout: unsupported framework layout");
  assertSettings(settings, builtin ? [] : [model]);
  const gpu = readPool(input.gpu, "source.gpu");
  const ram = readPool(input.ram, "source.ram");
  const storage = input.storage === null ? null : readPool(input.storage, "source.storage");
  let sharding: ShardingInput | undefined;
  if (multi) {
    const data = objectFields(input.sharding, ["rule", "pools"], "source.sharding");
    if (!Array.isArray(data.pools) || data.pools.length < 2 || data.pools.length > 4)
      throw new Error("Invalid GPU count");
    const pools = data.pools.map((item) => {
      const p = objectFields(
        item,
        ["deviceId", "layers", "name", "capacityBytes", "reservedBytes", "otherBytes"],
        "source.pool",
      );
      if (
        typeof p.name !== "string" ||
        !p.name.trim() ||
        p.name.length > 120 ||
        /[\p{Cc}\p{Cf}]/u.test(p.name)
      )
        throw new Error("Invalid GPU name");
      const pool = readPool(
        {
          id: p.deviceId,
          capacity: p.capacityBytes,
          reserved: p.reservedBytes,
          other: p.otherBytes,
        },
        "source.pool",
      );
      return {
        deviceId: pool.id,
        layers: integer(p.layers, "layers"),
        name: p.name,
        capacityBytes: pool.capacity,
        reservedBytes: pool.reserved,
        otherBytes: pool.other,
      };
    });
    const { rule } = readGpuPlacement(
      { rule: data.rule, shards: pools.map(({ deviceId, layers }) => ({ deviceId, layers })) },
      model.layers,
    );
    const first = pools[0];
    if (
      settings.gpuLayers !== model.layers ||
      gpu.id !== first.deviceId ||
      gpu.capacity !== first.capacityBytes ||
      gpu.reserved !== first.reservedBytes ||
      gpu.other !== first.otherBytes
    )
      throw new Error("Invalid primary GPU binding");
    sharding = { rule, pools };
  }
  const devices: Device[] = [
    ...(sharding?.pools
      .slice(1)
      .map((p) => ({ id: p.deviceId, kind: "gpu" as const, enabled: true, name: p.name })) ?? []),
    { id: settings.engineDeviceId, kind: "engine", enabled: true, name: "Engine" },
    { id: settings.modelDeviceId, kind: "model", enabled: true, name: "Model" },
    { id: gpu.id, kind: "gpu", enabled: true, name: "GPU" },
    { id: ram.id, kind: "ram", enabled: true, name: "RAM" },
    ...(storage
      ? [{ id: storage.id, kind: "storage", enabled: true, name: "Storage" } as const]
      : []),
  ];
  if (new Set(devices.map(({ id }) => id)).size !== devices.length)
    throw new Error("source: duplicate device binding");
  if (!Array.isArray(input.faults) || input.faults.length > faultLimit)
    throw new Error("source.faults: invalid fault count");
  const faults: Fault[] = [];
  const seen = new Set<string>();
  for (const item of input.faults) {
    const fault = item as Fault;
    checkFault(fault, devices);
    if (!fault.enabled || seen.has(fault.id))
      throw new Error("source.faults: inactive or repeated fault");
    seen.add(fault.id);
    faults.push(fault);
  }
  faults.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return structuredClone({
    settings,
    model,
    modelRevision,
    fileProof,
    ...(sharding ? { sharding } : {}),
    gpu,
    ram,
    storage,
    kvLayout: input.kvLayout,
    faults,
  });
}
