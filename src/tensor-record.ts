import {
  type EditableNode,
  exportNodeSetup,
  importNodeSetup,
  type StoredClusterNode,
} from "./cluster-setup.ts";
import { clusterArray, clusterFields } from "./cluster-source.ts";
import { routingInteger } from "./instance-routing-source.ts";
import type { PipelineRecord } from "./pipeline-record.ts";
import { tensorPlan } from "./tensor-ring.ts";
import { compareTensor, compareTensorAsync, observeTensor } from "./tensor-scheduling.ts";
import { captureTensor, readTensorSource, tensorBudget } from "./tensor-source.ts";
import type {
  TensorComparison,
  TensorObservation,
  TensorPlan,
  TensorPoint,
  TensorRow,
  TensorRun,
  TensorSource,
} from "./tensor-types.ts";

type Scene = "A" | "B";
export type TensorSetup = { scene: Scene; nodes: StoredClusterNode[]; source: TensorSource };
export type TensorRecord = {
  id: string;
  name: string;
  scene: Scene;
  source: TensorSource;
  origin: PipelineRecord["origin"];
  selected: TensorPoint | null;
  expected: CompactRun[];
};
export type TensorArchive = { version: 1; setups: TensorSetup[]; records: TensorRecord[] };

const maximum = Number.MAX_SAFE_INTEGER;
const integer = (value: unknown, field: string, max = maximum) =>
  routingInteger(value, 0, max, field);
function readScene(value: unknown, hasB: boolean): Scene {
  if (value !== "A" && (value !== "B" || !hasB)) throw new Error("invalid tensor scene");
  return value;
}

type Difference = { path: string; expected: unknown; actual: unknown };
function evidenceLocation(item: unknown, array: boolean): string | undefined {
  if (!item || typeof item !== "object") return undefined;
  const value = item as Record<string, unknown>;
  if (array) {
    if (typeof value.degree === "number") return `TP=${value.degree}`;
    if (typeof value.rank === "number") return `Rank ${value.rank}`;
    if (typeof value.sender === "number") return `sender ${value.sender} ${value.direction}`;
    if (typeof value.id === "string") return value.id;
    if (typeof value.direction === "string") return value.direction;
  }
  if (typeof value.request === "string" && typeof value.round === "number")
    return `${value.request} token ${value.token} layer ${value.layer} ${value.part} ${value.phase} round ${value.round}`;
  return undefined;
}
function differences(expected: unknown, actual: unknown, root: string, limit = Infinity) {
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
      const aa = a as Record<string, unknown>,
        bb = b as Record<string, unknown>;
      for (const key of new Set([...Object.keys(bb), ...Object.keys(aa)])) {
        const location = evidenceLocation(bb[key] ?? aa[key], Array.isArray(b));
        const field = Array.isArray(b) && location !== undefined ? path : `${path}.${key}`;
        visit(aa[key], bb[key], location === undefined ? field : `${field}[${location}]`);
      }
      return;
    }
    result.push({ path, expected: a, actual: b });
  }
  visit(expected, actual, root);
  return result;
}

export function captureTensorSetup(
  scene: Scene,
  nodes: readonly EditableNode[],
  source: TensorSource,
): TensorSetup {
  const frozen = readTensorSource(source);
  const stored = frozen.nodes.map(({ node }) => {
    const matches = nodes.filter((item) => item.id === node);
    if (matches.length !== 1) throw new Error(`missing or duplicate tensor node ${node}`);
    return exportNodeSetup({ ...matches[0], instances: [] });
  });
  return readTensorSetup({ scene, nodes: stored, source: frozen }, scene === "B");
}

export function openTensorSetup(setup: TensorSetup) {
  const data = readTensorSetup(setup, setup.scene === "B");
  return { nodes: data.nodes.map(importNodeSetup), source: data.source };
}

