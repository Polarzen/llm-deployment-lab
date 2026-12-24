import { assertSettings, type DeploymentSettings, workspaceContextCapacity } from "./deployment.ts";
import { resolveDeployment } from "./deployment-binding.ts";
import { expertParameters, type ModelProfile, type TraditionalModel } from "./domain.ts";
import { type Experiment, needsExperimentV8 } from "./experiment.ts";
import { simulationEngineVersions } from "./inference-frameworks.ts";
import type { SimulationEvent } from "./lab.ts";
import { referenceModels, workspaceModels } from "./model-registry.ts";
import type { PoolCheck } from "./resource-check.ts";
import type { prefixEvidence } from "./shared-prefix.ts";
import {
  planRules,
  projectWriteSchema,
  readSweepPlan,
  type SweepPlan,
  sourceProjectSchema,
} from "./sweep-plan.ts";
import type { Device, Workspace, WorkspaceSnapshot } from "./workspace.ts";

const pools = ["gpu", "ram", "storage"] as const;
type Pool = (typeof pools)[number];
type PointInput = { value: number; inputIndex: number | null };
const action = { id: "experiment-point", source: "INTERNAL" } as const;

function getSettings(state: WorkspaceSnapshot): DeploymentSettings {
  if (!state.deployment) throw new Error("Configure the deployment before binding a plan");
  const { status: _status, events: _events, ...settings } = state.deployment;
  return settings;
}
function selectedPools(state: WorkspaceSnapshot) {
  const host = state.devices.find((d) => d.kind === "host" && d.enabled);
  return Object.fromEntries(
    pools.map((pool) => [
      pool,
      state.devices.find(
        (d) =>
          d.kind === pool &&
          d.enabled &&
          state.connections.some(
            (edge) => edge.from === host?.id && edge.to === d.id && edge.kind === "CONTAINS",
          ),
      ),
    ]),
  ) as Record<Pool, Device | undefined>;
}
function modelData(state: WorkspaceSnapshot, settings: DeploymentSettings) {
  const built = workspaceModels.find((m) => m.id === settings.model);
  const model = built ?? state.customModels.find((m) => m.id === settings.model);
  if (!model) return null;
  const known = referenceModels.find((m) => m.id === settings.model);
  const { architecture, parameters, layers, hidden, heads, maxContext } = model;
  type Geometry =
    | Omit<TraditionalModel, "id">
    | Omit<Extract<ModelProfile, { architecture: "mla" }>, "id">;
  const common = {
    parameters,
    layers,
    hidden,
    heads,
    maxContext,
    ...(model.moe ? { moe: model.moe } : {}),
  };
  const geometry: Geometry =
    architecture === "mla"
      ? { architecture, ...common, kvLatentDim: model.kvLatentDim, ropeKeyDim: model.ropeKeyDim }
      : { architecture, ...common, kvHeads: model.kvHeads, headDim: model.headDim };
  return {
    id: built?.id ?? "custom-model",
    category: "Exact Metadata",
    source: known ? "pinned-catalog" : built ? "synthetic-catalog" : "custom-metadata",
    referenceRevision: known?.revision ?? null,
    geometry,
  };
}

function summarize(state: WorkspaceSnapshot, settings: DeploymentSettings, prefixFormat: boolean) {
  const ordinal = new Map<string, string>();
  const counts = new Map<string, number>();
  const devices = state.devices.map((device) => {
    const index = (counts.get(device.kind) ?? 0) + 1;
    counts.set(device.kind, index);
    const alias = `${device.kind}-${index}`;
    ordinal.set(device.id, alias);
    return {
      alias,
      kind: device.kind,
      enabled: device.enabled,
      capacityBytes: device.capacityBytes ?? null,
      reservedBytes: device.reservedBytes ?? 0,
    };
  });
  const rename = (id: string) => ordinal.get(id) ?? "unmapped";
  return {
    settings: {
      engine: settings.engine,
      engineVersion: simulationEngineVersions[settings.engine],
      engineDevice: rename(settings.engineDeviceId),
      modelDevice: rename(settings.modelDeviceId),
      context: settings.context,
      parallel: settings.parallel,
      ...(prefixFormat ? { sharedPrefixTokens: settings.sharedPrefixTokens ?? 0 } : {}),
      gpuLayers: settings.gpuLayers,
      precision: settings.precision,
    },
    ...planRules(state),
    model: modelData(state, settings),
    devices,
    topology: state.connections.map(({ from, to, kind }) => ({
      from: rename(from),
      to: rename(to),
      kind,
    })),
    environments: state.environments.map(({ deviceId, platform, software }) => ({
      device: rename(deviceId),
      platform,
      engineInstalled: software.some(({ id }) => id === settings.engine),
    })),
    externalReservations: state.allocations.map(
      ({ ownerId, deviceId, kind, allocatedBytes, method }) => ({
        owner: rename(ownerId),
        pool: rename(deviceId),
        kind,
        bytes: allocatedBytes,
        method,
      }),
    ),
    faults: (state.faults ?? []).map((fault) => ({
      target: rename(fault.target),
      enabled: fault.enabled,
      kind: fault.kind,
      bytes: "bytes" in fault ? fault.bytes : null,
      missingField: "field" in fault ? fault.field : null,
      conflictingVersion: "version" in fault ? fault.version : null,
    })),
    modelSourceKind:
      state.configOrigin?.fields.find((field) => field.field === "model")?.kind ?? "unknown",
  };
}

