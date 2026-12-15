import { readFile, writeFile } from "node:fs/promises";
import { decodeExperiment } from "../src/experiment.ts";
import { sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";

const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
const project = await read("phase3-resource-reference.llmlab");
const template = JSON.parse(await read("phase4-b-context.llmplan"));

for (const [name, values, pressure, capacity, cutoff] of [
  ["pressure-left", [8471, 8472, 8473], 12288, 0, 0],
  ["pressure-right", [8471, 8472, 8473], 12289, 0, 0],
  ["sparse-left", [8192, 8472], 0, 0, 0],
  ["model-limit", [8192, 32768], 0, 16 * 2 ** 30, 0],
  ["partial", [8471, 8472, 8473], 12288, 0, 2],
  ["before-extra-source", [8471, 8472, 8473], 12288, 0, 3],
] as const) {
  const p = decodeExperiment(project);
  const ws = p.b?.workspace;
  if (!ws) throw new Error("Missing reference B");
  if (
    pressure &&
    !ws.dispatch({
      type: "PUT_FAULT",
      source: "INTERNAL",
      id: "fixture-pressure",
      fault: {
        id: "teaching-pressure",
        duration: "run",
        kind: "vram-pressure",
        target: "gpu",
        enabled: true,
        bytes: pressure,
      },
    }).ok
  )
    throw new Error("Fixture pressure rejected");
  if (
    capacity &&
    !ws.dispatch({
      type: "UPDATE_DEVICE",
      source: "INTERNAL",
      id: "fixture-capacity",
      target: "gpu",
      patch: { capacityBytes: capacity },
    }).ok
  )
    throw new Error("Fixture capacity rejected");

  const abort = new AbortController();
  const result = await bindSweep(
    p,
    JSON.stringify({ ...template, values, budget: { maxPoints: values.length } }),
    0,
  ).run({
    signal: abort.signal,
    progress: ({ completed }) => {
      if (cutoff && completed === cutoff) abort.abort();
    },
  });
  if (result.status !== (cutoff ? "cancelled" : "complete"))
    throw new Error("Unexpected fixture status");
  await writeFile(new URL(`report-review/${name}.json`, import.meta.url), sweepReportJson(result), {
    flag: "wx",
  });
}
