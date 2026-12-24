import assert from "node:assert/strict";
import { test } from "node:test";
import { schedulingReference } from "../examples/phase19.ts";
import {
  copyBaseline,
  decodeExperiment,
  type Experiment,
  encodeExperiment,
  projectWriteSchema,
} from "../src/experiment.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

for (const [prefix, schema] of [
  [0, 5],
  [384, 6],
] as const) {
  test(`P26-10: copies MLA with formal prefix ${prefix} without copying the trace`, () => {
    const workspace = schedulingReference("sglang", 8192, 2, "lab:moe-mla-4b", prefix);
    const shell = new WorkspaceShell(workspace);
    shell.execute("fault add vram-pressure pressure gpu 1");
    shell.execute("simulate");
    shell.execute("service stop");
    assert(workspace.lastRun);
    const original: Experiment = {
      projectId: "phase26-copy",
      name: "Phase 26 copy",
      createdAt: "2026-12-19T00:00:00.000Z",
      active: "A",
      a: { workspace, positions: new Map() },
    };
    const project = decodeExperiment(encodeExperiment(original, true));
    assert.equal(projectWriteSchema(project, false), schema);
    assert(project.a.importedTrace);
    const copied = copyBaseline(project);
    assert(copied.b);
    assert.equal(copied.active, "B");
    const state = copied.b.workspace.snapshot;
    assert.equal(state.deployment?.model, "lab:moe-mla-4b");
    assert.equal(state.deployment?.sharedPrefixTokens ?? 0, prefix);
    assert.equal(state.deployment?.status, "idle");
    assert.deepEqual(state.faults, project.a.workspace.snapshot.faults);
    assert.deepEqual(state.allocations, []);
    assert.equal(copied.b.importedTrace, undefined);
    assert.equal(copied.b.workspace.lastRun, undefined);
    assert.throws(
      () => new WorkspaceShell(project.a.workspace).execute("config set context 4096"),
      /frozen/,
    );
  });
}

for (const active of ["A", "B"] as const) {
  test(`P26-10: rejects a copy while ${active} is running and preserves both scene inputs`, () => {
    const workspace = schedulingReference("sglang", 8192, 2, "lab:moe-mla-4b", 384);
    const original: Experiment = {
      projectId: "phase26-copy-rejected",
      name: "Phase 26 rejected copy",
      createdAt: "2026-12-19T00:00:00.000Z",
      active: "A",
      a: { workspace, positions: new Map() },
    };
    const project = active === "A" ? original : copyBaseline(original);
    const live = active === "A" ? project.a : project.b;
    assert(live);
    const shell = new WorkspaceShell(live.workspace);
    shell.execute("simulation start");
    assert.equal(live.workspace.snapshot.deployment?.status, "running");
    const beforeA = structuredClone(project.a.workspace.snapshot);
    const beforeB = project.b ? structuredClone(project.b.workspace.snapshot) : undefined;
    const beforeRun = live.workspace.lastRun;

    assert.throws(() => copyBaseline(project), /Stop A and any existing B before copying/);
    assert.equal(project.active, active);
    assert.deepEqual(project.a.workspace.snapshot, beforeA);
    assert.deepEqual(project.b?.workspace.snapshot, beforeB);
    assert.deepEqual(live.workspace.lastRun, beforeRun);
    assert.equal(project.a.workspace.inputsFrozen, active === "B");

    shell.execute("service stop");
    if (active === "A") {
      // A must still be editable until a copy actually succeeds.
      shell.execute("config set context 4096");
      assert.equal(live.workspace.inputsFrozen, false);
    }
    assert.equal(copyBaseline(project).active, "B");
  });
}
