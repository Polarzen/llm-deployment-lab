import type { EditableNode, StoredClusterNode } from "./cluster-setup.ts";
import { clusterArray, clusterFields } from "./cluster-source.ts";
import { reachesImbalance, updateHeatWindow } from "./expert-heat-window.ts";
import { compareMigration, compareMigrationAsync } from "./expert-migration.ts";
import {
  type ActionEvidence,
  encodeCopies,
  freezeAction,
  readAction,
  readDecimal,
} from "./expert-migration-record-action.ts";
import { loadMigrationFlow, readMigrationSource } from "./expert-migration-source.ts";
import {
  type MigrationBatch,
  type MigrationColumn,
  type MigrationComparison,
  type MigrationPoint,
  type MigrationRun,
  type MigrationSource,
  migrationColumns,
} from "./expert-migration-types.ts";
import { migrationAction } from "./expert-migration-wire.ts";
import {
  rebalanceGainPasses,
  rebalanceRemaining,
  rebalanceTableDifference,
  rebalanceTrigger,
} from "./expert-rebalance.ts";
import {
  complete,
  freezeMetrics,
  freezeTiming,
  integer,
  type MetricsEvidence,
  readMetrics,
  readTiming,
  same,
  sum,
  type TimingEvidence,
} from "./expert-rebalance-record-metrics.ts";
import { batchSource } from "./expert-rebalance-source.ts";
import type { DecisionReason } from "./expert-rebalance-types.ts";
import {
  captureExpertSetup,
  compareFields,
  openExpertSetup,
  readExpertSetup,
} from "./expert-record.ts";
import {
  type ExpertCopy,
  fixedBalancePlan,
  planWindowReplication,
  replicaWeight,
} from "./expert-replication.ts";
import { captureExpert } from "./expert-source.ts";

export type { MigrationPoint } from "./expert-migration-types.ts";

type Scene = "A" | "B";
export type MigrationSetup = { scene: Scene; nodes: StoredClusterNode[]; source: MigrationSource };

type BatchEvidence = {
  index: number;
  template: string;
  actual: MetricsEvidence;
  valid: boolean;
  work: number[];
  window: [first: number, expires: number | null, valid: number, contributions: number];
  imbalance: [numerator: number, denominator: number] | null;
  streak: number;
  remaining: number;
  reason: DecisionReason;
  added: number[];
  removed: number[];
  trial: TimingEvidence | null;
  saving: number | null;
  retained: TimingEvidence | null;
  realized: number | null;
  net: string | null;
  effective: number | null;
  start: string;
  service: string;
  end: string;
  action: ActionEvidence;
};

type Summary = {
  comparable: boolean;
  service: string;
  downtime: string;
  total: string;
  switches: number;
  attempts: number;
  rolledBack: number;
  failed: number;
  forwardBytes: string;
  recoveryBytes: string;
  packets: string;
  versusStatic: string | null;
  idealSaving: string | null;
  serviceVsIdeal: string | null;
  worstBatch: number | null;
};

type Keys = {
  commit: number | null;
  rejection: number | null;
  interruption: { batch: number; phase: "forward"; step: string } | null;
  recovery: {
    batch: number;
    transfer: number;
    direction: string;
    packet: string;
    start: string;
  } | null;
  delivery: { batch: number; request: string; position: number; step: string } | null;
  selected: (MigrationPoint & { direction: string; start: string; end: string }) | null;
};

type ColumnEvidence = {
  column: MigrationColumn;
  batches: BatchEvidence[];
  summary: Summary;
  keys: Keys;
};
export type MigrationRecord = {
  id: string;
  name: string;
  scene: Scene;
  source: MigrationSource;
  selected: MigrationPoint | null;
  expected: ColumnEvidence[];
};
export type MigrationArchive = { version: 1; setups: MigrationSetup[]; records: MigrationRecord[] };

