import type { ReadableReport } from "./report-review.ts";

type Pool = "gpu" | "ram" | "storage";
const poolFields = ["budgetBytes", "requiredBytes", "differenceBytes"] as const;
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
  const p = report.points.find((point) => point.value === value);
  if (!p || p.status === "not-run")
    return {
      pool,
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
    pool,
    scope: p.scope,
    budgetBytes,
    requiredBytes,
    differenceBytes,
    reason,
  };
}
