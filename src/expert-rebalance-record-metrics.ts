import { clusterArray, clusterFields } from "./cluster-source.ts";
import type { BalanceRun } from "./expert-balance.ts";
import { expertTransferDuration } from "./expert-exchange.ts";
import { compareFields } from "./expert-record.ts";
import type { BalancePlan } from "./expert-replication.ts";
import { expertDirection } from "./expert-source.ts";
import type { ExpertRun, ExpertSource } from "./expert-types.ts";
import { routingInteger } from "./instance-routing-source.ts";

const phases = ["idle", "common", "dispatch", "compute", "combine", "merge"] as const;
const rowStatus = ["context", "alone-memory", "expert-offline"] as const;
export const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
export const integer = (value: unknown, path: string, max = Number.MAX_SAFE_INTEGER, min = 0) =>
  routingInteger(value, min, max, path);

export function same(actual: unknown, expected: unknown, path: string) {
  if (compareFields(actual, expected, path, 1).length) throw Error(`rebalance: invalid ${path}`);
}

export function vector(raw: unknown, count: number, max: number, field: string) {
  return Array.from(clusterArray(raw, count, count, field), (item) => integer(item, field, max));
}

type Row = [start: number | null, end: number, reason: string | null, outputs: number[]];
type Rank = [peak: number, step: number, order: number, rows: number, busy: number, wait: number];
type Direction = [
  lane: number,
  sent: number,
  busy: number,
  queued: number,
  messages: number,
  completed: number,
];

export type TimingEvidence = { end: number | null; blockers: string[]; rows: Row[] };
export type MetricsEvidence = TimingEvidence & {
  fault: number | null;
  rounds: number;
  local: number;
  times: number[];
  ranks: Rank[];
  directions: Direction[];
  assigned: number[];
  computed: number[] | null;
  delivered: number[] | null;
};

export function lanes(source: ExpertSource) {
  const enabled = source.settings.links
    .filter((link) => link.enabled)
    .map((link) => ({
      ...link,
      direction: JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu]),
    }))
    .sort((a, b) => (a.direction < b.direction ? -1 : Number(a.direction > b.direction)));
  return (["dispatch", "combine"] as const).flatMap((phase) =>
    enabled.map((item) => ({ ...item, phase })),
  );
}

export function freezeTiming(run: ExpertRun): TimingEvidence {
  return {
    end: run.end,
    blockers: run.plan.blockers,
    rows: run.rows.map(({ start, end, reason, outputs }) => [start, end, reason, outputs]),
  };
}

export function freezeMetrics(run: BalanceRun, source: ExpertSource): MetricsEvidence {
  const { result, shares } = run;
  const directions = lanes(source);
  const rowOrder = new Map(result.rows.map(({ id }, index) => [id, index]));
  const assigned = shares.map((item) => item.assigned);
  const computed = shares.map((item) => item.computed);
  const delivered = shares.map((item) => item.delivered);
  return {
    ...freezeTiming(result),
    fault: result.landmarks.fault,
    rounds: result.rounds,
    local: result.local,
    times: phases.map((phase) => result.times[phase]),
    ranks: result.ranks.map(({ peak, peakStep, peakOrder, peakRequests, busy, wait }) => [
      peak,
      peakStep,
      peakOrder,
      sum(peakRequests.map((id) => 2 ** (rowOrder.get(id) ?? -1))),
      busy,
      wait,
    ]),
    directions: result.directions.map(
      ({ phase, direction, sent, busy, queued, messages, completed }) => [
        directions.findIndex((lane) => lane.phase === phase && lane.direction === direction),
        sent,
        busy,
        queued,
        messages,
        completed,
      ],
    ),
    assigned,
    computed: computed.every((count, i) => count === assigned[i]) ? null : computed,
    delivered: delivered.every((count, i) => count === computed[i]) ? null : delivered,
  };
}

export function complete(result: TimingEvidence) {
  return result.end !== null && result.rows.every((row) => row[2] === null);
}

