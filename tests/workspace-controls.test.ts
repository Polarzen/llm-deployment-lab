import assert from "node:assert/strict";
import { test } from "node:test";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("pausing does not consume scheduled ticks and resuming matches continuous deployment", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  const continuous = createReferenceWorkspace();
  new WorkspaceShell(continuous).execute("simulate");

  assert.equal(shell.execute("simulation start"), "Simulation\nrunning");
  assert.equal(workspace.snapshot.deployment?.events.length, 0);
  assert.equal(shell.execute("simulation step"), "Simulation\npaused");
  assert.equal(workspace.snapshot.deployment?.events.length, 1);
  assert.equal(workspace.snapshot.allocations.length, 0);
  assert.throws(() => shell.execute("config set context 8192"), /IN_USE/);
  shell.execute("simulation resume");

  const tick = { type: "TICK_SIMULATION", source: "INTERNAL", id: "timer" } as const;
  const armed = workspace.snapshot.revision;
  shell.execute("simulation pause");
  const paused = workspace.snapshot;
  assert.equal(workspace.dispatch({ ...tick, expectedRevision: armed }).ok, false);
  assert.equal(workspace.dispatch(tick).ok, true);
  assert.deepEqual(workspace.snapshot, paused);
  assert.equal(shell.execute("simulation resume"), "Simulation\nrunning");
  assert.equal(
    workspace.dispatch({ ...tick, expectedRevision: workspace.snapshot.revision }).ok,
    true,
  );
  assert.equal(workspace.snapshot.deployment?.events.length, 2);
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  assert.deepEqual(workspace.snapshot.deployment?.events, continuous.snapshot.deployment?.events);
  assert.deepEqual(workspace.snapshot.allocations, continuous.snapshot.allocations);
});

test("reset clears progress and allocations but preserves deployment settings", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  shell.execute("config set context 8192");
  shell.execute("simulation step");
  const oldRevision = workspace.snapshot.revision;
  shell.execute("simulation reset");
  assert.equal(workspace.snapshot.deployment?.context, 8192);
  assert.equal(workspace.snapshot.deployment?.events.length, 0);
  assert.equal(workspace.snapshot.allocations.length, 0);
  assert.equal(
    workspace.dispatch({
      type: "TICK_SIMULATION",
      source: "INTERNAL",
      id: "stale",
      expectedRevision: oldRevision,
    }).ok,
    false,
  );
  assert.equal(shell.execute("simulate"), "Simulation\nfailed");
  assert.equal(workspace.snapshot.deployment?.events.at(-1)?.type, "GPU_MEMORY_EXCEEDED");
  shell.execute("simulation reset");
  shell.execute("gpu set --vram 12GiB");
  shell.execute("simulate");
  shell.execute("simulation reset");
  assert.equal(workspace.snapshot.allocations.length, 0);
  assert.equal(workspace.snapshot.deployment?.status, "idle");
  const revision = workspace.snapshot.revision;
  shell.execute("simulation reset");
  assert.equal(workspace.snapshot.revision, revision);
});

test("dual capacity failure emits both events before becoming terminal", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  shell.execute("gpu set --vram 0GiB");
  shell.execute("config set gpuLayers 16");
  assert.equal(
    workspace.dispatch({
      id: "shrink-ram",
      source: "GUI",
      type: "UPDATE_DEVICE",
      target: "ram",
      patch: { capacityBytes: 1 },
    }).ok,
    true,
  );
  for (let count = 0; count < 6; count += 1) shell.execute("simulation step");
  assert.equal(workspace.snapshot.deployment?.status, "paused");
  assert.equal(workspace.snapshot.deployment?.events.at(-1)?.type, "GPU_MEMORY_EXCEEDED");
  assert.equal(shell.execute("simulation step"), "Simulation\nfailed");
  assert.equal(workspace.snapshot.deployment?.events.at(-1)?.type, "SYSTEM_MEMORY_EXCEEDED");
  assert.equal(workspace.snapshot.allocations.length, 0);
});
