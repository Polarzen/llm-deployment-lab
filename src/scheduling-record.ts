import { architectureRules } from "./architecture-evidence.ts";
import { faultRule } from "./faults.ts";
import { inferenceRules } from "./inference-frameworks.ts";
import { kvCoverageRule } from "./kv-coverage.ts";
import { prefillRule, prefixReuseRule } from "./prefill-scheduling.ts";
import { maxScheduleStep, schedulingRule } from "./request-scheduling.ts";
import {
  firstSchedulingDifference,
  readSchedulingInput,
  runSchedulingExperiment,
  type SchedulingCheckpoint,
  type SchedulingInput,
} from "./scheduling-evidence.ts";
import {
  deriveSchedulingSource,
  readSchedulingFacts,
  type SchedulingFacts,
} from "./scheduling-source.ts";
import { sharedPrefixRule } from "./shared-prefix.ts";

export const schedulingRecordLimit = 8;
export const schedulingRecordVersion = 1;

function rules(input: SchedulingInput, facts: SchedulingFacts) {
  return {
    ...(facts.sharding
      ? { placement: facts.sharding.rule, admission: "sharded-admission-v1" }
      : {}),
    framework: inferenceRules[facts.settings.engine],
    weights: architectureRules.weights,
    cache: architectureRules.cache,
    faults: faultRule,
    prefix: sharedPrefixRule,
    scheduling:
      input.view === "batch"
        ? schedulingRule
        : input.view === "prefill"
          ? prefillRule
          : prefixReuseRule,
    coverage: input.view === "batch" ? null : kvCoverageRule,
  };
}

export type SchedulingRecord = {
  id: string;
  name: string;
  createdAt: string;
  scene: "A" | "B";
  rules: ReturnType<typeof rules>;
  source: SchedulingFacts;
  input: SchedulingInput;
  checkpoint: SchedulingCheckpoint | null;
  expected: unknown;
};

type Fields = Record<string, unknown>;
function fail(path: string): never {
  throw new Error(`${path}: 格式无效`);
}
function object(value: unknown, path: string): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(path);
  return value as Fields;
}
function exact(
  value: unknown,
  keys: readonly string[],
  path: string,
  optional: readonly string[] = [],
) {
  const input = object(value, path);
  for (const key of keys) if (!Object.hasOwn(input, key)) fail(`${path}.${key}`);
  for (const key of Object.keys(input))
    if (!keys.includes(key) && !optional.includes(key)) fail(`${path}.${key}`);
  return input;
}

export function schedulingRecordName(value: unknown): string {
  if (typeof value !== "string") return fail("name");
  if (/\p{Cc}|\p{Cs}/u.test(value)) return fail("name");
  const name = value.trim();
  const length = Array.from(name).length;
  if (length < 1 || length > 64) return fail("name: 需要 1–64 个 Unicode 码点");
  return name;
}

type Verify = (value: unknown, path: string) => void;
type Shape = Record<string, Verify>;
const n =
  (min = 0, max = Number.MAX_SAFE_INTEGER): Verify =>
  (v, p) => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) fail(p);
  };
const bytes = n();
const steps = n(0, 282560);
const count = n(0, 32);
const eq =
  (...values: readonly unknown[]): Verify =>
  (v, p) => {
    if (!values.includes(v)) fail(p);
  };
const maybe =
  (check: Verify): Verify =>
  (v, p) => {
    if (v !== null) check(v, p);
  };
const shape =
  (fields: Shape, optional: Shape = {}): Verify =>
  (v, p) => {
    const raw = exact(v, Object.keys(fields), p, Object.keys(optional));
    for (const [key, check] of Object.entries(fields)) check(raw[key], `${p}.${key}`);
    for (const [key, check] of Object.entries(optional))
      if (Object.hasOwn(raw, key)) check(raw[key], `${p}.${key}`);
  };
