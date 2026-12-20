import { queryContextCapacity } from "./context-capacity.ts";
import {
  assertSettings,
  type DeploymentSettings,
  prepareDeployment,
  simulateDeployment,
} from "./deployment.ts";
import { capacityRepairTarget, ledger, pools } from "./deployment-diagnosis.ts";
import { allocate } from "./domain.ts";
import { isNewEngine } from "./inference-frameworks.ts";
import { type KvLayout, kvLayouts } from "./kv-layout.ts";
import { phase3ResourceRules, resourceRules } from "./resource-evidence.ts";
import { readResourceProfile } from "./resource-profile.ts";
import { normalizedEvent } from "./run-record.ts";
import type { Action, ResourceKind, Result, Workspace, WorkspaceSnapshot } from "./workspace.ts";

export type RepairChange =
  | { kind: "capacity"; deviceId: string; value: number }
  | { kind: "context" | "parallel" | "gpuLayers"; value: number }
  | { kind: "kvLayout"; value: KvLayout }
  | { kind: "precision"; value: "int8" };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const validBytes = (n: number) => Number.isSafeInteger(n) && n >= 0;

function settings(plan: NonNullable<WorkspaceSnapshot["deployment"]>): DeploymentSettings {
  const { status: _status, events: _events, ...input } = plan;
  return input;
}
function evaluate(
  state: WorkspaceSnapshot,
  plan: DeploymentSettings,
  observed?: WorkspaceSnapshot["allocations"],
) {
  const prep = prepareDeployment(state, plan);
  const simulation = observed ? undefined : simulateDeployment(state, plan);
  const status = simulation?.status ?? state.deployment?.status;
  const events = simulation?.events ?? state.deployment?.events ?? [];
  if (status !== "ready" && status !== "failed") throw Error("缺少终态模拟结果");
  const checked = events.find((e) => e.type === "RESOURCE_CHECK_COMPLETED");
  const cache = events.find((e) => e.type === "KV_CACHE_ESTIMATED");
  const weight = checked?.after.weightBytes ?? null;
  const kv = checked?.after.kvBytes ?? null;
  const splitWeight = weight === null ? null : allocate(prep.config, prep.model, weight, 0);
  const splitKv = kv === null ? null : allocate(prep.config, prep.model, 0, kv);
  const detail = cache?.diagnostic.inputs as
    | {
        kBytes?: number;
        vBytes?: number;
        slots?: number;
        latentBytes?: number;
        ropeKeyBytes?: number;
      }
    | undefined;
  const owner = plan.engineDeviceId;
  const allocations = simulation
    ? simulation.allocations.map((a) => ({ ...a, allocatedBytes: a.requestedBytes }))
    : (observed ?? []).filter((a) => a.ownerId === owner);
  const rows = pools.map((pool) => {
    const device = pool === "storage" ? prep.storage[0] : prep[pool];
    const check = checked?.after.capacity?.[pool];
    const range = !device
      ? "unmounted"
      : !checked
        ? "unchecked"
        : pool === "storage" && prep.fileEvidence.bytes === null
          ? "unknown"
          : check
            ? "checked"
            : "unchecked";
    const before = device ? ledger(state, device) : undefined;
    const addedByKind: Partial<Record<ResourceKind, number>> = {};
    let added = 0;
    for (const allocation of allocations) {
      if (allocation.deviceId !== device?.id) continue;
      const { kind, allocatedBytes } = allocation;
      added += allocatedBytes;
      addedByKind[kind] = (addedByKind[kind] ?? 0) + allocatedBytes;
    }
    return {
      pool,
      deviceId: device?.id ?? null,
      capacity: device?.capacityBytes ?? null,
      reserved: device?.reservedBytes ?? null,
      previous: before?.allocated ?? null,
      range,
      required: check?.requiredBytes ?? null,
      available: check?.availableBytes ?? null,
      margin: check ? check.availableBytes - check.requiredBytes : null,
      weights: pool === "storage" ? null : (splitWeight?.[pool] ?? null),
      cache: pool === "storage" ? null : (splitKv?.[pool] ?? null),
      added,
      addedByKind,
    };
  });
  return {
    status,
    rows,
    weight,
    kv,
    check: checked?.id ?? null,
    checkRule: checked?.diagnostic.rule ?? null,
    cacheRule: cache?.diagnostic.rule ?? null,
    rule: state.resourceProfile?.rule ?? resourceRules,
    file: prep.fileEvidence,
    slots: detail?.slots ?? plan.context * plan.parallel,
    k: detail?.kBytes ?? (prep.frameworkEngine || kv === null ? null : kv / 2),
    v: detail?.vBytes ?? (prep.frameworkEngine || kv === null ? null : kv / 2),
    latent: detail?.latentBytes ?? null,
    rope: detail?.ropeKeyBytes ?? null,
    scope: rows.some((r) => r.range === "unknown")
      ? ("memory-only" as const)
      : ("modeled" as const),
    terminal: events.at(-1)?.type ?? null,
    events,
  };
}
export type RepairEvidence = ReturnType<typeof evaluate>;
export type RepairSession = NonNullable<ReturnType<typeof openRepairComparison>>;

