import { frameworkKv } from "./inference-frameworks.ts";
import { bindKvCoverage, type KvObservation } from "./kv-coverage.ts";
import {
  comparePrefill,
  comparePrefixReuse,
  type PrefillRun,
  prefillAt,
} from "./prefill-scheduling.ts";
import {
  cardBills,
  compareScheduling,
  maxScheduleStep,
  memoryStats,
  type RequestRow,
  type Schedule,
  type SchedulingSource,
  scheduleAt,
  schedulingInteger,
  validateSchedulingRows,
} from "./request-scheduling.ts";

export type SchedulingInput =
  | { view: "batch"; rows: RequestRow[]; prefix: number }
  | { view: "prefill" | "reuse"; rows: RequestRow[]; prefix: number; budget: number };

export type SchedulingCheckpoint = {
  deviceId?: string;
  side: "left" | "right";
  requestId: string;
  step: number;
  phase?: KvObservation;
};

export function readSchedulingInput(value: unknown, source: SchedulingSource): SchedulingInput {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("input: expected an object");
  const raw = value as Record<string, unknown>;
  const { view, prefix, budget } = raw;
  if (view !== "batch" && view !== "prefill" && view !== "reuse")
    throw new Error("input.view: invalid");
  const fields =
    view === "batch" ? ["view", "rows", "prefix"] : ["view", "rows", "prefix", "budget"];
  if (Object.keys(raw).length !== fields.length || fields.some((key) => !Object.hasOwn(raw, key)))
    throw new Error("input: invalid fields");
  if (!Array.isArray(raw.rows) || raw.rows.length < 1 || raw.rows.length > 32)
    throw new Error("input.rows: expected 1–32 requests");
  if (typeof prefix !== "number") throw new Error("input.prefix: expected an integer");
  const rows = raw.rows.map((item, index): RequestRow => {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      Object.keys(item).length !== 4 ||
      !["id", "arrivalStep", "inputTokens", "outputTokens"].every((k) => Object.hasOwn(item, k)) ||
      typeof item.id !== "string" ||
      typeof item.arrivalStep !== "number" ||
      typeof item.inputTokens !== "number" ||
      typeof item.outputTokens !== "number"
    )
      throw new Error(`input.rows[${index}]: invalid request fields`);
    const { id, arrivalStep, inputTokens, outputTokens } = item;
    return { id, arrivalStep, inputTokens, outputTokens };
  });
  validateSchedulingRows(source, rows, prefix);
  if (view === "batch") return { view, rows, prefix };
  if (typeof budget !== "number") throw new Error("input.budget: expected an integer");
  schedulingInteger(budget, 1, 32768, "每步预算 T");
  return { view, rows, prefix, budget };
}

function shardEvidence(
  source: SchedulingSource,
  run: Schedule | PrefillRun,
  point: SchedulingCheckpoint | null,
  coverage?: { reserved: number; written: number; touched: number },
) {
  const pools = source.cards;
  if (!pools) return null;
  const { blocked, cards, intervals } = memoryStats(source, run);
  const peak = run.summary.peak;
  const peakCards = peak ? cardBills(source, peak.bill) : undefined;
  const frame = point
    ? "budget" in run
      ? prefillAt(run, point.step)
      : scheduleAt(run, point.step)
    : null;
  const row = run.requests.find((r) => r.id === point?.requestId);
  const trial =
    point && row?.kind === "rejected" && row.arrivalStep <= point.step
      ? row.attempt
      : frame?.waiting.find((w) => w.id === point?.requestId)?.attempt;
  return {
    blocked,
    first: intervals[0] ?? null,
    cards: cards.map((c, i) => {
      const s = pools[i];
      return {
        ...c,
        perSlot: s.perSlot,
        budget: s.availableBytes,
        maxSlots: s.maxSlots,
        peak: peak ? { step: peak.step, ...peakCards?.[i] } : null,
      };
    }),
    rejected: run.requests.flatMap((r) =>
      r.kind === "rejected" ? [{ id: r.id, trial: cardBills(source, r.attempt) }] : [],
    ),
    observation: frame
      ? {
          actual: cardBills(
            source,
            { weights: frame.bill.weights, slots: coverage?.reserved ?? frame.bill.slots },
            coverage,
          ),
          trial: trial ? cardBills(source, trial) : null,
        }
      : null,
  };
}
function batchEvidence(run: Schedule) {
  const { averageWait: _, ...summary } = run.summary;
  return {
    summary,
    requests: run.requests.map(
      ({ id, arrivalStep: _, inputTokens: __, outputTokens: ___, ...outcome }) => ({
        id,
        ...outcome,
      }),
    ),
  };
}
function prefillEvidence(run: PrefillRun) {
  const { averageFirst: _, ...summary } = run.summary;
  const reuse = run.reuse;
  return {
    summary,
    requests: run.requests.map(
      ({ id, arrivalStep: _, inputTokens: __, outputTokens: ___, ...outcome }) => ({
        id,
        ...outcome,
      }),
    ),
    reuse: reuse
      ? {
          eligible: reuse.eligible,
          granularity: reuse.granularity,
          publication: reuse.publication,
          lookups: run.requests.flatMap(({ id }) =>
            reuse.lookups[id] ? [{ id, ...reuse.lookups[id] }] : [],
          ),
          planned: reuse.planned,
          hits: reuse.hits,
          hitRequests: reuse.hitRequests,
          idleSteps: reuse.idleSteps,
          idleBytes: reuse.idleBytes,
          clearedAt:
            run.boundaries.find((boundary) =>
              boundary.events.some((event) => event.kind === "clear-prefix"),
            )?.step ?? null,
          finalReserved: prefillAt(run, run.end).bill.cache,
        }
      : null,
  };
}

