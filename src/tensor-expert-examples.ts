import { GiB, type TraditionalModel } from "./domain.ts";
import { expertExample } from "./expert-examples.ts";
import type { ExpertRequest, ExpertSource } from "./expert-types.ts";
import { modelFacts } from "./instance-routing-source.ts";
import { fromExpert } from "./tensor-expert-source.ts";
import type { TEPlacement, TESource } from "./tensor-expert-types.ts";
import type { TensorLink, TensorMember, TensorNode } from "./tensor-types.ts";

export const tensorExpertExamples = [
  "TE01",
  "TE02",
  "TE03",
  "TE04",
  "TE05",
  "TE06",
  "TE07",
  "TE08",
  "TE09",
  "TE10",
  "TE11",
  "TE12",
  "TE01-two",
  "TE03-same",
  "TE04-manual",
  "TE05-resident-minus",
  "TE05-resident-fit",
  "TE05-fit",
  "TE05-vllm-minus",
  "TE05-vllm-fit",
  "TE05-no-replica",
  "TE05-uneven-shared",
  "TE05-uneven-kv",
  "TE05-uneven-expert",
  "TE06-wide",
  "TE06-arrival",
  "TE06-context",
  "TE07-equal",
  "TE08-ep02-round-robin",
  "TE08-ep02-manual",
  "TE08-ep03",
  "TE08-ep03-round-robin",
  "TE09-at0",
  "TE09-at5",
  "TE09-at6",
  "TE09-at14",
  "TE09-at22",
  "TE09-at29",
  "TE09-at30",
  "TE09-at31",
  "TE09-at32",
  "TE09-queue",
  "TE10-return",
  "TE10-slow",
  "TE10-empty",
  "TE10-override",
  "TE11-slow",
  "TE11-slow-restored",
  "TE12-grid",
] as const;

export type TEExample = (typeof tensorExpertExamples)[number];

const small: TraditionalModel = {
  id: "tensor-expert-small",
  architecture: "gqa",
  parameters: 1024,
  layers: 1,
  hidden: 8,
  heads: 8,
  kvHeads: 4,
  headDim: 1,
  maxContext: 1024,
  moe: { expertLayers: 1, routedExperts: 4, activeExperts: 2, parametersPerExpert: 192 },
};

const large: TraditionalModel = {
  id: "tensor-expert-large",
  architecture: "gqa",
  parameters: 4_000_000_000,
  layers: 256,
  hidden: 65_536,
  heads: 512,
  kvHeads: 4,
  headDim: 128,
  maxContext: 1024,
  moe: { expertLayers: 256, routedExperts: 64, activeExperts: 4, parametersPerExpert: 100_000 },
};

function choices(experts: number[], equal = experts.length > 2) {
  const weights = equal ? experts.map(() => 10_000 / experts.length) : [6000, 4000];
  return experts.map((expert, index) => ({ expert, weight: weights[index] }));
}

function request(
  { node, gpu }: TensorMember,
  id: string,
  experts: number[],
  outputTokens = 1,
): ExpertRequest {
  return {
    id,
    home: { node, gpu },
    arrivalStep: 0,
    inputTokens: 3,
    outputTokens,
    choices: choices(experts),
  };
}

function link(
  from: string,
  to: string,
  bandwidth: number,
  latency: number,
  fromGpu: string | null = null,
  toGpu: string | null = null,
): TensorLink {
  return { from, to, fromGpu, toGpu, bandwidth, latency, enabled: true };
}