function readScene(value: unknown, hasB: boolean): Scene {
  if (value !== "A" && (value !== "B" || !hasB)) throw Error("migration: invalid scene");
  return value;
}

export function captureMigrationSetup(
  scene: Scene,
  nodes: readonly EditableNode[],
  raw: MigrationSource,
): MigrationSetup {
  const source = readMigrationSource(raw);
  const setup = captureExpertSetup(scene, nodes, source.flow.base.source);
  return { scene, nodes: setup.nodes, source };
}

export function readMigrationSetup(raw: unknown, hasB: boolean): MigrationSetup {
  const item = clusterFields(raw, ["scene", "nodes", "source"], "migration.setup");
  const scene = readScene(item.scene, hasB);
  const source = readMigrationSource(item.source);
  const setup = readExpertSetup(
    { scene, nodes: item.nodes, source: source.flow.base.source },
    hasB,
  );
  return { scene, nodes: setup.nodes, source };
}

export function openMigrationSetup(raw: MigrationSetup): {
  nodes: EditableNode[];
  source: MigrationSource;
};
export function openMigrationSetup(
  scene: Scene,
  nodes: readonly EditableNode[],
  source: MigrationSource,
): { nodes: EditableNode[]; source: MigrationSource };
export function openMigrationSetup(
  raw: MigrationSetup | Scene,
  nodes?: readonly EditableNode[],
  source?: MigrationSource,
) {
  const setup =
    typeof raw === "string"
      ? captureMigrationSetup(raw, nodes ?? [], readMigrationSource(source))
      : readMigrationSetup(raw, raw.scene === "B");
  const opened = openExpertSetup({
    scene: setup.scene,
    nodes: setup.nodes,
    source: setup.source.flow.base.source,
  });
  return { nodes: opened.nodes, source: setup.source };
}

export function previewMigrationRecord(
  nodes: readonly EditableNode[],
  current: MigrationSource,
  history: MigrationRecord,
): MigrationSource {
  const target = readMigrationSource(current);
  const flow = target.flow;
  const source = captureExpert(nodes, flow.base.source.settings);
  return loadMigrationFlow(
    { ...target, flow: { ...flow, base: { ...flow.base, source } } },
    readMigrationRecord(history, history.scene === "B").source,
  );
}

function imbalance(work: number[], valid: boolean): BatchEvidence["imbalance"] {
  const total = sum(work);
  return valid && total > 0 ? [work.length * Math.max(...work), total] : null;
}

function compareRatio(
  [a, b]: NonNullable<BatchEvidence["imbalance"]>,
  [c, d]: NonNullable<BatchEvidence["imbalance"]>,
) {
  return BigInt(a) * BigInt(d) - BigInt(c) * BigInt(b);
}

function changesTable({ status }: Pick<ActionEvidence, "status">) {
  return status === "ideal" || status === "committed";
}

function windowEvidence(
  index: number,
  size: number,
  valid: number,
  counts: readonly number[],
): BatchEvidence["window"] {
  return [Math.max(1, index - size + 1), index > size ? index - size : null, valid, sum(counts)];
}

function netSaving(realized: number | null, previous: BatchEvidence | undefined) {
  return realized === null
    ? null
    : String(BigInt(realized) - BigInt(previous?.action.downtime ?? 0));
}

function freezeBatch(
  batch: MigrationBatch,
  source: MigrationSource,
  previous: BatchEvidence | undefined,
): BatchEvidence {
  const { index, template, run, valid, work, streak, remaining, reason, saving, realized } = batch;
  const cards = source.flow.base.source.settings.members.length;
  const action = freezeAction(batch.action);
  return {
    index,
    template,
    actual: freezeMetrics(run, batch.source.source),
    valid,
    work,
    window: windowEvidence(index, source.flow.policy.window, batch.validSamples, batch.counts),
    imbalance: imbalance(work, valid),
    streak,
    remaining,
    reason,
    added: encodeCopies(batch.added, cards),
    removed: encodeCopies(batch.removed, cards),
    trial: batch.trial ? freezeTiming(batch.trial.result) : null,
    saving,
    retained: batch.retained ? freezeTiming(batch.retained.result) : null,
    realized,
    net: netSaving(realized, previous),
    effective: changesTable(action) ? index + 1 : null,
    start: String(batch.start),
    service: String(batch.service),
    end: String(batch.end),
    action,
  };
}

