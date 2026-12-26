import {
  type EditableNode,
  exportNodeSetup,
  importNodeSetup,
  type StoredClusterNode,
} from "./cluster-setup.ts";
import { clusterArray, clusterFields } from "./cluster-source.ts";
import {
  expertDispatchGroups,
  expertExecutionOrder,
  expertTransferDuration,
} from "./expert-exchange.ts";
import { compareExpert, compareExpertAsync, observeExpert } from "./expert-scheduling.ts";
import { captureExpert, expertDirection, expertPlans, readExpertSource } from "./expert-source.ts";
import type {
  ExpertColumn,
  ExpertComparison,
  ExpertObservation,
  ExpertPlan,
  ExpertRun,
  ExpertSettings,
  ExpertSource,
} from "./expert-types.ts";
import { routingInteger } from "./instance-routing-source.ts";
import type { PipelineRecord } from "./pipeline-record.ts";
import type { TensorLink } from "./tensor-types.ts";

type Scene = "A" | "B";
export type ExpertPoint = { column: ExpertColumn; step: number };
export type ExpertSetup = { scene: Scene; nodes: StoredClusterNode[]; source: ExpertSource };
export type ExpertRecord = {
  id: string;
  name: string;
  scene: Scene;
  source: ExpertSource;
  origin: PipelineRecord["origin"];
  selected: ExpertPoint | null;
  expected: CompactRun[];
};
export type ExpertArchive = { version: 1; setups: ExpertSetup[]; records: ExpertRecord[] };

const maximum = Number.MAX_SAFE_INTEGER;
const integer = (value: unknown, field: string, max = maximum, min = 0) =>
  routingInteger(value, min, max, field);

function readScene(value: unknown, hasB: boolean): Scene {
  if (value !== "A" && (value !== "B" || !hasB)) throw new Error("invalid expert scene");
  return value;
}

type Difference = { path: string; expected: unknown; actual: unknown };
function evidenceLocation(item: unknown): string | undefined {
  if (!item || typeof item !== "object") return undefined;
  const value = item as Record<string, unknown>;
  if (typeof value.column === "string") return value.column;
  if (typeof value.request === "string" && typeof value.choice === "number")
    return `${value.request} position ${value.token} layer ${value.layer} choice ${value.choice}`;
  if (typeof value.direction === "string") {
    const ranks =
      typeof value.sender === "number" ? ` Rank ${value.sender} → ${value.receiver}` : "";
    return `${value.phase}${ranks} ${value.direction}`;
  }
  if (typeof value.rank === "number") return `Rank ${value.rank}`;
  if (typeof value.id === "string") return value.id;
  if (typeof value.request === "string") return value.request;
  return undefined;
}

export function compareFields(expected: unknown, actual: unknown, root: string, limit = Infinity) {
  const differences: Difference[] = [];
  function visit(a: unknown, b: unknown, path: string) {
    if (a === b || differences.length >= limit) return;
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
        const location = evidenceLocation(bb[key] ?? aa[key]);
        if (Array.isArray(b)) visit(aa[key], bb[key], `${path}[${location ?? key}]`);
        else {
          const value = bb[key] ?? aa[key];
          const step = value && typeof value === "object" && "step" in value ? value.step : null;
          visit(
            aa[key],
            bb[key],
            typeof step === "number" ? `${path}.${key}[step ${step}]` : `${path}.${key}`,
          );
        }
      }
      return;
    }
    differences.push({ path, expected: a, actual: b });
  }
  visit(expected, actual, root);
  return differences;
}

export function captureExpertSetup(
  scene: Scene,
  nodes: readonly EditableNode[],
  source: ExpertSource,
): ExpertSetup {
  const frozen = readExpertSource(source);
  const stored = frozen.nodes.map(({ node }) => {
    const matches = nodes.filter((item) => item.id === node);
    if (matches.length !== 1) throw new Error(`missing or duplicate expert node ${node}`);
    return exportNodeSetup({ ...matches[0], instances: [] });
  });
  return readExpertSetup({ scene, nodes: stored, source: frozen }, scene === "B");
}

export function openExpertSetup(setup: ExpertSetup) {
  const data = readExpertSetup(setup, setup.scene === "B");
  return { nodes: data.nodes.map(importNodeSetup), source: data.source };
}

