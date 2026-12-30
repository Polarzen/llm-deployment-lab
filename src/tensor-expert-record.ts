import { clusterArray, clusterFields } from "./cluster-source.ts";
import { compareFields } from "./expert-record.ts";
import { expertDirection } from "./expert-source.ts";
import type { ExpertChoice } from "./expert-types.ts";
import { routingInteger } from "./instance-routing-source.ts";
import { compareTensorExpertAsync } from "./tensor-expert-scheduling.ts";
import { readTensorExpertSource, tensorExpertPlans } from "./tensor-expert-source.ts";
import {
  type TEComparison,
  type TEOptions,
  type TEPlan,
  type TERun,
  type TESource,
  type TEWirePhase,
  tePhases,
} from "./tensor-expert-types.ts";

type Scene = "A" | "B";
type Difference = { path: string; expected: unknown; actual: unknown };

export type TensorExpertRecord = {
  id: string;
  name: string;
  scene: Scene;
  source: TESource;
  expected: ColumnEvidence[];
};
export type TensorExpertArchive = {
  version: 1;
  setups: { scene: Scene; source: TESource }[];
  records: TensorExpertRecord[];
};

const phaseNames = [...tePhases, "idle"] as const;
const wirePhases = ["shared-ring", "dispatch", "expert-ring", "combine"] as const;
const maximum = Number.MAX_SAFE_INTEGER;
const integer = (value: unknown, max: number, path: string, min = 0) =>
  routingInteger(value, min, max, path);
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

function fail(path: string, reason: string): never {
  throw new Error(`tensorExpert.${path}: ${reason}`);
}

function decimal(value: number): string {
  return String(integer(value, maximum, "tensorExpert evidence"));
}

function nullableDecimal(value: number | null): string | null {
  return value === null ? null : decimal(value);
}

function readDecimal(raw: unknown, max: number, path: string, min = 0): number {
  if (typeof raw !== "string" || !/^(0|[1-9][0-9]{0,15})$/.test(raw))
    fail(path, "expected a canonical decimal string");
  return integer(Number(raw), max, path, min);
}

function readClock(raw: unknown, bound: number, path: string, min = 0): number | null {
  return raw === null ? null : readDecimal(raw, bound, path, min);
}

function freezePlan({
  degree,
  groups,
  owners,
  cards,
  pools,
  blockers,
  bound,
  vector,
  requests,
}: TEPlan) {
  return {
    degree,
    groups,
    owners,
    cards: cards.map(({ available, weight, kvPerSlot, buffer, scratch, resident, ...card }) => ({
      ...card,
      available: decimal(available),
      weight: decimal(weight),
      kvPerSlot: decimal(kvPerSlot),
      buffer: decimal(buffer),
      scratch: decimal(scratch),
      resident: decimal(resident),
    })),
    pools: pools.map(({ available, required, ...pool }) => ({
      ...pool,
      available: nullableDecimal(available),
      required: nullableDecimal(required),
    })),
    blockers,
    bound: decimal(bound),
    vector,
    requests: requests.map(({ bytes, ...request }) => ({ ...request, bytes: decimal(bytes) })),
  };
}

function freezeColumn(run: TERun) {
  return {
    plan: freezePlan(run.plan),
    rows: run.rows.map(({ id, arrival, start, end, status, reason, outputs }) => ({
      id,
      arrival,
      start: nullableDecimal(start),
      end: decimal(end),
      status,
      reason,
      outputs: outputs.map(decimal),
    })),
    ranks: run.ranks.map(
      ({ rank, peak, peakStep, peakOrder, peakRequests, busy, wait, choices }) => ({
        rank,
        peak: decimal(peak),
        peakStep: decimal(peakStep),
        peakOrder,
        peakRequests,
        busy: decimal(busy),
        wait: decimal(wait),
        choices,
      }),
    ),
    directions: run.directions.map(
      ({ direction, remote, phase, sent, busy, queued, messages, completed }) => ({
        direction,
        remote,
        phase,
        sent: decimal(sent),
        busy: decimal(busy),
        queued: decimal(queued),
        messages,
        completed,
      }),
    ),
    times: Object.fromEntries(phaseNames.map((phase) => [phase, decimal(run.times[phase])])),
    end: nullableDecimal(run.end),
    fault: nullableDecimal(run.fault),
    firstToken: nullableDecimal(run.firstToken),
    lastDelivery: nullableDecimal(run.lastDelivery),
    sent: decimal(run.sent),
    remote: decimal(run.remote),
    tpBytes: decimal(run.tpBytes),
    epBytes: decimal(run.epBytes),
    local: run.local,
    choices: run.choices,
    worst: run.worst && {
      round: run.worst.round,
      layer: run.worst.layer,
      max: run.worst.max,
      total: run.worst.total,
    },
    duration: nullableDecimal(run.duration),
    releasedAt: nullableDecimal(run.fault ?? run.end),
    firstRound: run.rounds.length ? decimal(run.rounds[0].start) : null,
  };
}

