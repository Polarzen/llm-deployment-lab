import { runTripleColumn, tripleCohorts, triplePreflight } from "./triple-scheduling.ts";
import { readTripleSource } from "./triple-source.ts";
import {
  type TripleColumn,
  type TripleComparison,
  type TriplePreflight,
  type TripleRun,
  type TripleSource,
  tripleColumns,
} from "./triple-types.ts";

export const cutSearchRule = "cut-search-v1" as const;

export type CutRunSummary = {
  cut: number;
  column: TripleColumn;
  status: TripleRun["status"];
  end: number | null;
  delivered: number;
  expectedDeliveries: number;
  peak: number;
  peakCards: number[];
  busy: [number, number];
  bubble: [number | null, number | null];
  queued: number;
  tpBytes: number;
  epBytes: number;
  ppBytes: number;
  blockers: string[];
  firstDelivery: number | null;
  lastDelivery: number | null;
};

export type CutCandidate = {
  cut: number;
  layers: [number, number];
  preflight: TriplePreflight;
  runs: CutRunSummary[];
};

export type CutColumnRanking = {
  column: TripleColumn;
  completed: number;
  blocked: number;
  interrupted: number;
  optimal: number[];
  ranks: Record<number, number | null>;
  defaultSelected: number | null;
};

export type CutSearchResult = {
  rule: typeof cutSearchRule;
  complete: true;
  source: TripleSource;
  baseline: number;
  candidates: CutCandidate[];
  columns: CutColumnRanking[];
  capacity: CapacityInterval;
};

export type CapacityWitness = { rank: number; batch: number; maxLayers: number };
export type CapacityInterval = {
  lo: number;
  hi: number;
  feasible: number[];
  stageMaxLayers: [number, number];
  lowerWitnesses: CapacityWitness[];
  upperWitnesses: CapacityWitness[];
};

export function cloneTripleSource(source: TripleSource): TripleSource {
  return readTripleSource({
    ...source,
    capacities: [...source.capacities],
    multipliers: [...source.multipliers],
    rows: source.rows.map((row) => ({ ...row })),
  });
}

export function candidateSource(source: TripleSource, cut: number): TripleSource {
  return cloneTripleSource({ ...source, cut });
}

/**
 * Analytic capacity interval from GOAL §5.1. For card r in group g and batch
 * k with same-group row set U, demand for n stage layers is a*n + d with
 * a = 704 + 8*sum(I+O) and d = 112 + 48*|U| (empty U still counts the
 * resident term). M(r,k) = floor((capacity - d) / a) rounds toward negative
 * infinity, so a card that cannot hold even the resident bytes yields a
 * negative bound instead of being clamped to one layer.
 */
export function capacityInterval(raw: TripleSource): CapacityInterval {
  const source = readTripleSource(raw);
  const cohorts = tripleCohorts(source);
  const stageMax: [number, number] = [Infinity, Infinity];
  const witnesses: CapacityWitness[][] = [[], []];
  for (let rank = 0; rank < 8; rank++) {
    const stage = Math.floor(rank / 4);
    const group = Math.floor(rank / 2) % 2;
    cohorts.forEach((cohort, index) => {
      const rows = cohort.filter((row) => row.home === group);
      const a = 704 + 8 * rows.reduce((sum, row) => sum + row.input + row.output, 0);
      const d = 112 + 48 * rows.length;
      const maxLayers = Math.floor((source.capacities[rank] - d) / a);
      if (maxLayers < stageMax[stage]) {
        stageMax[stage] = maxLayers;
        witnesses[stage] = [{ rank, batch: index + 1, maxLayers }];
      } else if (maxLayers === stageMax[stage]) {
        witnesses[stage].push({ rank, batch: index + 1, maxLayers });
      }
    });
  }
  const lo = Math.max(1, source.layers - stageMax[1]);
  const hi = Math.min(source.layers - 1, stageMax[0]);
  const feasible: number[] = [];
  for (let cut = lo; cut <= hi; cut++) feasible.push(cut);
  return {
    lo,
    hi,
    feasible,
    stageMaxLayers: stageMax,
    lowerWitnesses: witnesses[1],
    upperWitnesses: witnesses[0],
  };
}