export function readExpertSetup(raw: unknown, hasB: boolean): ExpertSetup {
  const data = clusterFields(raw, ["scene", "nodes", "source"], "expert.setup");
  const scene = readScene(data.scene, hasB);
  const source = readExpertSource(data.source);
  const stored = clusterArray(data.nodes, source.nodes.length, source.nodes.length, "setup.nodes");
  const editable = stored.map(importNodeSetup);
  if (editable.some((node) => node.instances.length))
    throw new Error("unexpected expert instances");
  const rebuilt = captureExpert(editable, source.settings);
  if (compareFields(source, rebuilt, "setup.source", 1).length)
    throw new Error("expert setup facts differ from editable nodes");
  const nodes = editable.map(exportNodeSetup);
  if (compareFields(stored, nodes, "setup.nodes", 1).length)
    throw new Error("expert setup nodes are not canonical");
  return { scene, nodes, source };
}

export function previewExpertRecord(
  nodes: readonly EditableNode[],
  settings: ExpertSettings,
  record: ExpertRecord,
) {
  const history = readExpertSource(record.source);
  const source = captureExpert(nodes, {
    ...settings,
    requests: structuredClone(history.settings.requests),
    offline: structuredClone(history.settings.offline),
    overrides: structuredClone(history.settings.overrides),
  });
  if (compareFields(history.model, source.model, "model", 1).length)
    throw new Error("当前模型定义或修订与历史不一致，请先恢复对应模型。");
  const current = {
    ...source,
    settings: {
      ...source.settings,
      requests: settings.requests,
      overrides: settings.overrides,
      offline: settings.offline,
    },
  };
  return {
    source,
    settings: source.settings,
    differences: compareFields(history, current, "source"),
  };
}

const landmarks = ["layer", "packet", "contention", "skew", "delivery", "fault"] as const;
const phases = ["common", "dispatch", "compute", "combine", "merge"] as const;

export type CompactObservation = Omit<ExpertObservation, "previous" | "next" | "events"> & {
  committed: ExpertObservation["active"];
};
type Observations = Record<(typeof landmarks)[number] | "selected", CompactObservation | null>;

export function committedAt(rows: Iterable<ExpertRun["rows"][number]>, step: number) {
  return [...rows].flatMap(({ id, outputs }) => {
    const position = outputs.indexOf(step);
    return position === -1 ? [] : [{ request: id, token: position + 1 }];
  });
}

function observationPoints(run: ExpertRun, selected: ExpertPoint | null) {
  const { landmarks: points, rows, end, plan } = run;
  const lastPosition = Math.max(-1, ...rows.flatMap(({ outputs }) => outputs));
  return {
    ...points,
    delivery: lastPosition < 0 ? null : lastPosition,
    selected:
      selected?.column === plan.column && end !== null && selected.step <= end
        ? selected.step
        : null,
  };
}

function compactObservation(
  comparison: ExpertComparison,
  run: ExpertRun,
  step: number | null,
  observe = (at: number) => observeExpert(comparison, run.plan.column, at),
): CompactObservation | null {
  if (step === null) return null;
  const { previous: _, next: __, events: ___, ...observation } = observe(step);
  return { ...observation, committed: committedAt(run.rows, step) };
}

function compactMetrics(run: ExpertRun) {
  const { plan, landmarks: _, ...metrics } = run;
  const { column, cards, pools, blockers } = plan;
  return { column, cards, pools, blockers, ...metrics };
}

export function compactRun(
  comparison: ExpertComparison,
  run: ExpertRun,
  selected: ExpertPoint | null,
  observe?: (step: number) => ExpertObservation,
) {
  const observations = Object.fromEntries(
    Object.entries(observationPoints(run, selected)).map(([key, step]) => [
      key,
      compactObservation(comparison, run, step, observe),
    ]),
  ) as Observations;
  return { ...compactMetrics(run), observations };
}
export type CompactRun = ReturnType<typeof compactRun>;

function readPoint(raw: unknown, plans: ExpertPlan[]): ExpertPoint {
  const fields = clusterFields(raw, ["column", "step"], "expert observation point");
  const plan = plans.find((plan) => plan.column === fields.column);
  if (!plan || plan.blockers.length) throw new Error("invalid expert observation column");
  return { column: plan.column, step: integer(fields.step, "selected step", plan.bound) };
}

