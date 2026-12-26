import type { EditableNode } from "./cluster-setup.ts";
import { clusterArray, clusterFields, directLinkRule } from "./cluster-source.ts";
import type { HybridColumn, HybridPlan, HybridSettings, HybridSource } from "./hybrid-types.ts";
import { routingInteger, routingSafe } from "./instance-routing-source.ts";
import {
  captureTensorFacts,
  readTensorInputs,
  readTensorModel,
  readTensorNodes,
  tensorDivisionBlockers,
  tensorGeometry,
  tensorNodeBudget,
  tensorPoolAvailable,
  tensorSettingFields,
} from "./tensor-source.ts";
import type { TensorLink, TensorMember } from "./tensor-types.ts";

const hybridRule = "hybrid-decode-v1";
const ringRule = "ring-collective-v1";
const maxNodes = 4;
const maxCardsPerNode = 4;
const maxLinks = maxNodes * (maxCardsPerNode * (maxCardsPerNode - 1) + maxNodes - 1);
const maxStep = 26_994_598_144;

function readSettings(raw: unknown): HybridSettings {
  const s = clusterFields(
    raw,
    [...tensorSettingFields, "layers", "degree", "window", "ffnSource"],
    "hybrid.settings",
  );
  if (s.degree !== 2 && s.degree !== 4) throw Error("degree: expected 2 or 4");
  if (s.ffnSource !== "manual" && s.ffnSource !== "teaching")
    throw Error("ffnSource: expected manual or teaching");
  const layers = Array.from(clusterArray(s.layers, 2, 4, "layers"), (value, stage) =>
    routingInteger(value, 1, 256, `stage ${stage}.layers`),
  );
  const settings = readTensorInputs(s, { members: layers.length * s.degree, links: maxLinks });
  if (settings.bindings.length > maxNodes) throw Error("nodes: at most 4 participating nodes");
  for (const { node } of settings.bindings) {
    if (settings.members.filter((member) => member.node === node).length > maxCardsPerNode)
      throw Error(`${node}: at most 4 participating GPUs`);
  }
  if (s.ffnSource === "teaching") {
    const width = settings.modelId === "gqa" ? 6656 : settings.modelId === "dense" ? 4608 : null;
    if (settings.ffn !== width)
      throw Error("ffn: expected the model's teaching width or manual source");
  }
  return {
    ...settings,
    layers,
    degree: s.degree,
    window: routingInteger(s.window, 1, 8, "window"),
    ffnSource: s.ffnSource,
  };
}

function assemble(
  model: HybridSource["model"],
  settings: HybridSettings,
  nodes: unknown,
): HybridSource {
  const definition = model.definition;
  if (settings.modelId !== definition.id)
    throw Error("hybrid.settings: conflicting model identity");
  if (settings.layers.reduce((total, count) => total + count, 0) !== definition.layers)
    throw Error(`layers: stage layer counts must cover all ${definition.layers} model layers`);
  const maxContext = Math.min(32768, definition.maxContext);
  if (settings.context > maxContext) throw Error("context: exceeds model limit");
  for (const row of settings.requests) {
    if (row.inputTokens + row.outputTokens > maxContext)
      throw Error(`${row.id}: request exceeds model context limit`);
  }
  const source: HybridSource = {
    rule: hybridRule,
    ringRule,
    linkRule: directLinkRule,
    model,
    settings,
    nodes: readTensorNodes(nodes, settings),
  };
  tensorGeometry(source);
  routingSafe(2n * BigInt(definition.parameters), "hybrid model weight bytes");

  if (settings.offline.length) {
    const bounds = hybridPlans(source).flatMap(({ bound }) => (bound === null ? [] : [bound]));
    if (!bounds.length) throw Error("offline.step: no column has a derivable clock bound");
    const bound = Math.max(...bounds);
    for (const fault of settings.offline)
      routingInteger(fault.step, 0, bound, `${fault.node}/${fault.gpu ?? "*"}.offline.step`);
  }
  return source;
}

