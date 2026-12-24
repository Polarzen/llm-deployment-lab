import { architectureRules } from "./architecture-evidence.ts";
import { faultRule } from "./faults.ts";
import { gpuPlacementRule } from "./gpu-sharding.ts";
import { inferenceRules } from "./inference-frameworks.ts";
import {
  compareRouting,
  type RoutingInput,
  routingStrategies,
  validateRoutingInput,
} from "./instance-routing.ts";
import {
  type RoutingFacts,
  readRoutingFacts,
  routingInteger,
  routingRule,
} from "./instance-routing-source.ts";

export const routingRecordVersion = 1;
export const routingRecordLimit = 4;
const rules = {
  routing: routingRule,
  weights: architectureRules.weights,
  cache: architectureRules.cache,
  placement: gpuPlacementRule,
  faults: faultRule,
  frameworks: inferenceRules,
};
type Complete = Extract<ReturnType<typeof compareRouting>, { status: "complete" }>;
function compact(comparison: Complete) {
  return comparison.results.map((run) => ({
    strategy: run.strategy,
    end: run.end,
    totals: run.totals,
    requests: run.result.map((r) => ({
      id: r.input.id,
      status: r.status,
      terminal: r.terminal,
      reason: r.reason,
      wait: r.wait,
      attempts: r.attempts,
      waits: r.waits.map((w) => ({
        start: w.start,
        end: w.end,
        reasons: w.reasons,
        blocker: w.blocker,
        shortages: w.candidates.flatMap((c) =>
          c.cards
            .filter((b) => b.shortage > 0)
            .map((b) => ({ instance: c.instance, device: b.deviceId, bytes: b.shortage })),
        ),
      })),
    })),
    cards: run.cards.map((c) => ({
      deviceId: c.deviceId,
      peak: c.peak,
      step: c.peakStep,
      order: c.peakOrder,
    })),
    pools: run.pools,
    instances: run.instances.map((i) => ({
      id: i.id,
      started: i.started,
      completed: i.completed,
      interrupted: i.interrupted,
      peakActive: i.peakActive,
      work: i.work,
      online: i.online,
      requests: i.requests,
    })),
    decisions: run.events
      .filter((e) => e.kind === "dispatch" || e.kind === "reject" || e.kind === "fail")
      .map((e) => ({
        step: e.step,
        order: e.order,
        kind: e.kind,
        request: e.request ?? null,
        instance: e.instance ?? null,
        attempt: e.attempt ?? null,
        reason: e.reason ?? null,
        candidates: (e.candidates ?? []).map((c) => ({
          instance: c.instance,
          active: c.active,
          slots: c.slots,
          permanent: c.permanent,
          temporary: c.temporary,
          score: c.score,
          shortages: c.cards
            .filter((b) => b.shortage > 0)
            .map((b) => ({ device: b.deviceId, bytes: b.shortage })),
        })),
      })),
  }));
}
export type RoutingRecord = {
  id: string;
  name: string;
  scene: "A" | "B";
  rules: typeof rules;
  source: RoutingFacts;
  input: RoutingInput;
  expected: ReturnType<typeof compact>;
};
type Fields = Record<string, unknown>;
const bad = (p: string): never => {
  throw new Error(`${p}: invalid routing record`);
};
function fields(v: unknown, keys: string[], p: string): Fields {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(v, k))
  )
    return bad(p);
  return v as Fields;
}
function arr(v: unknown, max: number, p: string, min = 0): unknown[] {
  if (!Array.isArray(v) || v.length > max || v.length < min) return bad(p);
  return v;
}
function enumeration(v: unknown, allowed: readonly unknown[], p: string) {
  if (!allowed.includes(v)) bad(p);
}
function numeric(v: unknown, p: string, max = Number.MAX_SAFE_INTEGER, min = 0) {
  routingInteger(v, min, max, p);
}
function nullable(v: unknown, check: (v: unknown) => void) {
  if (v !== null) check(v);
}
function recordName(v: unknown) {
  if (
    typeof v !== "string" ||
    Array.from(v).length < 1 ||
    Array.from(v).length > 64 ||
    !v.trim() ||
    /\p{Cc}|\p{Cf}/u.test(v)
  )
    return bad("routing.name");
  return v;
}
function ruleEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) ||
    Array.isArray(b)
  )
    return false;
  const es = Object.entries(a);
  return (
    es.length === Object.keys(b).length &&
    es.every(([k, v]) => Object.hasOwn(b, k) && ruleEqual(v, (b as Fields)[k]))
  );
}
export function createRoutingRecord(
  id: string,
  name: string,
  scene: "A" | "B",
  source: RoutingFacts,
  input: RoutingInput,
): RoutingRecord {
  const checked = readRoutingFacts(source),
    workload = validateRoutingInput(checked, input);
  const comparison = compareRouting(checked, workload);
  if (comparison.status !== "complete")
    throw new Error("Only completed routing comparisons can be archived");
  return readRoutingRecord(
    { id, name, scene, rules, source: checked, input: workload, expected: compact(comparison) },
    true,
  );
}
export function readRoutingRecord(value: unknown, hasB: boolean): RoutingRecord {
  const raw = fields(
    value,
    ["id", "name", "scene", "rules", "source", "input", "expected"],
    "routing.record",
  );
  if (typeof raw.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(raw.id))
    return bad("routing.id");
  const name = recordName(raw.name);
  if (raw.scene !== "A" && (raw.scene !== "B" || !hasB)) return bad("routing.scene");
  if (!ruleEqual(raw.rules, rules)) return bad("routing.rules");
  const source = readRoutingFacts(raw.source),
    input = validateRoutingInput(source, raw.input as RoutingInput);
  const modelIds = input.requests.map((r) => r.id);
  const instanceIds = source.instances.map((i) => i.engineDeviceId);
  const cardIds = source.pools.filter((p) => p.kind === "gpu").map((p) => p.id);
  const requestId = (v: unknown) => enumeration(v, modelIds, "request");
  const instanceId = (v: unknown) => enumeration(v, instanceIds, "instance");
  const cardId = (v: unknown) => enumeration(v, cardIds, "card");
  const step = (v: unknown) => numeric(v, "step", 36864);
  const number = (v: unknown) => numeric(v, "counter", Number.MAX_SAFE_INTEGER);
  const reasons = [
    "wrong-model",
    "offline",
    "context",
    "parallel",
    "fifo",
    ...cardIds.flatMap((id) => [`memory:${id}`, `alone-memory:${id}`]),
  ];
  const reason = (v: unknown) =>
    enumeration(
      v,
      [
        "no-instance",
        "all-offline",
        "no-retry-instance",
        "context",
        "alone-memory",
        "retry-exhausted",
        ...routingStrategies,
      ],
      "reason",
    );
  const list = (v: unknown, max: number, check: (x: unknown) => void, p: string) =>
    arr(v, max, p).forEach(check);
  const unique = (v: unknown, expected: readonly string[], p: string) => {
    const a = arr(v, expected.length, p, expected.length);
    if (new Set(a).size !== expected.length || a.some((x) => !expected.includes(x as string)))
      bad(p);
  };
  const shortage = (v: unknown, includeInstance: boolean) => {
    const x = fields(
      v,
      includeInstance ? ["instance", "device", "bytes"] : ["device", "bytes"],
      "shortage",
    );
    if (includeInstance) instanceId(x.instance);
    cardId(x.device);
    numeric(x.bytes, "shortage", Number.MAX_SAFE_INTEGER, 1);
  };
  const results = arr(raw.expected, 3, "expected", 3);
  for (const [index, r] of results.entries()) {
    const x = fields(
      r,
      ["strategy", "end", "totals", "requests", "cards", "pools", "instances", "decisions"],
      "expected.strategy",
    );
    enumeration(x.strategy, [routingStrategies[index]], "strategy");
    step(x.end);
    const totals = fields(
      x.totals,
      [
        "complete",
        "rejected",
        "failed",
        "attempts",
        "retried",
        "retryCompleted",
        "interrupted",
        "delivered",
        "discarded",
        "wait",
        "maxWait",
      ],
      "totals",
    );
    for (const v of Object.values(totals)) number(v);
    const requests = arr(x.requests, 32, "requests", modelIds.length);
    for (const [j, r] of requests.entries()) {
      const a = fields(
        r,
        ["id", "status", "terminal", "reason", "wait", "attempts", "waits"],
        "request",
      );
      enumeration(a.id, [modelIds[j]], "request.id");
      enumeration(a.status, ["complete", "rejected", "failed"], "status");
      step(a.terminal);
      nullable(a.reason, reason);
      number(a.wait);
      const attempts = arr(a.attempts, 2, "attempts");
      for (const [k, v] of attempts.entries()) {
        const t = fields(
          v,
          ["number", "instance", "start", "end", "reason", "slots", "executed"],
          "attempt",
        );
        enumeration(t.number, [k + 1], "attempt.number");
        instanceId(t.instance);
        step(t.start);
        step(t.end);
        enumeration(t.reason, ["complete", "offline"], "attempt.reason");
        numeric(t.slots, "slots", Number.MAX_SAFE_INTEGER, 1);
        numeric(t.executed, "worked", 512);
      }
      for (const v of arr(a.waits, 128, "waits")) {
        const w = fields(v, ["start", "end", "reasons", "blocker", "shortages"], "wait");
        step(w.start);
        step(w.end);
        if ((w.end as number) <= (w.start as number)) bad("wait interval");
        nullable(w.blocker, requestId);
        list(w.reasons, 16, (v) => enumeration(v, reasons, "wait.reason"), "reasons");
        list(w.shortages, 16, (v) => shortage(v, true), "shortages");
      }
    }
    const cards = arr(x.cards, 4, "cards", cardIds.length);
    unique(
      cards.map((c) => fields(c, ["deviceId", "peak", "step", "order"], "card").deviceId),
      cardIds,
      "card IDs",
    );
    for (const c of cards) {
      const a = c as Fields;
      number(a.peak);
      step(a.step);
      number(a.order);
    }
    const poolIds = source.pools.map((p) => p.id);
    const pools = arr(x.pools, 6, "pools", poolIds.length);
    unique(
      pools.map(
        (p) => fields(p, ["deviceId", "initial", "final", "other", "unknown"], "pool").deviceId,
      ),
      poolIds,
      "pool IDs",
    );
    for (const p of pools) {
      const row = p as Fields;
      number(row.initial);
      number(row.final);
      number(row.other);
      enumeration(row.unknown, [true, false], "unknown");
    }
    const instances = arr(x.instances, 4, "instances", instanceIds.length);
    unique(
      instances.map(
        (i) =>
          fields(
            i,
            [
              "id",
              "started",
              "completed",
              "interrupted",
              "peakActive",
              "work",
              "online",
              "requests",
            ],
            "instance",
          ).id,
      ),
      instanceIds,
      "instance IDs",
    );
    for (const i of instances) {
      const a = i as Fields;
      for (const k of ["started", "completed", "interrupted", "peakActive", "work"]) number(a[k]);
      enumeration(a.online, [true, false], "online");
      list(a.requests, 32, requestId, "requests");
    }
    for (const v of arr(x.decisions, 96, "decisions")) {
      const d = fields(
        v,
        ["step", "order", "kind", "request", "instance", "attempt", "reason", "candidates"],
        "decision",
      );
      step(d.step);
      number(d.order);
      enumeration(d.kind, ["dispatch", "reject", "fail"], "decision.kind");
      requestId(d.request);
      nullable(d.instance, instanceId);
      nullable(d.attempt, (x) => enumeration(x, [1, 2], "attempt"));
      nullable(d.reason, reason);
      const trials = arr(d.candidates, 4, "candidates", instanceIds.length);
      unique(
        trials.map(
          (c) =>
            fields(
              c,
              ["instance", "active", "slots", "permanent", "temporary", "score", "shortages"],
              "candidate",
            ).instance,
        ),
        instanceIds,
        "candidate IDs",
      );
      for (const v of trials) {
        const a = v as Fields;
        number(a.active);
        nullable(a.slots, (x) => numeric(x, "slots", Number.MAX_SAFE_INTEGER, 1));
        list(a.permanent, 12, (x) => enumeration(x, reasons, "permanent"), "permanent");
        list(a.temporary, 12, (x) => enumeration(x, reasons, "temporary"), "temporary");
        nullable(a.score, (v) => {
          const s = fields(v, ["numerator", "denominator", "devices"], "score");
          number(s.numerator);
          numeric(s.denominator, "denominator", Number.MAX_SAFE_INTEGER, 1);
          list(s.devices, 4, cardId, "devices");
        });
        list(a.shortages, 4, (x) => shortage(x, false), "shortages");
      }
    }
  }
  return structuredClone({
    id: raw.id,
    name,
    scene: raw.scene,
    rules,
    source,
    input,
    expected: raw.expected as RoutingRecord["expected"],
  });
}
export function readRoutingRecords(value: unknown, hasB: boolean): RoutingRecord[] {
  const raw = fields(value, ["version", "records"], "routing");
  if (raw.version !== routingRecordVersion) bad("routing.version");
  const result = arr(raw.records, routingRecordLimit, "records", 1).map((v) =>
    readRoutingRecord(v, hasB),
  );
  if (new Set(result.map((r) => r.id)).size !== result.length) bad("duplicate routing record ID");
  return result;
}
export function reproduceRoutingRecord(record: RoutingRecord) {
  const checked = readRoutingRecord(record, true);
  const run = compareRouting(checked.source, checked.input);
  if (run.status !== "complete")
    return { status: "unavailable" as const, run, first: null, differenceCount: 0 };
  const current = compact(run);
  let first: { path: string; saved: unknown; actual: unknown } | null = null,
    count = 0;
  const compare = (a: unknown, b: unknown, path: string) => {
    if (a === b) return;
    if (
      a &&
      b &&
      typeof a === "object" &&
      typeof b === "object" &&
      Array.isArray(a) === Array.isArray(b)
    ) {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const k of keys) compare((a as Fields)[k], (b as Fields)[k], `${path}.${k}`);
    } else {
      count++;
      first ??= { path, saved: a, actual: b };
    }
  };
  compare(checked.expected, current, "expected");
  return {
    status: count ? ("different" as const) : ("consistent" as const),
    run,
    first: first as { path: string; saved: unknown; actual: unknown } | null,
    differenceCount: count,
  };
}
