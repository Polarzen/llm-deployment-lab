import {
  type EditableNode,
  exportNodeSetup,
  importNodeSetup,
  type StoredClusterNode,
} from "./cluster-setup.ts";
import { clusterArray, clusterFields } from "./cluster-source.ts";
import { compareHybrid, compareHybridAsync, observeHybrid } from "./hybrid-scheduling.ts";
import { captureHybrid, hybridDirection, hybridPlans, readHybridSource } from "./hybrid-source.ts";
import type {
  HybridColumn,
  HybridComparison,
  HybridKind,
  HybridObservation,
  HybridPlan,
  HybridRun,
  HybridSettings,
  HybridSource,
} from "./hybrid-types.ts";
import { routingInteger } from "./instance-routing-source.ts";
import type { PipelineRecord } from "./pipeline-record.ts";

type Scene = "A" | "B";
export type HybridPoint = { column: HybridColumn; step: number };
export type HybridSetup = { scene: Scene; nodes: StoredClusterNode[]; source: HybridSource };
export type HybridRecord = {
  id: string;
  name: string;
  scene: Scene;
  source: HybridSource;
  origin: PipelineRecord["origin"];
  selected: HybridPoint | null;
  expected: CompactRun[];
};
export type HybridArchive = { version: 1; setups: HybridSetup[]; records: HybridRecord[] };

const maximum = Number.MAX_SAFE_INTEGER;
const integer = (value: unknown, field: string, max = maximum, min = 0) =>
  routingInteger(value, min, max, field);
const kinds = ["ring", "forward", "feedback"] as const;
const landmarks = ["ring", "forward", "contention", "fault", "delivery"] as const;

function readScene(value: unknown, hasB: boolean): Scene {
  if (value !== "A" && (value !== "B" || !hasB)) throw new Error("invalid hybrid scene");
  return value;
}

type Difference = { path: string; expected: unknown; actual: unknown };
function evidenceLocation(item: unknown, isArray: boolean): string | undefined {
  if (!item || typeof item !== "object") return undefined;
  const value = item as Record<string, unknown>;
  if (isArray) {
    if (typeof value.column === "string") return value.column;
    if (typeof value.global === "number")
      return typeof value.stage === "number"
        ? `stage ${value.stage} Rank ${value.rank}`
        : `Rank ${value.global}`;
    if (typeof value.kind === "string" && typeof value.request === "string") {
      const point = `${value.request} token ${value.token} stage ${value.stage} ${value.kind} Rank ${value.sender} → ${value.receiver}`;
      return value.kind === "ring"
        ? `${point} layer ${value.layer} ${value.part} ${value.phase} round ${value.round}`
        : point;
    }
    if (typeof value.stage === "number") return `stage ${value.stage}`;
    if (typeof value.id === "string") return value.id;
    if (typeof value.direction === "string") return value.direction;
  }
  if (typeof value.step === "number") return `step ${value.step}`;
  return undefined;
}

function compareFields(expected: unknown, actual: unknown, root: string, limit = Infinity) {
  const result: Difference[] = [];
  function visit(a: unknown, b: unknown, path: string) {
    if (a === b || result.length >= limit) return;
    if (
      a &&
      b &&
      typeof a === "object" &&
      typeof b === "object" &&
      Array.isArray(a) === Array.isArray(b)
    ) {
      const aa = a as Record<string, unknown>;
      const bb = b as Record<string, unknown>;
      for (const key of new Set([...Object.keys(bb), ...Object.keys(aa)])) {
        const isArray = Array.isArray(b);
        const location = evidenceLocation(bb[key] ?? aa[key], isArray);
        const field = isArray && location !== undefined ? path : `${path}.${key}`;
        visit(aa[key], bb[key], location === undefined ? field : `${field}[${location}]`);
      }
      return;
    }
    result.push({ path, expected: a, actual: b });
  }
  visit(expected, actual, root);
  return result;
}

export function captureHybridSetup(
  scene: Scene,
  nodes: readonly EditableNode[],
  source: HybridSource,
): HybridSetup {
  const frozen = readHybridSource(source);
  const stored = frozen.nodes.map(({ node }) => {
    const matches = nodes.filter((item) => item.id === node);
    if (matches.length !== 1) throw new Error(`missing or duplicate hybrid node ${node}`);
    return exportNodeSetup({ ...matches[0], instances: [] });
  });
  return readHybridSetup({ scene, nodes: stored, source: frozen }, scene === "B");
}

export function openHybridSetup(setup: HybridSetup) {
  const data = readHybridSetup(setup, setup.scene === "B");
  return { nodes: data.nodes.map(importNodeSetup), source: data.source };
}

