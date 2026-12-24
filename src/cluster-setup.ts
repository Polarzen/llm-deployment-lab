import {
  type ClusterFacts,
  type ClusterLink,
  type ClusterOffline,
  type ClusterRequest,
  captureClusterFacts,
  clusterArray,
  clusterFields,
} from "./cluster-source.ts";
import type { Fault } from "./faults.ts";
import type { RoutingInstance } from "./instance-routing-source.ts";
import { decodeProject, type Position, stoppedProjectInput } from "./project-file.ts";
import { type Action, type Allocation, Workspace } from "./workspace.ts";

export type EditableNode = {
  id: string;
  name: string;
  workspace: Workspace;
  positions: Map<string, Position>;
  instances: RoutingInstance[];
};
type NodeInput = ReturnType<typeof stoppedProjectInput>;
type ExternalOwner = Pick<
  Allocation,
  "id" | "ownerId" | "deviceId" | "kind" | "requestedBytes" | "method"
>;
export type StoredClusterNode = {
  id: string;
  name: string;
  workspace: NodeInput;
  faults: Fault[];
  profile?: unknown;
  external: ExternalOwner[];
  instances: RoutingInstance[];
};
export type ClusterSetup = {
  scene: "A" | "B";
  nodes: StoredClusterNode[];
  links: ClusterLink[];
  requests: ClusterRequest[];
  offline: ClusterOffline[];
};
const stamp = "2000-01-01T00:00:00.000Z";
type ActionInput<T = Action> = T extends Action
  ? Omit<T, "source" | "id" | "expectedRevision">
  : never;