function readRows(raw: unknown, source: ExpertSource, end: number) {
  const requests = source.settings.requests;
  const rows = new Map<string, ExpertRun["rows"][number]>();
  for (const [index, value] of clusterArray(
    raw,
    requests.length,
    requests.length,
    "expert rows",
  ).entries()) {
    const row = clusterFields(
      value,
      ["id", "arrival", "start", "end", "status", "reason", "outputs"],
      "expert row",
    );
    const request = requests[index];
    if (row.id !== request.id || row.arrival !== request.arrivalStep)
      throw new Error("unknown or out-of-order expert request");
    const terminal = integer(row.end, "row terminal step", end, request.arrivalStep);
    const start =
      row.start === null
        ? null
        : integer(row.start, "row admission step", terminal, request.arrivalStep);
    const outputs = clusterArray(row.outputs, 0, request.outputTokens, "row delivery steps");
    let previous = start ?? terminal;
    for (const delivery of outputs)
      previous = integer(delivery, "position delivery step", terminal, previous + 1);
    if (row.status === "delivered") {
      if (
        start === null ||
        outputs.length !== request.outputTokens ||
        previous !== terminal ||
        row.reason !== null
      )
        throw new Error("invalid delivered expert row");
    } else {
      const valid =
        row.status === "rejected"
          ? start === null && outputs.length === 0
          : row.status === "failed" && start !== null && outputs.length < request.outputTokens;
      if (
        !valid ||
        typeof row.reason !== "string" ||
        !row.reason.length ||
        row.reason.length > 1024
      )
        throw new Error("invalid rejected or failed expert row");
    }
    rows.set(request.id, row as ExpertRun["rows"][number]);
  }
  if (Math.max(...[...rows.values()].map((row) => row.end)) !== end)
    throw new Error("expert terminal step differs from final request");
  return rows;
}

function physicalDirections(source: ExpertSource) {
  const { members, links } = source.settings;
  const result = new Map<string, { link: TensorLink; remote: boolean }>();
  for (const sender of members) {
    for (const receiver of members) {
      if (sender === receiver) continue;
      const remote = sender.node !== receiver.node;
      const link = links.find(
        (link) =>
          link.enabled &&
          link.from === sender.node &&
          link.to === receiver.node &&
          link.fromGpu === (remote ? null : sender.gpu) &&
          link.toGpu === (remote ? null : receiver.gpu),
      );
      if (link) result.set(expertDirection(sender, receiver), { link, remote });
    }
  }
  return result;
}

type PhysicalDirections = ReturnType<typeof physicalDirections>;
type ReadRows = ReturnType<typeof readRows>;
const laneKey = (phase: string, direction: string) => JSON.stringify([phase, direction]);

function readDirections(
  raw: unknown,
  physical: PhysicalDirections,
  times: ExpertRun["times"],
  maxMessages: number,
  vector: number,
  maxPacket: number,
) {
  const lanes = new Set<string>();
  let sent = 0;
  let remote = 0;
  let messages = 0;
  for (const value of clusterArray(raw, 0, physical.size * 2, "expert directions")) {
    const d = clusterFields(
      value,
      ["direction", "remote", "phase", "sent", "busy", "queued", "messages", "completed"],
      "expert direction",
    );
    if (typeof d.direction !== "string" || (d.phase !== "dispatch" && d.phase !== "combine"))
      throw new Error("invalid expert direction or phase");
    const identity = physical.get(d.direction);
    const key = laneKey(d.phase, d.direction);
    if (!identity || d.remote !== identity.remote || lanes.has(key))
      throw new Error("unknown or duplicate expert direction");
    lanes.add(key);

    const count = integer(d.messages, "direction packet count", maxMessages);
    const completed = integer(d.completed, "direction completed packets", count);
    const busy = integer(d.busy, "direction busy steps", times[d.phase]);
    integer(d.queued, "direction queued steps", Math.min(maximum, count * times[d.phase]));
    const bytes = integer(d.sent, "direction sent bytes", count * maxPacket, completed * vector);
    const { latency, bandwidth } = identity.link;
    // Every completed packet occupies at least one whole vector's service interval.
    // Rounding only the aggregate bytes can otherwise hide missing per-packet steps.
    const packetMinimum = BigInt(expertTransferDuration(vector, identity.link));
    if (
      BigInt(busy) < BigInt(completed) * packetMinimum ||
      BigInt(bytes) > BigInt(Math.max(0, busy - completed * latency)) * BigInt(bandwidth)
    )
      throw new Error("expert direction bytes exceed elapsed latency and bandwidth");
    if (count === completed) {
      // A fully delivered direction consists exclusively of whole-vector packets.
      // The lower/upper convex envelopes bound the sum of rounded service times
      // over all packet-size distributions compatible with the aggregate payload.
      if (bytes % vector !== 0 || (count === 0 && busy !== 0))
        throw new Error("invalid completed expert direction payload or busy steps");
      const n = BigInt(count);
      const total = BigInt(bytes / vector);
      const claimed = BigInt(busy);
      const sizes = maxPacket / vector;
      const costs = Array.from({ length: sizes }, (_, i) =>
        BigInt(expertTransferDuration((i + 1) * vector, identity.link)),
      );
      let aboveMinimum = count === 0;
      let belowMaximum = count === 0;
      for (let i = 1; i <= sizes; i++) {
        const left = BigInt(i) * n;
        if (left > total) break;
        for (let j = i; j <= sizes; j++) {
          const right = BigInt(j) * n;
          if (right < total) continue;
          const denominator = BigInt(j - i || 1);
          const bound =
            i === j
              ? costs[i - 1] * n
              : costs[i - 1] * (right - total) + costs[j - 1] * (total - left);
          aboveMinimum ||= claimed * denominator >= bound;
          belowMaximum ||= claimed * denominator <= bound;
        }
      }
      if (!aboveMinimum || !belowMaximum)
        throw new Error("invalid completed expert direction busy steps");
    }
    sent += bytes;
    if (identity.remote) remote += bytes;
    messages += count;
  }
  return { sent, remote, messages };
}