export function readTensorSetup(raw: unknown, hasB: boolean): TensorSetup {
  const data = clusterFields(raw, ["scene", "nodes", "source"], "tensor.setup");
  const scene = readScene(data.scene, hasB);
  const source = readTensorSource(data.source);
  const stored = clusterArray(data.nodes, source.nodes.length, source.nodes.length, "setup.nodes");
  const editable = stored.map(importNodeSetup);
  if (editable.some((node) => node.instances.length))
    throw new Error("unexpected tensor instances");
  const rebuilt = captureTensor(editable, source.settings);
  if (differences(source, rebuilt, "setup.source", 1).length)
    throw new Error("tensor setup facts differ from editable nodes");
  const nodes = editable.map(exportNodeSetup);
  if (differences(stored, nodes, "setup.nodes", 1).length)
    throw new Error("tensor setup nodes are not canonical");
  return { scene, nodes, source };
}

const pointFields = ["degree", "request", "token", "layer", "part", "phase", "round"];
const degrees = (source: TensorSource) =>
  source.settings.members.length === 4 ? [1, 2, 4] : [1, 2];
function readPoint(raw: unknown, source: TensorSource): TensorPoint {
  const p = clusterFields(raw, pointFields, "tensor point");
  const degree = degrees(source).find((n) => n > 1 && n === p.degree);
  const request = source.settings.requests.find((q) => q.id === p.request);
  if (!degree || !request) throw new Error("unknown tensor observation degree or request");
  if (p.part !== "attention" && p.part !== "ffn") throw new Error("tensor observation part");
  if (p.phase !== "reduce-scatter" && p.phase !== "all-gather")
    throw new Error("tensor observation phase");
  return {
    degree,
    request: request.id,
    token: routingInteger(p.token, 1, request.outputTokens, "observation token"),
    layer: routingInteger(p.layer, 1, source.model.definition.layers, "observation layer"),
    part: p.part,
    phase: p.phase,
    round: integer(p.round, "observation round", degree - 2),
  };
}

function roundOffset(point: TensorPoint, plan: TensorPlan) {
  const rounds = plan.degree - 1;
  const round = (point.phase === "all-gather" ? rounds : 0) + point.round;
  const attentionEnd = plan.attentionSteps + 2 * rounds * plan.roundSteps;
  const start = point.part === "attention" ? plan.attentionSteps : attentionEnd + plan.ffnSteps;
  return (
    (point.token - 1) * plan.tokenSteps +
    (point.layer - 1) * plan.layerSteps +
    start +
    round * plan.roundSteps
  );
}

function terminalRound(row: TensorRow, plan: TensorPlan): TensorPoint | null {
  if (row.start === null || row.start === row.end || plan.degree === 1) return null;
  const elapsed = row.end - row.start - 1;
  const token = Math.floor(elapsed / plan.tokenSteps) + 1;
  const tokenOffset = elapsed % plan.tokenSteps;
  const layer = Math.floor(tokenOffset / plan.layerSteps) + 1;
  const layerOffset = tokenOffset % plan.layerSteps;
  const phaseRounds = plan.degree - 1;
  const ffnStart = plan.attentionSteps + 2 * phaseRounds * plan.roundSteps;
  const part = layerOffset < ffnStart ? "attention" : "ffn";
  const offset =
    layerOffset - (part === "attention" ? plan.attentionSteps : ffnStart + plan.ffnSteps);
  if (offset < 0) return null;
  const round = Math.floor(offset / plan.roundSteps);
  return {
    degree: plan.degree,
    request: row.id,
    token,
    layer,
    part,
    phase: round < phaseRounds ? "reduce-scatter" : "all-gather",
    round: round % phaseRounds,
  };
}

function observationEvidence(observation: TensorObservation | null | undefined) {
  if (!observation) return null;
  const { transfers, ...point } = observation;
  return {
    ...point,
    transfers: transfers.map(
      ({ sender, receiver, direction, block, start, end, sent, complete }) => ({
        sender,
        receiver,
        direction,
        block,
        start,
        end,
        sent,
        complete,
      }),
    ),
  };
}
type CompactObservation = NonNullable<ReturnType<typeof observationEvidence>>;

