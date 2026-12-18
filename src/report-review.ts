import { expertParameters, hasExpandedArchitecture, parseModel } from "./domain.ts";
import { faultKinds } from "./faults.ts";
import {
  frameworkKv,
  inferenceRules,
  isNewEngine,
  isSimulationEngine,
  simulationEngineVersions,
} from "./inference-frameworks.ts";
import { estimateKv } from "./kv-layout.ts";
import { isArchitectureModelId, referenceModels, workspaceModels } from "./model-registry.ts";
import { readSweepReport, reportLimit } from "./sweep-report.ts";
import { deviceEvidenceStages, type SweepPoint } from "./sweep-run.ts";

export type ReadableReport = ReturnType<typeof readSweepReport>;
type ReviewErrorKind = "structure" | "contradiction" | "unsupported";

export class ReportReviewError extends Error {
  readonly kind: ReviewErrorKind;
  readonly field: string;
  constructor(kind: ReviewErrorKind, field: string, message: string) {
    super(message);
    this.kind = kind;
    this.field = field;
  }
}

const fail = (field: string, message: string, kind: ReviewErrorKind = "contradiction"): never => {
  throw new ReportReviewError(kind, field, message);
};
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, member]) => [key, canonical(member)]),
    );
  return value;
}
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const pools = ["gpu", "ram", "storage"] as const;
const conclusions = [
  "modeled-pools-pass",
  "memory-only-pass",
  "resource-shortfall",
  "missing-evidence",
  "device-unavailable",
  "engine-conflict",
  "precondition-failed",
] as const;
const bytesFields = ["weightsBytes", "kBytes", "vBytes", "kvBytes", "fileBytes"] as const;
const poolFields = [
  "capacityBytes",
  "reservedBytes",
  "otherBytes",
  "effectivePressureBytes",
  "budgetBytes",
  "requiredBytes",
  "committedBytes",
  "differenceBytes",
] as const;
const known = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

function numberField(value: unknown, field: string, nullable = true, signed = false) {
  if (nullable && value === null) return;
  if (!known(value) || (!signed && value < 0))
    fail(field, "Expected safe integer bytes", "structure");
}

function verifyPoint(p: SweepPoint, label: string) {
  if (!conclusions.includes(p.conclusion))
    fail(`${label}.conclusion`, "Unsupported conclusion", "unsupported");
  if (!["modeled-pools", "memory-only", "not-checked"].includes(p.scope))
    fail(`${label}.scope`, "Unsupported evidence scope", "unsupported");
  if (
    !Array.isArray(p.diagnosis) ||
    p.diagnosis.length > 32 ||
    p.diagnosis.some((s) => typeof s !== "string" || s.length > 256)
  )
    fail(`${label}.diagnosis`, "Invalid diagnosis", "structure");
  for (const key of bytesFields) numberField(p[key], `${label}.${key}`);
  if (
    known(p.kBytes) &&
    known(p.vBytes) &&
    known(p.kvBytes) &&
    BigInt(p.kBytes) + BigInt(p.vBytes) !== BigInt(p.kvBytes)
  )
    fail(`${label}.kvBytes`, "K + V does not equal KV");
  const ready = p.conclusion === "modeled-pools-pass" || p.conclusion === "memory-only-pass";
  if (
    ready !== (p.status === "ready") ||
    (p.conclusion === "precondition-failed") !== (p.status === "rejected")
  )
    fail(`${label}.status`, "Terminal state does not match conclusion");
  let shortfall = false;
  for (const k of pools) {
    const q = p.resources[k];
    const field = `${label}.resources.${k}`;
    for (const attr of poolFields)
      numberField(
        q[attr],
        `${field}.${attr}`,
        attr !== "committedBytes",
        attr === "differenceBytes",
      );
    if (q.unknown !== null && (typeof q.unknown !== "string" || q.unknown.length > 256))
      fail(`${field}.unknown`, "Invalid missing-evidence reason", "structure");
    if (known(q.budgetBytes) && known(q.requiredBytes)) {
      if (
        !known(q.differenceBytes) ||
        BigInt(q.budgetBytes) - BigInt(q.requiredBytes) !== BigInt(q.differenceBytes)
      )
        fail(`${field}.differenceBytes`, "Budget minus requirement does not match");
      if (q.differenceBytes !== null && q.differenceBytes < 0) shortfall = true;
    } else if (q.differenceBytes !== null)
      fail(`${field}.differenceBytes`, "Difference lacks known operands");
    if (
      known(q.capacityBytes) &&
      known(q.reservedBytes) &&
      known(q.otherBytes) &&
      known(q.effectivePressureBytes) &&
      known(q.budgetBytes) &&
      BigInt(q.capacityBytes) -
        BigInt(q.reservedBytes) -
        BigInt(q.otherBytes) -
        BigInt(q.effectivePressureBytes) !==
        BigInt(q.budgetBytes)
    )
      fail(
        `${field}.budgetBytes`,
        "Capacity minus reservations, occupancy and pressure does not match",
      );
    if (q.committedBytes !== (ready ? (q.requiredBytes ?? 0) : 0))
      fail(`${field}.committedBytes`, "Commit does not match terminal allocation");
  }
  if ((ready && shortfall) || (p.conclusion === "resource-shortfall" && !shortfall))
    fail(`${label}.conclusion`, "Conclusion disagrees with checked pool deficits");
  if (
    (p.conclusion === "memory-only-pass" && p.scope !== "memory-only") ||
    (p.conclusion === "modeled-pools-pass" && p.scope !== "modeled-pools")
  )
    fail(`${label}.scope`, "Passing scope disagrees with conclusion");
  const { gpu, ram } = p.resources;
  if (
    known(gpu.requiredBytes) &&
    known(ram.requiredBytes) &&
    known(p.weightsBytes) &&
    known(p.kvBytes) &&
    BigInt(gpu.requiredBytes) + BigInt(ram.requiredBytes) !==
      BigInt(p.weightsBytes) + BigInt(p.kvBytes)
  )
    fail(`${label}.resources`, "Memory demand does not conserve weights and KV");
}

