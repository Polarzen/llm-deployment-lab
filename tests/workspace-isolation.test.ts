import assert from "node:assert/strict";
import { test } from "node:test";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("two single-host experiments isolate files, packages, environment and host paths", () => {
  const first = createReferenceWorkspace();
  const second = createReferenceWorkspace();
  const left = new WorkspaceShell(first);
  const right = new WorkspaceShell(second);
  left.execute("write /config/lab.txt left");
  right.execute("write /config/lab.txt right");
  assert.equal(left.execute("cat /config/lab.txt"), "Simulation\nleft");
  assert.equal(right.execute("cat /config/lab.txt"), "Simulation\nright");
  const data = { source: "GUI", id: "isolation", target: "os" } as const;
  assert.ok(
    first.dispatch({ ...data, type: "SET_VIRTUAL_ENV", key: "OLLAMA_NUM_PARALLEL", value: "2" }).ok,
  );
  assert.ok(
    second.dispatch({ ...data, type: "SET_VIRTUAL_ENV", key: "OLLAMA_NUM_PARALLEL", value: "4" })
      .ok,
  );
  assert.ok(first.dispatch({ ...data, type: "INSTALL_VIRTUAL_SOFTWARE", software: "ollama" }).ok);
  assert.equal(first.snapshot.environments[0].variables[0].value, "2");
  assert.equal(second.snapshot.environments[0].variables[0].value, "4");
  assert.ok(first.snapshot.environments[0].software.some((p) => p.id === "ollama"));
  assert.ok(!second.snapshot.environments[0].software.some((p) => p.id === "ollama"));
  for (const command of [
    "cat C:/Windows/win.ini",
    "cat //server/share/path",
    "cat /config/../../etc/passwd",
    "powershell.exe",
    "ollama pull gqa",
  ]) {
    assert.throws(() => left.execute(command));
  }
});
