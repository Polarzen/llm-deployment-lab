import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { decodeExperiment } from "../src/experiment.ts";
import { applyLayout, previewLayout } from "../src/resource-actions.ts";
import { sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

// Development verification only. Uses trusted local fixtures; never invoked by classroom import.
const directory = "dist/desktop-smoke";
mkdirSync(directory, { recursive: true });
for (const id of ["qwen3-0.6b", "qwen3-4b"]) {
  const project = decodeExperiment(
    readFileSync("examples/phase3-resource-reference.llmlab", "utf8"),
  );
  const ws = project.b?.workspace;
  assert.ok(ws);
  applyLayout(ws, previewLayout(ws, "f16-f16", "GUI"), "GUI");
  const shell = new WorkspaceShell(ws);
  shell.execute("config set gpuLayers 28");
  shell.execute(`model select ${id}`);
  const plan = {
    ...JSON.parse(readFileSync("examples/phase4-b-context.llmplan", "utf8")),
    kvLayout: "f16-f16",
    values: [4096],
    budget: { maxPoints: 1 },
  };
  const results = await bindSweep(project, JSON.stringify(plan), 0).run({
    yieldPoint: async () => {},
  });
  assert.equal(results.baseline.model?.id, id);
  writeFileSync(`${directory}/pinned-${id}.json`, sweepReportJson(results));
}
