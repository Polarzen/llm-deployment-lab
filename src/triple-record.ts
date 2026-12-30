import { clusterArray, clusterFields } from "./cluster-source.ts";
import { compareFields } from "./expert-record.ts";
import { routingInteger } from "./instance-routing-source.ts";
import { compareTriple } from "./triple-scheduling.ts";
import { readTripleSource } from "./triple-source.ts";
import {
  type TripleComparison,
  type TripleRun,
  type TripleSource,
  tripleColumns,
} from "./triple-types.ts";

type Scene = "A" | "B";
type Difference = { path: string; expected: unknown; actual: unknown };

function freezeRun(run: TripleRun) {
  return {
    column: run.column,
    status: run.status,
    blockers: [...run.blockers],
    end: run.end,
    cards: run.cards.map((card) => ({ ...card })),
    deliveries: run.deliveries.map((delivery) => ({ ...delivery })),
    tpBytes: run.tpBytes,
    epBytes: run.epBytes,
    ppBytes: run.ppBytes,
    queued: run.queued,
    busy: [...run.busy],
    eventCount: run.events.length,
    packetCount: run.packets.length,
  };
}

type RunEvidence = ReturnType<typeof freezeRun>;

export type TripleRecord = {
  id: string;
  name: string;
  scene: Scene;
  source: TripleSource;
  expected: RunEvidence[];
};

export type TripleArchive = {
  version: 1;
  setups: { scene: Scene; source: TripleSource }[];
  records: TripleRecord[];
};

function fail(path: string, reason: string): never {
  throw new Error(`triple.${path}: ${reason}`);
}

function fields(raw: unknown, keys: string[], path: string) {
  const value = clusterFields(raw, keys, `triple.${path}`);
  const prototype = Object.getPrototypeOf(value);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Reflect.ownKeys(value).length !== keys.length ||
    keys.some((key) => !Object.getOwnPropertyDescriptor(value, key)?.enumerable)
  )
    fail(path, "invalid fields");
  return value;
}

function array(raw: unknown, min: number, max: number, path: string) {
  const value = clusterArray(raw, min, max, `triple.${path}`);
  if (Reflect.ownKeys(value).length !== value.length + 1) fail(path, "expected a dense array");
  for (let index = 0; index < value.length; index++)
    if (!Object.hasOwn(value, index)) fail(`${path}[${index}]`, "expected own entry");
  return value;
}

function integer(raw: unknown, max: number, path: string, min = 0) {
  return routingInteger(raw, min, max, `triple.${path}`);
}

function readScene(raw: unknown, hasB: boolean): Scene {
  if (raw !== "A" && (raw !== "B" || !hasB)) fail("scene", "invalid or absent scenario");
  return raw;
}

function readRecord(raw: unknown, hasB: boolean): TripleRecord {
  const saved = fields(raw, ["id", "name", "scene", "source", "expected"], "record");
  const { id } = saved;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
    fail("record.id", "invalid record ID");
  const name = typeof saved.name === "string" ? saved.name.trim() : "";
  if (!name || name.length > 64 || !name.isWellFormed() || /\p{Cc}|\p{Cf}/u.test(name))
    fail("record.name", "invalid record name");
  const scene = readScene(saved.scene, hasB);
  const source = readTripleSource(saved.source);
  const columns = array(saved.expected, tripleColumns.length, tripleColumns.length, "expected");
  return {
    id,
    name,
    scene,
    source,
    expected: Array.from(columns, (run, index) => readRun(run, source, tripleColumns[index])),
  };
}

export function createTripleRecord(
  id: string,
  name: string,
  scene: Scene,
  comparison: TripleComparison,
): TripleRecord {
  return readRecord(
    { id, name, scene, source: comparison.source, expected: comparison.runs.map(freezeRun) },
    scene === "B",
  );
}

