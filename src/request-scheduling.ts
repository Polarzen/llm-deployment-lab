import { frameworkKv } from "./inference-frameworks.ts";
import { captureSchedulingFacts, deriveSchedulingSource } from "./scheduling-source.ts";
import type { WorkspaceSnapshot } from "./workspace.ts";

export const schedulingRule = "batch-scheduling-v1";
export type Strategy = "fixed" | "continuous";
export const maxScheduleStep = 20480;
export type RequestRow = {
  id: string;
  arrivalStep: number;
  inputTokens: number;
  outputTokens: number;
};
export const referenceRequests: readonly RequestRow[] = Object.freeze(
  [
    { id: "A", arrivalStep: 0, inputTokens: 8188, outputTokens: 4 },
    { id: "B", arrivalStep: 0, inputTokens: 8191, outputTokens: 1 },
    { id: "C", arrivalStep: 1, inputTokens: 8191, outputTokens: 1 },
    { id: "D", arrivalStep: 2, inputTokens: 8190, outputTokens: 2 },
  ].map((row) => Object.freeze(row)),
);

export function schedulingSource(state: WorkspaceSnapshot) {
  return deriveSchedulingSource(captureSchedulingFacts(state), state.revision);
}
export type SchedulingSource = ReturnType<typeof schedulingSource>;
export class SchedulingInputError extends Error {
  readonly field: string;
  readonly row: string | undefined;
  constructor(field: string, message: string, row?: string) {
    super(row === undefined ? `${field}: ${message}` : `${row} · ${field}: ${message}`);
    this.field = field;
    this.row = row;
  }
}

export function schedulingInteger(
  value: number,
  minimum: number,
  maximum: number,
  field: string,
  row?: string,
) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum)
    throw new SchedulingInputError(field, `须为 ${minimum}–${maximum} 的安全整数`, row);
}
function safe(value: bigint, field: string) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new SchedulingInputError(field, "算术结果超出安全整数范围");
  return Number(value);
}

