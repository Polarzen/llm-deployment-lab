import type { EditableNode } from "./cluster-setup.ts";
import { clusterArray, clusterFields, tuple } from "./cluster-source.ts";
import { resolveDeployment } from "./deployment-binding.ts";
import { parseModel } from "./domain.ts";
import { checkFault, type Fault, faultLimit } from "./faults.ts";
import { frameworkKv, isNewEngine, simulationEngineVersions } from "./inference-frameworks.ts";
import {
  modelFacts,
  type RoutingModel,
  type RoutingPool,
  routingInteger,
  routingSafe,
} from "./instance-routing-source.ts";
import { workspaceModels } from "./model-registry.ts";
import { virtualStorageEvidence } from "./resource-evidence.ts";
import { tensorPlan } from "./tensor-ring.ts";
import type {
  TensorBudget,
  TensorGeometry,
  TensorNode,
  TensorSettings,
  TensorSource,
} from "./tensor-types.ts";
import type { Device } from "./workspace.ts";

const max = Number.MAX_SAFE_INTEGER;

function id(value: unknown, path: string, device = false): string {
  if (
    typeof value !== "string" ||
    !(device ? /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/ : /^[A-Za-z0-9_-]{1,32}$/).test(value)
  )
    throw Error(`${path}: invalid ID`);
  return value;
}

type TensorTopology = Pick<
  TensorSettings,
  "modelId" | "engine" | "context" | "members" | "bindings" | "links" | "offline"
>;
type ParallelSource = "tensor" | "expert";

export function readTensorModel(raw: unknown, kind: ParallelSource = "tensor"): RoutingModel {
  const input = clusterFields(raw, ["definition", "revision"], `${kind}.model`);
  const modelId = (input.definition as { id?: unknown } | null)?.id;
  if (
    typeof modelId !== "string" ||
    !/^[a-z0-9][a-z0-9.:-]{0,79}$/.test(modelId) ||
    modelId.includes("..")
  )
    throw Error(`${kind}.model: invalid ID`);
  const registered = workspaceModels.find((model) => model.id === modelId);
  if (!registered && !/^[a-z0-9][a-z0-9.-]{0,79}$/.test(modelId))
    throw Error(`${kind}.model: invalid custom model ID`);
  if (kind === "expert") {
    const supplied = modelFacts(parseModel(input.definition));
    const model = registered ? modelFacts(registered) : supplied;
    if (
      input.revision !== model.revision ||
      JSON.stringify(supplied.definition) !== JSON.stringify(model.definition)
    )
      throw Error(`${modelId}: model definition or revision differs`);
    return model;
  }
  const model = modelFacts(registered ?? parseModel(input.definition));
  supportedModel(model);
  const definition = clusterFields(
    input.definition,
    Object.keys(model.definition),
    "tensor.model.definition",
  );
  if (
    input.revision !== model.revision ||
    Object.entries(model.definition).some(([key, value]) => definition[key] !== value)
  )
    throw Error(`${modelId}: model definition or revision differs`);
  return model;
}

function supportedModel(model: RoutingModel) {
  const definition = model.definition;
  const issues: string[] = [];
  if (definition.architecture === "mla" || definition.architecture === "mqa")
    issues.push(`${definition.architecture.toUpperCase()} attention`);
  if (definition.moe) issues.push("MoE experts");
  if (issues.length) throw Error(`${definition.id}: TP does not support ${issues.join(" or ")}`);
  routingInteger(definition.layers, 1, 256, "model.layers");
  routingInteger(definition.hidden, 1, 65536, "model.hidden");
}

export const tensorTopologyFields = [
  "modelId",
  "engine",
  "context",
  "members",
  "bindings",
  "links",
  "offline",
];
export const tensorSettingFields = [
  ...tensorTopologyFields,
  "ffn",
  "attention",
  "feedForward",
  "requests",
];

