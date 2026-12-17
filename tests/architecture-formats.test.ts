import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { architectureRules } from "../src/architecture-evidence.ts";
import { decodeExperiment, encodeExperiment, projectWriteSchema } from "../src/experiment.ts";
import { inferenceRules } from "../src/inference-frameworks.ts";
import { readReviewReport } from "../src/report-review.ts";
import { makeTrace, replayTrace, validateTrace } from "../src/run-trace.ts";
import { sweepReportJson, sweepReportMarkdown } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const raw = readFileSync("examples/phase2-migration/traced-ab-v2.llmlab", "utf8");
const action = { id: "phase17-formats", source: "GUI" } as const;
const custom = {
  id: "moe-mla-4b",
  architecture: "mla",
  parameters: 4_000_000_000,
  layers: 32,
  hidden: 4096,
  heads: 32,
  kvLatentDim: 512,
  ropeKeyDim: 64,
  maxContext: 32768,
  moe: { expertLayers: 32, routedExperts: 8, activeExperts: 1, parametersPerExpert: 12500000 },
};
function setup(engine: "vllm" | "sglang") {
  const project = decodeExperiment(raw);
  assert(project.b);
  const ws = project.b.workspace;
  assert(
    ws.dispatch({
      ...action,
      type: "UPDATE_DEVICE",
      target: "gpu",
      patch: { capacityBytes: 8_589_934_592, reservedBytes: 0 },
    }).ok,
  );
  for (const fault of ws.snapshot.faults ?? [])
    assert(ws.dispatch({ ...action, type: "REMOVE_FAULT", target: fault.id }).ok);
  assert(
    ws.dispatch({ ...action, type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: engine }).ok,
  );
  const shell = new WorkspaceShell(ws);
  shell.execute("model select gqa");
  shell.execute("config set gpuLayers 32");
  shell.execute(`engine set ${engine}`);
  shell.execute("model select lab:moe-mla-4b");
  return { project, ws, shell };
}
test("P17-21: v5 detects only B, an unused local model, and forbids downgrade or rule spoofing", () => {
  const { project, ws, shell } = setup("sglang");
  assert.equal(project.sourceSchema, 2);
  assert.equal(projectWriteSchema(project), 5);
  const encoded = encodeExperiment(project, false);
  const reopened = decodeExperiment(encoded);
  assert.equal(reopened.sourceSchema, 5);
  assert.equal(
    reopened.a.workspace.snapshot.deployment?.engine,
    project.a.workspace.snapshot.deployment?.engine,
  );
  assert.equal(reopened.b?.workspace.snapshot.deployment?.model, "lab:moe-mla-4b");
  assert.equal(reopened.b?.workspace.snapshot.deployment?.status, "idle");
  const legacy = JSON.parse(encoded);
  legacy.schemaVersion = 4;
  legacy.rules.experiment = "offline-experiment/3";
  delete legacy.rules.architecture;
  assert.throws(() => decodeExperiment(JSON.stringify(legacy)), /Phase 17 built-in/);
  const mutated = JSON.parse(encoded);
  mutated.rules.architecture.cache = "unverified";
  assert.throws(() => decodeExperiment(JSON.stringify(mutated)), /architecture rule/);
  shell.execute("model select gqa");
  assert.equal(projectWriteSchema(project, false), 4);
  assert(ws.dispatch({ ...action, type: "REGISTER_MODEL", metadata: custom }).ok);
  assert.equal(projectWriteSchema(project, false), 5);
  const imported = decodeExperiment(encodeExperiment(project, false));
  assert.equal(imported.b?.workspace.snapshot.customModels[0].id, "moe-mla-4b");
  assert.equal(imported.b?.workspace.snapshot.deployment?.model, "gqa");
  const settings = ws.snapshot;
  assert.equal(
    ws.dispatch({
      ...action,
      type: "REGISTER_MODEL",
      metadata: { ...custom, id: "lab:moe-mla-4b" },
    }).ok,
    false,
  );
  assert.deepEqual(ws.snapshot, settings);
});
test("P17-22: v4 trace replays exact MLA; a 1 B alteration is located in isolation", () => {
  const { project, ws, shell } = setup("sglang");
  shell.execute("config set context 8192");
  shell.execute("simulate");
  assert(ws.lastRun);
  const trace = makeTrace(ws.lastRun);
  assert.equal(trace.versions.schemaVersion, 4);
  assert(replayTrace(trace).ok);
  const encoded = encodeExperiment(project, true);
  assert.equal(decodeExperiment(encoded).b?.importedTrace?.versions.schemaVersion, 4);
  const before = ws.snapshot;
  const edited = JSON.parse(JSON.stringify(trace));
  const kv = edited.expected.events.find(
    (event: { type: string }) => event.type === "KV_CACHE_ESTIMATED",
  );
  kv.diagnostic.inputs.latentBytes++;
  const mismatch = replayTrace(validateTrace(edited));
  assert(!mismatch.ok && /latentBytes/.test(mismatch.at));
  assert.deepEqual(ws.snapshot, before);
});
test("P17-23/24: both four-point sweeps, versioned evidence, and independent 1 B validation", async () => {
  for (const engine of ["sglang", "vllm"] as const) {
    const { project } = setup(engine);
    const saved = decodeExperiment(encodeExperiment(project, false));
    const plan = JSON.stringify({
      kind: "llmlab-sweep",
      version: 3,
      projectSchema: 5,
      scene: "B",
      architectureRules,
      resourceRule: inferenceRules[engine],
      kvLayout: "f16-f16",
      axis: "context",
      values: [16000, 16001, 16003, 16004],
      budget: { maxPoints: 4 },
    });
    assert.throws(() => bindSweep(project, plan, 0), /Save As/);
    const batch = await bindSweep(saved, plan, 0).run({ yieldPoint: async () => {} });
    assert.equal(batch.status, "complete");
    assert.deepEqual(
      batch.points.map((p) => p.status),
      engine === "sglang"
        ? ["ready", "ready", "ready", "failed"]
        : ["ready", "failed", "failed", "failed"],
    );
    const report = readReviewReport(sweepReportJson(batch));
    assert.equal(report.version, 3);
    const row = report.points[1];
    assert(row.status !== "not-run" && row.modelEvidence?.cache);
    assert.equal(row.kBytes, null);
    assert.equal(row.vBytes, null);
    assert.equal(row.modelEvidence.experts?.active, 1_600_000_000);
    assert.equal(row.kvBytes, engine === "sglang" ? 589_860_864 : 590_413_824);
    assert.match(sweepReportMarkdown(report), /Compressed KV \/ Position Key/);
    for (const change of ["latent", "rope", "active", "total", "geometry"] as const) {
      const tampered = JSON.parse(sweepReportJson(batch));
      const p = tampered.points[1];
      if (change === "latent") {
        p.modelEvidence.cache.latentBytes++;
        p.modelEvidence.cache.ropeKeyBytes = null;
      }
      if (change === "rope") {
        p.modelEvidence.cache.latentBytes = null;
        p.modelEvidence.cache.ropeKeyBytes++;
      }
      if (change === "active") p.modelEvidence.experts.active++;
      if (change === "total") p.kvBytes++;
      if (change === "geometry") tampered.baseline.model.geometry.moe.activeExperts = 1;
      assert.throws(() => readReviewReport(JSON.stringify(tampered)));
    }
  }
});
