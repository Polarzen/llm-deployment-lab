import { prepareDeployment } from "./deployment.ts";
import type { Binding } from "./deployment-binding.ts";
import { allocate, expertParameters } from "./domain.ts";
import type { Fault } from "./faults.ts";
import { framework, isNewEngine } from "./inference-frameworks.ts";
import type { SimulationEvent } from "./lab.ts";
import type { RunRecord } from "./run-record.ts";
import type { prefixEvidence } from "./shared-prefix.ts";
import type { Device, WorkspaceSnapshot } from "./workspace.ts";
import { deviceLabels } from "./workspace-identity.ts";

export const pools = ["gpu", "ram", "storage"] as const;
export type Pool = (typeof pools)[number];
export function eventLink(event: SimulationEvent, b: Binding) {
  const { host, cpu, gpu, ram, engine, os, modelDevice, storage } = b;
  const input = event.diagnostic.inputs as { poolTarget?: string; fault?: Fault };
  const fault = event.type === "FAULT_APPLIED" ? input.fault : undefined;
  const selected = b.selectedGpus.map((row) => row.device);
  const selectedTarget = (id?: string) =>
    selected.find((d) => d.id === id) ?? (selected.length <= 1 ? gpu : undefined);
  const hardware = (resource?: Device) => (resource ? [resource, host] : []);
  function targets() {
    switch (event.type) {
      case "GPU_MEMORY_EXCEEDED":
      case "GPU_DEVICE_UNAVAILABLE":
        return hardware(selectedTarget(input.poolTarget ?? event.target));
      case "SYSTEM_MEMORY_EXCEEDED":
        return hardware(ram);
      case "STORAGE_CAPACITY_EXCEEDED":
        return hardware(storage[0]);
      case "RESOURCE_CHECK_COMPLETED":
        return [
          ...(selected.length ? selected : [gpu]),
          ram,
          event.after.capacity?.storage ? storage[0] : undefined,
          host,
        ].filter((d) => d !== undefined);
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
        return hardware(fault.kind === "ram-pressure" ? ram : selectedTarget(fault.target));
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
  const resourceFramework = framework(settings.engine);
  const kvEvidence = steps.find((e) => e.type === "KV_CACHE_ESTIMATED")?.diagnostic.inputs as
    | {
        slots?: number;
        logicalTokens?: number;
        paddingBytes?: number;
        latentBytes?: number;
        ropeKeyBytes?: number;
        bytesPerTokenPerSequence?: number;
        prefix?: ReturnType<typeof prefixEvidence>;
      }
    | undefined;
  const check = steps.find((e) => e.type === "RESOURCE_CHECK_COMPLETED");
  const weights = check?.after.weightBytes,
    kv = check?.after.kvBytes;
  const splitWeights = weights == null ? undefined : allocate(config, model, weights, 0);
  const splitKv = kv == null ? undefined : allocate(config, model, 0, kv);
  const additions = after.allocations.filter(
    (a) =>
      a.ownerId === settings.engineDeviceId && !before.allocations.some((old) => old.id === a.id),
  );
  const gpuShards = check?.after.capacity?.gpuShards ?? [];
  const accounts = pools.map((pool) => {
    const splitGpu = pool === "gpu" && binding.selectedGpus.length > 1;
    const device = splitGpu ? undefined : pool === "storage" ? binding.storage[0] : binding[pool];
    const result = splitGpu ? undefined : check?.after.capacity?.[pool];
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
      margin:
        device && result && !unavailable ? result.availableBytes - result.requiredBytes : null,
      weights: splitGpu || pool === "storage" ? undefined : splitWeights?.[pool],
      kv: splitGpu || pool === "storage" ? undefined : splitKv?.[pool],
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
    gpuShards: gpuShards.map((row) => {
      const commits = additions.filter((a) => a.deviceId === row.deviceId);
      return { ...row, addedBytes: commits.reduce((n, a) => n + a.allocatedBytes, 0) };
    }),
    labels: deviceLabels(before.devices),
    lostEdges: [] as string[],
    stale: false,
    limited: !record || record.overflow,
    storageUnknown: fileEvidence.bytes === null,
    layout: isNewEngine(settings.engine) ? "f16-f16" : after.resourceProfile?.kvLayout,
    rule: resourceFramework.rule ?? after.resourceProfile?.rule,
    framework: resourceFramework.label,
    engineVersion: resourceFramework.version,
    frameworkEvidence: isNewEngine(settings.engine)
      ? {
          slots: kvEvidence?.slots ?? null,
          logicalTokens: kvEvidence?.logicalTokens ?? null,
          paddingBytes: kvEvidence?.paddingBytes ?? null,
          bytesPerSlot: kvEvidence?.bytesPerTokenPerSequence ?? null,
          prefix: kvEvidence?.prefix ?? null,
        }
      : null,
    modelEvidence: {
      id: model.id,
      architecture: steps.some((event) => event.type === "MODEL_METADATA_RESOLVED")
        ? model.architecture
        : null,
      experts: steps.some((event) => event.type === "WEIGHTS_MEMORY_ESTIMATED")
        ? expertParameters(model)
        : null,
      latentBytes: kvEvidence?.latentBytes ?? null,
      ropeKeyBytes: kvEvidence?.ropeKeyBytes ?? null,
    },
    check: check?.id,
    checkRule: check?.diagnostic.rule,
  };
}
export type Diagnosis = ReturnType<typeof capture>;

export function diagnosisCommittedBytes(run: Pick<Diagnosis, "accounts" | "gpuShards">) {
  // Explicit single-card runs also expose a legacy GPU account; count it only once.
  return run.accounts.reduce(
    (sum, account) =>
      sum +
      (account.pool === "gpu" && run.gpuShards.length
        ? run.gpuShards.reduce((total, card) => total + card.addedBytes, 0)
        : account.added),
    0,
  );
}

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
  return history.map((run) => {
    const lostEdges = new Set(run.lostEdges);
    for (const edge of run.binding.edges) {
      if (
        !after.connections.some(
          (now) =>
            now.id === edge.id &&
            now.kind === edge.kind &&
            now.from === edge.from &&
            now.to === edge.to,
        )
      )
        lostEdges.add(edge.id);
    }
    return lostEdges.size === run.lostEdges.length
      ? run
      : { ...run, lostEdges: [...lostEdges], stale: true };
  });
}

// Historical or ambiguous failures must not lead to a live capacity edit.
export function capacityRepairTarget(state: WorkspaceSnapshot, run: Diagnosis | undefined) {
  const terminal = state.deployment?.events.at(-1);
  const outcome = run?.events.at(-1);
  if (
    state.deployment?.status !== "failed" ||
    run?.status !== "failed" ||
    run.stale ||
    run.limited ||
    !outcome ||
    outcome.reason ||
    terminal?.id !== outcome.id ||
    terminal.type !== outcome.type
  )
    return null;
  const pool =
    outcome.type === "GPU_MEMORY_EXCEEDED"
      ? "gpu"
      : outcome.type === "SYSTEM_MEMORY_EXCEEDED"
        ? "ram"
        : outcome.type === "STORAGE_CAPACITY_EXCEEDED"
          ? "storage"
          : null;
  if (!pool || (pool === "storage" && run.storageUnknown)) return null;
  const account = run.accounts.find((a) => a.pool === pool);
  const device = state.devices.find((d) => d.id === outcome.ids[0] && d.kind === pool);
  if (
    !device?.enabled ||
    device.id !== account?.device?.id ||
    device.capacityBytes === undefined ||
    device.capacityBytes !== account.device.capacityBytes ||
    !account.result ||
    account.unavailable ||
    account.margin === null ||
    account.margin >= 0
  )
    return null;
  return {
    serial: run.serial,
    deviceId: device.id,
    capacityBytes: device.capacityBytes,
    requiredBytes: account.result.requiredBytes,
    checkedAvailableBytes: account.result.availableBytes,
    shortfallBytes: -account.margin,
    link: outcome,
  };
}

type Account = Diagnosis["accounts"][number];
export function poolStatus(a: Account, storageUnknown: boolean) {
  if (!a.device) return "未挂载，预算不适用";
  if (a.unavailable) return "设备不可用，无法比较预算";
  if (a.pool === "storage" && storageUnknown) return "未知，缺少文件大小";
  if (!a.result || a.margin === null) return "未检查";
  return a.margin === 0 ? "恰满" : a.margin > 0 ? "满足" : "不足";
}

// A lost edge blocks navigation permanently. Only the affected pool and
// dependents of shared CPU, OS, engine or model edges lose numeric continuity.
function dependencies(run: Diagnosis, account: Account) {
  const common = [run.binding.cpu.id, run.binding.os.id];
  return run.binding.edges.filter(
    (e) => e.kind !== "CONTAINS" || common.includes(e.to) || e.to === account.device?.id,
  );
}
function discontinuity(a: Diagnosis, b: Diagnosis, left: Account, right: Account) {
  if (a.limited || b.limited) return "记录超限或缺失";
  if (!left.device || !right.device) return "设备未挂载";
  if (left.device.id !== right.device.id) return "设备已更换";
  const previous = dependencies(a, left),
    current = dependencies(b, right);
  for (const [run, edges] of [
    [a, previous],
    [b, current],
  ] as const) {
    if (run.stale && !run.lostEdges.length) return "身份连续性未知";
    if (!edges.some((e) => e.to === left.device?.id && e.kind === "CONTAINS") || edges.length < 5)
      return "绑定证据不完整";
    for (const edge of edges)
      if (run.lostEdges.includes(edge.id))
        return edge.to === left.device.id ? "资源池关系已变" : "共同依赖已变";
  }
  if (
    previous.length !== current.length ||
    !previous.every((e) =>
      current.some((n) => n.id === e.id && n.kind === e.kind && n.from === e.from && n.to === e.to),
    )
  )
    return "依赖连接已变";
  return null;
}

export function compareDiagnosis(a: Diagnosis, b: Diagnosis) {
  const aa = { ...a.settings, sharedPrefixTokens: a.settings.sharedPrefixTokens ?? 0 };
  const bb = { ...b.settings, sharedPrefixTokens: b.settings.sharedPrefixTokens ?? 0 };
  const entries: [string, (typeof aa)[keyof typeof aa]][] = Object.entries(aa);
  if (!aa.gpuPlacement && bb.gpuPlacement) entries.push(["gpuPlacement", undefined]);
  const changes = entries
    .filter(([k, v]) =>
      k === "gpuPlacement"
        ? JSON.stringify(bb.gpuPlacement) !== JSON.stringify(v)
        : bb[k as keyof typeof bb] !== v,
    )
    .map(([k, v]) => [k, v, bb[k as keyof typeof bb]]);
  const differences = a.accounts.map((left, i) => {
    const right = b.accounts[i];
    const reason = discontinuity(a, b, left, right);
    const capacityReason =
      reason ??
      (left.device?.capacityBytes === undefined || right.device?.capacityBytes === undefined
        ? "容量未知"
        : null);
    const deltaReason =
      reason ??
      (a.settings.model !== b.settings.model
        ? "模型不同"
        : a.layout !== b.layout
          ? "布局不同"
          : a.rule !== b.rule || a.checkRule !== b.checkRule
            ? "规则不同"
            : left.margin === null
              ? poolStatus(left, a.storageUnknown)
              : right.margin === null
                ? poolStatus(right, b.storageUnknown)
                : !a.checkRule
                  ? "检查依据缺失"
                  : null);
    const budgetCause =
      reason ??
      (!left.device ||
      !right.device ||
      !left.prior ||
      !right.prior ||
      left.prior.available === null ||
      right.prior.available === null ||
      !left.result ||
      !right.result ||
      left.unavailable ||
      right.unavailable
        ? "缺少两次有效预算检查"
        : null);
    const budgetComponents =
      budgetCause !== null ||
      !left.result ||
      !right.result ||
      !left.prior ||
      !right.prior ||
      left.prior.available === null ||
      right.prior.available === null
        ? null
        : {
            available: right.result.availableBytes - left.result.availableBytes,
            reserved: right.prior.reserved - left.prior.reserved,
            occupied: right.prior.allocated - left.prior.allocated,
            pressure:
              right.prior.available -
              right.result.availableBytes -
              (left.prior.available - left.result.availableBytes),
          };
    const canMeasureCrossRule =
      !reason &&
      a.settings.model === b.settings.model &&
      a.settings.precision === b.settings.precision &&
      a.layout === b.layout &&
      !left.unavailable &&
      !right.unavailable &&
      left.result !== undefined &&
      right.result !== undefined &&
      (a.frameworkEvidence !== null || b.frameworkEvidence !== null);
    const cacheDelta =
      left.pool === "gpu" &&
      !reason &&
      !left.unavailable &&
      !right.unavailable &&
      a.modelEvidence.architecture !== null &&
      b.modelEvidence.architecture !== null &&
      a.settings.precision === b.settings.precision &&
      a.settings.context === b.settings.context &&
      a.settings.parallel === b.settings.parallel &&
      a.settings.gpuLayers === b.settings.gpuLayers &&
      a.layout === b.layout &&
      a.rule === b.rule &&
      left.kv != null &&
      right.kv != null
        ? right.kv - left.kv
        : null;
    return {
      pool: left.pool,
      cacheDelta,
      demandDelta:
        canMeasureCrossRule && left.result && right.result
          ? right.result.requiredBytes - left.result.requiredBytes
          : null,
      budgetDelta:
        canMeasureCrossRule && right.margin !== null && left.margin !== null
          ? right.margin - left.margin
          : null,
      committedDelta: canMeasureCrossRule ? right.added - left.added : null,
      capacityReason,
      budgetCause,
      budgetComponents,
      deltaReason,
      capacity:
        capacityReason === null &&
        right.device?.capacityBytes !== undefined &&
        left.device?.capacityBytes !== undefined
          ? right.device.capacityBytes - left.device.capacityBytes
          : null,
      delta:
        deltaReason === null && right.margin !== null && left.margin !== null
          ? right.margin - left.margin
          : null,
    };
  });
  const gpu = differences.find((d) => d.pool === "gpu");
  const prefixOnly =
    changes.length === 1 &&
    changes[0][0] === "sharedPrefixTokens" &&
    gpu?.budgetComponents !== null &&
    gpu?.budgetComponents !== undefined &&
    Object.values(gpu.budgetComponents).every((v) => v === 0) &&
    gpu.cacheDelta !== null &&
    a.rule === b.rule &&
    a.binding.gpu?.id === b.binding.gpu?.id &&
    JSON.stringify(a.events.flatMap((e) => (e.fault ? [e.fault] : []))) ===
      JSON.stringify(b.events.flatMap((e) => (e.fault ? [e.fault] : [])));
  return { changes, differences, prefixOnly };
}