export function readHybridSetup(raw: unknown, hasB: boolean): HybridSetup {
  const data = clusterFields(raw, ["scene", "nodes", "source"], "hybrid.setup");
  const scene = readScene(data.scene, hasB);
  const source = readHybridSource(data.source);
  const stored = clusterArray(data.nodes, source.nodes.length, source.nodes.length, "setup.nodes");
  const editable = stored.map(importNodeSetup);
  if (editable.some((node) => node.instances.length))
    throw new Error("unexpected hybrid instances");
  const rebuilt = captureHybrid(editable, source.settings);
  if (compareFields(source, rebuilt, "setup.source", 1).length)
    throw new Error("hybrid setup facts differ from editable nodes");
  const nodes = editable.map(exportNodeSetup);
  if (compareFields(stored, nodes, "setup.nodes", 1).length)
    throw new Error("hybrid setup nodes are not canonical");
  return { scene, nodes, source };
}

export function previewHybridRecord(
  nodes: readonly EditableNode[],
  settings: HybridSettings,
  record: HybridRecord,
) {
  const history = readHybridSource(record.source);
  const source = captureHybrid(nodes, {
    ...settings,
    requests: structuredClone(history.settings.requests),
    offline: structuredClone(history.settings.offline),
  });
  if (compareFields(history.model, source.model, "model", 1).length)
    throw new Error("当前模型定义或修订与历史不一致，请先恢复对应模型。");
  return {
    source,
    settings: source.settings,
    differences: compareFields(history, source, "source"),
  };
}

type CompactObservation = Pick<
  HybridObservation,
  "step" | "messages" | "active" | "admitted" | "reserved"
>;
type Contention = { waiting: number; competing: number };
type Observations = Record<(typeof landmarks)[number] | "selected", CompactObservation | null> & {
  competition: Contention | null;
};
type StaticCard = Pick<
  HybridPlan["cards"][number],
  "global" | "stage" | "rank" | "node" | "gpu" | "weight"
>;

function compactObservation(
  observation: HybridObservation | null | undefined,
): CompactObservation | null {
  if (!observation) return null;
  const { step, messages, active, admitted, reserved } = observation;
  return { step, messages, active, admitted, reserved };
}

function competitionAt(observation: CompactObservation | null): Contention | null {
  if (!observation) return null;
  const { messages, step } = observation;
  const pending = messages.flatMap((message, index) =>
    message.start === null && message.end === null ? [{ message, index }] : [],
  );
  pending.sort(({ message: a }, { message: b }) =>
    a.direction < b.direction ? -1 : Number(a.direction > b.direction),
  );
  for (const { message, index: waiting } of pending) {
    const competing = messages.findIndex(
      (other, index) =>
        index !== waiting &&
        other.direction === message.direction &&
        other.ready <= message.ready &&
        other.start !== null &&
        other.start <= step &&
        other.end === null,
    );
    if (competing !== -1) return { waiting, competing };
  }
  return null;
}

function compactRun(comparison: HybridComparison, run: HybridRun, selected: HybridPoint | null) {
  const { plan, landmarks: points, ...metrics } = run;
  const { column, degree, layers, window, blockers } = plan;
  const cards: StaticCard[] = plan.cards.map(({ global, stage, rank, node, gpu, weight }) => ({
    global,
    stage,
    rank,
    node,
    gpu,
    weight,
  }));
  const at = (step: number | null) =>
    step === null ? null : compactObservation(observeHybrid(comparison, column, step));
  const contention = at(points.contention);
  const observations: Observations = {
    ring: at(points.ring),
    forward: at(points.forward),
    contention,
    competition: competitionAt(contention),
    fault: at(points.fault),
    delivery: at(points.delivery),
    selected:
      selected?.column === column && run.end !== null && selected.step <= run.end
        ? at(selected.step)
        : null,
  };
  return { column, degree, layers, window, blockers, cards, ...metrics, observations };
}
type CompactRun = ReturnType<typeof compactRun>;

function readPoint(raw: unknown, plans: HybridPlan[]): HybridPoint {
  const fields = clusterFields(raw, ["column", "step"], "hybrid observation point");
  const plan = plans.find((p) => p.column === fields.column);
  if (!plan || plan.bound === null || plan.blockers.length)
    throw new Error("invalid hybrid observation column");
  return { column: plan.column, step: integer(fields.step, "selected step", plan.bound) };
}

