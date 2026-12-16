import assert from "node:assert/strict";
import { resolveDeployment } from "../src/deployment-binding.ts";
import { compareDiagnosis } from "../src/deployment-diagnosis.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

for (const scenario of ["resize", "loads", "pressure", "ram"]) {
  const w = createReferenceWorkspace(),
    shell = new WorkspaceShell(w);
  const run = (command: string) => shell.execute(command);
  const base = { source: "GUI", id: "example" } as const;
  if (scenario === "loads") {
    const edge = w.snapshot.connections.find((e) => e.kind === "LOADS");
    assert(edge);
    assert(w.dispatch({ ...base, type: "DISCONNECT_DEVICES", target: edge.id }).ok);
    const before = w.snapshot;
    assert.throws(() => run("simulate"), /INVALID/);
    assert.deepEqual(w.snapshot, before);
    assert.equal(w.diagnoses.length, 0);
    const result = resolveDeployment(before);
    assert(!result.ok);
    console.log(JSON.stringify({ scenario, refused: result.issue, revision: before.revision }));
    assert(w.dispatch({ ...base, type: "CONNECT_DEVICES", connection: edge }).ok);
  } else if (scenario === "resize") run("config set context 8192");
  else if (scenario === "pressure") run("fault add vram-pressure load1 gpu 67108864");
  else {
    run("config set gpuLayers 0");
    assert(
      w.dispatch({
        ...base,
        type: "UPDATE_DEVICE",
        target: "ram",
        patch: { capacityBytes: 4294967296 },
      }).ok,
    );
  }
  run("simulate");
  if (scenario === "resize" || scenario === "pressure") {
    run(scenario === "resize" ? "gpu set --vram 12GiB" : "fault disable load1");
    run("simulate");
  }
  const history = w.diagnoses;
  run("service stop");
  assert.equal(w.snapshot.allocations.length, 0);
  assert.deepEqual(w.diagnoses, history);
  console.log(
    JSON.stringify({
      scenario,
      history,
      comparison: history.length === 2 ? compareDiagnosis(history[0], history[1]) : undefined,
      afterStop: w.snapshot.allocations,
    }),
  );
}