export function openRepairComparison(workspace: Workspace) {
  const state = workspace.snapshot;
  const diagnosis = workspace.diagnoses.at(-1);
  const record = workspace.lastRun;
  const plan = state.deployment;
  if ((plan?.gpuPlacement?.shards.length ?? 0) > 1) return null;
  if (!plan || !diagnosis || !record || !capacityRepairTarget(state, diagnosis)) return null;
  if (
    plan.events.some(
      (event) =>
        event.type === "GPU_DEVICE_UNAVAILABLE" ||
        event.type === "ENGINE_PROFILE_CONFLICT" ||
        event.type === "MODEL_METADATA_MISSING",
    )
  )
    return null;
  if (state.allocations.some((a) => a.ownerId === plan.engineDeviceId)) return null;
  try {
    const original = evaluate(state, settings(plan));
    if (
      !same(original.events.map(normalizedEvent), plan.events.map(normalizedEvent)) ||
      !same(record.result.events, plan.events.map(normalizedEvent))
    )
      return null;
    const seen = pools.every((pool) => {
      const a = diagnosis.accounts.find((r) => r.pool === pool);
      const r = original.rows.find((r) => r.pool === pool);
      return (
        a?.result?.requiredBytes === (r?.required ?? undefined) &&
        a?.result?.availableBytes === (r?.available ?? undefined)
      );
    });
    if (!seen || !original.check) return null;
    return {
      workspace,
      revision: state.revision,
      epoch: workspace.runEpoch,
      serial: diagnosis.serial,
      original,
      diagnosis,
      state,
      plan: settings(plan),
    };
  } catch {
    return null;
  }
}

export function repairCurrent(session: RepairSession, workspace: Workspace) {
  return (
    session.workspace === workspace &&
    session.revision === workspace.snapshot.revision &&
    session.epoch === workspace.runEpoch &&
    session.serial === workspace.diagnoses.at(-1)?.serial
  );
}

function capacityRow(s: RepairSession, deviceId: string) {
  return s.original.rows.find(
    (row) => row.deviceId === deviceId && row.range === "checked" && (row.margin ?? 0) < 0,
  );
}

/** Capacity that exactly fills this pool under the original run's inputs. */
export function minimumRepairCapacity(
  session: RepairSession,
  deviceId: string,
): { total: number; increase: number } | null {
  const row = capacityRow(session, deviceId);
  if (!row || row.capacity === null || row.required === null || row.previous === null) return null;
  let total = row.required + (row.reserved ?? 0) + row.previous;
  for (const { fault } of session.diagnosis.events) {
    if (
      fault?.target === deviceId &&
      (fault.kind === "vram-pressure" || fault.kind === "ram-pressure")
    )
      total += fault.bytes;
  }
  return validBytes(total) && total > row.capacity
    ? { total, increase: total - row.capacity }
    : null;
}