export function summarizeRun(
  cut: number,
  run: TripleRun,
  expectedDeliveries: number,
): CutRunSummary {
  const peak = Math.max(0, ...run.cards.map((card) => card.peak));
  if (run.status === "completed" && run.deliveries.length !== expectedDeliveries)
    throw new Error(
      `cut ${cut} ${run.column}: completed with ${run.deliveries.length}/${expectedDeliveries} deliveries`,
    );
  if (
    run.status !== "completed" &&
    run.deliveries.length >= expectedDeliveries &&
    expectedDeliveries > 0
  )
    throw new Error(`cut ${cut} ${run.column}: ${run.status} but all deliveries present`);
  return {
    cut,
    column: run.column,
    status: run.status,
    end: run.end,
    delivered: run.deliveries.length,
    expectedDeliveries,
    peak,
    peakCards: run.cards.filter((card) => card.peak === peak && peak > 0).map((card) => card.rank),
    busy: [run.busy[0], run.busy[1]],
    bubble: run.end === null ? [null, null] : [run.end - run.busy[0], run.end - run.busy[1]],
    queued: run.queued,
    tpBytes: run.tpBytes,
    epBytes: run.epBytes,
    ppBytes: run.ppBytes,
    blockers: [...run.blockers],
    firstDelivery: run.deliveries[0]?.step ?? null,
    lastDelivery: run.deliveries.at(-1)?.step ?? null,
  };
}

export function rankColumn(
  column: TripleColumn,
  summaries: CutRunSummary[],
  baseline: number,
): CutColumnRanking {
  const mine = summaries.filter((run) => run.column === column);
  const done = mine.filter((run) => run.status === "completed");
  for (const run of done)
    if (run.end === null || run.delivered !== run.expectedDeliveries)
      throw new Error(`cut ${run.cut} ${column}: completed summary is not rankable`);
  const ranks: Record<number, number | null> = {};
  for (const run of mine)
    ranks[run.cut] =
      run.status === "completed"
        ? 1 + done.filter((other) => (other.end as number) < (run.end as number)).length
        : null;
  const optimal = done.filter((run) => ranks[run.cut] === 1).map((run) => run.cut);
  optimal.sort((a, b) => a - b);
  return {
    column,
    completed: done.length,
    blocked: mine.filter((run) => run.status === "blocked").length,
    interrupted: mine.filter((run) => run.status === "interrupted").length,
    optimal,
    ranks,
    defaultSelected: optimal.includes(baseline) ? baseline : (optimal[0] ?? null),
  };
}

export type CutDelta =
  | { kind: "compared"; saved: number; ratio: number }
  | { kind: "recovered" }
  | { kind: "unavailable" };

export function cutDelta(baseline: CutRunSummary, candidate: CutRunSummary): CutDelta {
  if (baseline.column !== candidate.column) throw new Error("delta across columns is not defined");
  if (baseline.status !== "completed" && candidate.status === "completed")
    return { kind: "recovered" };
  if (baseline.status !== "completed" || candidate.status !== "completed")
    return { kind: "unavailable" };
  const base = baseline.end as number;
  const next = candidate.end as number;
  return { kind: "compared", saved: base - next, ratio: base / next };
}