type ColumnEvidence = ReturnType<typeof freezeColumn>;

function readScene(raw: unknown, hasB: boolean): Scene {
  if (raw !== "A" && (raw !== "B" || !hasB)) fail("scene", "invalid or absent scenario");
  return raw;
}

function readRows(raw: unknown, source: TESource, plan: TEPlan, end: number, fault: number | null) {
  const { context, requests } = source.expert.settings;
  const rows = clusterArray(raw, requests.length, requests.length, "tensorExpert.rows");
  return rows.map((rawRow, index) => {
    const path = `rows[${index}]`;
    const row = clusterFields(
      rawRow,
      ["id", "arrival", "start", "end", "status", "reason", "outputs"],
      path,
    );
    const { id, arrivalStep, inputTokens, outputTokens } = requests[index];
    if (row.id !== id || row.arrival !== arrivalStep)
      fail(path, "incorrect request identity or arrival");
    const terminal = readDecimal(row.end, end, `${path}.end`, arrivalStep);
    const start = readClock(row.start, terminal, `${path}.start`, arrivalStep);
    const { status, reason } = row;
    const entries = clusterArray(row.outputs, 0, outputTokens, `${path}.outputs`);
    let previous = start ?? terminal;
    const outputs = entries.map((entry) => {
      previous = readDecimal(
        entry,
        Math.min(terminal, fault ?? terminal),
        `${path}.outputs`,
        previous + 1,
      );
      return previous;
    });
    const { home, bytes } = plan.requests[index];
    let rejection = inputTokens + outputTokens > context ? "context" : null;
    if (!rejection) {
      let deficit = 0;
      for (const { rank, group, available, resident } of plan.cards) {
        const shortage = bytes - (available - resident);
        if (group === home && shortage > deficit) {
          deficit = shortage;
          rejection = `alone-memory: Rank ${rank} +${deficit} B`;
        }
      }
    }
    const fits = rejection === null;
    if (start !== null && (!fits || (fault !== null && start >= fault)))
      fail(path, "impossible admission");
    if (status === "delivered") {
      if (
        start === null ||
        outputs.length !== outputTokens ||
        previous !== terminal ||
        reason !== null
      )
        fail(path, "invalid delivered request");
    } else {
      if (status === "failed") {
        if (
          start === null ||
          fault === null ||
          terminal !== fault ||
          outputs.length === outputTokens ||
          reason !== "expert-offline"
        )
          fail(path, "invalid interrupted request");
      } else if (status === "rejected") {
        const offline = fault !== null && (fits || arrivalStep >= fault);
        const at = offline ? Math.max(fault, arrivalStep) : arrivalStep;
        const expected = offline ? "expert-offline" : rejection;
        if (
          start !== null ||
          outputs.length ||
          terminal !== at ||
          expected === null ||
          reason !== expected
        )
          fail(path, "invalid rejected request");
      } else fail(path, "invalid request status");
    }
    return { id, arrival: arrivalStep, start, end: terminal, status, reason, outputs, fits };
  });
}

type Row = ReturnType<typeof readRows>[number];

type Position = { index: number; token: number };
type PositionRound = { start: number; end: number; positions: Position[]; complete: boolean };