type TensorInputLimits = { members: number; links: number; kind?: ParallelSource };

export function readTensorInputs(
  s: Record<string, unknown>,
  limits?: TensorInputLimits,
): TensorSettings {
  const { modelId, engine, context, members, bindings, links, offline } = readTensorTopology(
    s,
    limits,
  );
  const requests = readTensorRequests(s.requests);
  return {
    modelId,
    engine,
    context,
    ffn: routingInteger(s.ffn, 1, 262144, "ffn"),
    attention: routingInteger(s.attention, 1, 4096, "attention"),
    feedForward: routingInteger(s.feedForward, 1, 4096, "feedForward"),
    members,
    bindings,
    links,
    requests,
    offline,
  };
}

export function readTensorTopology(
  s: Record<string, unknown>,
  limits?: TensorInputLimits,
): TensorTopology {
  if (typeof s.modelId !== "string" || !isNewEngine(s.engine))
    throw Error(`${limits?.kind ?? "tensor"}.settings: invalid model or framework`);
  const physical = new Set<string>();
  const participants = new Set<string>();
  const members = Array.from(
    clusterArray(s.members, limits?.members ?? 2, limits?.members ?? 4, "members"),
    (raw) => {
      const m = clusterFields(raw, ["node", "gpu", "multiplier"], "member");
      const node = id(m.node, "member.node"),
        gpu = id(m.gpu, "member.gpu", true);
      const key = tuple(node, gpu);
      if (physical.has(key)) throw Error(`${node}/${gpu}: duplicate physical member`);
      physical.add(key);
      participants.add(node);
      return { node, gpu, multiplier: routingInteger(m.multiplier, 1, 8, `${key}.multiplier`) };
    },
  );
  if (!limits && members.length === 3) throw Error("members: select 2 or 4 physical cards");
  const boundNodes = new Set<string>();
  const bindings = Array.from(
    clusterArray(s.bindings, participants.size, participants.size, "bindings"),
    (raw) => {
      const b = clusterFields(raw, ["node", "engineDeviceId", "modelDeviceId"], "binding");
      const node = id(b.node, "binding.node");
      const engineDeviceId = id(b.engineDeviceId, `${node}.engine`, true),
        modelDeviceId = id(b.modelDeviceId, `${node}.model`, true);
      if (!participants.has(node) || boundNodes.has(node) || engineDeviceId === modelDeviceId)
        throw Error(`${node}: invalid or duplicate binding`);
      boundNodes.add(node);
      return { node, engineDeviceId, modelDeviceId };
    },
  );
  const directions = new Set<string>();
  const links = Array.from(clusterArray(s.links, 0, limits?.links ?? 12, "links"), (raw) => {
    const link = clusterFields(
      raw,
      ["from", "to", "fromGpu", "toGpu", "bandwidth", "latency", "enabled"],
      "direction",
    );
    const from = id(link.from, "direction.from"),
      to = id(link.to, "direction.to");
    const fromGpu = link.fromGpu === null ? null : id(link.fromGpu, "direction.fromGpu", true),
      toGpu = link.toGpu === null ? null : id(link.toGpu, "direction.toGpu", true);
    const key = tuple(from, fromGpu ?? "", to, toGpu ?? "");
    const valid =
      from === to
        ? fromGpu !== null &&
          toGpu !== null &&
          fromGpu !== toGpu &&
          physical.has(tuple(from, fromGpu)) &&
          physical.has(tuple(to, toGpu))
        : fromGpu === null && toGpu === null && participants.has(from) && participants.has(to);
    if (!valid || directions.has(key) || typeof link.enabled !== "boolean")
      throw Error(`${key}: invalid or duplicate direction`);
    directions.add(key);
    return {
      from,
      to,
      fromGpu,
      toGpu,
      enabled: link.enabled,
      bandwidth: routingInteger(link.bandwidth, 1, 1048576, `${key}.bandwidth`),
      latency: routingInteger(link.latency, 0, 64, `${key}.latency`),
    };
  });
  const targets = new Set<string>();
  const offline = Array.from(clusterArray(s.offline, 0, 8, "offline"), (raw) => {
    const f = clusterFields(raw, ["node", "gpu", "step"], "offline");
    const node = id(f.node, "offline.node"),
      gpu = f.gpu === null ? null : id(f.gpu, "offline.gpu", true);
    const key = tuple(node, gpu ?? "");
    if (!(gpu === null ? participants.has(node) : physical.has(key)) || targets.has(key))
      throw Error(`${key}: invalid or duplicate offline target`);
    targets.add(key);
    return { node, gpu, step: routingInteger(f.step, 0, max, `${key}.offline.step`) };
  });
  return {
    modelId: s.modelId,
    engine: s.engine,
    context: routingInteger(s.context, 1, 32768, "context"),
    members,
    bindings,
    links,
    offline,
  };
}

