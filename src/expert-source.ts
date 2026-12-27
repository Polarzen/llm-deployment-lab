import type { EditableNode } from "./cluster-setup.ts";
import { clusterArray, clusterFields, tuple } from "./cluster-source.ts";
import { expertParameters } from "./domain.ts";
import {
  type ExpertChoice,
  type ExpertColumn,
  type ExpertPlan,
  type ExpertSettings,
  type ExpertSource,
  expertColumns,
} from "./expert-types.ts";
import { frameworkKv } from "./inference-frameworks.ts";
import { type RoutingModel, routingInteger, routingSafe } from "./instance-routing-source.ts";
import {
  captureTensorFacts,
  readTensorModel,
  readTensorNodes,
  readTensorRequests,
  readTensorTopology,
  tensorNodeBudget,
  tensorPoolAvailable,
  tensorTopologyFields,
} from "./tensor-source.ts";
import type { TensorMember } from "./tensor-types.ts";

const rule = "expert-decode-v1";
const linkRule = "expert-exchange-v1";
const settingFields = [
  ...tensorTopologyFields,
  "window",
  "common",
  "compute",
  "merge",
  "layers",
  "manual",
  "requests",
  "overrides",
];

function readTopology(input: Record<string, unknown>) {
  const group = clusterArray(input.members, 2, 8, "members").length;
  if (group !== 2 && group !== 4 && group !== 8) throw Error("members: select 2, 4 or 8 cards");
  // At most 26 possible directions, including both host directions with a 4+4 group.
  const topology = readTensorTopology(input, { members: group, links: 26, kind: "expert" });
  if (topology.bindings.length > 4) throw Error("members: at most 4 participating nodes");
  for (const { node } of topology.bindings) {
    if (topology.members.filter((member) => member.node === node).length > 4)
      throw Error(`${node}: at most 4 participating GPUs`);
  }
  return topology;
}

function readChoices(raw: unknown, count: number, active: number, path: string): ExpertChoice[] {
  const seen = new Set<number>();
  const choices = Array.from(clusterArray(raw, active, active, path), (entry, index) => {
    const rowPath = `${path}[${index}]`;
    const c = clusterFields(entry, ["expert", "weight"], rowPath);
    const expert = routingInteger(c.expert, 0, count - 1, `${rowPath}.expert`);
    const weight = routingInteger(c.weight, 1, 10000, `${rowPath}.weight`);
    if (seen.has(expert)) throw Error(`${rowPath}.expert: duplicate expert ${expert}`);
    seen.add(expert);
    return { expert, weight };
  });
  if (choices.reduce((sum, choice) => sum + choice.weight, 0) !== 10000)
    throw Error(`${path}: weights must sum to 10000`);
  return choices;
}

