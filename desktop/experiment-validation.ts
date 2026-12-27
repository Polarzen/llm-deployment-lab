import {planLimit,readSweepPlan as readLegacySweepPlan,type SweepPlan} from "../src/sweep-plan.ts";
import {readMultiGpuSweepPlan,type MultiGpuSweepPlan} from "../src/multi-gpu-sweep-plan.ts";
import {readStrictJson} from "../src/config-draft.ts";
import { decodeExperiment } from "../src/experiment.ts";
import {reportLimit,readSweepReport as readLegacySweepReport,sweepReportMarkdown as legacyMarkdown} from "../src/sweep-report.ts";
import {readMultiGpuReport,multiGpuReportMarkdown} from "../src/multi-gpu-sweep-report.ts";
import {readReviewReport as readLegacyReviewReport,ReportReviewError} from "../src/report-review.ts";
import {compareReports as compareLegacy,reviewSummaryText as legacySummaryText} from "../src/report-comparison.ts";
import {compareMultiGpuReports,isMultiGpuReport,multiGpuComparisonText,type AnyReviewReport} from "../src/multi-gpu-report-comparison.ts";
export {planLimit,reportLimit,ReportReviewError};
export function validateExperiment(content: string): void {
  decodeExperiment(content);
}
export function readSweepPlan(content:string){const raw=readStrictJson(content,planLimit,8) as {version?:unknown}|null;return raw?.version===5?readMultiGpuSweepPlan(content):readLegacySweepPlan(content)}
export function sweepPlanText(plan:SweepPlan|MultiGpuSweepPlan){return JSON.stringify(plan,null,2)+"\n"}
function isV5(content:string){try{return (JSON.parse(content) as {version?:unknown}|null)?.version===5}catch{return false}}
export function readSweepReport(content:string){return isV5(content)?readMultiGpuReport(content):readLegacySweepReport(content)}
export function sweepReportMarkdown(report:ReturnType<typeof readSweepReport>){return "contextBounds" in report?multiGpuReportMarkdown(report):legacyMarkdown(report)}
export function readReviewReport(content:string):AnyReviewReport{
  try{if(isV5(content))return readMultiGpuReport(content)}
  catch(error){throw new ReportReviewError("contradiction","document",error instanceof Error?error.message:"报告无效")}
  return readLegacyReviewReport(content);
}
export function compareReports(left:AnyReviewReport,right:AnyReviewReport){return isMultiGpuReport(left)||isMultiGpuReport(right)?compareMultiGpuReports(left,right):compareLegacy(left,right)}
export function reviewSummaryText(summary:ReturnType<typeof compareReports>,format:"json"|"md"){return "conditions" in summary?legacySummaryText(summary,format):multiGpuComparisonText(summary,format)}
