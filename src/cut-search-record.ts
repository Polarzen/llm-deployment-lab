import { clusterArray, clusterFields } from "./cluster-source.ts";
import {
  type CutRunSummary,
  type CutSearchControl,
  type CutSearchProgress,
  type CutSearchResult,
  capacityInterval,
  cutSearchRule,
  searchCuts,
  searchCutsAsync,
} from "./cut-search.ts";
import { routingInteger } from "./instance-routing-source.ts";
import { triplePreflight } from "./triple-scheduling.ts";
import { readTripleSource } from "./triple-source.ts";
import {
  type TripleColumn,
  type TripleRun,
  type TripleSource,
  tripleColumns,
} from "./triple-types.ts";

type Scene = "A" | "B";

export type CutSearchRunRecord = {
  column: TripleColumn;
  status: TripleRun["status"];
  end: number | null;
  delivered: number;
  peak: number;
  busy: [number, number];
  queued: number;
  tpBytes: number;
  epBytes: number;
  ppBytes: number;
};
export type CutSearchRecord = {
  id: string;
  name: string;
  scene: Scene;
  rule: typeof cutSearchRule;
  source: TripleSource;
  expected: { cut: number; runs: CutSearchRunRecord[] }[];
};
export type CutSearchArchive = { version: 1; records: CutSearchRecord[] };

export function cutRecordError(path: string, reason: string): never {
  throw new Error(`${path}: ${reason}`);
}

export function readCutRecordFields(raw: unknown, keys: string[], path: string) {
  const value = clusterFields(raw, keys, path);
  const prototype = Object.getPrototypeOf(value);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Reflect.ownKeys(value).length !== keys.length ||
    keys.some((key) => {
      const property = Object.getOwnPropertyDescriptor(value, key);
      return !property?.enumerable || !Object.hasOwn(property, "value");
    })
  )
    cutRecordError(path, "invalid fields");
  return value;
}

export function readCutRecordArray(raw: unknown, min: number, max: number, path: string) {
  const value = clusterArray(raw, min, max, path);
  if (Object.getPrototypeOf(value) !== Array.prototype)
    cutRecordError(path, "invalid array prototype");
  if (Reflect.ownKeys(value).length !== value.length + 1)
    cutRecordError(path, "expected a dense array");
  for (let index = 0; index < value.length; index++) {
    const property = Object.getOwnPropertyDescriptor(value, index);
    if (!property?.enumerable || !Object.hasOwn(property, "value"))
      cutRecordError(`${path}[${index}]`, "expected own entry");
  }
  return value;
}

export function readCutRecordIdentity(
  saved: Record<string, unknown>,
  hasB: boolean,
  path: string,
): { id: string; name: string; scene: Scene } {
  const { id, scene } = saved;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
    cutRecordError(`${path}.id`, "invalid record ID");
  const name = typeof saved.name === "string" ? saved.name.trim() : "";
  if (!name || name.length > 64 || !name.isWellFormed() || /\p{Cc}|\p{Cf}/u.test(name))
    cutRecordError(`${path}.name`, "invalid record name");
  if (scene !== "A" && (scene !== "B" || !hasB))
    cutRecordError(`${path}.scene`, "invalid or absent scenario");
  return { id, name, scene };
}

function integer(raw: unknown, max: number, path: string) {
  return routingInteger(raw, 0, max, path);
}

const runFields = [
  "column",
  "status",
  "end",
  "delivered",
  "peak",
  "busy",
  "queued",
  "tpBytes",
  "epBytes",
  "ppBytes",
] as const;

function runLimits(source: TripleSource) {
  const deliveries = source.rows.reduce((sum, row) => sum + row.output, 0);
  const preflight = triplePreflight(source);
  const maxDemand = Math.max(...preflight.cards.map((card) => card.required));
  // Prefix maxima of per-batch demand: an interrupted run's peak must be the
  // largest demand among the cohorts it actually entered.
  const prefixPeaks = new Set<number>();
  let entered = 0;
  const batches = preflight.cards[0].batches.length;
  for (let batch = 0; batch < batches; batch++) {
    entered = Math.max(entered, ...preflight.cards.map((card) => card.batches[batch].demand));
    prefixPeaks.add(entered);
  }
  const remote = (row: TripleSource["rows"][number]) =>
    Number(Math.floor(row.first / 2) !== row.home) +
    Number(Math.floor(row.second / 2) !== row.home);
  // Per delivery position the layer templates emit 96*L TP bytes and
  // 64*L EP bytes when a chosen expert lives in the other group.
  let tpTotal = 0;
  let epTotal = 0;
  for (const row of source.rows) {
    tpTotal += 96 * source.layers * row.output;
    epTotal += 64 * source.layers * row.output * remote(row);
  }
  return { deliveries, preflight, maxDemand, prefixPeaks, tpTotal, epTotal };
}