function readRounds(
  source: TESource,
  plan: TEPlan,
  rows: Row[],
  deliveries: number[],
  end: number,
  fault: number | null,
) {
  const waiting = rows
    .map((_, index) => index)
    .filter((index) => rows[index].fits)
    .sort((a, b) => rows[a].arrival - rows[b].arrival || a - b);
  const groupCapacity = Array<number>(plan.groups).fill(maximum);
  for (const { group, available, resident } of plan.cards)
    groupCapacity[group] = Math.min(groupCapacity[group], available - resident);
  const used = groupCapacity.map(() => 0);
  const peak = groupCapacity.map(() => ({ bytes: 0, step: 0, order: 0, ids: [] as string[] }));
  const active: number[] = [];
  const positions = rows.map(() => 0);
  const rounds: PositionRound[] = [];
  const window = source.expert.settings.window;
  let step = 0;
  let admission = 0;
  let delivery = 0;

  // Reconcile the saved round boundaries with the FIFO and allocation ledgers.
  // No stage clocks or packets are constructed during archive validation.
  while (waiting.length || active.length) {
    if (!active.length) step = Math.max(step, rows[waiting[0]].arrival);
    if (step >= (fault ?? Infinity)) break;
    while (active.length < window && waiting.length && rows[waiting[0]].arrival <= step) {
      const index = waiting[0];
      const { home, bytes } = plan.requests[index];
      if (bytes > groupCapacity[home] - used[home]) break;
      if (rows[index].start !== step)
        fail(`rows[${index}].start`, "invalid FIFO admission boundary");
      waiting.shift();
      active.push(index);
      active.sort((a, b) => a - b);
      used[home] += bytes;
      if (used[home] > peak[home].bytes) {
        peak[home] = {
          bytes: used[home],
          step,
          order: admission,
          ids: active
            .filter((item) => plan.requests[item].home === home)
            .map((item) => rows[item].id),
        };
      }
      admission++;
    }
    const next = deliveries[delivery];
    const complete = next !== undefined;
    const terminal = next ?? fault;
    if (terminal === null || terminal > end || terminal <= step || !active.length)
      fail("rows", "missing or impossible position boundary");
    rounds.push({
      start: step,
      end: terminal,
      positions: active.map((index) => ({ index, token: positions[index] + 1 })),
      complete,
    });
    if (!complete) break;
    delivery++;
    step = terminal;
    for (let offset = active.length - 1; offset >= 0; offset--) {
      const index = active[offset];
      const { home, bytes } = plan.requests[index];
      if (rows[index].outputs[positions[index]++] !== terminal)
        fail(`rows[${index}].outputs`, "active requests must deliver together");
      if (rows[index].status === "delivered" && rows[index].end === terminal) {
        used[home] -= bytes;
        active.splice(offset, 1);
      }
    }
  }
  if (
    delivery !== deliveries.length ||
    active.some(
      (index) => rows[index].status !== "failed" || rows[index].outputs.length !== positions[index],
    ) ||
    waiting.some((index) => rows[index].start !== null)
  )
    fail("rows", "unreachable admission, interruption or delivery");
  return { rounds, peak };
}

function readRanks(
  raw: unknown,
  plan: TEPlan,
  peak: ReturnType<typeof readRounds>["peak"],
  end: number,
) {
  const peakKeys = [
    "rank",
    "peak",
    "peakStep",
    "peakOrder",
    "peakRequests",
    "busy",
    "wait",
    "choices",
  ];
  const ranks = clusterArray(raw, plan.cards.length, plan.cards.length, "tensorExpert.ranks");
  return ranks.map((rawRank, index) => {
    const path = `ranks[${index}]`;
    const rank = clusterFields(rawRank, peakKeys, path);
    const card = plan.cards[index];
    if (rank.rank !== card.rank) fail(path, "incorrect rank mapping");
    const witness = peak[card.group];
    if (
      rank.peak !== decimal(card.resident + witness.bytes) ||
      rank.peakStep !== decimal(witness.step) ||
      rank.peakOrder !== witness.order ||
      compareFields(rank.peakRequests, witness.ids, `${path}.peakRequests`, 1).length
    )
      fail(path, "peak allocation does not match the witness");
    const busy = readDecimal(rank.busy, end, `${path}.busy`);
    const wait = readDecimal(rank.wait, end - busy, `${path}.wait`);
    const choices = integer(rank.choices, 64 * 256 * 4, `${path}.choices`);
    return { busy, wait, choices };
  });
}