function readSettings(
  input: Record<string, unknown>,
  topology: ReturnType<typeof readTopology>,
  model: RoutingModel,
): ExpertSettings {
  const definition = model.definition;
  const moe = definition.moe;
  if (!moe || (definition.architecture !== "gqa" && definition.architecture !== "mla"))
    throw Error(`${definition.id}: EP requires a GQA or MLA MoE model`);
  if (topology.modelId !== definition.id)
    throw Error("expert.settings: conflicting model identity");
  const numLayers = routingInteger(definition.layers, 1, 256, "model.layers");
  routingInteger(definition.hidden, 1, 65536, "model.hidden");
  const expertLayers = routingInteger(moe.expertLayers, 1, numLayers, "model.moe.expertLayers");
  const group = topology.members.length;
  const count = routingInteger(moe.routedExperts, group, 64, "model.moe.routedExperts");
  const active = routingInteger(
    moe.activeExperts,
    1,
    Math.min(count, 4),
    "model.moe.activeExperts",
  );
  const contextLimit = Math.min(32768, definition.maxContext);
  routingInteger(topology.context, 1, contextLimit, "context");

  const layers = Array.from(
    clusterArray(input.layers, expertLayers, expertLayers, "layers"),
    (v, i) => routingInteger(v, 1, numLayers, `layers[${i}]`),
  );
  for (let i = 1; i < layers.length; i++) {
    if (layers[i - 1] >= layers[i]) throw Error(`layers[${i}]: expected strictly increasing layer`);
  }
  const selectedLayers = new Set(layers);
  const manual = Array.from(clusterArray(input.manual, count, count, "manual"), (v, i) =>
    routingInteger(v, 0, group - 1, `manual[${i}]`),
  );
  if (new Set(manual).size !== group) throw Error("manual: every Rank needs at least one expert");

  const rows = Array.from(clusterArray(input.requests, 1, 16, "requests"), (raw, i) =>
    clusterFields(
      raw,
      ["id", "arrivalStep", "inputTokens", "outputTokens", "home", "choices"],
      `requests[${i}]`,
    ),
  );
  const base = readTensorRequests(
    rows.map(({ id, arrivalStep, inputTokens, outputTokens }) => ({
      id,
      arrivalStep,
      inputTokens,
      outputTokens,
    })),
  );
  const physical = new Set(topology.members.map((m) => tuple(m.node, m.gpu)));
  const requests = base.map((r, i) => {
    if (r.inputTokens + r.outputTokens > contextLimit)
      throw Error(`requests[${i}] (${r.id}): exceeds model context limit`);
    const path = `requests[${i}].home`;
    const { node, gpu } = clusterFields(rows[i].home, ["node", "gpu"], path);
    if (typeof node !== "string" || typeof gpu !== "string" || !physical.has(tuple(node, gpu)))
      throw Error(`${path}: expected participating physical card`);
    return {
      ...r,
      home: { node, gpu },
      choices: readChoices(rows[i].choices, count, active, `requests[${i}].choices`),
    };
  });
  const byId = new Map(requests.map((r) => [r.id, r]));
  const overrideKeys = new Set<string>();
  const overrides = Array.from(clusterArray(input.overrides, 0, 256, "overrides"), (raw, i) => {
    const path = `overrides[${i}]`;
    const row = clusterFields(raw, ["request", "token", "layer", "choices"], path);
    const request = typeof row.request === "string" ? byId.get(row.request) : undefined;
    if (!request) throw Error(`${path}.request: unknown request`);
    const token = routingInteger(row.token, 1, request.outputTokens, `${path}.token`);
    const layer = routingInteger(row.layer, 1, numLayers, `${path}.layer`);
    if (!selectedLayers.has(layer)) throw Error(`${path}.layer: expected an expert layer`);
    const key = overrideKey(request.id, token, layer);
    if (overrideKeys.has(key)) throw Error(`${path}: duplicate override ${key}`);
    overrideKeys.add(key);
    return {
      request: request.id,
      token,
      layer,
      choices: readChoices(row.choices, count, active, `${path}.choices`),
    };
  });

  return {
    ...topology,
    window: routingInteger(input.window, 1, 8, "window"),
    common: routingInteger(input.common, 1, 4096, "common"),
    compute: routingInteger(input.compute, 1, 4096, "compute"),
    merge: routingInteger(input.merge, 1, 4096, "merge"),
    layers,
    manual,
    requests,
    overrides,
  };
}

function assemble(
  model: RoutingModel,
  input: Record<string, unknown>,
  topology: ReturnType<typeof readTopology>,
  nodes: unknown,
): ExpertSource {
  const settings = readSettings(input, topology, model);
  const source = {
    rule,
    linkRule,
    model,
    settings,
    nodes: readTensorNodes(nodes, settings),
  } satisfies ExpertSource;
  const weight = 2n * BigInt(model.definition.parameters);
  routingSafe(weight, `expert FP16 weight (${weight} B)`);
  requestBudgets(source);
  const bound = clockBound(source);
  for (const fault of settings.offline)
    routingInteger(fault.step, 0, bound, `${fault.node}/${fault.gpu ?? "*"}.offline.step`);
  return source;
}

export function readExpertSource(raw: unknown): ExpertSource {
  const input = clusterFields(raw, ["rule", "linkRule", "model", "settings", "nodes"], "expert");
  if (input.rule !== rule || input.linkRule !== linkRule)
    throw Error("unsupported expert or expert exchange rule");
  const settings = clusterFields(input.settings, settingFields, "expert.settings");
  return assemble(
    readTensorModel(input.model, "expert"),
    settings,
    readTopology(settings),
    input.nodes,
  );
}

