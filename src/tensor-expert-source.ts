import { clusterArray, clusterFields, tuple } from "./cluster-source.ts";
import { expertParameters } from "./domain.ts";
import { expertDirection, expertOwners, readExpertSource } from "./expert-source.ts";
import type { ExpertRequest, ExpertSource } from "./expert-types.ts";
import { frameworkKv } from "./inference-frameworks.ts";
import { routingInteger, routingSafe } from "./instance-routing-source.ts";
import type { TEPlacement, TEPlan, TESource, TEWirePhase } from "./tensor-expert-types.ts";
import { tensorNodeBudget, tensorPoolAvailable } from "./tensor-source.ts";

const rule = "tensor-expert-v1";
const ringRule = "ring-collective-v1";

function clockBound({ settings, model: { definition } }: ExpertSource): number {
  const enabled = settings.links.filter((link) => link.enabled);
  const latency = BigInt(enabled.length ? Math.max(...enabled.map((link) => link.latency)) : 64);
  const bandwidth = BigInt(enabled.length ? Math.min(...enabled.map((link) => link.bandwidth)) : 1);
  const vector = 2n * BigInt(definition.hidden);
  const z = latency + (vector + bandwidth - 1n) / bandwidth;
  const multiplier = BigInt(Math.max(...settings.members.map((member) => member.multiplier)));
  const lastArrival = BigInt(Math.max(...settings.requests.map((request) => request.arrivalStep)));
  const outputs = settings.requests.reduce(
    (sum, request) => sum + BigInt(request.outputTokens),
    0n,
  );
  const common = BigInt(definition.layers) * (BigInt(settings.common) * multiplier + 24n * z);
  const expert =
    BigInt(settings.layers.length) *
    (BigInt(settings.requests[0].choices.length) *
      (BigInt(settings.compute) * multiplier + 32n * z) +
      BigInt(settings.merge) * multiplier);
  return routingSafe(lastArrival + outputs * (common + expert), "tensor-expert clock bound");
}

export function readTensorExpertSource(raw: unknown): TESource {
  const fields = ["rule", "ringRule", "expert", "placement", "replicated"];
  const hasFileBytes = typeof raw === "object" && raw !== null && "fileBytes" in raw;
  if (hasFileBytes) {
    if (!Object.hasOwn(raw, "fileBytes")) throw Error("tensorExpert.fileBytes: expected own field");
    fields.push("fileBytes");
  }
  const input = clusterFields(raw, fields, "tensorExpert");
  const fileBytes = hasFileBytes
    ? routingInteger(input.fileBytes, 1, Number.MAX_SAFE_INTEGER, "tensorExpert.fileBytes")
    : undefined;
  if (input.rule !== rule || input.ringRule !== ringRule)
    throw Error("tensorExpert: unsupported rule");
  const { placement } = input;
  if (placement !== "linear" && placement !== "round-robin" && placement !== "manual")
    throw Error("tensorExpert.placement: invalid expert placement");

  const rawExpert = clusterFields(
    input.expert,
    ["rule", "linkRule", "model", "settings", "nodes"],
    "expert",
  );
  const { settings } = rawExpert;
  if (
    !settings ||
    typeof settings !== "object" ||
    Array.isArray(settings) ||
    !Object.hasOwn(settings, "offline")
  )
    throw Error("expert.settings: invalid fields");
  const offline = Array.from(
    clusterArray((settings as { offline: unknown }).offline, 0, 8, "offline"),
    (value, index) => clusterFields(value, ["node", "gpu", "step"], `offline[${index}]`),
  );
  // EP validates physical targets and the rest of the input using its legacy clock bound.
  const expert = readExpertSource({
    ...rawExpert,
    settings: { ...settings, offline: offline.map((fault) => ({ ...fault, step: 0 })) },
  });
  const model = expert.model.definition;
  const parameters = expertParameters(model);
  if (model.architecture !== "gqa" || !parameters)
    throw Error(`${model.id}: TP+EP requires a GQA MoE model`);
  const replicated = routingInteger(
    input.replicated,
    0,
    parameters.common,
    "tensorExpert.replicated",
  );
  const bound = clockBound(expert);
  for (const [index, fault] of expert.settings.offline.entries()) {
    fault.step = routingInteger(
      offline[index].step,
      0,
      bound,
      `${fault.node}/${fault.gpu ?? "*"}.offline.step`,
    );
  }
  return {
    rule,
    ringRule,
    expert,
    placement,
    replicated,
    ...(fileBytes === undefined ? {} : { fileBytes }),
  };
}

export function fromExpert(
  expert: ExpertSource,
  placement: TEPlacement = "linear",
  replicated = 0,
): TESource {
  return readTensorExpertSource({ rule, ringRule, expert, placement, replicated });
}

