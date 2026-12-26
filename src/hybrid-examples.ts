import { standardClusterNode } from "./cluster-examples.ts";
import type { EditableNode } from "./cluster-setup.ts";
import { GiB, type TraditionalModel } from "./domain.ts";
import { captureHybrid } from "./hybrid-source.ts";
import type { HybridSettings, HybridSource } from "./hybrid-types.ts";
import type { TensorLink } from "./tensor-types.ts";
import type { Action } from "./workspace.ts";

export const hybridExamples = [
  "HP01",
  "HP02",
  "HP03",
  "HP04",
  "HP05",
  "HP06",
  "HP07",
  "HP08",
  "HP09",
  "HP10",
  "HP11",
  "HP12",
  "HP03-window1",
  "HP03-shifted",
  "HP04-slow-card",
  "HP04-slow-link",
  "HP05-exact-two",
  "HP05-exact-one",
  "HP05-rejected",
  "HP05-vllm-rejected",
  "HP05-vllm-fit",
  "HP05-local-fit",
  "HP05-local-blocked",
  "HP06-grouped",
  "HP07-simultaneous",
  "HP07-earlier",
  "HP07-queue",
  "HP08-ffn",
  "HP08-odd-kv",
  "HP08-disabled",
  "HP08-missing",
  "HP08-residency",
  "HP09-delay-end",
  "HP09-forward-ready",
  "HP09-forward-first",
  "HP09-forward-partial",
  "HP09-forward-last",
  "HP10-late-arrival",
  "HP10-unfinished",
  "HP10-final-feedback",
  "HP10-delivery",
  "HP12-fast",
  "HP12-grid",
  "HP12-grid-256",
] as const;

export type HybridExample = (typeof hybridExamples)[number];

const gqa = {
  architecture: "gqa",
  parameters: 4_000_000_000,
  layers: 32,
  hidden: 4096,
  heads: 32,
  kvHeads: 8,
  headDim: 128,
  maxContext: 32_768,
} as const;

const tiny = {
  id: "hybrid-tiny",
  architecture: "gqa",
  parameters: 1024,
  layers: 2,
  hidden: 8,
  heads: 4,
  kvHeads: 2,
  headDim: 2,
  maxContext: 64,
} as const;

const long = {
  id: "hybrid-long",
  architecture: "gqa",
  parameters: 2_216_404_451_328,
  layers: 256,
  hidden: 65_536,
  heads: 512,
  kvHeads: 4,
  headDim: 128,
  maxContext: 8192,
} as const;

type Input<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;

function send(node: EditableNode, input: Input) {
  const result = node.workspace.dispatch({ ...input, source: "INTERNAL", id: "hybrid-fixture" });
  if (!result.ok) throw new Error(result.message);
}

function registerFixtureModel(node: EditableNode, definition: TraditionalModel, context: number) {
  send(node, { type: "REGISTER_MODEL", metadata: definition });
  send(node, {
    type: "CONFIGURE_DEPLOYMENT",
    settings: {
      engineDeviceId: "engine-0",
      modelDeviceId: "model-0",
      engine: "sglang",
      model: definition.id,
      context,
      precision: "fp16",
      parallel: 1,
      gpuLayers: definition.layers,
    },
  });
  const instance = node.instances[0];
  instance.model = definition.id;
  instance.context = context;
  instance.shards = [{ deviceId: "gpu-0", layers: definition.layers }];
}

function setPressure(node: EditableNode, target: string, bytes: number) {
  send(node, {
    type: "PUT_FAULT",
    fault: { id: "pressure", kind: "vram-pressure", target, enabled: true, duration: "run", bytes },
  });
}

function request(id: string, arrivalStep = 0, inputTokens = 3, outputTokens = 1) {
  return { id, arrivalStep, inputTokens, outputTokens };
}

