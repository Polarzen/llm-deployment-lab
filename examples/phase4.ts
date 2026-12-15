import { readFile } from "node:fs/promises";
import { decodeExperiment } from "../src/experiment.ts";
import { bindSweep } from "../src/sweep-run.ts";

const read = (name: string) => readFile(new URL(name, import.meta.url), "utf8");
const project = decodeExperiment(await read("phase3-resource-reference.llmlab"));
for (const entry of [
  "phase4-a-context",
  "phase4-b-context",
  "phase4-b-parallel",
  "phase4-a-offload",
]) {
  const batch = bindSweep(project, await read(`${entry}.llmplan`), 0);
  const result = await batch.run();
  if (result.status !== "complete") throw new Error(result.reason ?? "Batch failed");
  console.log(`Simulation | ${entry} | ${result.plan.axis}`);
  console.log(
    result.points.map((p) =>
      p.status === "not-run"
        ? p
        : {
            value: p.value,
            conclusion: p.conclusion,
            gpuBytes: p.resources.gpu.requiredBytes,
            gpuDifference: p.resources.gpu.differenceBytes,
            ramBytes: p.resources.ram.requiredBytes,
          },
    ),
  );
}
