import { readSweepReport, reportLimit } from "./sweep-report.ts";
import type { SweepPoint } from "./sweep-run.ts";

export type ReadableReport = ReturnType<typeof readSweepReport>;
type ReviewErrorKind = "structure" | "contradiction" | "unsupported";

export class ReportReviewError extends Error {
  readonly kind: ReviewErrorKind;
  readonly field: string;
  constructor(kind: ReviewErrorKind, field: string, message: string) {
    super(message);
    this.kind = kind;
    this.field = field;
  }
}

const fail = (field: string, message: string, kind: ReviewErrorKind = "contradiction"): never => {
  throw new ReportReviewError(kind, field, message);
};
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, member]) => [key, canonical(member)]),
    );
  return value;
}
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const pools = ["gpu", "ram", "storage"] as const;
const conclusions = [
  "modeled-pools-pass",
  "memory-only-pass",
  "resource-shortfall",
  "missing-evidence",
  "device-unavailable",
  "engine-conflict",
  "precondition-failed",
] as const;
const bytesFields = ["weightsBytes", "kBytes", "vBytes", "kvBytes", "fileBytes"] as const;
const poolFields = [
  "capacityBytes",
  "reservedBytes",
  "otherBytes",
  "effectivePressureBytes",
  "budgetBytes",
  "requiredBytes",
  "committedBytes",
  "differenceBytes",
] as const;
const known = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

function numberField(value: unknown, field: string, nullable = true, signed = false) {
  if (nullable && value === null) return;
  if (!known(value) || (!signed && value < 0))
    fail(field, "Expected safe integer bytes", "structure");
}

function verifyPoint(p: SweepPoint, label: string) {
  if (!conclusions.includes(p.conclusion))
    fail(`${label}.conclusion`, "Unsupported conclusion", "unsupported");
  if (!["modeled-pools", "memory-only", "not-checked"].includes(p.scope))
    fail(`${label}.scope`, "Unsupported evidence scope", "unsupported");
  if (
    !Array.isArray(p.diagnosis) ||
    p.diagnosis.length > 32 ||
    p.diagnosis.some((s) => typeof s !== "string" || s.length > 256)
  )
    fail(`${label}.diagnosis`, "Invalid diagnosis", "structure");
  for (const key of bytesFields) numberField(p[key], `${label}.${key}`);
  if (
    known(p.kBytes) &&
    known(p.vBytes) &&
    known(p.kvBytes) &&
    BigInt(p.kBytes) + BigInt(p.vBytes) !== BigInt(p.kvBytes)
  )
    fail(`${label}.kvBytes`, "K + V does not equal KV");
  const ready = p.conclusion === "modeled-pools-pass" || p.conclusion === "memory-only-pass";
  if (
    ready !== (p.status === "ready") ||
    (p.conclusion === "precondition-failed") !== (p.status === "rejected")
  )
    fail(`${label}.status`, "Terminal state does not match conclusion");
  let shortfall = false;
  for (const k of pools) {
    const q = p.resources[k];
    const field = `${label}.resources.${k}`;
    for (const attr of poolFields)
      numberField(
        q[attr],
        `${field}.${attr}`,
        attr !== "committedBytes",
        attr === "differenceBytes",
      );
    if (q.unknown !== null && (typeof q.unknown !== "string" || q.unknown.length > 256))
      fail(`${field}.unknown`, "Invalid missing-evidence reason", "structure");
    if (known(q.budgetBytes) && known(q.requiredBytes)) {
      if (
        !known(q.differenceBytes) ||
        BigInt(q.budgetBytes) - BigInt(q.requiredBytes) !== BigInt(q.differenceBytes)
      )
        fail(`${field}.differenceBytes`, "Budget minus requirement does not match");
      if (q.differenceBytes !== null && q.differenceBytes < 0) shortfall = true;
    } else if (q.differenceBytes !== null)
      fail(`${field}.differenceBytes`, "Difference lacks known operands");
    if (
      known(q.capacityBytes) &&
      known(q.reservedBytes) &&
      known(q.otherBytes) &&
      known(q.effectivePressureBytes) &&
      known(q.budgetBytes) &&
      BigInt(q.capacityBytes) -
        BigInt(q.reservedBytes) -
        BigInt(q.otherBytes) -
        BigInt(q.effectivePressureBytes) !==
        BigInt(q.budgetBytes)
    )
      fail(
        `${field}.budgetBytes`,
        "Capacity minus reservations, occupancy and pressure does not match",
      );
    if (q.committedBytes !== (ready ? (q.requiredBytes ?? 0) : 0))
      fail(`${field}.committedBytes`, "Commit does not match terminal allocation");
  }
  if ((ready && shortfall) || (p.conclusion === "resource-shortfall" && !shortfall))
    fail(`${label}.conclusion`, "Conclusion disagrees with checked pool deficits");
  if (
    (p.conclusion === "memory-only-pass" && p.scope !== "memory-only") ||
    (p.conclusion === "modeled-pools-pass" && p.scope !== "modeled-pools")
  )
    fail(`${label}.scope`, "Passing scope disagrees with conclusion");
  const { gpu, ram } = p.resources;
  if (
    p.conclusion !== "device-unavailable" &&
    known(gpu.requiredBytes) &&
    known(ram.requiredBytes) &&
    known(p.weightsBytes) &&
    known(p.kvBytes) &&
    BigInt(gpu.requiredBytes) + BigInt(ram.requiredBytes) !==
      BigInt(p.weightsBytes) + BigInt(p.kvBytes)
  )
    fail(`${label}.resources`, "Memory demand does not conserve weights and KV");
}

