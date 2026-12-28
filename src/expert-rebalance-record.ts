import type { EditableNode, StoredClusterNode } from "./cluster-setup.ts";
import { clusterArray, clusterFields } from "./cluster-source.ts";
import { reachesImbalance } from "./expert-heat-window.ts";
import {
  compareRebalance,
  compareRebalanceAsync,
  rebalanceGainPasses,
  rebalanceRemaining,
  rebalanceTableDifference,
  rebalanceTrigger,
} from "./expert-rebalance.ts";
import { freezeKeys, type KeyEvidence, readKeys } from "./expert-rebalance-record-keys.ts";
import {
  complete,
  freezeMetrics,
  freezeTiming,
  integer,
  lanes,
  type MetricsEvidence,
  readMetrics,
  readTiming,
  same,
  sum,
  type TimingEvidence,
} from "./expert-rebalance-record-metrics.ts";
import { batchSource, loadRebalanceFlow, readRebalanceSource } from "./expert-rebalance-source.ts";
import {
  type DecisionReason,
  type RebalanceColumn,
  type RebalanceComparison,
  type RebalanceRun,
  type RebalanceSource,
  rebalanceColumns,
} from "./expert-rebalance-types.ts";
import {
  captureExpertSetup,
  compareFields,
  openExpertSetup,
  readExpertSetup,
} from "./expert-record.ts";
import {
  type BalancePlan,
  type BalanceSource,
  type ExpertCopy,
  fixedBalancePlan,
  planWindowReplication,
  replicaWeight,
} from "./expert-replication.ts";
import { captureExpert } from "./expert-source.ts";

type Scene = "A" | "B";
export type RebalancePoint = { column: RebalanceColumn; batch: number; step: number };
export type RebalanceSetup = { scene: Scene; nodes: StoredClusterNode[]; source: RebalanceSource };

type BatchEvidence = {
  index: number;
  template: string;
  actual: MetricsEvidence;
  valid: boolean;
  window: [first: number, expires: number | null, validSamples: number, total: number];
  imbalance: [numerator: number, denominator: number] | null;
  streak: number;
  remaining: number;
  reason: DecisionReason;
  added: number[];
  removed: number[];
  trial: TimingEvidence | null;
  saving: number | null;
  effective: number | null;
  retained: TimingEvidence | null;
  realized: number | null;
};

const reasons = [
  "end",
  "static",
  "invalid",
  "period",
  "low",
  "streak",
  "cooldown",
  "same",
  "incomplete",
  "gain",
  "approved",
] as const;

type Summary = {
  total: number | null;
  versusStatic: number | null;
  batchDifferences: [improved: number, tied: number, worse: number, incomparable: number];
  worstBatch: number | null;
  reasons: number[];
  switches: number;
  addedBytes: string;
  removedBytes: string;
  unused: [unused: number, available: number];
};

type ColumnEvidence = {
  column: RebalanceColumn;
  batches: BatchEvidence[];
  summary: Summary;
  keys: KeyEvidence;
};

export type RebalanceRecord = {
  id: string;
  name: string;
  scene: Scene;
  source: RebalanceSource;
  selected: RebalancePoint | null;
  expected: ColumnEvidence[];
};
export type RebalanceArchive = { version: 1; setups: RebalanceSetup[]; records: RebalanceRecord[] };

function readScene(raw: unknown, hasB: boolean): Scene {
  if (raw !== "A" && (raw !== "B" || !hasB)) throw Error("rebalance: invalid scene");
  return raw;
}

export function captureRebalanceSetup(
  scene: Scene,
  nodes: readonly EditableNode[],
  raw: RebalanceSource,
): RebalanceSetup {
  const source = readRebalanceSource(raw);
  const stored = captureExpertSetup(scene, nodes, source.base.source);
  return { scene, nodes: stored.nodes, source };
}

export function readRebalanceSetup(raw: unknown, hasB: boolean): RebalanceSetup {
  const item = clusterFields(raw, ["scene", "nodes", "source"], "rebalance.setup");
  const scene = readScene(item.scene, hasB);
  const source = readRebalanceSource(item.source);
  const stored = readExpertSetup({ scene, nodes: item.nodes, source: source.base.source }, hasB);
  return { scene, nodes: stored.nodes, source };
}