export function hybridExample(kind: HybridExample): {
  nodes: EditableNode[];
  source: HybridSource;
} {
  const group = kind.split("-")[0];
  const contention = group === "HP06";
  const largeClock = kind === "HP12" || kind === "HP12-fast";
  const grid = kind === "HP12-grid" || kind === "HP12-grid-256";
  const local = kind === "HP05-local-fit" || kind === "HP05-local-blocked";
  const pressureCase = group === "HP05" && !local && kind !== "HP05-vllm-fit";
  const cardsPerNode = local
    ? [4]
    : grid
      ? [4, 4, 4, 4]
      : largeClock
        ? [4, 4]
        : kind === "HP08"
          ? [2, 2, 2]
          : [2, 2];
  const model: TraditionalModel | undefined = contention
    ? tiny
    : largeClock
      ? long
      : kind === "HP08"
        ? { ...gqa, id: "hybrid-odd-residue", parameters: 4_000_000_001 }
        : kind === "HP08-odd-kv"
          ? {
              ...tiny,
              id: "hybrid-odd-kv",
              parameters: 4096,
              layers: 4,
              hidden: 12,
              heads: 6,
              kvHeads: 3,
            }
          : kind === "HP12-grid-256"
            ? { ...gqa, id: "hybrid-grid", layers: 256, parameters: 32_000_000_000 }
            : undefined;
  const context = contention || kind === "HP08-odd-kv" ? 64 : 8192;
  const capacity = largeClock
    ? 1024 * GiB
    : group === "HP05" || kind === "HP08-residency"
      ? 2 * GiB
      : 8 * GiB;
  const nodes = cardsPerNode.map((cards, index) => {
    const id = `H${index + 1}`;
    const node = standardClusterNode(id, id, ["gqa"], capacity, 1, cards, context);
    if (model) registerFixtureModel(node, model, context);
    if (largeClock) {
      send(node, { type: "UPDATE_DEVICE", target: "disk", patch: { capacityBytes: 8192 * GiB } });
    }
    return node;
  });
  const available = nodes.flatMap((node, index) =>
    Array.from({ length: cardsPerNode[index] }, (_, card) => ({
      node: node.id,
      gpu: `gpu-${card}`,
      multiplier: kind === "HP04-slow-card" && index === 0 && card === 1 ? 2 : 1,
    })),
  );
  const links: TensorLink[] = available.flatMap((from) =>
    available
      .filter((to) => to.node === from.node && to.gpu !== from.gpu)
      .map((to) => {
        const slow =
          (kind === "HP09" || kind === "HP09-delay-end") &&
          from.node === "H1" &&
          from.gpu === "gpu-0";
        return {
          from: from.node,
          to: to.node,
          fromGpu: from.gpu,
          toGpu: to.gpu,
          bandwidth: kind === "HP12" ? 1 : slow ? 1024 : 4096,
          latency: kind === "HP12" ? 64 : slow ? 1 : 0,
          enabled: !(kind === "HP08-disabled" && from.node === "H1" && from.gpu === "gpu-1"),
        };
      }),
  );
  for (const from of nodes) {
    for (const to of nodes) {
      if (from.id === to.id || (kind === "HP08-missing" && from.id === "H2")) continue;
      const slow = (kind === "HP04-slow-link" || kind === "HP11") && from.id === "H1";
      links.push({
        from: from.id,
        to: to.id,
        fromGpu: null,
        toGpu: null,
        bandwidth: kind === "HP12" ? 1 : contention ? 8 : slow ? 32 : 2048,
        latency: kind === "HP12" ? 64 : contention ? 0 : 1,
        enabled: true,
      });
    }
  }
  if (pressureCase || kind === "HP08-residency") {
    const pressure =
      kind === "HP05"
        ? 126_908_417
        : kind === "HP05-rejected"
          ? 127_051_777
          : kind === "HP05-exact-one" || kind === "HP05-vllm-rejected"
            ? 127_051_776
            : 126_908_416;
    setPressure(nodes[1], "gpu-1", pressure);
  }
  if (local) {
    const node = nodes[0];
    send(node, {
      type: "CREATE_DEVICE",
      device: { id: "other", name: "External owner", enabled: true, kind: "engine" },
    });
    send(node, {
      type: "ALLOCATE",
      allocations: [
        {
          id: "external-weight",
          ownerId: "other",
          deviceId: "gpu-3",
          kind: "MODEL_WEIGHTS",
          requestedBytes: 17,
          method: "configured",
        },
      ],
    });
    send(node, {
      type: "UPDATE_DEVICE",
      target: "disk",
      patch: { capacityBytes: kind === "HP05-local-fit" ? 8_000_000_064 : 8_000_000_063 },
    });
  }
  const settings: HybridSettings = {
    modelId: model?.id ?? "gqa",
    engine: kind === "HP05-vllm-rejected" || kind === "HP05-vllm-fit" ? "vllm" : "sglang",
    context,
    ffn: largeClock
      ? 4
      : contention || kind === "HP08-odd-kv"
        ? 8
        : kind === "HP08-ffn"
          ? 6658
          : 6656,
    ffnSource: model || kind === "HP08-ffn" ? "manual" : "teaching",
    attention: contention ? 2 : 16,
    feedForward: contention ? 2 : 16,
    members: kind === "HP06" ? [available[0], available[2], available[3], available[1]] : available,
    bindings: nodes.map(({ id: node }) => ({
      node,
      engineDeviceId: "engine-0",
      modelDeviceId: "model-0",
    })),
    links,
    requests: [request("A")],
    offline: [],
    degree: largeClock || grid ? 4 : 2,
    layers: largeClock
      ? [128, 128]
      : grid
        ? Array<number>(4).fill(kind === "HP12-grid-256" ? 64 : 8)
        : contention
          ? [1, 1]
          : kind === "HP04"
            ? [8, 24]
            : kind === "HP08"
              ? [11, 10, 11]
              : kind === "HP08-odd-kv"
                ? [2, 2]
                : [16, 16],
    window: grid || kind === "HP07-queue" ? 8 : kind === "HP03-window1" ? 1 : 2,
  };
  if (["HP03", "HP04", "HP05", "HP06", "HP11"].includes(group) || kind === "HP08-residency") {
    const arrival = kind === "HP03-shifted" ? 100 : 0;
    settings.requests = [request("A", arrival), request("B", arrival)];
  }
  if (settings.engine === "vllm") {
    for (const node of nodes) node.instances[0].engine = "vllm";
  }
  switch (kind) {
    case "HP07":
      settings.requests = [request("A", 0, 3, 2), request("B", 0, 3, 2)];
      break;
    case "HP07-simultaneous":
    case "HP07-earlier":
      settings.requests = [
        request("A", 0, 3, 2),
        request("C", kind === "HP07-simultaneous" ? 652 : 651),
      ];
      break;
    case "HP07-queue":
      settings.context = 4096;
      setPressure(nodes[1], "gpu-1", 8 * GiB - 2_020_288_512 - 320_000);
      settings.requests = [
        request("A", 0, 3, 1),
        request("B", 0, 7, 1),
        request("C", 0, 1, 1),
        request("D", 1, 4096, 1),
      ];
      break;
    case "HP10":
    case "HP10-late-arrival":
      settings.requests = [request("A"), request("B")];
      if (kind === "HP10-late-arrival") settings.requests.push(request("C", 651));
      settings.offline = [
        { node: "H2", gpu: null, step: 650 },
        { node: "H2", gpu: "gpu-1", step: 650 },
      ];
      break;
    case "HP10-unfinished":
    case "HP10-final-feedback":
    case "HP10-delivery":
      settings.requests = [request("A", 0, 3, kind === "HP10-unfinished" ? 2 : 1)];
      settings.offline = [{ node: "H2", gpu: null, step: kind === "HP10-delivery" ? 652 : 651 }];
      break;
  }
  const faultSteps: Partial<Record<HybridExample, number>> = {
    HP09: 10,
    "HP09-delay-end": 9,
    "HP09-forward-ready": 320,
    "HP09-forward-first": 325,
    "HP09-forward-partial": 327,
    "HP09-forward-last": 330,
  };
  const faultStep = faultSteps[kind];
  if (faultStep !== undefined) settings.offline = [{ node: "H1", gpu: "gpu-1", step: faultStep }];
  if (largeClock) settings.requests = [request("A", 4096, 1, 64)];
  if (grid) {
    settings.requests = Array.from({ length: 16 }, (_, index) => request(`R${index + 1}`, 0, 3, 4));
  }
  return { nodes, source: captureHybrid(nodes, settings) };
}
