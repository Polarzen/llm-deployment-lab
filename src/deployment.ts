import { queryContextCapacity, queryPrefixCapacity } from "./context-capacity.ts";
import { resolveDeployment } from "./deployment-binding.ts";
import {
  allocate,
  type Config,
  hasExpandedArchitecture,
  type ModelProfile,
  validate,
  weightBytes,
} from "./domain.ts";
import type { FaultRun } from "./faults.ts";
import {
  type GpuPlacement,
  gpuPlacementRule,
  readGpuPlacement,
  type ShardingInput,
  splitLayerCosts,
} from "./gpu-sharding.ts";
import {
  frameworkKv,
  frameworkLimits,
  isFrameworkId,
  isNewEngine,
  isSimulationEngine,
  type NewEngine,
  type SimulationEngine,
  simulationEngineVersions,
} from "./inference-frameworks.ts";
import { Lab, type SimulationEvent } from "./lab.ts";
import { workspaceModels } from "./model-registry.ts";
import { virtualStorageEvidence } from "./resource-evidence.ts";
import { type ResourceProfile, toKvProfile } from "./resource-profile.ts";
import type { Device, WorkspaceSnapshot } from "./workspace.ts";

export interface DeploymentSettings {
  engineDeviceId: string;
  modelDeviceId: string;
  engine: SimulationEngine;
  model: string;
  context: number;
  parallel: number;
  sharedPrefixTokens?: number;
  gpuLayers: number;
  gpuPlacement?: GpuPlacement;
  precision: Config["precision"];
}

export interface Deployment extends DeploymentSettings {
  status: "idle" | "running" | "paused" | "ready" | "failed";
  events: SimulationEvent[];
}

export function assertSettings(
  settings: DeploymentSettings,
  custom: readonly ModelProfile[] = [],
  resourceProfile?: ResourceProfile,
): void {
  const allowed = [
    "engineDeviceId",
    "modelDeviceId",
    "engine",
    "model",
    "context",
    "parallel",
    "sharedPrefixTokens",
    "gpuLayers",
    "gpuPlacement",
    "precision",
  ];
  if (Object.keys(settings).some((name) => !allowed.includes(name)))
    throw new Error("Unknown deployment field");
  if (!isSimulationEngine(settings.engine))
    throw new Error(
      isFrameworkId(settings.engine)
        ? "Preview-only framework; open desktop compatibility preview"
        : "Unsupported simulation engine",
    );
  const config: Config = {
    hardware: {
      cpu: "Virtual CPU",
      gpu: "Virtual GPU",
      vram: 0,
      ram: 0,
      storage: null,
      os: "Virtual OS",
    },
    model: settings.model,
    context: settings.context,
    parallel: settings.parallel,
    ...(Object.hasOwn(settings, "sharedPrefixTokens")
      ? { sharedPrefixTokens: settings.sharedPrefixTokens }
      : {}),
    gpuLayers: settings.gpuLayers,
    precision: settings.precision,
  };
  const model = validate(config, [...workspaceModels, ...custom]);
  if (Object.hasOwn(settings, "gpuPlacement"))
    readGpuPlacement(settings.gpuPlacement, settings.gpuLayers);
  if (isNewEngine(settings.engine))
    assertFrameworkConfig(settings.engine, config, model, resourceProfile);
  else {
    if ((settings.sharedPrefixTokens ?? 0) > 0)
      throw new Error("sharedPrefixTokens: positive values require vLLM or SGLang");
    if (hasExpandedArchitecture(model))
      throw new Error("model / framework: Lab MoE or MLA simulation requires vLLM or SGLang");
    toKvProfile(resourceProfile, config, model);
  }
}

function assertFrameworkConfig(
  engine: NewEngine,
  config: Config,
  model: ModelProfile,
  resourceProfile?: ResourceProfile,
) {
  const issues = frameworkLimits({ ...config, engine }, model, resourceProfile?.kvLayout);
  if (issues.length)
    throw new Error(
      issues
        .map((i) => `${i.field}: ${i.actual} → ${i.expected} (outside framework simulation scope)`)
        .join("; "),
    );
  const kv = frameworkKv(engine, config, model);
  allocate(config, model, weightBytes(config, model), kv.kvBytes);
}

