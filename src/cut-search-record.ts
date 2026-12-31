import { clusterArray, clusterFields } from "./cluster-source.ts";
import {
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

function fail(path: string, reason: string): never {
  throw new Error(`cutSearch.${path}: ${reason}`);
}
function fields(raw: unknown, keys: string[], path: string) {
  const value = clusterFields(raw, keys, `cutSearch.${path}`);
  const prototype = Object.getPrototypeOf(value);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Reflect.ownKeys(value).length !== keys.length ||
    keys.some((key) => {
      const property = Object.getOwnPropertyDescriptor(value, key);
      return !property?.enumerable || !Object.hasOwn(property, "value");
    })
  )
    fail(path, "invalid fields");
  return value;
}
function array(raw: unknown, min: number, max: number, path: string) {
  const value = clusterArray(raw, min, max, `cutSearch.${path}`);
  if (Reflect.ownKeys(value).length !== value.length + 1) fail(path, "expected a dense array");
  for (let index = 0; index < value.length; index++)
    if (!Object.hasOwn(value, index)) fail(`${path}[${index}]`, "expected own entry");
  return value;
}
function integer(raw: unknown, max: number, path: string, min = 0) {
  return routingInteger(raw, min, max, `cutSearch.${path}`);
}

function readRun(
  raw: unknown,
  source: TripleSource,
  cut: number,
  column: TripleColumn,
  path: string,
): CutSearchRunRecord {
  const saved = fields(
    raw,
    [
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
    ],
    path,
  );
  if (saved.column !== column) fail(`${path}.column`, "incorrect column order or identity");
  const status = saved.status;
  if (status !== "completed" && status !== "blocked" && status !== "interrupted")
    fail(`${path}.status`, "unknown status");
  const deliveries = source.rows.reduce((sum, row) => sum + row.output, 0);
  const candidate = { ...source, cut };
  const preflight = triplePreflight(candidate);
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
  const delivered = integer(saved.delivered, deliveries, `${path}.delivered`);
  const peak = integer(saved.peak, maxDemand, `${path}.peak`);
  const busyRaw = array(saved.busy, 2, 2, `${path}.busy`);
  const end =
    saved.end === null ? null : integer(saved.end, Number.MAX_SAFE_INTEGER, `${path}.end`);
  const busy: [number, number] = [
    integer(busyRaw[0], end ?? 0, `${path}.busy[0]`),
    integer(busyRaw[1], end ?? 0, `${path}.busy[1]`),
  ];
  if (column === "serial" && busy[0] + busy[1] > (end ?? 0))
    fail(`${path}.busy`, "serial stages cannot overlap");
  const queued = integer(saved.queued, 1e15, `${path}.queued`);
  const tpBytes = integer(saved.tpBytes, tpTotal, `${path}.tpBytes`);
  const epBytes = integer(saved.epBytes, epTotal, `${path}.epBytes`);
  const ppBytes = integer(saved.ppBytes, 32 * deliveries, `${path}.ppBytes`);

  if (!preflight.feasible && status !== "blocked")
    fail(`${path}.status`, "preflight blockers require blocked status");
  if (preflight.feasible && status === "blocked")
    fail(`${path}.status`, "no preflight blocker but status is blocked");
  if (status === "blocked") {
    if (end !== null) fail(`${path}.end`, "blocked run has no terminal clock");
    if (delivered || peak || busy[0] || busy[1] || queued || tpBytes || epBytes || ppBytes)
      fail(path, "blocked run must have zero deliveries, peak, busy, queue and bytes");
  } else if (status === "completed") {
    if (end === null || end < 1) fail(`${path}.end`, "completed run needs a terminal clock");
    if (source.fault !== null && end > source.fault)
      fail(`${path}.end`, "completed after the frozen fault step");
    if (delivered !== deliveries) fail(`${path}.delivered`, "completed run must deliver all");
    if (peak !== maxDemand) fail(`${path}.peak`, "completed peak must equal maximum batch demand");
    if (ppBytes !== 32 * deliveries) fail(`${path}.ppBytes`, "completed PP bytes must be 32*D");
    if (tpBytes !== tpTotal) fail(`${path}.tpBytes`, "completed TP bytes disagree with source");
    if (epBytes !== epTotal) fail(`${path}.epBytes`, "completed EP bytes disagree with source");
  } else {
    if (source.fault === null) fail(`${path}.status`, "interrupted without a fault step");
    if (end !== source.fault) fail(`${path}.end`, "interrupted clock must equal the fault step");
    if (delivered >= deliveries) fail(`${path}.delivered`, "interrupted run cannot deliver all");
    if (ppBytes < 32 * delivered) fail(`${path}.ppBytes`, "PP bytes below committed deliveries");
    if (end === 0) {
      if (delivered || peak || busy[0] || busy[1] || queued || tpBytes || epBytes || ppBytes)
        fail(path, "step-0 interruption has no allocation, queue or bytes");
    } else if (!prefixPeaks.has(peak)) {
      fail(`${path}.peak`, "interrupted peak is not an entered-cohort demand maximum");
    }
  }
  return { column, status, end, delivered, peak, busy, queued, tpBytes, epBytes, ppBytes };
}