type Traffic = {
  bytes: Map<string, number>;
  choices: number;
};

const directionKey = (phase: TEWirePhase, direction: string) => `${phase}/${direction}`;

function traffic(source: TESource, plan: TEPlan, counts: number[]): Traffic {
  const { requests, overrides, layers } = source.expert.settings;
  const layerCount = source.expert.model.definition.layers;
  const { degree, owners, vector, cards } = plan;
  const bytes = new Map<string, number>();
  const result = { bytes, choices: 0 };
  const direction = cards.map((from) => cards.map((to) => expertDirection(from, to)));
  const add = (phase: TEWirePhase, from: number, to: number, amount: number) => {
    const key = directionKey(phase, direction[from][to]);
    bytes.set(key, (bytes.get(key) ?? 0) + amount);
  };
  const ring = (phase: "shared-ring" | "expert-ring", group: number, count: number) => {
    if (degree === 1 || !count) return;
    const from = group * degree;
    const amount = (2 * (degree - 1) * vector * count) / degree;
    for (let lane = 0; lane < degree; lane++)
      add(phase, from + lane, from + ((lane + 1) % degree), amount);
  };
  function selections(choices: ExpertChoice[], home: number, count: number) {
    if (!count) return;
    for (const { expert } of choices) {
      const owner = owners[expert];
      result.choices += count;
      ring("expert-ring", owner, count);
      if (home === owner) continue;
      for (let lane = 0; lane < degree; lane++) {
        const from = home * degree + lane;
        const to = owner * degree + lane;
        add("dispatch", from, to, vector * count);
        add("combine", to, from, vector * count);
      }
    }
  }
  for (const [index, request] of requests.entries()) {
    const { home } = plan.requests[index];
    const count = counts[index];
    ring("shared-ring", home, layerCount * count);
    const replaced = overrides.filter(
      ({ request: id, token }) => id === request.id && token <= count,
    );
    selections(request.choices, home, layers.length * count - replaced.length);
    for (const { choices } of replaced) selections(choices, home, 1);
  }
  return result;
}

function readDirections(
  raw: unknown,
  source: TESource,
  plan: TEPlan,
  times: Record<(typeof phaseNames)[number], number>,
  delivered: Traffic,
  possible: Traffic,
  fault: number | null,
) {
  const links = new Map(
    source.expert.settings.links
      .filter(({ enabled }) => enabled)
      .map((link) => [JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu]), link]),
  );
  const values = clusterArray(raw, 0, possible.bytes.size, "tensorExpert.directions");
  const seen = new Set<string>();
  const sent = Object.fromEntries(wirePhases.map((phase) => [phase, 0])) as Record<
    TEWirePhase,
    number
  >;
  const busyByPhase = new Map<TEWirePhase, number>();
  let remote = 0;
  for (const [index, rawDirection] of values.entries()) {
    const path = `directions[${index}]`;
    const dir = clusterFields(
      rawDirection,
      ["phase", "direction", "remote", "sent", "busy", "queued", "messages", "completed"],
      path,
    );
    const phase = wirePhases.find((phase) => phase === dir.phase);
    const link = typeof dir.direction === "string" ? links.get(dir.direction) : undefined;
    if (
      !phase ||
      typeof dir.direction !== "string" ||
      !link ||
      dir.remote !== (link.from !== link.to)
    )
      fail(path, "unknown direction or phase");
    const key = directionKey(phase, dir.direction);
    const limit = possible.bytes.get(key);
    if (limit === undefined || seen.has(key)) fail(path, "duplicate or unreachable direction");
    seen.add(key);
    const count = readDecimal(dir.sent, limit, `${path}.sent`, delivered.bytes.get(key) ?? 0);
    const busy = readDecimal(dir.busy, times[phase], `${path}.busy`);
    const unit =
      phase === "shared-ring" || phase === "expert-ring" ? plan.vector / plan.degree : plan.vector;
    const packets = limit / unit;
    const messages = integer(dir.messages, packets, `${path}.messages`, 1);
    const completed = integer(dir.completed, messages, `${path}.completed`);
    const queued = readDecimal(dir.queued, maximum, `${path}.queued`);
    const dataSteps = Math.ceil(count / link.bandwidth);
    const fullyServed = messages === completed;
    const maxRounding =
      unit % link.bandwidth === 0 ? 0 : Math.max(0, completed - Number(fullyServed));
    if (
      (fault === null && !fullyServed) ||
      count < completed * unit ||
      (fullyServed && count % unit !== 0) ||
      busy < completed * link.latency + dataSteps ||
      busy > (completed + Number(!fullyServed)) * link.latency + dataSteps + maxRounding ||
      BigInt(queued) > BigInt(times[phase]) * BigInt(messages - 1) ||
      busy < 1
    )
      fail(path, "impossible direction accounting");
    sent[phase] += count;
    busyByPhase.set(phase, (busyByPhase.get(phase) ?? 0) + busy);
    remote += dir.remote ? count : 0;
  }
  for (const key of delivered.bytes.keys()) {
    if (!seen.has(key)) fail("directions", "missing direction for a delivered position");
  }
  for (const phase of wirePhases) {
    if ((busyByPhase.get(phase) ?? 0) < times[phase])
      fail(`times.${phase}`, "wire time has no servicing direction");
  }
  return {
    tpBytes: sent["shared-ring"] + sent["expert-ring"],
    epBytes: sent.dispatch + sent.combine,
    sent: sum(Object.values(sent)),
    remote,
  };
}

