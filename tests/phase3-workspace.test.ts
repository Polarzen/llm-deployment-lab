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
