import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { workspaceContextCapacity } from "../src/deployment.ts";
import { copyBaseline, decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { phase3ResourceRules } from "../src/resource-evidence.ts";
import { replayTrace } from "../src/run-trace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const historic = readFileSync(
  new URL("../examples/phase2-migration/traced-ab-v2.llmlab", import.meta.url),
  "utf8",
);
const setLayout = {
  type: "SET_RESOURCE_PROFILE",
  id: "layout",
  source: "GUI",
  profile: {
    rule: phase3ResourceRules,
    kvLayout: "q8_0-q8_0",
    source: "GUI",
    location: "kvLayout",
  },
} as const;

test("P3-11/12: workspace bills new K and V, and strictly separates v2/trace v1 from v3/trace v2", () => {
  const original = decodeExperiment(historic);
  const ab = copyBaseline(original);
  assert.ok(ab.b);
  const a = ab.a.workspace,
    b = ab.b.workspace;
  const immutable = a.snapshot;
  assert.equal(a.dispatch(setLayout).ok, false);
  const shell = new WorkspaceShell(b);
  shell.execute("config set context 8192");
  assert.equal(b.dispatch(setLayout).ok, true);
  const queryInput = b.snapshot;
  const result = workspaceContextCapacity(queryInput);
  assert.equal(result.status, "bounded");
  if (result.status !== "bounded") return assert.fail("Expected context limit");
  assert.equal(result.max.context, 8472);
  assert.deepEqual(b.snapshot, queryInput);
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  const s = b.snapshot;
  assert.equal(
    s.allocations
      .filter(({ kind }) => kind === "MODEL_WEIGHTS")
      .reduce((sum, x) => sum + x.allocatedBytes, 0),
    8_000_000_000,
  );
  assert.equal(
    s.allocations
      .filter(({ kind }) => kind === "KV_CACHE")
      .reduce((sum, x) => sum + x.allocatedBytes, 0),
    570_425_344,
  );
  const cache = s.deployment?.events.find((event) => event.type === "KV_CACHE_ESTIMATED");
  assert.equal(cache?.diagnostic.rule, phase3ResourceRules);
  assert.equal(s.deployment?.status, "ready");
  assert.throws(() => workspaceContextCapacity(s), /Stop/);
  assert.equal(b.dispatch({ ...setLayout, expectedRevision: queryInput.revision }).ok, false);
  shell.execute("service stop");
  assert.equal(b.snapshot.allocations.length, 0);
  const json = encodeExperiment(ab, true);
  const raw = JSON.parse(json);
  assert.equal(raw.schemaVersion, 3);
  assert.equal(raw.a.trace.versions.schemaVersion, 1);
  assert.equal(raw.b.trace.versions.schemaVersion, 2);
  assert.equal(raw.b.trace.versions.resource, phase3ResourceRules);
  const reopened = decodeExperiment(json);
  assert.equal(encodeExperiment(reopened), json);
  assert.equal(reopened.a.workspace.inputsFrozen, true);
  assert.equal(reopened.b?.workspace.snapshot.resourceProfile?.kvLayout, "q8_0-q8_0");
  assert.ok(reopened.a.importedTrace && reopened.b?.importedTrace);
  assert.equal(replayTrace(reopened.a.importedTrace).ok, true);
  const before = reopened.b.workspace.snapshot;
  assert.equal(before.deployment?.status, "idle");
  assert.equal(replayTrace(reopened.b.importedTrace).ok, true);
  assert.deepEqual(reopened.b.workspace.snapshot, before);
  assert.deepEqual(a.snapshot, immutable);
  const changed = structuredClone(reopened.b.importedTrace);
  changed.expected.events[3].diagnostic.rule = "altered";
  assert.deepEqual(replayTrace(changed), {
    ok: false,
    at: "events[4].diagnostic.rule",
    reason: "Recorded evidence differs from recomputation",
  });
  raw.b.trace.versions.resource = "future";
  assert.throws(() => decodeExperiment(JSON.stringify(raw)), /Unsupported trace/);
  const legacy = JSON.parse(historic);
  legacy.b.resourceProfile = setLayout.profile;
  assert.throws(() => decodeExperiment(JSON.stringify(legacy)), /Invalid experiment fields/);
});

