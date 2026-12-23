import { type EditableNode, newClusterNode } from "./cluster-setup.ts";
import type { ClusterLink, ClusterOffline, ClusterRequest } from "./cluster-source.ts";
import { type RoutingInstance, routingSettings } from "./instance-routing-source.ts";
import { workspaceModels } from "./model-registry.ts";
import type { Action, Workspace } from "./workspace.ts";

const M = "lab:moe-mla-4b",
  N = "lab:moe-gqa-4b",
  GiB = 1024 ** 3;
type ActionInput<T = Action> = T extends Action
  ? Omit<T, "source" | "id" | "expectedRevision">
  : never;
function send(ws: Workspace, input: ActionInput) {
  const r = ws.dispatch({ ...input, id: "cluster-fixture", source: "INTERNAL" });
  if (!r.ok) throw new Error(r.message);
}
export function standardClusterNode(
  id: string,
  name: string,
  models: string[] = [M],
  capacity = 8 * GiB,
  parallel = 1,
  cards = 1,
  context = 16384,
  shared = false,
  pressure = 0,
): EditableNode {
  const n = newClusterNode(id, name),
    w = n.workspace;
  for (const [key, kind, size] of [
    ["host", "host", 0],
    ["cpu", "cpu", 0],
    ["ram", "ram", 64 * GiB],
    ["disk", "storage", 128 * GiB],
    ["os", "os", 0],
  ] as const) {
    send(w, {
      type: "CREATE_DEVICE",
      device: {
        id: key,
        name: key,
        kind,
        enabled: true,
        ...(size ? { capacityBytes: size, reservedBytes: 0 } : {}),
      },
    });
    if (key !== "host")
      send(w, {
        type: "CONNECT_DEVICES",
        connection: { id: `host-${key}`, from: "host", to: key, kind: "CONTAINS" },
      });
  }
  for (let i = 0; i < cards; i++) {
    const key = `gpu-${i}`;
    send(w, {
      type: "CREATE_DEVICE",
      device: {
        id: key,
        name: key,
        kind: "gpu",
        enabled: true,
        capacityBytes: capacity,
        reservedBytes: 0,
      },
    });
    send(w, {
      type: "CONNECT_DEVICES",
      connection: { id: `host-${key}`, from: "host", to: key, kind: "CONTAINS" },
    });
  }
  send(w, {
    type: "CONFIGURE_VIRTUAL_OS",
    target: "os",
    platform: "linux",
    version: "virtual",
    hostname: "virtual-node",
  });
  for (const software of ["sglang", "vllm"] as const)
    send(w, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software });
  for (const [index, model] of models.entries()) {
    const engineDeviceId = `engine-${index}`,
      modelDeviceId = `model-${index}`;
    const definition = workspaceModels.find((m) => m.id === model);
    if (!definition) throw new Error("unknown model");
    send(w, {
      type: "CREATE_DEVICE",
      device: { id: engineDeviceId, kind: "engine", name: engineDeviceId, enabled: true },
    });
    send(w, {
      type: "CREATE_DEVICE",
      device: { id: modelDeviceId, kind: "model", name: modelDeviceId, enabled: true },
    });
    send(w, {
      type: "CONNECT_DEVICES",
      connection: { id: `runs-${index}`, from: engineDeviceId, to: "os", kind: "RUNS_ON" },
    });
    send(w, {
      type: "CONNECT_DEVICES",
      connection: { id: `loads-${index}`, from: engineDeviceId, to: modelDeviceId, kind: "LOADS" },
    });
    const shards =
      shared || cards === 1
        ? [{ deviceId: shared ? "gpu-0" : `gpu-${index % cards}`, layers: definition.layers }]
        : Array.from({ length: cards }, (_, i) => ({
            deviceId: `gpu-${i}`,
            layers: Math.floor(definition.layers / cards) + (i < definition.layers % cards ? 1 : 0),
          }));
    const row: RoutingInstance = {
      engineDeviceId,
      modelDeviceId,
      model,
      engine: "sglang",
      context: Math.min(definition.maxContext, context),
      parallel,
      precision: "fp16",
      sharedPrefixTokens: 0,
      shards,
    };
    n.instances.push(row);
    if (index === 0)
      send(w, { type: "CONFIGURE_DEPLOYMENT", settings: routingSettings(row, definition) });
  }
  if (pressure)
    send(w, {
      type: "PUT_FAULT",
      fault: {
        id: "pressure",
        kind: "vram-pressure",
        target: "gpu-0",
        enabled: true,
        duration: "run",
        bytes: pressure,
      },
    });
  return n;
}
function pair(from: string, to: string, bandwidth = 8, latency = 1): ClusterLink[] {
  return [
    { from, to, enabled: true, bandwidth, latency },
    { from: to, to: from, enabled: true, bandwidth, latency },
  ];
}
const req = (
  id: string,
  entry: string,
  model: string,
  arrivalStep: number,
  inputTokens: number,
  outputTokens: number,
): ClusterRequest => ({ id, entry, model, arrivalStep, inputTokens, outputTokens });
export function clusterExample(kind: string) {
  let nodes = [standardClusterNode("H1", "本地主机"), standardClusterNode("H2", "远端主机")],
    links = pair("H1", "H2"),
    requests = [req("A", "H1", M, 0, 3, 2), req("B", "H1", M, 0, 5, 3)],
    offline: ClusterOffline[] = [];
  if (kind === "C02") {
    nodes[1] = standardClusterNode("H2", "远端16 GiB", [M], 16 * GiB);
    requests = requests.slice(0, 1);
  }
  if (kind === "C03") {
    nodes = [
      standardClusterNode("H1", "本地N", [N]),
      standardClusterNode("H2", "远端M", [M], 8 * GiB, 2),
    ];
    requests = [req("A", "H1", M, 0, 4, 2), req("B", "H1", M, 0, 2, 1)];
  }
  if (kind === "C04") {
    nodes[0] = standardClusterNode("H1", "本地N", [N]);
    requests = [req("A", "H1", M, 0, 2, 1), req("B", "H2", N, 3, 2, 1), req("C", "H1", M, 3, 2, 1)];
  }
  if (kind === "C05") {
    nodes = [
      standardClusterNode("H1", "同卡两实例", [M, M], 16 * GiB, 1, 1, 16384, true, 1),
      standardClusterNode("H2", "备用卡"),
    ];
    links = pair("H1", "H2", 65536, 0);
    requests = [req("A", "H1", M, 0, 16001, 2), req("B", "H1", M, 0, 16001, 2)];
  }
  if (kind === "C06") {
    nodes = [
      standardClusterNode("H1", "4 GiB", [M], 4 * GiB),
      standardClusterNode("H2", "4 GiB", [M], 4 * GiB),
    ];
  }
  if (kind === "C07" || kind === "C08" || kind === "C09") {
    nodes = [
      standardClusterNode("H1", "入口N", [N]),
      standardClusterNode("H2", "将离线"),
      standardClusterNode("H3", "备用"),
    ];
    links = [...pair("H1", "H2"), ...pair("H1", "H3")];
    requests = [req("A", "H1", M, 0, 5, 3)];
    offline = [{ node: "H2", instance: null, step: kind === "C08" ? 7 : 2 }];
  }
  if (kind === "C10") {
    nodes = [
      standardClusterNode("H1", "入口N", [N]),
      standardClusterNode("H2", "慢链路", [M], 16 * GiB, 1, 1, 32768),
    ];
    links = pair("H1", "H2", 1, 64);
    requests = [req("A", "H1", M, 4096, 32256, 512)];
  }
  if (kind === "MAX") {
    nodes = Array.from({ length: 4 }, (_, i) =>
      standardClusterNode(`H${i + 1}`, `节点 ${i + 1}`, [M, N], 16 * GiB, 2, 4),
    );
    links = nodes.flatMap((a) =>
      nodes
        .filter((b) => a.id !== b.id)
        .map((b) => ({ from: a.id, to: b.id, enabled: true, bandwidth: 8, latency: 1 })),
    );
    requests = Array.from({ length: 32 }, (_, i) =>
      req(`R${i + 1}`, nodes[i % 4].id, i % 2 ? M : N, i === 31 ? 4096 : i, 16, 8),
    );
    offline = nodes.flatMap((n, i) => [
      { node: n.id, instance: null, step: 100 + i },
      ...n.instances.map((r, j) => ({
        node: n.id,
        instance: r.engineDeviceId,
        step: 80 + i * 2 + j,
      })),
    ]);
  }
  return { nodes, links, requests, offline };
}
