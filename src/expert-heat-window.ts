import { type BalanceRun, completeBalanceEnd } from "./expert-balance.ts";
import type { ExpertSource } from "./expert-types.ts";

type HeatSample = { valid: boolean; heat: readonly number[] };
type HeatWindow = { counts: readonly number[]; validSamples: number };

export function updateHeatWindow(
  previous: HeatWindow,
  entering: HeatSample,
  expiring?: HeatSample,
) {
  return {
    counts: previous.counts.map(
      (count, expert) =>
        count +
        (entering.valid ? entering.heat[expert] : 0) -
        (expiring?.valid ? expiring.heat[expert] : 0),
    ),
    validSamples: previous.validSamples + Number(entering.valid) - Number(expiring?.valid ?? false),
  };
}

export function measureBatchHeat(
  source: ExpertSource,
  run: BalanceRun,
  planned: readonly number[],
) {
  const heat = planned.map(() => 0);
  const assigned = planned.map(() => 0);
  const work = source.settings.members.map(() => 0);
  const valid = completeBalanceEnd(run) !== null;
  for (const share of run.shares) {
    const { expert, rank } = share;
    heat[expert] += share.delivered;
    assigned[expert] += share.assigned;
    work[rank] +=
      share.computed * source.settings.compute * source.settings.members[rank].multiplier;
  }
  if (planned.some((count, e) => assigned[e] > count || (valid && heat[e] !== count)))
    throw Error("Rebalance logical contribution conservation failed");
  return { valid, heat, work };
}

export function reachesImbalance(
  valid: boolean,
  work: readonly number[],
  threshold: number,
): boolean {
  const total = work.reduce((sum, value) => sum + value, 0);
  return (
    valid &&
    total > 0 &&
    10000n * BigInt(work.length) * BigInt(Math.max(...work)) >= BigInt(threshold) * BigInt(total)
  );
}