const observationFields = [
  "step",
  "committed",
  "round",
  "layer",
  "phase",
  "since",
  "active",
  "entry",
  "terminals",
  "tickets",
  "matrix",
  "messages",
  "execution",
];
const ticketFields = ["request", "token", "layer", "choice", "expert", "weight", "home", "owner"];
const messageFields = [
  "phase",
  "sender",
  "receiver",
  "direction",
  "ready",
  "start",
  "end",
  "bytes",
  "sent",
  "complete",
  "tickets",
  "previous",
];

function checkMessages(
  raw: unknown,
  tickets: ExpertObservation["tickets"],
  observationStep: number,
  phase: unknown,
  source: ExpertSource,
  physical: PhysicalDirections,
  vector: number,
) {
  const { members } = source.settings;
  const groups = expertDispatchGroups(tickets, members.length);
  const seen = new Set<string>();
  const remoteGroups = groups.reduce(
    (sum, byOwner, home) =>
      sum + byOwner.filter((indices, owner) => home !== owner && indices.length > 0).length,
    0,
  );
  const dispatchCount = remoteGroups;
  const combineCount = phase === "combine" || phase === "merge" ? remoteGroups : 0;
  const packetCount = dispatchCount + combineCount;
  const messages = clusterArray(raw, packetCount, packetCount, "observation packets");
  const last = new Map<string, { index: number; end: number | null }>();
  for (const [index, value] of messages.entries()) {
    const m = clusterFields(value, messageFields, "expert packet");
    const expectedPhase = index < dispatchCount ? "dispatch" : "combine";
    if (m.phase !== expectedPhase) throw new Error("invalid packet phase");
    const sender = integer(m.sender, "packet sender Rank", members.length - 1);
    const receiver = integer(m.receiver, "packet receiver Rank", members.length - 1);
    const direction = expertDirection(members[sender], members[receiver]);
    const identity = physical.get(direction);
    const key = JSON.stringify([m.phase, sender, receiver]);
    if (sender === receiver || !identity || m.direction !== direction || seen.has(key))
      throw new Error("unknown or duplicate expert packet direction");
    seen.add(key);

    const expected = m.phase === "dispatch" ? groups[sender][receiver] : groups[receiver][sender];
    if (!expected.length || compareFields(m.tickets, expected, "packet.tickets", 1).length)
      throw new Error("invalid packet ticket coordinates or return placement");
    const bytes = expected.length * vector;
    if (m.bytes !== bytes) throw new Error("invalid expert packet payload");
    const sent = integer(m.sent, "packet sent bytes", bytes);
    if (m.complete !== (sent === bytes)) throw new Error("invalid expert packet completion");
    const ready = integer(m.ready, "packet ready step", observationStep);
    const start =
      m.start === null ? null : integer(m.start, "packet start step", observationStep, ready);
    const finish =
      m.end === null ? null : integer(m.end, "packet end step", observationStep, start ?? ready);
    if (start === null) {
      if (sent !== 0 || (finish !== null && finish < ready))
        throw new Error("unstarted packet sent bytes");
    } else {
      const { latency, bandwidth } = identity.link;
      const elapsed = (finish ?? observationStep) - start;
      const duration = expertTransferDuration(bytes, identity.link);
      if (
        elapsed > duration ||
        sent > Math.max(0, elapsed - latency) * bandwidth ||
        (m.complete && (finish === null || elapsed !== duration)) ||
        (!m.complete && elapsed === duration)
      )
        throw new Error("packet bytes exceed elapsed latency and bandwidth");
    }
    const lane = laneKey(expectedPhase, direction);
    const previous = last.get(lane);
    if (m.previous !== (previous?.index ?? null))
      throw new Error("invalid expert packet predecessor");
    if (previous && start !== null && (previous.end === null || start < previous.end))
      throw new Error("overlapping packets on one physical direction");
    last.set(lane, { index, end: finish });
  }
}