const bill = shape({
  logical: bytes,
  independent: bytes,
  shared: bytes,
  private: bytes,
  slots: bytes,
  padding: bytes,
  saved: bytes,
  weights: bytes,
  cache: bytes,
  required: bytes,
  remaining: n(-Number.MAX_SAFE_INTEGER),
});
const peak = maybe(shape({ step: steps, bill }));
const progress = { reserved: bytes, written: bytes, touched: bytes };
const observation = shape({
  ...progress,
  working: bytes,
  duplicate: bytes,
  retained: bytes,
  pageGaps: bytes,
  untouched: bytes,
  pages: bytes,
  bytes: shape(progress),
  shared: shape(progress),
});

function ruleEvidence(
  value: unknown,
  input: SchedulingInput,
  point: SchedulingCheckpoint | null,
  facts: SchedulingFacts,
) {
  const ids = input.rows.map(({ id }) => id);
  const id = eq(...ids);
  const origin = shape({
    engine: eq("sglang", "vllm"),
    rule: eq(inferenceRules.sglang, inferenceRules.vllm),
    model: (v, p) => {
      if (typeof v !== "string" || !/^[a-z0-9][a-z0-9.:-]{0,79}$/.test(v) || v.includes(".."))
        fail(p);
    },
    context: n(1),
    parallel: n(1, 65536),
    prefix: bytes,
    scope: eq("modeled-pools", "memory-only"),
    weights: bytes,
    bytesPerSlot: n(1),
    granularity: n(1),
    budget: bytes,
  });
  const publication = maybe(shape({ id, step: steps }));
  const lookup = shape({
    id,
    step: steps,
    hit: bytes,
    work: bytes,
    reason: eq("hit", "cold", "no-full-page", "last-input"),
    source: publication,
  });
  const list =
    (check: Verify, full = false, ordered = false): Verify =>
    (v, p) => {
      if (!Array.isArray(v) || (full ? v.length !== ids.length : v.length > ids.length)) fail(p);
      const seen = new Set<unknown>();
      for (const [i, item] of v.entries()) {
        const at = `${p}[${i}]`;
        check(item, at);
        const itemId = object(item, at).id;
        if (seen.has(itemId) || (full && ordered && itemId !== ids[i])) fail(`${at}.id`);
        seen.add(itemId);
      }
    };
  const summary = { completed: count, rejected: count, output: bytes, last: maybe(steps), peak };
  const outcome =
    (completed: Shape): Verify =>
    (v, p) => {
      const result = object(v, p);
      if (result.kind === "completed")
        shape({ id, kind: eq("completed"), start: steps, end: steps, ...completed })(v, p);
      else shape({ id, kind: eq("rejected"), attempt: bill })(v, p);
    };
  const batchSide = shape({
    summary: shape({ ...summary, totalWait: bytes, maxWait: maybe(steps) }),
    requests: list(outcome({ waited: steps, wave: n(0, 32) }), true, true),
  });
  const prefillSide = (warm: boolean): Verify =>
    shape({
      summary: shape({
        ...summary,
        input: bytes,
        decode: bytes,
        unused: bytes,
        totalQueue: bytes,
        firstTotal: bytes,
        maxFirst: maybe(steps),
      }),
      requests: list(
        outcome({ first: steps, queue: steps, prefill: steps, firstWait: steps }),
        true,
        true,
      ),
      reuse: warm
        ? shape({
            eligible: bytes,
            granularity: n(1),
            publication,
            lookups: list(lookup),
            planned: bytes,
            hits: bytes,
            hitRequests: count,
            idleSteps: steps,
            idleBytes: bytes,
            clearedAt: maybe(steps),
            finalReserved: bytes,
          })
        : eq(null),
    });
  const rowId = point ? eq(point.requestId) : id;
  const checkpoint = !point
    ? eq(null)
    : input.view === "batch"
      ? shape({
          bill,
          active: maybe(
            shape({
              id: rowId,
              start: steps,
              end: steps,
              wave: n(0, 32),
              remaining: steps,
              output: steps,
            }),
          ),
          waiting: maybe(
            shape(
              { id: rowId, reason: eq("batch", "parallel", "memory", "fifo") },
              { ahead: id, attempt: bill, before: bill },
            ),
          ),
        })
      : shape({
          bill,
          observation,
          request: maybe(
            shape(
              {
                id: rowId,
                input: bytes,
                output: bytes,
                positions: bytes,
                reserved: bytes,
                sharedWritten: bytes,
                privateWritten: bytes,
                privateReserved: bytes,
                privateTouched: bytes,
                pages: bytes,
              },
              { hit: bytes },
            ),
          ),
          written: bytes,
          released: bytes,
          cleared: bytes,
          releasedWeights: bytes,
        });
  const left: Verify =
    input.view === "batch"
      ? batchSide
      : (v, p) => {
          if (input.view === "prefill" && Object.hasOwn(object(v, p), "unavailable"))
            shape({
              unavailable: shape({ rows: list(shape({ id, needed: n(1) })), minimum: n(1) }),
            })(v, p);
          else prefillSide(false)(v, p);
        };
  const orderedCards =
    (fields: Shape): Verify =>
    (v, p) => {
      const pools = facts.sharding?.pools;
      if (!pools || !Array.isArray(v) || v.length !== pools.length) return fail(p);
      for (const [i, pool] of pools.entries()) {
        const path = p + "[" + i + "]";
        shape({ ...fields, deviceId: eq(pool.deviceId) })(v[i], path);
        const peak = object(v[i], path).peak;
        if (peak) eq(pool.deviceId)(object(peak, path).deviceId, path + ".peak.deviceId");
      }
    };
  const costs = {
    weights: bytes,
    cache: bytes,
    required: bytes,
    remaining: n(-Number.MAX_SAFE_INTEGER),
  };
  const trial = orderedCards(costs);
  const shardSide = (selected: boolean) =>
    shape({
      blocked: steps,
      first: maybe(shape({ start: steps, end: steps, id, trial })),
      cards: orderedCards({
        blocked: steps,
        perSlot: bytes,
        budget: bytes,
        maxSlots: bytes,
        peak: (v, p) => {
          if (v === null) return;
          const deviceId = object(v, p).deviceId;
          shape({
            ...costs,
            step: steps,
            deviceId: eq(...(facts.sharding?.pools.map((c) => c.deviceId) ?? [])),
          })(v, p);
          if (!deviceId) fail(p);
        },
      }),
      rejected: list(shape({ id, trial })),
      observation: selected
        ? shape({
            actual: orderedCards({
              ...costs,
              ...(input.view === "batch" ? {} : { written: bytes, gaps: bytes, untouched: bytes }),
            }),
            trial: maybe(trial),
          })
        : eq(null),
    });
  shape({
    ...(facts.sharding
      ? {
          shards: shape({
            left:
              input.view === "prefill"
                ? maybe(shardSide(point?.side === "left"))
                : shardSide(point?.side === "left"),
            right: shardSide(point?.side === "right"),
          }),
        }
      : {}),
    origin,
    left,
    right: input.view === "batch" ? batchSide : prefillSide(input.view === "reuse"),
    checkpoint,
  })(value, "expected");
}

