import assert from "node:assert/strict";
import test from "node:test";
import { parseLlamaCommand, previewConfig, readStrictJson } from "../src/config-draft.ts";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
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

test("E08: four sources preserve original input, normalize identically, and survive migration", () => {
  const space = createReferenceWorkspace();
  const shell = new WorkspaceShell(space);
  const ready = space.dispatch({
    id: "ollama-fixture",
    source: "GUI",
    type: "INSTALL_VIRTUAL_SOFTWARE",
    target: "os",
    software: "ollama",
  });
  assert.ok(ready.ok);
  const configured = space.dispatch({
    id: "provenance",
    source: "GUI",
    type: "CONFIGURE_DEPLOYMENT",
    settings: {
      engine: "ollama",
      engineDeviceId: "engine",
      modelDeviceId: "model",
      model: "gqa",
      context: 4096,
      parallel: 1,
      gpuLayers: 32,
      precision: "fp16",
    },
    raw: { engine: "ollama", context: "04096" },
  });
  assert.ok(configured.ok);
  const origin = () =>
    space.snapshot.configOrigin?.fields.find((field) => field.field === "context");
  const observed = () => {
    shell.execute("simulate");
    const state = space.snapshot;
    assert.equal(state.deployment?.status, "ready");
    const result = { events: state.deployment.events, ledger: state.allocations };
    shell.execute("service stop");
    return result;
  };
  const gui = observed();
  assert.deepEqual(origin(), {
    field: "context",
    kind: "GUI",
    location: "context",
    input: "04096",
    normalized: 4096,
  });
  shell.execute("config set context 004096");
  assert.equal(origin()?.kind, "Shell");
  assert.equal(origin()?.input, "004096");
  assert.deepEqual(observed(), gui);
  save(space, path, '{"context":4096,"model":"/models/gqa"}');
  shell.execute(`config diff ${path}`);
  shell.execute(`config apply ${path}`);
  assert.equal(origin()?.kind, "JSON");
  assert.equal(origin()?.location, "/config/deploy.json:context");
  assert.equal(origin()?.input, 4096);
  assert.deepEqual(observed(), gui);
  const mod = "/config/Modelfile";
  save(space, mod, "FROM gqa:latest\nPARAMETER num_ctx 4096");
  shell.execute(`config diff ${mod}`);
  shell.execute(`config apply ${mod}`);
  assert.equal(origin()?.kind, "Modelfile");
  assert.equal(origin()?.location, "/config/Modelfile:line 2");
  assert.deepEqual(observed(), gui);
  const project = {
    name: "source roundtrip",
    projectId: "e08",
    createdAt: "2026-12-14T00:00:00.000Z",
    active: "A" as const,
    a: { workspace: space, positions: new Map() },
  };
  const encoded = encodeExperiment(project);
  const opened = decodeExperiment(encoded);
  assert.deepEqual(opened.a.workspace.snapshot.configOrigin, space.snapshot.configOrigin);
  assert.equal(encodeExperiment(opened), encoded);
  const bad = JSON.parse(encoded);
  bad.a.configOrigin.fields.find((field: { field: string }) => field.field === "context").input =
    "8192";
  assert.throws(() => decodeExperiment(JSON.stringify(bad)), /origin mismatch/);
  save(space, mod, "FROM gqa\nPARAMETER num_ctx 4096\nPARAMETER num_ctx 8192");
  const before = space.snapshot;
  assert.match(shell.execute(`config diff ${mod}`), /CONFLICT/);
  assert.throws(() => shell.execute(`config apply ${mod}`), /config diff first/);
  assert.deepEqual(space.snapshot, before);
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

test("E09: both shell references classify supported, unmodeled, unknown, conflict and invalid requests", () => {
  const space = createReferenceWorkspace();
  const shell = new WorkspaceShell(space);
  const installed = space.dispatch({
    id: "e09-install",
    source: "GUI",
    type: "INSTALL_VIRTUAL_SOFTWARE",
    target: "os",
    software: "ollama",
  });
  assert.ok(installed.ok);
  assert.match(shell.execute("ollama list"), /gqa:latest/);
  assert.match(shell.execute("ollama show gqa:latest"), /gqa/);
  assert.match(shell.execute("ollama ps"), /No virtual/);
  assert.equal(shell.execute("ollama run gqa:latest"), "Simulation\nready");
  assert.match(shell.execute("ollama ps"), /gqa/);
  assert.equal(
    space.snapshot.configOrigin?.fields.find((field) => field.field === "model")?.input,
    "gqa:latest",
  );
  assert.equal(shell.execute("ollama stop gqa"), "Simulation\nidle");
  assert.equal(
    shell.execute("llama-server --model /models/gqa.gguf -c 4096 --gpu-layers 32"),
    "Simulation\nready",
  );
  shell.execute("service stop");
  for (const [command, code] of [
    ["ollama run gqa --keepalive 0", "UNMODELED_ARGUMENT"],
    ["ollama run gqa --keepalive 0 --keepalive 1", "CONFLICT"],
    ["ollama run gqa --nonesuch", "UNKNOWN_ARGUMENT"],
    ["ollama run gqa hello", "UNMODELED_ARGUMENT"],
    ["ollama run unregistered", "INVALID"],
    ["ollama pull gqa", "UNMODELED_ARGUMENT"],
    ["ollama typo gqa", "UNKNOWN_ARGUMENT"],
    ["llama-server -m /models/gqa.gguf -c 4096 -c 4095 -ngl 32", "CONFLICT"],
    ["llama-server -m /models/gqa.gguf -c 4096 -ngl 32 --host omitted", "UNMODELED_ARGUMENT"],
    ["llama-server -m /models/gqa.gguf -c 4096 -ngl 32 --nonesuch", "UNKNOWN_ARGUMENT"],
    ["llama-server -m /models/gqa.gguf -c abc -ngl 32", "INVALID"],
  ]) {
    const unchanged = space.snapshot;
    assert.throws(() => shell.execute(command), new RegExp(code));
    assert.deepEqual(space.snapshot, unchanged);
  }
  for (const engine of ["llama.cpp", "ollama"]) {
    save(space, path, JSON.stringify({ engine, engineVersion: "v0.0.1", context: 4096 }));
    const unchanged = space.snapshot;
    assert.match(shell.execute(`config diff ${path}`), /UNSUPPORTED_VERSION/);
    assert.throws(() => shell.execute(`config apply ${path}`), /config diff first/);
    assert.deepEqual(space.snapshot, unchanged);
  }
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