function capacity(state: WorkspaceSnapshot, device: Device): number {
  return (
    (device.capacityBytes ?? 0) -
    (device.reservedBytes ?? 0) -
    state.allocations
      .filter((entry) => entry.deviceId === device.id)
      .reduce((sum, entry) => sum + entry.allocatedBytes, 0)
  );
}

export function prepareDeployment(state: WorkspaceSnapshot, plan: DeploymentSettings) {
  if (!isSimulationEngine(plan.engine)) throw new Error("Unsupported simulation engine");
  const binding = resolveDeployment(state, plan);
  if (!binding.ok) throw new Error(binding.issue.message);
  const { cpu, gpu, ram, storage, engine, platform, selectedGpus } = binding;
  const sharding: ShardingInput | undefined =
    plan.gpuPlacement && selectedGpus.length > 0
      ? {
          rule: gpuPlacementRule,
          pools: selectedGpus.map(({ device, layers }) => ({
            deviceId: device.id,
            name: device.name,
            layers,
            capacityBytes: device.capacityBytes ?? 0,
            reservedBytes: device.reservedBytes ?? 0,
            otherBytes: state.allocations
              .filter((entry) => entry.deviceId === device.id)
              .reduce((sum, entry) => sum + entry.allocatedBytes, 0),
          })),
        }
      : undefined;
  const frameworkEngine = isNewEngine(plan.engine) ? plan.engine : undefined;
  const config: Config = {
    hardware: {
      cpu: cpu.name,
      gpu: gpu?.name ?? "None",
      vram: gpu ? capacity(state, gpu) : 0,
      ram: capacity(state, ram),
      storage: storage.length === 1 ? capacity(state, storage[0]) : null,
      os: platform,
    },
    model: plan.model,
    context: plan.context,
    parallel: plan.parallel,
    ...(Object.hasOwn(plan, "sharedPrefixTokens")
      ? { sharedPrefixTokens: plan.sharedPrefixTokens }
      : {}),
    gpuLayers: plan.gpuLayers,
    precision: plan.precision,
  };
  const catalog = [...workspaceModels, ...state.customModels];
  const model = validate(config, catalog);
  if (frameworkEngine) assertFrameworkConfig(frameworkEngine, config, model, state.resourceProfile);
  else {
    if ((plan.sharedPrefixTokens ?? 0) > 0)
      throw new Error("sharedPrefixTokens: positive values require vLLM or SGLang");
    if (hasExpandedArchitecture(model))
      throw new Error("model / framework: Lab MoE or MLA simulation requires vLLM or SGLang");
  }
  const fileEvidence = virtualStorageEvidence(model.id, model.parameters, config.precision);
  const faultRun: FaultRun | undefined = state.faults?.some((fault) => fault.enabled)
    ? {
        plan: state.faults,
        engineVersion: simulationEngineVersions[plan.engine],
        targets: {
          engine: engine.id,
          model: plan.modelDeviceId,
          gpu: gpu?.id,
          ...(sharding ? { gpuIds: sharding.pools.map(({ deviceId }) => deviceId) } : {}),
          ram: ram.id,
          storage: storage[0]?.id,
        },
      }
    : undefined;
  const kvProfile = frameworkEngine ? undefined : toKvProfile(state.resourceProfile, config, model);
  return {
    binding,
    sharding,
    config,
    catalog,
    model,
    fileEvidence,
    faultRun,
    kvProfile,
    frameworkEngine,
    storage,
    gpu,
    ram,
    engine,
  };
}