function compactRun(source: TensorSource, run: TensorRun, selected: TensorPoint | null) {
  const {
    degree,
    plan,
    rows,
    ranks,
    directions,
    blockers,
    end,
    compute,
    communication,
    sent,
    remote,
    rounds,
    collectives,
    messages,
    deliveredTokens,
    discardedTokens,
    speedup,
    efficiency,
  } = run;
  const admitted = rows.reduce<TensorRow | null>(
    (first, row) =>
      row.start !== null && (first?.start == null || row.start < first.start) ? row : first,
    null,
  );
  const failed = rows.find((row) => row.status === "failed");
  const terminal = failed ? terminalRound(failed, plan) : null;
  const first =
    degree > 1 && admitted
      ? observationEvidence(
          observeTensor(run, {
            degree,
            request: admitted.id,
            token: 1,
            layer: 1,
            part: "attention",
            phase: "reduce-scatter",
            round: 0,
          }),
        )
      : null;
  const queued = first && plan.edges.find((edge) => edge.start > 0);
  const fault =
    end === null
      ? undefined
      : source.settings.offline
          .filter(
            (event) =>
              event.step <= end &&
              source.settings.members
                .slice(0, degree)
                .some(
                  (member) =>
                    event.node === member.node && (event.gpu === null || event.gpu === member.gpu),
                ),
          )
          .sort((a, b) => a.step - b.step)[0];
  const last = rows
    .filter((row) => row.status === "delivered")
    .reduce<TensorRow | null>(
      (previous, row) => (!previous || previous.end < row.end ? row : previous),
      null,
    );
  const completeBytes = directions.reduce(
    (sum, direction) => sum + direction.completed * plan.chunk,
    0,
  );
  return {
    degree,
    end,
    blockers,
    rows,
    cards: source.settings.members.slice(0, degree).map(({ node, gpu }, rank) => ({
      node,
      gpu,
      rank,
      weight: run.budget.cards.find((card) => card.rank === rank)?.weight ?? null,
      stats: ranks.find((stats) => stats.rank === rank) ?? null,
    })),
    directions: directions.map((direction) => ({
      ...direction,
      completeBytes: direction.completed * plan.chunk,
      interruptedBytes: direction.sent - direction.completed * plan.chunk,
    })),
    compute,
    communication,
    sent,
    remote,
    rounds,
    collectives,
    messages,
    completeBytes,
    interruptedBytes: sent - completeBytes,
    deliveredTokens,
    discardedTokens,
    speedup,
    efficiency,
    observations: {
      first,
      queue:
        first && queued
          ? { step: first.start, sender: queued.sender, direction: queued.direction }
          : null,
      fault: fault
        ? {
            step: fault.step,
            node: fault.node,
            gpu: fault.gpu,
            request: failed?.id ?? null,
            observation: terminal ? observationEvidence(observeTensor(run, terminal)) : null,
          }
        : null,
      last: last ? { step: last.end, request: last.id, token: last.outputs } : null,
      selected:
        selected?.degree === degree ? observationEvidence(observeTensor(run, selected)) : null,
    },
  };
}
type CompactRun = ReturnType<typeof compactRun>;

