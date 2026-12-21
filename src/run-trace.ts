import {
  architectureRules,
  architectureSchemaNeeded,
  isLatentFault,
} from "./architecture-evidence.ts";
import { configRule } from "./config-draft.ts";
import { engineVersions } from "./engine-versions.ts";
import { type Fault, faultLimit, faultRule } from "./faults.ts";
import { gpuPlacementRule, readGpuPlacement } from "./gpu-sharding.ts";
import {
  inferenceRules,
  isNewEngine,
  isSimulationEngine,
  simulationEngineVersions,
} from "./inference-frameworks.ts";
import { decodeProject, requiresShardedProject, stoppedProjectInput } from "./project-file.ts";
import { phase3ResourceRules } from "./resource-evidence.ts";
import type { ResourceProfile } from "./resource-profile.ts";
import {
  controlNames,
  normalizedEvent,
  type observeRun,
  type RecordedStep,
  type RunCommand,
  type RunRecord,
  reservation,
  reservationLimit,
  runLimit,
} from "./run-record.ts";
import { sharedPrefixRule } from "./shared-prefix.ts";

const versions = {
  schemaVersion: 1 as const,
  simulator: "offline-trace/1",
  config: configRule,
  faults: faultRule,
  engines: engineVersions,
  random: null,
};
const versions2 = {
  ...versions,
  schemaVersion: 2 as const,
  simulator: "offline-trace/2",
  resource: phase3ResourceRules,
};
const versions3 = {
  ...versions2,
  schemaVersion: 3 as const,
  simulator: "offline-trace/3",
  engines: simulationEngineVersions,
  inference: inferenceRules,
};
const versions4 = {
  ...versions3,
  schemaVersion: 4 as const,
  simulator: "offline-trace/4",
  architecture: architectureRules,
};
const versions5 = { ...versions4, schemaVersion: 5 as const, sharedPrefix: sharedPrefixRule };
const versions6 = {
  ...versions5,
  schemaVersion: 6 as const,
  simulator: "offline-trace/6",
  sharding: gpuPlacementRule,
};
const maxEvents = 64;
const engineKeys = [
  "engineDeviceId",
  "modelDeviceId",
  "engine",
  "model",
  "context",
  "parallel",
  "gpuLayers",
  "precision",
];
const statuses = ["idle", "running", "paused", "ready", "failed"];
type Dict = Record<string, unknown>;
type Reservation = ReturnType<typeof reservation>;
type Trace = {
  workspace: ReturnType<typeof stoppedProjectInput>;
  faults: Fault[];
  reservations: Reservation[];
  actions: RecordedStep[];
  expected: ReturnType<typeof observeRun>;
};
export type StoredTrace = Trace &
  (
    | { versions: typeof versions; resourceProfile?: never }
    | { versions: typeof versions2; resourceProfile: ResourceProfile }
    | {
        versions: typeof versions3 | typeof versions4 | typeof versions5 | typeof versions6;
        resourceProfile: ResourceProfile | null;
      }
  );
function object(input: unknown, keys: readonly string[]): Dict {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(input, k))
  ) {
    throw new Error("Invalid trace object fields");
  }
  return input as Dict;
}
function array(input: unknown, max: number): unknown[] {
  if (!Array.isArray(input) || input.length > max) throw new Error("Invalid trace item count");
  return input;
}
function text(input: unknown, max: number): string {
  if (typeof input !== "string" || !input || input.length > max)
    throw new Error("Invalid trace text");
  return input;
}
function integer(input: unknown, min: number, max: number): number {
  if (typeof input !== "number" || !Number.isSafeInteger(input) || input < min || input > max)
    throw new Error("Invalid trace number");
  return input;
}
function firstDifference(a: unknown, b: unknown, at: string): string | null {
  if (Object.is(a, b)) return null;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
      const delta = firstDifference(a[i], b[i], `${at}[${i + 1}]`);
      if (delta) return delta;
    }
    return a.length === b.length ? null : `${at}.length`;
  }
  if (
    a &&
    b &&
    typeof a === "object" &&
    typeof b === "object" &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const before = a as Dict,
      after = b as Dict;
    for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      if (!Object.hasOwn(before, key) || !Object.hasOwn(after, key)) return `${at}.${key}`;
      const delta = firstDifference(before[key], after[key], `${at}.${key}`);
      if (delta) return delta;
    }
    return null;
  }
  return at;
}
function plain<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T;
}