const computePhases = ["common", "compute", "merge"] as const;
type PhaseTimes = Record<(typeof phaseNames)[number], number>;

function readExecution(
  saved: Record<string, unknown>,
  source: TESource,
  plan: TEPlan,
  rounds: PositionRound[],
  times: PhaseTimes,
  ranks: ReturnType<typeof readRanks>,
  choices: number,
) {
  const { layers, requests, overrides, common, compute, merge } = source.expert.settings;
  const layerCount = source.expert.model.definition.layers;
  const key = (id: string, token: number, layer: number) => `${id}/${token}/${layer}`;
  const selections = new Map(
    overrides.map(({ request, token, layer, choices }) => [key(request, token, layer), choices]),
  );
  const witness =
    saved.worst === null
      ? null
      : clusterFields(saved.worst, ["round", "layer", "max", "total"], "tensorExpert.worst");
  const minimum = { common: 0, compute: 0, merge: 0 };
  const maximum = { common: 0, compute: 0, merge: 0 };
  const minimumBusy = plan.cards.map(() => 0);
  const maximumBusy = plan.cards.map(() => 0);
  const executed = Array<number>(plan.groups).fill(0);
  let counted = 0;
  let local = 0;
  let largest = 0;
  let witnessed = -1;
  for (const [offset, round] of rounds.entries()) {
    const homes = Array<number>(plan.groups).fill(0);
    for (const { index } of round.positions) homes[plan.requests[index].home]++;
    let minimumRound = 0;
    for (const [phase, counts, cost, repetitions] of [
      ["common", homes, Math.ceil(common / plan.degree), layerCount],
      ["merge", homes, merge, layers.length],
    ] as const) {
      const work = plan.cards.map(({ group, multiplier }) => counts[group] * cost * multiplier);
      const elapsed = Math.max(...work) * repetitions;
      maximum[phase] += elapsed;
      for (const [rank, steps] of work.entries()) maximumBusy[rank] += steps * repetitions;
      if (round.complete) {
        minimum[phase] += elapsed;
        minimumRound += elapsed;
        for (const [rank, steps] of work.entries()) minimumBusy[rank] += steps * repetitions;
      }
    }
    for (const layer of layers) {
      if (!round.complete && counted === choices) break;
      const counts = Array<number>(plan.groups).fill(0);
      for (const { index, token } of round.positions) {
        const request = requests[index];
        const routed = selections.get(key(request.id, token, layer)) ?? request.choices;
        for (const { expert } of routed) {
          const owner = plan.owners[expert];
          counts[owner]++;
          executed[owner]++;
          if (owner === plan.requests[index].home) local++;
        }
      }
      const total = sum(counts);
      counted += total;
      const max = Math.max(...counts);
      largest = Math.max(largest, max / total);
      if (
        witness?.round === offset + 1 &&
        witness.layer === layer &&
        witness.max === max &&
        witness.total === total
      )
        witnessed = max / total;
      const work = plan.cards.map(
        ({ group, multiplier }) => counts[group] * Math.ceil(compute / plan.degree) * multiplier,
      );
      const elapsed = Math.max(...work);
      maximum.compute += elapsed;
      for (const [rank, steps] of work.entries()) maximumBusy[rank] += steps;
      if (round.complete) {
        minimum.compute += elapsed;
        minimumRound += elapsed;
        for (const [rank, steps] of work.entries()) minimumBusy[rank] += steps;
      }
    }
    if (round.end - round.start < minimumRound)
      fail("rows", "position was delivered before its minimum compute time");
  }
  if (counted !== choices || saved.local !== local)
    fail("choices", "logical routing totals do not match");
  if (witness ? witnessed !== largest : counted > 0) fail("worst", "invalid maximum skew witness");
  for (const phase of computePhases) {
    if (times[phase] < minimum[phase] || times[phase] > maximum[phase])
      fail(`times.${phase}`, "time is inconsistent with admitted work");
  }
  const computeTime = sum(computePhases.map((phase) => times[phase]));
  const ringTime = times["shared-ring"] + times["expert-ring"];
  for (const [rank, stats] of ranks.entries()) {
    if (
      stats.choices !== executed[plan.cards[rank].group] ||
      stats.busy < minimumBusy[rank] ||
      stats.busy > maximumBusy[rank] ||
      stats.busy + stats.wait < computeTime ||
      stats.busy + stats.wait > computeTime + ringTime
    )
      fail(`ranks[${rank}]`, "executed work or wait does not match the phase ledger");
  }
}

