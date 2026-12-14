import assert from "node:assert/strict";
import { test } from "node:test";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("restricted shell drives the actual workspace ledger across capacity boundaries", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  assert.equal(
    workspace.snapshot.allocations.reduce((sum, row) => sum + row.allocatedBytes, 0),
    8_536_870_912,
  );
  assert.throws(() => shell.execute("config set context 8192"), /IN_USE/);
  shell.execute("service stop");
  assert.equal(workspace.snapshot.allocations.length, 0);
  shell.execute("config set context 8192");
  assert.equal(workspace.snapshot.deployment?.context, 8192);
  assert.equal(shell.execute("simulate"), "Simulation\nfailed");
  assert.equal(workspace.snapshot.deployment?.events.at(-1)?.type, "GPU_MEMORY_EXCEEDED");
  assert.equal(workspace.snapshot.allocations.length, 0);
  shell.execute("gpu set --vram 12GiB");
  assert.equal(workspace.snapshot.deployment?.status, "idle");
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  assert.equal(
    workspace.snapshot.allocations.reduce((sum, row) => sum + row.allocatedBytes, 0),
    9_073_741_824,
  );
});

test("invalid shell input and incomplete virtual deployments do not mutate state", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  for (const input of [
    "cmd.exe /c dir",
    "pwsh",
    "ollama pull example",
    "config set context 999999",
  ]) {
    const before = workspace.snapshot;
    assert.throws(() => shell.execute(input));
    assert.deepEqual(workspace.snapshot, before);
  }
  shell.execute("engine set ollama");
  const before = workspace.snapshot;
  assert.throws(() => shell.execute("simulate"), /Install the selected virtual engine/);
  assert.deepEqual(workspace.snapshot, before);
});
