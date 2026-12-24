import { standardClusterNode } from "./cluster-examples.ts";
import type { ClusterLink } from "./cluster-source.ts";
import type { NewEngine } from "./inference-frameworks.ts";
import {
  capturePipeline,
  type PipelineFault,
  type PipelineRequest,
  type StageSelection,
} from "./pipeline-source.ts";

const model = "lab:moe-mla-4b",
  GiB = 1024 ** 3;
export type PipelineExample =
  | "PP01"
  | "PP02"
  | "PP03"
  | "PP04"
  | "PP05"
  | "PP06"
  | "PP07"
  | "PP08"
  | "PP09"
  | "PP10"
  | "MAX";
export function pipelineExample(kind: PipelineExample) {
  let layers = [16, 16],
    local = [[16], [16]],
    capacity = 4 * GiB,
    window = 2,
    engine: NewEngine = "sglang",
    context = 16384,
    forward = 8192,
    back = 8192,
    latency = 0;
  let requests: PipelineRequest[] = [{ id: "A", arrivalStep: 0, inputTokens: 3, outputTokens: 1 }],
    offline: PipelineFault[] = [];
  const second = () => requests.push({ ...requests[0], id: "B" });
  switch (kind) {
    case "PP02":
    case "PP09":
      second();
      break;
    case "PP03":
      requests[0].outputTokens = 2;
      second();
      break;
    case "PP04":
      layers = [8, 24];
      local = [[8], [24]];
      capacity = 8 * GiB;
      second();
      break;
    case "PP05":
      forward = 256;
      second();
      break;
    case "PP06":
      requests[0].inputTokens = 16001;
      break;
    case "PP07":
      layers = [8, 16, 8];
      local = [[8], [5, 11], [8]];
      requests[0].outputTokens = 2;
      break;
    case "PP08":
      second();
      requests.push({ ...requests[0], id: "C" });
      offline = [{ node: "H2", step: 20 }];
      break;
    case "PP10":
      window = 1;
      forward = 1;
      back = 1;
      latency = 64;
      requests[0] = { id: "A", arrivalStep: 4096, inputTokens: 1, outputTokens: 512 };
      second();
      break;
    case "MAX":
      window = 8;
      layers = [8, 8, 8, 8];
      local = layers.map(() => [2, 2, 2, 2]);
      requests = Array.from({ length: 32 }, (_, i) => ({
        id: "R" + (i + 1),
        arrivalStep: 0,
        inputTokens: 3,
        outputTokens: 32,
      }));
      break;
  }
  const nodes = layers.map((_, i) =>
    standardClusterNode(
      "H" + (i + 1),
      "H" + (i + 1),
      [model],
      capacity,
      1,
      local[i].length,
      context,
    ),
  );
  const selections: StageSelection[] = nodes.map((n, i) => ({
    node: n.id,
    engineDeviceId: "engine-0",
    modelDeviceId: "model-0",
    stepsPerLayer: 1,
    shards: local[i].map((layers, j) => ({ deviceId: "gpu-" + j, layers })),
  }));
  const links: ClusterLink[] = nodes.map((n, i) => ({
    from: n.id,
    to: nodes[(i + 1) % nodes.length].id,
    enabled: true,
    bandwidth: i === nodes.length - 1 ? back : forward,
    latency,
  }));
  if (kind === "PP07") {
    links[0].bandwidth = 4096;
    links[0].latency = 1;
    links[1].bandwidth = 2048;
    links[2].bandwidth = 4;
    links[2].latency = 1;
  }
  const source = capturePipeline(
    nodes,
    selections,
    model,
    engine,
    context,
    window,
    links,
    requests,
    offline,
  );
  return { nodes, selections, links, requests, offline, source };
}
