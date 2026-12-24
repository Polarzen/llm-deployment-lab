import { readStrictJson } from "./config-draft.ts";
import type { DeploymentSettings } from "./deployment.ts";
import { hasExpandedArchitecture, parseModel } from "./domain.ts";
import { isNewEngine } from "./inference-frameworks.ts";
import { isArchitectureModelId } from "./model-registry.ts";
import {
  type Action,
  type Connection,
  type Device,
  type VirtualOS,
  Workspace,
} from "./workspace.ts";
import type { VirtualEntry } from "./workspace-files.ts";

export interface Position {
  x: number;
  y: number;
}
export const projectLimit = 1024 * 1024;

type Input<T = Action> = T extends Action ? Omit<T, "source" | "id" | "expectedRevision"> : never;
type RecordValue = Record<string, unknown>;
function object(value: unknown, keys: string[], required = keys): RecordValue {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k)) ||
    required.some((k) => !Object.hasOwn(value, k))
  ) {
    throw new Error("Invalid project fields");
  }
  return value as RecordValue;
}
function array(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error("Invalid project array size");
  return value;
}
function boundedText(value: unknown, limit: number): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > limit ||
    /[\p{Cc}\p{Cf}]/u.test(value)
  )
    throw new Error("Invalid project text");
  return value;
}
function position(value: unknown): Position {
  const { x, y } = object(value, ["x", "y"]);
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    Math.abs(x) > 100000 ||
    Math.abs(y) > 100000
  )
    throw new Error("Invalid node position");
  return { x, y };
}

const settingsKeys = [
  "engineDeviceId",
  "modelDeviceId",
  "engine",
  "model",
  "context",
  "parallel",
  "gpuLayers",
  "precision",
];
function deploymentSettings(value: object): DeploymentSettings {
  const fields = Object.fromEntries(settingsKeys.map((key) => [key, (value as RecordValue)[key]]));
  const prefix = (value as DeploymentSettings).sharedPrefixTokens;
  return {
    ...fields,
    ...(prefix ? { sharedPrefixTokens: prefix } : {}),
    ...((value as DeploymentSettings).gpuPlacement
      ? { gpuPlacement: (value as DeploymentSettings).gpuPlacement }
      : {}),
  } as unknown as DeploymentSettings;
}

export function stoppedProjectInput(
  workspace: Pick<Workspace, "snapshot">,
  projectId: string,
  name: string,
  positions: ReadonlyMap<string, Position>,
  createdAt: string,
  updatedAt = createdAt,
) {
  const { devices, connections, environments, deployment, files, customModels } =
    workspace.snapshot;
  boundedText(name, 120);
  return {
    schemaVersion: 1,
    projectId,
    name,
    createdAt,
    updatedAt,
    devices,
    connections,
    environments,
    files,
    customModels,
    deployment: deployment ? deploymentSettings(deployment) : null,
    positions: devices.flatMap(({ id }) => {
      const point = positions.get(id);
      return point ? [{ id, ...point }] : [];
    }),
  };
}

export function requiresShardedProject(workspace: Pick<Workspace, "snapshot">) {
  return (
    !!workspace.snapshot.deployment?.gpuPlacement ||
    workspace.snapshot.devices.filter((d) => d.kind === "gpu").length > 1
  );
}

export function encodeProject(
  workspace: Workspace,
  projectId: string,
  name: string,
  positions: ReadonlyMap<string, Position>,
  createdAt: string,
): string {
  if (requiresShardedProject(workspace))
    throw new Error("Multiple GPUs or explicit placement require an experiment v8 file");
  if (isNewEngine(workspace.snapshot.deployment?.engine))
    throw new Error("Schema v1 cannot save a Phase 16 deployment; use an experiment file");
  if (workspace.snapshot.faults?.length || workspace.snapshot.resourceProfile)
    throw new Error(
      "Schema v1 cannot save fault plans or resource profiles; use an experiment file",
    );
  return JSON.stringify(
    stoppedProjectInput(workspace, projectId, name, positions, createdAt, new Date().toISOString()),
    null,
    2,
  );
}

