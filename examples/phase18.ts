import assert from "node:assert/strict";
import { workspaceContextCapacity, workspacePrefixCapacity } from "../src/deployment.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { frameworkKv } from "../src/inference-frameworks.ts";
import { workspaceModels } from "../src/model-registry.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { replayTrace } from "../src/run-trace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const action = { id: "phase18-example", source: "GUI" } as const;
const model = workspaceModels.find((m) => m.id === "lab:moe-mla-4b")!;
for (const [engine, threshold, maximum] of [
  ["sglang", 381, 10049],
  ["vllm", 384, 10048],
] as const) {
  const ws = createReferenceWorkspace();
  assert(
    ws.dispatch({ ...action, type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: engine }).ok,
  );
  const shell = new WorkspaceShell(ws);
  for (const cmd of [
    "engine set " + engine,
    "model select " + model.id,
    "config set context 8192",
    "config set parallel 2",
  ])
    shell.execute(cmd);
  assert(ws.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  assert.equal(ws.snapshot.deployment?.status, "failed");
  assert.equal(ws.snapshot.allocations.length, 0);
  assert(ws.dispatch({ ...action, type: "RESET_SIMULATION" }).ok);
  const prefix = workspacePrefixCapacity(ws.snapshot);
  assert.equal(prefix.status, "bounded");
  assert.equal(prefix.minimum.prefix, threshold);
  assert(prefix.previous && !prefix.previous.capacity.gpu.fits);
  shell.execute("config set sharedPrefixTokens " + threshold);
  assert(ws.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  assert.equal(ws.snapshot.deployment?.status, "ready");
  const project: Experiment = {
    projectId: "example-18",
    name: "Prefix example",
    createdAt: "2000-01-01T00:00:00.000Z",
    active: "A",
    a: { workspace: ws, positions: new Map() },
  };
  const restored = decodeExperiment(encodeExperiment(project, true));
  assert.equal(restored.sourceSchema, 6);
  assert.equal(restored.a.workspace.snapshot.allocations.length, 0);
  assert(replayTrace(restored.a.importedTrace!).ok);
  assert(ws.dispatch({ ...action, type: "STOP_SIMULATION" }).ok);
  shell.execute("config set sharedPrefixTokens 4096");
  const inverse = workspaceContextCapacity(ws.snapshot);
  assert.equal(inverse.status, "bounded");
  assert.equal(inverse.max.context, maximum);
  assert(inverse.next && !inverse.next.capacity.gpu.fits);
  const c = frameworkKv(engine, { context: 4097, parallel: 3, sharedPrefixTokens: 31 }, model);
  assert.equal(c.slots, engine === "vllm" ? 12304 : 12229);
  console.log(
    JSON.stringify(
      {
        mode: "Offline Simulation",
        engine,
        threshold,
        prefix,
        maximum,
        next: inverse.next,
        threeSequence: c,
        replay: "matched",
      },
      null,
      2,
    ),
  );
}
