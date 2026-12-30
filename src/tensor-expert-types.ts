import type {
  ExpertColumn,
  ExpertRank,
  ExpertRow,
  ExpertSource,
  ExpertTicket,
} from "./expert-types.ts";
import type { RingPhase, TensorMember, TensorPool } from "./tensor-types.ts";

export type TEPlacement = Exclude<ExpertColumn, "replica">;
export type TESource = {
  rule: "tensor-expert-v1";
  ringRule: "ring-collective-v1";
  expert: ExpertSource;
  placement: TEPlacement;
  replicated: number;
  fileBytes?: number;
};
export type TECard = TensorMember & {
  rank: number;
  group: number;
  lane: number;
  available: number;
  experts: number[];
  weight: number;
  kvPerSlot: number;
  buffer: number;
  scratch: number;
  resident: number;
};
export type TEPlan = {
  degree: number;
  groups: number;
  owners: number[];
  cards: TECard[];
  pools: TensorPool[];
  blockers: string[];
  bound: number;
  vector: number;
  requests: { id: string; home: number; slots: number; bytes: number }[];
};
export const tePhases = [
  "common",
  "shared-ring",
  "dispatch",
  "compute",
  "expert-ring",
  "combine",
  "merge",
] as const;
export type TEPhase = (typeof tePhases)[number];
export type TEWirePhase = Extract<TEPhase, "shared-ring" | "expert-ring" | "dispatch" | "combine">;
export type TEDirection = {
  direction: string;
  remote: boolean;
  phase: TEWirePhase;
  sent: number;
  busy: number;
  queued: number;
  messages: number;
  completed: number;
};
export type TEMessage = {
  sender: number;
  receiver: number;
  direction: string;
  remote: boolean;
  ready: number;
  start: number;
  end: number;
  bytes: number;
  latency: number;
  bandwidth: number;
  tickets: number[];
  previous: number | null;
  block: number | null;
  sources: number[];
};
export type TEStage = {
  phase: TEPhase;
  start: number;
  end: number;
  work: number[];
  messages: TEMessage[];
  ring: RingPhase | null;
  iteration: number | null;
};
export type TEActive = { request: string; token: number };
export type TELayer = {
  round: number;
  layer: number;
  start: number;
  end: number;
  active: TEActive[];
  tickets: ExpertTicket[];
  matrix: number[][];
  execution: number[][];
  stages: TEStage[];
};
export type TERound = {
  round: number;
  start: number;
  end: number;
  active: TEActive[];
  layers: number[];
};
export type TERun = {
  plan: TEPlan;
  rows: ExpertRow[];
  ranks: ExpertRank[];
  directions: TEDirection[];
  times: Record<TEPhase | "idle", number>;
  rounds: TERound[];
  end: number | null;
  fault: number | null;
  firstToken: number | null;
  lastDelivery: number | null;
  sent: number;
  remote: number;
  tpBytes: number;
  epBytes: number;
  local: number;
  choices: number;
  worst: { round: number; layer: number; max: number; total: number } | null;
  duration: number | null;
};
export type TEComparison = { source: TESource; runs: TERun[] };
export type TEProgress = {
  phase?: TEPhase;
  iteration?: number | null;
  ring?: RingPhase | null;
  degree: number;
  round: number;
  layer: number;
  step: number;
};
export type TEOptions = {
  stages?: boolean;
  signal?: AbortSignal;
  progress?: (value: TEProgress) => void | Promise<void>;
};
