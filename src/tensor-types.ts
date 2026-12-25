import type { Fault } from "./faults.ts";
import type { NewEngine } from "./inference-frameworks.ts";
import type { RoutingModel, RoutingPool } from "./instance-routing-source.ts";
import type { PipelineRequest } from "./pipeline-source.ts";

export type TensorMember = { node: string; gpu: string; multiplier: number };
export type TensorBinding = { node: string; engineDeviceId: string; modelDeviceId: string };
// Null GPU endpoints denote one physical host-to-host direction.
export type TensorLink = {
  from: string;
  to: string;
  fromGpu: string | null;
  toGpu: string | null;
  bandwidth: number;
  latency: number;
  enabled: boolean;
};
export type TensorFault = { node: string; gpu: string | null; step: number };
export type TensorSettings = {
  modelId: string;
  engine: NewEngine;
  context: number;
  ffn: number;
  attention: number;
  feedForward: number;
  members: TensorMember[];
  bindings: TensorBinding[];
  links: TensorLink[];
  requests: PipelineRequest[];
  offline: TensorFault[];
};
export type TensorNode = {
  node: string;
  pools: RoutingPool[];
  faults: Fault[];
  disabled: string[];
};
export type TensorSource = {
  rule: "tensor-decode-v1";
  ringRule: "ring-collective-v1";
  model: RoutingModel;
  settings: TensorSettings;
  nodes: TensorNode[];
};
export type TensorGeometry = {
  attention: number;
  mlp: number;
  split: number;
  replicated: number;
  vector: number;
};
export type TensorCard = TensorMember & {
  rank: number;
  available: number;
  weight: number;
  kvPerSlot: number;
  activation: number;
  scratch: number;
};
export type TensorPool = {
  node: string;
  id: string;
  kind: "ram" | "storage";
  available: number | null;
  required: number | null;
};
export type TensorBudget = {
  geometry: TensorGeometry;
  cards: TensorCard[];
  pools: TensorPool[];
  blockers: string[];
};
export type RingPhase = "reduce-scatter" | "all-gather";
export type TensorEdge = {
  sender: number;
  receiver: number;
  direction: string;
  remote: boolean;
  start: number;
  end: number;
  bandwidth: number;
  latency: number;
};
export type TensorPlan = {
  degree: number;
  chunk: number;
  edges: TensorEdge[];
  roundSteps: number;
  attentionSteps: number;
  ffnSteps: number;
  layerSteps: number;
  tokenSteps: number;
  bound: number;
  blockers: string[];
};
export type TensorTransfer = TensorEdge & { block: number; sent: number; complete: boolean };
export type TensorPoint = {
  degree: number;
  request: string;
  token: number;
  layer: number;
  part: "attention" | "ffn";
  phase: RingPhase;
  round: number;
};
export type TensorObservation = TensorPoint & {
  start: number;
  end: number;
  complete: boolean;
  transfers: TensorTransfer[];
};
export type TensorRow = {
  id: string;
  arrival: number;
  start: number | null;
  end: number;
  status: "delivered" | "rejected" | "failed";
  reason: string | null;
  slots: number;
  shortages: number[];
  outputs: number;
  wait: number;
};
export type TensorRankStats = {
  rank: number;
  peak: number;
  peakStep: number;
  busy: number;
  wait: number;
  syncWait: number;
  sent: number;
  received: number;
};
export type TensorDirection = {
  direction: string;
  remote: boolean;
  sent: number;
  busy: number;
  queued: number;
  completed: number;
};
export type TensorRun = {
  degree: number;
  plan: TensorPlan;
  budget: TensorBudget;
  blockers: string[];
  rows: TensorRow[];
  ranks: TensorRankStats[];
  directions: TensorDirection[];
  end: number | null;
  compute: number;
  communication: number;
  sent: number;
  remote: number;
  rounds: number;
  collectives: number;
  messages: number;
  deliveredTokens: number;
  discardedTokens: number;
  speedup: number | null;
  efficiency: number | null;
};
export type TensorComparison = { source: TensorSource; runs: TensorRun[] };