function variant(s: RepairSession, change: RepairChange) {
  const state = s.state;
  const plan = s.plan;
  const model = prepareDeployment(state, plan).model;
  if (change.kind === "capacity") {
    const row = capacityRow(s, change.deviceId);
    const device = state.devices.find((d) => d.id === change.deviceId);
    if (!row || !device || device.capacityBytes === undefined)
      throw Error("设备不是本轮已确认的容量故障目标");
    if (!validBytes(change.value) || change.value <= device.capacityBytes)
      throw Error("请输入大于原容量的安全整数字节值");
    return {
      old: device.capacityBytes,
      plan,
      state: {
        ...state,
        devices: state.devices.map((d) =>
          d.id === device.id ? { ...d, capacityBytes: change.value } : d,
        ),
      },
    };
  }
  if (change.kind === "kvLayout") {
    const old = state.resourceProfile?.kvLayout ?? "f16-f16";
    if (isNewEngine(plan.engine)) throw Error("该框架固定使用 F16/F16 缓存");
    if (kvLayouts.indexOf(change.value) <= kvLayouts.indexOf(old))
      throw Error("只比较不同于当前、且能节省缓存的布局");
    const profile = readResourceProfile({
      rule: phase3ResourceRules,
      kvLayout: change.value,
      source: "GUI",
      location: "kvLayout",
    });
    assertSettings(plan, state.customModels, profile);
    return { old, plan, state: { ...state, resourceProfile: profile } };
  }
  const old = plan[change.kind];
  if (change.value === old) throw Error("候选与原值相同");
  if (change.kind === "precision") {
    if (isNewEngine(plan.engine) || plan.precision !== "fp16" || change.value !== "int8")
      throw Error("该部署不支持 FP16 到理想 INT8 的单项变化");
  } else if (
    !validBytes(change.value) ||
    (change.kind === "context" &&
      (change.value < Math.max(1, plan.sharedPrefixTokens ?? 0) || change.value >= plan.context)) ||
    (change.kind === "parallel" && (change.value < 1 || change.value >= plan.parallel)) ||
    (change.kind === "gpuLayers" && (change.value > model.layers || isNewEngine(plan.engine)))
  ) {
    throw Error("值超出当前配置或框架的单项调整范围");
  }
  const candidate = { ...plan, [change.kind]: change.value };
  assertSettings(candidate, state.customModels, state.resourceProfile);
  return { old, plan: candidate, state };
}

export function previewRepair(s: RepairSession, change: RepairChange) {
  try {
    const { old, state, plan } = variant(s, change);
    const expected = evaluate(state, plan);
    return { kind: "preview" as const, change, old, expected };
  } catch (error) {
    return { kind: "invalid" as const, change, reason: errorText(error) };
  }
}
export type RepairPreview = Extract<ReturnType<typeof previewRepair>, { kind: "preview" }>;

