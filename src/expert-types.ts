import type { RoutingModel } from "./instance-routing-source.ts";
import type { PipelineRequest } from "./pipeline-source.ts";
import type { TensorMember, TensorNode, TensorPool, TensorSettings } from "./tensor-types.ts";

export type ExpertChoice = { expert: number; weight: number };
export type ExpertRequest = PipelineRequest & {
  home: { node: string; gpu: string };
  choices: ExpertChoice[];
};
export type ExpertSettings = Pick<
  TensorSettings,
  "modelId" | "engine" | "context" | "members" | "bindings" | "links" | "offline"
> & {
  window: number;
  common: number;
  compute: number;
  merge: number;
  layers: number[];
  manual: number[];
  requests: ExpertRequest[];
  overrides: { request: string; token: number; layer: number; choices: ExpertChoice[] }[];
};
export type ExpertSource = {
  rule: "expert-decode-v1";
  linkRule: "expert-exchange-v1";
  model: RoutingModel;
  settings: ExpertSettings;
  nodes: TensorNode[];
};
export const expertColumns = ["replica", "linear", "round-robin", "manual"] as const;
export type ExpertColumn = (typeof expertColumns)[number];
export type ExpertCard = TensorMember & {
  rank: number;
  available: number;
  experts: number[];
  weight: number;
  kvPerSlot: number;
  buffer: number;
};
export type ExpertPlan = {
  column: ExpertColumn;
  cards: ExpertCard[];
  pools: TensorPool[];
  blockers: string[];
  bound: number;
  vector: number;
  requests: { id: string; home: number; slots: number; bytes: number }[];
};
export type ExpertRow = {
  id: string;
  arrival: number;
  start: number | null;
  end: number;
  status: "delivered" | "failed" | "rejected";
  reason: string | null;
  outputs: number[]; // absolute delivery steps
};
export type ExpertRank = {
  rank: number;
  peak: number;
  peakStep: number;
  peakOrder: number;
  peakRequests: string[];
  busy: number;
  wait: number;
  choices: number;
};
export type ExpertPhase = "common" | "dispatch" | "compute" | "combine" | "merge";
export type ExpertDirection = {
  direction: string;
  remote: boolean;
  phase: "dispatch" | "combine";
  sent: number;
  busy: number;
  queued: number;
  messages: number;
  completed: number;
};
export type ExpertRun = {
  plan: ExpertPlan;
  rows: ExpertRow[];
  ranks: ExpertRank[];
  directions: ExpertDirection[];
  firstToken: number | null;
  firstDelivery: number | null;
  lastDelivery: number | null;
  end: number | null;
  sent: number;
  remote: number;
  messages: number;
  rounds: number;
  local: number;
  choices: number;
  hits: number[];
  times: Record<ExpertPhase | "idle", number>;
  landmarks: Record<
    "layer" | "packet" | "contention" | "skew" | "delivery" | "fault",
    number | null
  >;
};
export type ExpertComparison = { source: ExpertSource; runs: ExpertRun[] };
export type ExpertTicket = {
  request: string;
  token: number;
  layer: number;
  choice: number;
  expert: number;
  weight: number;
  home: number;
  owner: number;
};
export type ExpertMessage = {
  phase: "dispatch" | "combine";
  sender: number;
  receiver: number;
  direction: string;
  ready: number;
  start: number | null;
  end: number | null;
  bytes: number;
  sent: number;
  complete: boolean;
  tickets: number[];
  previous: number | null; // offsets in observation tickets and messages
};
export type ExpertObservation = {
  step: number;
  previous: number | null;
  next: number | null;
  events: { order: number; type: string; detail: string }[];
  round: number | null;
  layer: number | null;
  phase: ExpertPhase | null;
  since: number | null;
  active: { request: string; token: number }[];
  entry: { request: string; reason: string }[];
  terminals: { request: string; status: ExpertRow["status"]; step: number }[];
  tickets: ExpertTicket[];
  matrix: number[][];
  messages: ExpertMessage[];
  execution: number[][]; // indices into tickets in per-owner compute order
};