function readCheckpoint(
  raw: unknown,
  input: SchedulingInput,
  facts: SchedulingFacts,
): SchedulingCheckpoint | null {
  if (raw === null) return null;
  const value = exact(
    raw,
    [
      ...(facts.sharding ? ["deviceId"] : []),
      "side",
      "requestId",
      "step",
      ...(input.view === "batch" ? [] : ["phase"]),
    ],
    "checkpoint",
  );
  if (
    (value.side !== "left" && value.side !== "right") ||
    typeof value.requestId !== "string" ||
    !input.rows.some(({ id }) => id === value.requestId) ||
    typeof value.step !== "number"
  )
    fail("checkpoint");
  n(0, input.view === "batch" ? maxScheduleStep : 282560)(value.step, "checkpoint.step");
  if (facts.sharding && !facts.sharding.pools.some((p) => p.deviceId === value.deviceId))
    fail("checkpoint.deviceId");
  const phase = value.phase;
  if (input.view !== "batch" && phase !== "start" && phase !== "write" && phase !== "release")
    fail("checkpoint.phase");
  return {
    ...(facts.sharding ? { deviceId: String(value.deviceId) } : {}),
    side: value.side,
    requestId: value.requestId,
    step: value.step,
    ...(phase === "start" || phase === "write" || phase === "release" ? { phase } : {}),
  };
}