export function readTripleArchive(raw: unknown, hasB: boolean): TripleArchive {
  const saved = fields(raw, ["version", "setups", "records"], "archive");
  if (saved.version !== 1) fail("archive.version", "unsupported archive version");
  const setups = Array.from(array(saved.setups, 0, 2, "setups"), (rawSetup) => {
    const setup = fields(rawSetup, ["scene", "source"], "setup");
    return { scene: readScene(setup.scene, hasB), source: readTripleSource(setup.source) };
  });
  const records = Array.from(array(saved.records, 0, 2, "records"), (record) =>
    readRecord(record, hasB),
  );
  if (
    (!setups.length && !records.length) ||
    new Set(setups.map(({ scene }) => scene)).size !== setups.length ||
    new Set(records.map(({ id }) => id)).size !== records.length
  )
    fail("archive", "empty or duplicate archive");
  return { version: 1, setups, records };
}

export function verifyTripleRecord(record: TripleRecord): {
  comparison: TripleComparison;
  difference: Difference | null;
} {
  const saved = readRecord(record, record.scene === "B");
  const comparison = compareTriple(saved.source);
  const difference =
    compareFields(saved.expected, comparison.runs.map(freezeRun), `${saved.id}.expected`, 1)[0] ??
    null;
  return { comparison, difference };
}
type Position = { row: TripleSource["rows"][number]; token: number; cohort: number };

function positionsFor(source: TripleSource): Position[][] {
  const rounds: Position[][] = [];
  for (let index = 0; index < source.rows.length; index += source.window) {
    const cohort = source.rows.slice(index, index + source.window);
    for (let token = 1; token <= Math.max(...cohort.map((row) => row.output)); token++) {
      rounds.push(
        cohort
          .filter((row) => row.output >= token)
          .map((row) => ({
            row,
            token,
            cohort: index,
          })),
      );
    }
  }
  return rounds;
}

function memory(source: TripleSource, column: TripleRun["column"], lastCohort: number) {
  const blockers: string[] = [];
  if (!source.handoff) blockers.push("Missing handoff");
  const cards = source.capacities.map((available, rank) => {
    const stage = Math.floor(rank / 4);
    const group = Math.floor(rank / 2) % 2;
    const lane = rank % 2;
    const layers = stage === 0 ? source.cut : source.layers - source.cut;
    const shared = column === "shared";
    const resident = 704 * layers + 112;
    let required = resident;
    let peak = 0;
    for (let index = 0; index < source.rows.length; index += source.window) {
      const used = source.rows
        .slice(index, index + source.window)
        .reduce(
          (bytes, row) =>
            bytes + (row.home === group ? 8 * (row.input + row.output) * layers + 48 : 0),
          resident,
        );
      required = Math.max(required, used);
      if (index <= lastCohort) peak = Math.max(peak, used);
    }
    if (required > available) blockers.push(`R${rank} +${required - available} B`);
    return {
      rank,
      stage,
      group,
      lane,
      node: `N${shared ? group : 2 * stage + group}`,
      gpu: `gpu-${shared ? 2 * stage + lane : lane}`,
      resident,
      available,
      peak,
      released: peak,
    };
  });
  if (blockers.length) {
    for (const card of cards) {
      card.peak = 0;
      card.released = 0;
    }
  }
  return { blockers, cards };
}

function handoffService(source: TripleSource) {
  return source.ppLatency + Math.ceil(16 / source.ppBandwidth);
}