type Summary = ReturnType<typeof summarize>;
type Scope = "modeled-pools" | "memory-only" | "not-checked";
type Conclusion =
  | "modeled-pools-pass"
  | "memory-only-pass"
  | "resource-shortfall"
  | "missing-evidence"
  | "device-unavailable"
  | "engine-conflict"
  | "precondition-failed";
type PoolObservation = {
  capacityBytes: number | null;
  reservedBytes: number | null;
  otherBytes: number | null;
  effectivePressureBytes: number | null;
  budgetBytes: number | null;
  requiredBytes: number | null;
  committedBytes: number;
  differenceBytes: number | null;
  unknown: string | null;
};
type EvidenceEvent = {
  stage: SimulationEvent["type"];
  category: SimulationEvent["diagnostic"]["category"];
  target: string;
  basis: string;
};
export type SweepPoint = PointInput & {
  status: "ready" | "failed" | "rejected";
  scope: Scope;
  conclusion: Conclusion;
  diagnosis: string[];
  weightsBytes: number | null;
  kBytes: number | null;
  vBytes: number | null;
  kvBytes: number | null;
  fileBytes: number | null;
  modelEvidence?: {
    experts: ReturnType<typeof expertParameters>;
    cache: {
      slots: number;
      paddingSlots: number;
      bytesPerSlot: number;
      latentBytesPerSlot: number | null;
      ropeKeyBytesPerSlot: number | null;
      latentBytes: number | null;
      ropeKeyBytes: number | null;
      prefix?: ReturnType<typeof prefixEvidence> | null;
    } | null;
  };
  resources: Record<Pool, PoolObservation>;
  events: EvidenceEvent[];
};

export function canApplySweepPoint(point: SweepPoint) {
  return (
    point.conclusion === "modeled-pools-pass" ||
    point.conclusion === "memory-only-pass" ||
    point.conclusion === "resource-shortfall"
  );
}
const basis: Record<SimulationEvent["type"], string> = {
  CONFIG_VALIDATED: "Validated against model and engine constraints",
  MODEL_METADATA_RESOLVED: "Bound geometry and catalog evidence",
  WEIGHTS_MEMORY_ESTIMATED: "Uniform selected weight precision",
  KV_CACHE_ESTIMATED: "Versioned full-window KV rule",
  RESOURCE_CHECK_COMPLETED: "Exact integer pool budget versus analytical demand",
  SIMULATED_SERVICE_READY: "Passed the modeled checks; ledger committed by Workspace",
  GPU_MEMORY_EXCEEDED: "GPU demand exceeded its budget",
  SYSTEM_MEMORY_EXCEEDED: "RAM demand exceeded its budget",
  STORAGE_CAPACITY_EXCEEDED: "Known virtual file exceeded the storage budget",
  FAULT_APPLIED: "Targeted virtual fault; see baseline fault inputs",
  GPU_DEVICE_UNAVAILABLE: "GPU unavailable for requested offload; remove its virtual fault",
  MODEL_METADATA_MISSING: "Missing required geometry; disable the corresponding masking fault",
  ENGINE_PROFILE_CONFLICT: "Installed rule and simulated override conflict; remove the override",
};
export const deviceEvidenceStages = new Set<string>([
  "FAULT_APPLIED",
  "ENGINE_PROFILE_CONFLICT",
  "MODEL_METADATA_MISSING",
  "GPU_DEVICE_UNAVAILABLE",
]);