export function runSchedulingExperiment(
  source: SchedulingSource,
  input: SchedulingInput,
  point: SchedulingCheckpoint | null,
) {
  if (point) {
    if (
      (point.side !== "left" && point.side !== "right") ||
      !input.rows.some(({ id }) => id === point.requestId) ||
      (input.view === "batch"
        ? point.phase !== undefined
        : !["start", "write", "release"].some((phase) => phase === point.phase))
    )
      throw new Error("checkpoint: invalid side, request or phase");
    schedulingInteger(
      point.step,
      0,
      input.view === "batch" ? maxScheduleStep : 282560,
      "checkpoint.step",
    );
  }
  const kv = frameworkKv(source.engine, { context: 1, parallel: 1 }, source.model);
  const origin = {
    engine: source.engine,
    rule: source.rule,
    model: source.model.id,
    context: source.context,
    parallel: source.parallel,
    prefix: source.prefix,
    scope: source.scope,
    weights: source.weights,
    bytesPerSlot: kv.bytesPerTokenPerSequence,
    granularity: kv.slots,
    budget: source.budget,
  };
  if (input.view === "batch") {
    const run = compareScheduling(source, input.rows, input.prefix);
    let checkpoint = null;
    if (point) {
      const side = point.side === "left" ? run.fixed : run.continuous;
      if (point.step > side.end) throw new Error("checkpoint.step: no corresponding boundary");
      const frame = scheduleAt(side, point.step);
      checkpoint = {
        bill: frame.bill,
        active: frame.active.find(({ id }) => id === point.requestId) ?? null,
        waiting: frame.waiting.find(({ id }) => id === point.requestId) ?? null,
      };
    }
    return {
      run,
      evidence: {
        origin,
        ...(source.cards
          ? {
              shards: {
                left: shardEvidence(source, run.fixed, point?.side === "left" ? point : null),
                right: shardEvidence(
                  source,
                  run.continuous,
                  point?.side === "right" ? point : null,
                ),
              },
            }
          : {}),
        left: batchEvidence(run.fixed),
        right: batchEvidence(run.continuous),
        checkpoint,
      },
    };
  }
  const run =
    input.view === "prefill"
      ? comparePrefill(source, input.rows, input.budget, input.prefix)
      : comparePrefixReuse(source, input.rows, input.budget, input.prefix);
  let checkpoint = null;
  if (point) {
    const runSide = point.side === "left" ? run.whole : run.chunked;
    const coverage = bindKvCoverage(run);
    const side = point.side === "left" ? coverage.whole : coverage.chunked;
    if (!side || !runSide || point.step > runSide.end || !point.phase)
      throw new Error("checkpoint.step: no corresponding boundary");
    const frame = side.at(point.step);
    const selected = frame[point.phase];
    if (!selected) throw new Error("checkpoint.phase: no corresponding observation");
    const { rows, ...counts } = selected;
    checkpoint = {
      bill: prefillAt(runSide, point.step).bill,
      observation: counts,
      request: rows.find(({ id }) => id === point.requestId) ?? null,
      written: (frame.write?.written ?? frame.start.written) - frame.start.written,
      released:
        (frame.write?.reserved ?? frame.start.reserved) -
        (frame.release?.reserved ?? frame.start.reserved),
      cleared: frame.cleared,
      releasedWeights: frame.releasedWeights,
    };
  }
  return {
    run,
    evidence: {
      origin,
      ...(source.cards
        ? {
            shards: {
              left: run.whole
                ? shardEvidence(
                    source,
                    run.whole,
                    point?.side === "left" ? point : null,
                    checkpoint?.observation,
                  )
                : null,
              right: shardEvidence(
                source,
                run.chunked,
                point?.side === "right" ? point : null,
                checkpoint?.observation,
              ),
            },
          }
        : {}),
      left: run.whole ? prefillEvidence(run.whole) : { unavailable: run.wholeUnavailable },
      right: prefillEvidence(run.chunked),
      checkpoint,
    },
  };
}

export type EvidenceDifference = { path: string; file: unknown; actual: unknown };

/** Walk the canonical actual projection, independent of file-object key order. */
export function firstSchedulingDifference(
  file: unknown,
  actual: unknown,
  path = "expected",
): EvidenceDifference | null {
  if (Object.is(file, actual)) return null;
  const here = { path, file, actual };
  if (Array.isArray(file) && Array.isArray(actual)) {
    if (file.length !== actual.length)
      return { path: `${path}.length`, file: file.length, actual: actual.length };
    for (let index = 0; index < actual.length; index++) {
      const diff = firstSchedulingDifference(file[index], actual[index], `${path}[${index}]`);
      if (diff) return diff;
    }
    return null;
  }
  if (
    file &&
    actual &&
    typeof file === "object" &&
    typeof actual === "object" &&
    !Array.isArray(file) &&
    !Array.isArray(actual)
  ) {
    const saved = file as Record<string, unknown>;
    const rebuilt = actual as Record<string, unknown>;
    for (const key of Object.keys(rebuilt)) {
      const diff = firstSchedulingDifference(
        saved[key],
        rebuilt[key],
        `${path}${typeof rebuilt.deviceId === "string" ? `[${rebuilt.deviceId}]` : ""}.${key}`,
      );
      if (diff) return diff;
    }
    const extra = Object.keys(saved)
      .filter((key) => !Object.hasOwn(rebuilt, key))
      .sort()[0];
    return extra ? { path: `${path}.${extra}`, file: saved[extra], actual: undefined } : null;
  }
  return here;
}