export function loadTensorExpertFlow(rawCurrent: TESource, rawRecord: TESource): TESource {
  const current = readTensorExpertSource(rawCurrent);
  const record = readTensorExpertSource(rawRecord);
  const target = current.expert.settings;
  const { requests, overrides, offline, layers } = record.expert.settings;
  const conflicts: string[] = [];
  if (current.expert.model.revision !== record.expert.model.revision)
    conflicts.push("incompatible model revision");
  if (target.layers.join() !== layers.join()) conflicts.push("incompatible expert layer table");
  const nodes = new Set(target.members.map((member) => member.node));
  const cards = new Set(target.members.map((member) => tuple(member.node, member.gpu)));
  for (const { id, home } of requests) {
    if (!cards.has(tuple(home.node, home.gpu)))
      conflicts.push(`request ${id}: missing physical home ${home.node}/${home.gpu}`);
  }
  for (const fault of offline) {
    if (fault.gpu === null ? !nodes.has(fault.node) : !cards.has(tuple(fault.node, fault.gpu)))
      conflicts.push(`offline: missing physical target ${fault.node}/${fault.gpu ?? "*"}`);
  }
  if (conflicts.length) throw Error(`tensorExpert flow: ${conflicts.join("; ")}`);
  return readTensorExpertSource({
    ...current,
    expert: { ...current.expert, settings: { ...target, requests, overrides, offline } },
  });
}

type PhaseBlockers = Map<string, string>;
type DirectionDependency = { phase: TEWirePhase; group: number; detail: string };

function directionBlockers(
  settings: ExpertSource["settings"],
  { degree, owners }: TEPlan,
  homes: readonly number[],
  enabled: ReadonlySet<string>,
): string[] {
  const directions = settings.members.map((from) =>
    settings.members.map((to) => expertDirection(from, to)),
  );
  if (directions.every((row, from) => row.every((key, to) => from === to || enabled.has(key))))
    return [];

  const blockers: PhaseBlockers = new Map();
  function requireDirection(
    missing: PhaseBlockers,
    from: number,
    to: number,
    { phase, group, detail }: DirectionDependency,
  ) {
    const direction = directions[from][to];
    if (enabled.has(direction) || blockers.has(direction) || missing.has(direction)) return;
    const src = settings.members[from];
    const dst = settings.members[to];
    missing.set(
      direction,
      `Missing enabled direction ${direction} (${phase}, group ${group}, ${detail}, Rank ${from} ${src.node}/${src.gpu} → Rank ${to} ${dst.node}/${dst.gpu})`,
    );
  }

  function ring(missing: PhaseBlockers, entry: DirectionDependency) {
    for (let lane = 0; degree > 1 && lane < degree; lane++) {
      const first = entry.group * degree;
      requireDirection(missing, first + lane, first + ((lane + 1) % degree), entry);
    }
  }

  // Every request needs its home group's ring at the first shared layer.
  for (const [index, request] of settings.requests.entries())
    ring(blockers, {
      phase: "shared-ring",
      group: Math.floor(homes[index] / degree),
      detail: `request ${request.id}, layer 1`,
    });

  const overrideKey = (request: ExpertRequest, token: number, layer: number) =>
    `${request.id}/${token}/${layer}`;
  const overrides = new Map(
    settings.overrides.map(({ request, token, layer, choices }) => [
      `${request}/${token}/${layer}`,
      choices,
    ]),
  );
  const expertGroups = new Set<number>();
  for (const layer of settings.layers) {
    const dispatch: PhaseBlockers = new Map();
    const expertRing: PhaseBlockers = new Map();
    const combine: PhaseBlockers = new Map();
    for (const [index, request] of settings.requests.entries()) {
      const home = Math.floor(homes[index] / degree);
      for (let token = 1; token <= request.outputTokens; token++) {
        const choices = overrides.get(overrideKey(request, token, layer)) ?? request.choices;
        for (const [order, choice] of choices.entries()) {
          const owner = owners[choice.expert];
          const detail = `request ${request.id}, token ${token}, layer ${layer}, choice ${order + 1}, expert ${choice.expert}`;
          if (!expertGroups.has(owner)) {
            ring(expertRing, { phase: "expert-ring", group: owner, detail });
            expertGroups.add(owner);
          }
          if (home === owner) continue;
          for (let lane = 0; lane < degree; lane++) {
            const from = home * degree + lane;
            const to = owner * degree + lane;
            requireDirection(dispatch, from, to, { phase: "dispatch", group: home, detail });
            requireDirection(combine, to, from, { phase: "combine", group: owner, detail });
          }
        }
      }
    }
    for (const missing of [dispatch, expertRing, combine]) {
      for (const [direction, reason] of missing)
        if (!blockers.has(direction)) blockers.set(direction, reason);
    }
  }
  return [...blockers.values()];
}