export function openRebalanceSetup(raw: RebalanceSetup) {
  const { scene, nodes, source } = readRebalanceSetup(raw, raw.scene === "B");
  return { nodes: openExpertSetup({ scene, nodes, source: source.base.source }).nodes, source };
}

export function previewRebalanceRecord(
  nodes: readonly EditableNode[],
  current: RebalanceSource,
  history: RebalanceRecord,
): RebalanceSource {
  const target = readRebalanceSource(current);
  const source = captureExpert(nodes, target.base.source.settings);
  return loadRebalanceFlow(
    { ...target, base: { ...target.base, source } },
    readRebalanceRecord(history, history.scene === "B").source,
  );
}

function ratio(work: number[], valid: boolean): BatchEvidence["imbalance"] {
  const total = sum(work);
  return valid && total ? [work.length * Math.max(...work), total] : null;
}

function encodeCopies(copies: readonly ExpertCopy[], cards: number) {
  return copies.map(({ expert, rank }) => expert * cards + rank).sort((a, b) => a - b);
}

function compareRatio(
  left: NonNullable<BatchEvidence["imbalance"]>,
  right: NonNullable<BatchEvidence["imbalance"]>,
) {
  return BigInt(left[0]) * BigInt(right[1]) - BigInt(right[0]) * BigInt(left[1]);
}

function summarize(
  source: RebalanceSource,
  batches: BatchEvidence[],
  baseline: BatchEvidence[],
  unused: Summary["unused"],
): Summary {
  const total = batches.every(({ valid }) => valid)
    ? sum(batches.map(({ actual }) => actual.end ?? 0))
    : null;
  const staticTotal = baseline.every(({ valid }) => valid)
    ? sum(baseline.map(({ actual }) => actual.end ?? 0))
    : null;
  let worst: BatchEvidence | undefined;
  const batchDifferences: Summary["batchDifferences"] = [0, 0, 0, 0];
  const counts = reasons.map(() => 0);
  let switches = 0;
  let added = 0;
  let removed = 0;
  for (const batch of batches) {
    const { index, imbalance, reason } = batch;
    if (imbalance && (!worst?.imbalance || compareRatio(imbalance, worst.imbalance) > 0n))
      worst = batch;
    const other = baseline[index - 1];
    if (!batch.valid || !other.valid) batchDifferences[3]++;
    else {
      const difference = (other.actual.end ?? 0) - (batch.actual.end ?? 0);
      batchDifferences[difference > 0 ? 0 : difference === 0 ? 1 : 2]++;
    }
    counts[reasons.indexOf(reason)]++;
    if (reason === "approved") {
      switches++;
      added += batch.added.length;
      removed += batch.removed.length;
    }
  }
  const delta = replicaWeight(source.base.source);
  return {
    total,
    versusStatic: total === null || staticTotal === null ? null : staticTotal - total,
    batchDifferences,
    worstBatch: worst?.index ?? null,
    reasons: counts,
    switches,
    addedBytes: String(BigInt(added) * delta),
    removedBytes: String(BigInt(removed) * delta),
    unused,
  };
}

function freezeBatches(run: RebalanceRun, source: RebalanceSource) {
  return run.batches.map((batch): BatchEvidence => {
    const {
      index,
      validSamples,
      template,
      work,
      valid,
      streak,
      remaining,
      reason,
      saving,
      realized,
    } = batch;
    const cards = batch.source.source.settings.members.length;
    return {
      index,
      template,
      actual: freezeMetrics(batch.run, batch.source.source),
      valid,
      window: [
        Math.max(1, index - source.policy.window + 1),
        index > source.policy.window ? index - source.policy.window : null,
        validSamples,
        sum(batch.counts),
      ],
      imbalance: ratio(work, valid),
      streak,
      remaining,
      reason,
      added: encodeCopies(batch.added, cards),
      removed: encodeCopies(batch.removed, cards),
      trial: batch.trial ? freezeTiming(batch.trial.result) : null,
      saving,
      effective: reason === "approved" ? index + 1 : null,
      retained: batch.retained ? freezeTiming(batch.retained.result) : null,
      realized,
    };
  });
}