function summarize(
  batches: BatchEvidence[],
  length: number,
  baseline?: Summary,
  ideal?: Summary,
): Summary {
  let service = 0n;
  let downtime = 0n;
  let switches = 0;
  let attempts = 0;
  let rolledBack = 0;
  let failed = 0;
  let forwardBytes = 0n;
  let recoveryBytes = 0n;
  let packets = 0n;
  let worst: BatchEvidence | undefined;
  for (const batch of batches) {
    const { action, imbalance: ratio } = batch;
    service += BigInt(batch.service);
    downtime += BigInt(action.downtime);
    switches += Number(changesTable(action));
    attempts += Number(
      action.status === "committed" ||
        action.status === "rolled-back" ||
        action.status === "failed",
    );
    rolledBack += Number(action.status === "rolled-back");
    failed += Number(action.status === "failed");
    forwardBytes += BigInt(action.forward.sent);
    recoveryBytes += BigInt(action.recovery.sent);
    packets += BigInt(action.forward.packets) + BigInt(action.recovery.packets);
    if (ratio && (!worst?.imbalance || compareRatio(ratio, worst.imbalance) > 0n)) worst = batch;
  }
  const total = service + downtime;
  const comparable =
    batches.length === length && batches.every(({ valid }) => valid) && failed === 0;
  return {
    comparable,
    service: String(service),
    downtime: String(downtime),
    total: String(total),
    switches,
    attempts,
    rolledBack,
    failed,
    forwardBytes: String(forwardBytes),
    recoveryBytes: String(recoveryBytes),
    packets: String(packets),
    versusStatic:
      comparable && (baseline?.comparable ?? true)
        ? String(BigInt(baseline?.total ?? total) - total)
        : null,
    idealSaving:
      comparable && baseline?.comparable && (ideal?.comparable ?? true)
        ? String(BigInt(baseline.total) - BigInt(ideal?.total ?? total))
        : null,
    serviceVsIdeal:
      comparable && baseline?.comparable && (ideal?.comparable ?? true)
        ? String(service - BigInt(ideal?.service ?? service))
        : null,
    worstBatch: worst?.index ?? null,
  };
}

