import type { HybridSettings } from "./hybrid-types.ts";
import type { PipelineSource } from "./pipeline-source.ts";
import type { TensorMember, TensorSource } from "./tensor-types.ts";

function slots(cards: TensorMember[], count: number) {
  return Array.from({ length: count }, (_, i) =>
    cards[i] ? { ...cards[i] } : { node: "", gpu: "", multiplier: 1 },
  );
}

// A missing Rank is an editor slot, never a duplicate of a valid device.
export function fromPipeline(source: PipelineSource): HybridSettings {
  const { stages, model, engine, context } = source;
  const degree = stages.some((s) => s.shards.length > 2) ? 4 : 2;
  const modelId = model.definition.id;
  const ffn = modelId === "gqa" ? 6656 : modelId === "dense" ? 4608 : 0;
  return {
    modelId,
    engine,
    context,
    degree,
    ffn,
    ffnSource: ffn ? "teaching" : "manual",
    attention: 16,
    feedForward: 16,
    window: 2,
    layers: stages.map((s) => s.shards.reduce((n, shard) => n + shard.layers, 0)),
    members: stages.flatMap((s) =>
      slots(
        s.shards.map(({ deviceId }) => ({ node: s.node, gpu: deviceId, multiplier: 1 })),
        degree,
      ),
    ),
    bindings: stages.map(({ node, engineDeviceId, modelDeviceId }) => ({
      node,
      engineDeviceId,
      modelDeviceId,
    })),
    links: source.links.map((link) => ({ ...link, fromGpu: null, toGpu: null })),
    requests: [{ id: "A", arrivalStep: 0, inputTokens: 3, outputTokens: 1 }],
    offline: [],
  };
}

export function fromTensor(source: TensorSource, stages: number, degree: 2 | 4): HybridSettings {
  const settings = structuredClone(source.settings);
  if (![2, 3, 4].includes(stages) || ![2, 4].includes(degree))
    throw Error("请选择有效的阶段数与 TP 度。");
  const end = (i: number) => Math.floor((i * source.model.definition.layers) / stages);
  return {
    ...settings,
    degree,
    window: 2,
    ffnSource: "manual",
    layers: Array.from({ length: stages }, (_, i) => end(i + 1) - end(i)),
    members: slots(settings.members, stages * degree),
    requests: [{ id: "A", arrivalStep: 0, inputTokens: 3, outputTokens: 1 }],
    offline: [],
  };
}