type Edge = { direction: string; remote: boolean; bandwidth: number; latency: number };
function topology(source: HybridSource, plan: HybridPlan) {
  const { members, links } = source.settings;
  const { degree, layers } = plan;
  const linkMap = new Map(
    links
      .filter((link) => link.enabled)
      .map((link) => [JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu]), link]),
  );
  function edge(from: number, to: number): Edge {
    const sender = members[from];
    const receiver = members[to];
    const direction = hybridDirection(sender, receiver);
    const link = linkMap.get(direction);
    if (!link) throw new Error("invalid or disabled hybrid direction");
    return {
      direction,
      remote: sender.node !== receiver.node,
      bandwidth: link.bandwidth,
      latency: link.latency,
    };
  }
  const directions = new Map<string, { remote: boolean; counts: Record<HybridKind, number> }>();
  const add = (from: number, to: number, kind: HybridKind, count: number) => {
    const { direction, remote } = edge(from, to);
    const entry = directions.get(direction) ?? {
      remote,
      counts: { ring: 0, forward: 0, feedback: 0 },
    };
    entry.counts[kind] += count;
    directions.set(direction, entry);
  };
  const tokens = source.settings.requests.reduce((sum, request) => sum + request.outputTokens, 0);
  for (const [stage, count] of layers.entries()) {
    const offset = stage * degree;
    for (let rank = 0; rank < degree; rank++) {
      if (degree > 1)
        add(
          offset + rank,
          offset + ((rank + 1) % degree),
          "ring",
          tokens * count * 4 * (degree - 1),
        );
      if (stage < layers.length - 1) add(offset + rank, offset + degree + rank, "forward", tokens);
    }
  }
  if (layers.length > 1) add((layers.length - 1) * degree, 0, "feedback", tokens);
  return { directions, edge, linkMap };
}

const rowFields = [
  "id",
  "arrival",
  "start",
  "release",
  "end",
  "status",
  "reason",
  "outputs",
  "slots",
  "shortages",
  "entrance",
  "ready",
  "compute",
  "collective",
  "forward",
  "feedback",
];
function readRows(raw: unknown, source: HybridSource, plan: HybridPlan, terminal: number) {
  const result = new Map<string, HybridRun["rows"][number]>();
  const requests = source.settings.requests;
  for (const [index, value] of clusterArray(
    raw,
    requests.length,
    requests.length,
    "hybrid rows",
  ).entries()) {
    const row = clusterFields(value, rowFields, "hybrid row");
    const request = requests[index];
    if (row.id !== request.id || row.arrival !== request.arrivalStep)
      throw new Error("unknown or out-of-order hybrid request");
    const end = integer(row.end, "row end step", terminal, request.arrivalStep);
    const start =
      row.start === null ? null : integer(row.start, "row start step", end, request.arrivalStep);
    const release =
      row.release === null ? null : integer(row.release, "row release step", end, start ?? end);
    const outputs = integer(row.outputs, "row outputs", request.outputTokens);
    if (row.status === "rejected") {
      if (start !== null || release !== null || outputs !== 0)
        throw new Error("invalid rejected row");
    } else if (row.status === "delivered") {
      if (start === null || release === null || outputs !== request.outputTokens)
        throw new Error("invalid delivered row");
    } else if (row.status !== "failed" || start === null || outputs >= request.outputTokens) {
      throw new Error("invalid failed row");
    }
    if (
      (row.status === "delivered" && row.reason !== null) ||
      (row.status !== "delivered" &&
        (typeof row.reason !== "string" || !row.reason.length || row.reason.length > 1024))
    )
      throw new Error("invalid row reason");
    const unaligned = request.inputTokens + request.outputTokens;
    const slots = source.settings.engine === "vllm" ? 16 * Math.ceil(unaligned / 16) : unaligned;
    if (row.slots !== slots) throw new Error("invalid row slots");
    const shortages = clusterArray(
      row.shortages,
      plan.cards.length,
      plan.cards.length,
      "row shortages",
    );
    for (const [index, shortage] of shortages.entries()) {
      const card = plan.cards[index];
      const working = card.kvPerSlot * slots + card.activation + card.scratch;
      integer(shortage, "row shortage bytes", working);
      if (row.status !== "rejected" && shortage !== 0)
        throw new Error("admitted row has a permanent shortage");
    }
    let elapsed = 0;
    for (const field of ["entrance", "ready", "compute", "collective", "forward", "feedback"])
      elapsed += integer(row[field], `row ${field} steps`, end - request.arrivalStep);
    if (elapsed !== end - request.arrivalStep) throw new Error("row elapsed steps do not balance");
    result.set(request.id, row as HybridRun["rows"][number]);
  }
  if (Math.max(...Array.from(result.values(), (row) => row.end)) !== terminal)
    throw new Error("hybrid terminal step differs from final request");
  return result;
}