function readExpected(
  raw: unknown,
  source: TensorSource,
  degree: number,
  selected: TensorPoint | null,
): CompactRun {
  const run = clusterFields(
    raw,
    [
      "degree",
      "end",
      "blockers",
      "rows",
      "cards",
      "directions",
      "compute",
      "communication",
      "sent",
      "remote",
      "rounds",
      "collectives",
      "messages",
      "completeBytes",
      "interruptedBytes",
      "deliveredTokens",
      "discardedTokens",
      "speedup",
      "efficiency",
      "observations",
    ],
    "tensor expected run",
  );
  if (run.degree !== degree) throw new Error("invalid tensor degree order");
  const plan = tensorPlan(source, degree);
  const budget = tensorBudget(source, degree);
  const canRun = plan.blockers.length === 0 && budget.blockers.length === 0;
  const blockers = clusterArray(run.blockers, canRun ? 0 : 1, canRun ? 0 : 204, "run blockers");
  if (
    blockers.some((b) => typeof b !== "string" || !b.length || b.length > 512) ||
    new Set(blockers).size !== blockers.length
  )
    throw new Error("invalid tensor blocker");
  if (!canRun && run.end !== null) throw new Error("blocked tensor run has a terminal step");
  const end = canRun ? integer(run.end, "terminal step", plan.bound) : 0;
  const step = (value: unknown, field: string) => integer(value, `${field} step`, end);
  const outputs = canRun ? source.settings.requests.reduce((sum, q) => sum + q.outputTokens, 0) : 0;
  const maxCollectives = degree > 1 ? outputs * source.model.definition.layers * 2 : 0;
  const maxRounds = maxCollectives * 2 * (degree - 1);
  const maxMessages = maxRounds * degree;
  const maxSent = maxMessages * plan.chunk;
  integer(run.compute, "compute steps", end);
  integer(run.communication, "communication steps", degree > 1 ? end : 0);
  integer(run.deliveredTokens, "delivered tokens", outputs);
  integer(run.discardedTokens, "discarded tokens", outputs);
  integer(run.rounds, "round count", maxRounds);
  integer(run.collectives, "collective count", maxCollectives);
  integer(run.messages, "message count", maxMessages);
  for (const key of ["sent", "remote", "completeBytes", "interruptedBytes"])
    integer(run[key], `${key} bytes`, maxSent);
  for (const key of ["speedup", "efficiency"]) {
    const ratio = run[key];
    if (
      ratio !== null &&
      (!canRun ||
        typeof ratio !== "number" ||
        !Number.isFinite(ratio) ||
        ratio <= 0 ||
        ratio > plan.bound * 8)
    )
      throw new Error(`invalid tensor ${key}`);
  }

  const rows = new Map<string, { start: number | null; end: number; status: unknown }>();
  const rowCount = canRun ? source.settings.requests.length : 0;
  for (const value of clusterArray(run.rows, rowCount, rowCount, "run rows")) {
    const row = clusterFields(
      value,
      [
        "id",
        "arrival",
        "start",
        "end",
        "status",
        "reason",
        "slots",
        "shortages",
        "outputs",
        "wait",
      ],
      "run row",
    );
    const input = source.settings.requests.find((q) => q.id === row.id);
    if (!input || rows.has(input.id) || row.arrival !== input.arrivalStep)
      throw new Error("invalid tensor request identity");
    const terminal = step(row.end, "request terminal");
    const start = row.start === null ? null : step(row.start, "request admission");
    const made = integer(row.outputs, "request outputs", input.outputTokens);
    if (
      terminal < input.arrivalStep ||
      (start !== null && (start < input.arrivalStep || start >= terminal))
    )
      throw new Error("invalid request step order");
    if (
      (row.status === "delivered" &&
        (start === null || made !== input.outputTokens || row.reason !== null)) ||
      (row.status === "failed" &&
        (start === null || made === input.outputTokens || row.reason !== "tensor-offline")) ||
      (row.status === "rejected" &&
        (start !== null ||
          made !== 0 ||
          (row.reason !== "tensor-offline" &&
            row.reason !== "context" &&
            row.reason !== "alone-memory"))) ||
      (row.status !== "delivered" && row.status !== "failed" && row.status !== "rejected")
    )
      throw new Error("invalid tensor request outcome");
    const group = source.settings.engine === "vllm" ? 16 : 1;
    const slots = Math.ceil((input.inputTokens + input.outputTokens) / group) * group;
    routingInteger(row.slots, 1, slots, "request slots");
    for (const shortage of clusterArray(row.shortages, degree, degree, "request shortages"))
      integer(shortage, "request shortage bytes");
    integer(row.wait, "request wait steps", terminal - input.arrivalStep);
    rows.set(input.id, { start, end: terminal, status: row.status });
  }

  clusterArray(run.cards, degree, degree, "run cards").forEach((value, rank) => {
    const card = clusterFields(value, ["rank", "node", "gpu", "weight", "stats"], "card evidence");
    const member = source.settings.members[rank];
    if (card.rank !== rank || card.node !== member.node || card.gpu !== member.gpu)
      throw new Error("invalid tensor Rank identity");
    const cost = budget.cards.find((entry) => entry.rank === rank);
    if (cost) integer(card.weight, "weight bytes", 2 * source.model.definition.parameters);
    else if (card.weight !== null) throw new Error("unavailable Rank weight");
    if (canRun && cost) {
      const stats = clusterFields(
        card.stats,
        ["rank", "peak", "peakStep", "busy", "wait", "syncWait", "sent", "received"],
        "Rank stats",
      );
      if (stats.rank !== rank) throw new Error("invalid stats Rank");
      integer(stats.peak, "peak bytes", cost.available);
      step(stats.peakStep, "peak");
      for (const key of ["busy", "wait", "syncWait"]) integer(stats[key], `${key} steps`, end);
      for (const key of ["sent", "received"])
        integer(stats[key], `${key} bytes`, maxRounds * plan.chunk);
    } else if (card.stats !== null) {
      throw new Error("unavailable Rank stats");
    }
  });

  const directions = new Map(canRun ? plan.edges.map((edge) => [edge.direction, edge.remote]) : []);
  for (const value of clusterArray(
    run.directions,
    directions.size,
    directions.size,
    "run directions",
  )) {
    const direction = clusterFields(
      value,
      [
        "direction",
        "remote",
        "sent",
        "busy",
        "queued",
        "completed",
        "completeBytes",
        "interruptedBytes",
      ],
      "direction evidence",
    );
    if (
      typeof direction.direction !== "string" ||
      !directions.has(direction.direction) ||
      direction.remote !== directions.get(direction.direction)
    )
      throw new Error("invalid or repeated physical direction");
    const edgeCount = plan.edges.filter((edge) => edge.direction === direction.direction).length;
    directions.delete(direction.direction);
    integer(direction.busy, "direction busy steps", end);
    integer(direction.queued, "direction queued steps", end * edgeCount);
    integer(direction.completed, "direction message count", maxRounds * edgeCount);
    // Counters are historical claims. Allow independent in-range changes so replay can explain them.
    for (const key of ["sent", "completeBytes", "interruptedBytes"])
      integer(direction[key], `direction ${key} bytes`, maxSent);
  }

  function readObservation(raw: unknown): CompactObservation | null {
    if (raw === null) return null;
    const o = clusterFields(
      raw,
      [...pointFields, "start", "end", "complete", "transfers"],
      "observation",
    );
    const point = readPoint(Object.fromEntries(pointFields.map((key) => [key, o[key]])), source);
    const row = rows.get(point.request);
    if (
      degree !== point.degree ||
      !row ||
      row.start === null ||
      row.start + roundOffset(point, plan) >= row.end
    )
      throw new Error("observation refers to an unexecuted tensor round");
    const start = step(o.start, "observation start");
    const terminal = step(o.end, "observation end");
    if (
      start < row.start ||
      start >= terminal ||
      terminal > row.end ||
      terminal - start > plan.roundSteps ||
      typeof o.complete !== "boolean"
    )
      throw new Error("invalid observation step interval");
    const senders = new Set<number>();
    for (const value of clusterArray(
      o.transfers,
      o.complete ? degree : 1,
      degree,
      "observation transfers",
    )) {
      const t = clusterFields(
        value,
        ["sender", "receiver", "direction", "block", "start", "end", "sent", "complete"],
        "observation transfer",
      );
      const sender = integer(t.sender, "sender Rank", degree - 1);
      if (senders.has(sender)) throw new Error("duplicate observation sender Rank");
      senders.add(sender);
      const edge = plan.edges.find((edge) => edge.sender === sender);
      if (!edge || edge.receiver !== t.receiver || edge.direction !== t.direction)
        throw new Error("invalid observation receiver Rank or direction");
      integer(t.block, "observation block", degree - 1);
      const from = step(t.start, "transfer start"),
        to = step(t.end, "transfer end");
      if (from < start || from >= to || to > terminal || to - from > edge.end - edge.start)
        throw new Error("invalid transfer step interval");
      const sent = integer(t.sent, "transfer bytes", plan.chunk);
      // A historical claim may differ from replay, but it cannot exceed the physical
      // direction's payload capacity within its own observed interval.
      const capacity = Math.max(0, to - from - edge.latency) * edge.bandwidth;
      if (sent > capacity)
        throw new Error("invalid transfer bytes for elapsed latency and bandwidth");
      if (
        typeof t.complete !== "boolean" ||
        (o.complete && !t.complete) ||
        (t.complete && sent !== plan.chunk) ||
        (!t.complete && sent === plan.chunk)
      )
        throw new Error("invalid transfer state");
    }
    return raw as CompactObservation;
  }

  const o = clusterFields(
    run.observations,
    ["first", "queue", "fault", "last", "selected"],
    "observations",
  );
  const first = readObservation(o.first);
  if (
    first &&
    (first.token !== 1 ||
      first.layer !== 1 ||
      first.part !== "attention" ||
      first.phase !== "reduce-scatter" ||
      first.round !== 0)
  )
    throw new Error("invalid first tensor observation");
  const observation = readObservation(o.selected);
  if (
    observation &&
    (!selected ||
      pointFields.some(
        (key) => observation[key as keyof TensorPoint] !== selected[key as keyof TensorPoint],
      ))
  )
    throw new Error("selected tensor observation mismatch");
  if (o.queue !== null) {
    const q = clusterFields(o.queue, ["step", "sender", "direction"], "queue observation");
    const edge = plan.edges.find((edge) => edge.sender === q.sender);
    if (
      !first ||
      !edge ||
      !edge.start ||
      edge.direction !== q.direction ||
      step(q.step, "queue") < first.start ||
      Number(q.step) >= first.end
    )
      throw new Error("invalid tensor queue observation");
  }
  if (o.fault !== null) {
    const f = clusterFields(
      o.fault,
      ["step", "node", "gpu", "request", "observation"],
      "fault observation",
    );
    const time = step(f.step, "offline");
    if (
      !canRun ||
      !source.settings.offline.some(
        (fault) =>
          fault.node === f.node &&
          fault.gpu === f.gpu &&
          fault.step === time &&
          source.settings.members
            .slice(0, degree)
            .some(
              (member) =>
                member.node === fault.node && (fault.gpu === null || member.gpu === fault.gpu),
            ),
      )
    )
      throw new Error("unknown tensor fault observation");
    const row = typeof f.request === "string" ? rows.get(f.request) : undefined;
    if (f.request !== null && (!row || row.status !== "failed" || row.end !== time))
      throw new Error("invalid tensor fault request");
    const interrupted = readObservation(f.observation);
    if (interrupted && (interrupted.request !== f.request || interrupted.end !== time))
      throw new Error("invalid interrupted tensor round");
  }
  if (o.last !== null) {
    const last = clusterFields(o.last, ["step", "request", "token"], "last delivery");
    const q = source.settings.requests.find((q) => q.id === last.request);
    const row = q && rows.get(q.id);
    if (
      !q ||
      !row ||
      row.start === null ||
      row.status !== "delivered" ||
      step(last.step, "delivery") <= row.start ||
      Number(last.step) > row.end ||
      last.token !== q.outputTokens
    )
      throw new Error("invalid tensor delivery observation");
  }
  return structuredClone(raw) as CompactRun;
}

