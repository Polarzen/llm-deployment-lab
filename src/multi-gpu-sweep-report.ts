import { readStrictJson } from "./config-draft.ts";
import { queryContextCapacity } from "./context-capacity.ts";
import { assertSettings, type DeploymentSettings } from "./deployment.ts";
import { type Config, type ModelProfile, parseModel } from "./domain.ts";
import { checkFault, type Fault, type FaultRun, faultLimit } from "./faults.ts";
import {
  gpuPlacementRule,
  readGpuPlacement,
  type ShardingInput,
  splitLayerCosts,
} from "./gpu-sharding.ts";
import {
  inferenceRules,
  isNewEngine,
  isSimulationEngine,
  simulationEngineVersions,
} from "./inference-frameworks.ts";
import { Lab } from "./lab.ts";
import { referenceModels, workspaceModels } from "./model-registry.ts";
import {
  compareMultiGpuPoints,
  completedPoint,
  rankMultiGpuSweep,
  rankMultiGpuWorkload,
  sampledContextBoundaries,
} from "./multi-gpu-sweep-analysis.ts";
import {
  coordinateKey,
  expandMultiGpuGrid,
  type MultiGpuSweepPlan,
  readMultiGpuSweepPlan,
  type SweepCoordinate,
  type SweepGridPoint,
} from "./multi-gpu-sweep-plan.ts";
import {
  type bindMultiGpuSweep,
  type CompletedMultiGpuPoint,
  evaluateMultiGpuWorkload,
  type MultiGpuPoint,
  type MultiGpuSweepResults,
  type WorkloadEvidence,
} from "./multi-gpu-sweep-run.ts";
import { phase3ResourceRules, virtualStorageEvidence } from "./resource-evidence.ts";
import { type ResourceProfile, toKvProfile } from "./resource-profile.ts";
import { firstSchedulingDifference } from "./scheduling-evidence.ts";
import {
  deriveSchedulingSource,
  type SchedulingFacts,
  type SchedulingPool,
} from "./scheduling-source.ts";

