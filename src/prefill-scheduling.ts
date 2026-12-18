import { frameworkKv } from "./inference-frameworks.ts";
import {
  type RequestRow,
  type ScheduleBill,
  type SchedulingSource,
  schedulingCalculator,
  schedulingInteger,
  schedulingOrigin,
  validateSchedulingRows,
} from "./request-scheduling.ts";

export const prefillRule = "prefill-budget-v1";
export const prefillReference: readonly RequestRow[] = Object.freeze([
  Object.freeze({ id: "A", arrivalStep: 0, inputTokens: 4, outputTokens: 5 }),
  Object.freeze({ id: "B", arrivalStep: 1, inputTokens: 4, outputTokens: 2 }),
  Object.freeze({ id: "C", arrivalStep: 1, inputTokens: 1, outputTokens: 1 }),
]);
export const prefixReuseRule = "prefix-reuse-v1";
export const prefixReuseReference: readonly RequestRow[] = Object.freeze([
  Object.freeze({ id: "A", arrivalStep: 0, inputTokens: 6, outputTokens: 2 }),
  Object.freeze({ id: "B", arrivalStep: 5, inputTokens: 6, outputTokens: 2 }),
  Object.freeze({ id: "C", arrivalStep: 5, inputTokens: 6, outputTokens: 2 }),
]);
type ReusePolicy = { eligible: number; granularity: number };
export type PrefixLookup = {
  step: number;
  hit: number;
  work: number;
  reason: "hit" | "cold" | "no-full-page" | "last-input";
  source: { id: string; step: number } | null;
};
type Strategy = "whole" | "chunked";
type Progress = {
  id: string;
  input: number;
  output: number;
  start: number;
  first?: number;
  hit?: number;
};
type Allocation = { id: string; input: number; decode: number };
type Wait = {
  id: string;
  reason: "parallel" | "memory" | "budget" | "whole" | "fifo";
  ahead?: string;
  missingTokens?: number;
  neededTokens?: number;
  remainingTokens?: number;
  before?: ScheduleBill;
  attempt?: ScheduleBill;
};
type Event =
  | { kind: "publish"; id: string; slots: number }
  | { kind: "lookup"; id: string; lookup: PrefixLookup }
  | { kind: "clear-prefix"; before: ScheduleBill; after: ScheduleBill }
  | { kind: "arrival" | "first"; id: string }
  | { kind: "reject" | "admit"; id: string; bill: ScheduleBill }
  | {
      kind: "complete" | "release-weights";
      ids: string[];
      before: ScheduleBill;
      after: ScheduleBill;
    };
type Outcome = RequestRow &
  (
    | {
        kind: "completed";
        start: number;
        first: number;
        end: number;
        queue: number;
        prefill: number;
        firstWait: number;
      }
    | { kind: "rejected"; attempt: ScheduleBill }
  );
type Boundary = {
  step: number;
  events: Event[];
  active: Progress[];
  allocations: Allocation[];
  waiting: Wait[];
  unused: number | null;
  bill: ScheduleBill;
  completed: number;
  rejected: number;
  retained?: number;
};
type Bills = ReturnType<typeof schedulingCalculator>;
const difference = (a: number | null, b: number | null) =>
  a === null || b === null ? null : b - a;