export function readTensorRequests(raw: unknown): TensorSettings["requests"] {
  const requestIds = new Set<string>();
  const requests = Array.from(clusterArray(raw, 1, 16, "requests"), (raw) => {
    const r = clusterFields(raw, ["id", "arrivalStep", "inputTokens", "outputTokens"], "request");
    const key = id(r.id, "request.id");
    if (requestIds.has(key)) throw Error(`${key}: duplicate request`);
    requestIds.add(key);
    return {
      id: key,
      arrivalStep: routingInteger(r.arrivalStep, 0, 4096, `${key}.arrival`),
      inputTokens: routingInteger(r.inputTokens, 1, 32767, `${key}.input`),
      outputTokens: routingInteger(r.outputTokens, 1, 64, `${key}.output`),
    };
  });
  if (requests.reduce((sum, r) => sum + r.outputTokens, 0) > 64)
    throw Error("requests: total output limit is 64");
  return requests;
}

export function readTensorNodes(raw: unknown, settings: TensorTopology): TensorNode[] {
  const bindings = new Map(settings.bindings.map((binding) => [binding.node, binding]));
  return Array.from(clusterArray(raw, bindings.size, bindings.size, "nodes"), (raw) => {
    const n = clusterFields(raw, ["node", "pools", "faults", "disabled"], "tensor node");
    const node = id(n.node, "node.id");
    const binding = bindings.get(node);
    if (!binding) throw Error(`${node}: unexpected or duplicate node`);
    bindings.delete(node);
    const gpus = new Set(settings.members.filter((m) => m.node === node).map((m) => m.gpu));
    const deviceIds = new Set([binding.engineDeviceId, binding.modelDeviceId]);
    const ownerIds = new Set<string>();
    const pools = Array.from(
      clusterArray(n.pools, gpus.size + 1, gpus.size + 2, `${node}.pools`),
      (raw): RoutingPool => {
        const p = clusterFields(raw, ["id", "kind", "capacity", "reserved", "owners"], "pool");
        const key = id(p.id, "pool.id", true);
        if (deviceIds.has(key)) throw Error(`${node}/${key}: duplicate device`);
        deviceIds.add(key);
        if (
          (p.kind !== "gpu" && p.kind !== "ram" && p.kind !== "storage") ||
          (p.kind === "gpu") !== gpus.has(key)
        )
          throw Error(`${node}/${key}: invalid local pool`);
        const capacity = routingInteger(p.capacity, 0, max, `${key}.capacity`);
        const reserved = routingInteger(p.reserved, 0, capacity, `${key}.reserved`);
        const owners = Array.from(clusterArray(p.owners, 0, 512, `${key}.owners`), (raw) => {
          const a = clusterFields(raw, ["id", "ownerId", "bytes"], "owner");
          const aid = id(a.id, "owner.id", true),
            ownerId = id(a.ownerId, "owner.ownerId", true);
          if (ownerIds.has(aid) || ownerId === binding.engineDeviceId)
            throw Error(`${node}/${key}: duplicate or selected-engine allocation`);
          ownerIds.add(aid);
          return { id: aid, ownerId, bytes: routingInteger(a.bytes, 1, max, "owner.bytes") };
        });
        const occupied = owners.reduce(
          (bytes, owner) => bytes + BigInt(owner.bytes),
          BigInt(reserved),
        );
        if (occupied > BigInt(capacity)) throw Error(`${node}/${key}: allocations exceed capacity`);
        return { id: key, kind: p.kind, capacity, reserved, owners };
      },
    );
    if (
      pools.filter((p) => p.kind === "gpu").length !== gpus.size ||
      pools.filter((p) => p.kind === "ram").length !== 1 ||
      pools.filter((p) => p.kind === "storage").length > 1
    )
      throw Error(`${node}: invalid local pool topology`);
    const disabledIds = new Set<string>();
    const disabled = Array.from(
      clusterArray(n.disabled, 0, gpus.size, `${node}.disabled`),
      (raw) => {
        const gpu = id(raw, `${node}.disabled`, true);
        if (!gpus.has(gpu) || disabledIds.has(gpu))
          throw Error(`${node}/${gpu}: invalid or duplicate disabled GPU`);
        disabledIds.add(gpu);
        return gpu;
      },
    );
    const devices: Device[] = [
      ...pools.map((p) => ({
        id: p.id,
        name: p.id,
        kind: p.kind,
        enabled: !disabledIds.has(p.id),
      })),
      { id: binding.engineDeviceId, name: binding.engineDeviceId, kind: "engine", enabled: true },
      { id: binding.modelDeviceId, name: binding.modelDeviceId, kind: "model", enabled: true },
    ];
    const faultIds = new Set<string>();
    const faults = Array.from(clusterArray(n.faults, 0, faultLimit, `${node}.faults`), (raw) => {
      const f = raw as Fault;
      checkFault(f, devices);
      if (!f.enabled || faultIds.has(f.id))
        throw Error(`${node}: invalid or duplicate enabled fault`);
      faultIds.add(f.id);
      const fields = ["id", "target", "enabled", "duration", "kind"];
      if (f.kind === "vram-pressure" || f.kind === "ram-pressure") fields.push("bytes");
      if (f.kind === "engine-conflict") fields.push("version");
      if (f.kind === "metadata-missing") fields.push("field");
      return { ...clusterFields(f, fields, `${node}.fault`) } as Fault;
    });
    return { node, pools, disabled, faults };
  });
}