export function cardBills(
  source: Pick<SchedulingSource, "cards">,
  bill: Pick<ScheduleBill, "weights" | "slots">,
  coverage?: { written: number; touched: number },
) {
  return source.cards?.map((c) => {
    const weights = bill.weights ? c.weightBytes : 0;
    const cache = c.perSlot * bill.slots;
    const required = weights + cache;
    return {
      deviceId: c.deviceId,
      weights,
      cache,
      required,
      remaining: c.availableBytes - required,
      ...(coverage
        ? {
            written: c.perSlot * coverage.written,
            gaps: c.perSlot * (coverage.touched - coverage.written),
            untouched: c.perSlot * (bill.slots - coverage.touched),
          }
        : {}),
    };
  });
}
export function memoryStats(
  source: Pick<SchedulingSource, "cards">,
  run: {
    boundaries: {
      step: number;
      waiting: { reason: string; id: string; attempt?: ScheduleBill }[];
    }[];
    end: number;
  },
) {
  let blocked = 0;
  const cards = source.cards?.map((c) => ({ deviceId: c.deviceId, blocked: 0 })) ?? [];
  const intervals: {
    start: number;
    end: number;
    id: string;
    trial: NonNullable<ReturnType<typeof cardBills>>;
  }[] = [];
  for (const [i, b] of run.boundaries.entries()) {
    const head = b.waiting[0];
    if (head?.reason !== "memory" || !head.attempt) continue;
    const end = run.boundaries[i + 1]?.step ?? run.end;
    blocked += end - b.step;
    const trial = cardBills(source, head.attempt) ?? [];
    for (const [j, c] of trial.entries()) if (c.remaining < 0) cards[j].blocked += end - b.step;
    const previous = intervals.at(-1);
    if (
      previous &&
      previous.id === head.id &&
      previous.end === b.step &&
      trial.every((c, i) => c.required === previous.trial[i].required)
    )
      previous.end = end;
    else intervals.push({ start: b.step, end, id: head.id, trial });
  }
  return { blocked, cards, intervals };
}
export interface ScheduleBill {
  logical: number;
  independent: number;
  shared: number;
  private: number;
  slots: number;
  padding: number;
  saved: number;
  weights: number;
  cache: number;
  required: number;
  remaining: number;
}
type Reservation = { logical: number; independent: number; padding: number; eligible: number };
export function schedulingCalculator(
  source: SchedulingSource,
  rows: readonly RequestRow[],
  prefix: number,
) {
  const unit = frameworkKv(
    source.engine,
    { context: 1, parallel: 1 },
    source.model,
  ).bytesPerTokenPerSequence;
  const values = new Map(
    rows.map((row) => {
      const logical = row.inputTokens + row.outputTokens;
      const kv = frameworkKv(
        source.engine,
        { context: logical, parallel: 1, sharedPrefixTokens: prefix },
        source.model,
      );
      const r: Reservation = {
        logical,
        independent: kv.slots,
        padding: kv.paddingSlots,
        eligible: kv.prefix?.eligible ?? 0,
      };
      return [row.id, r] as const;
    }),
  );
  return (ids: readonly string[], resident: boolean, idlePrefix = 0): ScheduleBill => {
    let logical = 0n,
      independent = 0n,
      padding = 0n,
      eligible = 0n;
    for (const id of ids) {
      const r = values.get(id);
      if (!r) throw new Error("Internal scheduling identity mismatch");
      logical += BigInt(r.logical);
      independent += BigInt(r.independent);
      padding += BigInt(r.padding);
      eligible = BigInt(r.eligible);
    }
    const saved = ids.length ? BigInt(ids.length - 1) * eligible : 0n;
    if (!ids.length) eligible = BigInt(idlePrefix);
    const slots = ids.length ? independent - saved : eligible;
    const cache = safe(slots * BigInt(unit), "KV bytes");
    const weights = resident ? source.weights : 0;
    const required = safe(BigInt(weights) + BigInt(cache), "required bytes");
    const charges = cardBills(source, { weights, slots: Number(slots) });
    return {
      logical: safe(logical, "logical Tokens"),
      independent: safe(independent, "independent slots"),
      shared: Number(eligible),
      private: safe(slots - eligible, "private slots"),
      slots: safe(slots, "slots"),
      padding: safe(padding, "padding"),
      saved: safe(saved, "saved slots"),
      weights,
      cache,
      required,
      remaining: charges ? Math.min(...charges.map((c) => c.remaining)) : source.budget - required,
    };
  };
}
type Reason = "batch" | "parallel" | "memory" | "fifo";
type Waiting = {
  id: string;
  reason: Reason;
  ahead?: string;
  attempt?: ScheduleBill;
  before?: ScheduleBill;
};
type ScheduleEvent =
  | { kind: "arrival"; id: string }
  | { kind: "reject" | "admit"; id: string; bill: ScheduleBill }
  | { kind: "complete"; ids: string[]; before: ScheduleBill; after: ScheduleBill }
  | { kind: "release-weights"; before: ScheduleBill; after: ScheduleBill };
type Outcome = RequestRow &
  (
    | { kind: "completed"; start: number; end: number; waited: number; wave: number }
    | { kind: "rejected"; attempt: ScheduleBill }
  );
type Active = { id: string; start: number; end: number; wave: number };
type Boundary = {
  step: number;
  events: ScheduleEvent[];
  active: Active[];
  waiting: Waiting[];
  bill: ScheduleBill;
};