test("new resource profile changes are atomic and do not imply eligibility for arbitrary model geometry", () => {
  const b = decodeExperiment(historic).b?.workspace;
  assert.ok(b);
  const shell = new WorkspaceShell(b);
  shell.execute("config set gpuLayers 28");
  shell.execute("model select qwen3-0.6b");
  const before = b.snapshot;
  assert.equal(b.dispatch(setLayout).ok, false);
  assert.deepEqual(b.snapshot, before);
  assert.equal(
    b.dispatch({
      ...setLayout,
      profile: { ...setLayout.profile, source: "JSON", location: "C:/private.json:kvLayout" },
    }).ok,
    false,
  );
  assert.deepEqual(b.snapshot, before);
});

import {
  applyContext,
  applyLayout,
  previewContext,
  previewLayout,
} from "../src/resource-actions.ts";

test("P3-10: equivalent GUI, Shell and JSON inputs use one workspace, preserve provenance and check revisions", () => {
  const a = decodeExperiment(historic).b?.workspace;
  const b = decodeExperiment(historic).b?.workspace;
  const c = decodeExperiment(historic).b?.workspace;
  assert.ok(a && b && c);
  const as = new WorkspaceShell(a),
    bs = new WorkspaceShell(b),
    cs = new WorkspaceShell(c);
  const initial = a.snapshot;
  const gui = previewLayout(a, "q8_0-q8_0", "GUI");
  assert.deepEqual(a.snapshot, initial);
  assert.throws(() => applyLayout(b, gui, "GUI"), /different scene/);
  applyLayout(a, gui, "GUI");
  const sb = b.snapshot;
  assert.match(bs.execute("config set kvLayout q8_0-q8_0"), /config kv confirm/);
  assert.deepEqual(b.snapshot, sb);
  bs.execute("config kv cancel");
  assert.throws(() => bs.execute("config kv confirm"), /Preview/);
  bs.execute("config set kvLayout q8_0-q8_0");
  bs.execute("config set context 4096");
  const revised = b.snapshot;
  assert.throws(() => bs.execute("config kv confirm"), /revision/);
  assert.deepEqual(b.snapshot, revised);
  bs.execute("config set kvLayout q8_0-q8_0");
  bs.execute("config kv confirm");
  assert.ok(
    c.dispatch({
      type: "EDIT_VIRTUAL_FILE",
      mode: "write",
      path: "/config/phase3.json",
      text: '{"context":4096,"kvLayout":"q8_0-q8_0"}',
      source: "GUI",
      id: "json",
    }).ok,
  );
  const pending = c.snapshot;
  assert.match(cs.execute("config diff /config/phase3.json"), /resourceDiff/);
  assert.deepEqual(c.snapshot, pending);
  cs.execute("config apply /config/phase3.json");
  assert.equal(a.snapshot.resourceProfile?.source, "GUI");
  assert.equal(b.snapshot.resourceProfile?.source, "Shell");
  assert.deepEqual(c.snapshot.resourceProfile, {
    rule: phase3ResourceRules,
    kvLayout: "q8_0-q8_0",
    source: "JSON",
    location: "/config/phase3.json:kvLayout",
  });
  const limits = [a, b, c].map((w) => workspaceContextCapacity(w.snapshot));
  assert.deepEqual(limits[0], limits[1]);
  assert.deepEqual(limits[1], limits[2]);
  const limit = limits[0];
  assert.equal(limit?.status, "bounded");
  if (limit?.status !== "bounded") return assert.fail("Expected a bounded query");
  assert.equal(limit.max.context, 7508);
  const cap = previewContext(a);
  assert.throws(() => applyContext(b, cap, "GUI"), /different scene/);
  applyContext(a, cap, "GUI");
  assert.equal(a.snapshot.deployment?.context, limit.max.context);
  assert.equal(a.snapshot.deployment?.status, "idle");
  assert.match(bs.execute("capacity context"), new RegExp(String(limit.max.context)));
  bs.execute("capacity apply");
  assert.equal(b.snapshot.deployment?.context, limit.max.context);
  assert.equal(b.snapshot.allocations.length, 0);
  as.execute("simulate");
  assert.match(as.execute("resource explain"), /q8_0-q8_0/);
});