function observationReader(
  source: ExpertSource,
  plan: ExpertPlan,
  physical: PhysicalDirections,
  rows: ReadRows,
  end: number,
  maxRounds: number,
  validateTickets?: (tickets: ExpertObservation["tickets"]) => void,
) {
  const { requests, window, layers, overrides } = source.settings;
  const moe = source.model.definition.moe;
  if (!moe) throw new Error("missing expert model");
  const rowOrder = new Map(requests.map(({ id }, index) => [id, index]));
  const byId = new Map(
    requests.map((request, index) => [request.id, { request, home: plan.requests[index].home }]),
  );
  const replacements = new Map(
    overrides.map((override) => [
      JSON.stringify([override.request, override.token, override.layer]),
      override.choices,
    ]),
  );
  const degree = plan.cards.length;
  const count = moe.activeExperts;
  const rank = (value: unknown) => integer(value, "observation Rank", degree - 1);
  function requestAt(id: unknown, token: unknown, time: number) {
    const identity = typeof id === "string" ? byId.get(id) : undefined;
    const row = typeof id === "string" ? rows.get(id) : undefined;
    if (!identity || !row || row.start === null || time < row.start || time > row.end)
      throw new Error("unknown or inactive expert observation request");
    const position = integer(token, "observation position", identity.request.outputTokens, 1);
    if ((row.outputs[position - 2] ?? 0) > time || (row.outputs[position - 1] ?? end) < time)
      throw new Error("expert observation position is outside its delivery interval");
    return identity;
  }

  return function readObservation(raw: unknown): CompactObservation | null {
    if (raw === null) return null;
    const o = clusterFields(raw, observationFields, "expert observation");
    const time = integer(o.step, "observation step", end);
    if (compareFields(o.committed, committedAt(rows.values(), time), "committed", 1).length)
      throw new Error("invalid committed expert positions");
    if (o.round !== null) integer(o.round, "observation round", maxRounds, 1);
    if (o.layer !== null) integer(o.layer, "observation layer", source.model.definition.layers, 1);
    if (
      o.phase !== null &&
      (!phases.some((phase) => phase === o.phase) ||
        o.round === null ||
        o.layer === null ||
        o.since === null ||
        (o.phase !== "common" && !layers.some((layer) => layer === o.layer)))
    )
      throw new Error("invalid expert observation phase");
    if (o.since !== null) integer(o.since, "phase start step", time);

    const active = new Set<unknown>();
    for (const value of clusterArray(o.active, 0, window, "observation active positions")) {
      const item = clusterFields(value, ["request", "token"], "active expert position");
      requestAt(item.request, item.token, time);
      if (active.has(item.request)) throw new Error("duplicate active expert request");
      active.add(item.request);
    }
    const entries = new Set<unknown>();
    for (const value of clusterArray(o.entry, 0, requests.length, "observation entries")) {
      const item = clusterFields(value, ["request", "reason"], "expert entry");
      const row = typeof item.request === "string" ? rows.get(item.request) : undefined;
      if (
        !row ||
        time < row.arrival ||
        time > (row.start ?? row.end) ||
        typeof item.reason !== "string" ||
        !item.reason.length ||
        item.reason.length > 1024 ||
        entries.has(item.request)
      )
        throw new Error("unknown or duplicate expert observation entry");
      entries.add(item.request);
    }
    const terminals = new Set<unknown>();
    for (const value of clusterArray(o.terminals, 0, requests.length, "observation terminals")) {
      const item = clusterFields(value, ["request", "status", "step"], "expert terminal");
      const row = typeof item.request === "string" ? rows.get(item.request) : undefined;
      if (
        !row ||
        item.status !== row.status ||
        item.step !== row.end ||
        row.end > time ||
        terminals.has(item.request)
      )
        throw new Error("invalid expert observation terminal");
      terminals.add(item.request);
    }

    const seenTickets = new Set<string>();
    const positions = new Map<unknown, unknown>();
    const matrix = Array.from({ length: degree }, () => Array<number>(degree).fill(0));
    const tickets = clusterArray(o.tickets, 0, window * count, "observation tickets");
    for (const value of tickets) {
      const ticket = clusterFields(value, ticketFields, "expert ticket");
      const identity = requestAt(ticket.request, ticket.token, time);
      const pick = integer(ticket.choice, "ticket choice", count, 1);
      if (ticket.layer !== o.layer || !layers.some((layer) => layer === ticket.layer))
        throw new Error("invalid expert ticket layer");
      if (positions.has(ticket.request) && positions.get(ticket.request) !== ticket.token)
        throw new Error("multiple positions for one request in an expert layer");
      positions.set(ticket.request, ticket.token);
      const key = JSON.stringify([ticket.request, ticket.token, ticket.layer]);
      const selection = (replacements.get(key) ?? identity.request.choices)[pick - 1];
      const owner = rank(ticket.owner);
      if (
        ticket.home !== identity.home ||
        ticket.expert !== selection.expert ||
        ticket.weight !== selection.weight ||
        !plan.cards[owner].experts.includes(selection.expert) ||
        (plan.column === "replica" && owner !== identity.home)
      )
        throw new Error("invalid expert ticket member, expert or weight");
      const ticketKey = JSON.stringify([key, pick]);
      if (seenTickets.has(ticketKey)) throw new Error("duplicate expert ticket coordinates");
      seenTickets.add(ticketKey);
      matrix[identity.home][owner] += 1;
    }
    if (tickets.length !== count * positions.size)
      throw new Error("incomplete expert ticket coordinates");
    if (tickets.length || (Array.isArray(o.matrix) && o.matrix.length)) {
      if (compareFields(o.matrix, matrix, "matrix", 1).length)
        throw new Error("expert matrix differs from its ticket coordinates");
    } else clusterArray(o.matrix, 0, 0, "empty observation matrix");

    const ticketsAt = tickets as ExpertObservation["tickets"];
    validateTickets?.(ticketsAt);
    const execution = tickets.length ? expertExecutionOrder(ticketsAt, degree, rowOrder) : [];
    if (compareFields(o.execution, execution, "execution", 1).length)
      throw new Error("invalid expert execution lists");

    checkMessages(o.messages, ticketsAt, time, o.phase, source, physical, plan.vector);
    return raw as CompactObservation;
  };
}

