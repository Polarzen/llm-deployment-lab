import type { SimulationEvent } from "./lab.ts";
import type { Action, Allocation, WorkspaceSnapshot } from "./workspace.ts";

export const controlNames = [
  "START_SIMULATION",
  "RUN_SIMULATION",
  "STEP_SIMULATION",
  "TICK_SIMULATION",
  "PAUSE_SIMULATION",
  "RESUME_SIMULATION",
  "RESET_SIMULATION",
  "STOP_SIMULATION",
] as const;
export type ControlName = (typeof controlNames)[number];
export const runLimit = 64;
export const reservationLimit = 96;
type Settings = Extract<Action, { type: "RUN_ENGINE_COMMAND" }>["settings"];
export type RunCommand = { type: ControlName } | { type: "RUN_ENGINE_COMMAND"; settings: Settings };
export type RecordedStep = { command: RunCommand; status: string; steps: number };
export type RunInput = Omit<WorkspaceSnapshot, "files" | "configOrigin">;
export type RunRecord = {
  input: RunInput;
  actions: RecordedStep[];
  result: ReturnType<typeof observeRun>;
  overflow: boolean;
};
export function normalizedEvent({ timestamp: _timestamp, ...event }: SimulationEvent) {
  return event;
}
export function reservation({ id, ownerId, deviceId, kind, requestedBytes, method }: Allocation) {
  return { id, ownerId, deviceId, kind, requestedBytes, method };
}
export function observeRun(state: WorkspaceSnapshot) {
  return {
    status: state.deployment?.status ?? "idle",
    events: (state.deployment?.events ?? []).map(normalizedEvent),
    allocations: state.allocations
      .map(({ source: _source, ...entry }) => entry)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}
export function recordRun(
  previous: RunRecord | undefined,
  before: WorkspaceSnapshot,
  after: WorkspaceSnapshot,
  action: Action,
): RunRecord | undefined {
  const isEngine = action.type === "RUN_ENGINE_COMMAND";
  if (!isEngine && !controlNames.includes(action.type as ControlName)) return previous;
  const command: RunCommand = isEngine
    ? { type: action.type, settings: structuredClone(action.settings) }
    : { type: action.type as ControlName };
  const starts =
    isEngine ||
    (before.deployment?.status === "idle" &&
      ["START_SIMULATION", "RUN_SIMULATION", "STEP_SIMULATION"].includes(command.type));
  if (!previous && !starts) return undefined;
  let current = previous;
  if (starts) {
    const { files: _files, configOrigin: _origin, ...input } = before;
    current = { input, actions: [], result: observeRun(after), overflow: false };
  }
  if (!current || current.overflow) return current;
  if (current.actions.length === runLimit || current.input.allocations.length > reservationLimit) {
    return { ...current, overflow: true };
  }
  const stopping = command.type === "RESET_SIMULATION" || command.type === "STOP_SIMULATION";
  return {
    ...current,
    actions: [
      ...current.actions,
      {
        command,
        status: after.deployment?.status ?? "idle",
        steps: after.deployment?.events.length ?? 0,
      },
    ],
    // The evidence describes the endpoint immediately before Stop/Reset. The action
    // also records the post-stop state; both are verified independently on replay.
    result: observeRun(stopping ? before : after),
  };
}