export function decodeProject(
  text: string,
  allowFrameworks = false,
  allowArchitectures = false,
  allowPrefix = false,
  allowShards = false,
) {
  if (typeof text !== "string" || new TextEncoder().encode(text).length > projectLimit)
    throw new Error("Project exceeds the 1 MiB limit");
  const parsed = readStrictJson(text, projectLimit, 16);
  const root = object(
    parsed,
    [
      "schemaVersion",
      "projectId",
      "name",
      "createdAt",
      "updatedAt",
      "devices",
      "connections",
      "environments",
      "files",
      "deployment",
      "positions",
      "customModels",
    ],
    [
      "schemaVersion",
      "projectId",
      "name",
      "createdAt",
      "updatedAt",
      "devices",
      "connections",
      "environments",
      "files",
      "deployment",
      "positions",
    ],
  );
  if (root.schemaVersion !== 1) throw new Error("Unsupported project schema version");
  const projectId = boundedText(root.projectId, 80);
  if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) throw new Error("Invalid project ID");
  const name = boundedText(root.name, 120);
  const createdAt = boundedText(root.createdAt, 32);
  const updatedAt = boundedText(root.updatedAt, 32);
  if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(updatedAt)))
    throw new Error("Invalid project dates");
  const workspace = new Workspace();
  let nonce = 0;
  function send(action: Input) {
    const r = workspace.dispatch({
      ...action,
      id: `project-load-${++nonce}`,
      source: "PROJECT_LOAD",
    });
    if (!r.ok) throw new Error(r.message);
  }
  const deviceKeys = ["id", "kind", "name", "enabled", "capacityBytes", "reservedBytes"];
  const disabled: string[] = [];
  let gpuCount = 0;
  for (const input of array(root.devices, 128)) {
    const device = object(input, deviceKeys, deviceKeys.slice(0, 4)) as unknown as Device;
    if (device.kind === "gpu" && ++gpuCount > 1 && !allowShards)
      throw new Error("Legacy project cannot contain multiple GPUs");
    if (device.enabled === false) disabled.push(device.id);
    send({
      type: "CREATE_DEVICE",
      device: device.enabled === false ? { ...device, enabled: true } : device,
    });
  }
  for (const input of array(root.connections, 256))
    send({
      type: "CONNECT_DEVICES",
      connection: object(input, ["id", "kind", "from", "to"]) as unknown as Connection,
    });
  const seenOS = new Set<string>();
  for (const input of array(root.environments, 8)) {
    const data = object(input, [
      "deviceId",
      "platform",
      "version",
      "hostname",
      "variables",
      "software",
    ]);
    const target = boundedText(data.deviceId, 80);
    if (seenOS.has(target)) throw new Error("Duplicate virtual OS");
    seenOS.add(target);
    send({
      type: "CONFIGURE_VIRTUAL_OS",
      target,
      platform: data.platform as VirtualOS["platform"],
      version: data.version as string | null,
      hostname: data.hostname as string,
    });
    const os = workspace.snapshot.devices.find((device) => device.id === target);
    if (os?.enabled !== true) throw new Error("OS not configured");
    const keys = new Set<string>();
    for (const item of array(data.variables, 128)) {
      const { key, value } = object(item, ["key", "value"]);
      if (typeof key !== "string" || typeof value !== "string" || keys.has(key))
        throw new Error("Invalid or duplicate virtual variable");
      keys.add(key);
      send({ type: "SET_VIRTUAL_ENV", target, key, value });
    }
    const packages = new Set<string>();
    for (const item of array(data.software, 4)) {
      const { id, status, support } = object(item, ["id", "status", "support"]);
      if (
        typeof id !== "string" ||
        status !== "INSTALLED" ||
        (support !== "configuration-only" && support !== "metadata-only") ||
        packages.has(id)
      )
        throw new Error("Invalid or duplicate virtual software");
      packages.add(id);
      send({
        type: "INSTALL_VIRTUAL_SOFTWARE",
        target,
        software: id as VirtualOS["software"][number]["id"],
      });
    }
  }
  const seenFiles = new Set<string>();
  for (const item of array(root.files, 128)) {
    const {
      path,
      kind,
      text: body,
    } = object(item, ["path", "kind", "text"], ["path", "kind"]) as unknown as VirtualEntry;
    if (
      typeof path !== "string" ||
      !path.startsWith("/") ||
      seenFiles.has(path) ||
      !(
        (kind === "text" && typeof body === "string") ||
        (kind === "directory" && body === undefined)
      )
    )
      throw new Error("Invalid or duplicate virtual file");
    seenFiles.add(path);
    send({
      type: "EDIT_VIRTUAL_FILE",
      mode: kind === "directory" ? "mkdir" : "write",
      path,
      text: body,
    });
  }
  for (const metadata of array(root.customModels ?? [], 48)) {
    if (!allowArchitectures && hasExpandedArchitecture(parseModel(metadata)))
      throw new Error("Legacy project cannot contain MoE or MLA model metadata");
    send({ type: "REGISTER_MODEL", metadata });
  }
  if (
    !allowArchitectures &&
    isArchitectureModelId((root.deployment as { model?: unknown } | null)?.model)
  )
    throw new Error("Legacy project cannot reference a Phase 17 built-in model");
  if (
    root.deployment !== null &&
    !allowFrameworks &&
    isNewEngine((root.deployment as { engine?: unknown })?.engine)
  )
    throw new Error("Legacy project cannot contain a Phase 16 deployment");
  if (root.deployment !== null)
    send({
      type: "CONFIGURE_DEPLOYMENT",
      settings: object(
        root.deployment,
        [
          ...settingsKeys,
          ...(allowPrefix ? ["sharedPrefixTokens"] : []),
          ...(allowShards ? ["gpuPlacement"] : []),
        ],
        settingsKeys,
      ) as unknown as DeploymentSettings,
    });
  for (const target of disabled) send({ type: "UPDATE_DEVICE", target, patch: { enabled: false } });
  const ids = new Set(workspace.snapshot.devices.map(({ id }) => id));
  const positions = new Map<string, Position>();
  for (const item of array(root.positions, 128)) {
    const { id, x, y } = object(item, ["id", "x", "y"]);
    if (typeof id !== "string" || !ids.has(id) || positions.has(id))
      throw new Error("Invalid layout node");
    positions.set(id, position({ x, y }));
  }
  return { workspace, projectId, name, createdAt, positions };
}
