import type {
  RingPhase,
  TensorCard,
  TensorGeometry,
  TensorPool,
  TensorSettings,
  TensorSource,
} from "./tensor-types.ts";

export type HybridSettings = TensorSettings & {
  layers: number[];
  degree: 2 | 4;
  window: number;
  ffnSource: "manual" | "teaching";
};
export type HybridSource = Omit<TensorSource, "rule" | "settings"> & {
  rule: "hybrid-decode-v1";
  linkRule: "direct-link-v1";
  settings: HybridSettings;
};
export type HybridColumn = "hybrid-serial" | "hybrid-pipeline" | "tp-only" | "pp-only";
export type HybridCard = TensorCard & {
  stage: number;
  global: number;
  split: number;
  replicated: number;
};
export type HybridPlan = {
  column: HybridColumn;
  degree: number;
  layers: number[];
  window: number;
  geometry: TensorGeometry;
  cards: HybridCard[];
  pools: TensorPool[];
  blockers: string[];
  bound: number | null;
};
export type HybridRow = {
  id: string;
  arrival: number;
  start: number | null;
  release: number | null;
  end: number;
  status: "delivered" | "failed" | "rejected";
  reason: string | null;
  outputs: number;
  slots: number;
  shortages: number[];
  entrance: number;
  ready: number;
  compute: number;
  collective: number;
  forward: number;
  feedback: number;
};
export type HybridRank = {
  global: number;
  peak: number;
  peakStep: number;
  peakOrder: number;
  peakRequests: string[];
  busy: number;
  wait: number;
  syncWait: number;
  sent: number;
  received: number;
};
export type HybridStage = { stage: number; compute: number; collective: number; busy: number };
export type HybridDirection = {
  direction: string;
  remote: boolean;
  sent: number;
  busy: number;
  queued: number;
  completed: number;
  ring: number;
  forward: number;
  feedback: number;
};
export type HybridKind = "ring" | "forward" | "feedback";
export type HybridMessage = {
  kind: HybridKind;
  request: string;
  token: number;
  stage: number;
  sender: number;
  receiver: number;
  direction: string;
  ready: number;
  start: number | null;
  end: number | null;
  bytes: number;
  sent: number;
  complete: boolean;
  layer: number | null;
  part: "attention" | "ffn" | null;
  phase: RingPhase | null;
  round: number | null;
  block: number | null;
};
export type HybridEvent = {
  order: number;
  type: string;
  request: string | null;
  stage: number | null;
  detail: string;
};
export type HybridTransfer = {
  messages: number[];
  arrived: number[];
  planned: number;
  sent: number;
  logical: number | null;
  critical: number[];
  elapsed: number | null;
  queue: number | null;
  service: number | null;
};
export type HybridObservation = {
  step: number;
  previous: number | null;
  next: number | null;
  events: HybridEvent[];
  messages: HybridMessage[];
  transfers?: HybridTransfer[];
  active: {
    stage: number;
    request: string;
    token: number;
    layer: number;
    part: "attention" | "ffn";
    start: number;
    phase: RingPhase | null;
    round: number | null;
  }[];
  admitted: string[];
  reserved: string[];
  entry?: {
    request: string;
    since: number;
    window: boolean;
    shortages: number[];
    behind: string | null;
  }[];
  ready?: { stage: number; request: string; token: number; since: number; feedback: boolean }[];
  terminals?: { request: string; status: HybridRow["status"]; step: number }[];
};
export type HybridRun = {
  plan: HybridPlan;
  rows: HybridRow[];
  ranks: HybridRank[];
  stages: HybridStage[];
  directions: HybridDirection[];
  firstToken: number | null;
  firstDelivery: number | null;
  lastDelivery: number | null;
  end: number | null;
  exposure: number;
  sent: number;
  remote: number;
  ring: number;
  forward: number;
  feedback: number;
  rounds: number;
  collectives: number;
  messages: number;
  deliveredTokens: number;
  discardedTokens: number;
  landmarks: {
    ring: number | null;
    forward: number | null;
    contention: number | null;
    fault: number | null;
    delivery: number | null;
  };
};
export type HybridComparison = { source: HybridSource; runs: HybridRun[]; speedup: number | null };