export function createTensorRecord(
  id: string,
  name: string,
  scene: Scene,
  comparison: TensorComparison,
  selected: TensorPoint | null = null,
  origin: TensorRecord["origin"] = { session: null, sourceRevision: null, draftRevision: null },
): TensorRecord {
  return readTensorRecord(
    {
      id,
      name,
      scene,
      source: comparison.source,
      selected,
      origin,
      expected: comparison.runs.map((run) => compactRun(comparison.source, run, selected)),
    },
    scene === "B",
  );
}

export function readTensorRecord(raw: unknown, hasB: boolean): TensorRecord {
  const r = clusterFields(
    raw,
    ["id", "name", "scene", "source", "origin", "selected", "expected"],
    "tensor record",
  );
  if (
    typeof r.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(r.id) ||
    typeof r.name !== "string" ||
    !r.name.trim() ||
    r.name.length > 64
  )
    throw new Error("invalid tensor record ID or name");
  const scene = readScene(r.scene, hasB);
  const source = readTensorSource(r.source);
  const selected = r.selected === null ? null : readPoint(r.selected, source);
  const meta = clusterFields(
    r.origin,
    ["session", "sourceRevision", "draftRevision"],
    "tensor origin",
  );
  const origin = {
    session: meta.session === null ? null : integer(meta.session, "session"),
    sourceRevision:
      meta.sourceRevision === null ? null : integer(meta.sourceRevision, "sourceRevision"),
    draftRevision:
      meta.draftRevision === null ? null : integer(meta.draftRevision, "draftRevision"),
  };
  const columns = degrees(source);
  const expected = clusterArray(r.expected, columns.length, columns.length, "tensor expected").map(
    (value, i) => readExpected(value, source, columns[i], selected),
  );
  return { id: r.id, name: r.name, scene, source, origin, selected, expected };
}

