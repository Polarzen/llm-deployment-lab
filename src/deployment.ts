import { queryContextCapacity } from "./context-capacity.ts";
import { allocate, type Config, type ModelProfile, validate } from "./domain.ts";
import { engineVersions } from "./engine-versions.ts";
import type { FaultRun } from "./faults.ts";
import { Lab, type SimulationEvent } from "./lab.ts";
import { workspaceModels } from "./model-registry.ts";
import { virtualStorageEvidence } from "./resource-evidence.ts";
import { type ResourceProfile, toKvProfile } from "./resource-profile.ts";
import type { Device, WorkspaceSnapshot } from "./workspace.ts";

export interface DeploymentSettings {
  engineDeviceId: string;
  modelDeviceId: string;
  engine: "llama.cpp" | "ollama";
  model: string;
  context: number;
  parallel: number;
  gpuLayers: number;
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
    "gpuLayers",
    "precision",
  ];
  if (Object.keys(settings).some((name) => !allowed.includes(name)))
    throw new Error("Unknown deployment field");
  if (settings.engine !== "llama.cpp" && settings.engine !== "ollama")
    throw new Error("Unsupported simulation engine");
  const model = validate(
    {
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
      gpuLayers: settings.gpuLayers,
      precision: settings.precision,
    },
    [...workspaceModels, ...custom],
  );
  toKvProfile(resourceProfile, settings, model);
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

function prepareDeployment(state: WorkspaceSnapshot, plan: DeploymentSettings) {
  const active = (id: string, kind: Device["kind"]) =>
    state.devices.find((device) => device.id === id && device.kind === kind && device.enabled);
  const host = state.devices.find((device) => device.kind === "host" && device.enabled);
  if (!host) throw new Error("Enable a virtual host before running a deployment");
  const attached = (kind: Device["kind"]) =>
    state.connections
      .filter((edge) => edge.kind === "CONTAINS" && edge.from === host.id)
      .map((edge) => active(edge.to, kind))
      .filter((entry) => entry !== undefined);
  const [cpu] = attached("cpu");
  const [gpu] = attached("gpu");
  const [ram] = attached("ram");
  if (!cpu || !ram || attached("cpu").length !== 1 || attached("ram").length !== 1) {
    throw new Error("Attach exactly one enabled CPU and RAM device to the host");
  }
  if (plan.gpuLayers > 0 && !gpu) throw new Error("GPU layers require an enabled attached GPU");
  const engine = active(plan.engineDeviceId, "engine");
  if (!engine || !active(plan.modelDeviceId, "model"))
    throw new Error("Enable the selected engine and model devices");
  const osLinks = state.connections.filter(
    (edge) => edge.kind === "RUNS_ON" && edge.from === engine.id,
  );
  const osLink = osLinks.length === 1 ? osLinks[0] : undefined;
  const os = attached("os").find((device) => device.id === osLink?.to);
  const environment = state.environments.find((entry) => entry.deviceId === os?.id);
  if (!environment?.software.some(({ id }) => id === plan.engine)) {
    throw new Error("Install the selected virtual engine in its linked operating system");
  }
  if (
    !state.connections.some(
      (edge) => edge.kind === "LOADS" && edge.from === engine.id && edge.to === plan.modelDeviceId,
    )
  ) {
    throw new Error("Link the engine to the selected model device");
  }
  const storage = attached("storage");
  if (storage.length > 1)
    throw new Error("Only one enabled storage device is supported by this simulator");
  const config: Config = {
    hardware: {
      cpu: cpu.name,
      gpu: gpu?.name ?? "None",
      vram: gpu ? capacity(state, gpu) : 0,
      ram: capacity(state, ram),
      storage: storage.length === 1 ? capacity(state, storage[0]) : null,
      os: environment.platform,
    },
    model: plan.model,
    context: plan.context,
    parallel: plan.parallel,
    gpuLayers: plan.gpuLayers,
    precision: plan.precision,
  };
  const catalog = [...workspaceModels, ...state.customModels];
  const model = validate(config, catalog);
  const fileEvidence = virtualStorageEvidence(model.id, model.parameters, config.precision);
  const faultRun: FaultRun | undefined = state.faults?.some((fault) => fault.enabled)
    ? {
        plan: state.faults,
        engineVersion: engineVersions[plan.engine],
        targets: {
          engine: engine.id,
          model: plan.modelDeviceId,
          gpu: gpu?.id,
          ram: ram.id,
          storage: storage[0]?.id,
        },
      }
    : undefined;
  const kvProfile = toKvProfile(state.resourceProfile, config, model);
  return { config, catalog, model, fileEvidence, faultRun, kvProfile, storage, gpu, ram, engine };
}

export function workspaceContextCapacity(state: WorkspaceSnapshot) {
  const plan = state.deployment;
  if (!plan || plan.status !== "idle")
    throw new Error("Stop the deployment before querying context capacity");
  if (state.allocations.some((entry) => entry.ownerId === plan.engineDeviceId))
    throw new Error("Release existing engine allocations before querying capacity");
  const { config, model, fileEvidence, faultRun, kvProfile } = prepareDeployment(state, plan);
  return queryContextCapacity({
    config,
    model,
    storageFileBytes: fileEvidence.bytes,
    faultRun,
    kvProfile,
  });
}

export function simulateDeployment(
  state: WorkspaceSnapshot,
  plan: DeploymentSettings,
  eventLimit?: number,
) {
  const { config, catalog, model, fileEvidence, faultRun, kvProfile, storage, gpu, ram, engine } =
    prepareDeployment(state, plan);
  const lab = new Lab(config, catalog, fileEvidence, faultRun, kvProfile);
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
  const pools = [
    { pool: gpu, weights: weights.gpu, kv: kv.gpu },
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
