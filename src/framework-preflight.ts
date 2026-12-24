import { assertSettings, type DeploymentSettings, simulateDeployment } from "./deployment.ts";
import { resolveDeployment } from "./deployment-binding.ts";
import { hasExpandedArchitecture } from "./domain.ts";
import { type GpuPlacement, readGpuPlacement, type ShardCapacity } from "./gpu-sharding.ts";
import {
  type FrameworkId,
  framework,
  frameworkKv,
  frameworkLimits,
  isNewEngine,
  isSimulationEngine,
  tokenBudget,
} from "./inference-frameworks.ts";
import { workspaceModels } from "./model-registry.ts";
import type { WorkspaceSnapshot } from "./workspace.ts";

export type ReferenceSelection = "current" | "gpu" | "npu";
export function referencePreflight(
  state: WorkspaceSnapshot,
  id: "deepinfer" | "tensorrt-llm",
  draft: { model: string; engineDeviceId: string; precision?: string },
  reference: ReferenceSelection = "current",
) {
  const host = state.devices.find((d) => d.kind === "host" && d.enabled);
  const gpu = state.devices.some(
    (d) =>
      d.kind === "gpu" &&
      d.enabled &&
      state.connections.some((e) => e.kind === "CONTAINS" && e.from === host?.id && e.to === d.id),
  );
  const sample = id === "deepinfer" && reference !== "current";
  const model = [...workspaceModels, ...state.customModels].find((m) => m.id === draft.model);
  const source = framework(id);
  return {
    source,
    reference: sample ? reference : "current",
    final: "仅预检，尚无运行规则",
    rows:
      id === "deepinfer"
        ? [
            {
              title: "模型",
              required: "DeepSeek-V4.1-Flash",
              evidence: sample
                ? "内置官方参考：DeepSeek-V4.1-Flash"
                : model
                  ? model.id + "（项目元数据，名称不能证明来源）"
                  : "未选定登记模型",
              verdict: sample
                ? "资料条目匹配"
                : model
                  ? "资料未列出 / 未核实为官方模型"
                  : "当前证据未知",
            },
            {
              title: "GPU",
              required: "NVIDIA SM100",
              evidence:
                reference === "gpu"
                  ? "内置参考：NVIDIA SM100"
                  : sample
                    ? "NPU 参考不要求 GPU"
                    : gpu
                      ? "通用虚拟 GPU，代际未知"
                      : "无已连接并启用的虚拟 GPU",
              verdict:
                reference === "gpu"
                  ? "资料条目匹配"
                  : sample
                    ? "不适用"
                    : gpu
                      ? "当前证据未知"
                      : "缺少设备",
            },
            {
              title: "NPU 和主机架构",
              required: "Huawei Ascend 950 + aarch64",
              evidence:
                reference === "npu"
                  ? "内置参考：Ascend 950 与 aarch64 均注明"
                  : sample
                    ? "GPU 参考不要求 NPU"
                    : "项目缺少 NPU 及 CPU 架构证据",
              verdict:
                reference === "npu" ? "两项资料条目匹配" : sample ? "不适用" : "当前证据未知",
            },
            {
              title: "并行与调度",
              required: "Attention DP、均衡 CP、MoE EP、EPLB、DSpark、异步调度",
              evidence: "上游能力",
              verdict: "本项目未实现",
            },
            {
              title: "完整服务",
              required: "完整 KV 缓存系统、VE / Prefill / Decode 分离、跨副本负载均衡",
              evidence: "固定快照为离线推理；服务还需补充这些能力",
              verdict: "本项目未实现",
            },
          ]
        : [
            {
              title: "加速器",
              required: "NVIDIA 加速推理（按所选后端核实）",
              evidence: gpu
                ? "已连接通用虚拟 GPU，型号及 NVIDIA 证据未知"
                : "无已连接并启用的虚拟 GPU",
              verdict: gpu ? "当前证据未知" : "缺少设备",
            },
            {
              title: "模型",
              required: "按模型架构、版本及具体后端核实",
              evidence: model
                ? `${model.id} · ${model.architecture.toUpperCase()}`
                : "无已登记模型",
              verdict: "当前证据未知",
            },
            {
              title: "后端 / 精度",
              required: "按实际后端核实相应能力和产物",
              evidence: `当前草稿：${draft.precision === "fp16" || draft.precision === "int8" ? draft.precision.toUpperCase() : "精度未知"}；未核实真实后端、版本及引擎产物`,
              verdict: "本项目未实现",
            },
          ],
  };
}

