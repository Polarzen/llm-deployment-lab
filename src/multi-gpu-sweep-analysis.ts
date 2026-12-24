import { compareCoordinates, coordinateKey, type SweepCoordinate } from "./multi-gpu-sweep-plan.ts";
import {
  type CompletedMultiGpuPoint,
  type MultiGpuPoint,
  type MultiGpuSweepResults,
  rankMultiGpuGroup,
} from "./multi-gpu-sweep-run.ts";

export function completedPoint(p: MultiGpuPoint): p is CompletedMultiGpuPoint {
  return p.status !== "not-run";
}
const groupKey = (c: SweepCoordinate) => JSON.stringify([c.parallel, ...c.layers]);
export function sampledContextBoundaries(
  result: MultiGpuSweepResults,
  inverse?: (
    c: SweepCoordinate,
  ) => { max: { context: number }; next: { context: number } | null } | null,
) {
  if (result.status !== "complete") return [];
  const groups = new Map<string, CompletedMultiGpuPoint[]>();
  for (const point of result.points.filter(completedPoint)) {
    const key = groupKey(point.coordinate);
    const group = groups.get(key) ?? [];
    group.push(point);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const { parallel, layers } = group[0].coordinate;
    const fitting = group.filter((p) => p.status === "ready");
    const sampled = fitting.length ? Math.max(...fitting.map((p) => p.coordinate.context)) : null;
    let verified: number | null = null;
    if (inverse && sampled !== null) {
      const proof = inverse({ context: sampled, parallel, layers });
      if (
        proof &&
        fitting.some((p) => p.coordinate.context === proof.max.context) &&
        (proof.next === null ||
          group.some(
            (p) =>
              p.coordinate.context === proof.next?.context && p.conclusion === "resource-shortfall",
          ))
      )
        verified = proof.max.context;
    }
    return { parallel, layers: [...layers], sampled, verified };
  });
}
export function filterMultiGpuPoints(
  result: MultiGpuSweepResults,
  options: {
    context?: number;
    parallel?: number;
    pass?: boolean;
    allRequests?: "left" | "right";
    scope?: CompletedMultiGpuPoint["scope"];
  },
) {
  return result.points.filter((p) => {
    if (
      p.coordinate.context < (options.context ?? 0) ||
      p.coordinate.parallel < (options.parallel ?? 0)
    )
      return false;
    if (options.pass && p.status !== "ready") return false;
    if (options.scope && (!completedPoint(p) || p.scope !== options.scope)) return false;
    if (options.allRequests) {
      if (!completedPoint(p) || p.workload.status !== "evaluated") return false;
      const side = p.workload[options.allRequests];
      if (!side || side.rejected > 0 || side.completed !== result.plan.workload?.rows.length)
        return false;
    }
    return true;
  });
}
export function rankMultiGpuSweep(result: MultiGpuSweepResults) {
  if (result.status !== "complete") return [];
  const groups = new Map<string, CompletedMultiGpuPoint[]>();
  for (const p of result.points.filter(completedPoint)) {
    const key = JSON.stringify([p.coordinate.context, p.coordinate.parallel, p.scope]);
    const group = groups.get(key) ?? [];
    group.push(p);
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((g) => g.some((p) => p.status === "ready"))
    .map((g) => ({
      context: g[0].coordinate.context,
      parallel: g[0].coordinate.parallel,
      scope: g[0].scope,
      sampleCount: g.length,
      ranks: rankMultiGpuGroup(g),
    }));
}
export function rankMultiGpuWorkload(result: MultiGpuSweepResults, side: "left" | "right") {
  if (result.status !== "complete" || !result.plan.workload) return [];
  const count = result.plan.workload.rows.length;
  const groups = new Map<
    string,
    { coordinate: SweepCoordinate; last: number; blocked: number }[]
  >();
  for (const p of result.points.filter(completedPoint)) {
    if (p.workload.status !== "evaluated") continue;
    const row = p.workload[side];
    if (!row || row.completed !== count || row.rejected !== 0 || row.last === null) continue;
    const key = JSON.stringify([p.coordinate.context, p.coordinate.parallel, p.status === "ready"]);
    const group = groups.get(key) ?? [];
    group.push({ coordinate: p.coordinate, last: row.last, blocked: row.blocked });
    groups.set(key, group);
  }
  return [...groups.entries()].map(([key, g]) => {
    const [context, parallel, fullDeployment] = JSON.parse(key) as [number, number, boolean];
    g.sort(
      (a, b) =>
        a.last - b.last || a.blocked - b.blocked || compareCoordinates(a.coordinate, b.coordinate),
    );
    let rank = 0;
    return {
      context,
      parallel,
      fullDeployment,
      side,
      sampleCount: result.points.filter(
        (p) =>
          p.coordinate.context === context &&
          p.coordinate.parallel === parallel &&
          (p.status === "ready") === fullDeployment,
      ).length,
      eligibleCount: g.length,
      ranks: g.map((r, i) => {
        if (!i || r.last !== g[i - 1].last || r.blocked !== g[i - 1].blocked) rank = i + 1;
        return { ...r, rank };
      }),
    };
  });
}
const delta = (right: number | null | undefined, left: number | null | undefined) =>
  right === null || right === undefined || left === null || left === undefined
    ? null
    : right - left;

export function compareMultiGpuPoints(left: MultiGpuPoint, right: MultiGpuPoint) {
  const common = {
    left: left.coordinate,
    right: right.coordinate,
    input: {
      context: right.coordinate.context - left.coordinate.context,
      parallel: right.coordinate.parallel - left.coordinate.parallel,
      layers: right.coordinate.layers.map((n, i) => delta(n, left.coordinate.layers[i])),
    },
    status: [left.status, right.status] as const,
  };
  if (!completedPoint(left) || !completedPoint(right)) return { ...common, evidence: null };
  const cards = [...new Set([...left.cards, ...right.cards].map((r) => r.deviceId))].map((id) => {
    const l = left.cards.find((r) => r.deviceId === id),
      r = right.cards.find((r) => r.deviceId === id);
    return {
      deviceId: id,
      left: l ?? null,
      right: r ?? null,
      difference: {
        layers: delta(r?.layers, l?.layers),
        weights: delta(r?.weightBytes, l?.weightBytes),
        kv: delta(r?.kvBytes, l?.kvBytes),
        demand: delta(r?.requiredBytes, l?.requiredBytes),
        budget: delta(r?.availableBytes, l?.availableBytes),
        margin: delta(r?.marginBytes, l?.marginBytes),
        actualWeights: delta(r?.committed.weights, l?.committed.weights),
        actualKv: delta(r?.committed.kv, l?.committed.kv),
        actual: delta(r?.committed.total, l?.committed.total),
      },
    };
  });
  const pool = (l: CompletedMultiGpuPoint["ram"], r: CompletedMultiGpuPoint["ram"]) => ({
    left: l,
    right: r,
    difference: {
      capacity: delta(r?.capacity, l?.capacity),
      reserved: delta(r?.reserved, l?.reserved),
      other: delta(r?.other, l?.other),
      budget: delta(r?.budget, l?.budget),
      required: delta(r?.required, l?.required),
      margin: delta(r?.margin, l?.margin),
      committed: delta(r?.committed, l?.committed),
      weightRequired: delta(r?.weights.required, l?.weights.required),
      weightCommitted: delta(r?.weights.committed, l?.weights.committed),
      kvRequired: delta(r?.kv.required, l?.kv.required),
      kvCommitted: delta(r?.kv.committed, l?.kv.committed),
      fileRequired: delta(r?.file.required, l?.file.required),
      fileCommitted: delta(r?.file.committed, l?.file.committed),
    },
  });
  const firstStage = right.events.findIndex((e, i) => e !== left.events[i]);
  return {
    ...common,
    evidence: {
      cards,
      ram: pool(left.ram, right.ram),
      storage: pool(left.storage, right.storage),
      weights: delta(right.weightBytes, left.weightBytes),
      kv: delta(right.kvBytes, left.kvBytes),
      firstStage:
        firstStage < 0
          ? left.events.length !== right.events.length
            ? "terminal"
            : null
          : right.events[firstStage],
      sourceIdentical: coordinateKey(left.coordinate) === coordinateKey(right.coordinate),
    },
  };
}
