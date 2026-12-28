import { clusterArray, clusterFields } from "./cluster-source.ts";
import {
  type BalanceChoicePoint,
  describeBalanceTickets,
  locateBalanceRun,
  observeBalanceRun,
} from "./expert-balance.ts";
import { expertTransferDuration } from "./expert-exchange.ts";
import type { RebalancePoint } from "./expert-rebalance-record.ts";
import {
  integer,
  lanes,
  type MetricsEvidence,
  same,
  vector,
} from "./expert-rebalance-record-metrics.ts";
import type { DecisionReason, RebalanceBatch, RebalanceRun } from "./expert-rebalance-types.ts";
import type { BalancePlan, BalanceSource } from "./expert-replication.ts";
import { expertDirection } from "./expert-source.ts";
import type { ExpertObservation, ExpertPhase, ExpertTicket } from "./expert-types.ts";

type Group = { active: [row: number, token: number][]; owners: number[] };
type Choice = {
  point: BalanceChoicePoint;
  group: Group;
  scores: [rank: number, projected: number][];
};
type Packet = {
  batch: number;
  layer: number;
  round: number;
  direction: string;
  sender: number;
  receiver: number;
  ready: number;
  start: number;
  end: number;
  sent: number;
  bytes: number;
  complete: boolean;
  group: Group;
};
type Delivery = { batch: number; step: number; rows: [row: number, token: number][] };
type Position = Pick<ExpertObservation, "round" | "layer" | "phase" | "since">;

export type KeyEvidence = {
  switch: number | null;
  rejection: number | null;
  failure: { batch: number; step: number | null } | null;
  winner: { batch: number; actual: Choice; baseline: Choice } | null;
  packet: Packet | null;
  delivery: Delivery | null;
  selected: Position | null;
};

type Context = { source: BalanceSource; layout: BalancePlan; actual: MetricsEvidence };
type Batch = { index: number; reason: DecisionReason; actual: MetricsEvidence };

function freezeGroup(batch: RebalanceBatch, observation: ExpertObservation): Group {
  const requests = batch.source.source.settings.requests;
  return {
    active: observation.tickets
      .filter((ticket) => ticket.choice === 1)
      .map(({ request, token }) => [requests.findIndex(({ id }) => id === request), token]),
    owners: observation.tickets.map(({ owner }) => owner),
  };
}

function freezeChoice(batch: RebalanceBatch, step: number, key: BalanceChoicePoint): Choice {
  const observation = observeBalanceRun(batch.source.source, batch.run, step);
  const decision = observation.decisions.find(
    ({ ticket }) =>
      ticket.request === key.request &&
      ticket.token === key.token &&
      ticket.layer === key.layer &&
      ticket.choice === key.choice,
  );
  if (!decision) throw Error("rebalance: missing choice evidence");
  return {
    point: {
      request: key.request,
      token: key.token,
      layer: key.layer,
      choice: key.choice,
      step,
      owner: decision.ticket.owner,
    },
    group: freezeGroup(batch, observation),
    scores: decision.candidates.map(({ rank, projected }) => [rank, projected]),
  };
}

function freezePacket(batch: RebalanceBatch, start: number): Packet {
  const source = batch.source.source;
  const observation = observeBalanceRun(source, batch.run, start);
  const packet = observation.messages.find((item) => item.start === start);
  const lane = lanes(source).find(
    (item) => item.phase === "dispatch" && item.direction === packet?.direction,
  );
  if (!packet || !lane || !observation.round || !observation.layer)
    throw Error("rebalance: missing first packet evidence");
  const finish = start + expertTransferDuration(packet.bytes, lane);
  const end = Math.min(finish, batch.run.result.landmarks.fault ?? Infinity);
  return {
    batch: batch.index,
    layer: observation.layer,
    round: observation.round,
    direction: packet.direction,
    sender: packet.sender,
    receiver: packet.receiver,
    ready: packet.ready,
    start,
    end,
    sent: Math.min(packet.bytes, Math.max(0, end - start - lane.latency) * lane.bandwidth),
    bytes: packet.bytes,
    complete: end === finish,
    group: freezeGroup(batch, observation),
  };
}