const deviceKinds = [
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
const poolKinds = ["gpu", "ram", "storage"];
const connectionKinds = [
  "CONTAINS",
  "ATTACHED_TO",
  "RUNS_ON",
  "USES",
  "LOADS",
  "EXPOSES",
  "CONNECTS_TO",
];
const resourceKinds = [
  "MODEL_WEIGHTS",
  "KV_CACHE",
  "ACTIVATION_BUFFER",
  "RUNTIME_OVERHEAD",
  "SYSTEM_RESERVED",
  "VIRTUAL_STORAGE",
];
const stages = [
  "CONFIG_VALIDATED",
  "MODEL_METADATA_RESOLVED",
  "WEIGHTS_MEMORY_ESTIMATED",
  "KV_CACHE_ESTIMATED",
  "RESOURCE_CHECK_COMPLETED",
  "SIMULATED_SERVICE_READY",
  "GPU_MEMORY_EXCEEDED",
  "SYSTEM_MEMORY_EXCEEDED",
  "STORAGE_CAPACITY_EXCEEDED",
  "FAULT_APPLIED",
  "GPU_DEVICE_UNAVAILABLE",
  "MODEL_METADATA_MISSING",
  "ENGINE_PROFILE_CONFLICT",
];
function textField(value: unknown, field: string, nullable = false, maximum = 256) {
  if (nullable && value === null) return;
  if (typeof value !== "string" || value.length === 0 || value.length > maximum)
    fail(field, "Expected bounded text", "structure");
}
function member(value: unknown, set: readonly string[], field: string) {
  if (typeof value !== "string" || !set.includes(value))
    fail(field, "Unsupported enumerated value", "unsupported");
}
function flag(value: unknown, field: string) {
  if (typeof value !== "boolean") fail(field, "Expected a boolean", "structure");
}
function checkBaseline(report: ReadableReport) {
  const { baseline: b, plan } = report;
  const groups = [b.devices, b.topology, b.environments, b.externalReservations, b.faults];
  if (groups.some((rows) => rows.length > 1024) || b.faults.length > 8)
    fail("baseline", "Too many entries", "structure");
  const devices = new Map(b.devices.map((d) => [d.alias, d]));
  if (devices.size !== b.devices.length) fail("baseline.devices", "Duplicate local device alias");
  for (const d of b.devices) {
    member(d.kind, deviceKinds, "baseline.devices.kind");
    if (
      typeof d.alias !== "string" ||
      !d.alias.startsWith(`${d.kind}-`) ||
      !/^[1-9]\d{0,3}$/.test(d.alias.slice(d.kind.length + 1))
    )
      fail("baseline.devices.alias", "Malformed device alias", "structure");
    flag(d.enabled, "baseline.devices.enabled");
    numberField(d.capacityBytes, "baseline.devices.capacityBytes");
    numberField(d.reservedBytes, "baseline.devices.reservedBytes", false);
    if (d.capacityBytes !== null && d.reservedBytes > d.capacityBytes)
      fail("baseline.devices.reservedBytes", "Capacity exceeded");
  }
  const reference = (alias: string, type: readonly string[], field: string, unmapped = false) => {
    if (unmapped && alias === "unmapped") return;
    const d = devices.get(alias);
    if (!d || !type.includes(d.kind)) fail(field, "Unresolved or incompatible device role");
  };
  const s = b.settings;
  if (!isSimulationEngine(s.engine) || (isNewEngine(s.engine) && report.version < 2))
    fail("baseline.settings.engine", "Framework is not supported by this report version");
  const modern = isNewEngine(s.engine) ? inferenceRules[s.engine] : null;
  if (
    modern
      ? plan.resourceRule !== modern || s.precision !== "fp16" || plan.kvLayout !== "f16-f16"
      : plan.resourceRule === inferenceRules.vllm || plan.resourceRule === inferenceRules.sglang
  )
    fail("baseline.resourceRule", "Framework and resource rule disagree");
  if (s.engineVersion !== simulationEngineVersions[s.engine])
    fail("baseline.settings.engineVersion", "Engine reference is unsupported", "unsupported");
  member(s.precision, ["fp16", "int8"], "baseline.settings.precision");
  reference(s.engineDevice, ["engine"], "baseline.settings.engineDevice", true);
  reference(s.modelDevice, ["model"], "baseline.settings.modelDevice", true);
  for (const key of ["context", "parallel", "gpuLayers"] as const)
    numberField(s[key], `baseline.settings.${key}`, false);
  if (report.version === 4) {
    numberField(s.sharedPrefixTokens, "baseline.settings.sharedPrefixTokens", false);
    if (s.sharedPrefixTokens !== plan.sharedPrefixTokens || (s.sharedPrefixTokens ?? 0) > s.context)
      fail(
        "baseline.settings.sharedPrefixTokens",
        "Fixed prefix differs from plan or exceeds context",
      );
  }
  if (s.context < 1 || s.parallel < 1 || s.parallel > 65536)
    fail("baseline.settings", "Invalid context or parallel setting");
  if (plan.resourceRule === "phase2-resource-v1" && plan.kvLayout !== "f16-f16")
    fail("baseline.kvLayout", "Historical rules support only the FP16 layout", "unsupported");
  if (b.model) {
    const m = b.model;
    if (modern && s.gpuLayers !== m.geometry.layers)
      fail("baseline.settings.gpuLayers", "Framework requires all layers on GPU");
    textField(m.id, "baseline.model.id", false, 96);
    textField(m.referenceRevision, "baseline.model.referenceRevision", true, 128);
    member(m.category, ["Exact Metadata"], "baseline.model.category");
    member(
      m.source,
      ["pinned-catalog", "synthetic-catalog", "custom-metadata"],
      "baseline.model.source",
    );
    if (
      (m.source === "custom-metadata") !== (m.id === "custom-model") ||
      (m.source === "pinned-catalog") !== (m.referenceRevision !== null)
    )
      fail("baseline.model.source", "Model identity evidence disagrees with its source");
    if (m.source === "pinned-catalog") {
      if (!referenceModels.some((entry) => entry.id === m.id))
        fail("baseline.model.id", "Catalog model ID is unsupported", "unsupported");
      const pinned = referenceModels.find(
        (entry) => entry.id === m.id && entry.revision === m.referenceRevision,
      );
      if (!pinned)
        return fail(
          "baseline.model.referenceRevision",
          "Catalog revision is unsupported",
          "unsupported",
        );
      if (Object.keys(m.geometry).length !== 8)
        fail("baseline.model.geometry", "Unexpected fields in pinned catalog geometry");
      for (const key of [
        "architecture",
        "parameters",
        "layers",
        "hidden",
        "heads",
        "kvHeads",
        "headDim",
        "maxContext",
      ] as const) {
        if (m.geometry[key] !== pinned[key])
          fail(
            `baseline.model.geometry.${key}`,
            "Field disagrees with the pinned catalog revision",
          );
      }
    } else {
      if (m.source === "synthetic-catalog" && referenceModels.some((entry) => entry.id === m.id))
        fail("baseline.model.source", "Pinned identity cannot use a synthetic source");
      try {
        const profile = parseModel({ id: m.id, ...m.geometry });
        if (hasExpandedArchitecture(profile) && (report.version < 3 || !modern))
          fail(
            "baseline.model.geometry",
            "MoE or MLA requires a v3 report and a single-GPU framework",
          );
        if (
          isArchitectureModelId(m.id) &&
          (m.source !== "synthetic-catalog" ||
            !equal(
              profile,
              workspaceModels.find((row) => row.id === m.id),
            ))
        )
          fail(
            "baseline.model.geometry",
            "Built-in architecture metadata must match the canonical catalog",
          );
      } catch (error) {
        if (error instanceof ReportReviewError) throw error;
        fail("baseline.model.geometry", "Invalid model geometry");
      }
    }
    if (
      Math.max(s.context, ...(plan.axis === "context" ? plan.values : [])) >
        m.geometry.maxContext ||
      Math.max(s.gpuLayers, ...(plan.axis === "gpuLayers" ? plan.values : [])) > m.geometry.layers
    )
      fail("baseline.settings", "Deployment settings or samples exceed model geometry");
  }
  member(
    b.modelSourceKind,
    ["GUI", "Shell", "JSON", "Modelfile", "Reference", "Project v1", "unknown"],
    "baseline.modelSourceKind",
  );
  for (const link of b.topology) {
    member(link.kind, connectionKinds, "baseline.topology.kind");
    reference(link.from, deviceKinds, "baseline.topology.from");
    reference(link.to, deviceKinds, "baseline.topology.to");
  }
  for (const e of b.environments) {
    reference(e.device, ["os"], "baseline.environments.device");
    member(e.platform, ["windows", "linux"], "baseline.environments.platform");
    flag(e.engineInstalled, "baseline.environments.engineInstalled");
  }
  for (const e of b.externalReservations) {
    reference(e.owner, deviceKinds, "baseline.externalReservations.owner");
    reference(e.pool, poolKinds, "baseline.externalReservations.pool");
    member(e.kind, resourceKinds, "baseline.externalReservations.kind");
    member(e.method, ["analytical", "configured"], "baseline.externalReservations.method");
    numberField(e.bytes, "baseline.externalReservations.bytes", false);
  }
  for (const f of b.faults) {
    member(f.kind, faultKinds, "baseline.faults.kind");
    flag(f.enabled, "baseline.faults.enabled");
    const target = {
      "vram-pressure": "gpu",
      "ram-pressure": "ram",
      "gpu-unavailable": "gpu",
      "metadata-missing": "model",
      "engine-conflict": "engine",
    }[f.kind];
    reference(f.target, [target], "baseline.faults.target");
    if (f.kind === "vram-pressure" || f.kind === "ram-pressure") {
      numberField(f.bytes, "baseline.faults.bytes", false);
      if (f.bytes === null || f.bytes <= 0)
        fail("baseline.faults.bytes", "Pressure must be positive");
    } else if (f.bytes !== null) fail("baseline.faults.bytes", "Byte pressure is not applicable");
    if (f.kind === "metadata-missing")
      member(
        f.missingField,
        [
          "layers",
          "kvHeads",
          "headDim",
          ...(report.version >= 3 ? ["kvLatentDim", "ropeKeyDim"] : []),
        ],
        "baseline.faults.missingField",
      );
    else if (f.missingField !== null)
      fail("baseline.faults.missingField", "Missing field is not applicable");
    if (f.kind === "engine-conflict") {
      if (
        typeof f.conflictingVersion !== "string" ||
        !/^v\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(f.conflictingVersion)
      )
        fail("baseline.faults.conflictingVersion", "Invalid conflict version", "structure");
    } else if (f.conflictingVersion !== null)
      fail("baseline.faults.conflictingVersion", "Version conflict is not applicable");
  }
  return devices;
}

// v4 projects fault applications as target aliases, not IDs. Match the
// multiplicity at the exact reachable stage, even for multiple same-target faults.
function verifyExecutionTrace(
  b: ReadableReport["baseline"],
  p: SweepPoint,
  label: string,
  devices: ReturnType<typeof checkBaseline>,
  unavailable: boolean,
  axis: ReadableReport["plan"]["axis"],
) {
  const bad = (reason: string) => fail(`${label}.events`, reason);
  if (p.status === "rejected") {
    if (p.events.length) bad("Rejected precondition cannot yield execution evidence");
    return;
  }
  const host = b.devices.find((d) => d.kind === "host" && d.enabled);
  const attached = (kind: string) =>
    b.topology.find(
      (link) =>
        link.kind === "CONTAINS" &&
        link.from === host?.alias &&
        devices.get(link.to)?.kind === kind &&
        devices.get(link.to)?.enabled,
    )?.to;
  const { engineDevice, modelDevice, engineVersion } = b.settings;
  const gpu = attached("gpu"),
    ram = attached("ram");
  const faults = b.faults.filter((f) => f.enabled);
  const engineFaults = faults.filter(
    (f) => f.kind === "engine-conflict" && f.target === engineDevice,
  );
  const modelFaults = faults.filter(
    (f) =>
      f.kind === "metadata-missing" &&
      f.target === modelDevice &&
      f.missingField !== null &&
      b.model &&
      Object.hasOwn(b.model.geometry, f.missingField),
  );
  const poolFaults = faults.filter(
    (f) =>
      f.target === (f.kind === "ram-pressure" ? ram : gpu) &&
      ["ram-pressure", "vram-pressure", "gpu-unavailable"].includes(f.kind),
  );
  let cursor = 0;
  const group = (targets: string[]) => {
    const pending = [...targets];
    while (p.events[cursor]?.stage === "FAULT_APPLIED") {
      const event = p.events[cursor++];
      const i = pending.indexOf(event.target);
      if (i < 0 || event.category !== "Exact Metadata")
        bad("Unexpected fault evidence for this execution stage");
      pending.splice(i, 1);
    }
    if (pending.length) bad("Missing required fault application evidence");
  };
  const consume = (stage: string, target = "virtual-deployment") => {
    const event = p.events[cursor++];
    if (event?.stage !== stage || event.target !== target)
      bad(
        "Required execution or terminal evidence is missing, out of order, or has the wrong target",
      );
    const analytical = [
      "WEIGHTS_MEMORY_ESTIMATED",
      "KV_CACHE_ESTIMATED",
      "RESOURCE_CHECK_COMPLETED",
      "SIMULATED_SERVICE_READY",
      "GPU_MEMORY_EXCEEDED",
      "SYSTEM_MEMORY_EXCEEDED",
      "STORAGE_CAPACITY_EXCEEDED",
    ].includes(stage);
    if (event?.category !== (analytical ? "Analytical Estimate" : "Exact Metadata"))
      bad(`Incorrect evidence category at ${stage}`);
  };
  const shortfall = (pool: keyof SweepPoint["resources"]) => {
    const row = p.resources[pool];
    return (
      row.requiredBytes !== null && row.budgetBytes !== null && row.requiredBytes > row.budgetBytes
    );
  };
  group(engineFaults.map((f) => f.target));
  if (engineFaults.some((f) => f.conflictingVersion !== engineVersion))
    consume("ENGINE_PROFILE_CONFLICT", engineDevice);
  else {
    consume("CONFIG_VALIDATED");
    group(modelFaults.map((f) => f.target));
    if (modelFaults.length) consume("MODEL_METADATA_MISSING", modelDevice);
    else {
      consume("MODEL_METADATA_RESOLVED");
      consume("WEIGHTS_MEMORY_ESTIMATED");
      consume("KV_CACHE_ESTIMATED");
      group(poolFaults.map((f) => f.target));
      consume("RESOURCE_CHECK_COMPLETED");
      const modeledUnavailable =
        poolFaults.some((f) => f.kind === "gpu-unavailable") &&
        (axis === "gpuLayers" ? p.value : b.settings.gpuLayers) > 0;
      if (unavailable !== modeledUnavailable)
        bad("GPU unavailable terminal and fault evidence disagree");
      if (modeledUnavailable) consume("GPU_DEVICE_UNAVAILABLE", gpu);
      else if (shortfall("gpu")) consume("GPU_MEMORY_EXCEEDED");
      if (shortfall("ram")) consume("SYSTEM_MEMORY_EXCEEDED");
      if (shortfall("storage")) consume("STORAGE_CAPACITY_EXCEEDED");
      if (!modeledUnavailable && !shortfall("gpu") && !shortfall("ram") && !shortfall("storage"))
        consume("SIMULATED_SERVICE_READY");
    }
  }
  if (cursor !== p.events.length) bad("Unexpected or duplicate terminal evidence");
}

function verifyProjectedEvidence(
  r: ReadableReport,
  p: SweepPoint,
  label: string,
  devices: ReturnType<typeof checkBaseline>,
) {
  const b = r.baseline;
  if (p.events.length > 64) fail(`${label}.events`, "Too many logical events", "structure");
  for (const e of p.events) {
    member(e.stage, stages, `${label}.events.stage`);
    member(e.category, ["Exact Metadata", "Analytical Estimate"], `${label}.events.category`);
    if (e.target !== "virtual-deployment" && !devices.has(e.target))
      fail(`${label}.events.target`, "Unknown local target");
    textField(e.basis, `${label}.events.basis`);
  }
  const hasStage = (s: string) => p.events.some((e) => e.stage === s);
  if (
    hasStage("RESOURCE_CHECK_COMPLETED") !== (p.scope !== "not-checked") ||
    hasStage("SIMULATED_SERVICE_READY") !== (p.status === "ready")
  )
    fail(`${label}.events`, "Terminal and resource events disagree with evidence scope");
  const recognized = [
    ["GPU_DEVICE_UNAVAILABLE", "device-unavailable"],
    ["ENGINE_PROFILE_CONFLICT", "engine-conflict"],
    ["MODEL_METADATA_MISSING", "missing-evidence"],
    ["GPU_MEMORY_EXCEEDED", "resource-shortfall"],
    ["SYSTEM_MEMORY_EXCEEDED", "resource-shortfall"],
    ["STORAGE_CAPACITY_EXCEEDED", "resource-shortfall"],
  ] as const;
  // Compare the known codes, not arbitrary diagnosis text. Multiple modeled failures may coexist.
  const eventOutcome = recognized.find(([code]) => hasStage(code))?.[1];
  const diagnosticOutcome = recognized.find(([code]) => p.diagnosis.includes(code))?.[1];
  if (
    p.status !== "rejected" &&
    ((eventOutcome !== undefined && p.conclusion !== eventOutcome) ||
      (diagnosticOutcome !== undefined && p.conclusion !== diagnosticOutcome) ||
      (p.scope !== "not-checked" &&
        !eventOutcome &&
        !diagnosticOutcome &&
        p.status === "failed" &&
        p.conclusion !== "resource-shortfall"))
  )
    fail(`${label}.conclusion`, "Conclusion disagrees with the projected failure evidence");
  const rsrc = p.resources;
  const gpuFailure = p.events.find((e) => e.stage === "GPU_DEVICE_UNAVAILABLE");
  const unavailableGpu =
    p.conclusion === "device-unavailable" &&
    p.scope !== "not-checked" &&
    b.faults.some(
      (f) => f.enabled && f.kind === "gpu-unavailable" && f.target === gpuFailure?.target,
    );
  if (r.version === 4) {
    verifyExecutionTrace(b, p, label, devices, unavailableGpu, r.plan.axis);
    const executionStages = stages.slice(0, 5);
    const seen = p.events.filter((e) => executionStages.includes(e.stage)).map((e) => e.stage);
    if (
      seen.some((stage, i) => stage !== executionStages[i]) ||
      ((p.scope !== "not-checked" || p.status === "ready") &&
        seen.length !== executionStages.length) ||
      (p.conclusion === "device-unavailable" && !unavailableGpu)
    )
      fail(`${label}.events`, "Required execution evidence is missing or out of order");
    if (hasStage("WEIGHTS_MEMORY_ESTIMATED"))
      if (p.weightsBytes === null)
        fail(`${label}.weightsBytes`, "Missing required weight evidence");
    if (hasStage("KV_CACHE_ESTIMATED"))
      if (p.kvBytes === null) fail(`${label}.kvBytes`, "Missing required cache evidence");
    if (hasStage("RESOURCE_CHECK_COMPLETED")) {
      const modeled = p.scope === "modeled-pools" ? pools : (["gpu", "ram"] as const);
      for (const pool of modeled)
        for (const key of [
          "requiredBytes",
          "budgetBytes",
          "effectivePressureBytes",
          "differenceBytes",
        ] as const)
          if (pool === "gpu" && key === "effectivePressureBytes" && unavailableGpu) {
            if (rsrc.gpu[key] !== null)
              fail(`${label}.resources.gpu.${key}`, "Unavailable GPU pressure must be unknown");
          } else if (rsrc[pool][key] === null)
            fail(`${label}.resources.${pool}.${key}`, "Missing required pool evidence");
    }
  }
  if (
    (rsrc.storage.requiredBytes !== null) !== (p.scope === "modeled-pools") ||
    (rsrc.storage.requiredBytes !== null && rsrc.storage.requiredBytes !== p.fileBytes)
  )
    fail(`${label}.resources.storage`, "Storage scope, demand and file evidence disagree");
  if (!b.model) {
    if (p.modelEvidence && (p.modelEvidence.experts !== null || p.modelEvidence.cache !== null))
      fail(`${label}.modelEvidence`, "No bound model geometry");
    return;
  }
  const s = { ...b.settings, [r.plan.axis]: p.value };
  const geometry = b.model.geometry;
  const m =
    (b.model.source === "pinned-catalog" &&
      referenceModels.find(
        (entry) => entry.id === b.model?.id && entry.revision === b.model.referenceRevision,
      )) ||
    parseModel({ id: b.model.id, ...geometry });
  if (isNewEngine(s.engine) && s.gpuLayers !== m.layers && p.status !== "rejected")
    fail(`${label}.status`, "Framework requires all layers on GPU");
  const w = BigInt(m.parameters) * (s.precision === "fp16" ? 2n : 1n);
  if (p.weightsBytes !== null && BigInt(p.weightsBytes) !== w)
    fail(`${label}.weightsBytes`, "Weight bytes disagree with geometry and precision");
  const newEvidence = p.modelEvidence;
  if (
    r.version === 4 &&
    (s.sharedPrefixTokens ?? 0) > s.context &&
    (p.status !== "rejected" || !p.diagnosis.includes("INVALID_SETTINGS"))
  )
    fail(`${label}.status`, "Context is below the declared prefix");
  if (r.version >= 3 && newEvidence) {
    const expected = hasStage("WEIGHTS_MEMORY_ESTIMATED") ? expertParameters(m) : null;
    if (!equal(newEvidence.experts, expected))
      fail(`${label}.modelEvidence.experts`, "Expert parameters do not match the bound geometry");
    if ((newEvidence.cache !== null) !== (isNewEngine(s.engine) && hasStage("KV_CACHE_ESTIMATED")))
      fail(`${label}.modelEvidence.cache`, "Cache evidence disagrees with evaluated stages");
  }
  if (m.architecture === "mla" && (p.kBytes !== null || p.vBytes !== null))
    fail(`${label}.kvBytes`, "Traditional K or V evidence is not applicable to MLA");
  let kv: { kBytes?: number; vBytes?: number; kvBytes: number } | undefined;
  if (
    (p.kBytes !== null ||
      p.vBytes !== null ||
      p.kvBytes !== null ||
      rsrc.gpu.requiredBytes !== null ||
      rsrc.ram.requiredBytes !== null ||
      newEvidence?.cache != null) &&
    (b.kvLayout === "f16-f16" || b.model.source === "synthetic-catalog")
  ) {
    try {
      if (isNewEngine(s.engine)) {
        const cache = frameworkKv(s.engine, s, m);
        kv = cache;
        const row = newEvidence?.cache;
        if (row) {
          if (r.version === 4 && !equal(row.prefix, cache.prefix ?? null))
            fail(
              `${label}.modelEvidence.cache.prefix`,
              "Prefix evidence does not match fixed settings and rule",
            );
          if (
            r.version === 4 &&
            (p.kvBytes === null ||
              (!("latentBytes" in cache) && (p.kBytes === null || p.vBytes === null)))
          )
            fail(
              `${label}.modelEvidence.cache`,
              "Evaluated cache is missing required byte components",
            );
          const latent = "latentBytes" in cache ? cache : null;
          const checks = {
            slots: cache.slots,
            paddingSlots: cache.paddingSlots,
            bytesPerSlot: cache.bytesPerTokenPerSequence,
            latentBytesPerSlot: latent?.latentBytesPerSlot ?? null,
            ropeKeyBytesPerSlot: latent?.ropeKeyBytesPerSlot ?? null,
            latentBytes: latent?.latentBytes ?? null,
            ropeKeyBytes: latent?.ropeKeyBytes ?? null,
          };
          for (const key of [
            "slots",
            "paddingSlots",
            "bytesPerSlot",
            "latentBytesPerSlot",
            "ropeKeyBytesPerSlot",
            "latentBytes",
            "ropeKeyBytes",
          ] as const) {
            const component = key === "latentBytes" || key === "ropeKeyBytes";
            numberField(
              row[key],
              `${label}.modelEvidence.cache.${key}`,
              (component && r.version < 4) || checks[key] === null,
            );
            if (row[key] !== checks[key] && !(component && r.version < 4 && row[key] === null))
              fail(
                `${label}.modelEvidence.cache.${key}`,
                "Cache evidence does not match the versioned formula",
              );
          }
        }
      } else if (m.architecture !== "mla") {
        kv = estimateKv({
          ...m,
          context: s.context,
          parallel: s.parallel,
          layout: b.kvLayout,
          basis: "synthetic-equal-width-full-window",
        });
      }
    } catch (error) {
      if (error instanceof ReportReviewError) throw error;
      fail(`${label}.kvBytes`, "Layout cannot be evaluated for this geometry");
    }
    for (const field of ["kBytes", "vBytes", "kvBytes"] as const)
      if (kv && p[field] !== null && p[field] !== kv[field])
        fail(`${label}.${field}`, "Cache bytes disagree with supported full-window rule");
  }
  const knownKv = kv?.kvBytes ?? p.kvBytes;
  if (knownKv !== null) {
    const g = BigInt(s.gpuLayers),
      layers = BigInt(m.layers);
    const gpu = (w * g) / layers + (BigInt(knownKv) * g) / layers;
    const ram = w + BigInt(knownKv) - gpu;
    for (const [pool, expected] of [
      ["gpu", gpu],
      ["ram", ram],
    ] as const) {
      const actual = rsrc[pool].requiredBytes;
      if (actual !== null && BigInt(actual) !== expected)
        fail(
          `${label}.resources.${pool}.requiredBytes`,
          "Memory demand disagrees with layer split",
        );
    }
  }
  const host = b.devices.find((d) => d.kind === "host" && d.enabled);
  for (const pool of pools) {
    const row = rsrc[pool];
    const candidates = b.devices.filter(
      (d) =>
        d.kind === pool &&
        d.enabled &&
        b.topology.some((e) => e.from === host?.alias && e.to === d.alias && e.kind === "CONTAINS"),
    );
    if (candidates.length !== 1) continue;
    const dev = candidates[0];
    const other = b.externalReservations
      .filter((e) => e.pool === dev.alias)
      .reduce((v, e) => v + BigInt(e.bytes), 0n);
    if (
      row.capacityBytes !== dev.capacityBytes ||
      row.reservedBytes !== dev.reservedBytes ||
      row.otherBytes === null ||
      BigInt(row.otherBytes) !== other
    )
      fail(`${label}.resources.${pool}`, "Pool metadata disagrees with topology and reservations");
    if (
      row.capacityBytes !== null &&
      (row.effectivePressureBytes !== null || row.budgetBytes !== null)
    ) {
      const pressure = b.faults
        .filter(
          (f) =>
            f.enabled &&
            f.target === dev.alias &&
            f.kind ===
              (pool === "gpu" ? "vram-pressure" : pool === "ram" ? "ram-pressure" : "none"),
        )
        .reduce((v, f) => v + BigInt(f.bytes ?? 0), 0n);
      const available = BigInt(row.capacityBytes) - BigInt(dev.reservedBytes) - other;
      const effective = pressure > available ? available : pressure;
      if (row.effectivePressureBytes !== null && BigInt(row.effectivePressureBytes) !== effective)
        fail(
          `${label}.resources.${pool}.effectivePressureBytes`,
          "Pressure does not match capped active reservations",
        );
      const unavailable = pool === "gpu" && p.conclusion === "device-unavailable";
      if (
        row.budgetBytes !== null &&
        BigInt(row.budgetBytes) !== (unavailable ? 0n : available - effective)
      )
        fail(
          `${label}.resources.${pool}.budgetBytes`,
          "Budget does not match active pool evidence",
        );
    }
  }
}

export function readReviewReport(text: string): ReadableReport {
  if (new TextEncoder().encode(text).length > reportLimit)
    fail("document", "Report exceeds 1 MiB", "structure");
  // Strings are consumed as whole tokens so their text can never be mistaken for a scalar.
  for (const match of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    const token = match[0];
    if (
      token[0] !== '"' &&
      (!/^-?(?:0|[1-9]\d*)$/.test(token) || !Number.isSafeInteger(Number(token)))
    )
      fail("document", "Numbers must be written as safe integers", "structure");
  }
  let report: ReadableReport;
  try {
    report = readSweepReport(text);
  } catch {
    return fail(
      "document",
      "Expected a complete-format Simulation report with valid structure and point counts",
      "structure",
    );
  }
  if (report.ruleSources.length > 16 || report.limits.length > 32)
    fail("document", "Too many document notes", "structure");
  for (const s of report.ruleSources) textField(s, "ruleSources");
  for (const s of report.limits) textField(s, "limits", false, 512);
  const { baseline, plan } = report;
  if (report.reason !== null && (typeof report.reason !== "string" || report.reason.length > 256))
    fail("reason", "Invalid batch reason", "structure");
  if ((report.reason === null) !== (report.status === "complete"))
    fail("reason", "Batch status and reason disagree");
  if (plan.resourceRule !== baseline.resourceRule || plan.kvLayout !== baseline.kvLayout)
    fail("baseline.resourceRule", "Plan and baseline rules disagree");
  const devices = checkBaseline(report);
  if (report.version === 4) {
    // Older exports could replace every deployment target with the one enabled host alias.
    // Only normalize that full, uniform fingerprint across all executed rows.
    const host = report.baseline.devices.filter((d) => d.kind === "host" && d.enabled);
    const candidate = [
      ...(report.baselinePoint ? [report.baselinePoint] : []),
      ...report.points.filter((row) => row.status !== "not-run"),
    ].flatMap((row) => row.events.filter((event) => !deviceEvidenceStages.has(event.stage)));
    if (
      host.length === 1 &&
      candidate.length >= 5 &&
      candidate.every((e) => e.target === host[0].alias)
    ) {
      for (const event of candidate) event.target = "virtual-deployment";
    }
  }
  const source = baseline.settings[plan.axis];
  numberField(source, `baseline.settings.${plan.axis}`, false);
  const included = report.points.find((p) => p.value === source);
  if (report.extraBaseline !== !included)
    fail("extraBaseline", "Independent baseline marker is incorrect");
  if (report.baselinePoint) {
    verifyPoint(report.baselinePoint, "baselinePoint");
    verifyProjectedEvidence(report, report.baselinePoint, "baselinePoint", devices);
    if (
      report.baselinePoint.value !== source ||
      (report.extraBaseline && report.baselinePoint.inputIndex !== null)
    )
      fail("baselinePoint", "Source value or independent index is incorrect");
  }
  if (included) {
    if (included.status === "not-run") {
      if (report.baselinePoint !== null)
        fail("baselinePoint", "An unexecuted source point cannot have evidence");
    } else {
      const { comparedWithSource: _d, ...row } = included;
      if (!equal(row, report.baselinePoint))
        fail("baselinePoint", "Source row disagrees with the included point");
    }
  } else if (report.status === "complete" && !report.baselinePoint) {
    fail("baselinePoint", "A complete report requires its independent baseline");
  }
  for (const row of report.points) {
    if (row.status !== "not-run") {
      verifyPoint(row, `points[${row.value}]`);
      verifyProjectedEvidence(report, row, `points[${row.value}]`, devices);
      const base = report.baselinePoint;
      const same = base?.scope === row.scope ? base : null;
      const d = (x: number | null, y: number | null | undefined) =>
        x === null || y == null ? null : x - y;
      const expected = [
        d(row.weightsBytes, base?.weightsBytes),
        d(row.kvBytes, base?.kvBytes),
        d(row.resources.gpu.requiredBytes, same?.resources.gpu.requiredBytes),
        d(row.resources.ram.requiredBytes, same?.resources.ram.requiredBytes),
        d(row.resources.storage.requiredBytes, same?.resources.storage.requiredBytes),
      ];
      const c = row.comparedWithSource;
      textField(c.firstDifference, "comparedWithSource.firstDifference", true);
      if (!equal(expected, [c.weightsBytes, c.kvBytes, c.gpuBytes, c.ramBytes, c.storageBytes]))
        fail(
          `points[${row.value}].comparedWithSource`,
          "Source-relative difference disagrees with known evidence",
        );
    }
  }
  const ready = report.points.filter((p) => p.status === "ready");
  const max = report.status === "complete" && ready.length ? ready.at(-1)?.value : null;
  if (report.sampledMaximum !== max) fail("sampledMaximum", "Does not match sampled ready points");
  if (report.provenContextMaximum !== null) {
    numberField(report.provenContextMaximum, "provenContextMaximum", false);
    const n = report.provenContextMaximum;
    const at = ready.find((p) => p.value === n);
    const next = report.points.find((p) => p.value === n + 1);
    const memoryBoundary =
      at?.status === "ready" &&
      next?.status === "failed" &&
      next.conclusion === "resource-shortfall" &&
      at.scope === next.scope &&
      (["gpu", "ram"] as const).some((k) => {
        const x = at.resources[k],
          y = next.resources[k];
        return (
          x.budgetBytes !== null &&
          x.budgetBytes === y.budgetBytes &&
          x.differenceBytes !== null &&
          x.differenceBytes >= 0 &&
          y.differenceBytes !== null &&
          y.differenceBytes < 0 &&
          x.requiredBytes !== null &&
          y.requiredBytes !== null &&
          y.requiredBytes > x.requiredBytes
        );
      });
    if (
      report.status !== "complete" ||
      plan.axis !== "context" ||
      max !== n ||
      !(baseline.model?.geometry.maxContext === n || memoryBoundary)
    )
      fail(
        "provenContextMaximum",
        "Missing matching passing point and adjacent resource or model bound",
      );
  }
  return report;
}