export function readTiming(
  raw: Record<string, unknown>,
  source: ExpertSource,
  layout: BalancePlan,
) {
  const { plan } = layout;
  same(raw.blockers, plan.blockers, "preflight blockers");
  if (plan.blockers.length) {
    same(raw.end, null, "blocked terminal step");
    same(raw.rows, [], "blocked rows");
    return { end: null, blockers: plan.blockers, rows: [] } satisfies TimingEvidence;
  }
  const end = integer(raw.end, "batch terminal step", plan.bound);
  const { requests, context, offline } = source.settings;
  const firstOffline = Math.min(Infinity, ...offline.map(({ step }) => step));
  const rows = Array.from(
    clusterArray(raw.rows, requests.length, requests.length, "rows"),
    (item, index): Row => {
      const [rawStart, rawEnd, rawReason, rawOutputs] = clusterArray(item, 4, 4, "row");
      const request = requests[index];
      const budget = plan.requests[index];
      const card = plan.cards[budget.home];
      const arrival = request.arrivalStep;
      const terminal = integer(rawEnd, "row terminal step", end, arrival);
      const start =
        rawStart === null ? null : integer(rawStart, "row admission", terminal, arrival);
      const outputs: number[] = [];
      let previous = start ?? terminal;
      for (const output of clusterArray(rawOutputs, 0, request.outputTokens, "row outputs")) {
        previous = integer(output, "row output", terminal, previous + 1);
        outputs.push(previous);
      }
      const preflightReason =
        request.inputTokens + request.outputTokens > context
          ? "context"
          : budget.bytes > card.available - card.weight - card.buffer
            ? "alone-memory"
            : null;
      if (rawReason === null) {
        if (
          start === null ||
          preflightReason !== null ||
          terminal > firstOffline ||
          outputs.length !== request.outputTokens ||
          previous !== terminal
        )
          throw Error("rebalance: impossible delivered row");
      } else {
        if (typeof rawReason !== "string" || !rowStatus.some((status) => status === rawReason))
          throw Error("rebalance: unknown row termination reason");
        if (rawReason === "expert-offline") {
          if (
            terminal !== Math.max(firstOffline, arrival) ||
            (arrival < firstOffline && preflightReason !== null) ||
            (start !== null && start >= firstOffline) ||
            outputs.length === request.outputTokens
          )
            throw Error("rebalance: impossible offline row");
        } else if (
          start !== null ||
          terminal !== arrival ||
          arrival >= firstOffline ||
          rawReason !== preflightReason
        )
          throw Error("rebalance: impossible rejected row");
      }
      return [start, terminal, rawReason, outputs];
    },
  );
  if (Math.max(...rows.map((row) => row[1])) !== end)
    throw Error("rebalance: inconsistent terminal step");
  return { end, blockers: plan.blockers, rows } satisfies TimingEvidence;
}

// Full packets use whole vectors. Round each packet's service, then bound all distributions with
// the same aggregate vector count by the lower and upper convex envelopes of the discrete costs.
function bounds(packets: number, vectors: number, costs: number[]) {
  if (packets === 0) return vectors === 0 ? [0, 0] : [Infinity, -Infinity];
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const [i, left] of costs.entries()) {
    const low = (i + 1) * packets;
    if (low > vectors) break;
    for (let j = i; j < costs.length; j++) {
      const high = (j + 1) * packets;
      if (high < vectors) continue;
      if (i === j) {
        minimum = Math.min(minimum, left * packets);
        maximum = Math.max(maximum, left * packets);
      } else {
        const weighted = left * (high - vectors) + costs[j] * (vectors - low);
        minimum = Math.min(minimum, Math.ceil(weighted / (j - i)));
        maximum = Math.max(maximum, Math.floor(weighted / (j - i)));
      }
    }
  }
  return [minimum, maximum];
}