function readColumn(raw: unknown, source: TESource, plan: TEPlan): ColumnEvidence {
  const empty = freezeColumn({
    plan,
    rows: [],
    ranks: [],
    directions: [],
    rounds: [],
    times: {
      common: 0,
      "shared-ring": 0,
      dispatch: 0,
      compute: 0,
      "expert-ring": 0,
      combine: 0,
      merge: 0,
      idle: 0,
    },
    end: null,
    fault: null,
    firstToken: null,
    lastDelivery: null,
    sent: 0,
    remote: 0,
    tpBytes: 0,
    epBytes: 0,
    local: 0,
    choices: 0,
    worst: null,
    duration: null,
  });
  const saved = clusterFields(raw, Object.keys(empty), "tensorExpert.expected");
  if (compareFields(saved.plan, empty.plan, "plan", 1).length)
    fail("expected.plan", "does not match the frozen source");
  if (plan.blockers.length) {
    const difference = compareFields(saved, empty, "expected", 1)[0];
    if (difference) fail(difference.path, "blocked column cannot contain execution results");
    return empty;
  }

  const end = readDecimal(saved.end, plan.bound, "end");
  const fault = readClock(saved.fault, end, "fault");
  const offline = Math.min(...source.expert.settings.offline.map(({ step }) => step));
  if ((fault !== null && fault !== offline) || (fault === null && offline < end))
    fail("fault", "does not match the frozen offline schedule");
  const rows = readRows(saved.rows, source, plan, end, fault);
  if (
    (fault !== null && !rows.some(({ reason }) => reason === "expert-offline")) ||
    (fault === null && rows.some(({ status, end }) => status === "rejected" && end === offline))
  )
    fail("fault", "does not agree with terminal request reasons");
  if (end !== Math.max(...rows.map((row) => row.end)))
    fail("end", "does not match the last terminal request");
  const firstArrival = Math.min(...rows.map((row) => row.arrival));
  const deliveries = [...new Set(rows.flatMap((row) => row.outputs))].sort((a, b) => a - b);
  const { rounds, peak } = readRounds(source, plan, rows, deliveries, end, fault);
  const activeTime = sum(rounds.map(({ start, end }) => end - start));
  if (
    saved.firstToken !== nullableDecimal(deliveries[0] ?? null) ||
    saved.lastDelivery !== nullableDecimal(deliveries.at(-1) ?? null) ||
    saved.releasedAt !== decimal(fault ?? end) ||
    saved.firstRound !== nullableDecimal(rounds[0]?.start ?? null)
  )
    fail("clocks", "inconsistent delivery, release or observation boundary");
  const duration = rows.every(({ status }) => status === "delivered") ? end - firstArrival : null;
  if (saved.duration !== nullableDecimal(duration))
    fail("duration", "only a fully delivered column can rank");

  const timesRaw = clusterFields(saved.times, [...phaseNames], "tensorExpert.times");
  const times = Object.fromEntries(
    phaseNames.map((phase) => [phase, readDecimal(timesRaw[phase], end, `times.${phase}`)]),
  ) as PhaseTimes;
  if (
    sum(Object.values(times)) !== end - firstArrival ||
    times.idle !== end - firstArrival - activeTime
  )
    fail("times", "phase times do not close at the terminal clock");

  const delivered = traffic(
    source,
    plan,
    rows.map(({ outputs }) => outputs.length),
  );
  const possible = traffic(
    source,
    plan,
    rows.map(({ outputs, status }) => outputs.length + Number(status === "failed")),
  );
  const ranks = readRanks(saved.ranks, plan, peak, fault ?? end);
  const totals = readDirections(saved.directions, source, plan, times, delivered, possible, fault);
  for (const [key, value] of Object.entries(totals))
    if (saved[key] !== decimal(value)) fail(key, "wire byte totals do not balance");
  const choices = integer(saved.choices, possible.choices, "choices", delivered.choices);
  readExecution(saved, source, plan, rounds, times, ranks, choices);
  return structuredClone(raw) as ColumnEvidence;
}

