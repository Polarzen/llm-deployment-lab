import { readMigrationSource } from "./expert-migration-source.ts";
import {
  type MigrationColumn,
  type MigrationComparison,
  type MigrationRun,
  type MigrationSource,
  migrationColumns,
} from "./expert-migration-types.ts";
import { migrationAction } from "./expert-migration-wire.ts";
import {
  type ComparisonSteps,
  executeComparison,
  executeComparisonAsync,
  prepareRebalanceBatch,
} from "./expert-rebalance.ts";

function* migrationSteps(
  source: MigrationSource,
  columns: readonly MigrationColumn[] = migrationColumns,
  through = source.flow.sequence.length,
): ComparisonSteps<MigrationComparison> {
  const { flow, driver } = source;
  const runs = columns.map(
    (column): MigrationRun => ({
      column,
      batches: [],
      comparable: true,
      service: 0n,
      downtime: 0n,
      total: 0n,
      switches: 0,
    }),
  );
  const lastCommit = new Map<MigrationRun, number>();
  for (let offset = 0; offset < through; offset++) {
    const evaluate = yield* prepareRebalanceBatch(flow, offset);
    for (const run of runs) {
      const previous = run.batches.at(-1);
      if (previous?.action.status === "failed") continue;
      const latest = lastCommit.get(run) ?? null;
      const batch = yield* evaluate(
        run.column === "static" ? "static" : driver,
        run.batches,
        latest === offset,
        latest,
      );
      const action = migrationAction(source, run.column, batch, batch.run.layout.copies);
      if (action.status === "committed" || action.status === "ideal") {
        lastCommit.set(run, batch.index);
        run.switches++;
      }
      // A blocked batch has no service clock; an interrupted batch has a real partial one.
      const service = BigInt(batch.run.result.end ?? 0);
      const start = run.total;
      run.service += service;
      run.downtime += action.downtime;
      run.total = run.service + run.downtime;
      run.comparable &&= batch.valid && action.status !== "failed";
      run.batches.push({ ...batch, action, start, service, end: run.total });
    }
    yield {
      kind: "batch",
      prefix: { source, runs: runs.map((run) => ({ ...run, batches: [...run.batches] })) },
    };
  }
  return { source, runs };
}

export function compareMigration(raw: MigrationSource): MigrationComparison {
  return executeComparison(migrationSteps(readMigrationSource(raw)));
}

export async function compareMigrationAsync(
  raw: MigrationSource,
  cancelled: () => boolean,
  onBatch?: (prefix: MigrationComparison) => void | Promise<void>,
): Promise<MigrationComparison | null> {
  if (cancelled()) return null;
  // The callback can pause execution and edit the displayed prefix. No nested
  // table, template or run in that snapshot may be used to steer the next batch.
  return executeComparisonAsync(
    migrationSteps(readMigrationSource(raw)),
    cancelled,
    onBatch ? (prefix) => onBatch(structuredClone(prefix)) : undefined,
  );
}

export function replayMigrationColumn(
  raw: MigrationSource,
  column: MigrationColumn,
  through: number,
): MigrationRun {
  const source = readMigrationSource(raw);
  if (
    !migrationColumns.includes(column) ||
    !Number.isInteger(through) ||
    through < 1 ||
    through > source.flow.sequence.length
  )
    throw new RangeError("migration: invalid replay column or boundary");
  return executeComparison(migrationSteps(source, [column], through)).runs[0];
}