function freezeKeys(
  source: MigrationSource,
  batches: BatchEvidence[],
  selected: MigrationPoint | null,
): Keys {
  const keys: Keys = {
    commit: null,
    rejection: null,
    interruption: null,
    recovery: null,
    delivery: null,
    selected: null,
  };
  for (const batch of batches) {
    const { index, action } = batch;
    const boundary = BigInt(batch.start) + BigInt(batch.service);
    if (keys.commit === null && changesTable(action)) keys.commit = index;
    if (
      keys.rejection === null &&
      (["capacity", "no-source", "no-recovery", "cost"].some(
        (status) => status === action.status,
      ) ||
        batch.reason === "gain" ||
        batch.reason === "incomplete")
    )
      keys.rejection = index;
    if (keys.interruption === null && action.forward.interrupted) {
      keys.interruption = {
        batch: index,
        phase: "forward",
        step: String(boundary + BigInt(action.forward.elapsed)),
      };
    }
    if (
      keys.recovery === null &&
      action.recovery.transfers.length &&
      BigInt(action.recovery.elapsed) > 0n
    ) {
      const first = action.recovery.transfers[0];
      keys.recovery = {
        batch: index,
        transfer: 1,
        direction: first[3],
        packet: "1",
        start: String(boundary + BigInt(action.forward.elapsed) + BigInt(first[4])),
      };
    }
    const template = source.flow.templates.find(({ id }) => id === batch.template);
    for (const [row, item] of batch.actual.rows.entries()) {
      const output = item[3].at(-1);
      if (output === undefined) continue;
      const step = BigInt(batch.start) + BigInt(output);
      if (keys.delivery === null || step > BigInt(keys.delivery.step)) {
        const request = template?.requests[row].id;
        if (request === undefined) throw Error("migration: missing delivery row");
        keys.delivery = { batch: index, request, position: item[3].length, step: String(step) };
      }
    }
    if (selected?.batch === index) {
      const transfer = action[selected.phase].transfers[selected.transfer - 1];
      if (!transfer || BigInt(selected.packet) > BigInt(transfer[10]))
        throw Error("migration: selected packet does not exist");
      const [, , , direction, start, , bandwidth, latency, bytes, packet] = transfer;
      const offset = BigInt(selected.packet) - 1n;
      const remaining = BigInt(bytes) - offset * BigInt(packet);
      const size = remaining < BigInt(packet) ? remaining : BigInt(packet);
      const bw = BigInt(bandwidth);
      const local = BigInt(start) + offset * (BigInt(latency) + (BigInt(packet) + bw - 1n) / bw);
      const packetStart =
        boundary + local + (selected.phase === "recovery" ? BigInt(action.forward.elapsed) : 0n);
      const packetEnd = packetStart + BigInt(latency) + (size + bw - 1n) / bw;
      keys.selected = {
        ...selected,
        direction,
        start: String(packetStart),
        end: String(packetEnd),
      };
    }
  }
  if (selected && !keys.selected) throw Error("migration: selected batch was not executed");
  return keys;
}

function readPoint(raw: unknown, source: MigrationSource): MigrationPoint | null {
  if (raw === null) return null;
  const item = clusterFields(
    raw,
    ["column", "batch", "phase", "transfer", "packet"],
    "migration.selected",
  );
  const column = migrationColumns.find((column) => column === item.column);
  if (!column || (item.phase !== "forward" && item.phase !== "recovery"))
    throw Error("migration: invalid selected column or phase");
  const packet = readDecimal(
    item.packet,
    replicaWeight(source.flow.base.source),
    "selected packet",
  );
  if (packet === "0") throw Error("migration: selected packet must be positive");
  return {
    column,
    batch: integer(item.batch, "selected batch", source.flow.sequence.length, 1),
    phase: item.phase,
    transfer: integer(item.transfer, "selected transfer", 64, 1),
    packet,
  };
}

type References = { baseline?: Summary; ideal?: Summary };

function freezeColumn(
  source: MigrationSource,
  run: MigrationRun,
  selected: MigrationPoint | null,
  { baseline, ideal }: References,
): ColumnEvidence {
  if (
    run.batches.length !== source.flow.sequence.length &&
    run.batches.at(-1)?.action.status !== "failed"
  )
    throw Error("migration: incomplete comparison prefix");
  const batches: BatchEvidence[] = [];
  for (const batch of run.batches) batches.push(freezeBatch(batch, source, batches.at(-1)));
  const summary = summarize(batches, source.flow.sequence.length, baseline, ideal);
  same(
    [run.comparable, String(run.service), String(run.downtime), String(run.total), run.switches],
    [summary.comparable, summary.service, summary.downtime, summary.total, summary.switches],
    "migration comparison totals",
  );
  return {
    column: run.column,
    batches,
    summary,
    keys: freezeKeys(source, batches, selected?.column === run.column ? selected : null),
  };
}

function freezeEvidence({ source, runs }: MigrationComparison, selected: MigrationPoint | null) {
  const expected: ColumnEvidence[] = [];
  for (const run of runs)
    expected.push(
      freezeColumn(source, run, selected, {
        baseline: expected[0]?.summary,
        ideal: expected[1]?.summary,
      }),
    );
  return expected;
}

