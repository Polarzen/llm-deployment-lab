import { readFile } from "node:fs/promises";
import { compareReports, reviewSummaryText } from "../src/report-comparison.ts";
import { readReviewReport } from "../src/report-review.ts";

const read = async (name: string) =>
  readReviewReport(await readFile(new URL(`report-review/${name}.json`, import.meta.url), "utf8"));
console.log(
  reviewSummaryText(
    compareReports(await read("pressure-left"), await read("pressure-right")),
    "md",
  ),
);
