import assert from "node:assert/strict";
import { test } from "node:test";
import { architectureRules } from "../src/architecture-evidence.ts";
import type { Experiment } from "../src/experiment.ts";
import { inferenceRules } from "../src/inference-frameworks.ts";
import { workspaceModels } from "../src/model-registry.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { compareReports, reviewSummaryText } from "../src/report-comparison.ts";
import { readReviewReport } from "../src/report-review.ts";
import { sourceProjectSchema } from "../src/sweep-plan.ts";
import { sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const action = { source: "GUI", id: "phase18-regression" } as const;
const mla = workspaceModels.find((m) => m.architecture === "mla")!;
function setup(engine: "vllm" | "sglang", model = "gqa") {
  const ws = createReferenceWorkspace();
  const project: Experiment = {
    projectId: "phase18-regression",
    name: "Phase 18 regression",
    createdAt: "2000-01-01T00:00:00.000Z",
    active: "A",
    a: { workspace: ws, positions: new Map() },
  };
  const shell = new WorkspaceShell(ws);
  assert(
    ws.dispatch({ ...action, type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: engine }).ok,
  );
  shell.execute("config set gpuLayers " + (model === "qwen3-0.6b" ? 28 : 32));
  shell.execute("config set context 4497");
  shell.execute("model select " + model);
  shell.execute("engine set " + engine);
  assert.equal(ws.snapshot.deployment?.model, model);
  assert.equal(ws.snapshot.deployment?.engine, engine);
  return { ws, project };
}
async function collect(project: Experiment, engine: "vllm" | "sglang", values: number[]) {
  const schema = sourceProjectSchema(project);
  const plan = JSON.stringify({
    kind: "llmlab-sweep",
    version: schema === 5 ? 3 : 2,
    projectSchema: schema,
    ...(schema === 5 ? { architectureRules } : {}),
    scene: "A",
    resourceRule: inferenceRules[engine],
    kvLayout: "f16-f16",
    axis: "context",
    values,
    budget: { maxPoints: values.length },
  });
  return sweepReportJson(await bindSweep(project, plan, 0).run({ yieldPoint: async () => {} }));
}
test("P18-01 rejects MLA fixed byte overflow atomically", () => {
  const ws = createReferenceWorkspace();
  const before = ws.snapshot;
  const bad = ws.dispatch({
    ...action,
    type: "REGISTER_MODEL",
    metadata: {
      ...mla,
      id: "overflow-mla",
      kvLatentDim: Number.MAX_SAFE_INTEGER,
    },
  });
  assert.equal(bad.ok, false);
  assert.deepEqual(ws.snapshot, before);
  assert(
    ws.dispatch({ ...action, type: "REGISTER_MODEL", metadata: { ...mla, id: "valid-mla" } }).ok,
  );
});
test("P18-02 rejects unexpected fields in fixed model geometry", async () => {
  const { ws, project } = setup("vllm", "qwen3-0.6b");
  assert(
    ws.dispatch({ ...action, type: "REGISTER_MODEL", metadata: { ...mla, id: "unused-mla" } }).ok,
  );
  const original = await collect(project, "vllm", [1000]);
  assert.equal(readReviewReport(original).version, 3);
  const row = JSON.parse(original);
  row.baseline.model.geometry.moe = mla.moe;
  assert.throws(() => readReviewReport(JSON.stringify(row)), /geometry/);
});
test("P18-03 validates both memory demands and unavailable GPU budget", async () => {
  const { ws, project } = setup("vllm");
  assert(
    ws.dispatch({
      ...action,
      type: "PUT_FAULT",
      fault: {
        kind: "gpu-unavailable",
        target: "gpu",
        id: "fault",
        enabled: true,
        duration: "run",
      },
    }).ok,
  );
  const original = await collect(project, "vllm", [4497]);
  assert.equal(readReviewReport(original).baselinePoint?.conclusion, "device-unavailable");
  for (const pool of ["gpu", "ram"]) {
    const doc = JSON.parse(original);
    for (const row of [doc.baselinePoint, ...doc.points]) {
      row.resources[pool].requiredBytes++;
      row.resources[pool].differenceBytes--;
    }
    assert.throws(() => readReviewReport(JSON.stringify(doc)), /Memory demand/);
  }
});
test("P18-04 keeps one-sided cross-rule evidence in both exports", async () => {
  const l = readReviewReport(await collect(setup("vllm").project, "vllm", [4496, 4497]));
  const r = readReviewReport(await collect(setup("sglang").project, "sglang", [4497, 4498]));
  const compared = compareReports(l, r);
  for (const [value, side, bytes] of [
    [4496, "left", 589299712],
    [4498, "right", 589561856],
  ] as const) {
    const item = compared.rows
      .find((row) => row.value === value)
      ?.measured.find((row) => row.name === "kvBytes");
    assert.equal(item?.[side], bytes);
    assert.equal(item?.difference, null);
    assert.match(reviewSummaryText(compared, "md"), new RegExp(String(bytes) + " B"));
    assert.match(reviewSummaryText(compared, "json"), new RegExp(String(bytes)));
  }
});