function syntheticSource(
  model: TraditionalModel,
  shape: number[],
  bandwidth: number,
  latency: number,
): ExpertSource {
  const nodes: TensorNode[] = [];
  const members: TensorMember[] = [];
  const links: TensorLink[] = [];
  for (const [host, cardCount] of shape.entries()) {
    const node = `N${host}`;
    const cards = Array.from({ length: cardCount }, (_, slot) => `gpu-${slot}`);
    for (const gpu of cards) {
      members.push({ node, gpu, multiplier: 1 });
      for (const peer of cards) {
        if (peer !== gpu) links.push(link(node, node, bandwidth, latency, gpu, peer));
      }
    }
    for (const [peer] of shape.entries()) {
      if (peer !== host) links.push(link(node, `N${peer}`, bandwidth, latency));
    }
    nodes.push({
      node,
      pools: [
        ...cards.map((id) => ({
          id,
          kind: "gpu" as const,
          capacity: 8 * GiB,
          reserved: 0,
          owners: [],
        })),
        { id: "ram", kind: "ram", capacity: 32 * GiB, reserved: 0, owners: [] },
        { id: "storage", kind: "storage", capacity: 64 * GiB, reserved: 0, owners: [] },
      ],
      disabled: [],
      faults: [],
    });
  }
  if (!model.moe) throw Error("Expected a synthetic MoE model");
  const max = model.layers === large.layers;
  return {
    rule: "expert-decode-v1",
    linkRule: "expert-exchange-v1",
    model: modelFacts(model),
    nodes,
    settings: {
      modelId: model.id,
      engine: "sglang",
      context: 128,
      members,
      bindings: nodes.map(({ node }) => ({
        node,
        engineDeviceId: "engine-0",
        modelDeviceId: "model-0",
      })),
      links,
      offline: [],
      window: max ? 8 : 2,
      common: max ? 2 : 8,
      compute: max ? 3 : 12,
      merge: 1,
      layers: Array.from({ length: model.moe.expertLayers }, (_, index) =>
        max ? index + 1 : index * 2 + 1,
      ),
      manual: Array.from({ length: model.moe.routedExperts }, (_, index) => index % members.length),
      requests: [request(members[0], "A", [0, 2])],
      overrides: [],
    },
  };
}

const capacities: Partial<Record<TEExample, number>> = {
  TE05: 879,
  "TE05-resident-minus": 799,
  "TE05-resident-fit": 800,
  "TE05-fit": 880,
  "TE05-vllm-minus": 975,
  "TE05-vllm-fit": 976,
  TE06: 880,
  "TE06-wide": 960,
  "TE06-arrival": 880,
  "TE06-context": 880,
};

const interruptions: Partial<Record<TEExample, number>> = {
  TE09: 13,
  "TE09-at0": 0,
  "TE09-at5": 5,
  "TE09-at6": 6,
  "TE09-at14": 14,
  "TE09-at22": 22,
  "TE09-at29": 29,
  "TE09-at30": 30,
  "TE09-at31": 31,
  "TE09-at32": 32,
  "TE09-queue": 29,
};

function largeExample(grid: boolean): TESource {
  const source = syntheticSource(large, grid ? [2, 2, 2, 2] : [4, 4], 1, 64);
  const settings = source.settings;
  settings.requests = Array.from({ length: 16 }, (_, index) => {
    const rank = index % 8;
    const id = `A${String(index + 1).padStart(2, "0")}`;
    return grid
      ? request(
          settings.members[rank],
          id,
          [1, 2, 3, 4].map((offset) => (rank + offset) % 8),
          4,
        )
      : request(settings.members[0], id, [32, 33, 34, 35], 4);
  });
  if (grid) {
    settings.overrides = settings.requests.flatMap((row, index) =>
      Array.from({ length: 16 }, (_, layer) => ({
        request: row.id,
        token: 4,
        layer: 241 + layer,
        choices:
          index === 15 && layer === 15
            ? choices([60, 61, 62, 63])
            : row.choices.map(({ expert, weight }) => ({ expert: expert + 8, weight })),
      })),
    );
  }
  return fromExpert(source, grid ? "manual" : "linear", 0);
}

