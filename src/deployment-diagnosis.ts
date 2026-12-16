import { prepareDeployment } from "./deployment.ts";
import type { Binding } from "./deployment-binding.ts";
import { allocate } from "./domain.ts";
import type { Fault } from "./faults.ts";
import type { SimulationEvent } from "./lab.ts";
import type { RunRecord } from "./run-record.ts";
import type { Device, WorkspaceSnapshot } from "./workspace.ts";

export const pools = ["gpu", "ram", "storage"] as const;
export type Pool = (typeof pools)[number];
export function eventLink(event: SimulationEvent, b: Binding) {
  const { host, cpu, gpu, ram, engine, os, modelDevice, storage } = b;
  const input = event.diagnostic.inputs as { poolTarget?: string; fault?: Fault };
  const fault = event.type === "FAULT_APPLIED" ? input.fault : undefined;
  const hardware = (resource?: Device) => (resource ? [resource, host] : []);
  function targets() {
    switch (event.type) {
      case "GPU_MEMORY_EXCEEDED":
      case "GPU_DEVICE_UNAVAILABLE":
        return hardware(gpu);
      case "SYSTEM_MEMORY_EXCEEDED":
        return hardware(ram);
      case "STORAGE_CAPACITY_EXCEEDED":
        return hardware(storage[0]);
      case "RESOURCE_CHECK_COMPLETED":
        return [gpu, ram, event.after.capacity?.storage ? storage[0] : undefined, host].filter(
          (d) => d !== undefined,
        );
      case "ENGINE_PROFILE_CONFLICT":
        return [engine, os];
      case "CONFIG_VALIDATED":
        return [engine, modelDevice, os, cpu, host];
      case "MODEL_METADATA_MISSING":
      case "MODEL_METADATA_RESOLVED":
      case "WEIGHTS_MEMORY_ESTIMATED":
      case "KV_CACHE_ESTIMATED":
        return [modelDevice, engine];
      case "FAULT_APPLIED":
        if (!fault) return [];
        if (fault.kind === "engine-conflict") return [engine, os];
        if (fault.kind === "metadata-missing") return [modelDevice, engine];
        return hardware(fault.kind === "ram-pressure" ? ram : gpu);
      case "SIMULATED_SERVICE_READY":
        return [engine, modelDevice, os];
    }
  }
  const devices = targets();
  const conflict = [
    input.poolTarget,
    fault?.target,
    event.target === "virtual-deployment" ? undefined : event.target,
  ].some((id) => id !== undefined && id !== devices[0]?.id);
  const ids = conflict ? [] : devices.map((d) => d.id);
  const edges = b.edges.filter((e) => ids.includes(e.from) && ids.includes(e.to));
  const reason = conflict ? "诊断目标与运行绑定冲突" : !ids.length ? "缺少运行目标" : undefined;
  return { ids, edges, reason, fault };
}

export function ledger(state: WorkspaceSnapshot, device: Device) {
  const entries = state.allocations
    .filter((a) => a.deviceId === device.id)
    .map(({ id, ownerId, kind, allocatedBytes }) => ({ id, ownerId, kind, allocatedBytes }));
  const allocated = entries.reduce((sum, a) => sum + a.allocatedBytes, 0);
  const reserved = device.reservedBytes ?? 0;
  return {
    entries,
    allocated,
    reserved,
    available:
      device.capacityBytes === undefined ? null : device.capacityBytes - reserved - allocated,
  };
}