export function readHybridSource(raw: unknown): HybridSource {
  const s = clusterFields(
    raw,
    ["rule", "ringRule", "linkRule", "model", "settings", "nodes"],
    "hybrid",
  );
  if (s.rule !== hybridRule || s.ringRule !== ringRule || s.linkRule !== directLinkRule)
    throw Error("unsupported hybrid, ring, or link rule");
  return assemble(readTensorModel(s.model), readSettings(s.settings), s.nodes);
}

export function captureHybrid(nodes: readonly EditableNode[], input: HybridSettings): HybridSource {
  const settings = readSettings(input);
  const facts = captureTensorFacts(nodes, settings);
  return assemble(facts.model, settings, facts.nodes);
}

export function hybridDirection(a: TensorMember, b: TensorMember): string {
  const sameNode = a.node === b.node;
  return JSON.stringify([a.node, sameNode ? a.gpu : null, b.node, sameNode ? b.gpu : null]);
}

function linkDirection(link: TensorLink): string {
  return JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu]);
}

function planBound(
  source: HybridSource,
  plan: HybridPlan,
  links: ReadonlyMap<string, TensorLink>,
  divisible: boolean,
): number | null {
  const { members, attention, feedForward, requests } = source.settings;
  const { degree, layers, geometry, blockers } = plan;
  const vector = geometry.vector;
  const chunk = divisible ? vector / degree : 0;
  const firstBlocker = blockers.length;
  const service = (sender: number, receiver: number, bytes: number, reason: string) => {
    const direction = hybridDirection(members[sender], members[receiver]);
    const link = links.get(direction);
    if (link) return divisible ? BigInt(link.latency + Math.ceil(bytes / link.bandwidth)) : 0n;
    blockers.push(`Missing enabled direction ${direction} (${reason})`);
    return 0n;
  };

  let tokenSteps = 0n;
  for (const [stage, count] of layers.entries()) {
    const offset = stage * degree;
    const slowest = Math.max(...members.slice(offset, offset + degree).map((m) => m.multiplier));
    const compute = (Math.ceil(attention / degree) + Math.ceil(feedForward / degree)) * slowest;
    let ring = 0n;
    for (let rank = 0; degree > 1 && rank < degree; rank++) {
      const next = (rank + 1) % degree;
      ring += service(
        offset + rank,
        offset + next,
        chunk,
        `stage ${stage} ring Rank ${rank} → ${next}`,
      );
    }
    tokenSteps += BigInt(count) * (BigInt(compute) + BigInt(4 * (degree - 1)) * ring);
    if (stage < layers.length - 1) {
      for (let rank = 0; rank < degree; rank++) {
        tokenSteps += service(
          offset + rank,
          offset + degree + rank,
          vector,
          `forward stage ${stage} → ${stage + 1} Rank ${rank}`,
        );
      }
    }
  }
  if (layers.length > 1) {
    const final = layers.length - 1;
    tokenSteps += service(final * degree, 0, 4, `feedback stage ${final} → 0 Rank 0`);
  }
  if (!divisible || blockers.length !== firstBlocker) return null;
  const lastArrival = Math.max(...requests.map((request) => request.arrivalStep));
  const outputs = requests.reduce((total, request) => total + request.outputTokens, 0);
  const bound = routingSafe(
    BigInt(lastArrival) + BigInt(outputs) * tokenSteps,
    "hybrid clock bound",
  );
  return routingInteger(bound, 0, maxStep, "hybrid clock bound");
}

