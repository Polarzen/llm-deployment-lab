import {
  type BalanceChoicePoint,
  type BalanceRun,
  completeBalanceEnd,
  locateBalanceRun,
  locateBalanceRunAsync,
  observeBalanceRun,
  observeBalanceRunAsync,
  runFixedBalance,
  runFixedBalanceAsync,
  trackBalanceChoices,
} from "./expert-balance.ts";
import { measureBatchHeat, reachesImbalance, updateHeatWindow } from "./expert-heat-window.ts";
import { batchSource, readRebalanceSource } from "./expert-rebalance-source.ts";
import {
  type DecisionReason,
  type RebalanceBatch,
  type RebalanceColumn,
  type RebalanceComparison,
  type RebalancePolicy,
  type RebalanceRun,
  type RebalanceSource,
  rebalanceColumns,
} from "./expert-rebalance-types.ts";
import {
  type BalanceSource,
  type ExpertCopy,
  plannedHeat,
  planWindowReplication,
  replicaWeight,
} from "./expert-replication.ts";
import type { ExpertPhase } from "./expert-types.ts";
import { routingSafe } from "./instance-routing-source.ts";

type Execution = {
  kind: "simulate";
  source: BalanceSource;
  observe?: (point: BalanceChoicePoint) => void;
};

export function rebalanceTableDifference(
  current: readonly ExpertCopy[],
  candidate: readonly ExpertCopy[],
) {
  const key = (copy: ExpertCopy) => `${copy.expert}/${copy.rank}`;
  const before = new Set(current.map(key));
  const after = new Set(candidate.map(key));
  return {
    added: candidate.filter((copy) => !before.has(key(copy))),
    removed: current.filter((copy) => !after.has(key(copy))),
  };
}

export function rebalanceRemaining(index: number, cooldown: number, lastApproval: number | null) {
  return lastApproval === null ? 0 : Math.max(0, lastApproval + cooldown - index + 1);
}

export function rebalanceTrigger(
  column: RebalanceColumn,
  policy: RebalancePolicy,
  batch: Pick<RebalanceBatch, "index" | "valid" | "high" | "streak" | "remaining">,
  final: boolean,
): DecisionReason | null {
  if (final) return "end";
  if (column === "static") return "static";
  if (!batch.valid) return "invalid";
  if (column === "periodic") return batch.index % policy.period === 0 ? null : "period";
  if (!batch.high) return "low";
  if (column === "threshold") return null;
  if (batch.streak < policy.consecutive) return "streak";
  if (batch.remaining > 0) return "cooldown";
  return null;
}

export function rebalanceGainPasses(saving: number, elapsed: number, minGain: number) {
  return saving > 0 && 10000n * BigInt(saving) >= BigInt(minGain) * BigInt(elapsed);
}

// Both experiments decide from the last published table. Approval alone
// publishes immediately only in the zero-cost comparison.
export function* prepareRebalanceBatch(source: RebalanceSource, offset: number) {
  const { policy } = source;
  const template = source.sequence[offset];
  const index = offset + 1;
  const staticSource = batchSource(source, template, source.base.copies);
  const planned = plannedHeat(staticSource.source).counts;
  const tracking = trackBalanceChoices(staticSource.source);

  // A reference is needed even when replaying only a dynamic column.
  const reference: BalanceRun = yield {
    kind: "simulate" as const,
    source: staticSource,
    observe: tracking.observeReference,
  };
  return function* evaluate(
    column: RebalanceColumn,
    batches: readonly RebalanceBatch[],
    committed: boolean,
    lastGuardedApproval: number | null,
  ): Generator<Execution, RebalanceBatch, BalanceRun> {
    const previous = batches[offset - 1];
    const applied = committed ? previous.candidate : null;
    const currentTable = applied?.copies ?? previous?.run.layout.copies ?? source.base.copies;
    const batchInput =
      column === "static" ? staticSource : batchSource(source, template, currentTable);
    const differ = tracking.comparison();
    const run: BalanceRun =
      column === "static"
        ? reference
        : yield {
            kind: "simulate",
            source: batchInput,
            observe: differ.observe,
          };
    const actualEnd = completeBalanceEnd(run);
    const measured = measureBatchHeat(batchInput.source, run, planned);
    const window = updateHeatWindow(
      previous ?? { counts: planned.map(() => 0), validSamples: 0 },
      measured,
      batches[offset - policy.window],
    );
    const high = reachesImbalance(measured.valid, measured.work, policy.threshold);
    const priorStreak = column === "guarded" && applied ? 0 : (previous?.streak ?? 0);
    const facts = {
      index,
      valid: measured.valid,
      high,
      streak: high ? priorStreak + 1 : 0,
      remaining:
        column === "guarded" ? rebalanceRemaining(index, policy.cooldown, lastGuardedApproval) : 0,
    };
    let reason = rebalanceTrigger(column, policy, facts, index === source.sequence.length);
    let candidate: RebalanceBatch["candidate"] = null;
    let added: ExpertCopy[] = [];
    let removed: ExpertCopy[] = [];
    let trial: BalanceRun | null = null;
    let saving: number | null = null;
    if (reason === null) {
      candidate = planWindowReplication(batchInput.source, batchInput.budget, window.counts);
      ({ added, removed } = rebalanceTableDifference(currentTable, candidate.copies));
      if (added.length + removed.length === 0) {
        reason = "same";
      } else {
        trial = yield {
          kind: "simulate",
          source: batchSource(source, template, candidate.copies),
        };
        const candidateEnd = completeBalanceEnd(trial);
        if (actualEnd === null) throw Error("Invalid rebalance trial boundary");
        if (candidateEnd === null) {
          reason = "incomplete";
        } else {
          saving = actualEnd - candidateEnd;
          reason =
            column === "guarded" && !rebalanceGainPasses(saving, actualEnd, policy.minGain)
              ? "gain"
              : "approved";
        }
      }
    }
    let retained: BalanceRun | null = null;
    let realized: number | null = null;
    if (applied) {
      retained = yield {
        kind: "simulate",
        source: batchSource(source, template, previous.run.layout.copies),
      };
      const retainedEnd = completeBalanceEnd(retained);
      if (retainedEnd !== null && actualEnd !== null) realized = retainedEnd - actualEnd;
    }
    return {
      ...facts,
      ...window,
      template,
      source: batchInput,
      run,
      heat: measured.heat,
      work: measured.work,
      reason,
      candidate,
      added,
      removed,
      trial,
      saving,
      retained,
      realized,
      difference: differ.result()?.balanced ?? null,
    };
  };
}