function lastDelivery(
  batches: { index: number; rows: { outputs: number[] }[] }[],
): Delivery | null {
  for (const { index, rows } of batches.toReversed()) {
    const step = Math.max(-1, ...rows.flatMap(({ outputs }) => outputs));
    if (step >= 0) {
      return {
        batch: index,
        step,
        rows: rows.flatMap(({ outputs }, row) => {
          const token = outputs.indexOf(step) + 1;
          return token ? [[row, token]] : [];
        }),
      };
    }
  }
  return null;
}

export function freezeKeys(
  run: RebalanceRun,
  baseline: RebalanceRun,
  point: RebalancePoint | null,
): KeyEvidence {
  const { batches } = run;
  const failure = batches.find(
    ({ run }) => run.result.end === null || run.result.landmarks.fault !== null,
  );
  const packetBatch = batches.find(({ run }) => run.result.landmarks.packet !== null);
  const packetStep = packetBatch?.run.result.landmarks.packet;
  const packet =
    packetBatch && typeof packetStep === "number" ? freezePacket(packetBatch, packetStep) : null;
  const difference = batches.find(({ difference }) => difference !== null);
  let winner: KeyEvidence["winner"] = null;
  if (difference?.difference) {
    const key = difference.difference;
    const staticBatch = baseline.batches[difference.index - 1];
    const baselineStep = locateBalanceRun(
      staticBatch.source.source,
      staticBatch.run,
      key.request,
      key.token,
      key.layer,
      "dispatch",
    );
    if (baselineStep === null) throw Error("rebalance: missing static choice evidence");
    winner = {
      batch: difference.index,
      actual: freezeChoice(difference, key.step, key),
      baseline: freezeChoice(staticBatch, baselineStep, key),
    };
  }
  let selected: Position | null = null;
  if (point?.column === run.column) {
    const batch = batches[point.batch - 1];
    const end = batch?.run.result.end;
    if (end === null || end === undefined || point.step > end)
      throw Error("rebalance: selected point is outside the batch");
    const { round, layer, phase, since } = observeBalanceRun(
      batch.source.source,
      batch.run,
      point.step,
    );
    selected = { round, layer, phase, since };
  }
  return {
    switch: batches.find(({ reason }) => reason === "approved")?.index ?? null,
    rejection:
      batches.find(({ reason }) => reason === "incomplete" || reason === "gain")?.index ?? null,
    failure: failure ? { batch: failure.index, step: failure.run.result.landmarks.fault } : null,
    winner,
    packet,
    delivery: lastDelivery(batches.map(({ index, run }) => ({ index, rows: run.result.rows }))),
    selected,
  };
}

function readGroup(raw: unknown, context: Context, layer: number, step: number) {
  const { actual, layout } = context;
  const { settings, model } = context.source.source;
  const activeExperts = model.definition.moe?.activeExperts ?? 0;
  const item = clusterFields(raw, ["active", "owners"], "rebalance key group");
  const active = Array.from(
    clusterArray(item.active, 1, settings.window, "key active rows"),
    (raw): Group["active"][number] => {
      const [rawRow, rawToken] = clusterArray(raw, 2, 2, "key active row");
      const row = integer(rawRow, "key row", actual.rows.length - 1);
      const request = settings.requests[row];
      const token = integer(rawToken, "key position", request.outputTokens, 1);
      const [start, end, , outputs] = actual.rows[row];
      if (
        start === null ||
        start > step ||
        end <= step ||
        token > outputs.length + 1 ||
        (token > 1 && outputs[token - 2] > step) ||
        (outputs[token - 1] ?? Infinity) <= step
      )
        throw Error("rebalance: key row is outside its active position");
      return [row, token];
    },
  );
  if (active.some(([row], index) => index > 0 && active[index - 1][0] >= row))
    throw Error("rebalance: invalid key row order");
  const groupRows = new Set(active.map(([row]) => row));
  for (const [index, [start, end]] of actual.rows.entries()) {
    if (start !== null && start <= step && step < end && !groupRows.has(index))
      throw Error("rebalance: key group omits an active row");
  }
  const owners = vector(
    item.owners,
    active.length * activeExperts,
    settings.members.length - 1,
    "key owners",
  );
  const tickets: ExpertTicket[] = active.flatMap(([row, token], index) => {
    const request = settings.requests[row];
    const home = layout.plan.requests[row].home;
    const choices =
      settings.overrides.find(
        (entry) => entry.request === request.id && entry.token === token && entry.layer === layer,
      )?.choices ?? request.choices;
    return choices.map(({ expert, weight }, choice) => ({
      request: request.id,
      token,
      layer,
      choice: choice + 1,
      expert,
      weight,
      home,
      owner: owners[index * activeExperts + choice],
    }));
  });
  const decisions = describeBalanceTickets(context.source.source, layout, tickets);
  return { group: { active, owners }, decisions, tickets };
}

