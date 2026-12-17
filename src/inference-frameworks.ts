import type { Config, ModelProfile } from "./domain.ts";
import { engineVersions } from "./engine-versions.ts";
import { estimateKv, estimateLatentCache, type KvLayout } from "./kv-layout.ts";
import { prefixEvidence, prefixReservation } from "./shared-prefix.ts";

export const frameworkCatalog = Object.freeze([
  {
    id: "llama.cpp",
    label: "llama.cpp",
    support: "legacy",
    version: engineVersions["llama.cpp"],
    source: "https://github.com/ggml-org/llama.cpp",
    rule: null,
  },
  {
    id: "ollama",
    label: "Ollama",
    support: "legacy",
    version: engineVersions.ollama,
    source: "https://github.com/ollama/ollama",
    rule: null,
  },
  {
    id: "vllm",
    label: "vLLM",
    support: "single-gpu",
    version: "v0.35.0",
    source: "https://github.com/vllm-project/vllm/releases/tag/v0.35.0",
    rule: "vllm-block16-v1",
  },
  {
    id: "sglang",
    label: "SGLang",
    support: "single-gpu",
    version: "v1.0.0",
    source: "https://github.com/sgl-project/sglang/releases/tag/v1.0.0",
    rule: "sglang-token-v1",
  },
  {
    id: "deepinfer",
    label: "DeepInfer",
    support: "preview",
    version: "cdd32f0ce5827ccdb817745d961d27c5353ec61e",
    source:
      "https://github.com/deepseek-ai/DeepInfer/blob/cdd32f0ce5827ccdb817745d961d27c5353ec61e/README.md",
    rule: null,
  },
  {
    id: "tensorrt-llm",
    label: "TensorRT-LLM",
    support: "preview",
    version: "v1.3.0",
    source: "https://github.com/NVIDIA/TensorRT-LLM/releases/tag/v1.3.0",
    rule: null,
  },
] as const);
for (const row of frameworkCatalog) Object.freeze(row);
type Framework = (typeof frameworkCatalog)[number];
export type FrameworkId = Framework["id"];
export type SimulationEngine = Exclude<Framework, { support: "preview" }>["id"];
export type NewEngine = Extract<Framework, { support: "single-gpu" }>["id"];
export function isSimulationEngine(value: unknown): value is SimulationEngine {
  return frameworkCatalog.some((row) => row.id === value && row.support !== "preview");
}
export function isNewEngine(value: unknown): value is NewEngine {
  return value === "vllm" || value === "sglang";
}
export function isFrameworkId(value: unknown): value is FrameworkId {
  return frameworkCatalog.some((row) => row.id === value);
}
export function framework<T extends FrameworkId>(id: T): Extract<Framework, { id: T }> {
  const result = frameworkCatalog.find((row) => row.id === id);
  if (!result) throw new Error("Unknown inference framework");
  return result as Extract<Framework, { id: T }>;
}
export const simulationEngineVersions = Object.freeze({
  ...engineVersions,
  vllm: framework("vllm").version,
  sglang: framework("sglang").version,
});
export const inferenceRules = Object.freeze({
  vllm: framework("vllm").rule,
  sglang: framework("sglang").rule,
});

export function frameworkLimits(
  settings: Pick<Config, "gpuLayers" | "precision"> & { engine: SimulationEngine },
  model: ModelProfile,
  kv: KvLayout = "f16-f16",
) {
  const issues: Array<{
    field: "gpuLayers" | "precision" | "kvLayout";
    actual: number | string;
    expected: number | string;
  }> = [];
  if (!isNewEngine(settings.engine)) return issues;
  if (settings.gpuLayers !== model.layers)
    issues.push({ field: "gpuLayers", actual: settings.gpuLayers, expected: model.layers });
  if (settings.precision !== "fp16")
    issues.push({ field: "precision", actual: settings.precision, expected: "fp16" });
  if (kv !== "f16-f16") issues.push({ field: "kvLayout", actual: kv, expected: "f16-f16" });
  return issues;
}

function positive(n: number) {
  if (!Number.isSafeInteger(n) || n < 1)
    throw new RangeError("Expected a positive safe integer for token reservation");
  return BigInt(n);
}
function integer(n: bigint) {
  if (n > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError("Unrepresentable token reservation");
  return Number(n);
}

/** One byte calculation for previews, simulation/replay and the read-only inverse. */
export function frameworkKv(
  engine: NewEngine,
  config: Pick<Config, "context" | "parallel" | "sharedPrefixTokens">,
  model: ModelProfile,
) {
  const parallel = positive(config.parallel);
  const declared = config.sharedPrefixTokens ?? 0;
  const block = engine === "vllm" ? 16 : 1;
  const geometry = prefixReservation(config.context, config.parallel, declared, block);
  const blocks = engine === "vllm" ? BigInt(geometry.perSequence) / 16n : null;
  const withPrefix = (bytesPerSlot: number) =>
    declared > 0
      ? { prefix: prefixEvidence(geometry, declared, block, bytesPerSlot, model.parameters * 2) }
      : {};
  const reservation = {
    rule: inferenceRules[engine],
    engine,
    logicalTokens: geometry.logical,
    slots: geometry.physical,
    blocksPerSequence: blocks === null ? null : integer(blocks),
    totalBlocks: blocks === null ? null : integer(blocks * parallel),
    paddingSlots: geometry.padding,
  };
  if (model.architecture === "mla") {
    const payload = estimateLatentCache(model, reservation.slots);
    return {
      ...payload,
      ...reservation,
      paddingBytes: integer(BigInt(geometry.padding) * BigInt(payload.bytesPerTokenPerSequence)),
      ...withPrefix(payload.bytesPerTokenPerSequence),
    };
  }
  const payload = estimateKv({
    layers: model.layers,
    kvHeads: model.kvHeads,
    headDim: model.headDim,
    context: geometry.physical,
    parallel: 1,
    layout: "f16-f16",
    basis: "unverified",
  });
  return {
    ...payload,
    ...reservation,
    paddingBytes: integer(BigInt(geometry.padding) * BigInt(payload.bytesPerTokenPerSequence)),
    ...withPrefix(payload.bytesPerTokenPerSequence),
  };
}
export function tokenBudget(available: number | null, weight: number, bytesPerSlot: number) {
  if (available === null) return { status: "unknown", slots: null } as const;
  if (
    !Number.isSafeInteger(available) ||
    available < 0 ||
    !Number.isSafeInteger(weight) ||
    weight < 0
  )
    throw new RangeError("Invalid byte budget");
  const slot = positive(bytesPerSlot);
  if (available < weight) return { status: "weights-exceed", slots: null } as const;
  return { status: "known", slots: Number((BigInt(available) - BigInt(weight)) / slot) } as const;
}