function readRecord(raw: unknown, hasB: boolean): TensorExpertRecord {
  const value = clusterFields(
    raw,
    ["id", "name", "scene", "source", "expected"],
    "tensorExpert.record",
  );
  if (typeof value.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value.id))
    fail("record.id", "invalid record ID");
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!name || name.length > 64 || !name.isWellFormed() || /\p{Cc}|\p{Cf}/u.test(name))
    fail("record.name", "invalid record name");
  const scene = readScene(value.scene, hasB);
  const source = readTensorExpertSource(value.source);
  const plans = tensorExpertPlans(source);
  const columns = clusterArray(value.expected, plans.length, plans.length, "tensorExpert.expected");
  return {
    id: value.id,
    name,
    scene,
    source,
    expected: columns.map((column, index) => readColumn(column, source, plans[index])),
  };
}

export function createTensorExpertRecord(
  id: string,
  name: string,
  scene: Scene,
  comparison: TEComparison,
): TensorExpertRecord {
  return readRecord(
    {
      id,
      name,
      scene,
      source: comparison.source,
      expected: comparison.runs.map(freezeColumn),
    },
    scene === "B",
  );
}

export function readTensorExpertArchive(raw: unknown, hasB: boolean): TensorExpertArchive {
  const archive = clusterFields(raw, ["version", "setups", "records"], "tensorExpert.archive");
  if (archive.version !== 1) fail("archive.version", "unsupported archive version");
  const setups = clusterArray(archive.setups, 0, 2, "tensorExpert.setups").map((rawSetup) => {
    const setup = clusterFields(rawSetup, ["scene", "source"], "tensorExpert.setup");
    return { scene: readScene(setup.scene, hasB), source: readTensorExpertSource(setup.source) };
  });
  const records = clusterArray(archive.records, 0, 2, "tensorExpert.records").map((rawRecord) =>
    readRecord(rawRecord, hasB),
  );
  if (
    (!setups.length && !records.length) ||
    new Set(setups.map(({ scene }) => scene)).size !== setups.length ||
    new Set(records.map(({ id }) => id)).size !== records.length
  )
    fail("archive", "empty or duplicate archive");
  return { version: 1, setups, records };
}

export async function verifyTensorExpertRecordAsync(
  record: TensorExpertRecord,
  options?: TEOptions,
): Promise<{ comparison: TEComparison; difference: Difference | null }> {
  const snapshot = readRecord(record, record.scene === "B");
  const comparison = await compareTensorExpertAsync(snapshot.source, options);
  const difference =
    compareFields(
      snapshot.expected,
      comparison.runs.map(freezeColumn),
      `${snapshot.id}.expected`,
      1,
    )[0] ?? null;
  return { comparison, difference };
}
