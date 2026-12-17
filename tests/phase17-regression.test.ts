import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { referencePreflight } from "../src/framework-preflight.ts";
import { inferenceRules } from "../src/inference-frameworks.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { compareReports, reviewSummaryText } from "../src/report-comparison.ts";
import { ReportReviewError, readReviewReport } from "../src/report-review.ts";
import { sourceProjectSchema } from "../src/sweep-plan.ts";
import { sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const action = { source: "GUI", id: "phase17-regression" } as const;
function setup(engine: "vllm" | "sglang", old = false) {
  const opened = old
    ? decodeExperiment(readFileSync("examples/phase2-migration/traced-ab-v2.llmlab", "utf8"))
    : undefined;
  const ws = opened?.b?.workspace ?? createReferenceWorkspace();
  const project: Experiment = opened ?? {
    projectId: "phase17",
    name: "Phase 17",
    createdAt: "2000-01-01T00:00:00.000Z",
    active: "A",
    a: { workspace: ws, positions: new Map() },
  };
  assert(
    ws.dispatch({ ...action, type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: engine }).ok,
  );
  const shell = new WorkspaceShell(ws);
  shell.execute("model select gqa");
  shell.execute("config set gpuLayers 32");
  shell.execute("config set context 4497");
  shell.execute("engine set " + engine);
  return { ws, project };
}
const plan = (engine: "vllm" | "sglang", scene = "A") =>
  JSON.stringify({
    kind: "llmlab-sweep",
    version: 2,
    projectSchema: 4,
    scene,
    resourceRule: inferenceRules[engine],
    kvLayout: "f16-f16",
    axis: "context",
    values: [4496, 4497, 4500, 4501],
    budget: { maxPoints: 4 },
  });
const collect = async (engine: "vllm" | "sglang") => {
  const { project } = setup(engine);
  return sweepReportJson(
    await bindSweep(project, plan(engine), 0).run({ yieldPoint: async () => {} }),
  );
};

test("P17-01: independent v2 cache components, total, and demand", async () => {
  const original = await collect("vllm");
  const sample = (edit: (point: ReturnType<typeof JSON.parse>) => void) => {
    const data = JSON.parse(original);
    edit(data.points.find((p: { value: number }) => p.value === 4500));
    return JSON.stringify(data);
  };
  assert.doesNotThrow(() =>
    readReviewReport(
      sample((p) => {
        p.kBytes = null;
      }),
    ),
  );
  assert.throws(
    () =>
      readReviewReport(
        sample((p) => {
          p.kBytes = null;
          p.vBytes++;
        }),
      ),
    ReportReviewError,
  );
  assert.throws(
    () =>
      readReviewReport(
        sample((p) => {
          p.kBytes = null;
          p.vBytes = null;
          p.kvBytes++;
          p.resources.gpu.requiredBytes++;
          p.resources.gpu.differenceBytes--;
          p.comparedWithSource.kvBytes++;
          p.comparedWithSource.gpuBytes++;
        }),
      ),
    ReportReviewError,
  );
  assert.throws(
    () =>
      readReviewReport(
        sample((p) => {
          p.kBytes = null;
          p.vBytes = null;
          p.kvBytes = null;
          p.resources.gpu.requiredBytes++;
          p.resources.gpu.differenceBytes--;
          p.comparedWithSource.kvBytes = null;
          p.comparedWithSource.gpuBytes++;
        }),
      ),
    ReportReviewError,
  );
});
test("P17-02: no attached GPU is a per-point topology rejection", async () => {
  const { ws, project } = setup("vllm");
  assert(ws.dispatch({ ...action, type: "DISCONNECT_DEVICES", target: "has-gpu" }).ok);
  const direct = ws.dispatch({ ...action, type: "RUN_SIMULATION" });
  assert(!direct.ok, JSON.stringify(direct));
  assert.match(direct.message, /attached enabled GPU/);
  const result = await bindSweep(project, plan("vllm"), 0).run({ yieldPoint: async () => {} });
  assert.equal(result.status, "complete");
  assert(
    result.points.every(
      (p) => p.status === "rejected" && p.diagnosis.some((x) => /attached enabled GPU/.test(x)),
    ),
  );
});
test("P17-03: an old opened project binds new rules only after save succeeds", () => {
  const { project } = setup("vllm", true);
  assert.equal(project.sourceSchema, 2);
  assert.equal(sourceProjectSchema(project), 2);
  assert.throws(() => bindSweep(project, plan("vllm", "B"), 0), /Save As/);
  const reopened = decodeExperiment(encodeExperiment(project, false));
  assert.equal(reopened.sourceSchema, 4);
  assert.doesNotThrow(() => bindSweep(reopened, plan("vllm", "B"), 0));
});
test("P17-04: reason in both summaries without changing legacy v1", async () => {
  const l = readReviewReport(await collect("vllm"));
  const r = readReviewReport(await collect("sglang"));
  const comparison = compareReports(l, r);
  assert.equal(comparison.version, 2);
  assert.ok(comparison.incompatible);
  assert(reviewSummaryText(comparison, "md").includes(comparison.incompatible));
  assert.equal(
    JSON.parse(reviewSummaryText(comparison, "json")).incompatible,
    comparison.incompatible,
  );
  assert.equal(
    comparison.rows.find((p) => p.value === 4497)?.measured.find((p) => p.name === "kvBytes")
      ?.difference,
    null,
  );
  const v1 = readReviewReport(readFileSync("examples/report-review/phase4-a-context.json", "utf8"));
  const unchanged = compareReports(v1, v1);
  assert.equal(unchanged.version, 1);
  assert(!Object.hasOwn(unchanged, "incompatible"));
});
test("P17-05: read-only TensorRT-LLM evidence reflects draft precision, not applied precision", () => {
  const { ws } = setup("vllm");
  const baseline = ws.snapshot;
  for (const precision of ["fp16", "int8"]) {
    const ref = referencePreflight(ws.snapshot, "tensorrt-llm", {
      model: "gqa",
      engineDeviceId: "engine",
      precision,
    });
    assert(ref.rows.some((r) => r.evidence.includes(precision.toUpperCase())));
    assert.deepEqual(ws.snapshot, baseline);
  }
});