export function readTensorArchive(raw: unknown, hasB: boolean): TensorArchive {
  const r = clusterFields(raw, ["version", "setups", "records"], "tensor archive");
  if (r.version !== 1) throw new Error("unknown tensor archive version");
  const setups = clusterArray(r.setups, 0, 2, "tensor setups").map((x) => readTensorSetup(x, hasB));
  const records = clusterArray(r.records, 0, 2, "tensor records").map((x) =>
    readTensorRecord(x, hasB),
  );
  if (
    (!setups.length && !records.length) ||
    new Set(setups.map((s) => s.scene)).size !== setups.length ||
    new Set(records.map((r) => r.id)).size !== records.length
  )
    throw new Error("empty or duplicate tensor archive");
  return { version: 1, setups, records };
}

function compareEvidence(saved: TensorRecord, computed: TensorComparison) {
  const actual = computed.runs.map((run) => compactRun(computed.source, run, saved.selected));
  const changes = differences(saved.expected, actual, `${saved.id}.expected`);
  return {
    status: changes.length ? ("different" as const) : ("consistent" as const),
    firstDifference: changes[0] ?? null,
    differences: changes,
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

export function verifyTensorRecord(record: TensorRecord) {
  try {
    const saved = readTensorRecord(record, record.scene === "B");
    return compareEvidence(saved, compareTensor(saved.source));
  } catch (error) {
    return unavailable(error);
  }
}

export async function verifyTensorRecordAsync(record: TensorRecord, cancelled: () => boolean) {
  try {
    if (cancelled()) throw new DOMException("Tensor replay cancelled", "AbortError");
    const saved = readTensorRecord(record, record.scene === "B");
    return compareEvidence(saved, await compareTensorAsync(saved.source, cancelled));
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return unavailable(error);
  }
}