export function createMigrationRecord(
  id: string,
  name: string,
  scene: Scene,
  comparison: MigrationComparison,
  selected: MigrationPoint | null = null,
): MigrationRecord {
  const source = readMigrationSource(comparison.source);
  same(
    comparison.runs.map(({ column }) => column),
    migrationColumns,
    "migration columns",
  );
  const point = readPoint(selected, source);
  return readMigrationRecord(
    { id, name, scene, source, selected: point, expected: freezeEvidence(comparison, point) },
    scene === "B",
  );
}

function layoutReader(source: MigrationSource) {
  const cache = new Map<
    string,
    { source: ReturnType<typeof batchSource>; layout: ReturnType<typeof fixedBalancePlan> }
  >();
  const cards = source.flow.base.source.settings.members.length;
  return (template: string, copies: ExpertCopy[]) => {
    const key = `${template}/${encodeCopies(copies, cards).join(",")}`;
    let found = cache.get(key);
    if (!found) {
      const input = batchSource(source.flow, template, copies);
      found = { source: input, layout: fixedBalancePlan(input) };
      cache.set(key, found);
    }
    return found;
  };
}

type BatchLayout = ReturnType<ReturnType<typeof layoutReader>>;

function checkOutputTiming(timing: TimingEvidence, { source: input, layout }: BatchLayout) {
  const { settings, model } = input.source;
  const minimumMultiplier = Math.min(...settings.members.map(({ multiplier }) => multiplier));
  for (const [index, [start, , , outputs]] of timing.rows.entries()) {
    if (start === null) continue;
    const home = layout.plan.requests[index].home;
    const multiplier = settings.members[home].multiplier;
    // Every output must traverse its local shared work, expert compute and merge in sequence.
    const minimum =
      model.definition.layers * settings.common * multiplier +
      settings.layers.length * (settings.compute * minimumMultiplier + settings.merge * multiplier);
    let prior = start;
    for (const output of outputs) {
      if (output - prior < minimum) throw Error("migration: output below service time lower bound");
      prior = output;
    }
  }
}

function readAlternate(raw: unknown, context: BatchLayout) {
  const timing = readTiming(
    clusterFields(raw, ["end", "blockers", "rows"], "migration alternate timing"),
    context.source.source,
    context.layout,
  );
  checkOutputTiming(timing, context);
  return timing;
}

const batchFields = [
  "index",
  "template",
  "actual",
  "valid",
  "work",
  "window",
  "imbalance",
  "streak",
  "remaining",
  "reason",
  "added",
  "removed",
  "trial",
  "saving",
  "retained",
  "realized",
  "net",
  "effective",
  "start",
  "service",
  "end",
  "action",
];

