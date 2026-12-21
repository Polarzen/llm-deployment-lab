import { ConfigError, previewConfig } from "./config-draft.ts";
import {
  type ConfigOrigin,
  checkConfigOrigin,
  type DirectInput,
  directConfigOrigin,
  draftConfigOrigin,
} from "./config-origin.ts";
import {
  assertSettings,
  type Deployment,
  type DeploymentSettings,
  simulateDeployment,
} from "./deployment.ts";
import { type Diagnosis, observeDiagnosis } from "./deployment-diagnosis.ts";
import { type ModelProfile, parseModel } from "./domain.ts";
import { checkFault, type Fault, faultLimit } from "./faults.ts";
import { maxWorkspaceGpus } from "./gpu-sharding.ts";
import { workspaceModels } from "./model-registry.ts";
import { type ResourceProfile, readResourceProfile } from "./resource-profile.ts";
import { type RunRecord, recordRun } from "./run-record.ts";
import { modifyVirtualFiles, type VirtualEntry } from "./workspace-files.ts";

export type DeviceKind =
  | "host"
  | "cpu"
  | "gpu"
  | "ram"
  | "storage"
  | "os"
  | "backend"
  | "engine"
  | "model"
  | "endpoint"
  | "client"
  | "request-generator";
export type ConnectionKind =
  | "CONTAINS"
  | "ATTACHED_TO"
  | "RUNS_ON"
  | "USES"
  | "LOADS"
  | "EXPOSES"
  | "CONNECTS_TO";
export type ResourceKind =
  | "MODEL_WEIGHTS"
  | "KV_CACHE"
  | "ACTIVATION_BUFFER"
  | "RUNTIME_OVERHEAD"
  | "SYSTEM_RESERVED"
  | "VIRTUAL_STORAGE";
export type Source = "GUI" | "SHELL" | "PROJECT_LOAD" | "INTERNAL";

export interface Device {
  id: string;
  kind: DeviceKind;
  name: string;
  enabled: boolean;
  capacityBytes?: number;
  reservedBytes?: number;
}

export interface Connection {
  id: string;
  kind: ConnectionKind;
  from: string;
  to: string;
}

export interface Allocation {
  id: string;
  ownerId: string;
  deviceId: string;
  kind: ResourceKind;
  requestedBytes: number;
  allocatedBytes: number;
  status: "ALLOCATED";
  source: Source;
  method: "analytical" | "configured";
}

export type VirtualEngine = "llama.cpp" | "ollama" | "vllm" | "sglang";
export interface VirtualOS {
  deviceId: string;
  platform: "windows" | "linux";
  version: string | null;
  hostname: string;
  variables: Array<{ key: string; value: string }>;
  software: Array<{
    id: VirtualEngine;
    status: "INSTALLED";
    support: "configuration-only" | "metadata-only";
  }>;
}

export interface WorkspaceSnapshot {
  schemaVersion: 1;
  revision: number;
  devices: Device[];
  connections: Connection[];
  allocations: Allocation[];
  environments: VirtualOS[];
  files: VirtualEntry[];
  customModels: ModelProfile[];
  deployment: Deployment | null;
  faults?: Fault[];
  configOrigin?: ConfigOrigin;
  resourceProfile?: ResourceProfile;
}

