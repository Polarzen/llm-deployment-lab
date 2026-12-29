import type { RebalanceBatch, RebalanceColumn, RebalanceSource } from "./expert-rebalance-types.ts";
import type { ExpertCopy } from "./expert-replication.ts";

export const migrationColumns = ["static", "ideal", "build-first", "drop-first"] as const;
export type MigrationColumn = (typeof migrationColumns)[number];
export type MigrationDriver = Exclude<RebalanceColumn, "static">;
export type MigrationFault = { boundary: number; forward: string; recovery?: string };
export type MigrationSource = {
  rule: "expert-migration-v1";
  flow: RebalanceSource;
  driver: MigrationDriver;
  packet: number;
  commit: number;
  rollback: number;
  horizon: number;
  faults: MigrationFault[];
};
export type MigrationOption = {
  rank: number;
  lane: string;
  local: boolean;
  primary: boolean;
  enabled: boolean;
  queued: bigint;
  end: bigint | null;
};
export type MigrationTransfer = ExpertCopy & {
  options: MigrationOption[];
  from: number;
  lane: string;
  start: bigint;
  end: bigint;
  bandwidth: number;
  latency: number;
  bytes: bigint;
  packet: number;
  packets: bigint;
};
export type MigrationPhase = {
  transfers: MigrationTransfer[];
  wire: bigint;
  elapsed: bigint;
  sent: bigint;
  completedPackets: bigint;
  interrupted: boolean;
  missing: (ExpertCopy & { options: MigrationOption[] })[];
};
export type MigrationMemory = {
  rank: number;
  available: bigint;
  before: bigint;
  after: bigint;
  planned: bigint;
  actual: bigint;
};
export type MigrationStatus =
  | "held"
  | "ideal"
  | "capacity"
  | "no-source"
  | "no-recovery"
  | "cost"
  | "committed"
  | "rolled-back"
  | "failed";
export type MigrationAction = {
  status: MigrationStatus;
  memory: MigrationMemory[];
  forward: MigrationPhase;
  recovery: MigrationPhase;
  planned: bigint;
  downtime: bigint;
};
export type MigrationBatch = RebalanceBatch & {
  action: MigrationAction;
  start: bigint;
  service: bigint;
  end: bigint;
};
export type MigrationRun = {
  column: MigrationColumn;
  batches: MigrationBatch[];
  comparable: boolean;
  service: bigint;
  downtime: bigint;
  total: bigint;
  switches: number;
};
export type MigrationComparison = { source: MigrationSource; runs: MigrationRun[] };
export type MigrationPoint = {
  column: MigrationColumn;
  batch: number;
  phase: "forward" | "recovery";
  transfer: number;
  packet: string;
};
