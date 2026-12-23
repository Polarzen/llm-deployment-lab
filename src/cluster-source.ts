import {
  captureRoutingFacts,
  deriveRoutingGroup,
  type RoutingFacts,
  type RoutingInstance,
  readRoutingFacts,
  routingInteger,
} from "./instance-routing-source.ts";
import type { WorkspaceSnapshot } from "./workspace.ts";

export const clusterRule = "cluster-scheduling-v1" as const;
export const directLinkRule = "direct-link-v1" as const;
export const clusterMaxStep = 8_433_664;
export type ClusterNode = { id: string; name: string; facts: RoutingFacts };
export type ClusterLink = {
  from: string;
  to: string;
  enabled: boolean;
  bandwidth: number;
  latency: number;
};
export type ClusterRequest = {
  id: string;
  entry: string;
  model: string;
  arrivalStep: number;
  inputTokens: number;
  outputTokens: number;
};
export type ClusterOffline = { node: string; instance: string | null; step: number };
export type ClusterFacts = {
  rule: typeof clusterRule;
  linkRule: typeof directLinkRule;
  nodes: ClusterNode[];
  links: ClusterLink[];
  requests: ClusterRequest[];
  offline: ClusterOffline[];
};
export type ClusterNodeDraft = {
  id: string;
  name: string;
  snapshot: WorkspaceSnapshot;
  instances: RoutingInstance[];
};
export function clusterFields(value: unknown, fields: string[], path: string) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    fields.some((k) => !Object.hasOwn(value, k))
  )
    throw new Error(`${path}: invalid fields`);
  return value as Record<string, unknown>;
}
export function clusterArray(value: unknown, min: number, max: number, path: string) {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    throw new Error(`${path}: expected ${min}–${max} entries`);
  return value as unknown[];
}
function clusterId(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(value))
    throw new Error(`${path}: invalid ID`);
  return value;
}
export function tuple(...values: string[]) {
  return JSON.stringify(values);
}
export function captureClusterFacts(
  nodes: readonly ClusterNodeDraft[],
  links: readonly ClusterLink[],
  requests: readonly ClusterRequest[],
  offline: readonly ClusterOffline[],
): ClusterFacts {
  const facts = nodes.map((node) => {
    try {
      return {
        id: node.id,
        name: node.name,
        facts: captureRoutingFacts(node.snapshot, node.instances),
      };
    } catch (e) {
      throw new Error(`node ${node.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  return readClusterFacts({
    rule: clusterRule,
    linkRule: directLinkRule,
    nodes: facts,
    links,
    requests,
    offline,
  });
}
export function readClusterFacts(value: unknown): ClusterFacts {
  const raw = clusterFields(
    value,
    ["rule", "linkRule", "nodes", "links", "requests", "offline"],
    "cluster",
  );
  if (raw.rule !== clusterRule || raw.linkRule !== directLinkRule)
    throw new Error("unsupported cluster rule");
  const modelMap = new Map<string, RoutingFacts["models"][number]>();
  const nodeIds = new Set<string>();
  let instances = 0;
  const nodes = clusterArray(raw.nodes, 1, 4, "nodes").map((v, i): ClusterNode => {
    const row = clusterFields(v, ["id", "name", "facts"], `nodes[${i}]`);
    const id = clusterId(row.id, `nodes[${i}].id`);
    if (nodeIds.has(id)) throw new Error(`node ${id}: duplicate ID`);
    nodeIds.add(id);
    if (typeof row.name !== "string" || row.name.trim().length === 0 || row.name.length > 64)
      throw new Error(`node ${id}: invalid name`);
    let facts: RoutingFacts;
    try {
      facts = readRoutingFacts(row.facts);
      deriveRoutingGroup(facts);
    } catch (e) {
      throw new Error(`node ${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
    instances += facts.instances.length;
    if (instances > 8) throw new Error(`node ${id}: cluster instance limit 8`);
    for (const m of facts.models) {
      const earlier = modelMap.get(m.definition.id);
      if (earlier && JSON.stringify(earlier) !== JSON.stringify(m))
        throw new Error(`node ${id}: conflicting definition/revision for ${m.definition.id}`);
      modelMap.set(m.definition.id, m);
    }
    return { id, name: row.name, facts };
  });
  const directions = new Set<string>();
  const links = clusterArray(raw.links, 0, 12, "links").map((v, i): ClusterLink => {
    const row = clusterFields(v, ["from", "to", "enabled", "bandwidth", "latency"], `links[${i}]`);
    const from = clusterId(row.from, "link.from"),
      to = clusterId(row.to, "link.to");
    const path = `link ${from} → ${to}`;
    if (!nodeIds.has(from) || !nodeIds.has(to) || from === to)
      throw new Error(`${path}: invalid endpoints`);
    const key = tuple(from, to);
    if (directions.has(key)) throw new Error(`${path}: duplicate direction`);
    directions.add(key);
    if (typeof row.enabled !== "boolean") throw new Error(`${path}: enabled must be boolean`);
    return {
      from,
      to,
      enabled: row.enabled,
      bandwidth: routingInteger(row.bandwidth, 1, 1048576, `${path}.bandwidth`),
      latency: routingInteger(row.latency, 0, 64, `${path}.latency`),
    };
  });
  const requestIds = new Set<string>();
  const requests = clusterArray(raw.requests, 1, 32, "requests").map((v, i): ClusterRequest => {
    const row = clusterFields(
      v,
      ["id", "entry", "model", "arrivalStep", "inputTokens", "outputTokens"],
      `requests[${i}]`,
    );
    const id = clusterId(row.id, `requests[${i}].id`);
    if (requestIds.has(id)) throw new Error(`request ${id}: duplicate ID`);
    requestIds.add(id);
    const entry = clusterId(row.entry, `request ${id}.entry`);
    if (!nodeIds.has(entry)) throw new Error(`request ${id}: unknown entry ${entry}`);
    if (typeof row.model !== "string") throw new Error(`request ${id}: model`);
    const model = modelMap.get(row.model)?.definition;
    if (!model) throw new Error(`request ${id}: unknown model`);
    const inputTokens = routingInteger(row.inputTokens, 1, 32767, `request ${id}.inputTokens`);
    const outputTokens = routingInteger(row.outputTokens, 1, 512, `request ${id}.outputTokens`);
    if (inputTokens + outputTokens > Math.min(model.maxContext, 32768))
      throw new Error(`request ${id}: token context limit`);
    return {
      id,
      entry,
      model: row.model,
      arrivalStep: routingInteger(row.arrivalStep, 0, 4096, `request ${id}.arrivalStep`),
      inputTokens,
      outputTokens,
    };
  });
  const targets = new Set<string>();
  let nodeFailures = 0,
    instanceFailures = 0;
  const offline = clusterArray(raw.offline, 0, 12, "offline").map((v, i): ClusterOffline => {
    const row = clusterFields(v, ["node", "instance", "step"], `offline[${i}]`);
    const node = clusterId(row.node, "offline.node");
    const n = nodes.find((x) => x.id === node);
    if (!n) throw new Error(`offline: unknown node ${node}`);
    let instance: string | null = null;
    if (row.instance !== null) {
      if (
        typeof row.instance !== "string" ||
        !n.facts.instances.some((r) => r.engineDeviceId === row.instance)
      )
        throw new Error(`offline ${node}: unknown instance`);
      instance = row.instance;
      if (++instanceFailures > 8) throw new Error("instance offline limit");
    } else if (++nodeFailures > 4) throw new Error("node offline limit");
    const key = tuple(node, ...(instance === null ? [] : [instance]));
    if (targets.has(key)) throw new Error(`offline ${node}: duplicate target`);
    targets.add(key);
    return { node, instance, step: routingInteger(row.step, 0, 4096, `offline ${node}.step`) };
  });
  return { rule: clusterRule, linkRule: directLinkRule, nodes, links, requests, offline };
}
export function deriveCluster(raw: unknown) {
  const source = readClusterFacts(raw);
  const nodes = source.nodes.map((node) => ({
    id: node.id,
    name: node.name,
    group: deriveRoutingGroup(node.facts),
  }));
  return { source, nodes, ok: nodes.every((n) => n.group.ok) };
}
export function transferDuration(bytes: number, link: ClusterLink): number {
  routingInteger(bytes, 1, 131072, "transfer.bytes");
  const b = routingInteger(link.bandwidth, 1, 1048576, "link.bandwidth");
  const l = routingInteger(link.latency, 0, 64, "link.latency");
  return l + Math.ceil(bytes / b);
}
export function transferredBytes(bytes: number, elapsed: number, link: ClusterLink): number {
  transferDuration(bytes, link);
  routingInteger(elapsed, 0, clusterMaxStep, "transfer.elapsed");
  return Math.min(bytes, Math.max(0, elapsed - link.latency) * link.bandwidth);
}