function physicalBusy(
  busy: number,
  sent: number,
  completed: number,
  interrupted: boolean,
  vectorBytes: number,
  largest: number,
  lane: { latency: number; bandwidth: number },
) {
  const costs = Array.from({ length: largest }, (_, index) =>
    expertTransferDuration((index + 1) * vectorBytes, lane),
  );
  const check = (fullVectors: number, partialBytes: number) => {
    if (partialBytes < 0) return false;
    let partialMin = 0;
    let partialMax = 0;
    if (interrupted) {
      if (partialBytes % lane.bandwidth || partialBytes >= largest * vectorBytes) return false;
      partialMin = partialBytes ? lane.latency + partialBytes / lane.bandwidth : 0;
      partialMax = partialBytes ? partialMin : lane.latency;
    }
    const [min, max] = bounds(completed, fullVectors, costs);
    return busy >= min + partialMin && busy <= max + partialMax;
  };
  if (!interrupted) return sent % vectorBytes === 0 && check(sent / vectorBytes, 0);
  // Only the final in-service packet on a serial direction can be truncated. Explore the
  // bounded number of whole-vector splits within one packet; the rest are completed packets.
  for (let i = 0; i < largest; i++) {
    const fullVectors = Math.floor(sent / vectorBytes) - i;
    if (fullVectors < 0) break;
    if (check(fullVectors, sent - fullVectors * vectorBytes)) return true;
  }
  return false;
}

type Placement = { rank: number; expert: number };
type Routes = (number | null)[][];

function sideBounds(
  routes: Routes,
  counts: number[],
  opposite: number[],
  routeCount: number,
  exact: boolean,
) {
  const minimum = Array<number>(routeCount).fill(0);
  const maximum = Array<number>(routeCount).fill(0);
  for (const [rank, count] of counts.entries()) {
    if (count === 0) continue;
    const capacity = Array<number>(routeCount).fill(0);
    for (const [other, route] of routes[rank].entries()) {
      if (route !== null) capacity[route] += opposite[other];
    }
    const total = sum(capacity);
    if (exact && count > total)
      throw Error("rebalance: physical assignments exceed reachable choices or holders");
    for (const [route, available] of capacity.entries()) {
      maximum[route] += Math.min(count, available);
      if (exact) minimum[route] += Math.max(0, count - (total - available));
    }
  }
  return { minimum, maximum };
}

function routeBounds(
  byHome: number[][],
  placements: Placement[],
  shares: number[],
  fromHome: Routes,
  toOwner: Routes,
  routeCount: number,
  exactHomes: boolean,
) {
  const byOwner = byHome.map(() => toOwner.map(() => 0));
  for (const [index, { rank, expert }] of placements.entries())
    byOwner[expert][rank] = shares[index];

  const minimum = Array<number>(routeCount).fill(0);
  const maximum = Array<number>(routeCount).fill(0);
  for (const [expert, owners] of byOwner.entries()) {
    if (!owners.some(Boolean)) continue;
    const homes = byHome[expert];
    const homeBounds = sideBounds(fromHome, homes, owners, routeCount, exactHomes);
    const ownerBounds = sideBounds(toOwner, owners, homes, routeCount, true);
    // Either side of a route can constrain how many copies of this expert's vector travel on it.
    for (let route = 0; route < routeCount; route++) {
      const least = Math.max(homeBounds.minimum[route], ownerBounds.minimum[route]);
      const most = Math.min(homeBounds.maximum[route], ownerBounds.maximum[route]);
      if (least > most) throw Error("rebalance: incompatible physical assignment bounds");
      minimum[route] += least;
      maximum[route] += most;
    }
  }
  return { minimum, maximum };
}