const arrayFields = ["rows", "ranks", "stages", "directions"];
const clockFields = ["firstToken", "firstDelivery", "lastDelivery", "end"];
const metricFields = [
  "exposure",
  "sent",
  "remote",
  "ring",
  "forward",
  "feedback",
  "rounds",
  "collectives",
  "messages",
  "deliveredTokens",
  "discardedTokens",
];
const messageFields = [
  "kind",
  "request",
  "token",
  "stage",
  "sender",
  "receiver",
  "direction",
  "ready",
  "start",
  "end",
  "bytes",
  "sent",
  "complete",
  "layer",
  "part",
  "phase",
  "round",
  "block",
];
const activeFields = ["stage", "request", "token", "layer", "part", "start", "phase", "round"];

function readExpected(
  raw: unknown,
  source: HybridSource,
  plan: HybridPlan,
  selected: HybridPoint | null,
) {
  const values = clusterFields(
    raw,
    [
      "column",
      "degree",
      "layers",
      "window",
      "blockers",
      "cards",
      ...arrayFields,
      ...clockFields,
      ...metricFields,
      "observations",
    ],
    "hybrid expected column",
  );
  const { column, degree, layers, blockers, cards, bound } = plan;
  if (values.column !== column || values.degree !== degree || values.window !== plan.window)
    throw new Error("invalid hybrid column, degree or window");
  if (
    clusterArray(values.layers, layers.length, layers.length, "column layers").some(
      (v, i) => v !== layers[i],
    )
  )
    throw new Error("invalid hybrid layer mapping");
  if (
    clusterArray(values.blockers, blockers.length, blockers.length, "column blockers").some(
      (v, i) => v !== blockers[i],
    )
  )
    throw new Error("invalid hybrid blockers");
  const modelBytes = 2 * source.model.definition.parameters;
  for (const [index, value] of clusterArray(
    values.cards,
    cards.length,
    cards.length,
    "column cards",
  ).entries()) {
    const card = clusterFields(
      value,
      ["global", "stage", "rank", "node", "gpu", "weight"],
      "column card",
    );
    const actual = cards[index];
    for (const field of ["global", "stage", "rank", "node", "gpu"] as const) {
      if (card[field] !== actual[field]) throw new Error("invalid hybrid card Rank mapping");
    }
    integer(card.weight, "card weight bytes", modelBytes);
  }

  const observations = clusterFields(
    values.observations,
    [...landmarks, "selected", "competition"],
    "hybrid observations",
  );
  if (bound === null || blockers.length) {
    for (const field of arrayFields) clusterArray(values[field], 0, 0, field);
    for (const field of clockFields)
      if (values[field] !== null) throw new Error("blocked hybrid column has a clock");
    for (const field of metricFields)
      if (values[field] !== 0) throw new Error("blocked hybrid column has metrics");
    if (Object.values(observations).some((value) => value !== null))
      throw new Error("blocked hybrid column has observations");
    return structuredClone(raw) as CompactRun;
  }

  const end = integer(values.end, "terminal step", bound);
  const step = (value: unknown, field: string, min = 0) =>
    integer(value, `${field} step`, end, min);
  const rows = readRows(values.rows, source, plan, end);
  const outputs = source.settings.requests.reduce((sum, request) => sum + request.outputTokens, 0);
  const maxCollectives = degree > 1 ? outputs * source.model.definition.layers * 2 : 0;
  const maxRounds = maxCollectives * 2 * (degree - 1);
  const maxMessages =
    maxRounds * degree + outputs * ((layers.length - 1) * degree + Number(layers.length > 1));
  const payload = {
    ring: plan.geometry.vector / degree,
    forward: plan.geometry.vector,
    feedback: 4,
  };
  const maxBytes =
    maxRounds * degree * payload.ring +
    outputs *
      ((layers.length - 1) * degree * payload.forward + (layers.length > 1 ? payload.feedback : 0));
  const collectives = integer(values.collectives, "complete collectives", maxCollectives);
  const rounds = integer(
    values.rounds,
    "complete rounds",
    maxRounds,
    collectives * 2 * (degree - 1),
  );
  const messages = integer(values.messages, "message count", maxMessages, rounds * degree);
  const sent = integer(values.sent, "sent bytes", maxBytes);
  const remote = integer(values.remote, "remote bytes", sent);
  const exposure = step(values.exposure, "exposure");

  const delivered = [...rows.values()].filter((row) => row.status === "delivered");
  const discarded = [...rows.values()].filter((row) => row.status === "failed");
  if (
    values.deliveredTokens !== delivered.reduce((sum, row) => sum + row.outputs, 0) ||
    values.discardedTokens !== discarded.reduce((sum, row) => sum + row.outputs, 0)
  )
    throw new Error("hybrid output totals differ from request terminals");
  const firstDelivery = delivered.length ? Math.min(...delivered.map((row) => row.end)) : null;
  const lastDelivery = delivered.length ? Math.max(...delivered.map((row) => row.end)) : null;
  if (values.firstDelivery !== firstDelivery || values.lastDelivery !== lastDelivery)
    throw new Error("hybrid delivery clocks differ from request terminals");
  if (values.firstToken !== null)
    step(
      values.firstToken,
      "first token",
      Math.min(...[...rows.values()].flatMap((row) => (row.start === null ? [] : [row.start]))),
    );
  if (
    firstDelivery !== null &&
    (values.firstToken === null || Number(values.firstToken) > firstDelivery)
  )
    throw new Error("invalid hybrid first token clock");

  const requestSet = (raw: unknown, field: string, limit: number, at: number) => {
    const list = clusterArray(raw, 0, limit, field);
    if (new Set(list).size !== list.length) throw new Error(`duplicate ${field} request`);
    for (const id of list) {
      const row = typeof id === "string" ? rows.get(id) : undefined;
      if (!row || row.start === null || at < row.start || at > row.end)
        throw new Error(`${field}: invalid request at step ${at}`);
    }
  };
  let rankSent = 0;
  let rankReceived = 0;
  for (const [index, value] of clusterArray(
    values.ranks,
    cards.length,
    cards.length,
    "column ranks",
  ).entries()) {
    const rank = clusterFields(
      value,
      [
        "global",
        "peak",
        "peakStep",
        "peakOrder",
        "peakRequests",
        "busy",
        "wait",
        "syncWait",
        "sent",
        "received",
      ],
      "column Rank",
    );
    const card = cards[index];
    if (rank.global !== card.global) throw new Error("invalid Rank metrics mapping");
    integer(rank.peak, "Rank peak bytes", card.available, card.weight);
    const peakStep = step(rank.peakStep, "Rank peak");
    integer(
      rank.peakOrder,
      "Rank peak order",
      (maxMessages + outputs * source.model.definition.layers + 1) * 32,
    );
    requestSet(rank.peakRequests, "Rank peak", plan.window, peakStep);
    for (const field of ["busy", "wait", "syncWait"]) step(rank[field], `Rank ${field}`);
    rankSent += integer(rank.sent, "Rank sent bytes", sent);
    rankReceived += integer(rank.received, "Rank received bytes", sent);
  }
  if (sent !== rankSent || sent !== rankReceived)
    throw new Error("hybrid Rank bytes do not balance");
  for (const [index, value] of clusterArray(
    values.stages,
    layers.length,
    layers.length,
    "column stages",
  ).entries()) {
    const stage = clusterFields(value, ["stage", "compute", "collective", "busy"], "column stage");
    if (stage.stage !== index) throw new Error("invalid stage metrics mapping");
    const busy = integer(stage.busy, "stage busy steps", exposure);
    const compute = integer(stage.compute, "stage compute steps", busy);
    if (stage.collective !== busy - compute) throw new Error("invalid stage collective steps");
  }

  const { directions, edge, linkMap } = topology(source, plan);
  const seenDirections = new Set<string>();
  const countedBytes = { ring: 0, forward: 0, feedback: 0 };
  let remoteBytes = 0;
  let completedMessages = 0;
  for (const value of clusterArray(
    values.directions,
    directions.size,
    directions.size,
    "column directions",
  )) {
    const item = clusterFields(
      value,
      ["direction", "remote", "sent", "busy", "queued", "completed", ...kinds],
      "hybrid direction",
    );
    const identity =
      typeof item.direction === "string" ? directions.get(item.direction) : undefined;
    if (
      !identity ||
      typeof item.direction !== "string" ||
      item.remote !== identity.remote ||
      seenDirections.has(item.direction)
    )
      throw new Error("unknown or duplicate hybrid direction");
    seenDirections.add(item.direction);
    const count = kinds.reduce((sum, kind) => sum + identity.counts[kind], 0);
    const complete = integer(item.completed, "direction completed messages", count);
    completedMessages += complete;
    const busy = step(item.busy, "direction busy");
    integer(item.queued, "direction queued steps", Math.min(maximum, count * end));
    let bytes = 0;
    const link = linkMap.get(item.direction);
    if (!link) throw new Error("invalid hybrid direction link");
    const bandwidth = BigInt(link.bandwidth);
    const latency = BigInt(link.latency);
    const completedBounds = [];
    for (const kind of kinds) {
      const actual = integer(
        item[kind],
        `direction ${kind} bytes`,
        identity.counts[kind] * payload[kind],
      );
      bytes += actual;
      countedBytes[kind] += actual;
      const size = BigInt(payload[kind]);
      completedBounds.push({
        count: BigInt(actual) / size,
        cost: latency + (size + bandwidth - 1n) / bandwidth,
      });
    }
    // The archive only stores the total completion count, not its split by kind.
    // Even the cheapest feasible split must fit: each completed message occupies
    // its own rounded service interval on this non-preemptive physical direction.
    let remaining = BigInt(complete);
    let minBusy = 0n;
    for (const { count, cost } of completedBounds.sort((a, b) =>
      a.cost < b.cost ? -1 : a.cost > b.cost ? 1 : 0,
    )) {
      const taken = count < remaining ? count : remaining;
      minBusy += taken * cost;
      remaining -= taken;
    }
    const payloadSteps = BigInt(busy) - BigInt(complete) * latency;
    if (
      remaining !== 0n ||
      minBusy > BigInt(busy) ||
      item.sent !== bytes ||
      BigInt(bytes) > (payloadSteps > 0n ? payloadSteps : 0n) * bandwidth
    )
      throw new Error("invalid hybrid direction counts or bytes for elapsed latency and bandwidth");
    if (identity.remote) remoteBytes += bytes;
  }
  if (
    kinds.some((kind) => values[kind] !== countedBytes[kind]) ||
    sent !== Object.values(countedBytes).reduce((sum, bytes) => sum + bytes, 0) ||
    remote !== remoteBytes ||
    completedMessages > messages ||
    completedMessages < rounds * degree
  )
    throw new Error("hybrid direction and global bytes do not balance");

  const layerStarts = [1];
  for (const count of layers) layerStarts.push(layerStarts[layerStarts.length - 1] + count);
  const layerInStage = (layer: unknown, stage: number) =>
    integer(layer, "layer within stage", layerStarts[stage + 1] - 1, layerStarts[stage]);
  const requestAt = (id: unknown, token: unknown, at: number) => {
    const row = typeof id === "string" ? rows.get(id) : undefined;
    const request = source.settings.requests.find((request) => request.id === id);
    if (!request || !row || row.start === null || at < row.start || at > row.end)
      throw new Error("invalid observation request interval");
    integer(token, "observation token", request.outputTokens, 1);
    return row;
  };
  function readObservation(raw: unknown) {
    if (raw === null) return null;
    const o = clusterFields(
      raw,
      ["step", "messages", "active", "admitted", "reserved"],
      "hybrid observation",
    );
    const time = step(o.step, "observation");
    requestSet(o.admitted, "admitted", plan.window, time);
    requestSet(o.reserved, "reserved", plan.window, time);
    const admitted = new Set(o.admitted as string[]);
    for (const id of o.reserved as string[]) {
      if (!admitted.has(id)) throw new Error("reserved observation request has no slot");
    }

    const activeStages = new Set<number>();
    for (const value of clusterArray(o.active, 0, layers.length, "active stages")) {
      const work = clusterFields(value, activeFields, "active stage");
      const stage = integer(work.stage, "active stage", layers.length - 1);
      if (
        activeStages.has(stage) ||
        typeof work.request !== "string" ||
        !admitted.has(work.request)
      )
        throw new Error("duplicate stage or invalid active request");
      activeStages.add(stage);
      layerInStage(work.layer, stage);
      if (work.part !== "attention" && work.part !== "ffn")
        throw new Error("invalid active sublayer");
      const start = integer(work.start, "active start step", time);
      requestAt(work.request, work.token, start);
      if (work.phase === null) {
        if (work.round !== null) throw new Error("unexpected active ring round");
      } else {
        if (degree === 1 || (work.phase !== "reduce-scatter" && work.phase !== "all-gather"))
          throw new Error("invalid active ring phase");
        integer(work.round, "active ring round", degree - 2);
      }
    }

    const seen = new Set<string>();
    const service = new Map<string, { start: number; end: number }[]>();
    const maxObserved = Math.min(maxMessages, 4 * (layers.length + plan.window) * degree);
    for (const value of clusterArray(o.messages, 0, maxObserved, "observation messages")) {
      const m = clusterFields(value, messageFields, "observation message");
      if (m.kind !== "ring" && m.kind !== "forward" && m.kind !== "feedback")
        throw new Error("invalid observation message role");
      const stage = integer(m.stage, "observation stage", layers.length - 1);
      const sender = integer(m.sender, "observation sender Rank", degree - 1);
      const receiver = integer(m.receiver, "observation receiver Rank", degree - 1);
      const ready = integer(m.ready, "message ready step", time);
      const row = requestAt(m.request, m.token, ready);
      let to = stage;
      if (m.kind === "ring") {
        if (degree === 1 || receiver !== (sender + 1) % degree)
          throw new Error("invalid ring sender or receiver Rank");
        layerInStage(m.layer, stage);
        if (
          (m.part !== "attention" && m.part !== "ffn") ||
          (m.phase !== "reduce-scatter" && m.phase !== "all-gather")
        )
          throw new Error("invalid observation ring sublayer or phase");
        integer(m.round, "observation ring round", degree - 2);
        integer(m.block, "observation ring block", degree - 1);
      } else {
        if ([m.layer, m.part, m.phase, m.round, m.block].some((field) => field !== null))
          throw new Error("unexpected ring coordinates for non-ring message");
        if (m.kind === "forward") {
          to = stage + 1;
          if (to >= layers.length || sender !== receiver)
            throw new Error("invalid forward stage or Rank");
        } else {
          to = 0;
          if (layers.length === 1 || stage !== layers.length - 1 || sender !== 0 || receiver !== 0)
            throw new Error("invalid feedback stage or Rank");
        }
      }
      const key = JSON.stringify([
        m.kind,
        m.request,
        m.token,
        stage,
        m.layer,
        m.part,
        m.phase,
        m.round,
        sender,
      ]);
      if (seen.has(key)) throw new Error("duplicate observation sender or confirmation");
      seen.add(key);
      const link = edge(stage * degree + sender, to * degree + receiver);
      if (m.direction !== link.direction) throw new Error("invalid hybrid observation direction");
      const bytes = payload[m.kind];
      if (m.bytes !== bytes) throw new Error("invalid observation payload");
      const sent = integer(m.sent, "message sent bytes", bytes);
      if (typeof m.complete !== "boolean" || m.complete !== (sent === bytes))
        throw new Error("invalid message completion state");
      const start = m.start === null ? null : integer(m.start, "message start step", time, ready);
      const finish =
        m.end === null ? null : integer(m.end, "message end step", time, start ?? ready);
      if ((finish ?? time) > row.end) throw new Error("observation message outlives its request");
      if (start === null) {
        if (sent !== 0) throw new Error("unstarted message sent bytes");
      } else {
        const elapsed = (finish ?? time) - start;
        const duration = link.latency + Math.ceil(bytes / link.bandwidth);
        if (
          elapsed > duration ||
          sent > Math.max(0, elapsed - link.latency) * link.bandwidth ||
          (m.complete && (finish === null || elapsed !== duration)) ||
          (!m.complete && elapsed === duration)
        )
          throw new Error("invalid message bytes for elapsed latency and bandwidth");
        const intervals = service.get(link.direction) ?? [];
        intervals.push({ start, end: finish ?? time });
        service.set(link.direction, intervals);
      }
    }
    for (const intervals of service.values()) {
      intervals.sort((a, b) => a.start - b.start || a.end - b.end);
      for (let i = 1; i < intervals.length; i++) {
        if (intervals[i - 1].end > intervals[i].start)
          throw new Error("overlapping messages on one physical direction");
      }
    }
    return raw as CompactObservation;
  }
  const observed = Object.fromEntries(
    [...landmarks, "selected"].map((field) => [field, readObservation(observations[field])]),
  );
  if (
    (selected?.column === column &&
      (!observed.selected || observed.selected.step !== selected.step)) ||
    (selected?.column !== column && observed.selected)
  )
    throw new Error("selected hybrid observation mismatch");
  for (const kind of ["ring", "forward"] as const) {
    const landmark = observed[kind];
    if (
      landmark
        ? !landmark.messages.some((m) => m.kind === kind && m.ready === landmark.step)
        : countedBytes[kind] > 0
    )
      throw new Error(`invalid first ${kind} observation`);
  }
  const savedCompetition = competitionAt(observed.contention);
  if (observations.competition === null) {
    if (observed.contention) throw new Error("missing hybrid contention participants");
  } else {
    const pair = clusterFields(
      observations.competition,
      ["waiting", "competing"],
      "hybrid contention",
    );
    if (
      !savedCompetition ||
      pair.waiting !== savedCompetition.waiting ||
      pair.competing !== savedCompetition.competing
    )
      throw new Error("invalid hybrid contention participants");
  }
  if (
    observed.fault &&
    !source.settings.offline.some(
      (fault) =>
        fault.step === observed.fault?.step &&
        cards.some(
          (card) => card.node === fault.node && (fault.gpu === null || card.gpu === fault.gpu),
        ),
    )
  )
    throw new Error("unknown hybrid fault observation");
  if ((observed.delivery?.step ?? null) !== lastDelivery)
    throw new Error("last hybrid delivery observation differs from request terminals");
  return structuredClone(raw) as CompactRun;
}

