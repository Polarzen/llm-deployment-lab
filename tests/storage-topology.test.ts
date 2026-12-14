import assert from "node:assert/strict";
import { test } from "node:test";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("two enabled virtual disks are rejected rather than bypassing storage checks", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  const base = { id: "storage-test", source: "GUI" } as const;
  for (const id of ["disk-a", "disk-b"]) {
    assert.ok(
      workspace.dispatch({
        ...base,
        type: "CREATE_DEVICE",
        device: { id, kind: "storage", name: id, capacityBytes: 1, enabled: true },
      }).ok,
    );
    assert.ok(
      workspace.dispatch({
        ...base,
        type: "CONNECT_DEVICES",
        connection: { id: `attached-${id}`, kind: "CONTAINS", from: "host", to: id },
      }).ok,
    );
  }
  const before = workspace.snapshot;
  assert.throws(() => shell.execute("simulate"), /Only one enabled storage device/);
  assert.deepEqual(workspace.snapshot, before);
  assert.ok(
    workspace.dispatch({
      ...base,
      type: "UPDATE_DEVICE",
      target: "disk-b",
      patch: { enabled: false },
    }).ok,
  );
  assert.equal(shell.execute("simulate"), "Simulation\nfailed");
  assert.equal(workspace.snapshot.deployment?.events.at(-1)?.type, "STORAGE_CAPACITY_EXCEEDED");
  assert.equal(workspace.snapshot.allocations.length, 0);
});