function assembleTensor(
  model: RoutingModel,
  settings: TensorSettings,
  nodes: unknown,
): TensorSource {
  const definition = model.definition;
  if (settings.modelId !== definition.id)
    throw Error("tensor.settings: conflicting model identity");
  const contextMax = Math.min(32768, definition.maxContext);
  if (settings.context > contextMax) throw Error("context: exceeds model limit");
  const lengths = settings.requests.map((r) => r.inputTokens + r.outputTokens);
  if (lengths.some((n) => n > contextMax)) throw Error("request: exceeds model context limit");
  const source: TensorSource = {
    rule: "tensor-decode-v1",
    ringRule: "ring-collective-v1",
    model,
    settings,
    nodes: readTensorNodes(nodes, settings),
  };
  const geometry = tensorGeometry(source);
  routingSafe(2n * BigInt(definition.parameters), "TP weight bytes");
  // A candidate's attempted footprint can exceed a pool's safe integer range.
  // Its working bytes and shortage still fit independently.
  const kv = frameworkKv(
    settings.engine,
    {
      context: Math.max(...lengths),
      parallel: 1,
    },
    definition,
  ).kvBytes;
  routingSafe(BigInt(kv) + 2n * BigInt(geometry.vector), "TP working bytes");

  if (settings.offline.length) {
    const degrees = settings.members.length === 4 ? [1, 2, 4] : [1, 2];
    const plans = degrees
      .filter((degree) => tensorDivisionBlockers(source, degree).length === 0)
      .map((degree) => tensorPlan(source, degree));
    const bound = Math.max(
      ...plans.filter((plan) => !plan.blockers.length).map((plan) => plan.bound),
    );
    for (const fault of settings.offline)
      routingInteger(fault.step, 0, bound, `${fault.node}.offline.step`);
  }
  return source;
}