function readRun(
  raw: unknown,
  source: TripleSource,
  limits: ReturnType<typeof runLimits>,
  column: TripleColumn,
  path: string,
): CutSearchRunRecord {
  const saved = readCutRecordFields(raw, [...runFields], path);
  if (saved.column !== column)
    cutRecordError(`${path}.column`, "incorrect column order or identity");
  const status = saved.status;
  if (status !== "completed" && status !== "blocked" && status !== "interrupted")
    cutRecordError(`${path}.status`, "unknown status");
  const { deliveries, preflight, maxDemand, prefixPeaks, tpTotal, epTotal } = limits;
  const delivered = integer(saved.delivered, deliveries, `${path}.delivered`);
  const peak = integer(saved.peak, maxDemand, `${path}.peak`);
  const busyRaw = readCutRecordArray(saved.busy, 2, 2, `${path}.busy`);
  const end =
    saved.end === null ? null : integer(saved.end, Number.MAX_SAFE_INTEGER, `${path}.end`);
  const busy: [number, number] = [
    integer(busyRaw[0], end ?? 0, `${path}.busy[0]`),
    integer(busyRaw[1], end ?? 0, `${path}.busy[1]`),
  ];
  if (column === "serial" && busy[0] + busy[1] > (end ?? 0))
    cutRecordError(`${path}.busy`, "serial stages cannot overlap");
  const queued = integer(saved.queued, 1e15, `${path}.queued`);
  const tpBytes = integer(saved.tpBytes, tpTotal, `${path}.tpBytes`);
  const epBytes = integer(saved.epBytes, epTotal, `${path}.epBytes`);
  const ppBytes = integer(saved.ppBytes, 32 * deliveries, `${path}.ppBytes`);

  if (!preflight.feasible && status !== "blocked")
    cutRecordError(`${path}.status`, "preflight blockers require blocked status");
  if (preflight.feasible && status === "blocked")
    cutRecordError(`${path}.status`, "no preflight blocker but status is blocked");
  if (status === "blocked") {
    if (end !== null) cutRecordError(`${path}.end`, "blocked run has no terminal clock");
    if (delivered || peak || busy[0] || busy[1] || queued || tpBytes || epBytes || ppBytes)
      cutRecordError(path, "blocked run must have zero deliveries, peak, busy, queue and bytes");
  } else if (status === "completed") {
    if (end === null || end < 1)
      cutRecordError(`${path}.end`, "completed run needs a terminal clock");
    if (source.fault !== null && end > source.fault)
      cutRecordError(`${path}.end`, "completed after the frozen fault step");
    if (delivered !== deliveries)
      cutRecordError(`${path}.delivered`, "completed run must deliver all");
    if (peak !== maxDemand)
      cutRecordError(`${path}.peak`, "completed peak must equal maximum batch demand");
    if (ppBytes !== 32 * deliveries)
      cutRecordError(`${path}.ppBytes`, "completed PP bytes must be 32*D");
    if (tpBytes !== tpTotal)
      cutRecordError(`${path}.tpBytes`, "completed TP bytes disagree with source");
    if (epBytes !== epTotal)
      cutRecordError(`${path}.epBytes`, "completed EP bytes disagree with source");
  } else {
    if (source.fault === null) cutRecordError(`${path}.status`, "interrupted without a fault step");
    if (end !== source.fault)
      cutRecordError(`${path}.end`, "interrupted clock must equal the fault step");
    if (delivered >= deliveries)
      cutRecordError(`${path}.delivered`, "interrupted run cannot deliver all");
    if (ppBytes < 32 * delivered)
      cutRecordError(`${path}.ppBytes`, "PP bytes below committed deliveries");
    if (end === 0) {
      if (delivered || peak || busy[0] || busy[1] || queued || tpBytes || epBytes || ppBytes)
        cutRecordError(path, "step-0 interruption has no allocation, queue or bytes");
    } else if (!prefixPeaks.has(peak)) {
      cutRecordError(`${path}.peak`, "interrupted peak is not an entered-cohort demand maximum");
    }
  }
  // Each delivered token completed every layer in both stages, at one or more steps per layer.
  const stageLayers = [source.cut, source.layers - source.cut];
  for (const stage of [0, 1] as const) {
    if (busy[stage] < delivered * stageLayers[stage])
      cutRecordError(`${path}.busy[${stage}]`, "busy time below minimum work for delivered tokens");
  }
  return { column, status, end, delivered, peak, busy, queued, tpBytes, epBytes, ppBytes };
}

export function readCutRunRecords(raw: unknown, source: TripleSource, path: string) {
  const runs = readCutRecordArray(raw, 3, 3, path);
  const limits = runLimits(source);
  return runs.map((run, index) =>
    readRun(run, source, limits, tripleColumns[index], `${path}[${index}]`),
  );
}