// Called only for a committed terminal transition. Never retain the project,
// raw command, environment, virtual files or diagnostic input objects.
function capture(
  before: WorkspaceSnapshot,
  after: WorkspaceSnapshot,
  record: RunRecord | undefined,
  serial: number,
) {
  const plan = after.deployment;
  if (!plan) throw new Error("Missing completed deployment");
  const { events: steps, status, ...settings } = plan;
  const { binding, config, model, fileEvidence } = prepareDeployment(before, settings);
  const events = steps.map((e) => ({
    id: e.id,
    type: e.type,
    rule: e.diagnostic.rule,
    failed: e.after.status === "failed",
    ...eventLink(e, binding),
  }));
  const check = steps.find((e) => e.type === "RESOURCE_CHECK_COMPLETED");
  const weights = check?.after.weightBytes,
    kv = check?.after.kvBytes;
  const splitWeights = weights == null ? undefined : allocate(config, model, weights, 0);
  const splitKv = kv == null ? undefined : allocate(config, model, 0, kv);
  const additions = after.allocations.filter(
    (a) =>
      a.ownerId === settings.engineDeviceId && !before.allocations.some((old) => old.id === a.id),
  );
  const accounts = pools.map((pool) => {
    const device = pool === "storage" ? binding.storage[0] : binding[pool];
    const result = check?.after.capacity?.[pool];
    const unavailable = pool === "gpu" && events.some((e) => e.type === "GPU_DEVICE_UNAVAILABLE");
    const commits = additions
      .filter((a) => a.deviceId === device?.id)
      .map(({ id, ownerId, kind, allocatedBytes }) => ({ id, ownerId, kind, allocatedBytes }));
    return {
      pool,
      device,
      prior: device ? ledger(before, device) : undefined,
      result,
      unavailable,
      margin: result && !unavailable ? result.availableBytes - result.requiredBytes : null,
      weights: pool === "storage" ? undefined : splitWeights?.[pool],
      kv: pool === "storage" ? undefined : splitKv?.[pool],
      commits,
      added: commits.reduce((n, a) => n + a.allocatedBytes, 0),
    };
  });
  return {
    serial,
    status,
    settings,
    binding,
    events,
    accounts,
    stale: false,
    limited: !record || record.overflow,
    storageUnknown: fileEvidence.bytes === null,
    layout: after.resourceProfile?.kvLayout,
    rule: after.resourceProfile?.rule,
    check: check?.id,
    checkRule: check?.diagnostic.rule,
  };
}
export type Diagnosis = ReturnType<typeof capture>;

export function observeDiagnosis(
  history: Diagnosis[],
  before: WorkspaceSnapshot,
  after: WorkspaceSnapshot,
  record: RunRecord | undefined,
  direct: boolean,
) {
  const status = after.deployment?.status;
  if (
    (status === "failed" || status === "ready") &&
    (direct || before.deployment?.status !== status)
  ) {
    const run = capture(before, after, record, (history.at(-1)?.serial ?? 0) + 1);
    return [...history.slice(-1), run];
  }
  // Latch identity loss at the removal commit. Reusing the exact same IDs
  // later must never make an old binding live again.
  if (
    after.connections.length >= before.connections.length &&
    after.devices.length >= before.devices.length
  )
    return history;
  return history.map((run) =>
    run.stale ||
    run.binding.edges.every((e) =>
      after.connections.some(
        (now) => now.id === e.id && now.kind === e.kind && now.from === e.from && now.to === e.to,
      ),
    )
      ? run
      : { ...run, stale: true },
  );
}
export function compareDiagnosis(a: Diagnosis, b: Diagnosis) {
  const changes = Object.entries(a.settings)
    .filter(([k, v]) => b.settings[k as keyof typeof b.settings] !== v)
    .map(([k, v]) => [k, v, b.settings[k as keyof typeof b.settings]]);
  const compatible =
    !a.limited &&
    !b.limited &&
    !a.stale &&
    !b.stale &&
    a.settings.model === b.settings.model &&
    a.layout === b.layout &&
    a.rule === b.rule &&
    a.checkRule === b.checkRule;
  const differences = a.accounts.map((left, i) => {
    const right = b.accounts[i];
    const comparable =
      compatible &&
      left.device !== undefined &&
      left.device.id === right.device?.id &&
      left.margin !== null &&
      right.margin !== null;
    return {
      pool: left.pool,
      delta:
        comparable && right.margin !== null && left.margin !== null
          ? right.margin - left.margin
          : null,
      capacity:
        comparable &&
        left.device?.capacityBytes !== undefined &&
        right.device?.capacityBytes !== undefined
          ? right.device.capacityBytes - left.device.capacityBytes
          : null,
    };
  });
  return { changes, differences };
}
