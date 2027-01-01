import {
  assertCapacityAgreement,
  type CapacityInterval,
  type CutCandidate,
  type CutRunSummary,
  type CutSearchControl,
  capacityInterval,
  freezeSource,
  searchCandidate,
  summarizeRun,
} from "./cut-search.ts";
import { GiB } from "./domain.ts";
import { routingInteger } from "./instance-routing-source.ts";
import { runTripleColumn } from "./triple-scheduling.ts";
import { readTripleSource } from "./triple-source.ts";
import {
  type TripleColumn,
  type TripleComparison,
  type TripleSource,
  tripleColumns,
} from "./triple-types.ts";

export const cutWindowRule = "cut-window-v1" as const;

export type Coordinate = { cut: number; window: number };
export type CutWindowPreference = {
  column: TripleColumn;
  strategy: "fastest" | "min-peak";
  peakLimit: number | null;
};
export type CutWindowProgress = Coordinate & { done: number; total: number };
export type CutWindowResult = {
  rule: typeof cutWindowRule;
  complete: true;
  source: TripleSource;
  baseline: Coordinate;
  candidates: (CutCandidate & { window: number })[];
  capacities: CapacityInterval[];
};

function prepareSearch(raw: TripleSource) {
  const source = freezeSource(readTripleSource(raw));
  for (const field of ["rows", "capacities", "multipliers"] as const) {
    if (Object.getPrototypeOf(raw[field]) !== Array.prototype)
      throw new Error(`triple.${field}: invalid array prototype`);
  }
  const capacities = source.rows.map((_, index) =>
    capacityInterval({ ...source, window: index + 1 }),
  );
  return {
    source,
    baseline: { cut: source.cut, window: Math.min(source.window, source.rows.length) },
    expected: source.rows.reduce((total, row) => total + row.output, 0),
    cuts: source.layers - 1,
    total: (source.layers - 1) * source.rows.length,
    capacities,
  };
}

type PreparedSearch = ReturnType<typeof prepareSearch>;

function coordinateAt(index: number, cuts: number): Coordinate {
  return { cut: (index % cuts) + 1, window: Math.floor(index / cuts) + 1 };
}

function candidateAt(search: PreparedSearch, { cut, window }: Coordinate) {
  try {
    const candidate = searchCandidate({ ...search.source, window }, cut, search.expected);
    assertCapacityAgreement(candidate, search.capacities[window - 1]);
    const demand = Math.max(...candidate.preflight.cards.map((card) => card.required));
    for (const run of candidate.runs) {
      if (run.status !== "completed") continue;
      if (run.end === null || run.end !== run.lastDelivery)
        throw new Error(`cut ${cut} ${run.column}: completion does not match last delivery`);
      if (run.peak !== demand)
        throw new Error(`cut ${cut} ${run.column}: peak ${run.peak} != preflight demand ${demand}`);
    }
    return { ...candidate, window };
  } catch (error) {
    throw new Error(`window ${window}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

function finishSearch(
  { source, baseline, capacities }: PreparedSearch,
  candidates: CutWindowResult["candidates"],
): CutWindowResult {
  return { rule: cutWindowRule, complete: true, source, baseline, candidates, capacities };
}

export function searchCutWindows(raw: TripleSource): CutWindowResult {
  const search = prepareSearch(raw);
  const candidates = Array.from({ length: search.total }, (_, index) =>
    candidateAt(search, coordinateAt(index, search.cuts)),
  );
  return finishSearch(search, candidates);
}

export async function searchCutWindowsAsync(
  raw: TripleSource,
  control: CutSearchControl,
  onProgress?: (progress: CutWindowProgress) => void,
): Promise<CutWindowResult | null> {
  const search = prepareSearch(raw);
  const { cuts, total } = search;
  const candidates: CutWindowResult["candidates"] = [];
  for (let done = 0; done <= total; done++) {
    if (control.cancelled) return null;
    const coordinate = coordinateAt(Math.min(done, total - 1), cuts);
    onProgress?.({ ...coordinate, done, total });
    // Process input before starting each coordinate and before publishing the result.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (control.cancelled) return null;
    if (done < total) candidates.push(candidateAt(search, coordinate));
  }
  return finishSearch(search, candidates);
}

function findCandidate(result: CutWindowResult, { cut, window }: Coordinate) {
  const candidate = result.candidates[(window - 1) * (result.source.layers - 1) + cut - 1];
  if (!candidate || candidate.cut !== cut || candidate.window !== window)
    throw new Error(`cut ${cut}, window ${window}: not part of this search`);
  return candidate;
}

export function detailForWindow(result: CutWindowResult, coordinate: Coordinate): TripleComparison {
  const { cut, window, runs: stored } = findCandidate(result, coordinate);
  const source = readTripleSource({ ...result.source, cut, window });
  const expected = source.rows.reduce((total, row) => total + row.output, 0);
  const runs = tripleColumns.map((column, index) => {
    try {
      const run = runTripleColumn(source, column);
      const summary = summarizeRun(cut, run, expected);
      for (const field of Object.keys(summary) as (keyof CutRunSummary)[]) {
        const actual = summary[field];
        const original = stored[index][field];
        const equal = Array.isArray(actual)
          ? Array.isArray(original) &&
            actual.length === original.length &&
            actual.every((value, i) => value === original[i])
          : actual === original;
        if (!equal) throw new Error(`recomputed ${field} ${actual} != search ${original}`);
      }
      return run;
    } catch (error) {
      throw new Error(
        `cut ${cut}, window ${window} ${column}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  });
  return { source, runs };
}