function freezeColumn(
  source: RebalanceSource,
  run: RebalanceRun,
  baseline: RebalanceRun,
  batches: BatchEvidence[],
  staticBatches: BatchEvidence[],
  selected: RebalancePoint | null,
): ColumnEvidence {
  const unused: Summary["unused"] = [0, 0];
  for (const batch of run.batches) {
    if (!batch.valid) continue;
    unused[0] += batch.run.shares.filter((share) => !share.primary && !share.assigned).length;
    unused[1] += batch.run.layout.copies.length;
  }
  const summary = summarize(source, batches, staticBatches, unused);
  same(
    [run.total, run.switches, run.addedBytes, run.removedBytes],
    [summary.total, summary.switches, summary.addedBytes, summary.removedBytes],
    "comparison totals",
  );
  return { column: run.column, batches, summary, keys: freezeKeys(run, baseline, selected) };
}

function freezeEvidence(comparison: RebalanceComparison, selected: RebalancePoint | null) {
  const { source, runs } = comparison;
  const all = runs.map((run) => freezeBatches(run, source));
  return runs.map((run, index) => freezeColumn(source, run, runs[0], all[index], all[0], selected));
}

export function createRebalanceRecord(
  id: string,
  name: string,
  scene: Scene,
  comparison: RebalanceComparison,
  selected: RebalancePoint | null = null,
): RebalanceRecord {
  const { source, runs } = comparison;
  same(
    runs.map(({ column, batches }) => [column, batches.length]),
    rebalanceColumns.map((column) => [column, source.sequence.length]),
    "rebalance batches",
  );
  const point = readPoint(selected, source);
  return readRebalanceRecord(
    {
      id,
      name,
      scene,
      source: comparison.source,
      selected: point,
      expected: freezeEvidence(comparison, point),
    },
    scene === "B",
  );
}

type BatchContext = { source: BalanceSource; layout: BalancePlan; actual: MetricsEvidence };

function layoutReader(source: RebalanceSource) {
  const cache = new Map<string, Omit<BatchContext, "actual">>();
  return (template: string, copies: ExpertCopy[]) => {
    const size = source.base.source.settings.members.length;
    const key = `${template}/${encodeCopies(copies, size).join(",")}`;
    let entry = cache.get(key);
    if (!entry) {
      const input = batchSource(source, template, copies);
      entry = { source: input, layout: fixedBalancePlan(input) };
      cache.set(key, entry);
    }
    return entry;
  };
}

function readPoint(raw: unknown, source: RebalanceSource): RebalancePoint | null {
  if (raw === null) return null;
  const item = clusterFields(raw, ["column", "batch", "step"], "rebalance.selected");
  const column = rebalanceColumns.find((column) => column === item.column);
  if (!column) throw Error("rebalance: invalid selected column");
  return {
    column,
    batch: integer(item.batch, "selected batch", source.sequence.length, 1),
    step: integer(item.step, "selected step"),
  };
}

function readAlternate(raw: unknown, context: Omit<BatchContext, "actual">) {
  return readTiming(
    clusterFields(raw, ["end", "blockers", "rows"], "rebalance alternate result"),
    context.source.source,
    context.layout,
  );
}