const clockFields = ["firstToken", "firstDelivery", "lastDelivery", "end"];
const metricFields = ["sent", "remote", "messages", "rounds", "local", "choices"];
const listFields = ["rows", "ranks", "directions", "hits"];
const observationNames = [...landmarks, "selected"];

export function readExpected(
  raw: unknown,
  source: ExpertSource,
  plan: ExpertPlan,
  selected: ExpertPoint | null,
  validateTickets?: (tickets: ExpertObservation["tickets"]) => void,
): CompactRun {
  const values = clusterFields(
    raw,
    [
      "column",
      "cards",
      "pools",
      "blockers",
      ...listFields,
      ...clockFields,
      ...metricFields,
      "times",
      "observations",
    ],
    "expert column",
  );
  const { column, blockers, cards, pools } = plan;
  if (values.column !== column) throw new Error("invalid expert column order");
  for (const [key, expected] of Object.entries({ blockers, cards, pools })) {
    if (compareFields(values[key], expected, key, 1).length)
      throw new Error(`invalid expert column ${key}`);
  }
  const observations = clusterFields(values.observations, observationNames, "expert observations");
  const times = clusterFields(values.times, [...phases, "idle"], "expert phase times");
  const expert = source.model.definition.moe;
  if (!expert) throw new Error("missing expert model");
  const hits = clusterArray(
    values.hits,
    expert.routedExperts,
    expert.routedExperts,
    "expert hit counts",
  );

  if (blockers.length) {
    if (
      clockFields.some((key) => values[key] !== null) ||
      metricFields.some((key) => values[key] !== 0) ||
      listFields.some(
        (key) => key !== "hits" && (!Array.isArray(values[key]) || values[key].length),
      ) ||
      hits.some((hit) => hit !== 0) ||
      Object.values(times).some((value) => value !== 0) ||
      Object.values(observations).some((value) => value !== null)
    )
      throw new Error("blocked expert column has dynamic evidence");
    return structuredClone(raw) as CompactRun;
  }

  const end = integer(values.end, "expert column terminal step", plan.bound);
  const maxRounds = source.settings.requests.reduce((total, row) => total + row.outputTokens, 0);
  const maxChoices = maxRounds * source.settings.layers.length * expert.activeExperts;
  const maxMessages = 2 * maxChoices;
  const choices = integer(values.choices, "expert choice count", maxChoices);
  const local = integer(values.local, "local expert choices", choices);
  const messages = integer(values.messages, "expert packet count", maxMessages);
  const sent = integer(values.sent, "expert sent bytes", maxMessages * plan.vector);
  const remote = integer(values.remote, "expert remote bytes", sent);
  integer(values.rounds, "expert round count", maxRounds);

  const totalHits = hits.reduce<number>(
    (total, value) => total + integer(value, "expert hits", choices),
    0,
  );
  if (totalHits !== choices || (column === "replica" && local !== choices))
    throw new Error("expert hit counts or local choices do not balance");

  const totalTime = Object.entries(times).reduce(
    (sum, [phase, value]) => sum + integer(value, `${phase} steps`, end),
    0,
  );
  if (totalTime !== end) throw new Error("expert phase times do not balance");

  const rows = readRows(values.rows, source, end);
  const delivered = [...rows.values()].filter((row) => row.status === "delivered");
  const outputs = [...rows.values()].flatMap((row) => row.outputs);
  const firstToken = outputs.length ? Math.min(...outputs) : null;
  const firstDelivery = delivered.length ? Math.min(...delivered.map((row) => row.end)) : null;
  const lastDelivery = delivered.length ? Math.max(...delivered.map((row) => row.end)) : null;
  if (
    values.firstToken !== firstToken ||
    values.firstDelivery !== firstDelivery ||
    values.lastDelivery !== lastDelivery
  )
    throw new Error("expert delivery clocks differ from request terminals");

  let rankChoices = 0;
  for (const [index, value] of clusterArray(
    values.ranks,
    cards.length,
    cards.length,
    "expert ranks",
  ).entries()) {
    const r = clusterFields(
      value,
      ["rank", "peak", "peakStep", "peakOrder", "peakRequests", "busy", "wait", "choices"],
      "expert Rank",
    );
    const card = cards[index];
    if (r.rank !== card.rank) throw new Error("invalid expert Rank metrics mapping");
    const peak = integer(r.peak, "Rank peak bytes", card.available, card.weight + card.buffer);
    const peakStep = integer(r.peakStep, "Rank peak step", end);
    integer(
      r.peakOrder,
      "Rank peak event order",
      (maxMessages + maxRounds * source.model.definition.layers + 1) * 64,
    );
    const peakRequests = clusterArray(
      r.peakRequests,
      0,
      source.settings.window,
      "Rank peak requests",
    );
    if (new Set(peakRequests).size !== peakRequests.length)
      throw new Error("duplicate expert peak request");
    let residentAndActive = card.weight + card.buffer;
    for (const id of peakRequests) {
      const row = typeof id === "string" ? rows.get(id) : undefined;
      const budget = plan.requests.find((request) => request.id === id && request.home === index);
      if (!row || row.start === null || row.start > peakStep || row.end < peakStep || !budget)
        throw new Error("invalid expert peak request");
      residentAndActive += budget.bytes;
    }
    if (peak !== residentAndActive) throw new Error("expert Rank peak bytes do not balance");
    integer(r.busy, "Rank busy steps", end);
    integer(r.wait, "Rank wait steps", end);
    rankChoices += integer(r.choices, "Rank choices", choices);
  }
  if (rankChoices !== choices) throw new Error("expert Rank choice counts do not balance");

  const physical = physicalDirections(source);
  const directionCounts = readDirections(
    values.directions,
    physical,
    times as ExpertRun["times"],
    maxMessages,
    plan.vector,
    source.settings.window * expert.activeExperts * plan.vector,
  );
  if (
    directionCounts.sent !== sent ||
    directionCounts.remote !== remote ||
    directionCounts.messages !== messages
  )
    throw new Error("expert physical direction totals do not balance");

  const readObservation = observationReader(
    source,
    plan,
    physical,
    rows,
    end,
    maxRounds,
    validateTickets,
  );
  const observed = Object.fromEntries(
    observationNames.map((name) => [name, readObservation(observations[name])]),
  );
  if ((observed.selected?.step ?? null) !== (selected?.column === column ? selected.step : null))
    throw new Error("selected expert observation mismatch");
  if (
    observed.fault &&
    !source.settings.offline.some((fault) => fault.step === observed.fault?.step)
  )
    throw new Error("unknown expert fault observation");
  if ([...rows.values()].some((row) => row.status === "failed" && row.end !== observed.fault?.step))
    throw new Error("missing expert fault termination");
  if ((observed.delivery?.step ?? null) !== (outputs.length ? Math.max(...outputs) : null))
    throw new Error("last expert position observation differs from request terminals");
  if (
    observed.contention &&
    !observed.contention.messages.some((message) => message.previous !== null)
  )
    throw new Error("missing expert contention predecessor");
  if (observed.packet && !observed.packet.messages.length)
    throw new Error("missing first expert packet");
  if (observed.packet === null && messages > 0)
    throw new Error("missing expert packet observation");
  if (observed.layer && !source.settings.layers.some((layer) => layer === observed.layer?.layer))
    throw new Error("invalid expert layer observation");
  return structuredClone(raw) as CompactRun;
}

