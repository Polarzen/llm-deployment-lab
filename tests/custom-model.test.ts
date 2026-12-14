import assert from "node:assert/strict";
import { test } from "node:test";
import { models } from "../src/domain.ts";
import { decodeProject, encodeProject } from "../src/project-file.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("manual metadata is validated, exported, restored, and used for simulation", () => {
  const workspace = createReferenceWorkspace();
  const base = { id: "metadata-test", source: "GUI" } as const;
  const metadata = { ...models[1], id: "local-sample" };
  assert.equal(
    workspace.dispatch({ ...base, type: "REGISTER_MODEL", metadata: { ...metadata, kvHeads: 99 } })
      .ok,
    false,
  );
  assert.equal(
    workspace.dispatch({
      ...base,
      type: "EDIT_VIRTUAL_FILE",
      mode: "write",
      path: "/models/local.json",
      text: JSON.stringify(metadata),
    }).ok,
    true,
  );
  const shell = new WorkspaceShell(workspace);
  shell.execute("model register /models/local.json");
  assert.throws(() => shell.execute("model register /models/local.json"), /already exists/);
  shell.execute("model select local-sample");
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  const restored = decodeProject(
    encodeProject(workspace, "offline-1", "Offline", new Map(), new Date().toISOString()),
  );
  assert.deepEqual(restored.workspace.snapshot.customModels, [metadata]);
  assert.equal(restored.workspace.snapshot.deployment?.model, "local-sample");
  assert.equal(new WorkspaceShell(restored.workspace).execute("simulate"), "Simulation\nready");
});