export type FrameworkDraft = Omit<
  DeploymentSettings,
  "engine" | "precision" | "context" | "parallel" | "gpuLayers" | "sharedPrefixTokens"
> & {
  engine: FrameworkId;
  context: string;
  parallel: string;
  sharedPrefixTokens?: string;
  gpuLayers: string;
  precision: string;
  gpuPlacement?: GpuPlacement;
};

export function previewFramework(state: WorkspaceSnapshot, draft: FrameworkDraft) {
  if (!isSimulationEngine(draft.engine))
    return {
      kind: "reference",
      reference: referencePreflight(state, draft.engine, draft),
    } as const;
  const engine = draft.engine;
  const issues: Array<{ field: string; actual: string | number; expected: string | number }> = [];
  const model = [...workspaceModels, ...state.customModels].find((m) => m.id === draft.model);
  const whole = (
    field: "context" | "parallel" | "gpuLayers" | "sharedPrefixTokens",
    min: number,
    max: number,
  ) => {
    const raw = draft[field] ?? "0",
      n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max) {
      issues.push({ field, actual: raw, expected: min + "–" + max });
      return undefined;
    }
    return n;
  };
  const context = whole("context", 1, model?.maxContext ?? Number.MAX_SAFE_INTEGER);
  const parallel = whole("parallel", 1, 65536);
  const sharedPrefixTokens = whole("sharedPrefixTokens", 0, context ?? Number.MAX_SAFE_INTEGER);
  if (sharedPrefixTokens && !isNewEngine(engine))
    issues.push({
      field: "sharedPrefixTokens",
      actual: sharedPrefixTokens,
      expected: "vLLM / SGLang or 0",
    });
  const gpuLayers = whole("gpuLayers", 0, model?.layers ?? Number.MAX_SAFE_INTEGER);
  const precision =
    draft.precision === "fp16" || draft.precision === "int8" ? draft.precision : undefined;
  if (!precision)
    issues.push({ field: "precision", actual: draft.precision, expected: "fp16 / int8" });
  if (!model) issues.push({ field: "model", actual: draft.model, expected: "登记模型元数据" });
  if (model) {
    if (hasExpandedArchitecture(model) && !isNewEngine(engine))
      issues.push({ field: "engine", actual: engine, expected: "vLLM / SGLang（全层 FP16）" });
    for (const issue of frameworkLimits(
      { engine, gpuLayers: gpuLayers ?? model.layers, precision: precision ?? "fp16" },
      model,
      state.resourceProfile?.kvLayout,
    )) {
      if (!issues.some((row) => row.field === issue.field)) issues.push(issue);
    }
  }
  const settings: DeploymentSettings | null =
    context !== undefined && parallel !== undefined && gpuLayers !== undefined && precision
      ? {
          ...draft,
          engine,
          context,
          parallel,
          gpuLayers,
          precision,
          sharedPrefixTokens: sharedPrefixTokens ?? 0,
        }
      : null;
  // Selecting a card creates a draft row before the user enters or distributes its layers.
  // Do not pass incomplete input into the formal topology resolver during a render.
  let binding: ReturnType<typeof resolveDeployment> | undefined;
  let sharded = false;
  if (settings) {
    try {
      if (settings.gpuPlacement !== undefined) {
        const placement = readGpuPlacement(settings.gpuPlacement, settings.gpuLayers);
        sharded = placement.shards.length > 1;
      }
      binding = resolveDeployment(state, settings);
    } catch (error) {
      issues.push({
        field: "gpuPlacement",
        actual: "当前草稿",
        expected: error instanceof Error ? error.message : "请输入完整且有效的分片",
      });
    }
  }
  const kvUnknown = {
    slots: null,
    logicalTokens: null,
    blocksPerSequence: null,
    paddingBytes: null,
    weights: null,
    kv: null,
    available: null,
    required: null,
    margin: null,
    tokenBudget: null,
    cacheDetail: null,
  };
  let evidence: {
    slots: number | null;
    logicalTokens: number | null;
    blocksPerSequence: number | null;
    paddingBytes: number | null;
    weights: number | null;
    kv: number | null;
    available: number | null;
    required: number | null;
    margin: number | null;
    tokenBudget: ReturnType<typeof tokenBudget> | null;
    cacheDetail: ReturnType<typeof frameworkKv> | null;
  } = kvUnknown;
  let note = "";
  if (!issues.length && settings) {
    try {
      assertSettings(settings, state.customModels, state.resourceProfile);
    } catch (e) {
      issues.push({
        field: "deployment",
        actual: "当前输入",
        expected: e instanceof Error ? e.message : "有效配置",
      });
    }
  }
  let shardRows: ShardCapacity[] = [];
  if (
    settings &&
    (settings.gpuPlacement || state.devices.filter((d) => d.kind === "gpu").length > 1) &&
    binding &&
    !binding.ok &&
    binding.issue.reason === "gpu"
  )
    issues.push({ field: "gpuPlacement", actual: "当前拓扑", expected: binding.issue.message });
  if (!issues.length && settings?.gpuPlacement && binding?.ok) {
    try {
      const run = simulateDeployment(
        {
          ...state,
          allocations: state.allocations.filter((row) => row.ownerId !== settings.engineDeviceId),
        },
        settings,
      );
      shardRows =
        run.events.find((e) => e.type === "RESOURCE_CHECK_COMPLETED")?.after.capacity?.gpuShards ??
        [];
    } catch (e) {
      issues.push({
        field: "gpuPlacement",
        actual: "当前草稿",
        expected: e instanceof Error ? e.message : "逐卡证据未知",
      });
    }
  }
  if (!issues.length && settings && isNewEngine(engine) && model) {
    const obscured = (state.faults ?? []).some(
      (fault) =>
        fault.enabled &&
        fault.kind === "metadata-missing" &&
        fault.target === settings.modelDeviceId &&
        Object.hasOwn(model, fault.field),
    );
    if (obscured)
      return {
        kind: "simulation",
        engine,
        settings,
        issues,
        binding,
        evidence,
        shardRows,
        note: "适用的虚拟故障隐藏了模型元数据；权重、缓存及预算未知。可运行以定位故障。",
      } as const;
    const kv = frameworkKv(engine, settings, model);
    const weights = 2 * model.parameters;
    const active = state.deployment?.status;
    const ownerBusy = active === "ready" || active === "running" || active === "paused";
    evidence = {
      ...kvUnknown,
      slots: kv.slots,
      cacheDetail: kv,
      logicalTokens: kv.logicalTokens,
      blocksPerSequence: kv.blocksPerSequence,
      paddingBytes: kv.paddingBytes,
      weights,
      kv: kv.kvBytes,
      required: weights + kv.kvBytes,
    };
    if (!sharded && binding?.ok && !ownerBusy && binding.gpu?.capacityBytes !== undefined) {
      try {
        const run = simulateDeployment(state, settings);
        const gpu = run.events.find((e) => e.type === "RESOURCE_CHECK_COMPLETED")?.after.capacity
          ?.gpu;
        const unavailable = run.events.some((e) => e.type === "GPU_DEVICE_UNAVAILABLE");
        if (gpu && !unavailable)
          evidence = {
            ...evidence,
            available: gpu.availableBytes,
            required: gpu.requiredBytes,
            margin: gpu.availableBytes - gpu.requiredBytes,
          };
        else note = unavailable ? "GPU 不可用；预算未知。" : "现有故障在资源检查前拦截；预算未知。";
      } catch (e) {
        note = e instanceof Error ? e.message : "无法估算";
      }
    }
    if (ownerBusy) note = "当前运行仍占用资源；停止后可得到新的预算估算。";
    if (engine === "sglang" && !sharded)
      evidence.tokenBudget = tokenBudget(evidence.available, weights, kv.bytesPerTokenPerSequence);
  }
  if (sharded) note = "逐卡判定；总量不能抵消任何单卡缺口。";
  return {
    kind: "simulation",
    engine,
    settings,
    issues,
    binding,
    evidence,
    shardRows,
    note,
  } as const;
}