export function createExpertRecord(
  id: string,
  name: string,
  scene: Scene,
  comparison: ExpertComparison,
  selected: ExpertPoint | null = null,
  origin: ExpertRecord["origin"] = { session: null, sourceRevision: null, draftRevision: null },
): ExpertRecord {
  return readExpertRecord(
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

export function readExpertRecord(raw: unknown, hasB: boolean): ExpertRecord {
  const r = clusterFields(
    raw,
    ["id", "name", "scene", "source", "origin", "selected", "expected"],
    "expert record",
  );
  if (typeof r.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id) || typeof r.name !== "string")
    throw new Error("invalid expert record ID or name");
  const name = r.name.trim();
  if (!name || name.length > 64) throw new Error("invalid expert record name");
  const scene = readScene(r.scene, hasB);
  const source = readExpertSource(r.source);
  const plans = expertPlans(source);
  const selected = r.selected === null ? null : readPoint(r.selected, plans);
  const meta = clusterFields(
    r.origin,
    ["session", "sourceRevision", "draftRevision"],
    "expert origin",
  );
  const origin = {
    session: meta.session === null ? null : integer(meta.session, "session"),
    sourceRevision:
      meta.sourceRevision === null ? null : integer(meta.sourceRevision, "sourceRevision"),
    draftRevision:
      meta.draftRevision === null ? null : integer(meta.draftRevision, "draftRevision"),
  };
  const expected = clusterArray(r.expected, plans.length, plans.length, "expert expected").map(
    (value, index) => readExpected(value, source, plans[index], selected),
  );
  return { id: r.id, name, scene, source, origin, selected, expected };
}

export function readExpertArchive(raw: unknown, hasB: boolean): ExpertArchive {
  const archive = clusterFields(raw, ["version", "setups", "records"], "expert archive");
  if (archive.version !== 1) throw new Error("unknown expert archive version");
  const setups = clusterArray(archive.setups, 0, 2, "expert setups").map((value) =>
    readExpertSetup(value, hasB),
  );
  const records = clusterArray(archive.records, 0, 2, "expert records").map((value) =>
    readExpertRecord(value, hasB),
  );
  if (
    (!setups.length && !records.length) ||
    new Set(setups.map((setup) => setup.scene)).size !== setups.length ||
    new Set(records.map((record) => record.id)).size !== records.length
  )
    throw new Error("empty or duplicate expert archive");
  return { version: 1, setups, records };
}

function compareEvidence(saved: ExpertRecord, computed: ExpertComparison, actual: CompactRun[]) {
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

export function verifyExpertRecord(record: ExpertRecord) {
  try {
    const saved = readExpertRecord(record, record.scene === "B");
    const computed = compareExpert(saved.source);
    return compareEvidence(
      saved,
      computed,
      computed.runs.map((run) => compactRun(computed, run, saved.selected)),
    );
  } catch (error) {
    return unavailable(error);
  }
}

export async function verifyExpertRecordAsync(record: ExpertRecord, cancelled: () => boolean) {
  try {
    if (cancelled()) throw new DOMException("Expert replay cancelled", "AbortError");
    const saved = readExpertRecord(record, record.scene === "B");
    const computed = await compareExpertAsync(saved.source, cancelled);
    if (computed === null) throw new DOMException("Expert replay cancelled", "AbortError");
    const actual: CompactRun[] = [];
    for (const run of computed.runs) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (cancelled()) throw new DOMException("Expert replay cancelled", "AbortError");
      actual.push(compactRun(computed, run, saved.selected));
    }
    if (cancelled()) throw new DOMException("Expert replay cancelled", "AbortError");
    return compareEvidence(saved, computed, actual);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return unavailable(error);
  }
}

/** Validate an additional compact observation using the same bounded physical reader as v15. */
export function readExpertPlanObservation(
  raw: unknown,
  source: ExpertSource,
  plan: ExpertPlan,
  metrics: CompactRun,
  validateTickets?: (tickets: ExpertObservation["tickets"]) => void,
): CompactObservation | null {
  if (raw === null) return null;
  if (metrics.end === null) throw Error("Blocked expert plan cannot have an observation");
  const rows = readRows(metrics.rows, source, metrics.end);
  const maxRounds = source.settings.requests.reduce(
    (sum, request) => sum + request.outputTokens,
    0,
  );
  return observationReader(
    source,
    plan,
    physicalDirections(source),
    rows,
    metrics.end,
    maxRounds,
    validateTickets,
  )(raw);
}
