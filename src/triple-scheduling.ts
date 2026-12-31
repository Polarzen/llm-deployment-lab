import { expertTransferDuration } from "./expert-exchange.ts";
import { expertDirection } from "./expert-source.ts";
import type { TELayer } from "./tensor-expert-types.ts";
import { readTripleSource, tripleLayer } from "./triple-source.ts";
import type {
  TripleCard,
  TripleColumn,
  TripleComparison,
  TripleEvent,
  TriplePacket,
  TriplePreflight,
  TripleRow,
  TripleRun,
  TripleSource,
} from "./triple-types.ts";
import { tripleColumns } from "./triple-types.ts";

type Stage = 0 | 1;
type Directions = Map<string, { index: number; end: number }>;
type PacketData = Pick<TriplePacket, "from" | "to" | "bytes" | "block" | "sources" | "tickets">;

function cardsFor(source: TripleSource, column: TripleColumn): TripleCard[] {
  return source.capacities.map((available, rank) => {
    const stage = Math.floor(rank / 4);
    const group = Math.floor(rank / 2) % 2;
    const lane = rank % 2;
    const layers = stage === 0 ? source.cut : source.layers - source.cut;
    const shared = column === "shared";
    return {
      rank,
      stage,
      group,
      lane,
      node: `N${shared ? group : 2 * stage + group}`,
      gpu: `gpu-${shared ? 2 * stage + lane : lane}`,
      resident: 704 * layers + 96 + 16,
      available,
      peak: 0,
      released: 0,
    };
  });
}

function cohortUsage(source: TripleSource, cards: TripleCard[], cohort: TripleRow[]): number[] {
  return cards.map(({ stage, group, resident }) => {
    const layers = stage === 0 ? source.cut : source.layers - source.cut;
    return cohort.reduce(
      (used, { home, input, output }) =>
        home === group ? used + 8 * (input + output) * layers + 48 : used,
      resident,
    );
  });
}

export function tripleCohorts(source: TripleSource): TripleRow[][] {
  const cohorts: TripleRow[][] = [];
  for (let index = 0; index < source.rows.length; index += source.window)
    cohorts.push(source.rows.slice(index, index + source.window));
  return cohorts;
}

/**
 * Structured admission preflight shared by scheduling and cut search.
 * Demand is computed directly per batch and card; no localized blocker
 * string is ever parsed to decide admission.
 */
export function triplePreflight(raw: TripleSource): TriplePreflight {
  const source = readTripleSource(raw);
  const cohorts = tripleCohorts(source);
  const cards = source.capacities.map((capacity, rank) => {
    const stage = Math.floor(rank / 4);
    const group = Math.floor(rank / 2) % 2;
    const layers = stage === 0 ? source.cut : source.layers - source.cut;
    const resident = 704 * layers + 112;
    const batches = cohorts.map((cohort, index) => {
      const rows = cohort.filter((row) => row.home === group);
      const demand = rows.reduce(
        (used, row) => used + 8 * (row.input + row.output) * layers + 48,
        resident,
      );
      return {
        batch: index + 1,
        rows: rows.map((row) => row.id),
        demand,
        gap: Math.max(0, demand - capacity),
      };
    });
    const required = Math.max(...batches.map((batch) => batch.demand));
    return {
      rank,
      stage,
      group,
      lane: rank % 2,
      layers,
      resident,
      capacity,
      batches,
      required,
      gap: Math.max(0, required - capacity),
      limitingBatches: batches.filter((batch) => batch.demand === required).map((b) => b.batch),
    };
  });
  const overCapacity = cards.filter((card) => card.gap > 0);
  const blockers: string[] = [];
  if (!source.handoff) blockers.push("Missing handoff");
  for (const card of overCapacity) blockers.push(`R${card.rank} +${card.gap} B`);
  return {
    cut: source.cut,
    handoff: source.handoff,
    capacityFeasible: overCapacity.length === 0,
    feasible: blockers.length === 0,
    blockers,
    cards,
    overCapacity,
  };
}