import { describePhase3Manifest } from "../src/resource-evidence.ts";
import { parseTeachingManifest, teachingPreset } from "../src/teaching-manifest.ts";

test("P3-02/03/12: the teaching input is editable, bounded, persisted, and isolated", () => {
  const old = decodeExperiment(historic);
  const s = old.b;
  assert.ok(s);
  const before = s.workspace.snapshot;
  s.teachingManifest = teachingPreset("mixed");
  const evidence = describePhase3Manifest(s.teachingManifest);
  assert.equal(evidence.encodedTensors.bytes, 264);
  assert.equal(evidence.containerFile.bytes, 416);
  const encoded = encodeExperiment(old);
  const raw = JSON.parse(encoded);
  assert.equal(raw.schemaVersion, 3);
  assert.deepEqual(raw.b.teachingManifest, s.teachingManifest);
  assert.equal(Object.hasOwn(raw.a, "teachingManifest"), false);
  assert.equal(Object.hasOwn(raw.b.teachingManifest, "containerFile"), false);
  const result = decodeExperiment(encoded);
  assert.ok(result.b?.teachingManifest);
  assert.deepEqual(describePhase3Manifest(result.b.teachingManifest), evidence);
  assert.deepEqual(s.workspace.snapshot, before);
  const input = JSON.stringify({ ...s.teachingManifest, complete: false });
  assert.equal(describePhase3Manifest(parseTeachingManifest(input)).encodedTensors.bytes, null);
  assert.throws(
    () => parseTeachingManifest('{"complete":true,"tensors":[{"shape":[31],"encoding":"Q4_1"}]}'),
    /divisible/,
  );
  assert.throws(
    () =>
      parseTeachingManifest(
        '{"complete":true,"tensors":[],"synthetic":{"headerBytes":77,"alignment":33}}',
      ),
    /power of two/,
  );
  assert.throws(
    () => parseTeachingManifest('{"complete":true,"tensors":[],"path":"C:\\tmp"}'),
    /fields/,
  );
  raw.b.teachingManifest.tensors = Array(65).fill({ shape: [64], encoding: "Q4_1" });
  assert.throws(() => decodeExperiment(JSON.stringify(raw)), /tensor count/);
});

import { compareScenarios, type Experiment } from "../src/experiment.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";

test("P3-11: cross-version A/B has equal weights and exact K/V and GPU deltas", () => {
  const a = createReferenceWorkspace();
  const as = new WorkspaceShell(a);
  as.execute("config set context 8192");
  const initial: Experiment = {
    projectId: "p3-ab",
    name: "P3 A/B",
    createdAt: "2026-12-14T00:00:00.000Z",
    active: "A",
    a: { workspace: a, positions: new Map() },
  };
  const twin = copyBaseline(initial);
  assert.ok(twin.b);
  const b = twin.b.workspace;
  const bs = new WorkspaceShell(b);
  applyLayout(b, previewLayout(b, "q8_0-q8_0", "GUI"), "GUI");
  const idle = compareScenarios(twin);
  assert.equal(idle?.tokenDelta, 3972);
  assert.equal(idle?.byteDelta.kv, null);
  assert.equal(as.execute("simulate"), "Simulation\nfailed");
  assert.equal(bs.execute("simulate"), "Simulation\nready");
  const diff = compareScenarios(twin);
  assert.ok(diff);
  assert.equal(diff.byteDelta.weights, 0);
  assert.equal(diff.byteDelta.kv, -503_316_480);
  assert.equal(diff.byteDelta.gpu, -503_316_480);
  assert.equal(diff.byteDelta.k, -251_658_240);
  assert.equal(diff.byteDelta.v, -251_658_240);
  assert.equal(diff.difference?.step, 4);
  assert.deepEqual(diff.inputChanges, ["kvRule", "kvLayout"]);
  assert.equal(diff.a.status, "failed");
  assert.equal(diff.b.status, "ready");
});

