import { standardClusterNode } from "./cluster-examples.ts";
import type { EditableNode } from "./cluster-setup.ts";
import { GiB, type ModelProfile, type TraditionalModel } from "./domain.ts";
import { captureExpert } from "./expert-source.ts";
import type { ExpertRequest, ExpertSettings, ExpertSource } from "./expert-types.ts";
import { routingSettings } from "./instance-routing-source.ts";
import { workspaceModels } from "./model-registry.ts";
import type { Action } from "./workspace.ts";

export const expertExamples = [
  "EP01",
  "EP02",
  "EP03",
  "EP04",
  "EP05",
  "EP06",
  "EP07",
  "EP08",
  "EP09",
  "EP10",
  "EP11",
  "EP12",
  "EP01-replica-blocked",
  "EP01-manual-blocked",
  "EP02-local",
  "EP02-reordered",
  "EP02-physical-target",
  "EP04-disabled",
  "EP04-return-missing",
  "EP05-residency-fit",
  "EP05-rejected",
  "EP05-exact-one",
  "EP05-wait",
  "EP05-exact-two",
  "EP05-mla",
  "EP05-vllm",
  "EP05-vllm-context",
  "EP06-slow",
  "EP07-queue",
  "EP07-invalid",
  "EP07-fault-at-864",
  "EP07-fault-at-288",
  "EP07-fault-arrival",
  "EP08-override",
  "EP08-one",
  "EP08-all",
  "EP09-at-2",
  "EP09-at-14",
  "EP09-at-25",
  "EP09-at-33",
  "EP09-at-1055",
  "EP09-at-1056",
  "EP10-equal",
  "EP12-fast",
  "EP12-grid",
] as const;

export type ExpertExample = (typeof expertExamples)[number];

const gqa = "lab:moe-gqa-4b";
const mla = "lab:moe-mla-4b";
const small: TraditionalModel = {
  id: "expert-sparse-gqa",
  architecture: "gqa",
  parameters: 1024,
  layers: 3,
  hidden: 8,
  heads: 4,
  kvHeads: 2,
  headDim: 2,
  maxContext: 1024,
  moe: { expertLayers: 2, routedExperts: 5, activeExperts: 2, parametersPerExpert: 64 },
};
const long: TraditionalModel = {
  id: "expert-long-gqa",
  architecture: "gqa",
  parameters: 4_000_000_000,
  layers: 256,
  hidden: 65_536,
  heads: 512,
  kvHeads: 4,
  headDim: 128,
  maxContext: 8192,
  moe: {
    expertLayers: 256,
    routedExperts: 8,
    activeExperts: 4,
    parametersPerExpert: 1_000_000,
  },
};
const grid: TraditionalModel = {
  ...long,
  id: "expert-grid-gqa",
  hidden: 4096,
  heads: 32,
  kvHeads: 8,
  moe: { expertLayers: 256, routedExperts: 64, activeExperts: 4, parametersPerExpert: 100_000 },
};

type FixtureAction<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;

function send(node: EditableNode, action: FixtureAction) {
  const result = node.workspace.dispatch({ ...action, id: "expert-fixture", source: "INTERNAL" });
  if (!result.ok) throw new Error(result.message);
}

function configure(
  node: EditableNode,
  model: ModelProfile,
  engine: ExpertSettings["engine"],
  context: number,
) {
  const instance = node.instances[0];
  instance.model = model.id;
  instance.engine = engine;
  instance.context = context;
  instance.shards = [{ deviceId: "gpu-0", layers: model.layers }];
  send(node, { type: "CONFIGURE_DEPLOYMENT", settings: routingSettings(instance, model) });
}

function pressure(node: EditableNode, gpu: string, available: number) {
  send(node, {
    type: "PUT_FAULT",
    fault: {
      id: `pressure-${gpu}`,
      kind: "vram-pressure",
      target: gpu,
      enabled: true,
      duration: "run",
      bytes: 8 * GiB - available,
    },
  });
}

function choices(
  experts: number[],
  weights = experts.length === 2 ? [6000, 4000] : experts.map(() => 10_000 / experts.length),
) {
  return experts.map((expert, index) => ({ expert, weight: weights[index] }));
}

function request(
  home: ExpertRequest["home"],
  id: string,
  experts = [0, 1],
  arrivalStep = 0,
  inputTokens = 3,
  outputTokens = 1,
): ExpertRequest {
  return { id, home, arrivalStep, inputTokens, outputTokens, choices: choices(experts) };
}