export function captureExpert(nodes: readonly EditableNode[], input: ExpertSettings): ExpertSource {
  const settings = clusterFields(input, settingFields, "expert.settings");
  const topology = readTopology(settings);
  const facts = captureTensorFacts(nodes, topology, "expert");
  return assemble(facts.model, settings, topology, facts.nodes);
}

export function expertDirection(from: TensorMember, to: TensorMember): string {
  const local = from.node === to.node;
  return JSON.stringify([from.node, local ? from.gpu : null, to.node, local ? to.gpu : null]);
}

export function expertOwners(
  column: ExpertColumn,
  count: number,
  group: number,
  manual: number[],
): number[] {
  if (column === "manual") return manual.slice();
  const owners = Array<number>(count).fill(-1);
  if (column === "round-robin") return owners.map((_, expert) => expert % group);
  if (column === "linear") {
    for (let rank = 0; rank < group; rank++)
      owners.fill(
        rank,
        Math.floor((rank * count) / group),
        Math.floor(((rank + 1) * count) / group),
      );
  }
  return owners;
}

function overrideKey(request: string, token: number, layer: number) {
  return `${request}/${token}/${layer}`;
}

function clockBound(source: ExpertSource) {
  const {
    settings,
    model: { definition },
  } = source;
  const enabled = settings.links.filter((link) => link.enabled);
  const maxLatency = enabled.length ? Math.max(...enabled.map((link) => link.latency)) : 64;
  const minBandwidth = enabled.length ? Math.min(...enabled.map((link) => link.bandwidth)) : 1;
  const multiplier = BigInt(Math.max(...settings.members.map((m) => m.multiplier)));
  const lastArrival = BigInt(Math.max(...settings.requests.map((r) => r.arrivalStep)));
  const outputs = settings.requests.reduce((sum, r) => sum + BigInt(r.outputTokens), 0n);
  const layers = BigInt(definition.layers);
  const expertLayers = BigInt(settings.layers.length);
  const active = BigInt(settings.requests[0].choices.length);
  const bandwidth = BigInt(minBandwidth);
  const transfer =
    BigInt(maxLatency) + (2n * BigInt(definition.hidden) + bandwidth - 1n) / bandwidth;
  const common = layers * BigInt(settings.common) * multiplier;
  const extra =
    expertLayers *
    (active * BigInt(settings.compute) * multiplier +
      BigInt(settings.merge) * multiplier +
      2n * active * transfer);
  return routingSafe(lastArrival + outputs * (common + extra), "expert clock bound");
}