export function runTraceVersion(run: RunRecord): 1 | 2 | 3 | 4 | 5 | 6 {
  const { deployment, resourceProfile } = run.input;
  const settings = run.actions.flatMap(({ command }) =>
    command.type === "RUN_ENGINE_COMMAND" ? [command.settings] : [],
  );
  if (
    requiresShardedProject({ snapshot: { ...run.input, files: [] } }) ||
    settings.some((s) => s.gpuPlacement)
  )
    return 6;
  if (
    (deployment?.sharedPrefixTokens ?? 0) > 0 ||
    settings.some((s) => (s.sharedPrefixTokens ?? 0) > 0)
  )
    return 5;
  if (
    architectureSchemaNeeded(
      run.input,
      settings.map((s) => s.model),
    )
  )
    return 4;
  if (isNewEngine(deployment?.engine) || settings.some((s) => isNewEngine(s.engine))) return 3;
  return resourceProfile ? 2 : 1;
}

export function makeTrace(run: RunRecord): StoredTrace {
  if (run.overflow) throw new Error("Trace action or reservation limit exceeded");
  const { faults, resourceProfile, ...snapshot } = run.input;
  const workspace = stoppedProjectInput(
    { snapshot: { ...snapshot, files: [] } },
    "trace-input",
    "Trace input",
    new Map(),
    "2000-01-01T00:00:00.000Z",
  );
  const version = runTraceVersion(run);
  return plain({
    ...(version >= 3
      ? {
          versions:
            version === 6
              ? versions6
              : version === 5
                ? versions5
                : version === 4
                  ? versions4
                  : versions3,
          resourceProfile: resourceProfile ?? null,
        }
      : resourceProfile
        ? { versions: versions2, resourceProfile }
        : { versions }),
    workspace,
    faults: faults ?? [],
    reservations: run.input.allocations.map(reservation),
    actions: run.actions,
    expected: run.result,
  });
}
function workspaceFromTrace(root: Dict, version: number) {
  const restored = decodeProject(
    JSON.stringify(root.workspace),
    version >= 3,
    version >= 4,
    version >= 5,
    version === 6,
  );
  if (restored.workspace.snapshot.files.length || restored.positions.size)
    throw new Error("Trace input contains unrelated project content");
  if (Object.hasOwn(root, "resourceProfile") && (version < 3 || root.resourceProfile !== null)) {
    const configured = restored.workspace.dispatch({
      type: "SET_RESOURCE_PROFILE",
      profile: root.resourceProfile,
      source: "PROJECT_LOAD",
      id: "trace-resource",
    });
    if (!configured.ok) throw new Error(configured.message);
  }
  for (const fault of array(root.faults, faultLimit)) {
    if (version < 4 && isLatentFault(fault))
      throw new Error("Legacy trace cannot contain an MLA geometry fault");
    const result = restored.workspace.dispatch({
      type: "PUT_FAULT",
      fault: fault as Fault,
      id: "trace-fault",
      source: "PROJECT_LOAD",
    });
    if (!result.ok) throw new Error(result.message);
  }
  const items = array(root.reservations, reservationLimit).map((item) => {
    const row = object(item, ["id", "ownerId", "deviceId", "kind", "requestedBytes", "method"]);
    for (const key of ["id", "ownerId", "deviceId", "kind", "method"]) text(row[key], 128);
    integer(row.requestedBytes, 1, Number.MAX_SAFE_INTEGER);
    return row as Reservation;
  });
  const seeded = restored.workspace.dispatch({
    type: "ALLOCATE",
    allocations: items,
    source: "PROJECT_LOAD",
    id: "trace-reservations",
  });
  if (!seeded.ok) throw new Error(seeded.message);
  return restored.workspace;
}
function runAction(input: unknown, version: number): RecordedStep {
  const row = object(input, ["command", "status", "steps"]);
  const type = (row.command as Dict | null)?.type;
  const command = object(
    row.command,
    type === "RUN_ENGINE_COMMAND" ? ["type", "settings"] : ["type"],
  );
  if (type === "RUN_ENGINE_COMMAND") {
    const candidate = command.settings as Dict | null;
    const hasPrefix = !!candidate && version >= 5 && Object.hasOwn(candidate, "sharedPrefixTokens");
    const hasShards = !!candidate && version === 6 && Object.hasOwn(candidate, "gpuPlacement");
    const settings = object(command.settings, [
      ...engineKeys,
      ...(hasPrefix ? ["sharedPrefixTokens"] : []),
      ...(hasShards ? ["gpuPlacement"] : []),
    ]);
    if (hasShards)
      readGpuPlacement(settings.gpuPlacement, integer(settings.gpuLayers, 0, 1_000_000_000));
    if (hasPrefix) integer(settings.sharedPrefixTokens, 1, Number.MAX_SAFE_INTEGER);
    for (const key of ["engineDeviceId", "modelDeviceId", "engine", "model", "precision"])
      text(settings[key], 128);
    if (!isSimulationEngine(settings.engine)) throw new Error("Unsupported trace engine");
    for (const key of ["context", "gpuLayers", "parallel"])
      integer(settings[key], 0, 1_000_000_000);
  } else if (!controlNames.some((control) => control === type))
    throw new Error("Unknown trace action");
  const status = text(row.status, 16);
  if (!statuses.includes(status)) throw new Error("Unknown trace status");
  return { command: command as RunCommand, status, steps: integer(row.steps, 0, maxEvents) };
}
export function validateTrace(input: unknown): StoredTrace {
  const versionRef = (input as Dict | null)?.versions;
  const version = (versionRef as Dict | null)?.schemaVersion;
  if (
    version !== 1 &&
    version !== 2 &&
    version !== 3 &&
    version !== 4 &&
    version !== 5 &&
    version !== 6
  )
    throw new Error("Unsupported trace rule or version");
  const root = object(input, [
    "versions",
    "workspace",
    "faults",
    "reservations",
    "actions",
    "expected",
    ...(version >= 2 ? ["resourceProfile"] : []),
  ]);
  if (
    firstDifference(
      root.versions,
      version === 6
        ? versions6
        : version === 5
          ? versions5
          : version === 4
            ? versions4
            : version === 3
              ? versions3
              : version === 2
                ? versions2
                : versions,
      "versions",
    )
  )
    throw new Error("Unsupported trace rule or version");
  const workspace = workspaceFromTrace(root, version);
  const actions = array(root.actions, runLimit).map((value) => runAction(value, version));
  const sharing =
    (workspace.snapshot.deployment?.sharedPrefixTokens ?? 0) > 0 ||
    actions.some(
      ({ command }) =>
        command.type === "RUN_ENGINE_COMMAND" && (command.settings.sharedPrefixTokens ?? 0) > 0,
    );
  const sharded =
    requiresShardedProject(workspace) ||
    actions.some(
      ({ command }) => command.type === "RUN_ENGINE_COMMAND" && command.settings.gpuPlacement,
    );
  if (Boolean(sharded) !== (version === 6))
    throw new Error("Trace GPU placement does not match the schema");
  if (version < 6 && sharing !== (version === 5))
    throw new Error("Trace prefix input does not match the schema");
  const modern =
    isNewEngine(workspace.snapshot.deployment?.engine) ||
    actions.some(
      ({ command }) =>
        command.type === "RUN_ENGINE_COMMAND" && isNewEngine(command.settings.engine),
    );
  const expanded = architectureSchemaNeeded(
    workspace.snapshot,
    actions.flatMap(({ command }) =>
      command.type === "RUN_ENGINE_COMMAND" ? [command.settings.model] : [],
    ),
  );
  if (version < 5 && expanded !== (version === 4))
    throw new Error("Trace model architecture does not match the schema");
  if (version < 4 && modern !== (version === 3))
    throw new Error("Trace framework does not match the schema");
  if (
    !actions.length ||
    !["START_SIMULATION", "STEP_SIMULATION", "RUN_SIMULATION", "RUN_ENGINE_COMMAND"].includes(
      actions[0].command.type,
    )
  )
    throw new Error("Missing initial trace action");
  if (
    actions
      .slice(0, -1)
      .some(
        ({ command }) => command.type === "STOP_SIMULATION" || command.type === "RESET_SIMULATION",
      )
  )
    throw new Error("Trace includes actions after its stopping point");
  const expected = object(root.expected, ["status", "events", "allocations"]);
  if (!statuses.includes(text(expected.status, 16))) throw new Error("Invalid trace endpoint");
  for (const [index, event] of array(expected.events, maxEvents).entries()) {
    const item = object(event, [
      "mode",
      "id",
      "source",
      "target",
      "type",
      "before",
      "after",
      "diagnostic",
    ]);
    if (item.mode !== "Simulation" || item.source !== "simulation-engine" || item.id !== index + 1)
      throw new Error("Invalid trace event order or source");
    text(item.target, 128);
    text(item.type, 64);
  }
  const seen = new Set<string>();
  for (const value of array(expected.allocations, reservationLimit + (version === 6 ? 12 : 8))) {
    const entry = object(value, [
      "id",
      "ownerId",
      "deviceId",
      "kind",
      "requestedBytes",
      "allocatedBytes",
      "method",
      "status",
    ]);
    for (const key of ["id", "ownerId", "deviceId", "kind", "method"]) text(entry[key], 128);
    if (entry.status !== "ALLOCATED" || seen.has(entry.id as string))
      throw new Error("Invalid trace allocation");
    seen.add(entry.id as string);
    integer(entry.requestedBytes, 1, Number.MAX_SAFE_INTEGER);
    integer(entry.allocatedBytes, 1, Number.MAX_SAFE_INTEGER);
  }
  return structuredClone(root) as unknown as StoredTrace;
}
export type TraceResult =
  | { ok: true; events: number; actions: number; status: string; allocations: number }
  | { ok: false; at: string; reason: string };