function readColumn(
  raw: unknown,
  source: MigrationSource,
  column: MigrationColumn,
  readLayout: ReturnType<typeof layoutReader>,
  selected: MigrationPoint | null,
  { baseline, ideal }: References,
): ColumnEvidence {
  const item = clusterFields(raw, ["column", "batches", "summary", "keys"], "migration column");
  same(item.column, column, "migration column order");
  const { base, policy, sequence } = source.flow;
  const cards = base.source.settings.members.length;
  const driver = column === "static" ? "static" : source.driver;
  let copies = base.copies;
  let priorCopies: ExpertCopy[] | null = null;
  let lastCommit: number | null = null;
  let lastEnd = 0n;
  let streak = 0;
  let window = { counts: base.heat.counts.map(() => 0), validSamples: 0 };
  const samples: { valid: boolean; heat: number[] }[] = [];
  const batches: BatchEvidence[] = [];
  for (const [offset, rawBatch] of clusterArray(
    item.batches,
    1,
    sequence.length,
    "migration batches",
  ).entries()) {
    const index = offset + 1;
    const template = sequence[offset];
    const previous = batches.at(-1);
    if (previous?.action.status === "failed")
      throw Error("migration: service after failed recovery");
    const value = clusterFields(rawBatch, batchFields, `migration batch ${index}`);
    same([value.index, value.template], [index, template], "migration batch coordinates");
    const context = readLayout(template, copies);
    const {
      facts: actual,
      heat,
      work,
    } = readMetrics(value.actual, context.source.source, context.layout);
    checkOutputTiming(actual, context);
    const valid = complete(actual);
    const sample = { valid, heat };
    window = updateHeatWindow(window, sample, samples[offset - policy.window]);
    samples.push(sample);
    const windowFacts = windowEvidence(index, policy.window, window.validSamples, window.counts);
    const ratio = imbalance(work, valid);
    const high = reachesImbalance(valid, work, policy.threshold);
    streak = high ? streak + 1 : 0;
    const checkedStreak = streak;
    const remaining =
      driver === "guarded" ? rebalanceRemaining(index, policy.cooldown, lastCommit) : 0;
    same(
      [value.valid, value.work, value.window, value.imbalance, value.streak, value.remaining],
      [valid, work, windowFacts, ratio, streak, remaining],
      "migration service, window or decision counters",
    );
    let retained: TimingEvidence | null = null;
    let realized: number | null = null;
    if (priorCopies) {
      retained = readAlternate(value.retained, readLayout(template, priorCopies));
      if (valid && complete(retained) && retained.end !== null && actual.end !== null)
        realized = retained.end - actual.end;
    } else same(value.retained, null, "migration retained timing without commit");
    priorCopies = null;
    const net = netSaving(realized, previous);
    same([value.realized, value.net], [realized, net], "migration realized difference");

    let reason = rebalanceTrigger(
      driver,
      policy,
      { index, valid, high, streak, remaining },
      index === sequence.length,
    );
    let candidate = copies;
    let added: ExpertCopy[] = [];
    let removed: ExpertCopy[] = [];
    let trial: TimingEvidence | null = null;
    let saving: number | null = null;
    if (reason === null) {
      candidate = planWindowReplication(context.source.source, base.budget, window.counts).copies;
      ({ added, removed } = rebalanceTableDifference(copies, candidate));
      if (!added.length && !removed.length) reason = "same";
      else {
        trial = readAlternate(value.trial, readLayout(template, candidate));
        if (!complete(trial) || trial.end === null || actual.end === null) reason = "incomplete";
        else {
          saving = actual.end - trial.end;
          reason =
            driver === "guarded" && !rebalanceGainPasses(saving, actual.end, policy.minGain)
              ? "gain"
              : "approved";
        }
      }
    }
    if (trial === null) same(value.trial, null, "migration unexpected trial");
    const addCodes = encodeCopies(added, cards);
    const removeCodes = encodeCopies(removed, cards);
    same(
      [value.reason, value.added, value.removed, value.saving],
      [reason, addCodes, removeCodes, saving],
      "migration decision and copy difference",
    );
    const action = readAction(
      value.action,
      migrationAction(source, column, { index, reason, added, removed, saving }, copies),
    );
    let effective: number | null = null;
    if (changesTable(action)) {
      effective = index + 1;
      priorCopies = copies;
      copies = candidate;
      lastCommit = index;
      if (driver === "guarded") streak = 0;
    }
    same(value.effective, effective, "migration effective batch");

    const start = String(lastEnd);
    const service = BigInt(actual.end ?? 0);
    lastEnd += service + BigInt(action.downtime);
    const end = String(lastEnd);
    same(
      [value.start, value.service, value.end],
      [start, String(service), end],
      "migration batch clock",
    );
    batches.push({
      index,
      template,
      actual,
      valid,
      work,
      window: windowFacts,
      imbalance: ratio,
      streak: checkedStreak,
      remaining,
      reason,
      added: addCodes,
      removed: removeCodes,
      trial,
      saving,
      retained,
      realized,
      net,
      effective,
      start,
      service: String(service),
      end,
      action,
    });
  }
  if (batches.length !== sequence.length && batches.at(-1)?.action.status !== "failed")
    throw Error("migration: incomplete comparison prefix");
  const { worstBatch, ...checks } = summarize(batches, sequence.length, baseline, ideal);
  const rawSummary = clusterFields(
    item.summary,
    ["worstBatch", ...Object.keys(checks)],
    "migration summary",
  );
  for (const [key, value] of Object.entries(checks))
    same(rawSummary[key], value, `migration summary.${key}`);
  const observed =
    rawSummary.worstBatch === null
      ? null
      : integer(rawSummary.worstBatch, "worst batch", batches.length, 1);
  const worst = worstBatch === null ? null : batches[worstBatch - 1].imbalance;
  const score = observed === null ? null : batches[observed - 1].imbalance;
  if (worst === null) same(observed, null, "migration worst batch presence");
  else if (score === null || compareRatio(worst, score) !== 0n)
    throw Error("migration: worst batch does not attain the maximum");
  const keys = freezeKeys(source, batches, selected?.column === column ? selected : null);
  same(item.keys, keys, "migration landmarks");
  return { column, batches, summary: { ...checks, worstBatch: observed }, keys };
}

