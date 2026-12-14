import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GiB } from "../src/domain.ts";
import {
  compareScenarios,
  copyBaseline,
  decodeExperiment,
  encodeExperiment,
  previewGpuResize,
  switchScene,
} from "../src/experiment.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const legacy = readFileSync(
  new URL("../examples/phase1-reference-v1.llmlab", import.meta.url),
  "utf8",
);
test("E01 through E04 use the real v1 fixture and isolated domains", () => {
  const migrated = decodeExperiment(legacy);
  const aw = migrated.a.workspace;
  assert.equal(aw.snapshot.deployment?.status, "idle");
  assert.equal(aw.snapshot.deployment?.context, 8192);
  assert.equal(aw.snapshot.devices.length, 7);
  assert.deepEqual(aw.snapshot.allocations, []);
  assert.equal(aw.snapshot.deployment?.events.length, 0);
  const a = new WorkspaceShell(aw);
  a.execute("config set context 4096");
  const project = copyBaseline(migrated);
  const bw = project.b?.workspace;
  assert.ok(bw);
  const b = new WorkspaceShell(bw);
  assert.throws(() => a.execute("config set context 8192"), /frozen/);
  assert.throws(() => a.execute("write /config/immutable.txt x"), /frozen/);
  a.execute("simulate");
  const stable = aw.snapshot;
  assert.equal(stable.deployment?.status, "ready");
  assert.equal(
    stable.allocations.reduce((sum, item) => sum + item.allocatedBytes, 0),
    8_536_870_912,
  );
  b.execute("config set context 8192");
  b.execute("simulate");
  const compared = compareScenarios(project);
  assert.ok(compared);
  assert.equal(compared.a.exact.weights, 8_000_000_000);
  assert.equal(compared.a.exact.kv, 536_870_912);
  assert.equal(compared.b.exact.kv, 1_073_741_824);
  assert.equal(compared.b.exact.gpu, 9_073_741_824);
  assert.equal(compared.byteDelta.kv, 536_870_912);
  assert.deepEqual(compared.inputChanges, ["context"]);
  assert.equal(compared.byteDelta.storage, null);
  assert.equal(bw.snapshot.deployment?.status, "failed");
  assert.equal(bw.snapshot.allocations.length, 0);
  const failed = bw.snapshot;
  assert.ok(project.b);
  const repair = previewGpuResize(project.b, 12 * GiB);
  assert.equal(repair.before.status, "failed");
  assert.equal(repair.after.status, "ready");
  assert.equal(repair.before.capacity?.requiredBytes, 9_073_741_824);
  assert.equal(
    (repair.before.capacity?.requiredBytes ?? 0) - (repair.before.capacity?.availableBytes ?? 0),
    483_807_232,
  );
  assert.deepEqual(bw.snapshot, failed);
  assert.deepEqual(aw.snapshot, stable);
  const applied = bw.dispatch({
    type: "UPDATE_DEVICE",
    target: repair.target,
    patch: { capacityBytes: repair.capacityBytes },
    id: "repair",
    source: "GUI",
    expectedRevision: repair.revision,
  });
  assert.equal(applied.ok, true);
  b.execute("simulate");
  assert.equal(bw.snapshot.deployment?.status, "ready");
  assert.equal(
    bw.snapshot.allocations.reduce((sum, item) => sum + item.allocatedBytes, 0),
    9_073_741_824,
  );
  b.execute("service stop");
  assert.equal(bw.snapshot.allocations.length, 0);
  assert.deepEqual(aw.snapshot, stable);
  assert.equal(switchScene(project, "A").active, "A");
});

test("v2 preserves each independent scene, bounded inputs and positions, but stops runtime", () => {
  const base = decodeExperiment(legacy);
  const a = new WorkspaceShell(base.a.workspace);
  a.execute("config set context 4096");
  a.execute("write /config/example.txt baseline");
  base.a.positions.set("host", { x: 10, y: 20 });
  const project = copyBaseline(base);
  assert.ok(project.b);
  const b = new WorkspaceShell(project.b.workspace);
  b.execute("write /config/example.txt candidate");
  const candidatePosition = project.b.positions.get("host");
  assert.ok(candidatePosition);
  candidatePosition.x = 99;
  assert.equal(project.a.positions.get("host")?.x, 10);
  b.execute("fault add vram-pressure pressure gpu 67108864");
  b.execute("simulate");
  a.execute("simulate");
  const serialized = encodeExperiment(project);
  const restored = decodeExperiment(serialized);
  assert.equal(encodeExperiment(restored), serialized);
  assert.equal(restored.active, "B");
  assert.equal(restored.a.workspace.inputsFrozen, true);
  assert.equal(restored.b?.workspace.inputsFrozen, false);
  for (const scene of [restored.a, restored.b]) {
    assert.equal(scene?.workspace.snapshot.deployment?.status, "idle");
    assert.equal(scene?.workspace.snapshot.allocations.length, 0);
    assert.equal(scene?.workspace.snapshot.deployment?.events.length, 0);
  }
  assert.equal(restored.a.workspace.snapshot.files[0].text, "baseline");
  assert.equal(restored.b?.workspace.snapshot.files[0].text, "candidate");
  assert.equal(restored.b?.workspace.snapshot.faults?.[0].id, "pressure");
  assert.equal(restored.b?.positions.get("host")?.x, 99);
  for (const mutate of [
    (payload: Record<string, unknown>) => {
      payload.schemaVersion = 3;
    },
    (payload: Record<string, unknown>) => {
      payload.active = "C";
    },
    (payload: Record<string, unknown>) => {
      payload.rules = {};
    },
    (payload: Record<string, unknown>) => {
      payload.allocations = [];
    },
  ]) {
    const bad = JSON.parse(serialized);
    mutate(bad);
    assert.throws(() => decodeExperiment(JSON.stringify(bad)));
  }
  assert.throws(
    () => decodeExperiment(serialized.replace('"active": "B"', '"active": "B", "active": "A"')),
    /Duplicate/,
  );
  assert.throws(() => decodeExperiment(" ".repeat(1_048_577)), /exceeds/);
  assert.throws(() => decodeExperiment("[".repeat(22) + "]".repeat(22)), /nesting/);
  assert.equal(encodeExperiment(restored), serialized);
});
