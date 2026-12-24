import {
  assertSettings,
  type DeploymentSettings,
  prepareDeployment,
  workspaceContextCapacity,
} from "./deployment.ts";
import { type Experiment, needsExperimentV8 } from "./experiment.ts";
import { gpuPlacementRule, type ShardCapacity, splitLayerCosts } from "./gpu-sharding.ts";
import {
  compareCoordinates,
  coordinateKey,
  expandMultiGpuGrid,
  type MultiGpuSweepPlan,
  readMultiGpuSweepPlan,
  type SweepCoordinate,
  type SweepGridPoint,
} from "./multi-gpu-sweep-plan.ts";
import type { PrefillRun } from "./prefill-scheduling.ts";
import type { Schedule, SchedulingSource } from "./request-scheduling.ts";
import { cardBills, memoryStats } from "./request-scheduling.ts";
import { readSchedulingInput, runSchedulingExperiment } from "./scheduling-evidence.ts";
import { captureSchedulingFacts, deriveSchedulingSource } from "./scheduling-source.ts";
import { planRules } from "./sweep-plan.ts";
import type { Device, Workspace, WorkspaceSnapshot } from "./workspace.ts";

const action = { id: "multi-gpu-sweep", source: "INTERNAL" } as const;
function settingsOf(state: WorkspaceSnapshot): DeploymentSettings {
  if (!state.deployment || state.deployment.status !== "idle")
    throw new Error("需要已应用且空闲的部署");
  const { status: _, events: __, ...settings } = state.deployment;
  return settings;
}
function candidate(
  settings: DeploymentSettings,
  coordinate: SweepCoordinate,
  plan: MultiGpuSweepPlan,
): DeploymentSettings {
  return {
    ...settings,
    context: coordinate.context,
    parallel: coordinate.parallel,
    gpuPlacement: {
      rule: gpuPlacementRule,
      shards: plan.deviceIds.map((deviceId, i) => ({ deviceId, layers: coordinate.layers[i] })),
    },
  };
}
function same(a: readonly unknown[], b: readonly unknown[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

type CardRow = Omit<ShardCapacity, "name" | "faultIds"> & {
  committed: { weights: number; kv: number; total: number };
};
type PoolRow = {
  capacity: number | null;
  reserved: number | null;
  other: number | null;
  budget: number | null;
  required: number | null;
  margin: number | null;
  committed: number;
  weights: { required: number | null; committed: number };
  kv: { required: number | null; committed: number };
  file: { required: number | null; committed: number };
};
function pool(
  device: Device | undefined,
  before: WorkspaceSnapshot,
  after: WorkspaceSnapshot,
  owner: string,
  check: { requiredBytes: number; availableBytes: number } | undefined,
  expected: { weights: number | null; kv: number | null; file: number | null },
): PoolRow {
  const member = (kind: string, required: number | null) => ({
    required,
    committed: device
      ? after.allocations
          .filter((a) => a.ownerId === owner && a.deviceId === device.id && a.kind === kind)
          .reduce((n, a) => n + a.allocatedBytes, 0)
      : 0,
  });
  return {
    weights: member("MODEL_WEIGHTS", expected.weights),
    kv: member("KV_CACHE", expected.kv),
    file: member("VIRTUAL_STORAGE", expected.file),
    capacity: device?.capacityBytes ?? null,
    reserved: device ? (device.reservedBytes ?? 0) : null,
    other: device
      ? before.allocations
          .filter((a) => a.deviceId === device.id)
          .reduce((n, a) => n + a.allocatedBytes, 0)
      : null,
    budget: check?.availableBytes ?? null,
    required: check?.requiredBytes ?? null,
    margin: check ? check.availableBytes - check.requiredBytes : null,
    committed: device
      ? after.allocations
          .filter((a) => a.deviceId === device.id && a.ownerId === owner)
          .reduce((n, a) => n + a.allocatedBytes, 0)
      : 0,
  };
}
function compactSide(source: SchedulingSource, run: Schedule | PrefillRun) {
  const stats = memoryStats(source, run);
  const peak = run.summary.peak;
  const firstRejected = run.requests.find((r) => r.kind === "rejected");
  return {
    completed: run.summary.completed,
    rejected: run.summary.rejected,
    last: run.summary.last,
    end: run.end,
    wait: "totalWait" in run.summary ? run.summary.totalWait : run.summary.firstTotal,
    blocked: stats.blocked,
    cards: stats.cards.map((card, i) => ({
      deviceId: card.deviceId,
      blocked: card.blocked,
      peak: peak ? (cardBills(source, peak.bill)?.[i] ?? null) : null,
    })),
    firstWait: stats.intervals[0] ?? null,
    firstRejected:
      firstRejected?.kind === "rejected"
        ? { id: firstRejected.id, trial: cardBills(source, firstRejected.attempt) ?? null }
        : null,
    reuse:
      "reuse" in run && run.reuse
        ? { hits: run.reuse.hits, hitRequests: run.reuse.hitRequests, input: run.summary.input }
        : null,
  };
}
export type WorkloadEvidence =
  | {
      status: "not-requested" | "input-incompatible" | "source-blocked";
      reason: string | null;
      inputIssue?: { row: number; totalTokens: string; limit: number };
    }
  | {
      status: "evaluated";
      left: ReturnType<typeof compactSide> | null;
      right: ReturnType<typeof compactSide>;
      unavailable: unknown;
    };
export function evaluateMultiGpuWorkload(
  getSource: () => SchedulingSource,
  plan: MultiGpuSweepPlan,
): WorkloadEvidence {
  if (!plan.workload) return { status: "not-requested", reason: null };
  let source: SchedulingSource;
  try {
    source = getSource();
  } catch (error) {
    return {
      status: "source-blocked",
      reason: error instanceof Error ? error.message : "无法建立调度来源",
    };
  }
  let input: ReturnType<typeof readSchedulingInput>;
  try {
    input = readSchedulingInput(plan.workload, source);
  } catch (error) {
    const limit = Math.min(source.context, source.model.maxContext);
    const index = plan.workload.rows.findIndex(
      (r) => BigInt(r.inputTokens) + BigInt(r.outputTokens) > BigInt(limit),
    );
    const row = plan.workload.rows[index];
    const inputIssue =
      index >= 0
        ? {
            row: index + 1,
            totalTokens: (BigInt(row.inputTokens) + BigInt(row.outputTokens)).toString(),
            limit,
          }
        : undefined;
    return {
      status: "input-incompatible",
      reason: error instanceof Error ? error.message : "负载不兼容",
      ...(inputIssue ? { inputIssue } : {}),
    };
  }
  const { run } = runSchedulingExperiment(source, input, null);
  const left = "fixed" in run ? run.fixed : run.whole;
  const right = "continuous" in run ? run.continuous : run.chunked;
  return {
    status: "evaluated",
    left: left ? compactSide(source, left) : null,
    right: compactSide(source, right),
    unavailable: "wholeUnavailable" in run ? (run.wholeUnavailable ?? null) : null,
  };
}

export type CompletedMultiGpuPoint = SweepGridPoint & {
  status: "ready" | "failed" | "rejected";
  scope: "modeled-pools" | "memory-only" | "not-checked";
  conclusion:
    | "modeled-pools-pass"
    | "memory-only-pass"
    | "resource-shortfall"
    | "missing-evidence"
    | "device-unavailable"
    | "engine-conflict"
    | "precondition-failed";
  reason: string | null;
  cards: CardRow[];
  ram: PoolRow | null;
  storage: PoolRow | null;
  weightBytes: number | null;
  kvBytes: number | null;
  events: string[];
  workload: WorkloadEvidence;
};
export type MultiGpuPoint = CompletedMultiGpuPoint | (SweepGridPoint & { status: "not-run" });
type MultiGpuStatus = "complete" | "cancelled" | "invalidated" | "interrupted";
export type MultiGpuSweepResults = {
  plan: MultiGpuSweepPlan;
  status: MultiGpuStatus;
  reason: string | null;
  points: MultiGpuPoint[];
  baseline: CompletedMultiGpuPoint | null;
  extraBaseline: boolean;
};
function execute(
  source: Workspace,
  settings: DeploymentSettings,
  plan: MultiGpuSweepPlan,
  point: SweepGridPoint,
): CompletedMultiGpuPoint {
  const ws = source.forkIdle();
  const configured = ws.dispatch({
    ...action,
    type: "CONFIGURE_DEPLOYMENT",
    settings: candidate(settings, point.coordinate, plan),
  });
  if (!configured.ok)
    return {
      ...point,
      status: "rejected",
      scope: "not-checked",
      conclusion: "precondition-failed",
      reason: configured.message,
      cards: [],
      ram: null,
      storage: null,
      weightBytes: null,
      kvBytes: null,
      events: [],
      workload: plan.workload
        ? { status: "source-blocked", reason: "部署配置未通过" }
        : { status: "not-requested", reason: null },
    };
  const before = ws.snapshot;
  const prepared = prepareDeployment(before, settingsOf(before));
  const workload = evaluateMultiGpuWorkload(
    () => deriveSchedulingSource(captureSchedulingFacts(before), before.revision),
    plan,
  );
  const result = ws.dispatch({ ...action, type: "RUN_SIMULATION" });
  const after = ws.snapshot;
  const events = after.deployment?.events ?? [];
  const terminal = events.at(-1)?.after;
  const cap = terminal?.capacity;
  const status = after.deployment?.status;
  if (!result.ok || (status !== "ready" && status !== "failed"))
    throw new Error("isolated run failed to reach terminal state");
  const types = events.map((event) => event.type);
  const owner = settings.engineDeviceId;
  const cards = (cap?.gpuShards ?? []).map(({ name: _, faultIds: __, ...row }) => {
    const allocations = after.allocations.filter(
      (a) => a.deviceId === row.deviceId && a.ownerId === owner,
    );
    const weights = allocations
      .filter((a) => a.kind === "MODEL_WEIGHTS")
      .reduce((n, a) => n + a.allocatedBytes, 0);
    const kv = allocations
      .filter((a) => a.kind === "KV_CACHE")
      .reduce((n, a) => n + a.allocatedBytes, 0);
    const total = allocations.reduce((n, a) => n + a.allocatedBytes, 0);
    if (
      weights !== (status === "ready" ? row.weightBytes : 0) ||
      kv !== (status === "ready" ? row.kvBytes : 0) ||
      total !== weights + kv
    )
      throw new Error(`ledger: ${row.deviceId} component mismatch`);
    return { ...row, committed: { weights, kv, total } };
  });
  const split =
    terminal?.weightBytes != null && terminal.kvBytes != null
      ? splitLayerCosts(
          prepared.model.layers,
          point.coordinate.layers,
          terminal.weightBytes,
          terminal.kvBytes,
        )
      : null;
  const ram = pool(prepared.ram, before, after, owner, cap?.ram, {
    weights: cap?.ram ? (split?.ram.weightBytes ?? null) : null,
    kv: cap?.ram ? (split?.ram.kvBytes ?? null) : null,
    file: cap?.ram ? 0 : null,
  });
  const storage = pool(
    prepared.storage.length === 1 ? prepared.storage[0] : undefined,
    before,
    after,
    owner,
    cap?.storage,
    {
      weights: cap?.storage ? 0 : null,
      kv: cap?.storage ? 0 : null,
      file: cap?.storage?.requiredBytes ?? null,
    },
  );
  if (
    [ram, storage].some(
      (p) =>
        p.committed !== (status === "ready" ? (p.required ?? 0) : 0) ||
        [p.weights, p.kv, p.file].some(
          (v) => v.committed !== (status === "ready" ? (v.required ?? 0) : 0),
        ) ||
        p.weights.committed + p.kv.committed + p.file.committed !== p.committed,
    )
  )
    throw new Error("ledger: independent resource mismatch");
  if (status === "ready" && cards.length !== plan.deviceIds.length)
    throw new Error("ledger: missing GPU check");
  if (status === "failed" && after.allocations.some((a) => a.ownerId === owner))
    throw new Error("ledger: failed allocation not atomic");
  const conclusion = types.includes("GPU_DEVICE_UNAVAILABLE")
    ? "device-unavailable"
    : types.includes("MODEL_METADATA_MISSING")
      ? "missing-evidence"
      : types.includes("ENGINE_PROFILE_CONFLICT")
        ? "engine-conflict"
        : status === "failed"
          ? cap
            ? "resource-shortfall"
            : "precondition-failed"
          : cap?.storage
            ? "modeled-pools-pass"
            : "memory-only-pass";
  return {
    ...point,
    status,
    scope: cap ? (cap.storage ? "modeled-pools" : "memory-only") : "not-checked",
    conclusion,
    reason: null,
    cards,
    ram,
    storage,
    weightBytes: terminal?.weightBytes ?? null,
    kvBytes: terminal?.kvBytes ?? null,
    events: types,
    workload,
  };
}

export type MultiGpuControls = {
  signal?: AbortSignal;
  current?: () => boolean;
  yieldPoint?: () => Promise<void>;
  progress?: (p: {
    completed: number;
    total: number;
    current: SweepCoordinate | null;
    extra: boolean;
  }) => void;
};
export function bindMultiGpuSweep(project: Experiment, text: string, session: number) {
  const plan = readMultiGpuSweepPlan(text);
  const scene = plan.scene === "A" ? project.a : project.b;
  if (!scene) throw new Error(`scene: ${plan.scene} missing`);
  const source = scene.workspace;
  const state = source.snapshot;
  const settings = settingsOf(state);
  const placement = settings.gpuPlacement;
  if (
    !placement ||
    placement.shards.length < 2 ||
    placement.rule !== plan.placementRule ||
    !same(
      plan.deviceIds,
      placement.shards.map((r) => r.deviceId),
    ) ||
    settings.gpuLayers !== plan.gpuLayers
  )
    throw new Error("deviceIds / gpuLayers: 与目标正式分片不一致，请核对卡序和总层数");
  if (
    !needsExperimentV8(project, false) ||
    (project.sourceSchema !== undefined && project.fileBaseSchema !== 8)
  )
    throw new Error("Save As: 请先另存为多卡基础工程");
  if (state.allocations.some((a) => a.ownerId === settings.engineDeviceId))
    throw new Error("空闲引擎仍有分配");
  const rules = planRules(state);
  if (
    rules.resourceRule !== plan.resourceRule ||
    rules.kvLayout !== plan.kvLayout ||
    (settings.sharedPrefixTokens ?? 0) !== plan.sharedPrefixTokens
  )
    throw new Error("resourceRule / kvLayout / sharedPrefixTokens: 来源不一致");
  const prepared = prepareDeployment(state, settings);
  if (!prepared.sharding || prepared.sharding.pools.length !== plan.deviceIds.length)
    throw new Error("设备绑定不完整");
  if (
    plan.workload &&
    (!prepared.frameworkEngine ||
      settings.precision !== "fp16" ||
      settings.gpuLayers !== prepared.model.layers)
  )
    throw new Error("workload: 仅支持 vLLM/SGLang 全层 FP16");
  const baselineCoordinate = {
    context: settings.context,
    parallel: settings.parallel,
    layers: placement.shards.map((r) => r.layers),
  };
  const ordered = expandMultiGpuGrid(plan);
  const extraBaseline = !ordered.some(
    (r) => coordinateKey(r.coordinate) === coordinateKey(baselineCoordinate),
  );
  const base = source.forkIdle();
  const isCurrent = (next: Experiment, epoch: number) =>
    epoch === session &&
    next.projectId === project.projectId &&
    next.active === project.active &&
    (plan.scene === "A" ? next.a : next.b)?.workspace === source &&
    source.snapshot.revision === state.revision &&
    next.fileSchema === project.fileSchema &&
    next.priorSchemaVersion === project.priorSchemaVersion &&
    next.fileBaseSchema === project.fileBaseSchema &&
    next.sourceSchema === project.sourceSchema;
  const previewRows = ordered.map((point) => {
    try {
      assertSettings(
        candidate(settings, point.coordinate, plan),
        state.customModels,
        state.resourceProfile,
      );
      return { ...point, rejection: null };
    } catch (error) {
      return { ...point, rejection: error instanceof Error ? error.message : "配置无效" };
    }
  });
  let running = false;
  let accepted: MultiGpuSweepResults | null = null;
  let ticket: CompletedMultiGpuPoint | null = null;
  async function run(controls: MultiGpuControls = {}): Promise<MultiGpuSweepResults> {
    if (running) throw new Error("批次已经运行");
    running = true;
    accepted = null;
    ticket = null;
    const points: MultiGpuPoint[] = ordered.map((point) => ({ ...point, status: "not-run" }));
    let status: MultiGpuStatus = "complete",
      reason: string | null = null;
    let baseline: CompletedMultiGpuPoint | null = null;
    const give =
      controls.yieldPoint ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
    const current = () => {
      if (
        source.snapshot.revision !== state.revision ||
        (controls.current && !controls.current())
      ) {
        status = "invalidated";
        reason = "来源已变化";
        return false;
      }
      if (controls.signal?.aborted) {
        status = "cancelled";
        reason = "在点边界取消";
        return false;
      }
      return true;
    };
    try {
      for (let i = 0; i < ordered.length; i++) {
        if (!current()) break;
        controls.progress?.({
          completed: i,
          total: ordered.length,
          current: ordered[i].coordinate,
          extra: false,
        });
        await give();
        if (!current()) break;
        const point = execute(base, settings, plan, ordered[i]);
        points[i] = point;
        if (coordinateKey(point.coordinate) === coordinateKey(baselineCoordinate)) baseline = point;
        controls.progress?.({
          completed: i + 1,
          total: ordered.length,
          current: null,
          extra: false,
        });
      }
      if (status === "complete" && extraBaseline && current()) {
        controls.progress?.({
          completed: ordered.length,
          total: ordered.length,
          current: baselineCoordinate,
          extra: true,
        });
        await give();
        if (current())
          baseline = execute(base, settings, plan, {
            coordinate: baselineCoordinate,
            inputIndices: null,
          });
      }
      current();
    } catch {
      status = "interrupted";
      reason = "内部模拟或账本不变量失败，仅保留已完成点";
    } finally {
      running = false;
    }
    const output = { plan: structuredClone(plan), status, reason, points, baseline, extraBaseline };
    if (status === "complete" && baseline) accepted = structuredClone(output);
    return output;
  }
  const mayApply = (next: Experiment, epoch: number) => {
    if (!isCurrent(next, epoch) || next.active !== plan.scene) return "批次来源已失效";
    if (source.inputsFrozen) return "冻结 A 为只读";
    if (source.snapshot.deployment?.status !== "idle") return "请先停止部署";
    return null;
  };
  return {
    plan: structuredClone(plan),
    ordered: previewRows,
    baselineCoordinate,
    extraBaseline,
    fixed: structuredClone({
      settings,
      model: prepared.model,
      sharding: prepared.sharding,
      ram: prepared.ram,
      storage: prepared.storage,
      fileEvidence: prepared.fileEvidence,
      kvProfile: prepared.kvProfile,
      resourceProfile: state.resourceProfile,
      faults: state.faults,
      allocations: state.allocations,
    }),
    isCurrent,
    mayApply,
    run,
    contextBound(coordinate: SweepCoordinate) {
      try {
        const bound = groupContextBound(base.snapshot, candidate(settings, coordinate, plan));
        return bound.status === "bounded" ? { max: bound.max, next: bound.next } : null;
      } catch {
        return null;
      }
    },
    discardPreview() {
      ticket = null;
    },
    preview(next: Experiment, epoch: number, coordinate: SweepCoordinate) {
      ticket = null;
      const error = mayApply(next, epoch);
      if (error) throw new Error(error);
      const point = accepted?.points.find(
        (p) => coordinateKey(p.coordinate) === coordinateKey(coordinate),
      );
      if (
        !point ||
        point.status === "not-run" ||
        !["modeled-pools-pass", "memory-only-pass", "resource-shortfall"].includes(point.conclusion)
      )
        throw new Error("需要完整批次中可应用的坐标");
      ticket = structuredClone(point);
      return {
        old: baselineCoordinate,
        point: structuredClone(ticket),
        failure: ticket.status === "failed",
      };
    },
    apply(next: Experiment, epoch: number) {
      const chosen = ticket;
      ticket = null;
      const error = mayApply(next, epoch);
      if (error || !chosen) throw new Error(error ?? "请先预览并确认");
      const nextSettings = candidate(settingsOf(source.snapshot), chosen.coordinate, plan);
      const result = source.dispatch({
        id: "apply-multi-gpu-sweep",
        source: "GUI",
        type: "CONFIGURE_DEPLOYMENT",
        expectedRevision: state.revision,
        settings: nextSettings,
      });
      if (!result.ok) throw new Error(result.message);
      accepted = null;
    },
  };
}

function peakFraction(
  point: CompletedMultiGpuPoint,
): { numerator: bigint; denominator: bigint } | null {
  if (
    point.cards.length < 2 ||
    point.cards.some((r) => r.availableBytes === null || r.availableBytes <= 0)
  )
    return null;
  return point.cards
    .map((r) => ({ numerator: BigInt(r.requiredBytes), denominator: BigInt(r.availableBytes!) }))
    .reduce((a, b) => (a.numerator * b.denominator >= b.numerator * a.denominator ? a : b));
}
export function rankMultiGpuGroup(points: CompletedMultiGpuPoint[]) {
  const eligible = points.filter((r) => r.status === "ready" && peakFraction(r));
  const margin = (p: CompletedMultiGpuPoint) => Math.min(...p.cards.map((r) => r.marginBytes!));
  const compare = (a: CompletedMultiGpuPoint, b: CompletedMultiGpuPoint) => {
    const x = peakFraction(a)!,
      y = peakFraction(b)!;
    const left = x.numerator * y.denominator,
      right = y.numerator * x.denominator;
    return left < right
      ? -1
      : left > right
        ? 1
        : margin(a) > margin(b)
          ? -1
          : margin(a) < margin(b)
            ? 1
            : 0;
  };
  if (
    eligible.some(
      (r) =>
        r.coordinate.context !== eligible[0].coordinate.context ||
        r.coordinate.parallel !== eligible[0].coordinate.parallel ||
        r.scope !== eligible[0].scope,
    )
  )
    throw new Error("ranking: 只能比较同一 C、P 与检查范围");
  eligible.sort((a, b) => compare(a, b) || compareCoordinates(a.coordinate, b.coordinate));
  let rank = 0;
  return eligible.map((point, i) => {
    if (!i || compare(eligible[i - 1], point) !== 0) rank = i + 1;
    return { coordinate: point.coordinate, rank };
  });
}

export function groupContextBound(snapshot: WorkspaceSnapshot, settings: DeploymentSettings) {
  // Source must first be configured to the specific ordered split and P.
  return workspaceContextCapacity({
    ...snapshot,
    deployment: { ...settings, status: "idle", events: [] },
  });
}