export function repairBound(s: RepairSession, kind: "context" | "parallel") {
  const max = s.plan[kind] - 1;
  const min = kind === "context" ? Math.max(1, s.plan.sharedPrefixTokens ?? 0) : 1;
  if (max < min) return { kind: "boundary" as const, reason: "已到合法下限" };
  const describe = (value: number) =>
    value === s.plan[kind] ? s.original : evaluate(s.state, { ...s.plan, [kind]: value });
  try {
    if (kind === "context") {
      const prep = prepareDeployment(s.state, s.plan);
      const result = queryContextCapacity({
        config: prep.config,
        model: prep.model,
        storageFileBytes: prep.fileEvidence.bytes,
        faultRun: prep.faultRun,
        kvProfile: prep.kvProfile,
        frameworkEngine: prep.frameworkEngine,
      });
      if (result.status === "indeterminate")
        return result.reason === "storage-capacity"
          ? { kind: "none" as const, reason: "虚拟存储独立不足；缩短上下文无法通过" }
          : { kind: "unknown" as const, reason: result.detail };
      if (result.status === "no-feasible-context")
        return { kind: "none" as const, reason: "最小合法上下文仍不足", first: describe(min) };
      if (result.max.context > max)
        return { kind: "unknown" as const, reason: "反查与原失败不一致" };
      const value = result.max.context;
      return {
        kind: "bound" as const,
        best: previewRepair(s, { kind, value }),
        next: describe(value + 1),
        nextValue: value + 1,
      };
    }
    // Fixed model and placement: physical slots (including fixed sharing)
    // and both aligned pool demands are nondecreasing in parallelism.
    const first = describe(min);
    if (first.status !== "ready")
      return { kind: "none" as const, reason: "并发为 1 仍不足", first };
    let lo = min;
    let hi = max;
    while (lo < hi) {
      const mid = lo + Math.ceil((hi - lo) / 2);
      if (describe(mid).status === "ready") lo = mid;
      else hi = mid - 1;
    }
    return {
      kind: "bound" as const,
      best: previewRepair(s, { kind, value: lo }),
      next: describe(lo + 1),
      nextValue: lo + 1,
    };
  } catch (error) {
    return { kind: "unknown" as const, reason: errorText(error) };
  }
}

type Body<T = Action> = T extends Action ? Omit<T, "id" | "source" | "expectedRevision"> : never;

function send(w: Workspace, body: Body, expectedRevision: number): Result {
  return w.dispatch({ ...body, id: "phase24-repair", source: "GUI", expectedRevision });
}
function changeAction(s: RepairSession, change: RepairChange, restore = false): Body {
  if (change.kind === "capacity") {
    const device = s.state.devices.find((d) => d.id === change.deviceId);
    return {
      type: "UPDATE_DEVICE",
      target: change.deviceId,
      patch: { capacityBytes: restore ? device?.capacityBytes : change.value },
    };
  }
  if (change.kind === "kvLayout")
    return restore
      ? s.state.resourceProfile
        ? { type: "SET_RESOURCE_PROFILE", profile: s.state.resourceProfile }
        : { type: "CLEAR_RESOURCE_PROFILE" }
      : { type: "SET_RESOURCE_PROFILE", profile: variant(s, change).state.resourceProfile };
  const value = restore ? s.plan[change.kind] : change.value;
  return {
    type: "CONFIGURE_DEPLOYMENT",
    settings: { ...s.plan, [change.kind]: value },
    raw: { [change.kind]: value },
  };
}

export type RepairReceipt = {
  session: RepairSession;
  selected: RepairPreview;
  committed: number;
  started: boolean;
  issue?: string;
};

export function commitRepair(
  s: RepairSession,
  workspace: Workspace,
  selection: RepairPreview,
  conflict: boolean,
) {
  if (conflict || workspace.inputsFrozen) return { reason: "草稿冲突或场景冻结" } as const;
  if (!repairCurrent(s, workspace)) return { reason: "预览已失效，请从最新诊断重新比较" } as const;
  const current = openRepairComparison(workspace);
  if (!current) return { reason: "原失败证据无法重新验证" } as const;
  const fresh = previewRepair(current, selection.change);
  if (
    fresh.kind !== "preview" ||
    fresh.expected.status !== "ready" ||
    !same(
      { ...fresh.expected, events: fresh.expected.events.map(normalizedEvent) },
      { ...selection.expected, events: selection.expected.events.map(normalizedEvent) },
    )
  )
    return { reason: "候选证据改变，或仍有不足" } as const;
  const applied = send(workspace, changeAction(current, fresh.change), current.revision);
  if (!applied.ok) return { reason: applied.message } as const;
  // A subscriber can synchronously edit after the commit. Pin start to
  // exactly the revision of this one change, not the subscriber's revision.
  const committed = current.revision + 1;
  const start = send(workspace, { type: "START_SIMULATION" }, committed);
  const receipt: RepairReceipt = {
    session: current,
    selected: fresh,
    committed,
    started: start.ok && workspace.snapshot.deployment?.status === "running",
    ...(!start.ok ? { issue: start.message } : {}),
  };
  return { receipt } as const;
}

