import type { EditableNode } from "./cluster-setup.ts";
import {
  type ClusterLink,
  clusterArray,
  clusterFields,
  directLinkRule,
  transferDuration,
  transferredBytes,
  tuple,
} from "./cluster-source.ts";
import { assertSettings, type DeploymentSettings } from "./deployment.ts";
import { resolveDeployment } from "./deployment-binding.ts";
import { type Config, parseModel, weightBytes } from "./domain.ts";
import { checkFault, type Fault, faultLimit } from "./faults.ts";
import { type GpuShard, gpuPlacementRule } from "./gpu-sharding.ts";
import {
  frameworkKv,
  isNewEngine,
  type NewEngine,
  simulationEngineVersions,
} from "./inference-frameworks.ts";
import {
  modelFacts,
  type RoutingModel,
  type RoutingPool,
  routingInteger,
  routingSafe,
} from "./instance-routing-source.ts";
import { workspaceModels } from "./model-registry.ts";
import { virtualStorageEvidence } from "./resource-evidence.ts";
import type { Device } from "./workspace.ts";

export const pipelineRule = "pipeline-decode-v1" as const;
export const pipelineMaxStep = 405020672;
const max = Number.MAX_SAFE_INTEGER;
export type PipelineRequest = {
  id: string;
  arrivalStep: number;
  inputTokens: number;
  outputTokens: number;
};
export type PipelineFault = { node: string; step: number };
export type StageSelection = {
  node: string;
  engineDeviceId: string;
  modelDeviceId: string;
  shards: GpuShard[];
  stepsPerLayer: number;
};
export type PipelineStage = StageSelection & {
  model: RoutingModel;
  pools: RoutingPool[];
  faults: Fault[];
};
export type PipelineSource = {
  rule: typeof pipelineRule;
  linkRule: typeof directLinkRule;
  engine: NewEngine;
  model: RoutingModel;
  context: number;
  window: number;
  stages: PipelineStage[];
  links: ClusterLink[];
  requests: PipelineRequest[];
  offline: PipelineFault[];
};
const id = (x: unknown, path: string, device = false) => {
  if (
    typeof x !== "string" ||
    !(device ? /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/ : /^[A-Za-z0-9_-]{1,32}$/).test(x)
  )
    throw Error(path + ": invalid ID");
  return x;
};
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const aa = a as Record<string, unknown>,
    bb = b as Record<string, unknown>;
  return (
    Object.keys(aa).length === Object.keys(bb).length &&
    Object.keys(aa).every((k) => Object.hasOwn(bb, k) && same(aa[k], bb[k]))
  );
};
function readModel(v: unknown): RoutingModel {
  const r = clusterFields(v, ["definition", "revision"], "pipeline model");
  const d = r.definition as { id?: unknown };
  if (
    !d ||
    typeof d.id !== "string" ||
    !/^[a-z0-9][a-z0-9.:-]{0,79}$/.test(d.id) ||
    d.id.includes("..")
  )
    throw Error("model ID");
  const m = modelFacts(workspaceModels.find((x) => x.id === d.id) ?? parseModel(d));
  if (!same(r, m)) throw Error("model definition or revision differs");
  routingInteger(m.definition.layers, 2, 256, "model.layers");
  routingInteger(m.definition.hidden, 1, 65536, "model.hidden");
  return m;
}
const modelConfig = (s: Pick<PipelineSource, "model" | "context">): Config => ({
  hardware: {
    cpu: "Virtual CPU",
    gpu: "Virtual GPU",
    ram: 0,
    vram: 0,
    storage: null,
    os: "Virtual OS",
  },
  model: s.model.definition.id,
  context: s.context,
  parallel: 1,
  precision: "fp16",
  gpuLayers: s.model.definition.layers,
  sharedPrefixTokens: 0,
});
export function globalLayerCost(total: number, start: number, end: number, layers: number): number {
  routingInteger(total, 0, max, "total");
  routingInteger(layers, 1, 256, "layers");
  routingInteger(start, 0, layers - 1, "start");
  routingInteger(end, start + 1, layers, "end");
  return routingSafe(
    (BigInt(total) * BigInt(end)) / BigInt(layers) -
      (BigInt(total) * BigInt(start)) / BigInt(layers),
    "layer cost",
  );
}
export function equalPipelineLayers(layers: number, count: number): number[] {
  routingInteger(layers, 1, 256, "layers");
  routingInteger(count, 1, Math.min(4, layers), "count");
  return Array.from(
    { length: count },
    (_, i) => Math.floor(layers / count) + (i < layers % count ? 1 : 0),
  );
}
/** Resolve the actual local topology using this stage's layer count, without constructing or allocating a complete local replica. */
export function capturePipelineStage(
  node: EditableNode,
  selection: StageSelection,
  modelId: string,
  engine: NewEngine,
  context: number,
): PipelineStage {
  const s = node.workspace.snapshot;
  if (node.id !== selection.node) throw Error("stage node mismatch");
  if (s.deployment && s.deployment.status !== "idle")
    throw Error(node.id + ": stop formal deployment");
  if (s.allocations.some((a) => a.ownerId === selection.engineDeviceId))
    throw Error(node.id + ": residual selected engine allocation");
  if (
    s.connections.filter((e) => e.kind === "LOADS" && e.from === selection.engineDeviceId)
      .length !== 1
  )
    throw Error(node.id + ": LOADS requires exactly one binding");
  const model = [...workspaceModels, ...s.customModels].find((m) => m.id === modelId);
  if (!model) throw Error(node.id + ": model definition missing");
  const plan: DeploymentSettings = {
    engineDeviceId: selection.engineDeviceId,
    modelDeviceId: selection.modelDeviceId,
    model: modelId,
    engine,
    context,
    parallel: 1,
    precision: "fp16",
    sharedPrefixTokens: 0,
    gpuLayers: selection.shards.reduce((a, b) => a + b.layers, 0),
    gpuPlacement: { rule: gpuPlacementRule, shards: selection.shards },
  };
  // Framework configuration is checked against the global logical model only. Local binding uses the partial plan above.
  const { gpuPlacement: _placement, ...logical } = plan;
  assertSettings({ ...logical, gpuLayers: model.layers }, s.customModels, s.resourceProfile);
  const binding = resolveDeployment(s, plan);
  if (!binding.ok) throw Error(node.id + ": " + binding.issue.message);
  const devices = [...binding.selectedGpus.map((x) => x.device), binding.ram, ...binding.storage];
  const pools = devices.map((d) => ({
    id: d.id,
    kind: d.kind as RoutingPool["kind"],
    capacity: d.capacityBytes ?? 0,
    reserved: d.reservedBytes ?? 0,
    owners: s.allocations
      .filter((a) => a.deviceId === d.id)
      .map((a) => ({ id: a.id, ownerId: a.ownerId, bytes: a.allocatedBytes })),
  }));
  const targets = new Set([
    ...devices.map((d) => d.id),
    selection.engineDeviceId,
    selection.modelDeviceId,
  ]);
  return {
    ...structuredClone(selection),
    model: modelFacts(model),
    pools,
    faults: structuredClone((s.faults ?? []).filter((f) => f.enabled && targets.has(f.target))),
  };
}
export function readPipelineSource(value: unknown): PipelineSource {
  const r = clusterFields(
    value,
    [
      "rule",
      "linkRule",
      "engine",
      "model",
      "context",
      "window",
      "stages",
      "links",
      "requests",
      "offline",
    ],
    "pipeline",
  );
  if (r.rule !== pipelineRule || r.linkRule !== directLinkRule || !isNewEngine(r.engine))
    throw Error("unsupported pipeline rule/framework");
  const engine = r.engine,
    model = readModel(r.model),
    L = model.definition.layers;
  const context = routingInteger(
    r.context,
    1,
    Math.min(32768, model.definition.maxContext),
    "context",
  );
  const window = routingInteger(r.window, 1, 8, "window");
  const nodes = new Set<string>();
  let total = 0;
  const stages = clusterArray(r.stages, 2, Math.min(4, L), "stages").map(
    (raw, i): PipelineStage => {
      const s = clusterFields(
        raw,
        [
          "node",
          "engineDeviceId",
          "modelDeviceId",
          "shards",
          "stepsPerLayer",
          "model",
          "pools",
          "faults",
        ],
        "stage " + i,
      );
      const node = id(s.node, "stage.node");
      if (nodes.has(node)) throw Error(node + ": duplicate stage");
      nodes.add(node);
      const engineDeviceId = id(s.engineDeviceId, node + ".engine", true),
        modelDeviceId = id(s.modelDeviceId, node + ".model", true);
      if (engineDeviceId === modelDeviceId) throw Error(node + ": conflicting bindings");
      const localModel = readModel(s.model);
      if (!same(localModel, model)) throw Error(node + ": conflicting model definition");
      const stepsPerLayer = routingInteger(s.stepsPerLayer, 1, 8, node + ".u");
      const seen = new Set<string>();
      const shards = clusterArray(s.shards, 1, 4, node + ".shards").map((raw) => {
        const x = clusterFields(raw, ["deviceId", "layers"], "shard");
        const deviceId = id(x.deviceId, node + ".gpu", true);
        if (seen.has(deviceId)) throw Error(node + ": duplicate GPU " + deviceId);
        seen.add(deviceId);
        const layers = routingInteger(x.layers, 1, L, node + ".layers");
        total += layers;
        return { deviceId, layers };
      });
      const ids = new Set([engineDeviceId, modelDeviceId]),
        owners = new Set<string>();
      const pools = clusterArray(s.pools, 2, 6, node + ".pools").map((raw): RoutingPool => {
        const p = clusterFields(raw, ["id", "kind", "capacity", "reserved", "owners"], "pool");
        const key = id(p.id, "pool.id", true);
        if (ids.has(key)) throw Error(node + ": duplicate device " + key);
        ids.add(key);
        if (p.kind !== "gpu" && p.kind !== "ram" && p.kind !== "storage")
          throw Error(node + ": pool kind");
        if (p.kind === "gpu" && !seen.has(key)) throw Error(node + ": unselected GPU " + key);
        return {
          id: key,
          kind: p.kind,
          capacity: routingInteger(p.capacity, 0, max, key + ".capacity"),
          reserved: routingInteger(p.reserved, 0, max, key + ".reserved"),
          owners: clusterArray(p.owners, 0, 512, key + ".owners").map((raw) => {
            const a = clusterFields(raw, ["id", "ownerId", "bytes"], "owner");
            const aid = id(a.id, "owner.id", true),
              ownerId = id(a.ownerId, "owner.ownerId", true);
            if (owners.has(aid) || ownerId === engineDeviceId)
              throw Error(node + ": duplicate/residual allocation");
            owners.add(aid);
            return { id: aid, ownerId, bytes: routingInteger(a.bytes, 0, max, "owner.bytes") };
          }),
        };
      });
      if (
        pools.filter((p) => p.kind === "ram").length !== 1 ||
        pools.filter((p) => p.kind === "storage").length > 1 ||
        pools.filter((p) => p.kind === "gpu").length !== shards.length ||
        shards.some((sh) => !pools.some((p) => p.id === sh.deviceId && p.kind === "gpu"))
      )
        throw Error(node + ": invalid local pool topology");
      const devices: Device[] = [
        ...pools.map((p) => ({ id: p.id, kind: p.kind, name: p.id, enabled: true })),
        { id: engineDeviceId, name: engineDeviceId, kind: "engine", enabled: true },
        { id: modelDeviceId, name: modelDeviceId, kind: "model", enabled: true },
      ];
      const faultIds = new Set<string>();
      const faults = clusterArray(s.faults, 0, faultLimit, node + ".faults").map((raw) => {
        const f = raw as Fault;
        checkFault(f, devices);
        if (!f.enabled || faultIds.has(f.id)) throw Error(node + ": invalid fault");
        faultIds.add(f.id);
        return structuredClone(f);
      });
      return {
        node,
        engineDeviceId,
        modelDeviceId,
        shards,
        stepsPerLayer,
        model: localModel,
        pools,
        faults,
      };
    },
  );
  const first = stages[0];
  assertSettings(
    {
      engineDeviceId: first.engineDeviceId,
      modelDeviceId: first.modelDeviceId,
      engine,
      model: model.definition.id,
      context,
      parallel: 1,
      precision: "fp16",
      sharedPrefixTokens: 0,
      gpuLayers: L,
    },
    workspaceModels.some((m) => m.id === model.definition.id) ? [] : [model.definition],
  );
  if (total !== L) throw Error("global layer coverage " + total + " / " + L);
  const directions = new Set<string>();
  const links = clusterArray(r.links, 0, 12, "links").map((raw) => {
    const l = clusterFields(raw, ["from", "to", "enabled", "bandwidth", "latency"], "direction");
    const from = id(l.from, "from"),
      to = id(l.to, "to"),
      key = tuple(from, to);
    if (
      from === to ||
      !nodes.has(from) ||
      !nodes.has(to) ||
      directions.has(key) ||
      typeof l.enabled !== "boolean"
    )
      throw Error("invalid or duplicate direction " + from + "→" + to);
    directions.add(key);
    return {
      from,
      to,
      enabled: l.enabled,
      bandwidth: routingInteger(l.bandwidth, 1, 1048576, key + ".bandwidth"),
      latency: routingInteger(l.latency, 0, 64, key + ".latency"),
    };
  });
  for (let i = 0; i < stages.length; i++) {
    const from = stages[i].node,
      to = stages[(i + 1) % stages.length].node;
    if (!links.some((l) => l.from === from && l.to === to && l.enabled))
      throw Error("missing/disabled required direction " + from + "→" + to);
  }
  const requestIds = new Set<string>();
  let output = 0;
  const requests = clusterArray(r.requests, 1, 32, "requests").map((raw) => {
    const q = clusterFields(raw, ["id", "arrivalStep", "inputTokens", "outputTokens"], "request");
    const key = id(q.id, "request.id");
    if (requestIds.has(key)) throw Error("duplicate request " + key);
    requestIds.add(key);
    const arrivalStep = routingInteger(q.arrivalStep, 0, 4096, key + ".arrival"),
      inputTokens = routingInteger(q.inputTokens, 1, 32767, key + ".input"),
      outputTokens = routingInteger(q.outputTokens, 1, 512, key + ".output");
    if (inputTokens + outputTokens > Math.min(model.definition.maxContext, 32768))
      throw Error(key + ": model context exceeded");
    output += outputTokens;
    return { id: key, arrivalStep, inputTokens, outputTokens };
  });
  if (output > 1024) throw Error("total output limit 1024");
  const partial = {
    rule: pipelineRule,
    linkRule: directLinkRule,
    engine,
    model,
    context,
    window,
    stages,
    links,
    requests,
    offline: [],
  } satisfies PipelineSource;
  const bound = pipelineTiming(partial).bound;
  const failures = new Set<string>();
  const offline = clusterArray(r.offline, 0, 4, "offline").map((raw) => {
    const f = clusterFields(raw, ["node", "step"], "offline"),
      node = id(f.node, "offline.node");
    if (!nodes.has(node) || failures.has(node)) throw Error("invalid offline node " + node);
    failures.add(node);
    return { node, step: routingInteger(f.step, 0, bound, node + ".offline.step") };
  });
  return { ...partial, offline };
}
export function pipelineTiming(s: PipelineSource) {
  const bytes = 2 * s.model.definition.hidden;
  const directions = s.stages.map((x, i) => {
    const to = s.stages[(i + 1) % s.stages.length].node;
    const link = s.links.find((l) => l.from === x.node && l.to === to && l.enabled);
    if (!link) throw Error("missing direction " + x.node + "→" + to);
    const payload = i === s.stages.length - 1 ? 4 : bytes;
    return { ...link, payload, steps: transferDuration(payload, link) };
  });
  const compute = s.stages.map((x) => x.shards.reduce((a, b) => a + b.layers, 0) * x.stepsPerLayer);
  const service = compute.reduce((a, b) => a + b, 0) + directions.reduce((a, b) => a + b.steps, 0);
  const bound =
    Math.max(...s.requests.map((x) => x.arrivalStep)) +
    s.requests.reduce((a, b) => a + b.outputTokens, 0) * service;
  if (bound > pipelineMaxStep) throw Error("pipeline clock bound");
  return { bytes, directions, compute, service, bound };
}
export type PipelineCard = {
  node: string;
  device: string;
  start: number;
  end: number;
  weight: number;
  perSlot: number;
  buffer: number;
  available: number | null;
  capacity: number;
  reserved: number;
  other: number;
  pressure: number;
};
export function derivePipeline(raw: unknown) {
  const source = readPipelineSource(raw),
    m = source.model.definition,
    timing = pipelineTiming(source);
  const weights = weightBytes(modelConfig(source), m),
    perSlot = frameworkKv(source.engine, { context: 1, parallel: 1 }, m).bytesPerTokenPerSequence;
  const cards: PipelineCard[] = [],
    issues: string[] = [];
  let start = 0;
  const stages = source.stages.map((s, i) => {
    const begin = start;
    const bills = s.pools.map((p) => {
      const other = routingSafe(
        p.owners.reduce((a, b) => a + BigInt(b.bytes), 0n),
        "external",
      );
      const pressure = routingSafe(
        s.faults
          .filter(
            (f) => f.target === p.id && (f.kind === "ram-pressure" || f.kind === "vram-pressure"),
          )
          .reduce((a, f) => a + BigInt("bytes" in f ? f.bytes : 0), 0n),
        "pressure",
      );
      const budget = BigInt(p.capacity) - BigInt(p.reserved) - BigInt(other) - BigInt(pressure);
      const available = s.faults.some((f) => f.target === p.id && f.kind === "gpu-unavailable")
        ? null
        : routingSafe(budget > 0n ? budget : 0n, "available");
      const file = p.kind === "storage" ? virtualStorageEvidence(m.id, m.parameters, "fp16") : null;
      return {
        ...p,
        other,
        pressure,
        available,
        required: file?.bytes ?? 0,
        unknown: p.kind === "storage" && file?.bytes === null,
      };
    });
    s.shards.forEach((sh, j) => {
      const end = start + sh.layers,
        b = bills.find((p) => p.id === sh.deviceId);
      if (!b) throw Error("missing pool");
      const w = globalLayerCost(weights, start, end, m.layers),
        k = globalLayerCost(perSlot, start, end, m.layers);
      b.required = w;
      cards.push({
        node: s.node,
        device: sh.deviceId,
        start,
        end,
        weight: w,
        perSlot: k,
        buffer: j === 0 ? timing.bytes : 0,
        available: b.available,
        capacity: b.capacity,
        reserved: b.reserved,
        other: b.other,
        pressure: b.pressure,
      });
      start = end;
    });
    for (const b of bills)
      if (b.available === null || b.required > b.available)
        issues.push(
          s.node +
            "/" +
            b.id +
            ": resident " +
            (b.available === null ? "unavailable" : b.required - b.available + " B shortage"),
        );
    for (const f of s.faults) {
      if (
        f.kind === "engine-conflict" &&
        f.target === s.engineDeviceId &&
        f.version !== simulationEngineVersions[source.engine]
      )
        issues.push(s.node + ": engine-conflict " + f.id);
      if (
        f.kind === "metadata-missing" &&
        f.target === s.modelDeviceId &&
        Object.hasOwn(m, f.field)
      )
        issues.push(s.node + ": metadata-missing " + f.field);
    }
    return {
      node: s.node,
      start: begin,
      end: start,
      steps: timing.compute[i],
      bills,
      scope:
        bills.some((b) => b.kind === "storage") && !bills.some((b) => b.unknown)
          ? "modeled-pools"
          : "memory-only",
    };
  });
  if (
    cards.reduce((n, c) => n + BigInt(c.weight), 0n) !== BigInt(weights) ||
    cards.reduce((n, c) => n + BigInt(c.perSlot), 0n) !== BigInt(perSlot)
  )
    throw Error("global byte conservation");
  return { source, timing, weights, perSlot, stages, cards, issues, ok: issues.length === 0 };
}
export function capturePipeline(
  nodes: readonly EditableNode[],
  selections: readonly StageSelection[],
  modelId: string,
  engine: NewEngine,
  context: number,
  window: number,
  links: readonly ClusterLink[],
  requests: readonly PipelineRequest[],
  offline: readonly PipelineFault[],
): PipelineSource {
  const stages = selections.map((s) => {
    const n = nodes.find((n) => n.id === s.node);
    if (!n) throw Error(s.node + ": missing node");
    return capturePipelineStage(n, s, modelId, engine, context);
  });
  if (!stages[0]) throw Error("missing stage");
  return readPipelineSource({
    rule: pipelineRule,
    linkRule: directLinkRule,
    engine,
    model: stages[0].model,
    context,
    window,
    stages,
    links,
    requests,
    offline,
  });
}
export { transferredBytes };
