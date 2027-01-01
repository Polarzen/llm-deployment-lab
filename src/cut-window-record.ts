import type { CutSearchControl } from "./cut-search.ts";
import {
  type CutSearchDifference,
  type CutSearchRunRecord,
  cutRecordError,
  firstCutRunDifference,
  readCutRecordArray,
  readCutRecordFields,
  readCutRecordIdentity,
  readCutRunRecords,
  snapshotCutRun,
} from "./cut-search-record.ts";
import {
  type CutWindowPreference,
  type CutWindowProgress,
  type CutWindowResult,
  cutWindowRule,
  searchCutWindows,
  searchCutWindowsAsync,
} from "./cut-window.ts";
import { GiB } from "./domain.ts";
import { routingInteger } from "./instance-routing-source.ts";
import { readTripleSource } from "./triple-source.ts";
import type { TripleSource } from "./triple-types.ts";

type Scene = "A" | "B";

export type CutWindowRunRecord = CutSearchRunRecord;

export type CutWindowRecord = {
  id: string;
  name: string;
  scene: Scene;
  rule: typeof cutWindowRule;
  source: TripleSource;
  preference: CutWindowPreference;
  expected: { cut: number; window: number; runs: CutWindowRunRecord[] }[];
};

export type CutWindowArchive = { version: 1; records: CutWindowRecord[] };
export type CutWindowDifference = CutSearchDifference & { window: number };
export type CutWindowVerifyOutcome =
  | { outcome: "consistent"; result: CutWindowResult; difference: null }
  | { outcome: "difference"; result: CutWindowResult; difference: CutWindowDifference }
  | { outcome: "cancelled" }
  | { outcome: "failed"; error: string };

function readPreference(raw: unknown, path: string): CutWindowPreference {
  const saved = readCutRecordFields(raw, ["column", "strategy", "peakLimit"], path);
  const { column, strategy } = saved;
  if (column !== "serial" && column !== "pipeline" && column !== "shared")
    cutRecordError(`${path}.column`, "unknown column");
  if (strategy !== "fastest" && strategy !== "min-peak")
    cutRecordError(`${path}.strategy`, "unknown strategy");
  const peakLimit =
    saved.peakLimit === null
      ? null
      : routingInteger(saved.peakLimit, 0, 8 * GiB, `${path}.peakLimit`);
  return { column, strategy, peakLimit };
}

function readRecord(raw: unknown, hasB: boolean): CutWindowRecord {
  const path = "cutWindow.record";
  const saved = readCutRecordFields(
    raw,
    ["id", "name", "scene", "rule", "source", "preference", "expected"],
    path,
  );
  const identity = readCutRecordIdentity(saved, hasB, path);
  if (saved.rule !== cutWindowRule) cutRecordError(`${path}.rule`, "unsupported cut window rule");
  const source = readTripleSource(saved.source);
  const rawSource = saved.source as TripleSource;
  for (const field of ["rows", "capacities", "multipliers"] as const) {
    if (Object.getPrototypeOf(rawSource[field]) !== Array.prototype)
      cutRecordError(`triple.${field}`, "invalid array prototype");
  }
  const preference = readPreference(saved.preference, `${path}.preference`);
  const cuts = source.layers - 1;
  const count = cuts * source.rows.length;
  const expected = readCutRecordArray(saved.expected, count, count, `${path}.expected`).map(
    (entry, index) => {
      const itemPath = `${path}.expected[${index}]`;
      const item = readCutRecordFields(entry, ["cut", "window", "runs"], itemPath);
      const cut = (index % cuts) + 1;
      const window = Math.floor(index / cuts) + 1;
      if (item.cut !== cut) cutRecordError(`${itemPath}.cut`, `expected cut ${cut}`);
      if (item.window !== window) cutRecordError(`${itemPath}.window`, `expected window ${window}`);
      return {
        cut,
        window,
        runs: readCutRunRecords(item.runs, { ...source, cut, window }, `${itemPath}.runs`),
      };
    },
  );
  return { ...identity, rule: cutWindowRule, source, preference, expected };
}

export function readCutWindowArchive(raw: unknown, hasB: boolean): CutWindowArchive {
  const saved = readCutRecordFields(raw, ["version", "records"], "cutWindow.archive");
  if (saved.version !== 1)
    cutRecordError("cutWindow.archive.version", "unsupported archive version");
  const records = readCutRecordArray(saved.records, 1, 2, "cutWindow.records").map((record) =>
    readRecord(record, hasB),
  );
  if (new Set(records.map((record) => record.id)).size !== records.length)
    cutRecordError("cutWindow.archive", "duplicate record ID");
  return { version: 1, records };
}

export function createCutWindowRecord(
  id: string,
  name: string,
  scene: Scene,
  result: CutWindowResult,
  preference: CutWindowPreference,
): CutWindowRecord {
  if (!result.complete || result.rule !== cutWindowRule)
    throw new Error("only a complete cut window search can be recorded");
  return readRecord(
    {
      id,
      name,
      scene,
      rule: cutWindowRule,
      source: result.source,
      preference,
      expected: result.candidates.map(({ cut, window, runs }) => ({
        cut,
        window,
        runs: runs.map(snapshotCutRun),
      })),
    },
    scene === "B",
  );
}

function firstDifference(
  saved: CutWindowRecord,
  result: CutWindowResult,
): CutWindowDifference | null {
  for (const [index, { cut, window, runs }] of result.candidates.entries()) {
    for (const [columnIndex, run] of runs.entries()) {
      const difference = firstCutRunDifference(
        saved.expected[index].runs[columnIndex],
        run,
        `expected[${index}].runs[${columnIndex}]`,
      );
      if (difference) return { ...difference, cut, window, column: run.column };
    }
  }
  return null;
}

export function verifyCutWindowRecord(record: CutWindowRecord): {
  result: CutWindowResult;
  difference: CutWindowDifference | null;
} {
  const saved = readRecord(record, true);
  const result = searchCutWindows(saved.source);
  return { result, difference: firstDifference(saved, result) };
}

export async function verifyCutWindowRecordAsync(
  record: CutWindowRecord,
  control: CutSearchControl,
  onProgress?: (progress: CutWindowProgress) => void,
): Promise<CutWindowVerifyOutcome> {
  try {
    if (control.cancelled) return { outcome: "cancelled" };
    const saved = readRecord(record, true);
    const result = await searchCutWindowsAsync(saved.source, control, onProgress);
    if (!result || control.cancelled) return { outcome: "cancelled" };
    const difference = firstDifference(saved, result);
    return difference
      ? { outcome: "difference", result, difference }
      : { outcome: "consistent", result, difference: null };
  } catch (error) {
    return { outcome: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}