export function createHybridRecord(
  id: string,
  name: string,
  scene: Scene,
  comparison: HybridComparison,
  selected: HybridPoint | null = null,
  origin: HybridRecord["origin"] = { session: null, sourceRevision: null, draftRevision: null },
): HybridRecord {
  return readHybridRecord(
    {
      id,
      name,
      scene,
      source: comparison.source,
      selected,
      origin,
      expected: comparison.runs.map((run) => compactRun(comparison, run, selected)),
    },
    scene === "B",
  );
}

export function readHybridRecord(raw: unknown, hasB: boolean): HybridRecord {
  const r = clusterFields(
    raw,
    ["id", "name", "scene", "source", "origin", "selected", "expected"],
    "hybrid record",
  );
  if (typeof r.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id) || typeof r.name !== "string")
    throw new Error("invalid hybrid record ID or name");
  const name = r.name.trim();
  if (!name || name.length > 64) throw new Error("invalid hybrid record name");
  const scene = readScene(r.scene, hasB);
  const source = readHybridSource(r.source);
  const plans = hybridPlans(source);
  const selected = r.selected === null ? null : readPoint(r.selected, plans);
  const meta = clusterFields(
    r.origin,
    ["session", "sourceRevision", "draftRevision"],
    "hybrid origin",
  );
  const origin = {
    session: meta.session === null ? null : integer(meta.session, "session"),
    sourceRevision:
      meta.sourceRevision === null ? null : integer(meta.sourceRevision, "sourceRevision"),
    draftRevision:
      meta.draftRevision === null ? null : integer(meta.draftRevision, "draftRevision"),
  };
  const expected = clusterArray(r.expected, plans.length, plans.length, "hybrid expected").map(
    (value, index) => readExpected(value, source, plans[index], selected),
  );
  return { id: r.id, name, scene, source, origin, selected, expected };
}

