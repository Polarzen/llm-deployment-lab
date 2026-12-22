import { compareMultiGpuPoints, completedPoint } from "./multi-gpu-sweep-analysis.ts";
import { compareCoordinates, coordinateKey } from "./multi-gpu-sweep-plan.ts";
import type { MultiGpuReport } from "./multi-gpu-sweep-report.ts";
import type { MultiGpuPoint } from "./multi-gpu-sweep-run.ts";
import type { ReadableReport } from "./report-review.ts";

export type AnyReviewReport = ReadableReport | MultiGpuReport;
export function isMultiGpuReport(r: AnyReviewReport): r is MultiGpuReport {
  return r.version === 5;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const describe = (r: AnyReviewReport) =>
  isMultiGpuReport(r)
    ? {
        version: r.version,
        config: {
          engine: r.source.engine,
          precision: r.source.precision,
          model: r.source.model,
          deviceIds: r.plan.deviceIds,
          gpuLayers: r.plan.gpuLayers,
          resourceRule: r.plan.resourceRule,
          kvLayout: r.plan.kvLayout,
          sharedPrefix: r.plan.sharedPrefixTokens,
          resourceProfile: r.source.resourceProfile,
        },
        source: r.source,
        workload: r.plan.workload,
        stats: r.stats,
        status: r.status,
      }
    : {
        version: r.version,
        axis: r.plan.axis,
        resourceRule: r.plan.resourceRule,
        kvLayout: r.plan.kvLayout,
        status: r.status,
        points: r.pointCount,
        completed: r.completedPoints,
      };
const abs = (p: MultiGpuPoint | undefined) => {
  if (!p) return null;
  if (!completedPoint(p)) return { status: p.status };
  return {
    status: p.status,
    scope: p.scope,
    conclusion: p.conclusion,
    cards: p.cards.map((c) => ({
      deviceId: c.deviceId,
      layers: c.layers,
      weights: c.weightBytes,
      kv: c.kvBytes,
      capacity: c.capacityBytes,
      reserved: c.reservedBytes,
      other: c.otherBytes,
      pressure: c.pressureBytes,
      budget: c.availableBytes,
      demand: c.requiredBytes,
      margin: c.marginBytes,
      committed: c.committed.total,
    })),
    ram: p.ram,
    storage: p.storage,
    workload:
      p.workload.status === "evaluated"
        ? {
            status: p.workload.status,
            left: p.workload.left
              ? {
                  last: p.workload.left.last,
                  completed: p.workload.left.completed,
                  rejected: p.workload.left.rejected,
                  blocked: p.workload.left.blocked,
                }
              : null,
            right: {
              last: p.workload.right.last,
              completed: p.workload.right.completed,
              rejected: p.workload.right.rejected,
              blocked: p.workload.right.blocked,
            },
          }
        : { status: p.workload.status },
  };
};
export function compareMultiGpuReports(left: AnyReviewReport, right: AnyReviewReport) {
  const fixed = { left: describe(left), right: describe(right) };
  const base = {
    kind: "llmlab-report-comparison" as const,
    version: 3 as const,
    mode: "Simulation" as const,
    difference: "right-minus-left" as const,
    fixed,
    notice: "别名仅表示各报告中的角色，不证明是同一物理设备。",
  };
  if (!isMultiGpuReport(left) || !isMultiGpuReport(right))
    return {
      ...base,
      alignment: "incompatible-format" as const,
      incompatible: ["single-axis / grid"],
      workloadComparable: false,
      changed: [],
      common: 0,
      bothExecuted: 0,
      rows: [],
    };
  const incompatible: string[] = [];
  if (left.plan.deviceIds.length !== right.plan.deviceIds.length)
    incompatible.push("card-role-count");
  if (
    left.plan.resourceRule !== right.plan.resourceRule ||
    left.plan.kvLayout !== right.plan.kvLayout ||
    !same(left.plan.architectureRules, right.plan.architectureRules) ||
    left.plan.placementRule !== right.plan.placementRule
  )
    incompatible.push("resource/architecture rules");
  if (!same(left.source.model, right.source.model)) incompatible.push("model geometry");
  const comparable = incompatible.length === 0;
  const workloadComparable =
    comparable &&
    left.plan.workload !== null &&
    same(left.plan.workload, right.plan.workload) &&
    same(left.plan.workloadRules, right.plan.workloadRules);
  const changed = Object.keys(left.source).filter(
    (key) =>
      !same(
        left.source[key as keyof typeof left.source],
        right.source[key as keyof typeof right.source],
      ),
  );
  if (left.plan.sharedPrefixTokens !== right.plan.sharedPrefixTokens) changed.push("formal prefix");
  if (
    !same(left.plan.workload, right.plan.workload) ||
    !same(left.plan.workloadRules, right.plan.workloadRules)
  )
    changed.push("workload");
  const coordinates = new Map(
    [...left.points, ...right.points].map((p) => [coordinateKey(p.coordinate), p.coordinate]),
  );
  const lMap = new Map(left.points.map((p) => [coordinateKey(p.coordinate), p]));
  const rMap = new Map(right.points.map((p) => [coordinateKey(p.coordinate), p]));
  const countDelta = (a: number | null | undefined, b: number | null | undefined) =>
    a == null || b == null ? null : b - a;
  const rows = [...coordinates.values()].sort(compareCoordinates).map((coordinate) => {
    const key = coordinateKey(coordinate),
      l = lMap.get(key),
      r = rMap.get(key);
    const state = !l
      ? "right-only"
      : !r
        ? "left-only"
        : l.status === "not-run" && r.status === "not-run"
          ? "both-not-run"
          : l.status === "not-run"
            ? "left-not-run"
            : r.status === "not-run"
              ? "right-not-run"
              : "both-executed";
    const evidence = comparable && l && r ? compareMultiGpuPoints(l, r).evidence : null;
    const difference = evidence
      ? {
          cards: evidence.cards.map((c) => ({ deviceId: c.deviceId, ...c.difference })),
          ram: evidence.ram.difference,
          storage: evidence.storage.difference,
          weights: evidence.weights,
          kv: evidence.kv,
          firstStage: evidence.firstStage,
        }
      : null;
    const work =
      workloadComparable &&
      l &&
      r &&
      completedPoint(l) &&
      completedPoint(r) &&
      l.workload.status === "evaluated" &&
      r.workload.status === "evaluated"
        ? {
            left: {
              last: countDelta(l.workload.left?.last, r.workload.left?.last),
              completed: countDelta(l.workload.left?.completed, r.workload.left?.completed),
              rejected: countDelta(l.workload.left?.rejected, r.workload.left?.rejected),
              blocked: countDelta(l.workload.left?.blocked, r.workload.left?.blocked),
            },
            right: {
              last: countDelta(l.workload.right.last, r.workload.right.last),
              completed: countDelta(l.workload.right.completed, r.workload.right.completed),
              rejected: countDelta(l.workload.right.rejected, r.workload.right.rejected),
              blocked: countDelta(l.workload.right.blocked, r.workload.right.blocked),
            },
          }
        : null;
    return { coordinate, state, left: abs(l), right: abs(r), difference, workloadDifference: work };
  });
  const common = rows.filter((r) => r.left && r.right).length,
    bothExecuted = rows.filter((r) => r.state === "both-executed").length;
  return {
    ...base,
    alignment: comparable ? ("coordinate-union" as const) : ("incompatible-conditions" as const),
    incompatible,
    workloadComparable,
    changed,
    common,
    bothExecuted,
    rows,
  };
}
export type MultiGpuComparison = ReturnType<typeof compareMultiGpuReports>;
export function multiGpuComparisonText(summary: MultiGpuComparison, format: "json" | "md") {
  let text = JSON.stringify(summary) + "\n";
  if (format === "md") {
    const lines = [
      "# 多卡比较摘要 v3",
      "",
      "Simulation · 右减左 · " + summary.alignment,
      "共同坐标 " + summary.common + "，均已执行 " + summary.bothExecuted,
      "固定条件变化：" + summary.changed.join("、"),
      "不可比：" + summary.incompatible.join("、"),
      "",
      "| C | P | 分片 | 覆盖 | 左 | 右 | 逐卡需求差 |",
      "|---:|---:|---|---|---|---|---|",
    ];
    for (const row of summary.rows)
      lines.push(
        "| " +
          row.coordinate.context +
          " | " +
          row.coordinate.parallel +
          " | " +
          row.coordinate.layers.join(" / ") +
          " | " +
          row.state +
          " | " +
          (row.left?.status ?? "未采样") +
          " | " +
          (row.right?.status ?? "未采样") +
          " | " +
          (row.difference?.cards
            .map((c) => c.deviceId + ": " + (c.demand ?? "Unknown"))
            .join("; ") ?? "不可比") +
          " |",
      );
    text = lines.join("\n") + "\n\n完整证据：\n\n~~~json\n" + JSON.stringify(summary) + "\n~~~\n";
  }
  if (new TextEncoder().encode(text).length > 1024 * 1024)
    throw new Error("摘要超过 1 MiB；请选择更小批次");
  return text;
}
