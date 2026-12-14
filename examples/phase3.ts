import assert from "node:assert/strict";
import { compareScenarios, copyBaseline, type Experiment } from "../src/experiment.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { applyLayout, previewLayout } from "../src/resource-actions.ts";
import { describePhase3Manifest } from "../src/resource-evidence.ts";
import { teachingPreset } from "../src/teaching-manifest.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

export function referenceExperiment() {
  const workspace = createReferenceWorkspace();
  new WorkspaceShell(workspace).execute("config set context 8192");
  const initial: Experiment = {
    name: "Phase 3: compare cache layouts",
    projectId: "phase3-reference",
    createdAt: "2026-12-14T00:00:00.000Z",
    active: "A",
    a: {
      workspace,
      positions: new Map([
        ["host", { x: 36, y: 150 }],
        ["cpu", { x: 220, y: 0 }],
        ["gpu", { x: 220, y: 85 }],
        ["ram", { x: 220, y: 170 }],
        ["os", { x: 220, y: 255 }],
        ["engine", { x: 415, y: 255 }],
        ["model", { x: 600, y: 255 }],
      ]),
      teachingManifest: teachingPreset("mixed"),
    },
  };
  const experiment = copyBaseline(initial);
  const b = experiment.b?.workspace;
  assert.ok(b);
  applyLayout(b, previewLayout(b, "q8_0-q8_0", "GUI"), "GUI");
  return { ...experiment, active: "A" as const };
}

if (import.meta.main) {
  const experiment = referenceExperiment();
  const limits = compareScenarios(experiment);
  assert.ok(limits && experiment.b);
  assert.equal(limits.tokenDelta, 3972);
  const a = new WorkspaceShell(experiment.a.workspace),
    b = new WorkspaceShell(experiment.b.workspace);
  assert.equal(a.execute("simulate"), "Simulation\nfailed");
  assert.equal(b.execute("simulate"), "Simulation\nready");
  const result = compareScenarios(experiment);
  assert.equal(result?.byteDelta.weights, 0);
  assert.equal(result?.byteDelta.kv, -503_316_480);
  assert.equal(result?.byteDelta.gpu, -503_316_480);
  const manifest = describePhase3Manifest(teachingPreset("mixed"));
  assert.equal(manifest.containerFile.bytes, 416);
  console.log(
    JSON.stringify(
      {
        kind: "offline simulation (not measured runtime)",
        model: "synthetic GQA / 32 layers / 8 KV heads / head dimension 128",
        scope: "same context 8192, parallel 1, 8 GiB GPU pool",
        a: { max: limits.a.upperContext, bytes: result.a.exact, status: result.a.status },
        b: { max: limits.b.upperContext, bytes: result.b.exact, status: result.b.status },
        delta: result.byteDelta,
        mixed: {
          payload: manifest.encodedTensors.bytes,
          syntheticContainer: manifest.containerFile.bytes,
        },
      },
      null,
      2,
    ),
  );
}