function requestBudgets(source: ExpertSource) {
  const {
    settings,
    model: { definition },
  } = source;
  const vector = 2 * definition.hidden;
  const requests = settings.requests.map((r) => {
    const home = settings.members.findIndex((m) => m.node === r.home.node && m.gpu === r.home.gpu);
    const bytes = BigInt(r.choices.length + 1) * BigInt(vector);
    let kv: ReturnType<typeof frameworkKv>;
    try {
      kv = frameworkKv(
        settings.engine,
        { context: r.inputTokens + r.outputTokens, parallel: 1 },
        definition,
      );
    } catch (error) {
      throw Error(
        `${r.id}: KV reservation: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const footprint = BigInt(kv.kvBytes) + bytes;
    return {
      id: r.id,
      home,
      slots: kv.slots,
      bytes: routingSafe(footprint, `${r.id}.working bytes (${footprint} B)`),
      kvPerSlot: kv.bytesPerTokenPerSequence,
    };
  });
  return {
    vector,
    kvPerSlot: requests[0].kvPerSlot,
    requests: requests.map(({ id, home, slots, bytes }) => ({ id, home, slots, bytes })),
  };
}

function directionBlockers(
  settings: ExpertSettings,
  owners: readonly number[],
  requests: ExpertPlan["requests"],
  overrides: ReadonlyMap<string, ExpertChoice[]>,
  enabled: ReadonlySet<string>,
): string[] {
  const blockers = new Map<string, string>();
  const directions = settings.members.map((from) =>
    settings.members.map((to) => expertDirection(from, to)),
  );
  if (directions.every((row, from) => row.every((key, to) => from === to || enabled.has(key))))
    return [];
  for (const [index, request] of settings.requests.entries()) {
    const home = requests[index].home;
    for (let token = 1; token <= request.outputTokens; token++) {
      for (const layer of settings.layers) {
        const choices = overrides.get(overrideKey(request.id, token, layer)) ?? request.choices;
        for (const [choiceOrder, choice] of choices.entries()) {
          const owner = owners[choice.expert];
          if (home === owner) continue;
          const outbound = directions[home][owner];
          const inbound = directions[owner][home];
          const needsDispatch = !enabled.has(outbound) && !blockers.has(outbound);
          const needsCombine = !enabled.has(inbound) && !blockers.has(inbound);
          if (!needsDispatch && !needsCombine) continue;
          const where = `request ${request.id}, token ${token}, layer ${layer}, choice ${choiceOrder + 1}`;
          if (needsDispatch)
            blockers.set(outbound, `Missing enabled direction ${outbound} (dispatch, ${where})`);
          if (needsCombine)
            blockers.set(inbound, `Missing enabled direction ${inbound} (combine, ${where})`);
        }
      }
    }
  }
  return [...blockers.values()];
}

export function expertPlans(
  source: ExpertSource,
  layout?: { hosted: readonly (readonly number[])[]; blockers: readonly string[] },
): ExpertPlan[] {
  const {
    settings,
    model: { definition },
  } = source;
  const experts = expertParameters(definition);
  if (!experts) throw Error("EP requires a MoE model");
  const group = settings.members.length;
  const count = experts.routedExperts;
  const full = Array.from({ length: count }, (_, i) => i);
  const { vector, kvPerSlot, requests } = requestBudgets(source);
  const buffer = settings.window * experts.activeExperts * vector;
  const expertWeight = BigInt(experts.expertLayers) * BigInt(experts.parametersPerExpert);
  const bound = clockBound(source);
  const nodes = new Map(source.nodes.map((node) => [node.node, node]));
  const nodeBudgets = source.nodes.map((node) => tensorNodeBudget(source, node));
  const overrides = new Map(
    settings.overrides.map((o) => [overrideKey(o.request, o.token, o.layer), o.choices]),
  );
  const enabled = new Set(
    settings.links
      .filter((link) => link.enabled)
      .map((link) => JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu])),
  );

  const columns = layout ? (["manual"] as const) : expertColumns;
  return columns.map((column) => {
    const owners = expertOwners(column, count, group, settings.manual);
    const blockers = layout
      ? [...layout.blockers]
      : column === "replica"
        ? []
        : directionBlockers(settings, owners, requests, overrides, enabled);
    const pools = nodeBudgets.flatMap((node) => {
      blockers.push(...node.blockers);
      return node.pools.map((pool) => ({ ...pool }));
    });
    const cards = settings.members.map((member, rank) => {
      const label = `Rank ${rank} (${member.node}/${member.gpu})`;
      const node = nodes.get(member.node);
      const gpu = node?.pools.find((pool) => pool.kind === "gpu" && pool.id === member.gpu);
      if (!node || !gpu) throw Error(`${label}: missing GPU facts`);
      if (
        node.disabled.includes(member.gpu) ||
        node.faults.some((f) => f.kind === "gpu-unavailable" && f.target === member.gpu)
      )
        blockers.push(`${label}: unavailable GPU`);

      const hosted = layout
        ? [...layout.hosted[rank]]
        : full.filter((expert) => column === "replica" || owners[expert] === rank);
      const weight = 2n * (BigInt(experts.common) + BigInt(hosted.length) * expertWeight);
      const available = tensorPoolAvailable(gpu, node.faults);
      const shortage = weight + BigInt(buffer) - BigInt(available);
      if (shortage > 0n) blockers.push(`${label}: ${shortage} B resident shortage`);
      return {
        ...member,
        rank,
        available,
        experts: hosted,
        weight: routingSafe(weight, `${label}.weight (${weight} B)`),
        kvPerSlot,
        buffer,
      };
    });
    return {
      column,
      cards,
      pools,
      blockers,
      bound,
      vector,
      requests: requests.map((r) => ({ ...r })),
    };
  });
}