function checkAssignmentRoutes(
  source: ExpertSource,
  physical: ReturnType<typeof lanes>,
  directions: Direction[],
  placements: Placement[],
  evidence: {
    deliveredByHome: number[][];
    pendingByHome: number[][];
    assigned: number[];
    computed: number[];
    delivered: number[];
    vectorBytes: number;
    local: number;
    valid: boolean;
  },
) {
  const {
    deliveredByHome,
    pendingByHome,
    assigned,
    computed,
    delivered,
    vectorBytes,
    local,
    valid,
  } = evidence;
  const { members } = source.settings;
  const dispatchLanes = physical.slice(0, physical.length / 2);
  const indexByKey = new Map(dispatchLanes.map(({ direction }, index) => [direction, index]));
  const reverse = dispatchLanes.map(({ from, fromGpu, to, toGpu }) =>
    indexByKey.get(JSON.stringify([to, toGpu, from, fromGpu])),
  );
  // Route 0 is local. A remote assignment can use a dispatch lane only if the return lane exists.
  const fromHome = members.map((home, from) =>
    members.map((owner, to) => {
      if (from === to) return 0;
      const lane = indexByKey.get(expertDirection(home, owner));
      return lane !== undefined && reverse[lane] !== undefined ? lane + 1 : null;
    }),
  );
  const toOwner = members.map((_, owner) => fromHome.map((routes) => routes[owner]));
  const routeCount = dispatchLanes.length + 1;
  const deliveredBounds = routeBounds(
    deliveredByHome,
    placements,
    delivered,
    fromHome,
    toOwner,
    routeCount,
    true,
  );
  const pendingBounds = (shares: number[]) =>
    routeBounds(
      pendingByHome,
      placements,
      shares.map((count, index) => count - delivered[index]),
      fromHome,
      toOwner,
      routeCount,
      false,
    );
  const assignedBounds = pendingBounds(assigned);
  const computedBounds = computed === assigned ? assignedBounds : pendingBounds(computed);
  if (
    local < deliveredBounds.minimum[0] + assignedBounds.minimum[0] ||
    local > deliveredBounds.maximum[0] + assignedBounds.maximum[0]
  )
    throw Error("rebalance: local count contradicts physical assignments");

  const entries = new Map(directions.map((entry) => [entry[0], entry]));
  for (const [index, { phase }] of physical.entries()) {
    const dispatch = phase === "dispatch" ? index : reverse[index - dispatchLanes.length];
    const entry = entries.get(index);
    if (dispatch === undefined || reverse[dispatch] === undefined) {
      if (entry) throw Error("rebalance: direction without a paired lane for physical assignments");
      continue;
    }
    const route = dispatch + 1;
    const sent = entry?.[1] ?? 0;
    // Completed packets contain whole vectors. A truncated packet has at least one more
    // assigned vector than its transmitted whole vectors, even when it stopped in latency.
    const required = Math.floor(sent / vectorBytes) + Number(entry?.[4] !== entry?.[5]);
    const pending = phase === "dispatch" ? assignedBounds : computedBounds;
    if (
      sent < deliveredBounds.minimum[route] * vectorBytes ||
      required > deliveredBounds.maximum[route] + pending.maximum[route]
    )
      throw Error("rebalance: direction payload contradicts physical assignments");
    if (phase === "combine") {
      const offered = entries.get(dispatch)?.[1] ?? 0;
      if (required * vectorBytes > offered || (valid && sent !== offered))
        throw Error("rebalance: direction payload did not return on its physical reverse path");
    }
  }
}