function readChoice(raw: unknown, context: Context): Choice {
  const { actual } = context;
  if (actual.end === null) throw Error("rebalance: blocked key choice");
  const item = clusterFields(raw, ["point", "group", "scores"], "rebalance key choice");
  const fields = clusterFields(
    item.point,
    ["request", "token", "layer", "choice", "step", "owner"],
    "rebalance choice point",
  );
  const { layer } = fields;
  const { layers } = context.source.source.settings;
  if (typeof layer !== "number" || !layers.includes(layer))
    throw Error("rebalance: invalid key choice layer");
  const step = integer(fields.step, "key choice step", (actual.fault ?? actual.end) - 1);
  const { group, decisions } = readGroup(item.group, context, layer, step);
  const decision = decisions.find(
    ({ ticket }) =>
      ticket.request === fields.request &&
      ticket.token === fields.token &&
      ticket.choice === fields.choice,
  );
  if (!decision || decision.ticket.owner !== fields.owner)
    throw Error("rebalance: invalid key choice winner");
  const scores = decision.candidates.map(({ rank, projected }): Choice["scores"][number] => [
    rank,
    projected,
  ]);
  same(item.scores, scores, "key candidate scores");
  const { request, token, choice, owner } = decision.ticket;
  return { point: { request, token, layer, choice, step, owner }, group, scores };
}

function readPacket(raw: unknown, context: Context, batch: number): Packet {
  const item = clusterFields(
    raw,
    [
      "batch",
      "layer",
      "round",
      "direction",
      "sender",
      "receiver",
      "ready",
      "start",
      "end",
      "sent",
      "bytes",
      "complete",
      "group",
    ],
    "rebalance first packet",
  );
  const { actual, layout } = context;
  const source = context.source.source;
  if (actual.end === null || item.batch !== batch)
    throw Error("rebalance: invalid first packet batch");
  const { layer } = item;
  if (typeof layer !== "number" || !source.settings.layers.includes(layer))
    throw Error("rebalance: invalid first packet layer");
  const round = integer(item.round, "packet round", actual.rounds, 1);
  const start = integer(item.start, "first packet start", (actual.fault ?? actual.end) - 1);
  same(item.ready, start, "first packet queue time");
  const members = source.settings.members;
  const sender = integer(item.sender, "packet sender", members.length - 1);
  const receiver = integer(item.receiver, "packet receiver", members.length - 1);
  const direction = expertDirection(members[sender], members[receiver]);
  const physical = lanes(source);
  const index = physical.findIndex(
    (lane) => lane.phase === "dispatch" && lane.direction === direction,
  );
  const stats = actual.directions.find(([key]) => key === index);
  if (sender === receiver || item.direction !== direction || !stats)
    throw Error("rebalance: invalid first packet direction");
  const lane = physical[index];
  const { group, tickets } = readGroup(item.group, context, layer, start);
  const bytes =
    tickets.filter(({ home, owner }) => home === sender && owner === receiver).length *
    layout.plan.vector;
  if (!bytes) throw Error("rebalance: packet missing physical tickets");
  const endOfService = start + expertTransferDuration(bytes, lane);
  const end = Math.min(endOfService, actual.fault ?? Infinity);
  if (end > actual.end || end - start > stats[2])
    throw Error("rebalance: packet exceeds direction service");
  const sent = Math.min(bytes, Math.max(0, end - start - lane.latency) * lane.bandwidth);
  const complete = end === endOfService;
  if (sent > stats[1] || (complete ? stats[5] === 0 : stats[4] === stats[5]))
    throw Error("rebalance: packet bytes or completion exceed direction totals");
  same(
    [item.bytes, item.sent, item.end, item.complete],
    [bytes, sent, end, complete],
    "packet interval",
  );
  return {
    batch,
    layer,
    round,
    direction,
    sender,
    receiver,
    ready: start,
    start,
    end,
    sent,
    bytes,
    complete,
    group,
  };
}