function simulate(
  strategy: Strategy,
  rows: readonly RequestRow[],
  budget: number,
  parallel: number,
  bills: Bills,
  singles: ReadonlyMap<string, ScheduleBill>,
  reuse?: ReusePolicy,
) {
  const sorted = [...rows].sort((a, b) => a.arrivalStep - b.arrivalStep);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const rowFor = (id: string) => {
    const row = byId.get(id);
    if (!row) throw new Error("Unknown request identity");
    return row;
  };
  const isFeasible = (row: RequestRow) => (singles.get(row.id)?.remaining ?? -1) >= 0;
  const resident = sorted.some(isFeasible);
  const limit =
    Math.max(...sorted.map((row) => row.arrivalStep)) +
    sorted.filter(isFeasible).reduce((sum, row) => sum + row.inputTokens + row.outputTokens - 1, 0);
  if (!Number.isSafeInteger(limit)) throw new Error("Unsafe experiment duration");

  const queue: RequestRow[] = [];
  const outcomes = new Map<string, Outcome>();
  let active: Progress[] = [];
  let retained = 0;
  let publication: { id: string; step: number } | null = null;
  let idleSteps = 0;
  let idleBytes = 0;
  const lookups = new Map<string, PrefixLookup>();
  const actual = () =>
    bills(
      active.map((item) => item.id),
      resident,
      retained,
    );
  const boundaries: Boundary[] = [];
  let peak: { step: number; bill: ScheduleBill } | null = null;
  let step = 0,
    next = 0,
    input = 0,
    decode = 0,
    unusedTotal = 0,
    completed = 0,
    rejected = 0;
  for (;;) {
    const events: Event[] = [];
    const previous = boundaries.at(-1);
    if (previous) {
      const elapsed = step - previous.step;
      const allocations = new Map(previous.allocations.map((value) => [value.id, value]));
      for (const progress of active) {
        const allocation = allocations.get(progress.id);
        if (!allocation) throw new Error("Resident request without work");
        progress.input += allocation.input * elapsed;
        progress.output += allocation.decode * elapsed;
        if (
          progress.first === undefined &&
          progress.input + (progress.hit ?? 0) === rowFor(progress.id).inputTokens
        ) {
          progress.first = step;
          progress.output = 1;
          events.push({ kind: "first", id: progress.id });
          if (reuse?.eligible && publication === null) {
            publication = { id: progress.id, step };
            retained = reuse.eligible;
            events.push({ kind: "publish", id: progress.id, slots: retained });
          }
        }
      }
      const finished = active.filter((item) => item.output === rowFor(item.id).outputTokens);
      if (finished.length) {
        const before = actual();
        active = active.filter((item) => item.output !== rowFor(item.id).outputTokens);
        const ids = finished.map((item) => item.id);
        events.push({ kind: "complete", ids, before, after: actual() });
        for (const item of finished) {
          const row = rowFor(item.id);
          if (item.first === undefined) throw new Error("Completion without first output");
          outcomes.set(item.id, {
            ...row,
            kind: "completed",
            start: item.start,
            first: item.first,
            end: step,
            queue: item.start - row.arrivalStep,
            prefill: item.first - item.start,
            firstWait: item.first - row.arrivalStep,
          });
          completed++;
        }
      }
    }
    while (sorted[next]?.arrivalStep === step) {
      const row = sorted[next++];
      const bill = singles.get(row.id);
      if (!bill) throw new Error("Missing isolated reservation");
      events.push({ kind: "arrival", id: row.id });
      if (bill.remaining < 0) {
        events.push({ kind: "reject", id: row.id, bill });
        outcomes.set(row.id, { ...row, kind: "rejected", attempt: bill });
        rejected++;
      } else queue.push(row);
    }
    if (!active.length && !queue.length && next === sorted.length) {
      const bill = bills([], false);
      if (retained) {
        const before = actual();
        retained = 0;
        events.push({ kind: "clear-prefix", before, after: actual() });
      }
      if (resident)
        events.push({ kind: "release-weights", ids: [], before: actual(), after: bill });
      boundaries.push({
        step,
        events,
        active: [],
        allocations: [],
        waiting: [],
        unused: null,
        bill,
        completed,
        rejected,
      });
      break;
    }

    const allocation: Allocation[] = [];
    let until = sorted[next]?.arrivalStep ?? Infinity;
    let remaining = budget;
    const partial = active.find((item) => item.first === undefined);
    for (const item of active) {
      if (item.first === undefined) continue;
      allocation.push({ id: item.id, input: 0, decode: 1 });
      remaining--;
      until = Math.min(until, step + rowFor(item.id).outputTokens - item.output);
    }
    if (remaining < 0 || (partial && remaining === 0)) throw new Error("Decode budget invariant");

    const prefill = (item: Progress) => {
      const left = rowFor(item.id).inputTokens - item.input - (item.hit ?? 0);
      const assigned = Math.min(left, remaining);
      if (assigned <= 0) throw new Error("Zero-work admission");
      allocation.push({ id: item.id, input: assigned, decode: 0 });
      remaining -= assigned;
      // If the last interval will use a smaller allocation, give it its own boundary.
      until = Math.min(until, step + Math.floor(left / assigned));
    };
    if (partial) prefill(partial);
    let blocked: Omit<Wait, "id"> | undefined;
    while (queue.length) {
      const row = queue[0];
      if (active.length >= parallel) {
        blocked = { reason: "parallel" };
        break;
      }
      const before = actual();
      const attempt = bills([...active.map((item) => item.id), row.id], resident);
      if (attempt.remaining < 0) {
        blocked = { reason: "memory", before, attempt };
        break;
      }
      if (!remaining || (strategy === "whole" && remaining < row.inputTokens)) {
        blocked = {
          reason: remaining ? "whole" : "budget",
          remainingTokens: remaining,
          // A warm request has no fixed input workload until it actually enters.
          ...(reuse
            ? {}
            : { neededTokens: row.inputTokens, missingTokens: row.inputTokens - remaining }),
        };
        break;
      }
      queue.shift();
      const item: Progress = { id: row.id, input: 0, output: 0, start: step };
      active.push(item);
      events.push({ kind: "admit", id: row.id, bill: attempt });
      if (reuse) {
        const permitted = Math.floor((row.inputTokens - 1) / reuse.granularity) * reuse.granularity;
        const hit = publication ? Math.min(retained, permitted) : 0;
        const reason = hit
          ? "hit"
          : !reuse.eligible
            ? "no-full-page"
            : !publication
              ? "cold"
              : "last-input";
        const lookup: PrefixLookup = {
          step,
          hit,
          work: row.inputTokens - hit,
          reason,
          source: hit ? publication : null,
        };
        item.hit = hit;
        lookups.set(row.id, lookup);
        events.push({ kind: "lookup", id: row.id, lookup });
      }
      prefill(item);
    }
    const bill = actual();
    if (active.length && (!peak || bill.required > peak.bill.required)) peak = { step, bill };
    const waiting = queue.map(
      (row, i): Wait =>
        i === 0 && blocked
          ? { id: row.id, ...blocked }
          : { id: row.id, reason: "fifo", ahead: queue[i - 1]?.id },
    );
    boundaries.push({
      step,
      events,
      active: active.map((item) => ({ ...item })),
      allocations: allocation,
      waiting,
      unused: remaining,
      ...(retained ? { retained } : {}),
      bill,
      completed,
      rejected,
    });

    if (!(until > step && until <= limit)) throw new Error("Prefill event horizon invariant");
    const elapsed = until - step;
    if (retained && !active.length) {
      idleSteps += elapsed;
      idleBytes = bill.cache;
    }
    input += allocation.reduce((sum, item) => sum + item.input, 0) * elapsed;
    decode += allocation.reduce((sum, item) => sum + item.decode, 0) * elapsed;
    unusedTotal += remaining * elapsed;
    step = until;
  }
  const requests = rows.map((row) => {
    const outcome = outcomes.get(row.id);
    if (!outcome) throw new Error("Missing terminal outcome");
    return outcome;
  });
  const successful = requests.filter((row) => row.kind === "completed");
  const output = successful.reduce((sum, row) => sum + row.outputTokens, 0);
  const planned = successful.reduce((sum, row) => sum + row.inputTokens, 0);
  const hits = [...lookups.values()].reduce((sum, lookup) => sum + lookup.hit, 0);
  const hitRequests = [...lookups.values()].filter((lookup) => lookup.hit > 0).length;
  const firstTotal = successful.reduce((sum, row) => sum + row.firstWait, 0);
  if (
    input + hits !== planned ||
    decode !== output - completed ||
    input + decode + unusedTotal !== budget * step
  )
    throw new Error("Prefill budget conservation invariant");
  return {
    strategy,
    budget,
    boundaries,
    requests,
    end: step,
    reservations: Object.fromEntries(singles),
    ...(reuse
      ? {
          reuse: {
            ...reuse,
            lookups: Object.fromEntries(lookups),
            publication,
            idleSteps,
            idleBytes,
            planned,
            hits,
            hitRequests,
          },
        }
      : {}),
    summary: {
      completed,
      rejected,
      input,
      decode,
      output,
      unused: unusedTotal,
      totalQueue: successful.reduce((sum, row) => sum + row.queue, 0),
      firstTotal,
      averageFirst: completed ? firstTotal / completed : null,
      maxFirst: completed ? Math.max(...successful.map((row) => row.firstWait)) : null,
      last: completed ? Math.max(...successful.map((row) => row.end)) : null,
      peak,
    },
  };
}
export type PrefillRun = ReturnType<typeof simulate>;
export function comparePrefill(
  source: SchedulingSource,
  rows: readonly RequestRow[],
  budget: number,
  prefix = source.prefix,
  identity?: { workspace: string; scene: string },
  view: "whole-vs-chunked" | "prefix-reuse" = "whole-vs-chunked",
) {
  validateSchedulingRows(source, rows, prefix);
  schedulingInteger(budget, 1, 32768, "每步预算 T");
  const bills = schedulingCalculator(source, rows, prefix);
  const singles = new Map(rows.map((row) => [row.id, bills([row.id], true)]));
  const reuse = view === "prefix-reuse";
  const granularity = reuse
    ? frameworkKv(source.engine, { context: 1, parallel: 1 }, source.model).slots
    : 1;
  const eligible = Math.floor(prefix / granularity) * granularity;
  const tooLong = reuse
    ? []
    : rows
        .filter((row) => (singles.get(row.id)?.remaining ?? -1) >= 0 && row.inputTokens > budget)
        .map((row) => ({ id: row.id, needed: row.inputTokens }));
  const whole = tooLong.length
    ? null
    : simulate(reuse ? "chunked" : "whole", rows, budget, source.parallel, bills, singles);
  const chunked = simulate(
    "chunked",
    rows,
    budget,
    source.parallel,
    bills,
    singles,
    reuse ? { eligible, granularity } : undefined,
  );
  const a = whole?.summary,
    b = chunked.summary;
  const comparable = a && a.completed > 0 && a.completed === b.completed;
  return {
    rule: reuse ? prefixReuseRule : prefillRule,
    origin: schedulingOrigin(source, prefix, identity),
    budget,
    prefix,
    whole,
    chunked,
    wholeUnavailable: tooLong.length
      ? { rows: tooLong, minimum: Math.max(...tooLong.map((row) => row.needed)) }
      : null,
    end: Math.max(whole?.end ?? 0, chunked.end),
    changes: [
      ...new Set([...(whole?.boundaries ?? []), ...chunked.boundaries].map((row) => row.step)),
    ].sort((x, y) => x - y),
    difference: {
      last: comparable ? difference(a.last, b.last) : null,
      first: comparable ? (b.firstTotal - a.firstTotal) / b.completed : null,
      maxFirst: comparable ? difference(a.maxFirst, b.maxFirst) : null,
      queue: comparable ? b.totalQueue - a.totalQueue : null,
      peak: comparable
        ? difference(a.peak?.bill.required ?? null, b.peak?.bill.required ?? null)
        : null,
    },
  };
}
export type PrefillComparison = ReturnType<typeof comparePrefill>;