type ActionBody =
  | { type: "CREATE_DEVICE"; device: Device }
  | {
      type: "UPDATE_DEVICE";
      target: string;
      patch: Partial<Pick<Device, "name" | "enabled" | "capacityBytes" | "reservedBytes">>;
    }
  | { type: "DELETE_DEVICE"; target: string }
  | { type: "CONNECT_DEVICES"; connection: Connection }
  | { type: "DISCONNECT_DEVICES"; target: string }
  | {
      type: "ALLOCATE";
      allocations: Array<Omit<Allocation, "allocatedBytes" | "status" | "source">>;
    }
  | { type: "RELEASE"; target: string }
  | {
      type: "EDIT_VIRTUAL_FILE";
      mode: "mkdir" | "touch" | "write" | "remove";
      path: string;
      text?: string;
    }
  | { type: "REGISTER_MODEL"; metadata: unknown }
  | { type: "SET_RESOURCE_PROFILE"; profile: unknown }
  | { type: "CLEAR_RESOURCE_PROFILE" }
  | { type: "APPLY_CONFIG_FILE"; path: string }
  | { type: "PUT_FAULT"; fault: Fault }
  | { type: "SET_FAULT_ENABLED"; target: string; enabled: boolean }
  | { type: "REMOVE_FAULT"; target: string }
  | { type: "RUN_ENGINE_COMMAND"; settings: DeploymentSettings; raw?: DirectInput }
  | { type: "CONFIGURE_DEPLOYMENT"; settings: DeploymentSettings; raw?: DirectInput }
  | {
      type:
        | "START_SIMULATION"
        | "RUN_SIMULATION"
        | "STEP_SIMULATION"
        | "TICK_SIMULATION"
        | "PAUSE_SIMULATION"
        | "RESUME_SIMULATION"
        | "RESET_SIMULATION"
        | "STOP_SIMULATION";
    }
  | {
      type: "CONFIGURE_VIRTUAL_OS";
      target: string;
      platform: VirtualOS["platform"];
      version: string | null;
      hostname: string;
    }
  | { type: "SET_VIRTUAL_ENV"; target: string; key: string; value: string | null }
  | {
      type: "INSTALL_VIRTUAL_SOFTWARE" | "UNINSTALL_VIRTUAL_SOFTWARE";
      target: string;
      software: VirtualEngine;
    };

export type Action = ActionBody & { id: string; source: Source; expectedRevision?: number };
type Code = "INVALID" | "NOT_FOUND" | "CONFLICT" | "IN_USE" | "CAPACITY_EXCEEDED" | "CYCLE";
export type Result =
  | { ok: true; actionId: string; revision: number }
  | { ok: false; actionId: string; revision: number; code: Code; message: string };

class Rejected extends Error {
  readonly code: Code;
  constructor(code: Code, message: string) {
    super(message);
    this.code = code;
  }
}

function requireValue(condition: unknown, code: Code, message: string): asserts condition {
  if (!condition) throw new Rejected(code, message);
}

const kinds: readonly DeviceKind[] = [
  "host",
  "cpu",
  "gpu",
  "ram",
  "storage",
  "os",
  "backend",
  "engine",
  "model",
  "endpoint",
  "client",
  "request-generator",
];
const resourceKinds: readonly ResourceKind[] = [
  "MODEL_WEIGHTS",
  "KV_CACHE",
  "ACTIVATION_BUFFER",
  "RUNTIME_OVERHEAD",
  "SYSTEM_RESERVED",
  "VIRTUAL_STORAGE",
];
const sources: readonly Source[] = ["GUI", "SHELL", "PROJECT_LOAD", "INTERNAL"];
const rules: Record<ConnectionKind, ReadonlyArray<readonly [DeviceKind, DeviceKind]>> = {
  CONTAINS: [
    ["host", "cpu"],
    ["host", "gpu"],
    ["host", "ram"],
    ["host", "storage"],
    ["host", "os"],
  ],
  ATTACHED_TO: [["backend", "gpu"]],
  RUNS_ON: [
    ["engine", "os"],
    ["backend", "os"],
  ],
  USES: [["engine", "backend"]],
  LOADS: [["engine", "model"]],
  EXPOSES: [["engine", "endpoint"]],
  CONNECTS_TO: [
    ["client", "endpoint"],
    ["request-generator", "endpoint"],
  ],
};

function validId(id: string): boolean {
  return typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id);
}

