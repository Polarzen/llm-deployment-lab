import type { ReadableReport } from "./report-review.ts";

type ReportRow = ReadableReport["points"][number];
type Done = Exclude<ReportRow, { status: "not-run" }>;
const pools = ["gpu", "ram", "storage"] as const;
const fields = [
  "capacityBytes",
  "reservedBytes",
  "otherBytes",
  "effectivePressureBytes",
  "budgetBytes",
  "requiredBytes",
  "committedBytes",
  "differenceBytes",
] as const;
const rootFields = ["weightsBytes", "kBytes", "vBytes", "kvBytes", "fileBytes"] as const;
const done = (p: ReportRow | undefined): p is Done => !!p && p.status !== "not-run";
function delta(left: number | null, right: number | null) {
  if (left === null || right === null)
    return { left, right, difference: null, reason: "unknown" as const };
  const d = right - left;
  return {
    left,
    right,
    difference: Number.isSafeInteger(d) ? d : null,
    reason: Number.isSafeInteger(d) ? null : ("unsafe-difference" as const),
  };
}

function bound(r: ReadableReport) {
  const maximum = r.provenContextMaximum;
  return {
    sampled: r.sampledMaximum,
    claimed: maximum,
    modelMaximum: r.baseline.model?.geometry.maxContext ?? null,
    evidence:
      maximum === null
        ? "not-proven"
        : maximum === r.baseline.model?.geometry.maxContext
          ? "model-bound"
          : "adjacent-resource-shortfall",
  };
}

function overview(r: ReadableReport) {
  const { plan, baseline } = r;
  return {
    version: r.version,
    axis: plan.axis,
    rule: plan.resourceRule,
    layout: plan.kvLayout,
    projectSchema: plan.projectSchema,
    scene: plan.scene,
    status: r.status,
    completed: r.completedPoints,
    count: r.pointCount,
    values: r.points.map((p) => p.value),
    budget: plan.budget.maxPoints,
    source: baseline.settings[plan.axis],
    extraBaseline: r.extraBaseline,
    bound: bound(r),
  };
}

function shapeRow(value: number, l: ReportRow | undefined, r: ReportRow | undefined) {
  const state = !l
    ? "right-only"
    : !r
      ? "left-only"
      : !done(l) && !done(r)
        ? "both-not-run"
        : !done(l)
          ? "left-not-run"
          : !done(r)
            ? "right-not-run"
            : "both-executed";
  const pair = done(l) && done(r) ? ([l, r] as const) : null;
  const measured = pair
    ? rootFields.map((name) => ({ name, ...delta(pair[0][name], pair[1][name]) }))
    : [];
  const resources = pair
    ? pools.map((name) => {
        const left = pair[0].resources[name],
          right = pair[1].resources[name];
        const budget = delta(left.budgetBytes, right.budgetBytes);
        const required = delta(left.requiredBytes, right.requiredBytes);
        const margin = delta(left.differenceBytes, right.differenceBytes);
        const cause =
          budget.difference === null || required.difference === null
            ? "insufficient-evidence"
            : budget.difference === 0
              ? required.difference === 0
                ? "unchanged"
                : "demand-only"
              : required.difference === 0
                ? "budget-only"
                : "budget-and-demand";
        return {
          name,
          cause,
          fields: fields.map((field) => ({ field, ...delta(left[field], right[field]) })),
          deltaConserved:
            budget.difference === null || required.difference === null || margin.difference === null
              ? null
              : BigInt(margin.difference) ===
                BigInt(budget.difference) - BigInt(required.difference),
        };
      })
    : [];
  const stageDifference = pair
    ? pair[0].events.findIndex(
        (e, i) =>
          e.stage !== pair[1].events[i]?.stage || e.category !== pair[1].events[i]?.category,
      )
    : -1;
  const firstEventDifference = !pair
    ? null
    : stageDifference >= 0
      ? stageDifference
      : pair[0].events.length === pair[1].events.length
        ? null
        : Math.min(pair[0].events.length, pair[1].events.length);
  const numericChange =
    measured.some((x) => x.difference !== null && x.difference !== 0) ||
    resources.some((x) => x.fields.some((f) => f.difference !== null && f.difference !== 0));
  return {
    value,
    state,
    left: l
      ? { index: l.inputIndex, status: l.status, conclusion: done(l) ? l.conclusion : null }
      : null,
    right: r
      ? { index: r.inputIndex, status: r.status, conclusion: done(r) ? r.conclusion : null }
      : null,
    measured,
    resources,
    numericChange,
    firstEventDifference,
    conclusionChange: pair ? pair[0].conclusion !== pair[1].conclusion : false,
  };
}

export function compareReports(left: ReadableReport, right: ReadableReport) {
  const l = overview(left),
    r = overview(right);
  const lmap = new Map(left.points.map((p) => [p.value, p]));
  const rmap = new Map(right.points.map((p) => [p.value, p]));
  const values = [...new Set([...l.values, ...r.values])].sort((x, y) => x - y);
  const rows =
    l.axis === r.axis
      ? values.map((value) => shapeRow(value, lmap.get(value), rmap.get(value)))
      : [];
  const common = rows.filter((row) => lmap.has(row.value) && rmap.has(row.value));
  const completed = common.filter((row) => row.state === "both-executed");
  return {
    kind: "llmlab-report-comparison",
    version: 1,
    mode: "Simulation",
    direction: "right-minus-left",
    left: l,
    right: r,
    alignment:
      l.axis !== r.axis ? "axis-mismatch" : common.length ? "same-axis" : "no-common-values",
    commonValues: common.length,
    comparedValues: completed.length,
    rows,
    firstNumericDifference: completed.find((x) => x.numericChange)?.value ?? null,
    firstConclusionChange: completed.find((x) => x.conclusionChange)?.value ?? null,
    firstEventDifference: completed.find((x) => x.firstEventDifference !== null)?.value ?? null,
    limits: [
      "Arithmetic comparison of claimed Simulation evidence only.",
      "Does not prove origin, hardware performance, or actual engine compatibility.",
    ],
  };
}
