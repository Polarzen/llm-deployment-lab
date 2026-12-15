import { compareReports } from "./report-comparison.ts";
import type { ReadableReport } from "./report-review.ts";

export const lessonRequirements = {
  "gpu-margin": ["common-executed", "gpu-budget", "gpu-demand", "gpu-margin"],
  "sparse-proof": ["sampled-maximum", "missing-neighbor", "adjacent-resource-shortfall"],
  "bound-kind": ["model-bound", "adjacent-resource-shortfall", "single-side-margin"],
  "partial-coverage": ["batch-completeness", "point-coverage", "not-run"],
} as const;

export type LessonId = keyof typeof lessonRequirements;
export type Side = "left" | "right";
export const sides = ["left", "right"] as const;
export const other = (side: Side): Side => (side === "left" ? "right" : "left");
type Pool = "gpu" | "ram" | "storage";
const poolFields = ["budgetBytes", "requiredBytes", "differenceBytes"] as const;
const point = (report: ReadableReport, value: number) =>
  report.points.find((p) => p.value === value);

export const reasonLabels = {
  "not-sampled": "未采样",
  "not-run": "未运行",
  "not-mounted": "未挂载存储",
  "file-size-unknown": "文件大小未知",
  "not-checked": "未进入检查",
  "not-applicable": "不适用",
  unknown: "Unknown",
} as const;
export function poolEvidence(report: ReadableReport, value: number, pool: Pool) {
  const p = point(report, value);
  if (!p || p.status === "not-run")
    return {
      value,
      pool,
      status: p?.status ?? "not-sampled",
      scope: null,
      budgetBytes: null,
      requiredBytes: null,
      differenceBytes: null,
      reason: p ? "not-run" : "not-sampled",
    } as const;
  const { budgetBytes, requiredBytes, differenceBytes } = p.resources[pool];
  let reason: keyof typeof reasonLabels | null = null;
  if (poolFields.some((key) => p.resources[pool][key] === null)) {
    if (p.status === "rejected") reason = "not-applicable";
    else if (pool === "storage") {
      const hosts = report.baseline.devices.filter((d) => d.kind === "host" && d.enabled);
      const devices = report.baseline.devices.filter((d) => d.kind === "storage" && d.enabled);
      const attached =
        hosts.length === 1 &&
        devices.some((d) =>
          report.baseline.topology.some(
            (e) => e.kind === "CONTAINS" && e.from === hosts[0].alias && e.to === d.alias,
          ),
        );
      reason =
        hosts.length !== 1
          ? "unknown"
          : !attached
            ? "not-mounted"
            : p.scope === "not-checked"
              ? "not-checked"
              : p.fileBytes === null
                ? "file-size-unknown"
                : "unknown";
    } else if (p.scope === "not-checked") reason = "not-checked";
    else reason = "unknown";
  }
  return {
    value,
    pool,
    status: p.status,
    scope: p.scope,
    budgetBytes,
    requiredBytes,
    differenceBytes,
    reason,
  };
}

type Selection = { side: Side | "both"; value: number };
type Expected =
  | { delta: number; budgetDelta: number; demandDelta: number }
  | { side: Side; value: number }
  | { side: Side; value: number; margin: number }
  | { side: Side; commonExecuted: number; canProve: false };

const exactDelta = (right: number, left: number) => {
  const n = Number(BigInt(right) - BigInt(left));
  return Number.isSafeInteger(n) ? n : null;
};
const bad = (reason: string) => ({ ok: false as const, reason });