function enqueuePackets(
  source: TripleSource,
  run: TripleRun,
  directions: Directions,
  phase: TripleEvent["phase"],
  ready: number,
  data: PacketData[],
  cutoff: number,
) {
  const handoff = phase === "handoff";
  const timing = handoff ? { latency: source.ppLatency, bandwidth: source.ppBandwidth } : source;
  const packets: number[] = [];
  let end = ready;
  for (const packet of data) {
    const from = run.cards[packet.from];
    const to = run.cards[packet.to];
    const direction = expertDirection(
      { node: from.node, gpu: from.gpu, multiplier: source.multipliers[from.rank] },
      { node: to.node, gpu: to.gpu, multiplier: source.multipliers[to.rank] },
    );
    const previous = directions.get(direction);
    const start = Math.max(previous?.end ?? ready, ready);
    const finish = start + expertTransferDuration(packet.bytes, timing);
    const index = run.packets.length;
    const sent = Math.min(
      packet.bytes,
      Math.max(0, Math.min(finish, cutoff) - start - timing.latency) * timing.bandwidth,
    );
    run.packets.push({
      ...packet,
      direction,
      ready,
      start,
      end: finish,
      sent,
      previous: previous?.index ?? null,
    });
    packets.push(index);
    directions.set(direction, { index, end: finish });
    run.queued += Math.min(start, cutoff) - ready;
    end = Math.max(end, finish);
    if (handoff) run.ppBytes += sent;
    else if (phase === "shared-ring" || phase === "expert-ring") run.tpBytes += sent;
    else run.epBytes += sent;
  }
  return { end, packets };
}

type RoundRow = { row: TripleRow; templates: [TELayer, TELayer] };

// Operation precedence also determines the FIFO order for packets becoming ready at a tie.
const upstream = 0;
const handoff = 1;
const downstream = 2;
type Operation = {
  kind: typeof upstream | typeof handoff | typeof downstream;
  row: number;
  layer: number;
  phaseIndex: number;
  start: number;
};

function runRound(
  source: TripleSource,
  run: TripleRun,
  directions: Directions,
  active: RoundRow[],
  token: number,
  begin: number,
  cutoff: number,
) {
  const serial = run.column === "serial";
  const pending: Operation[] = [];
  const handoffEnds = new Map<number, number>();
  let nextDownstream = 0;
  let downstreamReady: number | null = begin;

  function startLayer(kind: typeof upstream | typeof downstream, row: number, start: number) {
    pending.push({
      kind,
      row,
      layer: kind === upstream ? 1 : source.cut + 1,
      phaseIndex: 0,
      start,
    });
  }

  function startDownstream() {
    const arrival = handoffEnds.get(nextDownstream);
    if (arrival === undefined || downstreamReady === null) return;
    startLayer(downstream, nextDownstream++, Math.max(arrival, downstreamReady));
    downstreamReady = null;
  }

  startLayer(upstream, 0, begin);
  while (pending.length > 0) {
    pending.sort((a, b) => a.start - b.start || a.kind - b.kind || a.row - b.row);
    const operation = pending.shift();
    if (!operation || operation.start >= cutoff) break;
    const { kind, row: rowIndex, layer, phaseIndex, start } = operation;
    const { row, templates } = active[rowIndex];
    const stage: Stage = kind === downstream ? 1 : 0;
    let event: TripleEvent;

    if (kind === handoff) {
      const data = [0, 1].map((lane) => {
        const from = 2 * row.home + lane;
        return { from, to: from + 4, bytes: 16, block: null, sources: [], tickets: [] };
      });
      const { end, packets } = enqueuePackets(
        source,
        run,
        directions,
        "handoff",
        start,
        data,
        cutoff,
      );
      event = {
        stage,
        layer,
        row: row.id,
        token,
        phase: "handoff",
        start,
        end,
        committed: end <= cutoff,
        packets,
      };
      handoffEnds.set(rowIndex, end);
      startDownstream();
    } else {
      const { stages } = templates[stage];
      const template = stages[phaseIndex];
      const { phase, messages } = template;
      const offset = 4 * stage;
      const { end, packets } = messages.length
        ? enqueuePackets(
            source,
            run,
            directions,
            phase,
            start,
            messages.map(({ sender, receiver, bytes, block, sources, tickets }) => ({
              from: offset + sender,
              to: offset + receiver,
              bytes,
              block,
              sources: [...sources],
              tickets: [...tickets],
            })),
            cutoff,
          )
        : { end: start + template.end - template.start, packets: [] };
      event = {
        stage,
        layer,
        row: row.id,
        token,
        phase,
        start,
        end,
        committed: end <= cutoff,
        packets,
      };
      run.busy[stage] += Math.min(end, cutoff) - start;
      if (phaseIndex + 1 < stages.length) {
        pending.push({ ...operation, phaseIndex: phaseIndex + 1, start: end });
      } else if (layer < (stage === 0 ? source.cut : source.layers)) {
        pending.push({ ...operation, layer: layer + 1, phaseIndex: 0, start: end });
      } else if (kind === upstream) {
        pending.push({ kind: handoff, row: rowIndex, layer, phaseIndex: 0, start: end });
        if (!serial && rowIndex + 1 < active.length) startLayer(upstream, rowIndex + 1, end);
      } else if (event.committed) {
        run.deliveries.push({ row: row.id, token, step: end });
        downstreamReady = end;
        startDownstream();
        if (serial && rowIndex + 1 < active.length) startLayer(upstream, rowIndex + 1, end);
      }
    }
    run.events.push(event);
  }

  if (nextDownstream === active.length && downstreamReady !== null) {
    return { end: downstreamReady, complete: true };
  }
  return { end: cutoff, complete: false };
}