function readRecord(raw: unknown, hasB: boolean): CutSearchRecord {
  const saved = fields(raw, ["id", "name", "scene", "rule", "source", "expected"], "record");
  const { id } = saved;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
    fail("record.id", "invalid record ID");
  const name = typeof saved.name === "string" ? saved.name.trim() : "";
  if (!name || name.length > 64 || !name.isWellFormed() || /\p{Cc}|\p{Cf}/u.test(name))
    fail("record.name", "invalid record name");
  if (saved.scene !== "A" && (saved.scene !== "B" || !hasB))
    fail("record.scene", "invalid or absent scenario");
  if (saved.rule !== cutSearchRule) fail("record.rule", "unsupported cut search rule");
  const source = readTripleSource(saved.source);
  const cuts = source.layers - 1;
  const expectedRaw = array(saved.expected, cuts, cuts, "record.expected");
  const expected = Array.from(expectedRaw, (entry, index) => {
    const path = `record.expected[${index}]`;
    const item = fields(entry, ["cut", "runs"], path);
    if (item.cut !== index + 1) fail(`${path}.cut`, "cuts must ascend from 1 without gaps");
    const runsRaw = array(item.runs, 3, 3, `${path}.runs`);
    return {
      cut: index + 1,
      runs: Array.from(runsRaw, (run, columnIndex) =>
        readRun(run, source, index + 1, tripleColumns[columnIndex], `${path}.runs[${columnIndex}]`),
      ),
    };
  });
  return { id, name, scene: saved.scene as Scene, rule: cutSearchRule, source, expected };
}

export function readCutSearchArchive(raw: unknown, hasB: boolean): CutSearchArchive {
  const saved = fields(raw, ["version", "records"], "archive");
  if (saved.version !== 1) fail("archive.version", "unsupported archive version");
  const records = Array.from(array(saved.records, 1, 2, "records"), (record) =>
    readRecord(record, hasB),
  );
  if (new Set(records.map((record) => record.id)).size !== records.length)
    fail("archive", "duplicate record ID");
  return { version: 1, records };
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
      runs: candidate.runs.map((run) => ({
        column: run.column,
        status: run.status,
        end: run.end,
        delivered: run.delivered,
        peak: run.peak,
        busy: [...run.busy] as [number, number],
        queued: run.queued,
        tpBytes: run.tpBytes,
        epBytes: run.epBytes,
        ppBytes: run.ppBytes,
      })),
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

/**
 * Independent recomputation from the frozen source and rule only. Reports the
 * first difference in cut, fixed column, then stored-field order.
 */
function firstDifference(
  saved: CutSearchRecord,
  result: CutSearchResult,
): CutSearchDifference | null {
  const fields = [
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
  for (const [index, candidate] of result.candidates.entries()) {
    for (const [columnIndex, run] of candidate.runs.entries()) {
      const stored = saved.expected[index].runs[columnIndex];
      const recomputed: CutSearchRunRecord = {
        column: run.column,
        status: run.status,
        end: run.end,
        delivered: run.delivered,
        peak: run.peak,
        busy: run.busy,
        queued: run.queued,
        tpBytes: run.tpBytes,
        epBytes: run.epBytes,
        ppBytes: run.ppBytes,
      };
      for (const field of fields) {
        if (field === "busy") {
          for (const stage of [0, 1] as const)
            if (stored.busy[stage] !== recomputed.busy[stage])
              return {
                path: `expected[${index}].runs[${columnIndex}].busy[${stage}]`,
                stored: stored.busy[stage],
                recomputed: recomputed.busy[stage],
                cut: candidate.cut,
                column: run.column,
              };
        } else if (stored[field] !== recomputed[field]) {
          return {
            path: `expected[${index}].runs[${columnIndex}].${field}`,
            stored: stored[field],
            recomputed: recomputed[field],
            cut: candidate.cut,
            column: run.column,
          };
        }
      }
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