function readRecord(raw: unknown, hasB: boolean): CutSearchRecord {
  const path = "cutSearch.record";
  const saved = readCutRecordFields(
    raw,
    ["id", "name", "scene", "rule", "source", "expected"],
    path,
  );
  const identity = readCutRecordIdentity(saved, hasB, path);
  if (saved.rule !== cutSearchRule) cutRecordError(`${path}.rule`, "unsupported cut search rule");
  const source = readTripleSource(saved.source);
  const cuts = source.layers - 1;
  const expectedRaw = readCutRecordArray(saved.expected, cuts, cuts, `${path}.expected`);
  const expected = expectedRaw.map((entry, index) => {
    const itemPath = `${path}.expected[${index}]`;
    const item = readCutRecordFields(entry, ["cut", "runs"], itemPath);
    const cut = index + 1;
    if (item.cut !== cut) cutRecordError(`${itemPath}.cut`, "cuts must ascend from 1 without gaps");
    return { cut, runs: readCutRunRecords(item.runs, { ...source, cut }, `${itemPath}.runs`) };
  });
  return { ...identity, rule: cutSearchRule, source, expected };
}

export function readCutSearchArchive(raw: unknown, hasB: boolean): CutSearchArchive {
  const saved = readCutRecordFields(raw, ["version", "records"], "cutSearch.archive");
  if (saved.version !== 1)
    cutRecordError("cutSearch.archive.version", "unsupported archive version");
  const records = readCutRecordArray(saved.records, 1, 2, "cutSearch.records").map((record) =>
    readRecord(record, hasB),
  );
  if (new Set(records.map((record) => record.id)).size !== records.length)
    cutRecordError("cutSearch.archive", "duplicate record ID");
  return { version: 1, records };
}

export function snapshotCutRun(run: CutRunSummary): CutSearchRunRecord {
  return {
    column: run.column,
    status: run.status,
    end: run.end,
    delivered: run.delivered,
    peak: run.peak,
    busy: [...run.busy],
    queued: run.queued,
    tpBytes: run.tpBytes,
    epBytes: run.epBytes,
    ppBytes: run.ppBytes,
  };
}

export function createCutSearchRecord(
  id: string,
  name: string,
  scene: Scene,
  result: CutSearchResult,
): CutSearchRecord {
  if (!result.complete) throw new Error("only a complete search can be recorded");
  const record: CutSearchRecord = {
    id,
    name,
    scene,
    rule: cutSearchRule,
    source: result.source,
    expected: result.candidates.map((candidate) => ({
      cut: candidate.cut,
      runs: candidate.runs.map(snapshotCutRun),
    })),
  };
  return readRecord(record, scene === "B");
}

export type CutSearchDifference = {
  path: string;
  stored: unknown;
  recomputed: unknown;
  cut: number;
  column: TripleColumn;
};

export function firstCutRunDifference(
  stored: CutSearchRunRecord,
  recomputed: CutSearchRunRecord,
  path: string,
): Omit<CutSearchDifference, "cut" | "column"> | null {
  for (const field of runFields) {
    if (field === "busy") {
      for (const stage of [0, 1] as const)
        if (stored.busy[stage] !== recomputed.busy[stage])
          return {
            path: `${path}.busy[${stage}]`,
            stored: stored.busy[stage],
            recomputed: recomputed.busy[stage],
          };
    } else if (stored[field] !== recomputed[field]) {
      return {
        path: `${path}.${field}`,
        stored: stored[field],
        recomputed: recomputed[field],
      };
    }
  }
  return null;
}

/**
 * Independent recomputation from the frozen source and rule only. Reports the
 * first difference in cut, fixed column, then stored-field order.
 */
function firstDifference(
  saved: CutSearchRecord,
  result: CutSearchResult,
): CutSearchDifference | null {
  for (const [index, candidate] of result.candidates.entries()) {
    for (const [columnIndex, run] of candidate.runs.entries()) {
      const difference = firstCutRunDifference(
        saved.expected[index].runs[columnIndex],
        run,
        `expected[${index}].runs[${columnIndex}]`,
      );
      if (difference) return { ...difference, cut: candidate.cut, column: run.column };
    }
  }
  return null;
}

export function verifyCutSearchRecord(record: CutSearchRecord): {
  result: CutSearchResult;
  difference: CutSearchDifference | null;
} {
  const saved = readRecord(record, record.scene === "B");
  const result = searchCuts(saved.source);
  return { result, difference: firstDifference(saved, result) };
}

export type CutSearchVerifyOutcome =
  | { outcome: "consistent"; result: CutSearchResult; difference: null }
  | { outcome: "difference"; result: CutSearchResult; difference: CutSearchDifference }
  | { outcome: "cancelled" }
  | { outcome: "failed"; error: string };

/**
 * Cancellable independent recomputation with the four GOAL §10.2 outcomes.
 * Uses only the frozen source and rule; the stored record is never mutated,
 * and a cancellation or failure leaves the original record untouched.
 */
export async function verifyCutSearchRecordAsync(
  record: CutSearchRecord,
  control: CutSearchControl,
  onProgress?: (progress: CutSearchProgress) => void,
): Promise<CutSearchVerifyOutcome> {
  try {
    const saved = readRecord(record, record.scene === "B");
    const result = await searchCutsAsync(saved.source, control, onProgress);
    if (!result) return { outcome: "cancelled" };
    const difference = firstDifference(saved, result);
    return difference
      ? { outcome: "difference", result, difference }
      : { outcome: "consistent", result, difference: null };
  } catch (error) {
    return {
      outcome: "failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export { capacityInterval };