export function assessLesson(
  lesson: LessonId,
  focus: number | null,
  left: ReadableReport,
  right: ReadableReport,
) {
  if (lesson === "bound-kind" ? focus !== null : !Number.isSafeInteger(focus) || (focus ?? 0) < 1)
    return bad("焦点不符合题型要求。");
  if (left.plan.axis !== "context" || right.plan.axis !== "context")
    return bad("课堂 v1 只支持两份 context 报告。");
  const reports = { left, right };
  const c = compareReports(left, right);
  const complete = left.status === "complete" && right.status === "complete";
  const evidence = (value: number) => ({
    left: poolEvidence(left, value, "gpu"),
    right: poolEvidence(right, value, "gpu"),
  });
  const result = (selection: Selection, expected: Expected, values: number[]) => ({
    ok: true as const,
    selection,
    expected,
    evidence: values.map(evidence),
    commonPlanned: c.commonValues,
    commonExecuted: c.comparedValues,
  });
  if (lesson !== "partial-coverage" && !complete)
    return bad("此题要求两份完整批次；取消或中断不能替代稀疏采样。");
  if (lesson === "gpu-margin" && focus !== null) {
    const { left: l, right: r } = evidence(focus);
    if (c.rows.find((row) => row.value === focus)?.state !== "both-executed")
      return bad("焦点不是共同执行点。");
    if (
      l.budgetBytes === null ||
      r.budgetBytes === null ||
      l.requiredBytes === null ||
      r.requiredBytes === null ||
      l.differenceBytes === null ||
      r.differenceBytes === null ||
      l.scope === "not-checked" ||
      r.scope === "not-checked"
    )
      return bad("焦点缺少已检查的 GPU 预算、需求或余量。");
    const delta = exactDelta(r.differenceBytes, l.differenceBytes);
    const budgetDelta = exactDelta(r.budgetBytes, l.budgetBytes);
    const demandDelta = exactDelta(r.requiredBytes, l.requiredBytes);
    if (
      delta === null ||
      budgetDelta === null ||
      demandDelta === null ||
      BigInt(delta) !== BigInt(budgetDelta) - BigInt(demandDelta)
    )
      return bad("差额超出安全整数或不符合预算减需求。");
    return result({ side: "both", value: focus }, { delta, budgetDelta, demandDelta }, [focus]);
  }
  if (lesson === "sparse-proof" && focus !== null) {
    if (
      c.conditions.changed.length ||
      c.conditions.uniqueAttributionNotGuaranteed ||
      !left.baseline.model ||
      !right.baseline.model ||
      left.baseline.model.id !== right.baseline.model.id
    )
      return bad("固定条件无法确认一致。");
    if (
      left.sampledMaximum !== focus ||
      right.sampledMaximum !== focus ||
      point(left, focus)?.status !== "ready" ||
      point(right, focus)?.status !== "ready" ||
      left.baseline.model.geometry.maxContext <= focus ||
      right.baseline.model.geometry.maxContext <= focus
    )
      return bad("两侧必须同在焦点通过，且焦点低于模型上限。");
    const next = focus + 1;
    const matches = sides.filter(
      (s) =>
        !point(reports[s], next) &&
        c[s].bound.claimed === null &&
        c[other(s)].bound.claimed === focus &&
        c[other(s)].bound.evidence === "adjacent-resource-shortfall" &&
        poolEvidence(reports[other(s)], next, "gpu").differenceBytes !== null,
    );
    if (matches.length !== 1) return bad("没有唯一一侧缺少相邻资源失败的采样证据。");
    return result({ side: other(matches[0]), value: next }, { side: matches[0], value: next }, [
      focus,
      next,
    ]);
  }
  if (lesson === "bound-kind") {
    const models = sides.filter((s) => c[s].bound.evidence === "model-bound");
    if (models.length !== 1) return bad("模型上限侧不是唯一；不能单选。");
    const side = models[0],
      opposite = other(side),
      value = c[side].bound.claimed;
    const resource = c[opposite].bound.claimed;
    if (
      value === null ||
      resource === null ||
      c[opposite].bound.evidence !== "adjacent-resource-shortfall"
    )
      return bad("对侧没有证明相邻资源边界。");
    const margin = poolEvidence(reports[side], value, "gpu").differenceBytes;
    if (margin === null) return bad("模型上限取值没有可读 GPU 余量。");
    return result({ side, value }, { side, value, margin }, [
      ...new Set([value, resource, resource + 1]),
    ]);
  }
  if (lesson === "partial-coverage" && focus !== null) {
    const matches = sides.filter(
      (s) =>
        reports[s].incomplete &&
        reports[s].completedPoints > 0 &&
        reports[other(s)].status === "complete" &&
        point(reports[s], focus)?.status === "not-run" &&
        c.rows.some((r) => r.value === focus && r.state === `${s}-not-run`),
    );
    if (matches.length !== 1 || !c.comparedValues)
      return bad("需要一侧部分执行、焦点待运行、对侧完整和至少一个共同执行点。");
    return result(
      { side: matches[0], value: focus },
      { side: matches[0], commonExecuted: c.comparedValues, canProve: false },
      [focus],
    );
  }
  return bad("题型或焦点不适用。");
}