export function readSchedulingRecord(raw: unknown): SchedulingRecord {
  const r = exact(
    raw,
    ["id", "name", "createdAt", "scene", "rules", "source", "input", "checkpoint", "expected"],
    "record",
  );
  if (typeof r.id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(r.id)) fail("id");
  const name = schedulingRecordName(r.name);
  if (r.scene !== "A" && r.scene !== "B") fail("scene");
  if (
    typeof r.createdAt !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.createdAt) ||
    !Number.isFinite(Date.parse(r.createdAt)) ||
    new Date(r.createdAt).toISOString() !== r.createdAt
  )
    fail("createdAt");
  const source = readSchedulingFacts(r.source);
  const input = readSchedulingInput(r.input, deriveSchedulingSource(source, null));
  const expectedRules = rules(input, source);
  const foundRules = exact(r.rules, Object.keys(expectedRules), "rules");
  for (const [key, rule] of Object.entries(expectedRules))
    if (foundRules[key] !== rule) fail(`rules.${key}`);
  const checkpoint = readCheckpoint(r.checkpoint, input, source);
  ruleEvidence(r.expected, input, checkpoint, source);
  return {
    id: r.id,
    name,
    createdAt: r.createdAt,
    scene: r.scene,
    rules: expectedRules,
    source,
    input,
    checkpoint,
    expected: structuredClone(r.expected),
  };
}

export function readSchedulingRecords(
  raw: unknown,
  hasB: boolean,
  multi = false,
): SchedulingRecord[] {
  const value = exact(raw, ["version", "records"], "scheduling");
  if (value.version !== (multi ? 2 : schedulingRecordVersion)) fail("scheduling.version");
  if (
    !Array.isArray(value.records) ||
    value.records.length < 1 ||
    value.records.length > schedulingRecordLimit
  )
    fail(
      `scheduling.records: 允许 1–${schedulingRecordLimit} 条，实际 ${Array.isArray(value.records) ? value.records.length : "未知"}；请减少实验记录`,
    );
  const ids = new Set<string>();
  const names = new Set<string>();
  const records = value.records.map((item, i) => {
    try {
      const entry = multi
        ? exact(item, ["kind", "record"], "entry")
        : { kind: "single", record: item };
      const r = readSchedulingRecord(entry.record);
      if (entry.kind !== (r.source.sharding ? "sharded" : "single")) fail("kind");
      if (r.scene === "B" && !hasB) fail("scene: 缺少 B");
      if (ids.has(r.id) || names.has(r.name)) fail("id / name: 已存在");
      ids.add(r.id);
      names.add(r.name);
      return r;
    } catch (error) {
      throw new Error(
        `scheduling.records[${i + 1}]: ${error instanceof Error ? error.message : "无效记录"}`,
      );
    }
  });
  if (multi && !records.some((r) => r.source.sharding)) fail("scheduling.version");
  return records;
}

export function createSchedulingRecord(
  identity: Pick<SchedulingRecord, "id" | "name" | "createdAt" | "scene">,
  source: SchedulingFacts,
  rawInput: SchedulingInput,
  checkpoint: SchedulingCheckpoint | null,
): SchedulingRecord {
  const actualSource = readSchedulingFacts(source);
  const derive = deriveSchedulingSource(actualSource, null);
  const input = readSchedulingInput(rawInput, derive);
  const point = readCheckpoint(checkpoint, input, actualSource);
  const { evidence } = runSchedulingExperiment(derive, input, point);
  return readSchedulingRecord({
    ...identity,
    source: actualSource,
    input,
    rules: rules(input, actualSource),
    checkpoint: point,
    expected: evidence,
  });
}

export function reproduceSchedulingRecord(record: SchedulingRecord) {
  const source = deriveSchedulingSource(record.source, null);
  try {
    const { run, evidence } = runSchedulingExperiment(source, record.input, record.checkpoint);
    return {
      run,
      actual: evidence,
      difference: firstSchedulingDifference(record.expected, evidence),
    };
  } catch (error) {
    if (error instanceof Error && record.checkpoint && error.message.startsWith("checkpoint.")) {
      const { run, evidence } = runSchedulingExperiment(source, record.input, null);
      return {
        run,
        actual: evidence,
        difference: firstSchedulingDifference(record.expected, evidence),
      };
    }
    throw error;
  }
}