const residencyThresholds: Partial<Record<ExpertExample, [rank: number, available: number]>> = {
  EP05: [1, 4_800_065_535],
  "EP05-residency-fit": [1, 4_800_065_536],
  "EP05-rejected": [0, 4_800_614_399],
  "EP05-exact-one": [0, 4_800_614_400],
  "EP05-wait": [0, 4_801_163_263],
  "EP05-exact-two": [0, 4_801_163_264],
  "EP01-replica-blocked": [1, 6 * GiB],
  "EP01-manual-blocked": [1, 6 * GiB],
  "EP07-queue": [0, 4_800_745_472],
  "EP07-invalid": [0, 4_800_745_472],
};
const faultSteps: Partial<Record<ExpertExample, number>> = {
  EP09: 7,
  "EP09-at-2": 2,
  "EP09-at-14": 14,
  "EP09-at-25": 25,
  "EP09-at-33": 33,
  "EP09-at-1055": 1055,
  "EP09-at-1056": 1056,
};

export function expertExample(kind: ExpertExample): {
  nodes: EditableNode[];
  source: ExpertSource;
} {
  const [group] = kind.split("-");
  const contention = group === "EP06" || group === "EP09";
  const sameHost = kind === "EP02-local";
  const largeClock = kind === "EP12" || kind === "EP12-fast";
  const maximumGrid = kind === "EP12-grid";
  const shape = maximumGrid ? [2, 2, 2, 2] : contention ? [2, 2] : sameHost ? [2] : [1, 1];
  const activeExperts = kind === "EP08-one" ? 1 : kind === "EP08-all" ? 2 : null;
  const edge: TraditionalModel | undefined =
    activeExperts === null
      ? undefined
      : {
          ...small,
          id: kind === "EP08-one" ? "expert-one" : "expert-all",
          moe: { expertLayers: 1, routedExperts: 2, activeExperts, parametersPerExpert: 512 },
        };
  const custom =
    edge ?? (maximumGrid ? grid : largeClock ? long : group === "EP08" ? small : undefined);
  const baseModel = kind === "EP05-mla" ? mla : gqa;
  const engine = kind.startsWith("EP05-vllm") ? "vllm" : "sglang";
  const context = kind === "EP05-vllm-context" ? 17 : (custom?.maxContext ?? 16_384);
  const nodes = shape.map((count, index) => {
    const id = `N${index}`;
    const node = standardClusterNode(id, id, [baseModel], 8 * GiB, 1, count, context);
    if (custom) {
      send(node, { type: "REGISTER_MODEL", metadata: custom });
      configure(node, custom, engine, context);
    } else if (engine === "vllm") {
      const model = workspaceModels.find(({ id }) => id === baseModel);
      if (!model) throw new Error("missing fixture model");
      configure(node, model, engine, context);
    }
    return node;
  });
  const members = nodes.flatMap((node, index) =>
    Array.from({ length: shape[index] }, (_, card) => ({
      node: node.id,
      gpu: `gpu-${card}`,
      multiplier: 1,
    })),
  );
  const homes = members.map(({ node, gpu }) => ({ node, gpu }));
  const [r0, r1, r2, r3] = homes;
  const links: ExpertSettings["links"] = members.flatMap((from) =>
    members
      .filter((to) => to.node === from.node && to.gpu !== from.gpu)
      .map((to) => ({
        from: from.node,
        to: to.node,
        fromGpu: from.gpu,
        toGpu: to.gpu,
        bandwidth: 8192,
        latency: 0,
        enabled: true,
      })),
  );
  for (const from of nodes) {
    for (const to of nodes) {
      if (from === to) continue;
      const descending = from.id === "N1" && to.id === "N0";
      if (kind === "EP04-return-missing" && descending) continue;
      const slow = kind === "EP06-slow" && from.id === "N0" && to.id === "N1";
      links.push({
        from: from.id,
        to: to.id,
        fromGpu: null,
        toGpu: null,
        bandwidth: kind === "EP12" ? 1 : slow ? 2048 : 4096,
        latency: largeClock ? 64 : 1,
        enabled: !(kind === "EP04-disabled" && descending),
      });
    }
  }

  const settings: ExpertSettings = {
    modelId: custom?.id ?? baseModel,
    engine,
    context,
    members,
    links,
    bindings: nodes.map(({ id: node }) => ({
      node,
      engineDeviceId: "engine-0",
      modelDeviceId: "model-0",
    })),
    window: maximumGrid || largeClock ? 8 : 4,
    common: 2,
    compute: 3,
    merge: 1,
    layers: Array.from({ length: custom?.layers ?? 32 }, (_, index) => index + 1),
    manual: [1, 1, 0, 0, 0, 0, 1, 1],
    requests: [request(r0, "A"), request(r0, "B"), request(r1, "C"), request(r1, "D")],
    offline: [],
    overrides: [],
  };
  if (group === "EP02" || group === "EP10" || group === "EP05" || kind === "EP04-return-missing")
    settings.requests = [request(r0, "A")];
  if (group === "EP04" && kind !== "EP04-return-missing") {
    settings.requests[2].choices = choices([4, 5]);
    settings.requests[3].choices = choices([4, 5]);
  }
  if (kind === "EP11") {
    settings.requests[2].choices = choices([4, 5]);
    settings.requests[3].choices = choices([4, 5]);
  }
  if (kind === "EP01-manual-blocked") settings.manual = [0, 1, 1, 1, 1, 1, 1, 1];
  if (kind === "EP02-reordered" || kind === "EP02-physical-target")
    settings.members = [members[1], members[0]];
  if (kind === "EP02-physical-target") {
    pressure(nodes[0], r0.gpu, 7 * GiB);
    settings.offline = [{ ...r0, step: 7 }];
  }
  if (kind === "EP05-wait" || kind === "EP05-exact-two") settings.requests.push(request(r0, "B"));
  if (kind === "EP05-vllm-context") {
    settings.requests = [
      request(r0, "A", [0, 1], 0, 15),
      request(r0, "B", [0, 1], 0, 16),
      request(r0, "C", [0, 1], 0, 17),
    ];
  }
  if (contention) {
    settings.manual = [0, 0, 1, 1, 2, 2, 3, 3];
    settings.requests = [
      request(r0, "A", [4, 6]),
      request(r1, "B", [4, 6]),
      request(r2, "C", [0, 2]),
      request(r3, "D", [0, 2]),
    ];
  }
  if (group === "EP07") {
    const blocked = kind === "EP07-queue" || kind === "EP07-invalid";
    const earlyFault = kind === "EP07-fault-at-288" || kind === "EP07-fault-arrival";
    settings.window = blocked ? 3 : 2;
    settings.requests = [
      request(r0, "A", [0, 1], 0, 3, 2),
      request(r0, "B", [0, 1], kind === "EP07-fault-arrival" ? 288 : 1),
      request(blocked ? r1 : r0, "C", [0, 1], earlyFault ? 289 : 2),
    ];
    if (kind === "EP07-invalid") settings.requests.push(request(r0, "D", [0, 1], 3, context));
    if (earlyFault)
      settings.offline = [
        { node: "N1", gpu: null, step: 288 },
        { ...r1, step: 288 },
      ];
    if (kind === "EP07-fault-at-864") settings.offline = [{ node: "N1", gpu: null, step: 864 }];
  }
  if (group === "EP08") {
    settings.layers = [1, 3];
    settings.manual = [0, 0, 1, 1, 1];
    settings.requests = [request(r0, "A", [1, 2])];
    if (activeExperts !== null) {
      settings.layers = [3];
      settings.manual = [0, 1];
      settings.requests = [request(r0, "A", activeExperts === 1 ? [0] : [0, 1])];
      settings.members[0].multiplier = 2;
    }
    if (kind === "EP08-override")
      settings.overrides = [{ request: "A", token: 1, layer: 3, choices: choices([0, 1]) }];
  }
  if (group === "EP10")
    settings.requests[0].choices = choices(
      [1, 0],
      kind === "EP10-equal" ? [5000, 5000] : [6000, 4000],
    );
  const fault = faultSteps[kind];
  if (fault !== undefined) settings.offline = [{ node: "N1", gpu: null, step: fault }];
  if (largeClock)
    settings.requests = Array.from({ length: 8 }, (_, row) =>
      request(r1, `R${row + 1}`, [0, 1, 2, 3], 4096, 3, 8),
    );
  if (maximumGrid) {
    settings.manual = Array.from({ length: 64 }, (_, expert) => expert % 8);
    settings.requests = Array.from({ length: 16 }, (_, row) => {
      const rank = row % 8;
      return request(
        homes[rank],
        `R${row + 1}`,
        [1, 2, 3, 4].map((offset) => (rank + offset) % 8),
        0,
        3,
        4,
      );
    });
    settings.overrides = settings.requests.flatMap((row) =>
      Array.from({ length: 16 }, (_, index) => ({
        request: row.id,
        token: 1,
        layer: index + 1,
        choices: row.choices.map(({ expert, weight }) => ({ expert: expert + 8, weight })),
      })),
    );
  }
  const threshold = residencyThresholds[kind];
  if (threshold) {
    const home = homes[threshold[0]];
    const node = nodes.find((item) => item.id === home.node);
    if (!node) throw new Error("missing fixture pressure target");
    pressure(node, home.gpu, threshold[1]);
  }
  return { nodes, source: captureExpert(nodes, settings) };
}