export function readTensorSource(raw: unknown): TensorSource {
  const input = clusterFields(raw, ["rule", "ringRule", "model", "settings", "nodes"], "tensor");
  if (input.rule !== "tensor-decode-v1" || input.ringRule !== "ring-collective-v1")
    throw Error("unsupported tensor or ring rule");
  return assembleTensor(
    readTensorModel(input.model),
    readTensorInputs(clusterFields(input.settings, tensorSettingFields, "tensor.settings")),
    input.nodes,
  );
}

export function captureTensor(nodes: readonly EditableNode[], input: TensorSettings): TensorSource {
  const settings = readTensorInputs(clusterFields(input, tensorSettingFields, "tensor.settings"));
  const facts = captureTensorFacts(nodes, settings);
  return assembleTensor(facts.model, settings, facts.nodes);
}

export function captureTensorFacts(
  nodes: readonly EditableNode[],
  settings: TensorTopology,
  kind: ParallelSource = "tensor",
) {
  const local = settings.bindings.map((selection) => {
    const { node, engineDeviceId, modelDeviceId } = selection;
    const matches = nodes.filter((n) => n.id === node);
    if (matches.length !== 1) throw Error(`${node}: missing or duplicate source node`);
    const [entry] = matches;
    const state = entry.workspace.snapshot;
    if (state.deployment && state.deployment.status !== "idle")
      throw Error(`${node}: stop formal deployment first`);
    if (state.allocations.some((a) => a.ownerId === engineDeviceId))
      throw Error(`${node}: residual selected-engine allocation`);
    if (
      state.connections.filter((e) => e.kind === "LOADS" && e.from === engineDeviceId).length !== 1
    )
      throw Error(`${node}: LOADS requires exactly one binding`);
    const definition = [...workspaceModels, ...state.customModels].find(
      (m) => m.id === settings.modelId,
    );
    if (!definition) throw Error(`${node}: registered model definition missing`);
    const priorBindings = [...entry.instances, ...(state.deployment ? [state.deployment] : [])];
    if (priorBindings.some((b) => b.modelDeviceId === modelDeviceId && b.model !== definition.id))
      throw Error(`${node}/${modelDeviceId}: conflicting registered model binding`);
    if (
      kind === "expert" &&
      priorBindings.some(
        (b) =>
          b.engineDeviceId === engineDeviceId &&
          b.modelDeviceId === modelDeviceId &&
          b.precision !== "fp16",
      )
    )
      throw Error(`${node}/${modelDeviceId}: expert parallelism requires FP16 precision`);

    // Resolve shared topology without applying the legacy layer-placement rules.
    const binding = resolveDeployment(state, {
      engineDeviceId,
      modelDeviceId,
      engine: settings.engine,
      model: definition.id,
      context: settings.context,
      parallel: 1,
      precision: "fp16",
      gpuLayers: 0,
      sharedPrefixTokens: 0,
    });
    if (!binding.ok) throw Error(`${node}: ${binding.issue.reason} ${binding.issue.message}`);
    const cards = settings.members
      .filter((m) => m.node === node)
      .map(({ gpu }) => {
        const device = state.devices.find((d) => d.id === gpu && d.kind === "gpu");
        if (!device) throw Error(`${node}/${gpu}: missing GPU device`);
        return device;
      });
    const devices = [...cards, binding.ram, ...binding.storage];
    for (const device of [...devices, binding.cpu, binding.os]) {
      const owners = state.connections.filter((e) => e.kind === "CONTAINS" && e.to === device.id);
      if (owners.length !== 1 || owners[0].from !== binding.host.id)
        throw Error(`${node}/${device.id}: invalid host ownership (CONTAINS)`);
    }
    if (kind === "expert") {
      const owners = new Set(
        state.devices
          .filter((d) => d.enabled && (d.kind === "engine" || d.kind === "endpoint"))
          .map((d) => d.id),
      );
      const poolIds = new Set(devices.map((d) => d.id));
      for (const a of state.allocations) {
        if (poolIds.has(a.deviceId) && !owners.has(a.ownerId))
          throw Error(`${node}/${a.deviceId}: invalid allocation owner ${a.ownerId}`);
      }
    }
    const pools = devices.map(
      (d): RoutingPool => ({
        id: d.id,
        kind: d.kind as RoutingPool["kind"],
        capacity: d.capacityBytes ?? 0,
        reserved: d.reservedBytes ?? 0,
        owners: state.allocations
          .filter((a) => a.deviceId === d.id)
          .map((a) => ({ id: a.id, ownerId: a.ownerId, bytes: a.allocatedBytes })),
      }),
    );
    const targets = new Set([...pools.map((p) => p.id), engineDeviceId, modelDeviceId]);
    const facts: TensorNode = {
      node,
      pools,
      disabled: cards.filter((d) => !d.enabled).map((d) => d.id),
      faults: (state.faults ?? []).filter((f) => f.enabled && targets.has(f.target)),
    };
    return { facts, model: modelFacts(definition) };
  });
  const model = readTensorModel(local[0].model, kind);
  for (const item of local.slice(1)) {
    if (JSON.stringify(item.model) !== JSON.stringify(model))
      throw Error(`${item.facts.node}: conflicting model definition or revision`);
  }
  return { model, nodes: local.map((item) => item.facts) };
}