function bytes(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function isPool(kind: DeviceKind): boolean {
  return kind === "gpu" || kind === "ram" || kind === "storage";
}

function findDevice(state: WorkspaceSnapshot, id: string): Device {
  const device = state.devices.find((entry) => entry.id === id);
  requireValue(device, "NOT_FOUND", "Device does not exist");
  return device;
}

function validateDevice(device: Device): void {
  requireValue(
    validId(device.id) && kinds.includes(device.kind),
    "INVALID",
    "Invalid device ID or kind",
  );
  requireValue(
    typeof device.name === "string" &&
      device.name.trim().length > 0 &&
      device.name.length <= 120 &&
      !/[\p{Cc}\p{Cf}]/u.test(device.name),
    "INVALID",
    "Invalid device name",
  );
  requireValue(typeof device.enabled === "boolean", "INVALID", "Invalid enabled setting");
  if (isPool(device.kind)) {
    requireValue(
      device.capacityBytes !== undefined && bytes(device.capacityBytes),
      "INVALID",
      "Capacity must be an integer byte count",
    );
    const reserved = device.reservedBytes ?? 0;
    requireValue(
      bytes(reserved) && reserved <= device.capacityBytes,
      "INVALID",
      "Reserved bytes exceed capacity",
    );
  } else {
    requireValue(
      device.capacityBytes === undefined && device.reservedBytes === undefined,
      "INVALID",
      "Device is not a capacity pool",
    );
  }
}

function usesDevice(state: WorkspaceSnapshot, id: string): boolean {
  return state.allocations.some((entry) => entry.ownerId === id || entry.deviceId === id);
}

function poolUsage(
  state: WorkspaceSnapshot,
  pool: Device,
): { available: number; allocated: number } {
  const allocated = state.allocations
    .filter((entry) => entry.deviceId === pool.id)
    .reduce((sum, entry) => sum + entry.allocatedBytes, 0);
  return {
    available: (pool.capacityBytes ?? 0) - (pool.reservedBytes ?? 0) - allocated,
    allocated,
  };
}

function reachable(state: WorkspaceSnapshot, start: string, finish: string): boolean {
  const pending = [start];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || seen.has(current)) continue;
    if (current === finish) return true;
    seen.add(current);
    for (const connection of state.connections) {
      if (connection.from === current) pending.push(connection.to);
    }
  }
  return false;
}

const engineIds: readonly VirtualEngine[] = ["llama.cpp", "ollama", "vllm", "sglang"];

function findEnvironment(state: WorkspaceSnapshot, id: string): VirtualOS {
  const environment = state.environments.find((entry) => entry.deviceId === id);
  requireValue(environment, "NOT_FOUND", "Virtual OS is not configured");
  requireValue(findDevice(state, id).enabled, "INVALID", "Virtual OS is disabled");
  return environment;
}

function environmentInUse(state: WorkspaceSnapshot, id: string): boolean {
  return state.allocations.some((entry) => {
    const engine = state.devices.find(({ id: candidate }) => candidate === entry.ownerId);
    return engine?.kind === "endpoint"
      ? state.connections.some(
          (link) =>
            link.kind === "EXPOSES" &&
            link.to === entry.ownerId &&
            state.connections.some(
              (dependency) =>
                dependency.kind === "RUNS_ON" &&
                dependency.from === link.from &&
                dependency.to === id,
            ),
        )
      : state.connections.some(
          (link) => link.kind === "RUNS_ON" && link.from === entry.ownerId && link.to === id,
        );
  });
}