export function tensorExpertPlans({
  expert,
  placement,
  replicated,
  fileBytes,
}: TESource): TEPlan[] {
  const {
    settings,
    model: { definition },
    nodes,
  } = expert;
  const parameters = expertParameters(definition);
  if (definition.architecture !== "gqa" || !parameters)
    throw Error(`${definition.id}: TP+EP requires a GQA MoE model`);

  const { routedExperts, activeExperts, parametersPerExpert } = parameters;
  const shared = parameters.common - replicated;
  const vector = 2 * definition.hidden;
  const buffer = settings.window * activeExperts * vector;
  const bound = clockBound(expert);
  const physicalCount = settings.members.length;
  const byNode = new Map(nodes.map((node) => [node.node, node]));
  const participatingNodes = new Set(settings.members.map(({ node }) => node));
  const nodeBudgets = Array.from(participatingNodes, (nodeId) => {
    const node = byNode.get(nodeId);
    if (!node) throw Error(`${nodeId}: missing node facts`);
    const budget = tensorNodeBudget(expert, node);
    const storage = budget.pools.find(({ kind }) => kind === "storage");
    if (fileBytes !== undefined && storage?.required === null) {
      storage.required = fileBytes;
      if (storage.available !== null && fileBytes > storage.available)
        budget.blockers.unshift(
          `${nodeId}/${storage.id}: ${fileBytes - storage.available} B resident shortage`,
        );
    }
    return budget;
  });
  const enabled = new Set(
    settings.links
      .filter((link) => link.enabled)
      .map((link) => JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu])),
  );
  const homes = settings.requests.map(({ home }) =>
    settings.members.findIndex((member) => member.node === home.node && member.gpu === home.gpu),
  );
  const reservations = settings.requests.map((request, index) => {
    const home = homes[index];
    const { slots } = frameworkKv(
      settings.engine,
      { context: request.inputTokens + request.outputTokens, parallel: 1 },
      definition,
    );
    return { id: request.id, home, slots };
  });

  return [1, 2, 4]
    .filter((degree) => degree <= physicalCount)
    .map((degree) => {
      const groups = physicalCount / degree;
      const owners =
        placement === "manual"
          ? settings.manual.map((rank) => Math.floor(rank / degree))
          : expertOwners(placement, routedExperts, groups, settings.manual);
      const dimensions = [
        ["H (hidden)", definition.hidden],
        ["Q (query heads)", definition.heads],
        ["J (KV heads)", definition.kvHeads],
        ["U (shared shardable parameters)", shared],
        ["Ne (parameters per expert)", parametersPerExpert],
      ] as const;
      const blockers = dimensions
        .filter(([, value]) => value % degree !== 0)
        .map(([field, value]) => `${field} ${value} / ${degree} remainder ${value % degree}`);
      const divisible = blockers.length === 0;
      const pools = nodeBudgets.flatMap((node) => {
        blockers.push(...node.blockers);
        return node.pools.map((pool) => ({ ...pool }));
      });
      const plan: TEPlan = {
        degree,
        groups,
        owners,
        cards: [],
        pools,
        blockers,
        bound,
        vector,
        requests: [],
      };
      const kvPerSlot = divisible
        ? 4 * definition.layers * (definition.kvHeads / degree) * definition.headDim
        : 0;
      const scratch = degree === 1 || !divisible ? 0 : buffer / degree;
      for (const [rank, member] of settings.members.entries()) {
        const node = byNode.get(member.node);
        const gpu = node?.pools.find((pool) => pool.kind === "gpu" && pool.id === member.gpu);
        const label = `Rank ${rank} (${member.node}/${member.gpu})`;
        if (!node || !gpu) throw Error(`${label}: missing GPU facts`);
        if (
          node.disabled.includes(member.gpu) ||
          node.faults.some(
            (fault) => fault.kind === "gpu-unavailable" && fault.target === member.gpu,
          )
        )
          blockers.push(`${label}: unavailable GPU`);
        if (!divisible) continue;

        const group = Math.floor(rank / degree);
        const lane = rank % degree;
        const experts = owners.flatMap((owner, expert) => (owner === group ? [expert] : []));
        const weight =
          2n *
          (BigInt(replicated) +
            BigInt(shared / degree) +
            BigInt(settings.layers.length) *
              BigInt(experts.length) *
              BigInt(parametersPerExpert / degree));
        const resident = weight + BigInt(buffer) + BigInt(scratch);
        const available = tensorPoolAvailable(gpu, node.faults);
        const shortage = resident - BigInt(available);
        if (shortage > 0n) blockers.push(`${label}: ${shortage} B resident shortage`);
        plan.cards.push({
          ...member,
          rank,
          group,
          lane,
          experts,
          available,
          weight: routingSafe(weight, `${label}.weight`),
          kvPerSlot,
          buffer,
          scratch,
          resident: routingSafe(resident, `${label}.resident`),
        });
      }
      blockers.push(...directionBlockers(settings, plan, homes, enabled));
      if (!divisible) return plan;

      plan.requests = reservations.map(({ id, home, slots }) => ({
        id,
        home: Math.floor(home / degree),
        slots,
        bytes: routingSafe(
          BigInt(slots) * BigInt(kvPerSlot) + BigInt((activeExperts + 1) * vector),
          `${id}.working bytes`,
        ),
      }));
      return plan;
    });
}