export function readMetrics(raw: unknown, source: ExpertSource, layout: BalancePlan) {
  const item = clusterFields(
    raw,
    [
      "end",
      "blockers",
      "rows",
      "fault",
      "rounds",
      "local",
      "times",
      "ranks",
      "directions",
      "assigned",
      "computed",
      "delivered",
    ],
    "rebalance actual",
  );
  const timing = readTiming(item, source, layout);
  const { rows, end } = timing;
  const valid = complete(timing);
  const { plan } = layout;
  const { settings } = source;
  const { requests, overrides, layers, members } = settings;
  const model = source.model.definition.moe;
  if (!model) throw Error("rebalance: missing MoE model");
  const plannedPositions = sum(requests.map((request) => request.outputTokens));
  const maximum = plannedPositions * layers.length * model.activeExperts;
  const placements = plan.cards
    .flatMap(({ rank, experts }) => experts.map((expert) => ({ rank, expert })))
    .sort((a, b) => a.expert - b.expert || a.rank - b.rank);
  const assigned = vector(
    item.assigned,
    placements.length,
    end === null ? 0 : maximum,
    "assigned shares",
  );
  const computed =
    item.computed === null
      ? assigned
      : vector(item.computed, assigned.length, maximum, "computed shares");
  const delivered =
    item.delivered === null
      ? computed
      : vector(item.delivered, assigned.length, maximum, "delivered shares");
  if (
    (item.computed !== null && computed.every((value, index) => value === assigned[index])) ||
    (item.delivered !== null && delivered.every((value, index) => value === computed[index]))
  )
    throw Error("rebalance: redundant physical share vector");
  const rankComputed = members.map(() => 0);
  const heat = Array<number>(model.routedExperts).fill(0);
  const logicalAssigned = Array<number>(model.routedExperts).fill(0);
  const deliveredByExpert = Array<number>(model.routedExperts).fill(0);
  const plannedByExpert = Array<number>(model.routedExperts).fill(0);
  const deliveredByHome = plannedByExpert.map(() => members.map(() => 0));
  const pendingByHome = plannedByExpert.map(() => members.map(() => 0));
  const replacements = new Map(
    overrides.map((row) => [`${row.request}/${row.token}/${row.layer}`, row.choices]),
  );
  for (const [index, request] of requests.entries()) {
    const outputs = rows[index]?.[3].length ?? 0;
    const { home } = plan.requests[index];
    const started =
      timing.end === null || rows[index][0] === null
        ? 0
        : Math.min(request.outputTokens, outputs + 1);
    for (let token = 1; token <= started; token++) {
      for (const layer of layers) {
        const choices = replacements.get(`${request.id}/${token}/${layer}`) ?? request.choices;
        for (const { expert } of choices) {
          plannedByExpert[expert]++;
          if (token <= outputs) {
            deliveredByExpert[expert]++;
            deliveredByHome[expert][home]++;
          } else {
            pendingByHome[expert][home]++;
          }
        }
      }
    }
  }
  let unused = 0;
  for (const [index, { rank, expert }] of placements.entries()) {
    if (computed[index] > assigned[index] || delivered[index] > computed[index])
      throw Error("rebalance: physical share conservation");
    if (!assigned[index] && rank !== layout.primary[expert]) unused++;
    rankComputed[rank] += computed[index];
    logicalAssigned[expert] += assigned[index];
    heat[expert] += delivered[index];
  }
  same(heat, deliveredByExpert, "logical delivery conservation");
  if (logicalAssigned.some((value, index) => value > plannedByExpert[index]))
    throw Error("rebalance: assignment exceeds executable logical positions");
  if (valid && assigned.some((value, index) => value !== delivered[index]))
    throw Error("rebalance: complete batch lacks physical contribution");
  const work = rankComputed.map(
    (count, rank) => count * settings.compute * members[rank].multiplier,
  );
  const fault = rows.some((row) => row[2] === "expert-offline")
    ? Math.min(...settings.offline.map(({ step }) => step))
    : null;
  same(item.fault, fault, "fault step");
  const elapsed = end ?? 0;
  const positions = rows.map((row) => row[3].length);
  const rounds = integer(
    item.rounds,
    "batch rounds",
    Math.min(plannedPositions, sum(positions) + Number(fault !== null)),
    Math.max(0, ...positions),
  );
  const positionsByRank = members.map(() => 0);
  for (const [index, count] of positions.entries())
    positionsByRank[plan.requests[index].home] += count;
  const shared = positionsByRank.map(
    (count, rank) =>
      count * source.model.definition.layers * settings.common * members[rank].multiplier,
  );
  const merged = positionsByRank.map(
    (count, rank) => count * layers.length * settings.merge * members[rank].multiplier,
  );
  const choices = sum(assigned);
  const local = integer(item.local, "local assignments", choices);
  const times = vector(item.times, phases.length, elapsed, "phase steps");
  if (
    sum(times) !== elapsed ||
    (fault !== null && times[0] < elapsed - fault) ||
    Math.max(...shared) > times[1] ||
    Math.max(...work) > times[3] ||
    Math.max(...merged) > times[5] ||
    (rounds === 0 && times.slice(1).some(Boolean))
  )
    throw Error("rebalance: phase time conservation");
  const expectedRanks = end === null ? [] : plan.cards;
  const ranks = Array.from(
    clusterArray(item.ranks, expectedRanks.length, expectedRanks.length, "ranks"),
    (raw, rank): Rank => {
      const [rawPeak, rawStep, rawOrder, rawRows, rawBusy, rawWait] = clusterArray(
        raw,
        6,
        6,
        "rank",
      );
      const card = plan.cards[rank];
      const resident = card.weight + card.buffer;
      const peak = integer(rawPeak, "rank peak", card.available, resident);
      const peakStep = integer(rawStep, "rank peak step", fault ?? elapsed);
      const peakOrder = integer(
        rawOrder,
        "rank peak order",
        (2 * maximum + rounds * source.model.definition.layers + 1) * 64,
      );
      const mask = integer(rawRows, "rank peak row set", 2 ** rows.length - 1);
      const atPeak = rows.flatMap((row, index) =>
        mask & (2 ** index) ? [{ row, budget: plan.requests[index] }] : [],
      );
      if (
        atPeak.length > settings.window ||
        atPeak.some(
          ({ row, budget }) =>
            budget.home !== rank || row[0] === null || row[0] > peakStep || row[1] < peakStep,
        ) ||
        peak !== resident + sum(atPeak.map(({ budget }) => budget.bytes))
      )
        throw Error("rebalance: rank peak does not balance");
      const admissions = rows.flatMap(([start, end], index) => {
        const { home, bytes } = plan.requests[index];
        return start !== null && home === rank ? [{ start, end, bytes }] : [];
      });
      for (const { start } of admissions) {
        // The scheduler releases completed rows before admitting their replacements at that step.
        const held = admissions.filter((row) => row.start <= start && start < row.end);
        if (peak < resident + sum(held.map(({ bytes }) => bytes)))
          throw Error("rebalance: rank peak below admitted KV");
      }
      const service = times[1] + times[3] + times[5];
      const completedWork = shared[rank] + work[rank] + merged[rank];
      const busy = integer(rawBusy, "rank busy", valid ? completedWork : service, completedWork);
      const wait = integer(rawWait, "rank wait", service);
      if (busy + wait !== service) throw Error("rebalance: rank service does not balance");
      return [peak, peakStep, peakOrder, mask, busy, wait];
    },
  );

  const physical = lanes(source);
  let previousLane = -1;
  const directions = Array.from(
    clusterArray(item.directions, 0, end === null ? 0 : physical.length, "directions"),
    (raw): Direction => {
      const [rawLane, rawSent, rawBusy, rawQueued, rawMessages, rawCompleted] = clusterArray(
        raw,
        6,
        6,
        "direction",
      );
      const index = integer(rawLane, "direction index", physical.length - 1, previousLane + 1);
      previousLane = index;
      const lane = physical[index];
      const phaseSteps = lane.phase === "dispatch" ? times[2] : times[4];
      const remoteChoices = choices - local;
      const messages = integer(rawMessages, "direction messages", remoteChoices, 1);
      const completed = integer(
        rawCompleted,
        "direction completed",
        messages,
        fault === null ? messages : messages - 1,
      );
      const largest = settings.window * model.activeExperts;
      const sent = integer(
        rawSent,
        "direction sent",
        Math.min(remoteChoices, messages * largest) * plan.vector,
        completed * plan.vector,
      );
      const busy = integer(rawBusy, "direction busy", phaseSteps);
      const queued = integer(
        rawQueued,
        "direction queued",
        Math.min(Number.MAX_SAFE_INTEGER, messages * phaseSteps),
      );
      if (!physicalBusy(busy, sent, completed, messages !== completed, plan.vector, largest, lane))
        throw Error("rebalance: direction bytes and busy steps violate packet service bounds");
      return [index, sent, busy, queued, messages, completed];
    },
  );
  checkAssignmentRoutes(source, physical, directions, placements, {
    deliveredByHome,
    pendingByHome,
    assigned,
    computed,
    delivered,
    vectorBytes: plan.vector,
    local,
    valid,
  });
  const remoteBytes = (choices - local) * plan.vector;
  for (const phase of ["dispatch", "combine"] as const) {
    const sent = sum(
      directions.filter(([index]) => physical[index].phase === phase).map((entry) => entry[1]),
    );
    if (sent > remoteBytes || (valid && sent !== remoteBytes))
      throw Error("rebalance: phase direction bytes do not conserve remote selections");
  }
  const facts: MetricsEvidence = {
    ...timing,
    fault,
    rounds,
    local,
    times,
    ranks,
    directions,
    assigned,
    computed: item.computed === null ? null : computed,
    delivered: item.delivered === null ? null : delivered,
  };
  return { facts, heat, work, unused };
}