export function readHybridArchive(raw: unknown, hasB: boolean): HybridArchive {
  const archive = clusterFields(raw, ["version", "setups", "records"], "hybrid archive");
  if (archive.version !== 1) throw new Error("unknown hybrid archive version");
  const setups = clusterArray(archive.setups, 0, 2, "hybrid setups").map((value) =>
    readHybridSetup(value, hasB),
  );
  const records = clusterArray(archive.records, 0, 2, "hybrid records").map((value) =>
    readHybridRecord(value, hasB),
  );
  if (
    (!setups.length && !records.length) ||
    new Set(setups.map((setup) => setup.scene)).size !== setups.length ||
    new Set(records.map((record) => record.id)).size !== records.length
  )
    throw new Error("empty or duplicate hybrid archive");
  return { version: 1, setups, records };
}

function compareEvidence(saved: HybridRecord, computed: HybridComparison, actual: CompactRun[]) {
  const differences = compareFields(saved.expected, actual, `${saved.id}.expected`);
  return {
    status: differences.length ? ("different" as const) : ("consistent" as const),
    firstDifference: differences[0] ?? null,
    differences,
    computed,
  };
}

function unavailable(error: unknown) {
  return {
    status: "unavailable" as const,
    reason: error instanceof Error ? error.message : String(error),
    firstDifference: null,
    differences: [],
    computed: null,
  };
}

export function verifyHybridRecord(record: HybridRecord) {
  try {
    const saved = readHybridRecord(record, record.scene === "B");
    const computed = compareHybrid(saved.source);
    return compareEvidence(
      saved,
      computed,
      computed.runs.map((run) => compactRun(computed, run, saved.selected)),
    );
  } catch (error) {
    return unavailable(error);
  }
}

export async function verifyHybridRecordAsync(record: HybridRecord, cancelled: () => boolean) {
  try {
    if (cancelled()) throw new DOMException("Hybrid replay cancelled", "AbortError");
    const saved = readHybridRecord(record, record.scene === "B");
    const computed = await compareHybridAsync(saved.source, cancelled);
    if (computed === null) throw new DOMException("Hybrid replay cancelled", "AbortError");
    const actual: CompactRun[] = [];
    for (const run of computed.runs) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (cancelled()) throw new DOMException("Hybrid replay cancelled", "AbortError");
      actual.push(compactRun(computed, run, saved.selected));
    }
    if (cancelled()) throw new DOMException("Hybrid replay cancelled", "AbortError");
    return compareEvidence(saved, computed, actual);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return unavailable(error);
  }
}