function positionWork(source: TripleSource, { row }: Position) {
  const owners = [0, 1].map(
    (group) =>
      Number(Math.floor(row.first / 2) === group) + Number(Math.floor(row.second / 2) === group),
  );
  const remote = owners[1 - row.home];
  const wire = (bytes: number) => source.latency + Math.ceil(bytes / source.bandwidth);
  const minBusy = [source.cut, source.layers - source.cut].map((layers, stage) => {
    const offset = 4 * stage;
    const speeds = [0, 1].map((group) =>
      Math.max(source.multipliers[offset + 2 * group], source.multipliers[offset + 2 * group + 1]),
    );
    const compute = Math.max(...owners.map((count, group) => 6 * count * speeds[group]));
    return (
      layers *
      (5 * speeds[row.home] +
        compute +
        2 * wire(8) +
        2 * wire(8 * Math.max(...owners)) +
        // Each remote dispatch and combine has two lane packets on one node direction.
        (remote ? 4 * wire(16 * remote) : 0))
    );
  });
  // Serializing every packet gives an upper clock bound even when directions contend.
  const maxLayer = 17 * Math.max(...source.multipliers) + 16 * wire(32);
  return {
    home: row.home,
    tpBytes: 96 * source.layers,
    epBytes: 64 * remote * source.layers,
    eventCount: 9 * source.layers + 1,
    packetCount: 4 * (1 + owners.filter(Boolean).length + Number(remote > 0)) * source.layers + 2,
    minBusy,
    maxDuration: source.layers * maxLayer + 2 * handoffService(source),
  };
}

type Work = ReturnType<typeof positionWork>;
const sum = (work: Work[], metric: keyof Omit<Work, "home" | "minBusy">) =>
  work.reduce((total, position) => total + position[metric], 0);

function partialHandoffLimit(
  source: TripleSource,
  column: TripleRun["column"],
  work: Work[],
  delivered: number,
  start: number,
  cutoff: number,
) {
  const service = handoffService(source);
  const lanesShareDirection = column !== "shared";
  const available = [start, start];
  let upstream = start;
  let bytes = 0;
  for (const [index, position] of work.entries()) {
    upstream += position.minBusy[0];
    const first = Math.max(upstream, available[position.home]);
    const second = lanesShareDirection ? first + service : first;
    available[position.home] = second + service;
    if (index < delivered) continue;
    for (const packetStart of [first, second]) {
      const payloadSteps = Math.max(0, cutoff - packetStart - source.ppLatency);
      bytes += Math.min(16, payloadSteps * source.ppBandwidth);
    }
  }
  return bytes;
}