function scopedEvents(events: SimulationEvent[], before: WorkspaceSnapshot): EvidenceEvent[] {
  const counts = new Map<string, number>();
  const ids = new Map(
    before.devices.map(({ id, kind }) => {
      const n = (counts.get(kind) ?? 0) + 1;
      counts.set(kind, n);
      return [id, `${kind}-${n}`];
    }),
  );
  return events.map(({ type, target, diagnostic }) => ({
    stage: type,
    target: deviceEvidenceStages.has(type)
      ? (ids.get(target) ?? "virtual-deployment")
      : "virtual-deployment",
    category: diagnostic.category,
    basis: basis[type],
  }));
}
function observation(
  pool: Pool,
  device: Device | undefined,
  before: WorkspaceSnapshot,
  after: WorkspaceSnapshot,
  check: PoolCheck | undefined,
  owner: string,
  unavailable: boolean,
  file: number | null,
): PoolObservation {
  const other = device
    ? before.allocations
        .filter((a) => a.deviceId === device.id)
        .reduce((sum, a) => sum + a.allocatedBytes, 0)
    : null;
  const capacity = device?.capacityBytes ?? null;
  const reserved = device ? (device.reservedBytes ?? 0) : null;
  const nominal =
    capacity !== null && other !== null && reserved !== null ? capacity - other - reserved : null;
  const committed = device
    ? after.allocations
        .filter((a) => a.deviceId === device.id && a.ownerId === owner)
        .reduce((sum, a) => sum + a.allocatedBytes, 0)
    : 0;
  return {
    capacityBytes: capacity,
    reservedBytes: reserved,
    otherBytes: other,
    effectivePressureBytes:
      check && nominal !== null && !(pool === "gpu" && unavailable)
        ? nominal - check.availableBytes
        : null,
    budgetBytes: check?.availableBytes ?? null,
    requiredBytes: check?.requiredBytes ?? null,
    committedBytes: committed,
    differenceBytes: check ? check.availableBytes - check.requiredBytes : null,
    unknown: check
      ? null
      : pool === "storage"
        ? !device
          ? "No enabled attached storage"
          : file === null
            ? "No verified virtual file size"
            : "Storage check not reached"
        : "Resource check not reached",
  };
}