function completedTime(run: CutRunSummary): number | null {
  if (run.status !== "completed") return null;
  if (run.end === null || run.delivered !== run.expectedDeliveries)
    throw new Error(`cut ${run.cut} ${run.column}: completed summary is not rankable`);
  return run.end;
}

type Objective = { coordinate: Coordinate; time: number; peak: number };

function dominates(a: Objective, b: Objective): boolean {
  return a.time <= b.time && a.peak <= b.peak && (a.time < b.time || a.peak < b.peak);
}

function byPeak(a: Objective, b: Objective): number {
  return a.peak - b.peak || a.time - b.time;
}

export function decideCutWindow(result: CutWindowResult, preference: CutWindowPreference) {
  const { column, strategy, peakLimit } = preference;
  const columnIndex = tripleColumns.indexOf(column);
  if (columnIndex < 0) throw new Error("preference.column: invalid column");
  if (strategy !== "fastest" && strategy !== "min-peak")
    throw new Error("preference.strategy: invalid strategy");
  if (peakLimit !== null) routingInteger(peakLimit, 0, 8 * GiB, "preference.peakLimit");

  const runs = result.candidates.map((candidate) => candidate.runs[columnIndex]);
  const objectives = runs.map((run, index): Objective | null => {
    const time = completedTime(run);
    const { cut, window } = result.candidates[index];
    return time === null ? null : { coordinate: { cut, window }, time, peak: run.peak };
  });
  const completed = objectives.filter((objective) => objective !== null);
  const frontier = completed
    .filter((objective) => !completed.some((other) => dominates(other, objective)))
    .sort(
      (a, b) =>
        byPeak(a, b) ||
        a.coordinate.window - b.coordinate.window ||
        a.coordinate.cut - b.coordinate.cut,
    );
  const ranks = objectives.map((objective) =>
    objective === null
      ? { time: null, peak: null, witness: null }
      : {
          time: 1 + completed.filter((other) => other.time < objective.time).length,
          peak: 1 + completed.filter((other) => other.peak < objective.peak).length,
          witness: frontier.find((other) => dominates(other, objective))?.coordinate ?? null,
        },
  );
  const coordinatesAtRankOne = (field: "time" | "peak") =>
    objectives.flatMap((objective, index) =>
      objective && ranks[index][field] === 1 ? [objective.coordinate] : [],
    );

  const compare =
    strategy === "fastest"
      ? (a: Objective, b: Objective) => a.time - b.time || a.peak - b.peak
      : byPeak;
  const eligible = completed.filter(({ peak }) => peakLimit === null || peak <= peakLimit);
  const best = eligible.reduce<Objective | null>(
    (best, objective) => (best === null || compare(objective, best) < 0 ? objective : best),
    null,
  );
  const optimal = best
    ? eligible
        .filter((objective) => compare(objective, best) === 0)
        .map(({ coordinate }) => coordinate)
    : [];
  const recommended =
    optimal.find(
      ({ cut, window }) => cut === result.baseline.cut && window === result.baseline.window,
    ) ??
    optimal[0] ??
    null;

  return {
    completed: completed.length,
    blocked: runs.filter((run) => run.status === "blocked").length,
    interrupted: runs.filter((run) => run.status === "interrupted").length,
    fastest: coordinatesAtRankOne("time"),
    lowest: coordinatesAtRankOne("peak"),
    frontier: frontier.map(({ coordinate }) => coordinate),
    optimal,
    recommended,
    minimumPeak: frontier[0]?.peak ?? null,
    ranks,
  };
}

export function cutWindowDelta(
  result: CutWindowResult,
  { cut, window }: Coordinate,
  column: TripleColumn,
) {
  const base = result.baseline;
  const columnIndex = tripleColumns.indexOf(column);
  if (columnIndex < 0) throw new Error("column: invalid column");
  const corners = [
    base,
    { cut, window: base.window },
    { cut: base.cut, window },
    { cut, window },
  ].map((corner) => ({
    ...findCandidate(result, corner).runs[columnIndex],
    window: corner.window,
  }));
  const [t00, t10, t01, t11] = corners.map(completedTime);
  const cutSaved = t00 === null || t10 === null ? null : t00 - t10;
  const windowSaved = t00 === null || t01 === null ? null : t00 - t01;
  const jointSaved = t00 === null || t11 === null ? null : t00 - t11;
  return {
    corners,
    cutSaved,
    windowSaved,
    jointSaved,
    interaction:
      cutSaved === null || windowSaved === null || jointSaved === null
        ? null
        : jointSaved - cutSaved - windowSaved,
    peakSaved: jointSaved === null ? null : corners[0].peak - corners[3].peak,
    ratio: t00 === null || t11 === null ? null : t00 / t11,
  };
}