function apply(state: WorkspaceSnapshot, action: Action): boolean {
  const status = state.deployment?.status;
  const control = action.type.endsWith("_SIMULATION");
  if ((status === "running" || status === "paused" || status === "ready") && !control) {
    throw new Rejected(
      "IN_USE",
      "Stop the current simulated deployment before changing its workspace",
    );
  }
  switch (action.type) {
    case "CREATE_DEVICE": {
      const { device } = action;
      validateDevice(device);
      requireValue(
        !state.devices.some((entry) => entry.id === device.id),
        "CONFLICT",
        "Device ID already exists",
      );
      requireValue(
        device.kind !== "host" || !state.devices.some((entry) => entry.kind === "host"),
        "CONFLICT",
        "Only one host is supported",
      );
      requireValue(
        device.kind !== "gpu" ||
          state.devices.filter((entry) => entry.kind === "gpu").length < maxWorkspaceGpus,
        "CONFLICT",
        "At most four GPUs are supported",
      );
      state.devices.push(device);
      return true;
    }
    case "UPDATE_DEVICE": {
      const device = findDevice(state, action.target);
      const { patch } = action;
      requireValue(
        Object.keys(patch).every((key) =>
          ["name", "enabled", "capacityBytes", "reservedBytes"].includes(key),
        ),
        "INVALID",
        "Unsupported device field",
      );
      const next = { ...device, ...patch };
      validateDevice(next);
      requireValue(
        next.enabled || (!usesDevice(state, device.id) && !environmentInUse(state, device.id)),
        "IN_USE",
        "Release allocations before disabling the device",
      );
      requireValue(
        poolUsage(state, next).available >= 0,
        "CAPACITY_EXCEEDED",
        "Existing allocations do not fit the new capacity",
      );
      Object.assign(device, next);
      return true;
    }
    case "DELETE_DEVICE": {
      requireValue(
        !state.faults?.some((fault) => fault.target === action.target),
        "IN_USE",
        "Remove faults targeting this device before deleting it",
      );
      findDevice(state, action.target);
      requireValue(
        !state.deployment?.gpuPlacement?.shards.some((row) => row.deviceId === action.target),
        "IN_USE",
        "Remove the explicit GPU binding before deleting its device",
      );
      requireValue(
        !usesDevice(state, action.target) && !environmentInUse(state, action.target),
        "IN_USE",
        "Release allocations before deleting the device",
      );
      if (findDevice(state, action.target).kind === "host") state.files = [];
      state.devices = state.devices.filter((entry) => entry.id !== action.target);
      state.environments = state.environments.filter((entry) => entry.deviceId !== action.target);
      if (
        state.deployment?.engineDeviceId === action.target ||
        state.deployment?.modelDeviceId === action.target
      ) {
        state.deployment = null;
        delete state.resourceProfile;
      }
      delete state.configOrigin;
      state.connections = state.connections.filter(
        (entry) => entry.from !== action.target && entry.to !== action.target,
      );
      return true;
    }
    case "CONNECT_DEVICES": {
      const edge = action.connection;
      const from = findDevice(state, edge.from);
      const to = findDevice(state, edge.to);
      requireValue(
        validId(edge.id) &&
          Object.hasOwn(rules, edge.kind) &&
          rules[edge.kind].some(([a, b]) => from.kind === a && to.kind === b),
        "INVALID",
        "Incompatible connection endpoints",
      );
      requireValue(
        !state.connections.some(
          (link) =>
            link.id === edge.id ||
            (link.kind === edge.kind && link.from === edge.from && link.to === edge.to),
        ),
        "CONFLICT",
        "Connection already exists",
      );
      requireValue(
        !reachable(state, edge.to, edge.from),
        "CYCLE",
        "Connection would create a cycle",
      );
      state.connections.push(edge);
      return true;
    }
    case "DISCONNECT_DEVICES": {
      const edge = state.connections.find((entry) => entry.id === action.target);
      requireValue(edge, "NOT_FOUND", "Connection does not exist");
      requireValue(
        !usesDevice(state, edge.from) && !usesDevice(state, edge.to),
        "IN_USE",
        "Release allocations before disconnecting these devices",
      );
      state.connections = state.connections.filter((entry) => entry.id !== action.target);
      return true;
    }
    case "ALLOCATE": {
      for (const entry of action.allocations) {
        const owner = findDevice(state, entry.ownerId);
        const pool = findDevice(state, entry.deviceId);
        requireValue(
          owner.enabled &&
            (owner.kind === "engine" || owner.kind === "endpoint") &&
            pool.enabled &&
            isPool(pool.kind),
          "INVALID",
          "Allocation requires an enabled owner and resource pool",
        );
        requireValue(
          validId(entry.id) &&
            bytes(entry.requestedBytes) &&
            entry.requestedBytes > 0 &&
            resourceKinds.includes(entry.kind) &&
            (entry.method === "analytical" || entry.method === "configured") &&
            entry.kind !== "SYSTEM_RESERVED" &&
            (entry.kind === "VIRTUAL_STORAGE") === (pool.kind === "storage"),
          "INVALID",
          "Invalid allocation or pool; system reservations belong to the pool configuration",
        );
        requireValue(
          !state.allocations.some(
            (item) =>
              item.id === entry.id ||
              (item.ownerId === entry.ownerId &&
                item.deviceId === entry.deviceId &&
                item.kind === entry.kind),
          ),
          "CONFLICT",
          "Allocation already exists",
        );
        requireValue(
          poolUsage(state, pool).available >= entry.requestedBytes,
          "CAPACITY_EXCEEDED",
          "Allocation exceeds available bytes",
        );
        state.allocations.push({
          ...entry,
          allocatedBytes: entry.requestedBytes,
          status: "ALLOCATED",
          source: action.source,
        });
      }
      return action.allocations.length > 0;
    }
    case "REGISTER_MODEL": {
      let model: ModelProfile;
      try {
        model = parseModel(action.metadata);
      } catch (error) {
        throw new Rejected(
          "INVALID",
          error instanceof Error ? error.message : "Invalid model metadata",
        );
      }
      requireValue(
        /^[a-z0-9][a-z0-9.-]{0,79}$/.test(model.id) && !model.id.includes(".."),
        "INVALID",
        "Model ID must be a lower-case identifier",
      );
      requireValue(state.customModels.length < 48, "INVALID", "Custom model limit reached");
      requireValue(
        ![...workspaceModels, ...state.customModels].some(({ id }) => id === model.id),
        "CONFLICT",
        "Model ID already exists; give revisions different IDs",
      );
      state.customModels.push(model);
      return true;
    }
    case "EDIT_VIRTUAL_FILE": {
      requireValue(
        state.devices.some((device) => device.kind === "host" && device.enabled),
        "NOT_FOUND",
        "An enabled virtual host is required",
      );
      try {
        return modifyVirtualFiles(state.files, action.mode, action.path, action.text);
      } catch (error) {
        throw new Rejected(
          "INVALID",
          error instanceof Error ? error.message : "Invalid virtual file operation",
        );
      }
    }
    case "RUN_ENGINE_COMMAND": {
      const metadata = { id: action.id, source: action.source };
      apply(state, {
        ...metadata,
        type: "CONFIGURE_DEPLOYMENT",
        settings: action.settings,
        raw: action.raw,
      });
      apply(state, { ...metadata, type: "RUN_SIMULATION" });
      return true;
    }
    case "PUT_FAULT": {
      try {
        checkFault(action.fault, state.devices);
      } catch (error) {
        throw new Rejected(
          "INVALID",
          error instanceof Error ? error.message : "Invalid virtual fault",
        );
      }
      state.faults ??= [];
      const faults = state.faults;
      requireValue(
        !faults.some((fault) => fault.id === action.fault.id),
        "CONFLICT",
        "Fault ID already exists",
      );
      requireValue(faults.length < faultLimit, "INVALID", "Virtual fault limit reached");
      faults.push(action.fault);
      return true;
    }
    case "SET_FAULT_ENABLED":
    case "REMOVE_FAULT": {
      const faults = state.faults ?? [];
      const index = faults.findIndex((fault) => fault.id === action.target);
      requireValue(index >= 0, "NOT_FOUND", "Fault does not exist");
      if (action.type === "REMOVE_FAULT") faults.splice(index, 1);
      else {
        requireValue(typeof action.enabled === "boolean", "INVALID", "Invalid fault enabled state");
        if (faults[index].enabled === action.enabled) return false;
        faults[index].enabled = action.enabled;
      }
      return true;
    }
    case "APPLY_CONFIG_FILE": {
      requireValue(
        Number.isSafeInteger(action.expectedRevision),
        "CONFLICT",
        "A preview revision is required",
      );
      let preview: ReturnType<typeof previewConfig>;
      try {
        preview = previewConfig(state, action.path);
      } catch (error) {
        throw new Rejected(
          "INVALID",
          error instanceof ConfigError
            ? `${error.code} at ${error.at}: ${error.message}`
            : error instanceof Error
              ? error.message
              : "Invalid virtual draft",
        );
      }
      let origin: ConfigOrigin;
      try {
        origin = draftConfigOrigin(
          preview.settings,
          state.configOrigin,
          preview.path,
          preview.fields,
        );
      } catch (error) {
        throw new Rejected(
          "INVALID",
          error instanceof Error ? error.message : "Invalid configuration origin",
        );
      }
      if (preview.resourceProfile) state.resourceProfile = preview.resourceProfile;
      apply(state, {
        id: action.id,
        source: action.source,
        type: "CONFIGURE_DEPLOYMENT",
        settings: preview.settings,
      });
      state.configOrigin = origin;
      return true;
    }
    case "CONFIGURE_DEPLOYMENT": {
      requireValue(
        findDevice(state, action.settings.engineDeviceId).kind === "engine" &&
          findDevice(state, action.settings.modelDeviceId).kind === "model",
        "INVALID",
        "Select engine and model devices",
      );
      try {
        assertSettings(action.settings, state.customModels, state.resourceProfile);
        if (action.settings.gpuPlacement) {
          const host = state.devices.find((device) => device.kind === "host" && device.enabled);
          for (const row of action.settings.gpuPlacement.shards) {
            const gpu = findDevice(state, row.deviceId);
            if (gpu.kind !== "gpu")
              throw new Error("GPU binding must reference a virtual GPU: " + gpu.id);
            if (
              action.source !== "PROJECT_LOAD" &&
              (!gpu.enabled ||
                !state.connections.some(
                  (edge) =>
                    edge.kind === "CONTAINS" && edge.from === host?.id && edge.to === gpu.id,
                ))
            )
              throw new Error(
                "GPU binding requires an enabled device on the current host: " + gpu.id,
              );
          }
        }
        const kind =
          action.source === "GUI"
            ? "GUI"
            : action.source === "SHELL"
              ? "Shell"
              : action.source === "PROJECT_LOAD"
                ? "Project v1"
                : "Reference";
        state.configOrigin = directConfigOrigin(
          action.settings,
          kind,
          state.configOrigin,
          action.raw,
        );
      } catch (error) {
        throw new Rejected(
          "INVALID",
          error instanceof Error ? error.message : "Invalid deployment configuration",
        );
      }
      const { sharedPrefixTokens, ...priorSettings } = action.settings;
      state.deployment = {
        ...priorSettings,
        ...(sharedPrefixTokens ? { sharedPrefixTokens } : {}),
        status: "idle",
        events: [],
      };
      return true;
    }
    case "CLEAR_RESOURCE_PROFILE":
    case "SET_RESOURCE_PROFILE": {
      const plan = state.deployment;
      requireValue(plan, "NOT_FOUND", "Configure a deployment first");
      try {
        const profile =
          action.type === "SET_RESOURCE_PROFILE" ? readResourceProfile(action.profile) : undefined;
        const { status: _status, events: _events, ...settings } = plan;
        assertSettings(settings, state.customModels, profile);
        if (profile) state.resourceProfile = profile;
        else delete state.resourceProfile;
        plan.status = "idle";
        plan.events = [];
      } catch (error) {
        throw new Rejected(
          "INVALID",
          error instanceof Error ? error.message : "Invalid resource profile",
        );
      }
      return true;
    }
    case "START_SIMULATION":
    case "RUN_SIMULATION":
    case "STEP_SIMULATION":
    case "TICK_SIMULATION": {
      const plan = state.deployment;
      requireValue(plan, "NOT_FOUND", "Configure a deployment first");
      if (action.type === "TICK_SIMULATION" && plan.status !== "running") return false;
      if (action.type === "START_SIMULATION" && plan.status !== "idle") return false;
      if (plan.status === "failed" || plan.status === "ready") {
        throw new Rejected("IN_USE", "Reset the previous simulation before starting again");
      }
      requireValue(
        !state.allocations.some(({ ownerId }) => ownerId === plan.engineDeviceId),
        "IN_USE",
        "Release existing engine allocations before starting",
      );
      const eventLimit =
        action.type === "START_SIMULATION"
          ? 0
          : action.type === "RUN_SIMULATION"
            ? undefined
            : plan.events.length + 1;
      let run: ReturnType<typeof simulateDeployment>;
      try {
        run = simulateDeployment(state, plan, eventLimit);
      } catch (error) {
        throw new Rejected(
          "INVALID",
          error instanceof Error ? error.message : "Invalid deployment topology",
        );
      }
      if (run.status === "in-progress") {
        plan.status = action.type === "STEP_SIMULATION" ? "paused" : "running";
      } else {
        // The pipeline and accounting are both applied to this draft. No
        // external observer can see a ready state without committed allocations.
        plan.status = "idle";
        apply(state, {
          type: "ALLOCATE",
          id: action.id,
          source: "INTERNAL",
          allocations: [...run.allocations],
        });
        plan.status = run.status;
      }
      plan.events = run.events;
      return true;
    }
    case "PAUSE_SIMULATION": {
      if (state.deployment?.status !== "running") return false;
      state.deployment.status = "paused";
      return true;
    }
    case "RESUME_SIMULATION": {
      if (state.deployment?.status !== "paused") return false;
      state.deployment.status = "running";
      return true;
    }
    case "RESET_SIMULATION":
    case "STOP_SIMULATION": {
      const plan = state.deployment;
      if (!plan || plan.status === "idle") return false;
      if (plan.status === "ready") {
        state.allocations = state.allocations.filter(
          (entry) => entry.ownerId !== plan.engineDeviceId,
        );
      }
      plan.status = "idle";
      plan.events = [];
      return true;
    }
    case "CONFIGURE_VIRTUAL_OS": {
      const device = findDevice(state, action.target);
      requireValue(
        device.kind === "os" && device.enabled,
        "INVALID",
        "Expected an enabled virtual OS device",
      );
      requireValue(
        action.platform === "windows" || action.platform === "linux",
        "INVALID",
        "Unsupported virtual OS",
      );
      requireValue(
        typeof action.hostname === "string" &&
          /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(action.hostname),
        "INVALID",
        "Invalid virtual hostname",
      );
      requireValue(
        action.version === null ||
          (typeof action.version === "string" &&
            action.version.length > 0 &&
            action.version.length <= 64 &&
            !/[\p{Cc}\p{Cf}]/u.test(action.version)),
        "INVALID",
        "Invalid virtual OS version",
      );
      requireValue(
        !environmentInUse(state, action.target),
        "IN_USE",
        "Stop the simulation before changing the virtual OS",
      );
      const previous = state.environments.find((entry) => entry.deviceId === action.target);
      requireValue(
        !previous || previous.platform === action.platform || previous.software.length === 0,
        "IN_USE",
        "Remove virtual software before changing the OS platform",
      );
      const values = {
        platform: action.platform,
        version: action.version,
        hostname: action.hostname,
      };
      if (previous) Object.assign(previous, values);
      else
        state.environments.push({
          deviceId: action.target,
          ...values,
          variables: [],
          software: [],
        });
      return true;
    }
    case "SET_VIRTUAL_ENV": {
      const environment = findEnvironment(state, action.target);
      requireValue(
        typeof action.key === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(action.key),
        "INVALID",
        "Invalid virtual variable name",
      );
      requireValue(
        action.value === null ||
          (typeof action.value === "string" &&
            action.value.length <= 1024 &&
            !/[\p{Cc}\p{Cf}]/u.test(action.value)),
        "INVALID",
        "Invalid virtual variable value",
      );
      const index = environment.variables.findIndex((entry) => entry.key === action.key);
      if (action.value === null) {
        if (index === -1) return false;
        environment.variables.splice(index, 1);
      } else if (index >= 0) {
        if (environment.variables[index].value === action.value) return false;
        environment.variables[index].value = action.value;
      } else {
        requireValue(environment.variables.length < 128, "INVALID", "Too many virtual variables");
        environment.variables.push({ key: action.key, value: action.value });
      }
      return true;
    }
    case "INSTALL_VIRTUAL_SOFTWARE":
    case "UNINSTALL_VIRTUAL_SOFTWARE": {
      const environment = findEnvironment(state, action.target);
      requireValue(engineIds.includes(action.software), "INVALID", "Unknown virtual software ID");
      const index = environment.software.findIndex((entry) => entry.id === action.software);
      if (action.type === "UNINSTALL_VIRTUAL_SOFTWARE") {
        if (index === -1) return false;
        requireValue(
          !environmentInUse(state, action.target),
          "IN_USE",
          "Stop the simulation before removing virtual software",
        );
        environment.software.splice(index, 1);
      } else {
        if (index >= 0) return false;
        requireValue(
          !environmentInUse(state, action.target),
          "IN_USE",
          "Stop the simulation before modifying virtual software",
        );
        const basic = action.software === "llama.cpp" || action.software === "ollama";
        environment.software.push({
          id: action.software,
          status: "INSTALLED",
          support: basic ? "configuration-only" : "metadata-only",
        });
      }
      return true;
    }
    case "RELEASE": {
      const current = state.allocations.length;
      state.allocations = state.allocations.filter((entry) => entry.ownerId !== action.target);
      return current !== state.allocations.length;
    }
  }
}