export function readReviewReport(text: string): ReadableReport {
  if (new TextEncoder().encode(text).length > reportLimit)
    fail("document", "Report exceeds 1 MiB", "structure");
  // Strings are consumed as whole tokens so their text can never be mistaken for a scalar.
  for (const match of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    const token = match[0];
    if (
      token[0] !== '"' &&
      (!/^-?(?:0|[1-9]\d*)$/.test(token) || !Number.isSafeInteger(Number(token)))
    )
      fail("document", "Numbers must be written as safe integers", "structure");
  }
  let report: ReadableReport;
  try {
    report = readSweepReport(text);
  } catch {
    return fail(
      "document",
      "Expected a complete-format Simulation v1 report with valid structure and point counts",
      "structure",
    );
  }
  const { baseline, plan } = report;
  if (report.reason !== null && (typeof report.reason !== "string" || report.reason.length > 256))
    fail("reason", "Invalid batch reason", "structure");
  if ((report.reason === null) !== (report.status === "complete"))
    fail("reason", "Batch status and reason disagree");
  if (plan.resourceRule !== baseline.resourceRule || plan.kvLayout !== baseline.kvLayout)
    fail("baseline.resourceRule", "Plan and baseline rules disagree");
  const source = baseline.settings[plan.axis];
  numberField(source, `baseline.settings.${plan.axis}`, false);
  const included = report.points.find((p) => p.value === source);
  if (report.extraBaseline !== !included)
    fail("extraBaseline", "Independent baseline marker is incorrect");
  if (report.baselinePoint) {
    verifyPoint(report.baselinePoint, "baselinePoint");
    if (
      report.baselinePoint.value !== source ||
      (report.extraBaseline && report.baselinePoint.inputIndex !== null)
    )
      fail("baselinePoint", "Source value or independent index is incorrect");
  }
  if (included) {
    if (included.status === "not-run") {
      if (report.baselinePoint !== null)
        fail("baselinePoint", "An unexecuted source point cannot have evidence");
    } else {
      const { comparedWithSource: _d, ...row } = included;
      if (!equal(row, report.baselinePoint))
        fail("baselinePoint", "Source row disagrees with the included point");
    }
  } else if (report.status === "complete" && !report.baselinePoint) {
    fail("baselinePoint", "A complete report requires its independent baseline");
  }
  for (const row of report.points) {
    if (row.status !== "not-run") verifyPoint(row, `points[${row.value}]`);
  }
  const ready = report.points.filter((p) => p.status === "ready");
  const max = report.status === "complete" && ready.length ? ready.at(-1)?.value : null;
  if (report.sampledMaximum !== max) fail("sampledMaximum", "Does not match sampled ready points");
  if (report.provenContextMaximum !== null) {
    numberField(report.provenContextMaximum, "provenContextMaximum", false);
    const n = report.provenContextMaximum;
    if (
      report.status !== "complete" ||
      plan.axis !== "context" ||
      max !== n ||
      !(
        baseline.model?.geometry.maxContext === n ||
        report.points.some(
          (p) =>
            p.value === n + 1 && p.status === "failed" && p.conclusion === "resource-shortfall",
        )
      )
    )
      fail(
        "provenContextMaximum",
        "Missing matching passing point and adjacent resource or model bound",
      );
  }
  return report;
}