const phases: readonly ExpertPhase[] = ["common", "dispatch", "compute", "combine", "merge"];
function readPosition(raw: unknown, point: RebalancePoint, context: Context): Position {
  const { step } = point;
  const { actual } = context;
  if (actual.end === null || step > actual.end) throw Error("rebalance: invalid selected step");
  const item = clusterFields(
    raw,
    ["round", "layer", "phase", "since"],
    "rebalance selected evidence",
  );
  if (item.phase === null) {
    same([item.round, item.layer, item.since], [null, null, null], "idle selected position");
    return { round: null, layer: null, phase: null, since: null };
  }
  const phase = phases.find((phase) => phase === item.phase);
  if (!phase) throw Error("rebalance: invalid selected phase");
  const { source } = context.source;
  const round = integer(item.round, "selected round", actual.rounds, 1);
  const layer = integer(item.layer, "selected layer", source.model.definition.layers, 1);
  const since = integer(item.since, "selected phase start", step);
  if (
    (phase !== "common" && !source.settings.layers.includes(layer)) ||
    (actual.fault !== null && step > actual.fault) ||
    (step === actual.end &&
      step !== actual.fault &&
      !actual.rows.some((row) => row[3].at(-1) === step))
  )
    throw Error("rebalance: impossible selected phase");
  return { phase, round, layer, since };
}

export function readKeys(
  raw: unknown,
  batches: Batch[],
  contexts: Context[],
  baseline: Context[] | undefined,
  selected: RebalancePoint | null,
): KeyEvidence {
  const item = clusterFields(
    raw,
    ["switch", "rejection", "failure", "winner", "packet", "delivery", "selected"],
    "rebalance key evidence",
  );
  const firstSwitch = batches.find(({ reason }) => reason === "approved")?.index ?? null;
  const rejection =
    batches.find(({ reason }) => reason === "incomplete" || reason === "gain")?.index ?? null;
  const failed = batches.find(({ actual }) => actual.end === null || actual.fault !== null);
  const failure = failed ? { batch: failed.index, step: failed.actual.fault } : null;
  const delivery = lastDelivery(
    batches.map(({ index, actual }) => ({
      index,
      rows: actual.rows.map((row) => ({ outputs: row[3] })),
    })),
  );
  same(
    [item.switch, item.rejection, item.failure, item.delivery],
    [firstSwitch, rejection, failure, delivery],
    "key decisions, failure or delivery",
  );

  const index = contexts.findIndex(({ actual }) => actual.directions.length > 0);
  const packet = index < 0 ? null : readPacket(item.packet, contexts[index], index + 1);
  if (packet === null) same(item.packet, null, "unexpected packet evidence");
  const selectedEvidence = selected
    ? readPosition(item.selected, selected, contexts[selected.batch - 1])
    : null;
  if (!selected) same(item.selected, null, "unexpected selected evidence");

  let winner: KeyEvidence["winner"] = null;
  if (item.winner !== null) {
    if (!baseline) throw Error("rebalance: unexpected static divergence");
    const value = clusterFields(
      item.winner,
      ["batch", "actual", "baseline"],
      "rebalance first winner",
    );
    const batch = integer(value.batch, "winner batch", batches.length, 1);
    if (batch === 1 || firstSwitch === null || firstSwitch >= batch)
      throw Error("rebalance: winner changed before layout");
    const actual = readChoice(value.actual, contexts[batch - 1]);
    const reference = readChoice(value.baseline, baseline[batch - 1]);
    const key = ({ point: p }: Choice) => [p.request, p.token, p.layer, p.choice];
    same(key(actual), key(reference), "aligned choice key");
    if (actual.point.owner === reference.point.owner)
      throw Error("rebalance: winner did not change");
    winner = { batch, actual, baseline: reference };
  }
  return {
    switch: firstSwitch,
    rejection,
    failure,
    winner,
    packet,
    delivery,
    selected: selectedEvidence,
  };
}