function run(
  strategy: Strategy,
  rows: readonly RequestRow[],
  parallel: number,
  bill: (ids: readonly string[], resident: boolean) => ScheduleBill,
) {
  const singles = new Map(rows.map((row) => [row.id, bill([row.id], true)]));
  const resident = [...singles.values()].some((value) => value.remaining >= 0);
  const sorted = [...rows].sort((a, b) => a.arrivalStep - b.arrivalStep);
  const queue: RequestRow[] = [];
  let active: Active[] = [];
  const boundaries: Boundary[] = [];
  const outcomes = new Map<string, Outcome>();
  let next = 0,
    step = 0,
    wave = 0;
  let peak: { step: number; bill: ScheduleBill } | null = null;
  for (;;) {
    const events: ScheduleEvent[] = [];
    const completed = active.filter((row) => row.end === step);
    if (completed.length) {
      const before = bill(
        active.map((row) => row.id),
        resident,
      );
      active = active.filter((row) => row.end !== step);
      events.push({
        kind: "complete",
        ids: completed.map((row) => row.id),
        before,
        after: bill(
          active.map((row) => row.id),
          resident,
        ),
      });
      for (const item of completed) {
        const row = sorted.find((row) => row.id === item.id);
        if (!row) throw new Error("Internal completion identity mismatch");
        outcomes.set(item.id, {
          ...row,
          kind: "completed",
          start: item.start,
          end: step,
          waited: item.start - row.arrivalStep,
          wave: item.wave,
        });
      }
    }
    while (sorted[next]?.arrivalStep === step) {
      const row = sorted[next++];
      const attempt = singles.get(row.id);
      if (!attempt) throw new Error("Internal rejection identity mismatch");
      events.push({ kind: "arrival", id: row.id });
      if (attempt.remaining < 0) {
        outcomes.set(row.id, { ...row, kind: "rejected", attempt });
        events.push({ kind: "reject", id: row.id, bill: attempt });
      } else queue.push(row);
    }
    const batchBlocked = strategy === "fixed" && active.length !== 0;
    let blocked: Omit<Waiting, "id"> | undefined;
    let opened = false;
    while (queue.length) {
      const row = queue[0];
      if (batchBlocked) {
        blocked = { reason: "batch" };
        break;
      }
      if (active.length >= parallel) {
        blocked = { reason: "parallel" };
        break;
      }
      const attempt = bill([...active.map((item) => item.id), row.id], resident);
      if (attempt.remaining < 0) {
        blocked = {
          reason: "memory",
          attempt,
          before: bill(
            active.map((item) => item.id),
            resident,
          ),
        };
        break;
      }
      if (!opened) {
        wave++;
        opened = true;
      }
      queue.shift();
      active.push({ id: row.id, start: step, end: step + row.outputTokens, wave });
      events.push({ kind: "admit", id: row.id, bill: attempt });
    }
    const current = bill(
      active.map((row) => row.id),
      resident,
    );
    if (active.length && (!peak || current.required > peak.bill.required))
      peak = { step, bill: current };
    const terminal = active.length === 0 && queue.length === 0 && next === sorted.length;
    const final = terminal ? bill([], false) : current;
    if (terminal && resident)
      events.push({ kind: "release-weights", before: current, after: final });
    const waiting: Waiting[] = queue.map((row, i) =>
      i === 0 && blocked
        ? { id: row.id, ...blocked }
        : { id: row.id, reason: "fifo", ahead: queue[i - 1]?.id },
    );
    boundaries.push({ step, events, active: [...active], waiting, bill: final });
    if (terminal) break;
    // All executions degrade by one Token per unit, so only arrivals and completions change state.
    const event = Math.min(sorted[next]?.arrivalStep ?? Infinity, ...active.map((row) => row.end));
    if (!(event > step && event <= maxScheduleStep)) throw new Error("Scheduling event invariant");
    step = event;
  }
  const requests = rows.map((row) => {
    const result = outcomes.get(row.id);
    if (!result) throw new Error("Internal terminal outcome missing");
    return result;
  });
  const done = requests.filter((row) => row.kind === "completed");
  const waited = done.reduce((total, row) => total + row.waited, 0);
  return {
    strategy,
    boundaries,
    requests,
    end: step,
    summary: {
      completed: done.length,
      rejected: requests.length - done.length,
      output: done.reduce((total, row) => total + row.outputTokens, 0),
      last: done.length ? Math.max(...done.map((row) => row.end)) : null,
      totalWait: waited,
      averageWait: done.length ? waited / done.length : null,
      maxWait: done.length ? Math.max(...done.map((row) => row.waited)) : null,
      peak,
    },
  };
}
export type Schedule = ReturnType<typeof run>;