function readColumn(
  raw: unknown,
  source: RebalanceSource,
  column: RebalanceColumn,
  readLayout: ReturnType<typeof layoutReader>,
  staticColumn: { evidence: ColumnEvidence; contexts: BatchContext[] } | undefined,
  selected: RebalancePoint | null,
) {
  const item = clusterFields(raw, ["column", "batches", "summary", "keys"], "rebalance column");
  same(item.column, column, "column order");
  const { window, threshold, cooldown, minGain } = source.policy;
  const base = source.base.source;
  const cards = base.settings.members.length;
  let copies = source.base.copies;
  let priorCopies: ExpertCopy[] | null = null;
  let lastApproval: number | null = null;
  let streak = 0;
  const contexts: BatchContext[] = [];
  const windowFacts: { valid: boolean; heat: number[] }[] = [];
  const unused: Summary["unused"] = [0, 0];
  const batches = Array.from(
    clusterArray(item.batches, source.sequence.length, source.sequence.length, "rebalance batches"),
    (raw, offset): BatchEvidence => {
      const index = offset + 1;
      const template = source.sequence[offset];
      const value = clusterFields(
        raw,
        [
          "index",
          "template",
          "actual",
          "valid",
          "window",
          "imbalance",
          "streak",
          "remaining",
          "reason",
          "added",
          "removed",
          "trial",
          "saving",
          "effective",
          "retained",
          "realized",
        ],
        "rebalance batch",
      );
      same([value.index, value.template], [index, template], "batch coordinates");
      const context = readLayout(template, copies);
      const actualSource = context.source.source;
      const {
        facts: actual,
        heat,
        work,
        unused: idle,
      } = readMetrics(value.actual, actualSource, context.layout);
      contexts.push({ ...context, actual });
      const valid = complete(actual);
      if (valid) {
        unused[0] += idle;
        unused[1] += copies.length;
      }
      windowFacts.push({ valid, heat });
      const first = Math.max(1, index - window + 1);
      const samples = windowFacts.slice(first - 1).filter((sample) => sample.valid);
      const counts = heat.map((_, expert) => sum(samples.map((sample) => sample.heat[expert])));
      const boundary: BatchEvidence["window"] = [
        first,
        index > window ? index - window : null,
        samples.length,
        sum(counts),
      ];
      const imbalance = ratio(work, valid);
      const high = reachesImbalance(valid, work, threshold);
      streak = high ? streak + 1 : 0;
      const checkedStreak = streak;
      const remaining =
        column === "guarded" ? rebalanceRemaining(index, cooldown, lastApproval) : 0;
      same(
        [value.valid, value.window, value.imbalance, value.streak, value.remaining],
        [valid, boundary, imbalance, streak, remaining],
        "window, imbalance or decision counters",
      );

      let retained: TimingEvidence | null = null;
      let realized: number | null = null;
      if (priorCopies) {
        retained = readAlternate(value.retained, readLayout(template, priorCopies));
        if (valid && complete(retained) && retained.end !== null && actual.end !== null)
          realized = retained.end - actual.end;
      } else same(value.retained, null, "unapproved retained evaluation");
      priorCopies = null;
      same(value.realized, realized, "realized saving");

      let reason = rebalanceTrigger(
        column,
        source.policy,
        { index, valid, high, streak, remaining },
        index === source.sequence.length,
      );
      let added: number[] = [];
      let removed: number[] = [];
      let trial: TimingEvidence | null = null;
      let saving: number | null = null;
      let effective: number | null = null;
      if (reason === null) {
        // Candidate scoring uses only the validated, current window. No request execution is needed.
        const candidate = planWindowReplication(actualSource, source.base.budget, counts);
        const changes = rebalanceTableDifference(copies, candidate.copies);
        added = encodeCopies(changes.added, cards);
        removed = encodeCopies(changes.removed, cards);
        if (!added.length && !removed.length) reason = "same";
        else {
          trial = readAlternate(value.trial, readLayout(template, candidate.copies));
          if (!complete(trial) || trial.end === null || actual.end === null) reason = "incomplete";
          else {
            saving = actual.end - trial.end;
            if (column === "guarded" && !rebalanceGainPasses(saving, actual.end, minGain))
              reason = "gain";
            else {
              reason = "approved";
              effective = index + 1;
              lastApproval = index;
              priorCopies = copies;
              copies = candidate.copies;
              if (column === "guarded") streak = 0;
            }
          }
        }
      }
      same(
        [value.reason, value.added, value.removed, value.saving, value.effective],
        [reason, added, removed, saving, effective],
        "layout difference, reason or approval order",
      );
      if (trial === null) same(value.trial, null, "unexpected candidate replay");
      return {
        index,
        template,
        actual,
        valid,
        window: boundary,
        imbalance,
        streak: checkedStreak,
        remaining,
        reason,
        added,
        removed,
        trial,
        saving,
        effective,
        retained,
        realized,
      };
    },
  );
  const { worstBatch, ...checks } = summarize(
    source,
    batches,
    staticColumn?.evidence.batches ?? batches,
    unused,
  );
  const rawSummary = clusterFields(
    item.summary,
    ["worstBatch", ...Object.keys(checks)],
    "rebalance summary",
  );
  for (const [key, expected] of Object.entries(checks))
    same(rawSummary[key], expected, `summary.${key}`);
  const observed =
    rawSummary.worstBatch === null
      ? null
      : integer(rawSummary.worstBatch, "worst batch", batches.length, 1);
  if (worstBatch === null) same(observed, null, "worst batch presence");
  else {
    const best = batches[worstBatch - 1].imbalance;
    const score = observed === null ? null : batches[observed - 1].imbalance;
    if (!best || !score || compareRatio(best, score) !== 0n)
      throw Error("rebalance: worst batch does not attain the maximum");
  }
  const keys = readKeys(
    item.keys,
    batches,
    contexts,
    staticColumn?.contexts,
    selected?.column === column ? selected : null,
  );
  return {
    evidence: { column, batches, summary: { ...checks, worstBatch: observed }, keys },
    contexts,
  };
}