test("P3-08: quantized K/V placement conserves both pools with independent owners and pressure", () => {
  const w = createReferenceWorkspace();
  const sh = new WorkspaceShell(w);
  applyLayout(w, previewLayout(w, "q8_0-q8_0", "GUI"), "GUI");
  const base = { source: "GUI", id: "p3-two-pool" } as const;
  assert.ok(
    w.dispatch({
      ...base,
      type: "CREATE_DEVICE",
      device: { id: "other", kind: "engine", name: "Other", enabled: true },
    }).ok,
  );
  for (const [pool, bytes] of [
    ["gpu", 23],
    ["ram", 37],
  ] as const)
    assert.ok(
      w.dispatch({
        ...base,
        type: "ALLOCATE",
        allocations: [
          {
            id: `other-${pool}`,
            ownerId: "other",
            deviceId: pool,
            kind: "MODEL_WEIGHTS",
            method: "configured",
            requestedBytes: bytes,
          },
        ],
      }).ok,
    );
  const persistent = w.snapshot.allocations;
  const capacity = () =>
    w.snapshot.deployment?.events.find((event) => event.type === "RESOURCE_CHECK_COMPLETED")?.after
      .capacity;
  const total = 8_000_000_000 + 69_632 * 4096;
  for (const [layers, gpu, ram] of [
    [0, 0, total],
    [16, total / 2, total / 2],
    [32, total, 0],
  ] as const) {
    sh.execute(`config set gpuLayers ${layers}`);
    assert.equal(sh.execute("simulate"), "Simulation\nready");
    assert.equal(capacity()?.gpu.requiredBytes, gpu);
    assert.equal(capacity()?.ram.requiredBytes, ram);
    for (const [pool, need] of [
      ["gpu", gpu],
      ["ram", ram],
    ] as const)
      assert.equal(
        w.snapshot.allocations
          .filter((a) => a.deviceId === pool && a.ownerId === "engine")
          .reduce((sum, a) => sum + a.allocatedBytes, 0),
        need,
      );
    sh.execute("service stop");
    assert.deepEqual(w.snapshot.allocations, persistent);
  }
  sh.execute("config set gpuLayers 16");
  const exact = 4_142_606_336;
  assert.equal(total / 2, exact);
  for (const [pool, bytes] of [
    ["gpu", 23],
    ["ram", 37],
  ] as const) {
    assert.ok(
      w.dispatch({
        ...base,
        type: "UPDATE_DEVICE",
        target: pool,
        patch: { capacityBytes: exact + 100 + bytes + 2, reservedBytes: 100 },
      }).ok,
    );
    assert.ok(
      w.dispatch({
        ...base,
        type: "PUT_FAULT",
        fault: {
          id: `tight-${pool}`,
          kind: pool === "gpu" ? "vram-pressure" : "ram-pressure",
          target: pool,
          duration: "run",
          enabled: true,
          bytes: 3,
        },
      }).ok,
    );
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(sh.execute("simulate"), "Simulation\nfailed");
    for (const pool of ["gpu", "ram"] as const)
      assert.deepEqual(capacity()?.[pool], {
        requiredBytes: exact,
        availableBytes: exact - 1,
        fits: false,
      });
    assert.deepEqual(w.snapshot.allocations, persistent);
    sh.execute("service stop");
  }
});