export function readMigrationRecord(raw: unknown, hasB: boolean): MigrationRecord {
  const item = clusterFields(
    raw,
    ["id", "name", "scene", "source", "selected", "expected"],
    "migration record",
  );
  if (
    typeof item.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(item.id) ||
    typeof item.name !== "string"
  )
    throw Error("migration: invalid record ID or name");
  const name = item.name.trim();
  if (!name || name.length > 64 || !name.isWellFormed())
    throw Error("migration: invalid record name");
  const scene = readScene(item.scene, hasB);
  const source = readMigrationSource(item.source);
  const selected = readPoint(item.selected, source);
  const columns = clusterArray(
    item.expected,
    migrationColumns.length,
    migrationColumns.length,
    "migration columns",
  );
  const readLayout = layoutReader(source);
  const expected: ColumnEvidence[] = [];
  for (const [index, column] of migrationColumns.entries())
    expected.push(
      readColumn(columns[index], source, column, readLayout, selected, {
        baseline: expected[0]?.summary,
        ideal: expected[1]?.summary,
      }),
    );
  return { id: item.id, name, scene, source, selected, expected };
}

export function readMigrationArchive(raw: unknown, hasB: boolean): MigrationArchive {
  const item = clusterFields(raw, ["version", "setups", "records"], "migration archive");
  if (item.version !== 1) throw Error("migration: unknown archive version");
  const setups = clusterArray(item.setups, 0, 2, "migration setups").map((raw) =>
    readMigrationSetup(raw, hasB),
  );
  const records = clusterArray(item.records, 0, 2, "migration records").map((raw) =>
    readMigrationRecord(raw, hasB),
  );
  if (
    (!setups.length && !records.length) ||
    new Set(setups.map(({ scene }) => scene)).size !== setups.length ||
    new Set(records.map(({ id }) => id)).size !== records.length
  )
    throw Error("migration: empty or duplicate archive");
  return { version: 1, setups, records };
}