const limit = 1024 * 1024;
const kind = "llmlab-sweep-report";
type Fixed = ReturnType<typeof bindMultiGpuSweep>["fixed"];
type Pool = { capacity: number; reserved: number; other: number };
type FixedSource = {
  engine: DeploymentSettings["engine"];
  precision: DeploymentSettings["precision"];
  model: ModelProfile;
  baseline: SweepCoordinate;
  resourceProfile: boolean;
  fileProof: { rule: string; bytes: number | null };
  externalReservations: {
    owner: string;
    pool: string;
    kind: Fixed["allocations"][number]["kind"];
    method: Fixed["allocations"][number]["method"];
    bytes: number;
  }[];
  cards: Pool[];
  ram: Pool;
  storage: Pool | null;
  faults: Fault[];
  unrelatedFaultCount: number;
};
type Dict = Record<string, unknown>;
function exact(raw: unknown, keys: readonly string[], at: string): Dict {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error(at + ": expected object");
  const r = raw as Dict;
  for (const key of keys) if (!Object.hasOwn(r, key)) throw new Error(at + "." + key + ": missing");
  for (const key of Object.keys(r))
    if (!keys.includes(key)) throw new Error(at + "." + key + ": unknown");
  return r;
}
function integer(raw: unknown, at: string, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    Object.is(raw, -0) ||
    raw < min ||
    raw > max
  )
    throw new Error(at + ": invalid integer");
  return raw;
}
function equal(actual: unknown, expected: unknown, at: string) {
  const difference = firstSchedulingDifference(actual, expected, at);
  if (difference) {
    const safe = (value: unknown) =>
      typeof value === "number" || typeof value === "boolean" || value === null
        ? String(value)
        : "different";
    throw new Error(
      difference.path.replace(/[^A-Za-z0-9_.[\]-]/g, "?").slice(0, 200) +
        ": inconsistent evidence (record " +
        safe(difference.file) +
        "; computed " +
        safe(difference.actual) +
        ")",
    );
  }
}
function geometry(m: ModelProfile, id = m.id): ModelProfile {
  const base = {
    id,
    parameters: m.parameters,
    layers: m.layers,
    hidden: m.hidden,
    heads: m.heads,
    maxContext: m.maxContext,
    ...(m.moe
      ? {
          moe: {
            expertLayers: m.moe.expertLayers,
            routedExperts: m.moe.routedExperts,
            activeExperts: m.moe.activeExperts,
            parametersPerExpert: m.moe.parametersPerExpert,
          },
        }
      : {}),
  };
  return m.architecture === "mla"
    ? {
        ...base,
        architecture: m.architecture,
        kvLatentDim: m.kvLatentDim,
        ropeKeyDim: m.ropeKeyDim,
      }
    : { ...base, architecture: m.architecture, kvHeads: m.kvHeads, headDim: m.headDim };
}
const alias = (i: number) => "G" + i;
const requestAlias = (i: number) => "R" + (i + 1);
function redactPlan(plan: MultiGpuSweepPlan): MultiGpuSweepPlan {
  return readMultiGpuSweepPlan(
    JSON.stringify({
      ...plan,
      deviceIds: plan.deviceIds.map((_, i) => alias(i)),
      workload: plan.workload
        ? {
            ...plan.workload,
            rows: plan.workload.rows.map((r, i) => ({ ...r, id: requestAlias(i) })),
          }
        : null,
    }),
  );
}
function makeSource(fixed: Fixed, plan: MultiGpuSweepPlan): FixedSource {
  if (!fixed.sharding) throw new Error("source: no sharding");
  const aliases = new Map(plan.deviceIds.map((id, i) => [id, alias(i)]));
  aliases.set(fixed.ram.id, "RAM");
  aliases.set(fixed.settings.engineDeviceId, "ENGINE");
  aliases.set(fixed.settings.modelDeviceId, "MODEL");
  if (fixed.storage.length === 1) aliases.set(fixed.storage[0].id, "STORAGE");
  const pool = (device: { id: string; capacityBytes?: number; reservedBytes?: number }): Pool => ({
    capacity: device.capacityBytes ?? 0,
    reserved: device.reservedBytes ?? 0,
    other: fixed.allocations
      .filter((a) => a.deviceId === device.id)
      .reduce((n, a) => n + a.allocatedBytes, 0),
  });
  const relevantPools = new Set([
    ...plan.deviceIds.map((_, i) => alias(i)),
    "RAM",
    ...(fixed.storage.length === 1 ? ["STORAGE"] : []),
  ]);
  const reservations = fixed.allocations.filter((a) =>
    relevantPools.has(aliases.get(a.deviceId) ?? ""),
  );
  const owners = [...new Set(reservations.map((a) => a.ownerId))].sort();
  const externalReservations = reservations
    .map((a) => ({
      owner: "O" + (owners.indexOf(a.ownerId) + 1),
      pool: aliases.get(a.deviceId) ?? "UNMAPPED",
      kind: a.kind,
      method: a.method,
      bytes: a.allocatedBytes,
    }))
    .sort((a, b) =>
      JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0,
    );
  const faults = (fixed.faults ?? [])
    .filter((f) => aliases.has(f.target))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((f, i) => ({
      ...f,
      id: "F" + String(i + 1).padStart(2, "0"),
      target: aliases.get(f.target) ?? "UNMAPPED",
    }));
  return {
    engine: fixed.settings.engine,
    precision: fixed.settings.precision,
    model: geometry(
      fixed.model,
      workspaceModels.some((m) => m.id === fixed.model.id) ? fixed.model.id : "custom-model",
    ),
    baseline: {
      context: fixed.settings.context,
      parallel: fixed.settings.parallel,
      layers: fixed.sharding.pools.map((p) => p.layers),
    },
    resourceProfile: Boolean(fixed.resourceProfile),
    fileProof: { rule: fixed.fileEvidence.rule, bytes: fixed.fileEvidence.bytes },
    externalReservations,
    cards: fixed.sharding.pools.map((c) => ({
      capacity: c.capacityBytes,
      reserved: c.reservedBytes,
      other: c.otherBytes,
    })),
    ram: pool(fixed.ram),
    storage: fixed.storage.length === 1 ? pool(fixed.storage[0]) : null,
    faults,
    unrelatedFaultCount: (fixed.faults ?? []).length - faults.length,
  };
}
function readPool(raw: unknown, at: string): Pool {
  const r = exact(raw, ["capacity", "reserved", "other"], at);
  const out = {
    capacity: integer(r.capacity, at + ".capacity"),
    reserved: integer(r.reserved, at + ".reserved"),
    other: integer(r.other, at + ".other"),
  };
  if (BigInt(out.reserved) + BigInt(out.other) > BigInt(out.capacity))
    throw new Error(at + ": reserve and occupation exceed rating");
  return out;
}
function readSource(raw: unknown, plan: MultiGpuSweepPlan): FixedSource {
  const fields = exact(
    raw,
    [
      "engine",
      "precision",
      "model",
      "baseline",
      "resourceProfile",
      "fileProof",
      "externalReservations",
      "cards",
      "ram",
      "storage",
      "faults",
      "unrelatedFaultCount",
    ],
    "source",
  );
  if (
    !isSimulationEngine(fields.engine) ||
    (fields.precision !== "fp16" && fields.precision !== "int8") ||
    typeof fields.resourceProfile !== "boolean"
  )
    throw new Error("source: engine, precision or resource profile");
  const modelID = (fields.model as { id?: unknown } | null)?.id;
  const known = workspaceModels.find((m) => m.id === modelID);
  const model = known ? geometry(known) : parseModel(fields.model);
  if (!known && model.id !== "custom-model")
    throw new Error("source.model.id: expected sanitized alias");
  equal(fields.model, model, "source.model");
  const coordinate = exact(fields.baseline, ["context", "parallel", "layers"], "source.baseline");
  if (!Array.isArray(coordinate.layers) || coordinate.layers.length !== plan.deviceIds.length)
    throw new Error("source.baseline.layers: incorrect card count");
  const baseline = {
    context: integer(coordinate.context, "source.baseline.context", 1),
    parallel: integer(coordinate.parallel, "source.baseline.parallel", 1),
    layers: coordinate.layers.map((n, i) => integer(n, "source.baseline.layers[" + i + "]", 1)),
  };
  readGpuPlacement(
    {
      rule: gpuPlacementRule,
      shards: plan.deviceIds.map((deviceId, i) => ({ deviceId, layers: baseline.layers[i] })),
    },
    plan.gpuLayers,
  );
  if (!Array.isArray(fields.cards) || fields.cards.length !== plan.deviceIds.length)
    throw new Error("source.cards: incorrect card count");
  const cards = fields.cards.map((c, i) => readPool(c, "source.cards[" + i + "]"));
  const ram = readPool(fields.ram, "source.ram"),
    storage = fields.storage === null ? null : readPool(fields.storage, "source.storage");
  if (!Array.isArray(fields.faults) || fields.faults.length > faultLimit)
    throw new Error("source.faults: invalid count");
  const unrelatedFaultCount = integer(
    fields.unrelatedFaultCount,
    "source.unrelatedFaultCount",
    0,
    faultLimit - fields.faults.length,
  );
  const devices = [
    ...plan.deviceIds.map((id) => ({ id, kind: "gpu" as const, name: id, enabled: true })),
    { id: "RAM", kind: "ram" as const, name: "RAM", enabled: true },
    { id: "ENGINE", kind: "engine" as const, name: "ENGINE", enabled: true },
    { id: "MODEL", kind: "model" as const, name: "MODEL", enabled: true },
  ];
  const faults = fields.faults.map((raw, i) => {
    const f = raw as Fault;
    if (!f || f.id !== "F" + String(i + 1).padStart(2, "0"))
      throw new Error("source.faults[" + i + "].id");
    checkFault(f, devices);
    return f;
  });
  const file = virtualStorageEvidence(model.id, model.parameters, fields.precision);
  const fileProof = { rule: file.rule, bytes: file.bytes };
  equal(fields.fileProof, fileProof, "source.fileProof");
  if (!Array.isArray(fields.externalReservations))
    throw new Error("source.externalReservations: expected array");
  const shares = fields.externalReservations.map((raw, i) => {
    const r = exact(
      raw,
      ["owner", "pool", "kind", "method", "bytes"],
      "source.externalReservations[" + i + "]",
    );
    if (
      typeof r.owner !== "string" ||
      !/^O[1-9][0-9]*$/.test(r.owner) ||
      typeof r.pool !== "string" ||
      ![...plan.deviceIds, "RAM", ...(storage ? ["STORAGE"] : [])].includes(r.pool) ||
      ![
        "MODEL_WEIGHTS",
        "KV_CACHE",
        "ACTIVATION_BUFFER",
        "RUNTIME_OVERHEAD",
        "SYSTEM_RESERVED",
        "VIRTUAL_STORAGE",
      ].includes(typeof r.kind === "string" ? r.kind : "") ||
      (r.method !== "analytical" && r.method !== "configured")
    )
      throw new Error("source.externalReservations: invalid role or kind");
    return {
      owner: r.owner,
      pool: r.pool,
      kind: r.kind as Fixed["allocations"][number]["kind"],
      method: r.method as Fixed["allocations"][number]["method"],
      bytes: integer(r.bytes, "source.externalReservations.bytes", 1),
    };
  });
  const owners = [...new Set(shares.map((r) => r.owner))];
  if (owners.some((_, i) => !owners.includes("O" + (i + 1))))
    throw new Error("source.externalReservations: owner aliases not contiguous");
  const externalReservations = [...shares].sort((a, b) =>
    JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0,
  );
  equal(shares, externalReservations, "source.externalReservations");
  for (const [role, p] of [
    ...cards.map((p, i) => [plan.deviceIds[i], p] as const),
    ["RAM", ram] as const,
    ...(storage ? [["STORAGE", storage] as const] : []),
  ]) {
    if (
      externalReservations
        .filter((r) => r.pool === role)
        .reduce((n, r) => n + BigInt(r.bytes), 0n) !== BigInt(p.other)
    )
      throw new Error("source.externalReservations." + role + ": other occupation differs");
  }
  const result: FixedSource = {
    engine: fields.engine,
    precision: fields.precision,
    model,
    baseline,
    resourceProfile: fields.resourceProfile,
    fileProof,
    externalReservations,
    cards,
    ram,
    storage,
    faults,
    unrelatedFaultCount,
  };
  const engineRule = isNewEngine(result.engine)
    ? inferenceRules[result.engine]
    : result.resourceProfile
      ? phase3ResourceRules
      : "phase2-resource-v1";
  if (plan.resourceRule !== engineRule || (!result.resourceProfile && plan.kvLayout !== "f16-f16"))
    throw new Error("source.resourceRule: incompatible");
  const baselineSettings = parameters(result, plan, result.baseline).settings;
  assertSettings(
    baselineSettings,
    workspaceModels.some((m) => m.id === model.id) ? [] : [model],
    profile(result, plan),
  );
  if (
    plan.workload &&
    (!isNewEngine(result.engine) || result.precision !== "fp16" || plan.gpuLayers !== model.layers)
  )
    throw new Error("source.workload: requires compatible full-layer FP16");
  return result;
}
function profile(source: FixedSource, plan: MultiGpuSweepPlan): ResourceProfile | undefined {
  return source.resourceProfile
    ? {
        rule: phase3ResourceRules,
        kvLayout: plan.kvLayout,
        source: "Reference",
        location: "kvLayout",
      }
    : undefined;
}
function parameters(source: FixedSource, plan: MultiGpuSweepPlan, point: SweepCoordinate) {
  const settings: DeploymentSettings = {
    engineDeviceId: "ENGINE",
    modelDeviceId: "MODEL",
    engine: source.engine,
    model: source.model.id,
    context: point.context,
    parallel: point.parallel,
    gpuLayers: plan.gpuLayers,
    precision: source.precision,
    sharedPrefixTokens: plan.sharedPrefixTokens,
    gpuPlacement: {
      rule: gpuPlacementRule,
      shards: plan.deviceIds.map((deviceId, i) => ({ deviceId, layers: point.layers[i] })),
    },
  };
  const available = (p: Pool) => p.capacity - p.reserved - p.other;
  const config: Config = {
    hardware: {
      cpu: "CPU",
      gpu: "G0",
      vram: available(source.cards[0]),
      ram: available(source.ram),
      storage: source.storage ? available(source.storage) : null,
      os: "Virtual OS",
    },
    model: settings.model,
    context: point.context,
    parallel: point.parallel,
    gpuLayers: plan.gpuLayers,
    precision: source.precision,
    sharedPrefixTokens: plan.sharedPrefixTokens,
  };
  const sharding: ShardingInput = {
    rule: gpuPlacementRule,
    pools: source.cards.map((p, i) => ({
      deviceId: plan.deviceIds[i],
      name: plan.deviceIds[i],
      layers: point.layers[i],
      capacityBytes: p.capacity,
      reservedBytes: p.reserved,
      otherBytes: p.other,
    })),
  };
  const faultRun: FaultRun = {
    plan: source.faults,
    engineVersion: simulationEngineVersions[source.engine],
    targets: {
      engine: "ENGINE",
      model: "MODEL",
      gpu: plan.deviceIds[0],
      gpuIds: plan.deviceIds,
      ram: "RAM",
      storage: source.storage ? "STORAGE" : undefined,
    },
  };
  const fileEvidence = virtualStorageEvidence(
    source.model.id,
    source.model.parameters,
    source.precision,
  );
  const frameworkEngine = isNewEngine(source.engine) ? source.engine : undefined;
  return { settings, config, sharding, faultRun, fileEvidence, frameworkEngine };
}
function normalizedWorkload(
  w: WorkloadEvidence,
  ids: Map<string, string>,
  requests: Map<string, string>,
): WorkloadEvidence {
  if (w.status !== "evaluated")
    return {
      status: w.status,
      reason: w.status === "not-requested" ? null : w.status,
      ...(w.inputIssue ? { inputIssue: w.inputIssue } : {}),
    };
  return JSON.parse(
    JSON.stringify(w, (key, value) => {
      if (key === "deviceId") return ids.get(String(value)) ?? "unmapped";
      if (key === "id") return requests.get(String(value)) ?? "unmapped";
      return value;
    }),
  ) as WorkloadEvidence;
}
function projectPoint(point: MultiGpuPoint, plan: MultiGpuSweepPlan): MultiGpuPoint {
  if (!completedPoint(point)) return point;
  const ids = new Map(plan.deviceIds.map((id, i) => [id, alias(i)]));
  const requests = new Map((plan.workload?.rows ?? []).map((r, i) => [r.id, requestAlias(i)]));
  return {
    ...point,
    reason: point.status === "rejected" ? "invalid-settings" : null,
    cards: point.cards.map((c) => ({ ...c, deviceId: ids.get(c.deviceId) ?? "unmapped" })),
    workload: normalizedWorkload(point.workload, ids, requests),
  };
}
function recompute(
  source: FixedSource,
  plan: MultiGpuSweepPlan,
  input: SweepGridPoint,
): CompletedMultiGpuPoint {
  const { settings, config, sharding, faultRun, fileEvidence, frameworkEngine } = parameters(
    source,
    plan,
    input.coordinate,
  );
  const resourceProfile = profile(source, plan);
  try {
    assertSettings(
      settings,
      workspaceModels.some((m) => m.id === source.model.id) ? [] : [source.model],
      resourceProfile,
    );
  } catch {
    return {
      ...input,
      status: "rejected",
      scope: "not-checked",
      conclusion: "precondition-failed",
      reason: "invalid-settings",
      cards: [],
      ram: null,
      storage: null,
      weightBytes: null,
      kvBytes: null,
      events: [],
      workload: plan.workload
        ? { status: "source-blocked", reason: "source-blocked" }
        : { status: "not-requested", reason: null },
    };
  }
  const kvProfile = frameworkEngine
    ? undefined
    : toKvProfile(resourceProfile, config, source.model);
  const lab = new Lab(
    config,
    [source.model],
    fileEvidence,
    faultRun,
    kvProfile,
    frameworkEngine,
    sharding,
  );
  lab.run();
  const terminal = lab.state,
    types = lab.events.map((e) => e.type),
    cap = terminal.capacity;
  if (terminal.status !== "ready" && terminal.status !== "failed")
    throw new Error("report: invalid terminal state");
  const status = terminal.status;
  const ready = status === "ready";
  const cards = (cap?.gpuShards ?? []).map(({ name: _, faultIds: __, ...row }) => ({
    ...row,
    committed: {
      weights: ready ? row.weightBytes : 0,
      kv: ready ? row.kvBytes : 0,
      total: ready ? row.requiredBytes : 0,
    },
  }));
  const pool = (
    p: Pool | null,
    check: { requiredBytes: number; availableBytes: number } | undefined,
    expected: { weights: number | null; kv: number | null; file: number | null },
  ) => ({
    weights: { required: expected.weights, committed: ready ? (expected.weights ?? 0) : 0 },
    kv: { required: expected.kv, committed: ready ? (expected.kv ?? 0) : 0 },
    file: { required: expected.file, committed: ready ? (expected.file ?? 0) : 0 },
    capacity: p?.capacity ?? null,
    reserved: p?.reserved ?? null,
    other: p?.other ?? null,
    budget: check?.availableBytes ?? null,
    required: check?.requiredBytes ?? null,
    margin: check ? check.availableBytes - check.requiredBytes : null,
    committed: ready ? (check?.requiredBytes ?? 0) : 0,
  });
  const conclusion = types.includes("GPU_DEVICE_UNAVAILABLE")
    ? "device-unavailable"
    : types.includes("MODEL_METADATA_MISSING")
      ? "missing-evidence"
      : types.includes("ENGINE_PROFILE_CONFLICT")
        ? "engine-conflict"
        : status === "failed"
          ? cap
            ? "resource-shortfall"
            : "precondition-failed"
          : cap?.storage
            ? "modeled-pools-pass"
            : "memory-only-pass";
  const workload = evaluateMultiGpuWorkload(() => {
    if (!frameworkEngine) throw new Error("framework");
    const withID = (p: Pool, id: string): SchedulingPool => ({ ...p, id });
    const facts: SchedulingFacts = {
      settings: { ...settings, engine: frameworkEngine },
      model: source.model,
      modelRevision:
        referenceModels.find((m) => m.id === source.model.id)?.revision ??
        (workspaceModels.some((m) => m.id === source.model.id) ? "workspace-models-v1" : null),
      fileProof: { rule: fileEvidence.rule, bytes: fileEvidence.bytes },
      sharding,
      gpu: withID(source.cards[0], plan.deviceIds[0]),
      ram: withID(source.ram, "RAM"),
      storage: source.storage ? withID(source.storage, "STORAGE") : null,
      kvLayout: resourceProfile?.kvLayout ?? null,
      faults: source.faults,
    };
    return deriveSchedulingSource(facts, null);
  }, plan);
  const split =
    terminal.weightBytes != null && terminal.kvBytes != null
      ? splitLayerCosts(
          source.model.layers,
          input.coordinate.layers,
          terminal.weightBytes,
          terminal.kvBytes,
        )
      : null;
  return {
    ...input,
    status,
    scope: cap ? (cap.storage ? "modeled-pools" : "memory-only") : "not-checked",
    conclusion,
    reason: null,
    cards,
    ram: pool(source.ram, cap?.ram, {
      weights: cap?.ram ? (split?.ram.weightBytes ?? null) : null,
      kv: cap?.ram ? (split?.ram.kvBytes ?? null) : null,
      file: cap?.ram ? 0 : null,
    }),
    storage: pool(source.storage, cap?.storage, {
      weights: cap?.storage ? 0 : null,
      kv: cap?.storage ? 0 : null,
      file: cap?.storage?.requiredBytes ?? null,
    }),
    weightBytes: terminal.weightBytes,
    kvBytes: terminal.kvBytes,
    events: types,
    workload: normalizedWorkload(
      workload,
      new Map(plan.deviceIds.map((id) => [id, id])),
      new Map((plan.workload?.rows ?? []).map((r) => [r.id, r.id])),
    ),
  };
}
function contextProof(source: FixedSource, plan: MultiGpuSweepPlan, coordinate: SweepCoordinate) {
  try {
    const { config, sharding, faultRun, fileEvidence, frameworkEngine } = parameters(
      source,
      plan,
      coordinate,
    );
    const bound = queryContextCapacity({
      config,
      model: source.model,
      storageFileBytes: fileEvidence.bytes,
      sharding,
      faultRun,
      frameworkEngine,
      kvProfile: frameworkEngine
        ? undefined
        : toKvProfile(profile(source, plan), config, source.model),
    });
    return bound.status === "bounded" ? { max: bound.max, next: bound.next } : null;
  } catch {
    return null;
  }
}
function reportObject(result: MultiGpuSweepResults, source: FixedSource) {
  const stats = {
    total: result.points.length,
    completed: result.points.filter(completedPoint).length,
    ready: result.points.filter((p) => p.status === "ready").length,
    failed: result.points.filter((p) => p.status === "failed").length,
    rejected: result.points.filter((p) => p.status === "rejected").length,
    notRun: result.points.filter((p) => p.status === "not-run").length,
  };
  return {
    kind,
    version: 5,
    mode: "Simulation",
    status: result.status,
    incomplete: result.status !== "complete",
    reason: result.status === "complete" ? null : result.status,
    plan: result.plan,
    source,
    extraBaseline: result.extraBaseline,
    baseline: result.baseline,
    stats,
    points: result.points,
    sourceDelta: result.points.map((point) => {
      if (!result.baseline || !completedPoint(point)) return null;
      const diff = compareMultiGpuPoints(result.baseline, point);
      return {
        coordinate: point.coordinate,
        input: diff.input,
        firstStage: diff.evidence?.firstStage ?? null,
        cards: diff.evidence?.cards.map((c) => ({ deviceId: c.deviceId, ...c.difference })) ?? [],
        ram: diff.evidence?.ram.difference ?? null,
        storage: diff.evidence?.storage.difference ?? null,
      };
    }),
    deploymentRanks: rankMultiGpuSweep(result),
    queueRanks: {
      left: rankMultiGpuWorkload(result, "left"),
      right: rankMultiGpuWorkload(result, "right"),
    },
    contextBounds: sampledContextBoundaries(result, (c) => contextProof(source, result.plan, c)),
  };
}
export type MultiGpuReport = ReturnType<typeof reportObject>;
export function readMultiGpuReport(text: string): MultiGpuReport {
  if (new TextEncoder().encode(text).length > limit) throw new Error("report exceeds 1 MiB");
  for (const [token] of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g)) {
    if (token[0] !== '"' && (/[.Ee]/.test(token) || token === "-0"))
      throw new Error("report: decimal, exponent or negative-zero literal");
  }
  const root = exact(
    readStrictJson(text, limit, 20),
    [
      "kind",
      "version",
      "mode",
      "status",
      "incomplete",
      "reason",
      "plan",
      "source",
      "extraBaseline",
      "baseline",
      "stats",
      "points",
      "deploymentRanks",
      "queueRanks",
      "contextBounds",
      "sourceDelta",
    ],
    "report",
  );
  if (
    root.kind !== kind ||
    root.version !== 5 ||
    root.mode !== "Simulation" ||
    typeof root.status !== "string" ||
    !["complete", "cancelled", "invalidated", "interrupted"].includes(root.status)
  )
    throw new Error("report: unsupported contract");
  const status = root.status as MultiGpuSweepResults["status"];
  const plan = readMultiGpuSweepPlan(JSON.stringify(root.plan));
  if (
    plan.deviceIds.some((id, i) => id !== alias(i)) ||
    plan.workload?.rows.some((r, i) => r.id !== requestAlias(i))
  )
    throw new Error("plan: report requires sanitized aliases");
  const source = readSource(root.source, plan);
  const ordered = expandMultiGpuGrid(plan);
  if (!Array.isArray(root.points) || root.points.length !== ordered.length)
    throw new Error("points: coordinate count differs");
  let pending = false;
  const points = ordered.map((point, i): MultiGpuPoint => {
    const found = root.points as unknown[];
    const row = found[i] as { status?: unknown } | null;
    if (row?.status === "not-run") {
      pending = true;
      const expected = { ...point, status: "not-run" as const };
      equal(row, expected, "points[" + i + "]");
      return expected;
    }
    if (pending) throw new Error("points[" + i + "]: completed after not-run");
    const expected = recompute(source, plan, point);
    equal(row, expected, "points[" + i + "]");
    return expected;
  });
  const baselineKey = coordinateKey(source.baseline);
  const index = ordered.findIndex((p) => coordinateKey(p.coordinate) === baselineKey);
  const extraBaseline = index < 0;
  const candidate = index >= 0 ? points[index] : undefined;
  const baseline = extraBaseline
    ? root.baseline === null
      ? null
      : recompute(source, plan, { coordinate: source.baseline, inputIndices: null })
    : candidate && completedPoint(candidate)
      ? candidate
      : null;
  if (extraBaseline && pending && baseline) throw new Error("baseline: cannot execute before grid");
  equal(root.baseline, baseline, "baseline");
  if (status === "complete" && (pending || !baseline))
    throw new Error("report: forged complete batch");
  const actual = reportObject(
    {
      plan,
      status,
      reason: status === "complete" ? null : status,
      points,
      baseline,
      extraBaseline,
    },
    source,
  );
  equal(root, actual, "report");
  return actual;
}
export function multiGpuReportJson(result: MultiGpuSweepResults, fixed: Fixed) {
  const plan = redactPlan(result.plan);
  const source = makeSource(fixed, result.plan);
  const points = result.points.map((p) => projectPoint(p, result.plan));
  const baseline = result.baseline
    ? (projectPoint(result.baseline, result.plan) as CompletedMultiGpuPoint)
    : null;
  const report = reportObject({ ...result, plan, points, baseline }, source);
  const text = JSON.stringify(report) + "\n";
  readMultiGpuReport(text);
  return text;
}
export function multiGpuReportMarkdown(report: MultiGpuReport) {
  const out = [
    "# 多 GPU 批量实验报告 v5",
    "",
    "Simulation · 分析估算，非真实性能测量。",
    "",
    "批次：" +
      report.status +
      " · 点数 " +
      report.stats.total +
      " · 通过 " +
      report.stats.ready +
      " · 失败 " +
      report.stats.failed +
      " · 拒绝 " +
      report.stats.rejected +
      " · 未运行 " +
      report.stats.notRun,
    "",
    "| C | P | 层分配 | 状态 | GPU / 预算 / 需求 / 余量 / 实际新增 |",
    "|---:|---:|---|---|---|",
  ];
  for (const p of report.points)
    out.push(
      "| " +
        p.coordinate.context +
        " | " +
        p.coordinate.parallel +
        " | " +
        p.coordinate.layers.join(" / ") +
        " | " +
        p.status +
        " | " +
        (completedPoint(p)
          ? p.cards
              .map(
                (c) =>
                  c.deviceId +
                  ": " +
                  [c.availableBytes, c.requiredBytes, c.marginBytes, c.committed.total]
                    .map((v) => v ?? "Unknown")
                    .join(" / "),
              )
              .join("; ")
          : "未运行") +
        " |",
    );
  out.push(
    "",
    "完整脱敏证据、排名、边界、负载与基线：",
    "",
    "~~~json",
    JSON.stringify(report, null, 0),
    "~~~",
    "",
  );
  const text = out.join("\n");
  if (new TextEncoder().encode(text).length > limit)
    throw new Error("report Markdown exceeds 1 MiB");
  return text;
}
