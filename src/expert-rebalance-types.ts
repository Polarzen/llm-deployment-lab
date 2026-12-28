import type { BalanceChoicePoint, BalanceRun } from "./expert-balance.ts";
import type { BalanceSource, ExpertCopy, ReplicationPlan } from "./expert-replication.ts";
import type { ExpertSettings } from "./expert-types.ts";

export const rebalanceColumns = ["static", "periodic", "threshold", "guarded"] as const;
export type RebalanceColumn = (typeof rebalanceColumns)[number];
export type BatchTemplate = Pick<ExpertSettings, "requests" | "overrides" | "offline"> & {
  id: string;
};
export type RebalancePolicy = {
  window: number;
  period: number;
  threshold: number;
  consecutive: number;
  cooldown: number;
  minGain: number;
};
export const defaultRebalancePolicy: RebalancePolicy = {
  window: 1,
  period: 2,
  threshold: 15000,
  consecutive: 2,
  cooldown: 2,
  minGain: 1000,
};
export type RebalanceSource = {
  rule: "expert-rebalance-v1";
  heatRule: "expert-heat-window-v1";
  initial: "primary" | "manual" | "auto";
  base: BalanceSource;
  templates: BatchTemplate[];
  sequence: string[];
  policy: RebalancePolicy;
};
export type DecisionReason =
  | "end"
  | "static"
  | "invalid"
  | "period"
  | "low"
  | "streak"
  | "cooldown"
  | "same"
  | "incomplete"
  | "gain"
  | "approved";
export type RebalanceBatch = {
  index: number;
  template: string;
  source: BalanceSource;
  run: BalanceRun;
  valid: boolean;
  heat: number[];
  counts: number[];
  validSamples: number;
  work: number[];
  high: boolean;
  streak: number;
  remaining: number;
  reason: DecisionReason;
  candidate: ReplicationPlan | null;
  added: ExpertCopy[];
  removed: ExpertCopy[];
  trial: BalanceRun | null;
  saving: number | null;
  retained: BalanceRun | null;
  realized: number | null;
  difference: BalanceChoicePoint | null;
};
export type RebalanceRun = {
  column: RebalanceColumn;
  batches: RebalanceBatch[];
  total: number | null;
  switches: number;
  addedBytes: string;
  removedBytes: string;
};
export type RebalanceComparison = { source: RebalanceSource; runs: RebalanceRun[] };