function readRun(raw: unknown, source: TripleSource, column: TripleRun["column"]): RunEvidence {
  const path = `expected[${column}]`;
  const saved = fields(
    raw,
    [
      "column",
      "status",
      "blockers",
      "end",
      "cards",
      "deliveries",
      "tpBytes",
      "epBytes",
      "ppBytes",
      "queued",
      "busy",
      "eventCount",
      "packetCount",
    ],
    path,
  );
  if (saved.column !== column) fail(`${path}.column`, "incorrect column order or identity");

  const rounds = positionsFor(source);
  const positions = rounds.flat();
  const work = positions.map((position) => positionWork(source, position));
  const deliveriesRaw = array(saved.deliveries, 0, positions.length, `${path}.deliveries`);
  const count = deliveriesRaw.length;
  const reached = work.slice(0, count);
  const completed = count === positions.length;
  const maxClock = sum(work, "maxDuration");
  const end = saved.end === null ? null : integer(saved.end, maxClock, `${path}.end`);
  if (end === null && count) fail(`${path}.end`, "deliveries require a terminal clock");
  const handoff = handoffService(source) * (column === "shared" ? 1 : 2);
  let roundStart = 0;
  let roundEnd = 0;
  let position = 0;
  let previous = 0;
  let roundBase = 0;
  let upstream = 0;
  const deliveries = Array.from(deliveriesRaw, (rawDelivery, index) => {
    const location = `${path}.deliveries[${index}]`;
    const delivery = fields(rawDelivery, ["row", "token", "step"], location);
    const { row, token } = positions[index];
    if (delivery.row !== row.id || delivery.token !== token)
      fail(location, "delivery disagrees with cohort and round order");
    if (index === roundEnd) {
      roundStart = roundEnd;
      roundBase = previous;
      upstream = previous;
      roundEnd += rounds[position++].length;
    }
    const [upstreamWork, downstreamWork] = reached[index].minBusy;
    upstream = (column === "serial" ? previous : upstream) + upstreamWork;
    const earliest = Math.max(previous, upstream + handoff) + downstreamWork;
    const step = integer(delivery.step, end ?? 0, `${location}.step`, earliest);
    previous = step;
    return { row: row.id, token, step };
  });

  // A fault can leave unfinished work in the current round. The next round
  // only starts if the preceding round ended strictly before the cutoff.
  const possibleCount =
    count < roundEnd
      ? roundEnd
      : count + ((end ?? 0) > previous ? (rounds[position]?.length ?? 0) : 0);
  const possible = work.slice(0, possibleCount);
  const lastCohort = positions[possible.length - 1]?.cohort ?? -1;
  const { blockers, cards } = memory(source, column, lastCohort);
  const status = blockers.length ? "blocked" : completed ? "completed" : "interrupted";
  if (
    (status === "blocked" && end !== null) ||
    (status === "completed" &&
      (end !== previous || (source.fault !== null && end > source.fault))) ||
    (status === "interrupted" && (end === null || end !== source.fault))
  )
    fail(`${path}.end`, "clock disagrees with the terminal status or frozen fault");
  if (saved.status !== status)
    fail(`${path}.status`, "status disagrees with blockers or deliveries");

  for (const [index, value] of array(
    saved.blockers,
    blockers.length,
    blockers.length,
    `${path}.blockers`,
  ).entries()) {
    if (value !== blockers[index]) fail(`${path}.blockers[${index}]`, "incorrect blocker");
  }
  for (const [index, rawCard] of array(
    saved.cards,
    cards.length,
    cards.length,
    `${path}.cards`,
  ).entries()) {
    const cardPath = `${path}.cards[${index}]`;
    const expected = Object.entries(cards[index]);
    const card = fields(rawCard, Object.keys(cards[index]), cardPath);
    for (const [key, value] of expected)
      if (card[key] !== value)
        fail(`${cardPath}.${key}`, "does not match the frozen source or entered cohorts");
  }

  const readMetric = (key: "tpBytes" | "epBytes" | "eventCount" | "packetCount") =>
    integer(saved[key], sum(possible, key), `${path}.${key}`, sum(reached, key));
  const tpBytes = readMetric("tpBytes");
  const epBytes = readMetric("epBytes");
  const ppDelivered = 32 * count;
  let ppLimit = ppDelivered;
  if (possibleCount > count && end !== null) {
    // Committed deliveries account for both packets. Bound only the
    // unfinished tail from minimum upstream work and physical link service.
    const start = column !== "serial" && count < roundEnd ? roundStart : count;
    const stop = column === "serial" ? count + 1 : possibleCount;
    ppLimit += partialHandoffLimit(
      source,
      column,
      work.slice(start, stop),
      count - start,
      start < count ? roundBase : previous,
      end,
    );
  }
  const ppBytes = integer(saved.ppBytes, ppLimit, `${path}.ppBytes`, ppDelivered);
  const eventCount = readMetric("eventCount");
  const packetCount = readMetric("packetCount");
  if (packetCount > 4 * eventCount || tpBytes + epBytes + ppBytes > 32 * packetCount)
    fail(`${path}.packetCount`, "does not agree with the event and byte totals");
  if (end && !eventCount) fail(`${path}.eventCount`, "an entered run must contain events");

  const queued = integer(saved.queued, packetCount * (end ?? 0), `${path}.queued`);
  const busy = Array.from(array(saved.busy, 2, 2, `${path}.busy`), (value, stage) =>
    integer(
      value,
      end ?? 0,
      `${path}.busy[${stage}]`,
      reached.reduce((total, work) => total + work.minBusy[stage], 0),
    ),
  );
  if (column === "serial" && busy[0] + busy[1] > (end ?? 0))
    fail(`${path}.busy`, "serial stages cannot overlap");

  return {
    column,
    status,
    blockers,
    cards,
    deliveries,
    end,
    tpBytes,
    epBytes,
    ppBytes,
    queued,
    busy,
    eventCount,
    packetCount,
  };
}
