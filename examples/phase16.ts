import assert from "node:assert/strict";
import { workspaceContextCapacity } from "../src/deployment.ts";
import { referencePreflight } from "../src/framework-preflight.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { makeTrace, replayTrace } from "../src/run-trace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const ws = createReferenceWorkspace();
const shell = new WorkspaceShell(ws);
for (const software of ["ollama", "vllm", "sglang"] as const) {
  const result = ws.dispatch({
    type: "INSTALL_VIRTUAL_SOFTWARE",
    target: "os",
    software,
    source: "GUI",
    id: "phase16-example",
  });
  assert(result.ok);
}
for (const software of ["deepinfer", "tensorrt-llm"] as const) {
  const before = ws.snapshot;
  const p = referencePreflight(before, software, { model: "gqa", engineDeviceId: "engine" });
  assert.match(p.final, /仅预检/);
  assert.throws(() => shell.execute(`engine set ${software}`));
  assert.deepEqual(ws.snapshot, before);
  console.log(software, p.final);
}
for (const engine of ["llama.cpp", "ollama", "vllm", "sglang"] as const) {
  shell.execute(`engine set ${engine}`);
  shell.execute("config set context 4497");
  const bounds = workspaceContextCapacity(ws.snapshot);
  assert.equal(bounds.status, "bounded");
  assert.equal(bounds.max.context, engine === "vllm" ? 4496 : 4500);
  shell.execute("simulate");
  const run = ws.lastRun;
  const observed = ws.snapshot.deployment;
  assert(run && observed);
  // Independent hand calculation: 8 billion weight bytes; 32 × 8 × 128 × 4 bytes/token.
  const required = 8000000000 + (engine === "vllm" ? 4512 : 4497) * 131072;
  const check = observed.events.find((e) => e.type === "RESOURCE_CHECK_COMPLETED")?.after.capacity
    ?.gpu;
  assert.equal(check?.requiredBytes, required);
  assert.equal(observed.status, engine === "vllm" ? "failed" : "ready");
  assert(replayTrace(makeTrace(run)).ok);
  console.log(engine, {
    required,
    margin: 8589934592 - required,
    contextLimit: bounds.max.context,
    outcome: observed.status,
  });
  if (engine === "vllm") {
    shell.execute("simulation reset");
    shell.execute("gpu set --vram 12GiB");
    shell.execute("simulate");
    assert.equal(ws.snapshot.deployment?.status, "ready");
    shell.execute("service stop");
    shell.execute("gpu set --vram 8GiB");
  } else shell.execute("service stop");
}