export function validateSchedulingRows(
  source: SchedulingSource,
  rows: readonly RequestRow[],
  prefix: number,
) {
  schedulingInteger(rows.length, 1, 32, "请求行");
  schedulingInteger(prefix, 0, source.context, "公共前缀");
  const ids = new Set<string>();
  for (const row of rows) {
    if (!/^[A-Z][A-Z0-9]{0,7}$/.test(row.id) || ids.has(row.id))
      throw new SchedulingInputError("ID", "身份格式无效或重复", row.id);
    ids.add(row.id);
    schedulingInteger(row.arrivalStep, 0, 4096, "到达步", row.id);
    schedulingInteger(row.inputTokens, 1, source.context, "输入 Token", row.id);
    schedulingInteger(row.outputTokens, 1, 512, "输出 Token", row.id);
    const total = BigInt(row.inputTokens) + BigInt(row.outputTokens);
    if (total > BigInt(Math.min(source.model.maxContext, source.context)))
      throw new SchedulingInputError("总长度", "输入加输出超过已应用上下文或模型上限", row.id);
    if (row.inputTokens < prefix)
      throw new SchedulingInputError("公共前缀", "大于此请求输入长度", row.id);
  }
}
export function schedulingOrigin(
  source: SchedulingSource,
  experimentalPrefix: number,
  identity?: { workspace: string; scene: string },
) {
  const { model, config: _, faults: __, ...rest } = source;
  return {
    ...structuredClone(rest),
    model: structuredClone(model),
    experimentalPrefix,
    identity: identity ? { ...identity } : null,
  };
}

export function compareScheduling(
  source: SchedulingSource,
  rows: readonly RequestRow[],
  prefix = source.prefix,
  identity?: { workspace: string; scene: string },
) {
  validateSchedulingRows(source, rows, prefix);
  const bills = schedulingCalculator(source, rows, prefix);
  const fixed = run("fixed", rows, source.parallel, bills);
  const continuous = run("continuous", rows, source.parallel, bills);
  const compare = (a: number | null, b: number | null) => (a === null || b === null ? null : b - a);
  return {
    rule: schedulingRule,
    origin: schedulingOrigin(source, prefix, identity),
    prefix,
    fixed,
    continuous,
    end: Math.max(fixed.end, continuous.end),
    changes: [...new Set([...fixed.boundaries, ...continuous.boundaries].map((b) => b.step))].sort(
      (a, b) => a - b,
    ),
    difference: {
      last: compare(fixed.summary.last, continuous.summary.last),
      totalWait: continuous.summary.totalWait - fixed.summary.totalWait,
      peak: compare(
        fixed.summary.peak?.bill.required ?? null,
        continuous.summary.peak?.bill.required ?? null,
      ),
    },
  };
}
export type SchedulingComparison = ReturnType<typeof compareScheduling>;

export function scheduleAt(schedule: Schedule, step: number) {
  schedulingInteger(step, 0, maxScheduleStep, "逻辑步");
  let low = 0,
    high = schedule.boundaries.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (schedule.boundaries[mid].step <= step) low = mid;
    else high = mid - 1;
  }
  const entry = schedule.boundaries[low];
  return {
    ...entry,
    step,
    events: entry.step === step ? entry.events : [],
    ended: step >= schedule.end,
    active: entry.active.map((row) => ({
      ...row,
      remaining: row.end - step,
      output: step - row.start,
    })),
  };
}

export function waitingIntervals(schedule: Schedule, id: string) {
  const intervals: Array<Waiting & { start: number; end: number }> = [];
  for (const [i, boundary] of schedule.boundaries.entries()) {
    const wait = boundary.waiting.find((row) => row.id === id);
    if (!wait) continue;
    const end = schedule.boundaries[i + 1]?.step ?? schedule.end;
    const previous = intervals.at(-1);
    if (
      previous &&
      previous.end === boundary.step &&
      previous.reason === wait.reason &&
      previous.ahead === wait.ahead &&
      previous.attempt?.required === wait.attempt?.required &&
      previous.before?.required === wait.before?.required
    )
      previous.end = end;
    else intervals.push({ ...wait, start: boundary.step, end });
  }
  return intervals;
}

export function sameArrivalNeighbor<T extends { arrivalStep: string }>(
  rows: readonly T[],
  index: number,
  direction: -1 | 1,
) {
  const toStep = (value: string | undefined) => {
    const n = Number(value);
    return value !== undefined && /^\d+$/.test(value) && Number.isSafeInteger(n) && n <= 4096
      ? n
      : null;
  };
  const arrival = toStep(rows[index]?.arrivalStep);
  if (arrival === null) return -1;
  for (let i = index + direction; i >= 0 && i < rows.length; i += direction)
    if (toStep(rows[i].arrivalStep) === arrival) return i;
  return -1;
}