function columnPlan(
  source: HybridSource,
  plan: HybridPlan,
  links: ReadonlyMap<string, TensorLink>,
): HybridPlan {
  const { degree, geometry, layers, blockers } = plan;
  const m = source.model.definition;
  if (m.architecture === "mla") throw Error("hybrid requires traditional attention");
  const division = tensorDivisionBlockers(source, degree);
  const divisible = division.length === 0;
  blockers.push(...division);
  // Residency blockers do not affect whether the layout has a derivable clock bound.
  plan.bound = planBound(source, plan, links, divisible);

  const nodes = new Map(source.nodes.map((n) => [n.node, n]));
  for (const node of source.nodes.toSorted((a, b) =>
    a.node < b.node ? -1 : a.node > b.node ? 1 : 0,
  )) {
    const facts = tensorNodeBudget(source, node);
    plan.pools.push(...facts.pools);
    blockers.push(...facts.blockers);
  }
  const modelLayers = BigInt(m.layers);
  const splitPerLayer = BigInt(geometry.split) / modelLayers;
  const replicated = BigInt(geometry.replicated);
  let edge = 0n;
  for (const [stage, layerCount] of layers.entries()) {
    const next = edge + BigInt(layerCount);
    const stageSplit = splitPerLayer * BigInt(layerCount);
    const stageReplicated = (replicated * next) / modelLayers - (replicated * edge) / modelLayers;
    edge = next;
    for (let rank = 0; rank < degree; rank++) {
      const global = stage * degree + rank;
      const member = source.settings.members[global];
      const node = nodes.get(member.node);
      const gpu = node?.pools.find((pool) => pool.kind === "gpu" && pool.id === member.gpu);
      const label = `stage ${stage} Rank ${rank} (${member.node}/${member.gpu})`;
      if (!node || !gpu) throw Error(`${label}: missing GPU facts`);
      if (
        node.disabled.includes(member.gpu) ||
        node.faults.some((f) => f.kind === "gpu-unavailable" && f.target === member.gpu)
      )
        blockers.push(`${label}: unavailable GPU`);
      if (!divisible) continue;

      const weight = routingSafe(
        2n * (stageSplit / BigInt(degree) + stageReplicated),
        "hybrid weight",
      );
      const kvPerSlot = routingSafe(
        (BigInt(layerCount) * BigInt(m.kvHeads) * BigInt(m.headDim) * 4n) / BigInt(degree),
        "hybrid KV per slot",
      );
      const available = tensorPoolAvailable(gpu, node.faults);
      plan.cards.push({
        ...member,
        stage,
        rank,
        global,
        split: Number(stageSplit),
        replicated: Number(stageReplicated),
        weight,
        kvPerSlot,
        activation: geometry.vector,
        scratch: degree === 1 ? 0 : geometry.vector / degree,
        available,
      });
      if (weight > available) blockers.push(`${label}: ${weight - available} B weight shortage`);
    }
  }
  return plan;
}

export function hybridPlans(source: HybridSource): HybridPlan[] {
  const { settings, model } = source;
  const geometry = tensorGeometry(source);
  const links = new Map(
    settings.links.filter((link) => link.enabled).map((link) => [linkDirection(link), link]),
  );
  const plan = (
    column: HybridColumn,
    degree: number,
    layers: number[],
    window: number,
    blocker?: string,
  ): HybridPlan => {
    const candidate: HybridPlan = {
      column,
      degree,
      layers: layers.slice(),
      window,
      geometry: { ...geometry },
      cards: [],
      pools: [],
      blockers: blocker ? [blocker] : [],
      bound: null,
    };
    return blocker ? candidate : columnPlan(source, candidate, links);
  };
  const total = model.definition.layers;
  const ppLayers = Array.from(
    { length: 4 },
    (_, i) => Math.floor(((i + 1) * total) / 4) - Math.floor((i * total) / 4),
  );
  const referenceLimit =
    settings.members.length === 4 ? undefined : "Reference requires exactly 4 physical cards";
  return [
    plan("hybrid-serial", settings.degree, settings.layers, 1),
    plan("hybrid-pipeline", settings.degree, settings.layers, settings.window),
    plan("tp-only", 4, referenceLimit ? [] : [total], 1, referenceLimit),
    plan(
      "pp-only",
      1,
      referenceLimit || total < 4 ? [] : ppLayers,
      settings.window,
      referenceLimit ?? (total < 4 ? "PP reference requires at least 4 model layers" : undefined),
    ),
  ];
}