function execute(
  source: Workspace,
  settings: DeploymentSettings,
  plan: SweepPlan,
  input: PointInput,
): SweepPoint {
  const ws = source.forkIdle();
  const configured = ws.dispatch({
    ...action,
    type: "CONFIGURE_DEPLOYMENT",
    settings: { ...settings, [plan.axis]: input.value },
  });
  if (!configured.ok) {
    if (plan.version !== 4)
      throw new Error("Isolated configuration rejected after successful preflight");
    const before = ws.snapshot;
    const attached = selectedPools(before);
    const resources = Object.fromEntries(
      pools.map((pool) => [
        pool,
        observation(
          pool,
          attached[pool],
          before,
          before,
          undefined,
          settings.engineDeviceId,
          false,
          null,
        ),
      ]),
    ) as Record<Pool, PoolObservation>;
    return {
      ...input,
      status: "rejected",
      scope: "not-checked",
      conclusion: "precondition-failed",
      diagnosis: ["INVALID_SETTINGS"],
      weightsBytes: null,
      kBytes: null,
      vBytes: null,
      kvBytes: null,
      fileBytes: null,
      resources,
      events: [],
      modelEvidence: { experts: null, cache: null },
    };
  }
  const before = ws.snapshot;
  const binding = resolveDeployment(before);
  const result = ws.dispatch({ ...action, type: "RUN_SIMULATION" });
  const after = ws.snapshot;
  const events = after.deployment?.events ?? [];
  const diagnostic = events
    .map(({ type }) => type)
    .filter(
      (type) =>
        type.endsWith("_EXCEEDED") ||
        type === "GPU_DEVICE_UNAVAILABLE" ||
        type === "MODEL_METADATA_MISSING" ||
        type === "ENGINE_PROFILE_CONFLICT",
    );
  const terminal = events.at(-1)?.after;
  if (
    !result.ok &&
    (result.code !== "INVALID" || binding.ok || result.message !== binding.issue.message)
  )
    throw new Error(`Workspace rejected an isolated run (${result.code}); no partial commit`);
  const cap = terminal?.capacity;
  const fileInputs = events.find((row) => row.type === "RESOURCE_CHECK_COMPLETED")?.diagnostic
    .inputs as { fileEvidence?: { bytes: number | null } } | undefined;
  const fileBytes = fileInputs?.fileEvidence?.bytes ?? null;
  const kv = events.find((row) => row.type === "KV_CACHE_ESTIMATED");
  const kvInputs = kv?.diagnostic.inputs as
    | {
        kBytes?: number;
        vBytes?: number;
        slots?: number;
        paddingSlots?: number;
        bytesPerTokenPerSequence?: number;
        latentBytesPerSlot?: number;
        ropeKeyBytesPerSlot?: number;
        latentBytes?: number;
        ropeKeyBytes?: number;
        prefix?: ReturnType<typeof prefixEvidence>;
      }
    | undefined;
  const metadata = [...workspaceModels, ...before.customModels].find(
    (m) => m.id === settings.model,
  );
  const latent = metadata?.architecture === "mla";
  const kvBytes = terminal?.kvBytes ?? null;
  const attached = selectedPools(before);
  const unavailable = diagnostic.includes("GPU_DEVICE_UNAVAILABLE");
  const resources = Object.fromEntries(
    pools.map((pool) => [
      pool,
      observation(
        pool,
        attached[pool],
        before,
        after,
        cap?.[pool],
        settings.engineDeviceId,
        unavailable,
        fileBytes,
      ),
    ]),
  ) as Record<Pool, PoolObservation>;
  const status = !result.ok ? "rejected" : after.deployment?.status;
  if (status !== "ready" && status !== "failed" && status !== "rejected")
    throw new Error("Isolated run did not reach a terminal state");
  if (
    pools.some(
      (pool) =>
        resources[pool].committedBytes !==
        (status === "ready" ? (resources[pool].requiredBytes ?? 0) : 0),
    )
  )
    throw new Error("Isolated terminal state does not match the actual ledger");
  const conclusion: Conclusion = !result.ok
    ? "precondition-failed"
    : unavailable
      ? "device-unavailable"
      : diagnostic.includes("ENGINE_PROFILE_CONFLICT")
        ? "engine-conflict"
        : diagnostic.includes("MODEL_METADATA_MISSING")
          ? "missing-evidence"
          : status === "failed"
            ? "resource-shortfall"
            : cap?.storage
              ? "modeled-pools-pass"
              : "memory-only-pass";
  return {
    ...input,
    status,
    scope: cap ? (cap.storage ? "modeled-pools" : "memory-only") : "not-checked",
    conclusion,
    diagnosis:
      !result.ok && !binding.ok
        ? ["INVALID_TOPOLOGY", result.message, binding.issue.hint]
        : diagnostic,
    weightsBytes: terminal?.weightBytes ?? null,
    kBytes: latent ? null : (kvInputs?.kBytes ?? (kvBytes === null ? null : kvBytes / 2)),
    vBytes: latent ? null : (kvInputs?.vBytes ?? (kvBytes === null ? null : kvBytes / 2)),
    kvBytes,
    fileBytes,
    ...(plan.version >= 3
      ? {
          modelEvidence: {
            experts: metadata && terminal?.weightBytes != null ? expertParameters(metadata) : null,
            cache:
              kvInputs?.slots !== undefined &&
              kvInputs.paddingSlots !== undefined &&
              kvInputs.bytesPerTokenPerSequence !== undefined
                ? {
                    slots: kvInputs.slots,
                    paddingSlots: kvInputs.paddingSlots,
                    bytesPerSlot: kvInputs.bytesPerTokenPerSequence,
                    latentBytesPerSlot: kvInputs.latentBytesPerSlot ?? null,
                    ropeKeyBytesPerSlot: kvInputs.ropeKeyBytesPerSlot ?? null,
                    latentBytes: kvInputs.latentBytes ?? null,
                    ropeKeyBytes: kvInputs.ropeKeyBytes ?? null,
                    ...(plan.version === 4 ? { prefix: kvInputs.prefix ?? null } : {}),
                  }
                : null,
          },
        }
      : {}),
    resources,
    events: scopedEvents(events, before),
  };
}