export function workspaceCapacityInput(
  state: WorkspaceSnapshot,
  plan: DeploymentSettings | undefined = state.deployment ?? undefined,
) {
  if (!plan || state.deployment?.status !== "idle")
    throw new Error("Stop the deployment before querying context capacity");
  if (state.allocations.some((entry) => entry.ownerId === plan.engineDeviceId))
    throw new Error("Release existing engine allocations before querying capacity");
  const { config, model, fileEvidence, faultRun, kvProfile, frameworkEngine, sharding } =
    prepareDeployment(state, plan);
  return {
    config,
    model,
    storageFileBytes: fileEvidence.bytes,
    sharding,
    faultRun,
    kvProfile,
    frameworkEngine,
  };
}
export function workspaceContextCapacity(state: WorkspaceSnapshot) {
  return queryContextCapacity(workspaceCapacityInput(state));
}
export function workspacePrefixCapacity(state: WorkspaceSnapshot, candidate?: DeploymentSettings) {
  const input = workspaceCapacityInput(state, candidate);
  if ((input.sharding?.pools.length ?? 0) > 1)
    throw new Error("Prefix reverse lookup is only supported with one selected GPU");
  return queryPrefixCapacity(input);
}

export function simulateDeployment(
  state: WorkspaceSnapshot,
  plan: DeploymentSettings,
  eventLimit?: number,
) {
  const {
    config,
    catalog,
    model,
    fileEvidence,
    faultRun,
    kvProfile,
    frameworkEngine,
    storage,
    gpu,
    ram,
    engine,
    binding,
    sharding,
  } = prepareDeployment(state, plan);
  const lab = new Lab(
    config,
    catalog,
    fileEvidence,
    faultRun,
    kvProfile,
    frameworkEngine,
    sharding,
  );
  if (eventLimit === undefined) lab.run();
  else {
    for (let count = 0; count < eventLimit && lab.hasPendingEvents; count += 1) lab.step();
  }
  const events = lab.events;
  if (lab.hasPendingEvents) return { status: "in-progress", events, allocations: [] } as const;
  const outcome = lab.state;
  if (outcome.status !== "ready" || outcome.weightBytes === null || outcome.kvBytes === null) {
    return { status: "failed", events, allocations: [] } as const;
  }
  const weights = allocate(config, model, outcome.weightBytes, 0);
  const kv = allocate(config, model, 0, outcome.kvBytes);
  const shardCosts = sharding
    ? splitLayerCosts(
        model.layers,
        sharding.pools.map(({ layers }) => layers),
        outcome.weightBytes,
        outcome.kvBytes,
      )
    : undefined;
  const pools = [
    ...(shardCosts
      ? binding.selectedGpus.map(({ device }, index) => ({
          pool: device,
          weights: shardCosts.gpu[index].weightBytes,
          kv: shardCosts.gpu[index].kvBytes,
        }))
      : [{ pool: gpu, weights: weights.gpu, kv: kv.gpu }]),
    { pool: ram, weights: weights.ram, kv: kv.ram },
  ];
  const allocations = pools
    .flatMap(({ pool, weights: weight, kv: cache }, index) =>
      pool
        ? ([
            {
              id: `sim-weight-${index}`,
              deviceId: pool.id,
              ownerId: engine.id,
              kind: "MODEL_WEIGHTS",
              requestedBytes: weight,
              method: "analytical",
            },
            {
              id: `sim-cache-${index}`,
              deviceId: pool.id,
              ownerId: engine.id,
              kind: "KV_CACHE",
              requestedBytes: cache,
              method: "analytical",
            },
          ] as const)
        : [],
    )
    .filter((entry) => entry.requestedBytes > 0);
  const storageAllocations =
    storage.length === 1 && fileEvidence.bytes !== null
      ? [
          {
            id: "sim-storage",
            deviceId: storage[0].id,
            ownerId: engine.id,
            kind: "VIRTUAL_STORAGE",
            requestedBytes: fileEvidence.bytes,
            method: "analytical",
          } as const,
        ]
      : [];
  // Preserve legacy IDs wherever possible. A foreign reservation can use any
  // legal ID, including one of ours. Pick the first unused suffix without
  // rewriting the existing ledger or introducing replay-dependent randomness.
  const used = new Set(state.allocations.map(({ id }) => id));
  const committedCandidates = [...allocations, ...storageAllocations].map((entry) => {
    let id: string = entry.id;
    for (let suffix = 1; used.has(id); suffix += 1) id = `${entry.id}-${suffix}`;
    used.add(id);
    return { ...entry, id };
  });
  return { status: "ready", events, allocations: committedCandidates } as const;
}