export class Workspace {
  #state: WorkspaceSnapshot = {
    schemaVersion: 1,
    revision: 0,
    devices: [],
    connections: [],
    allocations: [],
    environments: [],
    files: [],
    customModels: [],
    deployment: null,
  };
  #listeners = new Set<() => void>();
  #inputsFrozen = false;
  #lastRun: RunRecord | undefined;
  // Session only. A direct command can atomically replace even a failed run.
  #runEpoch = 0;
  get runEpoch() {
    return this.#runEpoch;
  }
  #diagnoses: Diagnosis[] = [];
  get diagnoses() {
    return structuredClone(this.#diagnoses);
  }

  get lastRun(): RunRecord | undefined {
    return structuredClone(this.#lastRun);
  }

  get inputsFrozen(): boolean {
    return this.#inputsFrozen;
  }

  freezeInputs(): void {
    if (this.#state.deployment && this.#state.deployment.status !== "idle")
      throw new Error("Stop the simulation before freezing inputs");
    this.#inputsFrozen = true;
  }

  restoreConfigOrigin(input: unknown): void {
    const plan = this.#state.deployment;
    if (this.#inputsFrozen || plan?.status !== "idle" || this.#state.allocations.length)
      throw new Error("Configuration origin requires a stopped isolated project");
    this.#state.configOrigin = checkConfigOrigin(input, plan);
  }

  /** Clone validated simulated state, including other owners' reservations.
   * The clone has no listeners, frozen inputs, run history or modeled activity.
   */
  forkIdle(): Workspace {
    const plan = this.#state.deployment;
    if (
      !plan ||
      plan.status !== "idle" ||
      this.#state.allocations.some(({ ownerId }) => ownerId === plan.engineDeviceId)
    )
      throw new Error(
        "Configure an idle deployment and release its allocations before running a batch",
      );
    const isolated = new Workspace();
    isolated.#state = this.snapshot;
    return isolated;
  }

  get snapshot(): WorkspaceSnapshot {
    return structuredClone(this.#state);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  dispatch(action: Action): Result {
    let changed: boolean;
    try {
      requireValue(
        validId(action.id) && sources.includes(action.source),
        "INVALID",
        "Invalid action ID or source",
      );
      requireValue(
        action.expectedRevision === undefined || action.expectedRevision === this.#state.revision,
        "CONFLICT",
        "Workspace revision changed",
      );
      requireValue(
        !this.#inputsFrozen || action.type.endsWith("_SIMULATION"),
        "IN_USE",
        "Baseline A inputs are frozen",
      );
      const draft = this.snapshot;
      changed = apply(draft, structuredClone(action));
      if (changed) {
        if (
          draft.deployment?.status === "failed" &&
          !action.type.endsWith("_SIMULATION") &&
          action.type !== "RUN_ENGINE_COMMAND" &&
          action.type !== "EDIT_VIRTUAL_FILE"
        ) {
          draft.deployment.status = "idle";
          draft.deployment.events = [];
        }
        draft.revision += 1;
        const record = recordRun(this.#lastRun, this.#state, draft, action);
        this.#diagnoses = observeDiagnosis(
          this.#diagnoses,
          this.#state,
          draft,
          record,
          action.type === "RUN_ENGINE_COMMAND",
        );
        if (
          action.type === "RUN_ENGINE_COMMAND" ||
          (this.#state.deployment?.status === "idle" &&
            ["STEP_SIMULATION", "RUN_SIMULATION", "START_SIMULATION"].includes(action.type)) ||
          (this.#state.deployment?.status !== "idle" && draft.deployment?.status === "idle")
        )
          this.#runEpoch++;
        this.#lastRun = record;
        this.#state = draft;
      }
    } catch (error) {
      if (!(error instanceof Rejected)) throw error;
      return {
        ok: false,
        actionId: action.id,
        revision: this.#state.revision,
        code: error.code,
        message: error.message,
      };
    }
    if (changed) {
      for (const listener of Array.from(this.#listeners)) listener();
    }
    return { ok: true, actionId: action.id, revision: this.#state.revision };
  }
}
