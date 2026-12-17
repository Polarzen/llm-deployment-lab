import assert from "node:assert/strict";
import { workspaceContextCapacity } from "../src/deployment.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { makeTrace, replayTrace } from "../src/run-trace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

for (const engine of ["sglang", "vllm"] as const) {
  const workspace = createReferenceWorkspace();
  assert(
    workspace.dispatch({
      id: `register-${engine}`,
      source: "GUI",
      type: "INSTALL_VIRTUAL_SOFTWARE",
      target: "os",
      software: engine,
    }).ok,
  );
  const shell = new WorkspaceShell(workspace);
  shell.execute(`engine set ${engine}`);
  for (const [id, context, expectedMargin] of [
    ["gqa", 8192, -483_807_232],
    ["lab:moe-gqa-4b", 8192, -483_807_232],
    ["lab:moe-mla-4b", 8192, 287_944_704],
    ["lab:moe-mla-4b", 16001, engine === "sglang" ? 73_728 : -479_232],
  ] as const) {
    shell.execute(`model select ${id}`);
    shell.execute(`config set context ${context}`);
    shell.execute("simulate");
    const plan = workspace.snapshot.deployment;
    const checked = plan?.events.find((event) => event.type === "RESOURCE_CHECK_COMPLETED");
    const gpu = checked?.after.capacity?.gpu;
    assert(gpu);
    const margin = gpu.availableBytes - gpu.requiredBytes;
    assert.equal(margin, expectedMargin);
    assert.equal(plan?.status, margin >= 0 ? "ready" : "failed");
    assert(workspace.lastRun);
    assert(replayTrace(makeTrace(workspace.lastRun)).ok);
    const kv = checked?.after.kvBytes;
    const allocated = workspace.snapshot.allocations
      .filter((row) => row.deviceId === "gpu")
      .reduce((sum, row) => sum + row.allocatedBytes, 0);
    assert.equal(allocated, margin >= 0 ? gpu.requiredBytes : 0);
    console.log(
      JSON.stringify({ engine, id, context, kv, margin, allocated, status: plan?.status }),
    );
    shell.execute("service stop");
    assert.equal(workspace.snapshot.allocations.length, 0);
  }
  const cap = workspaceContextCapacity(workspace.snapshot);
  assert.equal(cap.status, "bounded");
  assert.equal(cap.max.context, engine === "sglang" ? 16003 : 16000);
  assert.equal(cap.max.capacity.gpu.fits, true);
  assert.equal(cap.next?.capacity.gpu.fits, false);
  console.log(JSON.stringify({ engine, capacity: cap }));
  shell.execute("config set context 8192");
  shell.execute("fault add metadata-missing width model ropeKeyDim");
  shell.execute("simulate");
  assert.equal(workspace.snapshot.deployment?.events.at(-1)?.type, "MODEL_METADATA_MISSING");
  assert.equal(workspace.snapshot.allocations.length, 0);
  shell.execute("service stop");
  shell.execute("fault remove width");
  shell.execute("simulate");
  assert.equal(workspace.snapshot.deployment?.status, "ready");
  shell.execute("service stop");
}