function* compareSteps(source: RebalanceSource): ComparisonSteps<RebalanceComparison> {
  const weight = replicaWeight(source.base.source);
  const runs = rebalanceColumns.map(
    (column): RebalanceRun => ({
      column,
      batches: [],
      total: 0,
      switches: 0,
      addedBytes: "0",
      removedBytes: "0",
    }),
  );
  let lastGuardedApproval: number | null = null;
  for (const offset of source.sequence.keys()) {
    const evaluate = yield* prepareRebalanceBatch(source, offset);
    for (const result of runs) {
      const { column, batches } = result;
      const batch: RebalanceBatch = yield* evaluate(
        column,
        batches,
        batches.at(-1)?.reason === "approved",
        lastGuardedApproval,
      );
      const { reason, index, added, removed } = batch;
      const actualEnd = completeBalanceEnd(batch.run);
      if (reason === "approved") {
        if (column === "guarded") lastGuardedApproval = index;
        result.switches++;
        result.addedBytes = String(BigInt(result.addedBytes) + weight * BigInt(added.length));
        result.removedBytes = String(BigInt(result.removedBytes) + weight * BigInt(removed.length));
      }
      result.total =
        result.total === null || actualEnd === null
          ? null
          : routingSafe(BigInt(result.total) + BigInt(actualEnd), "rebalance total");
      batches.push(batch);
    }
    yield {
      kind: "batch",
      prefix: { source, runs: runs.map((run) => ({ ...run, batches: [...run.batches] })) },
    };
  }
  return { source, runs };
}

export type ComparisonSteps<T> = Generator<Execution | { kind: "batch"; prefix: T }, T, BalanceRun>;
export function executeComparison<T>(steps: ComparisonSteps<T>): T {
  let step = steps.next();
  while (!step.done) {
    const operation = step.value;
    step =
      operation.kind === "simulate"
        ? steps.next(runFixedBalance(operation.source, operation.observe))
        : steps.next();
  }
  return step.value;
}

export async function executeComparisonAsync<T>(
  steps: ComparisonSteps<T>,
  cancelled: () => boolean,
  onBatch?: (prefix: T) => void | Promise<void>,
): Promise<T | null> {
  if (cancelled()) return null;
  let step = steps.next();
  while (!step.done) {
    if (cancelled()) return null;
    const operation = step.value;
    if (operation.kind === "simulate") {
      const result = await runFixedBalanceAsync(operation.source, cancelled, operation.observe);
      if (!result || cancelled()) return null;
      step = steps.next(result);
    } else {
      await onBatch?.(operation.prefix);
      if (cancelled()) return null;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (cancelled()) return null;
      step = steps.next();
    }
  }
  return step.value;
}

export function compareRebalance(raw: RebalanceSource) {
  return executeComparison(compareSteps(readRebalanceSource(raw)));
}

export async function compareRebalanceAsync(
  raw: RebalanceSource,
  cancelled: () => boolean,
  onBatch?: (prefix: RebalanceComparison) => void | Promise<void>,
) {
  if (cancelled()) return null;
  return executeComparisonAsync(compareSteps(readRebalanceSource(raw)), cancelled, onBatch);
}

export function observeRebalance(batch: RebalanceBatch, step: number) {
  return observeBalanceRun(batch.source.source, batch.run, step);
}

export function observeRebalanceAsync(
  batch: RebalanceBatch,
  step: number,
  cancelled: () => boolean,
) {
  return observeBalanceRunAsync(batch.source.source, batch.run, step, cancelled);
}

export function locateRebalance(
  batch: RebalanceBatch,
  request: string,
  token: number,
  layer: number,
  phase: ExpertPhase,
) {
  return locateBalanceRun(batch.source.source, batch.run, request, token, layer, phase);
}

export function locateRebalanceAsync(
  batch: RebalanceBatch,
  request: string,
  token: number,
  layer: number,
  phase: ExpertPhase,
  cancelled: () => boolean,
) {
  return locateBalanceRunAsync(
    batch.source.source,
    batch.run,
    request,
    token,
    layer,
    phase,
    cancelled,
  );
}