export function readRebalanceRecord(raw: unknown, hasB: boolean): RebalanceRecord {
  const item = clusterFields(
    raw,
    ["id", "name", "scene", "source", "selected", "expected"],
    "rebalance record",
  );
  if (
    typeof item.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(item.id) ||
    typeof item.name !== "string"
  )
    throw Error("rebalance: invalid record ID or name");
  const name = item.name.trim();
  if (!name || name.length > 64) throw Error("rebalance: invalid record name");
  const scene = readScene(item.scene, hasB);
  const source = readRebalanceSource(item.source);
  const selected = readPoint(item.selected, source);
  const columns = clusterArray(
    item.expected,
    rebalanceColumns.length,
    rebalanceColumns.length,
    "rebalance columns",
  );
  const readLayout = layoutReader(source);
  const baseline = readColumn(columns[0], source, "static", readLayout, undefined, selected);
  const expected = [
    baseline.evidence,
    ...rebalanceColumns
      .slice(1)
      .map(
        (column, index) =>
          readColumn(columns[index + 1], source, column, readLayout, baseline, selected).evidence,
      ),
  ];
  return { id: item.id, name, scene, source, selected, expected };
}

export function readRebalanceArchive(raw: unknown, hasB: boolean): RebalanceArchive {
  const item = clusterFields(raw, ["version", "setups", "records"], "rebalance archive");
  if (item.version !== 1) throw Error("rebalance: unknown archive version");
  const setups = Array.from(clusterArray(item.setups, 0, 2, "rebalance setups"), (raw) =>
    readRebalanceSetup(raw, hasB),
  );
  const records = Array.from(clusterArray(item.records, 0, 2, "rebalance records"), (raw) =>
    readRebalanceRecord(raw, hasB),
  );
  if (
    (!setups.length && !records.length) ||
    new Set(setups.map((item) => item.scene)).size !== setups.length ||
    new Set(records.map((item) => item.id)).size !== records.length
  )
    throw Error("rebalance: empty or duplicate archive");
  return { version: 1, setups, records };
}