function send(ws: Workspace, input: ActionInput) {
  const r = ws.dispatch({ ...input, id: "cluster-setup", source: "PROJECT_LOAD" });
  if (!r.ok) throw new Error(r.message);
}
function nodeInput(n: EditableNode): StoredClusterNode {
  const state = n.workspace.snapshot;
  if (state.deployment && state.deployment.status !== "idle")
    throw new Error(`node ${n.id}: stop formal deployment`);
  const owners = new Set(n.instances.map((r) => r.engineDeviceId));
  if (state.allocations.some((a) => owners.has(a.ownerId)))
    throw new Error(`node ${n.id}: residual instance allocation`);
  const workspace = stoppedProjectInput(n.workspace, n.id, n.name, n.positions, stamp);
  // The node editor carries synthetic topology only, no source workspace file bodies or environment variables.
  workspace.files = [];
  workspace.environments = workspace.environments.map((e) => ({ ...e, variables: [] }));
  const faultList = structuredClone(state.faults ?? []);
  return {
    id: n.id,
    name: n.name,
    workspace,
    faults: faultList,
    ...(state.resourceProfile ? { profile: structuredClone(state.resourceProfile) } : {}),
    external: state.allocations.map(({ id, ownerId, deviceId, kind, requestedBytes }) => ({
      id,
      ownerId,
      deviceId,
      kind,
      requestedBytes,
      method: "configured",
    })),
    instances: structuredClone(n.instances),
  };
}
function restoreNode(raw: unknown, allowEmpty = false): EditableNode {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("node object");
  const hasProfile = Object.hasOwn(raw, "profile");
  const n = clusterFields(
    raw,
    [
      "id",
      "name",
      "workspace",
      "faults",
      "external",
      "instances",
      ...(hasProfile ? ["profile"] : []),
    ],
    "setup.node",
  );
  if (
    typeof n.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,32}$/.test(n.id) ||
    typeof n.name !== "string" ||
    !n.name.trim() ||
    n.name.length > 64
  )
    throw new Error("node invalid ID/name");
  try {
    const original = n.workspace as NodeInput;
    if (
      !original ||
      original.projectId !== n.id ||
      original.name !== n.name ||
      !Array.isArray(original.files) ||
      original.files.length !== 0 ||
      !Array.isArray(original.environments) ||
      original.environments.some((e) => !Array.isArray(e.variables) || e.variables.length)
    )
      throw new Error("unexpected node workspace identity/files/environment");
    const { workspace, positions } = decodeProject(
      JSON.stringify(original),
      true,
      true,
      true,
      true,
    );
    if (hasProfile) send(workspace, { type: "SET_RESOURCE_PROFILE", profile: n.profile });
    for (const f of clusterArray(n.faults, 0, 32, "node.faults"))
      send(workspace, { type: "PUT_FAULT", fault: f as Fault });
    const external = clusterArray(n.external, 0, 512, "node.external").map((raw) => {
      const a = clusterFields(
        raw,
        ["id", "ownerId", "deviceId", "kind", "requestedBytes", "method"],
        "external owner",
      );
      if (a.method !== "configured") throw new Error("invalid external owner method");
      return a as ExternalOwner;
    });
    if (external.length) send(workspace, { type: "ALLOCATE", allocations: external });
    const instances = clusterArray(
      n.instances,
      allowEmpty ? 0 : 1,
      4,
      "node.instances",
    ) as RoutingInstance[];
    return { id: n.id, name: n.name, workspace, positions, instances: structuredClone(instances) };
  } catch (e) {
    throw new Error(`node ${n.id}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
export function exportNodeSetup(node: EditableNode): StoredClusterNode {
  return nodeInput(node);
}
export function importNodeSetup(raw: unknown): EditableNode {
  return restoreNode(raw, true);
}
export function copyClusterNode(source: EditableNode, id: string, name: string): EditableNode {
  const data = nodeInput(source);
  data.id = id;
  data.name = name;
  data.workspace.projectId = id;
  data.workspace.name = name;
  return restoreNode(data);
}
export function newClusterNode(id: string, name: string): EditableNode {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(id) || !name.trim() || name.length > 64)
    throw new Error("invalid node ID/name");
  return { id, name, workspace: new Workspace(), positions: new Map(), instances: [] };
}
export function captureSetup(
  scene: "A" | "B",
  nodes: readonly EditableNode[],
  links: readonly ClusterLink[],
  requests: readonly ClusterRequest[],
  offline: readonly ClusterOffline[],
): ClusterSetup {
  if (scene !== "A" && scene !== "B") throw new Error("setup scene");
  const data = {
    scene,
    nodes: nodes.map(nodeInput),
    links: [...links],
    requests: [...requests],
    offline: [...offline],
  };
  return readClusterSetup(data, scene === "B");
}
export function openClusterSetup(setup: ClusterSetup) {
  const nodes = setup.nodes.map((v) => restoreNode(v));
  return {
    nodes,
    links: structuredClone(setup.links),
    requests: structuredClone(setup.requests),
    offline: structuredClone(setup.offline),
  };
}
export function freezeClusterSetup(setup: ClusterSetup): ClusterFacts {
  const data = openClusterSetup(setup);
  return captureClusterFacts(
    data.nodes.map((n) => ({
      id: n.id,
      name: n.name,
      snapshot: n.workspace.snapshot,
      instances: n.instances,
    })),
    data.links,
    data.requests,
    data.offline,
  );
}
export function readClusterSetup(value: unknown, hasB: boolean): ClusterSetup {
  const data = clusterFields(
    value,
    ["scene", "nodes", "links", "requests", "offline"],
    "cluster.setup",
  );
  if (data.scene !== "A" && (data.scene !== "B" || !hasB))
    throw new Error("cluster setup scene not found");
  const editable = clusterArray(data.nodes, 1, 4, "setup.nodes").map((v) => restoreNode(v));
  const facts = captureClusterFacts(
    editable.map((n) => ({
      id: n.id,
      name: n.name,
      snapshot: n.workspace.snapshot,
      instances: n.instances,
    })),
    data.links as ClusterLink[],
    data.requests as ClusterRequest[],
    data.offline as ClusterOffline[],
  );
  return {
    scene: data.scene,
    nodes: editable.map(nodeInput),
    links: facts.links,
    requests: facts.requests,
    offline: facts.offline,
  };
}
export function previewClusterNodeRemoval(
  node: string,
  links: readonly ClusterLink[],
  requests: readonly ClusterRequest[],
  offline: readonly ClusterOffline[],
) {
  return {
    links: links.filter((l) => l.from === node || l.to === node),
    requests: requests.filter((r) => r.entry === node),
    offline: offline.filter((f) => f.node === node),
  };
}