function verifyEvidence(
  saved: MigrationRecord,
  computed: MigrationComparison,
  actual: ColumnEvidence[],
) {
  const differences = actual.flatMap(({ column, summary, batches, keys }, i) => {
    const expected = saved.expected[i];
    const root = `${saved.id}.expected[${column}]`;
    const diffBatches = Array.from(
      { length: Math.max(batches.length, expected.batches.length) },
      (_, offset) => {
        const batch = offset + 1;
        const template = saved.source.flow.sequence[offset];
        const current = batches[offset];
        const original = expected.batches[offset];
        return compareFields(original, current, `${root}.batches[${batch}:${template}]`).map(
          (difference) => {
            const wire = difference.path.match(
              /\.action\.(forward|recovery)\.(transfers|directions)\[(\d+)\]/,
            );
            const phase = wire?.[1] === "forward" || wire?.[1] === "recovery" ? wire[1] : undefined;
            const position = wire ? Number(wire[3]) : undefined;
            const action = phase ? (current?.action[phase] ?? original?.action[phase]) : undefined;
            const transfer =
              position === undefined || wire?.[2] !== "transfers"
                ? undefined
                : action?.transfers[position];
            const direction =
              position === undefined || wire?.[2] !== "directions"
                ? undefined
                : action?.directions[position]?.[0];
            return {
              ...difference,
              column,
              batch,
              template,
              phase,
              direction: transfer?.[3] ?? direction,
              expert: transfer?.[0],
              rank: transfer?.[1],
              transfer: transfer && position !== undefined ? position + 1 : undefined,
              packet: undefined,
            };
          },
        );
      },
    ).flat();
    return [
      ...diffBatches,
      ...compareFields(expected.summary, summary, `${root}.summary`).map((difference) => {
        const batch =
          difference.path.endsWith(".worstBatch") && typeof difference.actual === "number"
            ? difference.actual
            : undefined;
        return {
          ...difference,
          column,
          batch,
          template: batch === undefined ? undefined : saved.source.flow.sequence[batch - 1],
          phase: undefined,
          direction: undefined,
          expert: undefined,
          rank: undefined,
          transfer: undefined,
          packet: undefined,
        };
      }),
      ...compareFields(expected.keys, keys, `${root}.keys`).map((difference) => {
        const key = difference.path.slice(`${root}.keys.`.length).split(".")[0];
        const point = keys.selected ?? expected.keys.selected;
        const recovery = keys.recovery ?? expected.keys.recovery;
        const batch =
          key === "commit" || key === "rejection"
            ? (keys[key] ?? expected.keys[key])
            : key === "interruption"
              ? (keys.interruption ?? expected.keys.interruption)?.batch
              : key === "recovery"
                ? recovery?.batch
                : key === "delivery"
                  ? (keys.delivery ?? expected.keys.delivery)?.batch
                  : point?.batch;
        return {
          ...difference,
          column,
          batch: batch ?? undefined,
          template: batch == null ? undefined : saved.source.flow.sequence[batch - 1],
          phase:
            key === "selected"
              ? point?.phase
              : key === "recovery"
                ? ("recovery" as const)
                : key === "interruption"
                  ? ("forward" as const)
                  : undefined,
          direction:
            key === "selected"
              ? point?.direction
              : key === "recovery"
                ? recovery?.direction
                : undefined,
          expert: undefined,
          rank: undefined,
          transfer:
            key === "selected"
              ? point?.transfer
              : key === "recovery"
                ? recovery?.transfer
                : undefined,
          packet:
            key === "selected" ? point?.packet : key === "recovery" ? recovery?.packet : undefined,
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

export function verifyMigrationRecord(raw: MigrationRecord) {
  try {
    const saved = readMigrationRecord(raw, raw.scene === "B");
    const computed = compareMigration(saved.source);
    return verifyEvidence(saved, computed, freezeEvidence(computed, saved.selected));
  } catch (error) {
    return unavailable(error);
  }
}

export async function verifyMigrationRecordAsync(raw: MigrationRecord, cancelled: () => boolean) {
  function check() {
    if (cancelled()) throw new DOMException("Migration replay cancelled", "AbortError");
  }
  try {
    check();
    const saved = readMigrationRecord(raw, raw.scene === "B");
    const computed = await compareMigrationAsync(saved.source, cancelled);
    if (!computed) throw new DOMException("Migration replay cancelled", "AbortError");
    const actual: ColumnEvidence[] = [];
    for (const run of computed.runs) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      check();
      actual.push(
        freezeColumn(computed.source, run, saved.selected, {
          baseline: actual[0]?.summary,
          ideal: actual[1]?.summary,
        }),
      );
    }
    check();
    return verifyEvidence(saved, computed, actual);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return unavailable(error);
  }
}
