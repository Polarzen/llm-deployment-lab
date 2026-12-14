import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeProject, encodeProject } from "../src/project-file.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("virtual files and layouts restore safely without restoring allocations", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  shell.execute("mkdir /config/local");
  shell.execute("cd /config/local");
  shell.execute("write settings.txt classroom only");
  for (const command of [
    "cat ../secret",
    "cat //server/share",
    "cat C:/Windows/system.ini",
    "echo hello > host.txt",
    "curl x",
  ]) {
    const snapshot = workspace.snapshot;
    assert.throws(() => shell.execute(command));
    assert.deepEqual(workspace.snapshot, snapshot);
  }
  shell.execute("simulate");
  const pos = new Map([["gpu", { x: 8, y: 42 }]]);
  const text = encodeProject(workspace, "project-1", "Experiment", pos, new Date().toISOString());
  const reopened = decodeProject(text);
  const reopenedShell = new WorkspaceShell(reopened.workspace);
  assert.equal(
    reopenedShell.execute("cat /config/local/settings.txt"),
    "Simulation\nclassroom only",
  );
  assert.deepEqual(reopened.positions.get("gpu"), { x: 8, y: 42 });
  assert.equal(reopened.workspace.snapshot.deployment?.status, "idle");
  assert.equal(reopened.workspace.snapshot.allocations.length, 0);
  assert.equal(reopenedShell.execute("simulate"), "Simulation\nready");
  const parsed = JSON.parse(text);
  for (const input of [
    { ...parsed, schemaVersion: 2 },
    { ...parsed, files: [{ path: "/config/../../x", kind: "text", text: "x" }] },
    { ...parsed, positions: [{ id: "unknown", x: 1, y: 2 }] },
    { ...parsed, connections: [{ id: "bad", kind: "EXPOSES", from: "missing", to: "os" }] },
  ]) {
    assert.throws(() => decodeProject(JSON.stringify(input)));
  }
});

test("engine style commands are only simulated and reject unknown options", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  const before = workspace.snapshot;
  assert.throws(
    () => shell.execute("llama-server -m /models/gqa.gguf -c 8192 -ngl 32 --parallel 4"),
    /UNMODELED_ARGUMENT/,
  );
  assert.throws(() => shell.execute("ollama pull gqa"), /disabled/);
  assert.throws(() => shell.execute("ollama run gqa"), /Install the selected virtual engine/);
  assert.deepEqual(workspace.snapshot, before);
  assert.equal(
    shell.execute("llama-server -m /models/gqa.gguf -c 8192 -ngl 32"),
    "Simulation\nfailed",
  );
  shell.execute("simulation reset");
  const result = workspace.dispatch({
    id: "install",
    source: "GUI",
    type: "INSTALL_VIRTUAL_SOFTWARE",
    target: "os",
    software: "ollama",
  });
  assert.ok(result.ok);
  shell.execute("gpu set --vram 12GiB");
  assert.equal(shell.execute("ollama run gqa:latest"), "Simulation\nready");
  assert.equal(shell.execute("ollama ps"), "Simulation\ngqa");
  assert.equal(shell.execute("ollama stop gqa"), "Simulation\nidle");
  assert.equal(workspace.snapshot.allocations.length, 0);
});