export function compareRepairEvidence(expected: RepairEvidence, actual: RepairEvidence) {
  for (const key of [
    "status",
    "scope",
    "weight",
    "kv",
    "check",
    "k",
    "v",
    "slots",
    "latent",
    "rope",
    "rule",
    "cacheRule",
    "checkRule",
  ] as const) {
    if (expected[key] !== actual[key])
      return { field: key, expected: expected[key], actual: actual[key] };
  }
  for (const field of ["bytes", "rule"] as const) {
    if (expected.file[field] !== actual.file[field])
      return { field: "file." + field, expected: expected.file[field], actual: actual.file[field] };
  }
  for (const row of expected.rows) {
    const observed = actual.rows.find((r) => r.pool === row.pool);
    for (const key of [
      "deviceId",
      "range",
      "capacity",
      "reserved",
      "previous",
      "required",
      "available",
      "margin",
      "weights",
      "cache",
    ] as const) {
      if (row[key] !== observed?.[key])
        return { field: row.pool + "." + key, expected: row[key], actual: observed?.[key] ?? null };
    }
    const kinds = new Set([
      ...Object.keys(row.addedByKind),
      ...Object.keys(observed?.addedByKind ?? {}),
    ] as ResourceKind[]);
    for (const kind of kinds) {
      const expectedBytes = row.addedByKind[kind] ?? 0;
      const actualBytes = observed?.addedByKind[kind] ?? 0;
      if (expectedBytes !== actualBytes)
        return {
          field: `${row.pool}.addedByKind.${kind}`,
          expected: expectedBytes,
          actual: actualBytes,
        };
    }
    if (row.added !== observed?.added)
      return { field: `${row.pool}.added`, expected: row.added, actual: observed?.added ?? null };
  }
  return null;
}

export function repairRunEvidence(r: RepairReceipt, workspace: Workspace) {
  const record = workspace.lastRun;
  const plan = record?.input.deployment;
  if (
    workspace !== r.session.workspace ||
    !r.started ||
    !record ||
    record.input.revision !== r.committed ||
    !plan ||
    (record.result.status !== "ready" && record.result.status !== "failed")
  )
    return null;
  try {
    return evaluate(
      {
        ...workspace.snapshot,
        ...record.input,
        deployment: {
          ...plan,
          status: record.result.status,
          events: record.result.events.map((e) => ({ ...e, timestamp: 0 })),
        },
      },
      settings(plan),
      record.result.allocations.map((a) => ({ ...a, source: "INTERNAL" })),
    );
  } catch {
    return null;
  }
}

export function canRestoreRepair(r: RepairReceipt, w: Workspace, conflict: boolean) {
  const state = w.snapshot;
  if (
    w !== r.session.workspace ||
    w.inputsFrozen ||
    conflict ||
    state.deployment?.status !== "idle"
  )
    return false;
  if (!r.started) return state.revision === r.committed;
  const record = w.lastRun;
  return Boolean(
    record &&
      !record.overflow &&
      record.input.revision === r.committed &&
      (record.result.status === "ready" || record.result.status === "failed") &&
      (record.actions.at(-1)?.command.type === "STOP_SIMULATION" ||
        (record.result.status === "failed" &&
          record.actions.at(-1)?.command.type === "RESET_SIMULATION")) &&
      state.revision === r.committed + record.actions.length,
  );
}

export function restoreRepair(r: RepairReceipt, w: Workspace, conflict: boolean) {
  if (!canRestoreRepair(r, w, conflict))
    return { reason: "请先 Stop，或当前配置已改变，不能用旧值覆盖" } as const;
  const result = send(w, changeAction(r.session, r.selected.change, true), w.snapshot.revision);
  return result.ok ? ({ restored: true } as const) : ({ reason: result.message } as const);
}