export function tensorGeometry(source: Pick<TensorSource, "model" | "settings">): TensorGeometry {
  const m = source.model.definition;
  if (m.architecture === "mla" || m.architecture === "mqa" || m.moe)
    throw Error("TP requires traditional MHA or GQA without MoE experts");
  const layers = BigInt(m.layers),
    hidden = BigInt(m.hidden);
  const attention =
    layers * 2n * hidden * (BigInt(m.heads) + BigInt(m.kvHeads)) * BigInt(m.headDim);
  const mlp = layers * 3n * hidden * BigInt(source.settings.ffn);
  const split = attention + mlp;
  const replicated = BigInt(m.parameters) - split;
  if (replicated < 0n) throw Error(`TP parameter budget exceeded by ${-replicated} parameters`);
  return {
    attention: routingSafe(attention, "TP attention parameters"),
    mlp: routingSafe(mlp, "TP MLP parameters"),
    split: routingSafe(split, "TP split parameters"),
    replicated: routingSafe(replicated, "TP replicated parameters"),
    vector: 2 * m.hidden,
  };
}

export function tensorPoolAvailable(pool: RoutingPool, faults: readonly Fault[]): number {
  const remaining = BigInt(pool.capacity) - BigInt(pool.reserved);
  const used = pool.owners.reduce((sum, owner) => sum + BigInt(owner.bytes), 0n);
  const pressure = faults.reduce(
    (sum, f) =>
      f.target === pool.id && (f.kind === "ram-pressure" || f.kind === "vram-pressure")
        ? sum + BigInt(f.bytes)
        : sum,
    0n,
  );
  const bytes = remaining - used - pressure;
  return bytes > 0n ? Number(bytes) : 0;
}

