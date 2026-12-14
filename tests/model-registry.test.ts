import assert from "node:assert/strict";
import { test } from "node:test";
import { models, parseModel } from "../src/domain.ts";
import { referenceModels, workspaceModels } from "../src/model-registry.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("catalog preserves source revisions and models explicit Qwen head geometry", () => {
  assert.equal(referenceModels.length, 6);
  for (const profile of referenceModels) {
    assert.ok(profile.source.includes(profile.revision));
    assert.equal(profile.heads % profile.kvHeads, 0);
    assert.ok(profile.parameters > 0);
  }
  const small = referenceModels.find(({ id }) => id === "qwen3-0.6b");
  assert.ok(small);
  assert.notEqual(small.hidden, small.heads * small.headDim);
  assert.equal(parseModel({ ...models[1], architecture: "mqa", kvHeads: 1 }).kvHeads, 1);
  assert.ok(workspaceModels.some(({ architecture }) => architecture === "mqa"));
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  shell.execute("config set gpuLayers 28");
  shell.execute("model select qwen3-0.6b");
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  assert.equal(
    workspace.snapshot.deployment?.events.find((e) => e.type === "MODEL_METADATA_RESOLVED")?.after
      .model?.headDim,
    128,
  );
});

test("known virtual storage is checked and reserved without transferring model files", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  const base = { id: "storage", source: "GUI" } as const;
  assert.ok(
    workspace.dispatch({
      ...base,
      type: "CREATE_DEVICE",
      device: { id: "storage", kind: "storage", name: "Storage", capacityBytes: 1, enabled: true },
    }).ok,
  );
  assert.ok(
    workspace.dispatch({
      ...base,
      type: "CONNECT_DEVICES",
      connection: { id: "disk-link", kind: "CONTAINS", from: "host", to: "storage" },
    }).ok,
  );
  assert.equal(shell.execute("simulate"), "Simulation\nfailed");
  assert.equal(workspace.snapshot.deployment?.events.at(-1)?.type, "STORAGE_CAPACITY_EXCEEDED");
  assert.equal(workspace.snapshot.allocations.length, 0);
  assert.ok(
    workspace.dispatch({
      ...base,
      type: "UPDATE_DEVICE",
      target: "storage",
      patch: { capacityBytes: 8_000_000_064 },
    }).ok,
  );
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  assert.equal(
    workspace.snapshot.allocations.find(({ deviceId }) => deviceId === "storage")?.allocatedBytes,
    8_000_000_064,
  );
  assert.equal(workspace.snapshot.files.length, 0);
});
