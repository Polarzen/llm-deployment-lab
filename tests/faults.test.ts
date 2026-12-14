import assert from "node:assert/strict";
import test from "node:test";
import { previewFaultDisable } from "../src/fault-repair.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { makeTrace, replayTrace } from "../src/run-trace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const fixture = () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  return { workspace, shell };
};
const cases = [
  ["fault add vram-pressure a gpu 67108864", "GPU_MEMORY_EXCEEDED"],
  ["fault add ram-pressure a ram 9663676416", "SYSTEM_MEMORY_EXCEEDED"],
  ["fault add gpu-unavailable a gpu", "GPU_DEVICE_UNAVAILABLE"],
  ["fault add metadata-missing a model kvHeads", "MODEL_METADATA_MISSING"],
  ["fault add engine-conflict a engine v0.0.1", "ENGINE_PROFILE_CONFLICT"],
] as const;

for (const [command, diagnostic] of cases) {
  test(`fault triggers only at its stage and can be reviewed and cleared: ${diagnostic}`, () => {
    const { workspace, shell } = fixture();
    if (diagnostic === "SYSTEM_MEMORY_EXCEEDED") shell.execute("config set gpuLayers 0");
    shell.execute("simulate");
    const baseline = workspace.snapshot.deployment?.events;
    const baselineLedger = workspace.snapshot.allocations;
    assert.equal(workspace.snapshot.deployment?.status, "ready");
    shell.execute("service stop");
    const devices = workspace.snapshot.devices;
    shell.execute(command);
    shell.execute("simulation start");
    assert.equal(workspace.snapshot.deployment?.events.length, 0);
    shell.execute("simulation step");
    assert.equal(workspace.snapshot.deployment?.events.length, 1);
    if (diagnostic !== "ENGINE_PROFILE_CONFLICT")
      assert.equal(workspace.snapshot.deployment?.events[0].type, "CONFIG_VALIDATED");
    shell.execute("simulate");
    const failed = workspace.snapshot;
    assert.equal(failed.deployment?.status, "failed");
    const run = workspace.lastRun;
    assert.ok(run);
    const replayed = replayTrace(makeTrace(run));
    assert.ok(replayed.ok);
    assert.equal(replayed.status, "failed");
    assert.deepEqual(workspace.snapshot, failed);
    assert.deepEqual(failed.devices, devices);
    assert.deepEqual(failed.allocations, []);
    const events = failed.deployment?.events ?? [];
    const injected = events.findIndex((event) => event.type === "FAULT_APPLIED");
    assert.ok(injected >= 0 && injected < events.findIndex((event) => event.type === diagnostic));
    if (diagnostic === "GPU_MEMORY_EXCEEDED" || diagnostic === "SYSTEM_MEMORY_EXCEEDED") {
      const cap = events.find((event) => event.type === "RESOURCE_CHECK_COMPLETED")?.after.capacity;
      assert.ok(cap);
      const pool = diagnostic === "GPU_MEMORY_EXCEEDED" ? cap.gpu : cap.ram;
      assert.equal(pool.requiredBytes, 8_536_870_912);
      assert.equal(
        pool.requiredBytes - pool.availableBytes,
        diagnostic === "GPU_MEMORY_EXCEEDED" ? 14_045_184 : 1_020_678_144,
      );
    }
    shell.execute("simulation reset");
    shell.execute("simulate");
    assert.deepEqual(workspace.snapshot.deployment?.events, events);
    const before = workspace.snapshot;
    const preview = previewFaultDisable(before, "a");
    assert.equal(preview.before.status, "failed");
    assert.equal(preview.after.status, "ready");
    assert.deepEqual(workspace.snapshot, before);
    shell.execute("fault preview-disable a");
    shell.execute("fault cancel");
    assert.throws(() => shell.execute("fault apply-disable a"), /Preview this repair/);
    assert.deepEqual(workspace.snapshot, before);
    shell.execute("fault preview-disable a");
    shell.execute("fault apply-disable a");
    assert.equal(workspace.snapshot.deployment?.status, "idle");
    assert.deepEqual(workspace.snapshot.allocations, []);
    shell.execute("simulate");
    assert.deepEqual(workspace.snapshot.deployment?.events, baseline);
    assert.deepEqual(workspace.snapshot.allocations, baselineLedger);
  });
}

test("combined faults share the ordered pipeline and never allocate either pool on failure", () => {
  const { workspace, shell } = fixture();
  shell.execute("config set gpuLayers 16");
  shell.execute("fault add ram-pressure z ram 15032385536");
  shell.execute("fault add vram-pressure a gpu 7516192768");
  shell.execute("simulate");
  const events = workspace.snapshot.deployment?.events ?? [];
  const triggered = events.flatMap((event) =>
    event.type === "FAULT_APPLIED" ? [event.target] : [],
  );
  assert.deepEqual(triggered, ["gpu", "ram"]);
  assert.deepEqual(
    events.slice(-2).map((event) => event.type),
    ["GPU_MEMORY_EXCEEDED", "SYSTEM_MEMORY_EXCEEDED"],
  );
  const cap = events.find((event) => event.type === "RESOURCE_CHECK_COMPLETED")?.after.capacity;
  assert.deepEqual(cap, {
    gpu: { requiredBytes: 4_268_435_456, availableBytes: 1_073_741_824, fits: false },
    ram: { requiredBytes: 4_268_435_456, availableBytes: 2_147_483_648, fits: false },
  });
  assert.deepEqual(workspace.snapshot.allocations, []);
  const run = workspace.lastRun;
  assert.ok(run);
  const replayed = replayTrace(makeTrace(run));
  assert.ok(replayed.ok);
  assert.equal(replayed.status, "failed");
});

test("fault plans reject invalid targets and stale repair previews", () => {
  const { workspace, shell } = fixture();
  const before = workspace.snapshot;
  assert.throws(() => shell.execute("fault add vram-pressure a model 5"), /matching pool/);
  assert.throws(
    () => shell.execute("fault add metadata-missing a model unknown"),
    /Expected layers/,
  );
  assert.deepEqual(workspace.snapshot, before);
  shell.execute("fault add gpu-unavailable a gpu");
  shell.execute("fault preview-disable a");
  shell.execute("fault add metadata-missing b model kvHeads");
  const revised = workspace.snapshot;
  assert.throws(() => shell.execute("fault apply-disable a"), /CONFLICT/);
  assert.deepEqual(workspace.snapshot, revised);
});