export function tensorExpertExample(id: TEExample): TESource {
  if (id.startsWith("TE08")) {
    const old = id.startsWith("TE08-ep03") ? "EP03" : "EP02";
    const placement = id.endsWith("round-robin")
      ? "round-robin"
      : id.endsWith("manual")
        ? "manual"
        : "linear";
    return fromExpert(expertExample(old).source, placement);
  }
  if (id === "TE12" || id === "TE12-grid") return largeExample(id === "TE12-grid");

  const sparse = id.startsWith("TE07");
  const definition = structuredClone(small);
  if (sparse && definition.moe) {
    definition.id = "tensor-expert-sparse";
    definition.layers = 3;
    definition.parameters = 2176;
    definition.moe.expertLayers = 2;
  }
  if (id === "TE05-uneven-kv") definition.kvHeads = 2;
  if (id === "TE05-uneven-expert" && definition.moe) definition.moe.parametersPerExpert = 191;

  const source = syntheticSource(definition, [2, 2], id === "TE02" ? 64 : 8, id === "TE02" ? 0 : 1);
  const { settings, nodes } = source;
  const [r0, r1, r2, r3] = settings.members;
  const [a] = settings.requests;
  const local = [0, 1];
  let placement: TEPlacement = "linear";
  const replicated = id === "TE05-no-replica" ? 0 : id === "TE05-uneven-shared" ? 62 : 64;

  if (id === "TE03") settings.requests.push(request(r2, "B", [2, 0]));
  if (id === "TE03-same" || id.startsWith("TE06")) settings.requests.push(request(r0, "B", [0, 2]));
  if (id.startsWith("TE06")) {
    const c = request(r2, "C", [2, 0]);
    if (id === "TE06-arrival") c.arrivalStep = 1;
    if (id === "TE06-context") settings.requests[1].inputTokens = 128;
    settings.requests.push(c);
  }

  if (id.startsWith("TE04")) {
    settings.members = [r0, r2, r1, r3];
    settings.manual = [0, 2, 1, 3]; // Preserve the original physical anchors.
    if (id === "TE04-manual") placement = "manual";
  }

  const available = capacities[id];
  if (available !== undefined) {
    nodes[0].faults.push({
      id: "fixture-pressure",
      kind: "vram-pressure",
      target: r1.gpu,
      enabled: true,
      duration: "run",
      bytes: 8 * GiB - available,
    });
  }
  if (id.startsWith("TE05-vllm")) settings.engine = "vllm";
  if (sparse) {
    a.outputTokens = 2;
    settings.overrides.push({
      request: "A",
      token: 2,
      layer: 3,
      choices: choices([1, 0], id === "TE07-equal"),
    });
  }

  if (id === "TE01-two" || id === "TE09-at32") a.outputTokens = 2;
  const step = interruptions[id];
  if (step !== undefined) settings.offline = [{ node: r3.node, gpu: r3.gpu, step }];
  if (id === "TE09-queue") {
    settings.window = 1;
    settings.requests.push(
      request(r0, "B", [0, 2]),
      { ...request(r2, "C", [2, 0]), arrivalStep: 29 },
      { ...request(r0, "D", [0, 2]), arrivalStep: 30 },
    );
  }

  if (id === "TE10-slow") r3.multiplier = 2;
  if (id === "TE10-empty" || id === "TE10-override" || id === "TE11-slow")
    a.choices = choices(local);
  if (id === "TE10-override")
    settings.overrides.push({ request: "A", token: 1, layer: 1, choices: choices([0, 2]) });
  for (const link of settings.links) {
    if (id === "TE10" && link.from === r1.node && link.fromGpu === r1.gpu && link.toGpu === r0.gpu)
      link.enabled = false;
    if (id === "TE10-return" && link.from === r2.node && link.to === r0.node) link.enabled = false;
    if (
      (id === "TE10-empty" || id === "TE10-override") &&
      link.from === r2.node &&
      link.to === r2.node
    )
      link.enabled = false;
    if (id.startsWith("TE11-slow") && link.from === r0.node && link.to === r2.node)
      link.bandwidth = 4;
  }

  return fromExpert(source, placement, replicated);
}