export function tensorDivisionBlockers(
  source: Pick<TensorSource, "model" | "settings">,
  p: number,
): string[] {
  const m = source.model.definition;
  if (m.architecture === "mla") throw Error("TP requires traditional attention");
  const dimensions = [
    ["hidden", m.hidden],
    ["query heads", m.heads],
    ["KV heads", m.kvHeads],
    ["FFN", source.settings.ffn],
  ] as const;
  return dimensions
    .filter(([, size]) => size % p !== 0)
    .map(([name, size]) => `${name} ${size} / ${p} remainder ${size % p}`);
}

export function tensorBudget(source: TensorSource, p: number): TensorBudget {
  if (![1, 2, 4].includes(p) || source.settings.members.length < p)
    throw Error("unsupported tensor degree");
  const geometry = tensorGeometry(source);
  const m = source.model.definition;
  if (m.architecture === "mla") throw Error("TP requires traditional attention");
  const budget: TensorBudget = {
    geometry,
    cards: [],
    pools: [],
    blockers: tensorDivisionBlockers(source, p),
  };
  const members = source.settings.members.slice(0, p);
  const { blockers, cards, pools } = budget;
  const divisible = blockers.length === 0;
  for (const node of source.nodes) {
    if (!members.some((m) => m.node === node.node)) continue;
    const facts = tensorNodeBudget(source, node);
    pools.push(...facts.pools);
    blockers.push(...facts.blockers);
  }
  for (const [rank, member] of members.entries()) {
    const node = source.nodes.find((n) => n.node === member.node);
    const gpu = node?.pools.find((pool) => pool.id === member.gpu && pool.kind === "gpu");
    if (!node || !gpu) throw Error(`${member.node}/${member.gpu}: missing GPU facts`);
    const label = `${member.node}/${member.gpu}`;
    if (
      node.disabled.includes(member.gpu) ||
      node.faults.some((f) => f.kind === "gpu-unavailable" && f.target === member.gpu)
    )
      blockers.push(`${label}: unavailable GPU`);
    if (!divisible) continue;
    const weight = 2 * (geometry.split / p + geometry.replicated);
    const kvPerSlot = m.layers * (m.kvHeads / p) * m.headDim * 4;
    const bytes = tensorPoolAvailable(gpu, node.faults);
    cards.push({
      ...member,
      rank,
      available: bytes,
      weight,
      kvPerSlot,
      activation: geometry.vector,
      scratch: p === 1 ? 0 : geometry.vector / p,
    });
    if (weight > bytes) blockers.push(`${label}: ${weight - bytes} B weight shortage`);
  }
  return budget;
}

export function tensorNodeBudget(
  source: { model: RoutingModel; settings: Pick<TensorTopology, "engine" | "bindings"> },
  node: TensorNode,
): { pools: TensorBudget["pools"]; blockers: string[] } {
  const m = source.model.definition;
  const file = virtualStorageEvidence(m.id, m.parameters, "fp16");
  const pools: TensorBudget["pools"] = [];
  const blockers: string[] = [];
  for (const pool of node.pools) {
    if (pool.kind === "gpu") continue;
    const required = pool.kind === "storage" ? file.bytes : 0;
    const bytes = tensorPoolAvailable(pool, node.faults);
    pools.push({ node: node.node, id: pool.id, kind: pool.kind, available: bytes, required });
    if (required !== null && required > bytes)
      blockers.push(`${node.node}/${pool.id}: ${required - bytes} B resident shortage`);
  }
  const binding = source.settings.bindings.find((b) => b.node === node.node);
  for (const f of node.faults) {
    if (
      f.kind === "engine-conflict" &&
      f.target === binding?.engineDeviceId &&
      f.version !== simulationEngineVersions[source.settings.engine]
    )
      blockers.push(`${node.node}: engine-conflict ${f.id}`);
    if (
      f.kind === "metadata-missing" &&
      f.target === binding?.modelDeviceId &&
      Object.hasOwn(m, f.field)
    )
      blockers.push(`${node.node}: metadata-missing ${f.field}`);
  }
  return { pools, blockers };
}
