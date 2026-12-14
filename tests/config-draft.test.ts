import assert from "node:assert/strict";
import test from "node:test";
import { parseLlamaCommand, previewConfig, readStrictJson } from "../src/config-draft.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import type { Workspace } from "../src/workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

function save(space: Workspace, path: string, text: string) {
  assert.equal(
    space.dispatch({
      id: "draft",
      source: "GUI",
      type: "EDIT_VIRTUAL_FILE",
      mode: "write",
      path,
      text,
    }).ok,
    true,
  );
}
const path = "/config/deploy.json";
test("strict JSON detects decoded and nested duplicate names before materializing", () => {
  assert.deepEqual(readStrictJson('{"a":[1, {"b":"escaped\\\\text"}],"n":null}'), {
    a: [1, { b: "escaped\\text" }],
    n: null,
  });
  for (const invalid of ['{"context":1,"\\u0063ontext":2}', '{"a":[{"x":1,"x":2}]}'])
    assert.throws(() => readStrictJson(invalid), { code: "CONFLICT" });
  for (const invalid of [
    "[1,]",
    "{} true",
    '{"x":"x\nx"}',
    "[".repeat(14) + "]".repeat(14),
    " ".repeat(8193),
  ])
    assert.throws(() => readStrictJson(invalid), { code: "INVALID" });
});

test("draft validate, preview, stale/cancel, and explicit apply are transactional", () => {
  const space = createReferenceWorkspace();
  const shell = new WorkspaceShell(space);
  save(space, path, '{"context":8192}');
  const before = space.snapshot;
  assert.match(shell.execute(`config validate ${path}`), /"valid": true/);
  assert.throws(() => shell.execute(`config apply ${path}`), /config diff first/);
  assert.match(shell.execute(`config diff ${path}`), /9073741824/);
  assert.deepEqual(space.snapshot, before);
  shell.execute("config cancel");
  assert.throws(() => shell.execute(`config apply ${path}`), /config diff first/);
  shell.execute(`config diff ${path}`);
  save(space, path, '{"context":12288}');
  const edited = space.snapshot;
  assert.throws(() => shell.execute(`config apply ${path}`), /CONFLICT/);
  assert.deepEqual(space.snapshot, edited);
  shell.execute(`config diff ${path}`);
  shell.execute(`config apply ${path}`);
  assert.equal(space.snapshot.revision, edited.revision + 1);
  assert.equal(space.snapshot.deployment?.context, 12288);
  assert.equal(space.snapshot.deployment?.status, "idle");
  assert.deepEqual(space.snapshot.allocations, []);
  assert.deepEqual(space.snapshot.deployment?.events, []);
  assert.match(shell.execute("config show"), /deploy\.json:context/);
});

test("Ollama Modelfile and strict JSON normalize identically with distinct origins", () => {
  const space = createReferenceWorkspace();
  const shell = new WorkspaceShell(space);
  shell.execute("engine set ollama");
  const mod = "/config/Modelfile";
  save(space, path, '{"engine":"ollama","engineVersion":"v0.40.22","model":"gqa","context":8192}');
  save(space, mod, "FROM gqa:latest\nPARAMETER num_ctx 8192");
  const a = previewConfig(space.snapshot, path);
  const b = previewConfig(space.snapshot, mod);
  assert.deepEqual(a.settings, b.settings);
  assert.notDeepEqual(a.fields, b.fields);
  for (const invalid of [
    "FROM https://example.com/model",
    "FROM /models/../gqa",
    "FROM C:/gqa",
    "FROM //server/gqa",
    "FROM gqa\nFROM gqa",
    "FROM gqa\nPARAMETER temperature 0.5",
    "FROM gqa\nINCLUDE /config/test",
  ]) {
    save(space, mod, invalid);
    const before = space.snapshot;
    assert.match(shell.execute(`config diff ${mod}`), /"valid":false/);
    assert.throws(() => shell.execute(`config apply ${mod}`), /config diff first/);
    assert.deepEqual(space.snapshot, before);
  }
  for (const [input, code] of [
    ['{"context":8192,"engineVersion":"v0.0.1"}', "UNSUPPORTED_VERSION"],
    ['{"context":8192,"include":"/config/test"}', "UNKNOWN_ARGUMENT"],
  ]) {
    save(space, path, input);
    assert.throws(() => previewConfig(space.snapshot, path), { code });
  }
});

test("workspace cannot apply a draft while the simulation holds allocations", () => {
  const space = createReferenceWorkspace();
  const shell = new WorkspaceShell(space);
  save(space, path, '{"context":8192}');
  shell.execute("simulate");
  assert.equal(space.snapshot.deployment?.status, "ready");
  const before = space.snapshot;
  assert.match(shell.execute(`config diff ${path}`), /"mayApply": false/);
  assert.throws(() => shell.execute(`config apply ${path}`), /IN_USE/);
  assert.deepEqual(space.snapshot, before);
});

test("saving a draft preserves a failed simulation's events", () => {
  const space = createReferenceWorkspace();
  const shell = new WorkspaceShell(space);
  shell.execute("config set context 8192");
  shell.execute("simulate");
  const before = space.snapshot;
  assert.equal(before.deployment?.status, "failed");
  save(space, path, '{"context":4096}');
  assert.deepEqual(space.snapshot.deployment, before.deployment);
  assert.deepEqual(space.snapshot.allocations, before.allocations);
});

test("pinned llama.cpp aliases are canonical and implicit upstream modes reject", () => {
  assert.deepEqual(
    parseLlamaCommand([
      "--model",
      "/models/gqa.gguf",
      "--ctx-size",
      "4096",
      "--n-gpu-layers",
      "32",
    ]),
    { engine: "llama.cpp", model: "gqa", context: 4096, parallel: 1, gpuLayers: 32 },
  );
  assert.throws(() => parseLlamaCommand(["-c", "4096", "--ctx-size", "8192"]), {
    code: "CONFLICT",
  });
  assert.throws(() => parseLlamaCommand(["-ngl", "all"]), { code: "UNMODELED_ARGUMENT" });
  assert.throws(() => parseLlamaCommand(["-c", "0"]), { code: "UNMODELED_ARGUMENT" });
  assert.throws(() => parseLlamaCommand(["--host", "example.com"]), { code: "UNMODELED_ARGUMENT" });
  assert.throws(() => parseLlamaCommand(["--unknown", "value"]), { code: "UNKNOWN_ARGUMENT" });
});