function replayMismatch(trace: StoredTrace, at: string, actual: unknown): TraceResult {
  const reason = "Recorded evidence differs from recomputation";
  if (trace.versions.schemaVersion !== 6) return { ok: false, at, reason };
  // The comparison path is one-based. Walk only the path computed by this module;
  // identify the nearest corresponding card (or allocation) in observed evidence.
  const parts = at.split(/\.|(?=\[)/);
  const readCard = (root: unknown) => {
    let node = root;
    let id: string | undefined;
    for (const part of parts) {
      if (Array.isArray(node) && /^\[[1-9]\d*\]$/.test(part))
        node = node[Number(part.slice(1, -1)) - 1];
      else if (node && typeof node === "object" && Object.hasOwn(node, part))
        node = (node as Dict)[part];
      else break;
      if (node && typeof node === "object" && typeof (node as Dict).deviceId === "string")
        id = (node as Dict).deviceId as string;
    }
    return id;
  };
  const observed = readCard(actual);
  const expected = readCard(trace.expected);
  const detail =
    expected && observed && expected !== observed
      ? ` (stored device: ${expected}; recomputed device: ${observed})`
      : expected || observed
        ? ` (device: ${observed ?? expected})`
        : "";
  return { ok: false, at, reason: reason + detail };
}
export function replayTrace(input: StoredTrace): TraceResult {
  const trace = validateTrace(input);
  const workspace = workspaceFromTrace(trace as unknown as Dict, trace.versions.schemaVersion);
  for (const [index, entry] of trace.actions.entries()) {
    const at = `actions[${index + 1}]`;
    const prior = workspace.snapshot.revision;
    const action = workspace.dispatch({
      ...entry.command,
      source: "INTERNAL",
      id: "trace-replay",
      expectedRevision: prior,
    });
    if (!action.ok) return { ok: false, at, reason: action.message };
    if (action.revision === prior)
      return { ok: false, at, reason: "Action did not advance the replay" };
    const state = workspace.snapshot;
    if ((state.deployment?.status ?? "idle") !== entry.status)
      return { ok: false, at: `${at}.status`, reason: "Logical status differs" };
    if ((state.deployment?.events.length ?? 0) !== entry.steps)
      return { ok: false, at: `${at}.steps`, reason: "Logical stopping step differs" };
    if (entry.steps) {
      const actual = plain((state.deployment?.events ?? []).map(normalizedEvent));
      const first = firstDifference(
        trace.expected.events.slice(0, actual.length),
        actual,
        "events",
      );
      if (first) return replayMismatch(trace, first, { events: actual });
    }
  }
  const result = workspace.lastRun?.result;
  if (!result) return { ok: false, at: "result", reason: "No deployment result was recomputed" };
  const observed = plain(result);
  const delta =
    firstDifference(trace.expected.events, observed.events, "events") ??
    firstDifference(trace.expected.allocations, observed.allocations, "allocations") ??
    firstDifference(trace.expected.status, observed.status, "status");
  if (delta) return replayMismatch(trace, delta, observed);
  return {
    ok: true,
    events: observed.events.length,
    actions: trace.actions.length,
    status: observed.status,
    allocations: observed.allocations.length,
  };
}