export type SweepResults = {
  status: "complete" | "cancelled" | "invalidated" | "interrupted";
  reason: string | null;
  plan: SweepPlan;
  baseline: Summary;
  baselinePoint: SweepPoint | null;
  extraBaseline: boolean;
  points: (SweepPoint | (PointInput & { status: "not-run" }))[];
  sampledMaximum: number | null;
  provenContextMaximum: number | null;
};

type Progress = { completed: number; total: number; current: number | null };
type Controls = {
  signal?: AbortSignal;
  current?: () => boolean;
  progress?: (info: Progress) => void;
  yieldPoint?: () => Promise<void>;
};
type Ticket = {
  oldValue: number;
  newValue: number;
  point: SweepPoint;
  baseline: SweepPoint | null;
};

export function bindSweep(project: Experiment, text: string, session: number) {
  if (
    project.fileSchema === 8 ||
    (project.fileSchema === 10 && project.priorSchemaVersion === 8) ||
    (project.fileSchema === 12 &&
      (project.prePipelineSchemaVersion === 8 ||
        (project.prePipelineSchemaVersion === 10 && project.priorSchemaVersion === 8) ||
        (project.prePipelineSchemaVersion === 11 &&
          (project.preClusterSchemaVersion === 8 ||
            (project.preClusterSchemaVersion === 10 && project.priorSchemaVersion === 8))))) ||
    (project.fileSchema === 11 &&
      (project.preClusterSchemaVersion === 8 ||
        (project.preClusterSchemaVersion === 10 && project.priorSchemaVersion === 8))) ||
    needsExperimentV8(project)
  )
    throw new Error("批量实验不适用：请另存兼容的单卡工程");
  const plan = readSweepPlan(text);
  const scene = plan.scene === "A" ? project.a : project.b;
  if (!scene) throw new Error(`scene: expected ${plan.scene}; scene is absent`);
  const schema = sourceProjectSchema(project);
  const writable = projectWriteSchema(project);
  if (project.sourceSchema !== undefined && writable >= 3 && writable > schema)
    throw new Error(
      `Save As: opened project v${schema} requires v${writable} before binding this batch`,
    );
  if (plan.projectSchema !== schema)
    throw new Error(`projectSchema: expected ${schema}; received ${plan.projectSchema}`);
  const source = scene.workspace;
  const state = source.snapshot;
  const rule = planRules(state);
  if (plan.resourceRule !== rule.resourceRule || plan.kvLayout !== rule.kvLayout)
    throw new Error(
      "resourceRule / kvLayout: expected " +
        rule.resourceRule +
        " / " +
        rule.kvLayout +
        "; received " +
        plan.resourceRule +
        " / " +
        plan.kvLayout,
    );
  const settings = getSettings(state);
  if (plan.version === 4 && plan.sharedPrefixTokens !== (settings.sharedPrefixTokens ?? 0))
    throw new Error("sharedPrefixTokens: plan must match the fixed scene setting");
  for (const [index, value] of (plan.version === 4 ? [] : plan.values).entries()) {
    try {
      assertSettings(
        { ...settings, [plan.axis]: value },
        state.customModels,
        state.resourceProfile,
      );
    } catch (error) {
      throw new Error(
        `values[${index}]: ${error instanceof Error ? error.message : "invalid setting"}`,
      );
    }
  }
  const base = source.forkIdle();
  const summary = summarize(state, settings, plan.version === 4);
  const ordered = plan.values
    .map((value, inputIndex) => ({ value, inputIndex }))
    .sort((a, b) => a.value - b.value);
  const baselineValue = settings[plan.axis];
  const extraBaseline = !plan.values.includes(baselineValue);
  let running = false;
  let accepted: SweepResults | undefined;
  let ticket: Ticket | undefined;
  const isCurrent = (next: Experiment, epoch: number) => {
    const target = plan.scene === "A" ? next.a : next.b;
    return (
      epoch === session &&
      next.projectId === project.projectId &&
      target?.workspace === source &&
      next.active === project.active &&
      sourceProjectSchema(next) === schema &&
      source.snapshot.revision === state.revision
    );
  };
  const mayApply = (next: Experiment, epoch: number) => {
    if (!isCurrent(next, epoch)) return "Batch is stale; bind and run again";
    if (source.inputsFrozen) return "Frozen A is read-only";
    if (source.snapshot.deployment?.status !== "idle") return "Stop or reset the deployment first";
    return null;
  };
  async function run(controls: Controls = {}): Promise<SweepResults> {
    if (running) throw new Error("A batch is already running");
    running = true;
    accepted = undefined;
    ticket = undefined;
    const points: SweepResults["points"] = ordered.map((point) => ({
      ...point,
      status: "not-run",
    }));
    let status: SweepResults["status"] = "complete";
    let reason: string | null = null;
    let baselinePoint: SweepPoint | null = null;
    const yieldPoint =
      controls.yieldPoint ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
    const check = () => {
      if (controls.current && !controls.current()) {
        status = "invalidated";
        reason = "Input or project changed";
        return false;
      }
      if (controls.signal?.aborted) {
        status = "cancelled";
        reason = "Cancelled at a point boundary";
        return false;
      }
      return true;
    };
    try {
      for (const [index, point] of ordered.entries()) {
        if (!check()) break;
        controls.progress?.({ total: ordered.length, completed: index, current: point.value });
        await yieldPoint();
        if (!check()) break;
        const result = execute(base, settings, plan, point);
        points[index] = result;
        if (point.value === baselineValue) baselinePoint = result;
        controls.progress?.({ total: ordered.length, completed: index + 1, current: null });
      }
      if (status === "complete" && extraBaseline && check()) {
        await yieldPoint();
        if (check())
          baselinePoint = execute(base, settings, plan, { value: baselineValue, inputIndex: null });
      }
    } catch {
      status = "interrupted";
      reason = "Internal simulation or ledger invariant failed; completed points retained";
    } finally {
      running = false;
    }
    const completed = points.filter((point): point is SweepPoint => point.status !== "not-run");
    const fitting = completed.filter(({ status: pointStatus }) => pointStatus === "ready");
    const sampledMaximum =
      status === "complete" && fitting.length
        ? Math.max(...fitting.map(({ value }) => value))
        : null;
    let provenContextMaximum: number | null = null;
    if (status === "complete" && plan.axis === "context") {
      try {
        const inverse = workspaceContextCapacity(base.snapshot);
        if (
          inverse.status === "bounded" &&
          fitting.some(({ value }) => value === inverse.max.context) &&
          (inverse.next === null ||
            completed.some(
              (point) =>
                point.value === inverse.next?.context && point.conclusion === "resource-shortfall",
            ))
        )
          provenContextMaximum = inverse.max.context;
      } catch {
        /* Topology and proof may be unavailable. The sampled results are still valid. */
      }
    }
    const result: SweepResults = {
      status,
      reason,
      plan: structuredClone(plan),
      baseline: structuredClone(summary),
      baselinePoint,
      extraBaseline,
      points,
      sampledMaximum,
      provenContextMaximum,
    };
    if (status === "complete") accepted = structuredClone(result);
    return result;
  }
  return {
    plan: structuredClone(plan),
    baseline: structuredClone(summary),
    ordered: structuredClone(ordered),
    extraBaseline,
    isCurrent,
    mayApply,
    run,
    discardPreview() {
      ticket = undefined;
    },
    preview(next: Experiment, epoch: number, value: number): Ticket {
      ticket = undefined;
      const error = mayApply(next, epoch);
      if (error) throw new Error(error);
      const point = accepted?.points.find(
        (p): p is SweepPoint =>
          p.value === value && p.status !== "not-run" && canApplySweepPoint(p),
      );
      if (!point) throw new Error("Select a completed and valid point from the full batch");
      ticket = {
        oldValue: baselineValue,
        newValue: value,
        point,
        baseline: accepted?.baselinePoint ?? null,
      };
      return structuredClone(ticket);
    },
    apply(next: Experiment, epoch: number) {
      const chosen = ticket;
      ticket = undefined;
      const error = mayApply(next, epoch);
      if (error || !chosen) throw new Error(error ?? "Preview this point before confirmation");
      const live = source.snapshot;
      const newSettings = { ...getSettings(live), [plan.axis]: chosen.newValue };
      assertSettings(newSettings, live.customModels, live.resourceProfile);
      const result = source.dispatch({
        type: "CONFIGURE_DEPLOYMENT",
        id: "apply-sweep-point",
        source: "GUI",
        expectedRevision: state.revision,
        settings: newSettings,
        raw: { [plan.axis]: chosen.newValue },
      });
      if (!result.ok) throw new Error(result.message);
      accepted = undefined;
    },
  };
}
