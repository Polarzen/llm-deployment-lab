import { standardClusterNode } from "./cluster-examples.ts";
import type { EditableNode } from "./cluster-setup.ts";
import { captureTensor } from "./tensor-source.ts";
import type { TensorLink, TensorSettings, TensorSource } from "./tensor-types.ts";

const model = "gqa";
const context = 8192;
const GiB = 1024 ** 3;

export type TensorExample =
  | "TP01"
  | "TP02"
  | "TP03"
  | "TP04"
  | "TP05"
  | "TP06"
  | "TP07"
  | "TP08"
  | "TP09"
  | "TP10"
  | "MAX";

export function tensorExample(kind: TensorExample): {
  nodes: EditableNode[];
  source: TensorSource;
} {
  const cardsPerNode =
    kind === "MAX"
      ? [1, 1, 1, 1]
      : kind === "TP05"
        ? [2, 2]
        : kind === "TP04" || kind === "TP06" || kind === "TP08"
          ? [2]
          : [4];
  const nodes = cardsPerNode.map((cards, index) => {
    const id = `H${index + 1}`;
    return standardClusterNode(id, id, [model], (kind === "TP06" ? 4 : 8) * GiB, 1, cards, context);
  });
  const available = nodes.flatMap((node, index) =>
    Array.from({ length: cardsPerNode[index] }, (_, card) => ({
      node: node.id,
      gpu: `gpu-${card}`,
      multiplier: kind === "TP04" && card === 1 ? 2 : 1,
    })),
  );
  const links: TensorLink[] = available.flatMap((a) =>
    available
      .filter((b) => a.node === b.node && a.gpu !== b.gpu)
      .map((b) => ({
        from: a.node,
        to: b.node,
        fromGpu: a.gpu,
        toGpu: b.gpu,
        bandwidth: kind === "TP10" ? 1 : kind === "TP08" ? 1024 : 4096,
        latency: kind === "TP10" ? 64 : kind === "TP08" ? 1 : 0,
        enabled: true,
      })),
  );
  for (const from of nodes) {
    for (const to of nodes) {
      if (from.id === to.id) continue;
      links.push({
        from: from.id,
        to: to.id,
        fromGpu: null,
        toGpu: null,
        bandwidth: kind === "TP05" ? 2048 : 4096,
        latency: kind === "TP05" ? 1 : 0,
        enabled: true,
      });
    }
  }
  const settings: TensorSettings = {
    modelId: model,
    engine: "sglang",
    context,
    ffn: kind === "TP07" ? 6658 : 6656,
    attention: 16,
    feedForward: 16,
    members: kind === "TP05" ? [available[0], available[2], available[1], available[3]] : available,
    bindings: nodes.map((node) => ({
      node: node.id,
      engineDeviceId: "engine-0",
      modelDeviceId: "model-0",
    })),
    links,
    requests: [
      { id: "A", arrivalStep: 0, inputTokens: kind === "TP06" ? 3880 : 3, outputTokens: 1 },
    ],
    offline: kind === "TP08" ? [{ node: "H1", gpu: "gpu-1", step: 10 }] : [],
  };
  if (kind === "TP10") {
    settings.requests = [{ id: "A", arrivalStep: 4096, inputTokens: 1, outputTokens: 64 }];
  } else if (kind === "MAX") {
    settings.requests = Array.from({ length: 16 }, (_, index) => ({
      id: `R${index + 1}`,
      arrivalStep: 0,
      inputTokens: 3,
      outputTokens: 4,
    }));
  }
  return { nodes, source: captureTensor(nodes, settings) };
}