function verifyEvidence(
  saved: RebalanceRecord,
  computed: RebalanceComparison,
  actual: ColumnEvidence[],
) {
  const differences = actual.flatMap(({ column, summary, batches, keys }, i) => {
    const expected = saved.expected[i];
    const root = `${saved.id}.expected[${column}]`;
    const diffs = batches.flatMap((batch, index) => {
      const path = `${root}.batches[${batch.index}:${batch.template}]`;
      return compareFields(expected.batches[index], batch, path).map((difference) => {
        const row = difference.path.match(/\.rows\[(\d+)\](?:\[3\]\[(\d+)\])?/);
        const rank = difference.path.match(/\.ranks\[(\d+)\]/)?.[1];
        const share = difference.path.match(/\.(?:assigned|computed|delivered)\[(\d+)\]/)?.[1];
        const direction = difference.path.match(/\.directions\[(\d+)\]/)?.[1];
        const computedBatch = computed.runs[i].batches[index];
        const source = computedBatch.source.source;
        const holder = share === undefined ? undefined : computedBatch.run.shares[Number(share)];
        const lane =
          direction === undefined
            ? undefined
            : (batch.actual.directions[Number(direction)]?.[0] ??
              expected.batches[index].actual.directions[Number(direction)]?.[0]);
        const identity = lane === undefined ? undefined : lanes(source)[lane];
        return {
          ...difference,
          column,
          batch: batch.index,
          template: batch.template,
          row: row ? source.settings.requests[Number(row[1])]?.id : undefined,
          position: row?.[2] === undefined ? undefined : Number(row[2]) + 1,
          expert: holder?.expert,
          rank: rank === undefined ? holder?.rank : Number(rank),
          direction: identity?.direction,
          phase: identity?.phase,
        };
      });
    });
    return [
      ...diffs,
      ...compareFields(expected.summary, summary, `${root}.summary`).map((difference) => {
        const batch =
          difference.path.endsWith(".worstBatch") && typeof difference.actual === "number"
            ? difference.actual
            : undefined;
        return {
          ...difference,
          column,
          batch,
          template: batch === undefined ? undefined : saved.source.sequence[batch - 1],
        };
      }),
      ...compareFields(expected.keys, keys, `${root}.keys`).map((difference) => {
        const key = difference.path.slice(`${root}.keys.`.length).split(".")[0];
        const savedKeys = expected.keys;
        const winner = keys.winner ?? savedKeys.winner;
        const packet = keys.packet ?? savedKeys.packet;
        const delivery = keys.delivery ?? savedKeys.delivery;
        const point =
          key === "winner"
            ? difference.path.includes(".baseline.")
              ? winner?.baseline.point
              : winner?.actual.point
            : undefined;
        const batch =
          key === "winner"
            ? winner?.batch
            : key === "packet"
              ? packet?.batch
              : key === "selected"
                ? saved.selected?.batch
                : key === "delivery"
                  ? delivery?.batch
                  : key === "failure"
                    ? (keys.failure ?? savedKeys.failure)?.batch
                    : key === "switch" || key === "rejection"
                      ? (keys[key] ?? savedKeys[key] ?? undefined)
                      : undefined;
        return {
          ...difference,
          column,
          batch,
          template: batch === undefined ? undefined : saved.source.sequence[batch - 1],
          row: point?.request,
          position: point?.token,
          layer: point?.layer ?? (key === "packet" ? packet?.layer : undefined),
          choice: point?.choice,
          direction: key === "packet" ? packet?.direction : undefined,
          rank: point?.owner ?? (key === "packet" ? packet?.sender : undefined),
        };
      }),
    ];
  });
  return {
    status: differences.length ? ("different" as const) : ("consistent" as const),
    firstDifference: differences[0] ?? null,
    differences,
    differenceCount: differences.length,
    computed,
  };
}

function unavailable(error: unknown) {
  return {
    status: "unavailable" as const,
    reason: error instanceof Error ? error.message : String(error),
    firstDifference: null,
    differences: [],
    differenceCount: 0,
    computed: null,
  };
}

export function verifyRebalanceRecord(raw: RebalanceRecord) {
  try {
    const saved = readRebalanceRecord(raw, raw.scene === "B");
    const computed = compareRebalance(saved.source);
    return verifyEvidence(saved, computed, freezeEvidence(computed, saved.selected));
  } catch (error) {
    return unavailable(error);
  }
}

export async function verifyRebalanceRecordAsync(raw: RebalanceRecord, cancelled: () => boolean) {
  function check() {
    if (cancelled()) throw new DOMException("Rebalance replay cancelled", "AbortError");
  }
  try {
    check();
    const saved = readRebalanceRecord(raw, raw.scene === "B");
    const computed = await compareRebalanceAsync(saved.source, cancelled);
    if (!computed) throw new DOMException("Rebalance replay cancelled", "AbortError");
    const { source, runs } = computed;
    const staticBatches = freezeBatches(runs[0], source);
    const actual: ColumnEvidence[] = [];
    for (const [index, run] of runs.entries()) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      check();
      const batches = index === 0 ? staticBatches : freezeBatches(run, source);
      actual.push(freezeColumn(source, run, runs[0], batches, staticBatches, saved.selected));
    }
    check();
    return verifyEvidence(saved, computed, actual);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return unavailable(error);
  }
}