function simulate(source: TripleSource, column: TripleColumn, cohorts: TripleRow[][]): TripleRun {
  const cards = cardsFor(source, column);
  const usages = cohorts.map((cohort) => cohortUsage(source, cards, cohort));
  const { blockers } = triplePreflight(source);
  const run: TripleRun = {
    column,
    status: blockers.length ? "blocked" : "completed",
    blockers,
    cards,
    end: null,
    events: [],
    packets: [],
    deliveries: [],
    tpBytes: 0,
    epBytes: 0,
    ppBytes: 0,
    queued: 0,
    busy: [0, 0],
  };
  if (blockers.length) return run;

  const cutoff = source.fault ?? Infinity;
  const directions: Directions = new Map();
  let step = 0;
  for (const [index, cohort] of cohorts.entries()) {
    if (step >= cutoff) {
      run.status = "interrupted";
      break;
    }
    for (const card of cards) card.peak = Math.max(card.peak, usages[index][card.rank]);
    const rows = cohort.map(
      (row): RoundRow => ({
        row,
        templates: [tripleLayer(source, row, 0), tripleLayer(source, row, 1)],
      }),
    );
    const rounds = Math.max(...cohort.map(({ output }) => output));
    for (let token = 1; token <= rounds; token++) {
      const active = rows.filter(({ row }) => row.output >= token);
      const result = runRound(source, run, directions, active, token, step, cutoff);
      step = result.end;
      if (!result.complete) {
        run.status = "interrupted";
        break;
      }
    }
    if (run.status === "interrupted") break;
  }
  for (const card of cards) card.released = card.peak;
  run.end = step;
  return run;
}

export function runTripleColumn(raw: TripleSource, column: TripleColumn): TripleRun {
  const source = readTripleSource(raw);
  return simulate(source, column, tripleCohorts(source));
}

export function compareTriple(raw: TripleSource): TripleComparison {
  const source = readTripleSource(raw);
  const cohorts = tripleCohorts(source);
  return { source, runs: tripleColumns.map((column) => simulate(source, column, cohorts)) };
}