/** Compute one compact cut result at the source's window. */
export function searchCandidate(source: TripleSource, cut: number, expected: number): CutCandidate {
  const candidate = candidateSource(source, cut);
  const runs: CutRunSummary[] = [];
  for (const column of tripleColumns) {
    let run: TripleRun;
    try {
      run = runTripleColumn(candidate, column);
    } catch (error) {
      throw new Error(
        `cut ${cut} ${column}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    runs.push(summarizeRun(cut, run, expected));
    // The full event/packet trace is released here; only the compact
    // summary survives, so a 15-cut search never retains 45 long traces.
  }
  return {
    cut,
    layers: [cut, source.layers - cut],
    preflight: triplePreflight(candidate),
    runs,
  };
}

export function freezeSource(source: TripleSource): TripleSource {
  for (const row of source.rows) Object.freeze(row);
  Object.freeze(source.rows);
  Object.freeze(source.capacities);
  Object.freeze(source.multipliers);
  return Object.freeze(source);
}

/** Check the analytic interval against the direct per-batch preflight. */
export function assertCapacityAgreement(candidate: CutCandidate, capacity: CapacityInterval): void {
  const analytic = capacity.feasible.includes(candidate.cut);
  if (analytic !== candidate.preflight.capacityFeasible)
    throw new Error(
      `cut ${candidate.cut}: capacity interval [${capacity.lo}, ${capacity.hi}] ` +
        `${analytic ? "admits" : "rejects"} the cut but per-batch preflight ` +
        `capacityFeasible=${candidate.preflight.capacityFeasible} (implementation error)`,
    );
}

function finish(source: TripleSource, candidates: CutCandidate[]): CutSearchResult {
  const capacity = capacityInterval(source);
  for (const candidate of candidates) assertCapacityAgreement(candidate, capacity);
  const summaries = candidates.flatMap((candidate) => candidate.runs);
  return {
    rule: cutSearchRule,
    complete: true,
    source: freezeSource(source),
    baseline: source.cut,
    candidates,
    columns: tripleColumns.map((column) => rankColumn(column, summaries, source.cut)),
    capacity,
  };
}

export function searchCuts(raw: TripleSource): CutSearchResult {
  const source = cloneTripleSource(readTripleSource(raw));
  const expected = source.rows.reduce((sum, row) => sum + row.output, 0);
  const candidates: CutCandidate[] = [];
  for (let cut = 1; cut < source.layers; cut++)
    candidates.push(searchCandidate(source, cut, expected));
  return finish(source, candidates);
}

export type CutSearchProgress = { done: number; total: number; current: number | null };
export type CutSearchControl = { cancelled: boolean };

/**
 * Cancellable search for the workbench. Yields to the event loop between
 * candidates; once cancelled no further candidate is started and the result
 * is null, so a partial table can never be recorded as a complete search.
 */
export async function searchCutsAsync(
  raw: TripleSource,
  control: CutSearchControl,
  onProgress?: (progress: CutSearchProgress) => void,
): Promise<CutSearchResult | null> {
  const source = cloneTripleSource(readTripleSource(raw));
  const expected = source.rows.reduce((sum, row) => sum + row.output, 0);
  const total = source.layers - 1;
  const candidates: CutCandidate[] = [];
  onProgress?.({ done: 0, total, current: 1 });
  for (let cut = 1; cut < source.layers; cut++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (control.cancelled) return null;
    onProgress?.({ done: candidates.length, total, current: cut });
    candidates.push(searchCandidate(source, cut, expected));
    onProgress?.({ done: candidates.length, total, current: cut < total ? cut + 1 : null });
  }
  // Yield once more after the final candidate so a cancellation scheduled
  // from the last progress callback (done === total) is observed before the
  // search can report itself complete.
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (control.cancelled) return null;
  return finish(source, candidates);
}

/** Recompute one cut in full and verify it still matches the stored summary. */
export function detailForCut(
  result: CutSearchResult,
  cut: number,
): { comparison: TripleComparison; summaries: CutRunSummary[] } {
  const candidate = result.candidates.find((entry) => entry.cut === cut);
  if (!candidate) throw new Error(`cut ${cut}: not part of this search`);
  const source = candidateSource(result.source, cut);
  const expected = source.rows.reduce((sum, row) => sum + row.output, 0);
  const runs = tripleColumns.map((column) => runTripleColumn(source, column));
  const summaries = runs.map((run) => summarizeRun(cut, run, expected));
  for (const [index, summary] of summaries.entries()) {
    const stored = candidate.runs[index];
    const fields = [
      "status",
      "end",
      "delivered",
      "peak",
      "queued",
      "tpBytes",
      "epBytes",
      "ppBytes",
    ] as const;
    for (const field of fields)
      if (summary[field] !== stored[field])
        throw new Error(
          `cut ${cut} ${summary.column}: recomputed ${field} ${summary[field]} != search ${stored[field]}`,
        );
    if (summary.busy[0] !== stored.busy[0] || summary.busy[1] !== stored.busy[1])
      throw new Error(`cut ${cut} ${summary.column}: recomputed busy disagrees with search`);
  }
  return { comparison: { source, runs }, summaries };
}

export type CutEvidence = {
  column: TripleColumn;
  status: TripleRun["status"];
  end: number | null;
  busy: [number, number];
  bubble: [number | null, number | null];
  firstDelivery: { row: string; token: number; step: number } | null;
  lastDelivery: { row: string; token: number; step: number } | null;
  lastEvent: { stage: number; layer: number; row: string; token: number; end: number } | null;
  peak: number;
  peakCards: number[];
  queued: number;
  tpBytes: number;
  epBytes: number;
  ppBytes: number;
  firstHandoff: CutHandoffEvidence | null;
  /** Every handoff event in order, each with its real packet chain. */
  handoffs: CutHandoffEvidence[];
  /** Every packet that waited for a same-direction predecessor. */
  waits: CutWaitEvidence[];
};

export type CutPacketEvidence = {
  index: number;
  from: number;
  to: number;
  direction: string;
  ready: number;
  start: number;
  end: number;
  sent: number;
  previous: number | null;
  previousPacket: { index: number; ready: number; start: number; end: number } | null;
};

export type CutHandoffEvidence = {
  row: string;
  token: number;
  ready: number;
  start: number;
  end: number;
  committed: boolean;
  packets: CutPacketEvidence[];
};

export type CutWaitEvidence = {
  row: string | null;
  token: number | null;
  index: number;
  from: number;
  to: number;
  direction: string;
  ready: number;
  start: number;
  end: number;
  wait: number;
  previous: number | null;
  previousPacket: { index: number; ready: number; start: number; end: number } | null;
};

/** Event-level evidence for one recomputed run; packets keep [start,end). */
export function cutEvidence(run: TripleRun): CutEvidence {
  const peak = Math.max(0, ...run.cards.map((card) => card.peak));
  const packetEvidence = (index: number): CutPacketEvidence => {
    const packet = run.packets[index];
    const previous = packet.previous === null ? null : run.packets[packet.previous];
    return {
      index,
      from: packet.from,
      to: packet.to,
      direction: packet.direction,
      ready: packet.ready,
      start: packet.start,
      end: packet.end,
      sent: packet.sent,
      previous: packet.previous,
      previousPacket: previous
        ? {
            index: packet.previous as number,
            ready: previous.ready,
            start: previous.start,
            end: previous.end,
          }
        : null,
    };
  };
  const handoffs: CutHandoffEvidence[] = run.events
    .filter((event) => event.phase === "handoff")
    .map((event) => ({
      row: event.row,
      token: event.token,
      ready: Math.min(...event.packets.map((index) => run.packets[index].ready)),
      start: event.start,
      end: event.end,
      committed: event.committed,
      packets: event.packets.map(packetEvidence),
    }));
  const owner = new Map<number, { row: string; token: number }>();
  for (const event of run.events)
    for (const index of event.packets)
      if (!owner.has(index)) owner.set(index, { row: event.row, token: event.token });
  const waits: CutWaitEvidence[] = run.packets
    .map((packet, index) => ({ packet, index }))
    .filter(({ packet }) => packet.start > packet.ready)
    .map(({ packet, index }) => ({
      row: owner.get(index)?.row ?? null,
      token: owner.get(index)?.token ?? null,
      ...packetEvidence(index),
      wait: packet.start - packet.ready,
    }));
  const last = run.deliveries.at(-1) ?? null;
  const lastEvent = last
    ? (run.events
        .filter(
          (event) =>
            event.row === last.row && event.token === last.token && event.end === last.step,
        )
        .at(-1) ?? null)
    : null;
  return {
    column: run.column,
    status: run.status,
    end: run.end,
    busy: [run.busy[0], run.busy[1]],
    bubble: run.end === null ? [null, null] : [run.end - run.busy[0], run.end - run.busy[1]],
    firstDelivery: run.deliveries[0] ?? null,
    lastDelivery: last,
    lastEvent: lastEvent
      ? {
          stage: lastEvent.stage,
          layer: lastEvent.layer,
          row: lastEvent.row,
          token: lastEvent.token,
          end: lastEvent.end,
        }
      : null,
    peak,
    peakCards: run.cards.filter((card) => card.peak === peak && peak > 0).map((card) => card.rank),
    queued: run.queued,
    tpBytes: run.tpBytes,
    epBytes: run.epBytes,
    ppBytes: run.ppBytes,
    firstHandoff: handoffs[0] ?? null,
    handoffs,
    waits,
  };
}

/** Field-by-field source differences, optionally ignoring the cut itself. */
export function sourceDifferences(
  left: TripleSource,
  right: TripleSource,
  ignoreCut = false,
): string[] {
  const a = cloneTripleSource(left);
  const b = cloneTripleSource(right);
  const diffs: string[] = [];
  const scalars = [
    "layers",
    "cut",
    "window",
    "bandwidth",
    "latency",
    "ppBandwidth",
    "ppLatency",
    "handoff",
    "fault",
  ] as const;
  for (const field of scalars) {
    if (field === "cut" && ignoreCut) continue;
    if (a[field] !== b[field]) diffs.push(`${field}: ${a[field]} != ${b[field]}`);
  }
  for (const field of ["capacities", "multipliers"] as const)
    a[field].forEach((value, index) => {
      if (value !== b[field][index])
        diffs.push(`${field}[${index}]: ${value} != ${b[field][index]}`);
    });
  if (a.rows.length !== b.rows.length) diffs.push(`rows: ${a.rows.length} != ${b.rows.length}`);
  a.rows.forEach((row, index) => {
    const other = b.rows[index];
    if (!other) return;
    for (const field of ["id", "home", "input", "output", "first", "second", "weight"] as const)
      if (row[field] !== other[field])
        diffs.push(`rows[${index}].${field}: ${row[field]} != ${other[field]}`);
  });
  return diffs;
}