export function comparePrefixReuse(
  source: SchedulingSource,
  rows: readonly RequestRow[],
  budget: number,
  prefix = source.prefix,
  identity?: { workspace: string; scene: string },
) {
  const result = comparePrefill(source, rows, budget, prefix, identity, "prefix-reuse");
  const cold = result.whole;
  const warm = result.chunked;
  if (!cold || !warm.reuse) throw new Error("Missing the prefix comparison sides");
  if (
    cold.requests.some((row, index) => row.kind !== warm.requests[index]?.kind) ||
    cold.summary.input - warm.summary.input !== warm.reuse.hits ||
    cold.summary.decode !== warm.summary.decode ||
    cold.summary.output !== warm.summary.output
  )
    throw new Error("Prefix comparison conservation invariant");
  return { ...result, cold, warm };
}

export function prefillAt(run: PrefillRun, step: number) {
  schedulingInteger(step, 0, Number.MAX_SAFE_INTEGER, "逻辑步");
  let low = 0,
    high = run.boundaries.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (run.boundaries[mid].step <= step) low = mid;
    else high = mid - 1;
  }
  const entry = run.boundaries[low];
  const offset = step - entry.step;
  return {
    ...entry,
    step,
    ended: step >= run.end,
    events: offset === 0 ? entry.events : [],
    active: entry.active.map((item) => {
      const work = entry.allocations.find((row) => row.id === item.id);
      return {
        ...item,
        input: item.input + (work?.input ?? 0) * offset,
        output: item.output + (work?.decode ?? 0) * offset,
      };
    }),
  };
}

export function prefillWaits(run: PrefillRun, id: string) {
  const out: Array<Wait & { start: number; end: number }> = [];
  for (const [i, boundary] of run.boundaries.entries()) {
    const row = boundary.waiting.find((item) => item.id === id);
    if (!row) continue;
    const end = run.boundaries[i + 1]?.step ?? run.end;
    const last = out.at(-1);
    if (
      last &&
      last.end === boundary.step &&
      last.reason === row.reason &&
      last.ahead === row.ahead &&
      last.missingTokens === row.missingTokens &&
      last.attempt?.required === row.attempt?.required &&
      last.before?.required === row.before?.required
    )
      last.end = end;
    else out.push({ ...row, start: boundary.step, end });
  }
  return out;
}
