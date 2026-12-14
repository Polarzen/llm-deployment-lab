import assert from "node:assert/strict";
import { test } from "node:test";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("restricted shell drives the actual workspace ledger across capacity boundaries", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  assert.equal(
    workspace.snapshot.allocations.reduce((sum, row) => sum + row.allocatedBytes, 0),
    8_536_870_912,
  );
  assert.throws(() => shell.execute("config set context 8192"), /IN_USE/);
  shell.execute("service stop");
  assert.equal(workspace.snapshot.allocations.length, 0);
  shell.execute("config set context 8192");
  assert.equal(workspace.snapshot.deployment?.context, 8192);
  assert.equal(shell.execute("simulate"), "Simulation\nfailed");
  assert.equal(workspace.snapshot.deployment?.events.at(-1)?.type, "GPU_MEMORY_EXCEEDED");
  assert.equal(workspace.snapshot.allocations.length, 0);
  shell.execute("gpu set --vram 12GiB");
  assert.equal(workspace.snapshot.deployment?.status, "idle");
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  assert.equal(
    workspace.snapshot.allocations.reduce((sum, row) => sum + row.allocatedBytes, 0),
    9_073_741_824,
  );
});

test("E05: identical MHA, GQA and MQA fixtures change only KV geometry", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  shell.execute("gpu set --vram 12GiB");
  for (const [model, expected] of [
    ["dense", 2147483648],
    ["gqa", 536870912],
    ["synthetic-mqa", 67108864],
  ] as const) {
    shell.execute(`model select ${model}`);
    for (const parallel of [1, 2]) {
      shell.execute(`config set parallel ${parallel}`);
      assert.equal(shell.execute("simulate"), "Simulation\nready");
      const result = workspace.snapshot.deployment?.events.at(-1)?.after;
      assert.equal(result?.weightBytes, 8_000_000_000);
      assert.equal(result?.kvBytes, expected * parallel);
      shell.execute("service stop");
      assert.equal(workspace.snapshot.allocations.length, 0);
    }
  }
});

test("E07: exact pool conservation, other owners, and dual one-byte deficits", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  const base = { source: "GUI", id: "dual" } as const;
  const other = workspace.dispatch({
    ...base,
    type: "CREATE_DEVICE",
    device: { id: "other", kind: "engine", name: "Other", enabled: true },
  });
  assert.ok(other.ok);
  for (const [pool, amount] of [
    ["gpu", 23],
    ["ram", 37],
  ] as const) {
    const allocated = workspace.dispatch({
      ...base,
      type: "ALLOCATE",
      allocations: [
        {
          id: `other-${pool}`,
          ownerId: "other",
          deviceId: pool,
          kind: "MODEL_WEIGHTS",
          requestedBytes: amount,
          method: "configured",
        },
      ],
    });
    assert.ok(allocated.ok);
  }
  const persistent = workspace.snapshot.allocations;
  const check = () =>
    workspace.snapshot.deployment?.events.find((event) => event.type === "RESOURCE_CHECK_COMPLETED")
      ?.after.capacity;
  shell.execute("config set gpuLayers 0");
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  assert.equal(check()?.gpu.requiredBytes, 0);
  assert.equal(check()?.ram.requiredBytes, 8_536_870_912);
  shell.execute("service stop");
  assert.deepEqual(workspace.snapshot.allocations, persistent);
  shell.execute("config set gpuLayers 16");
  const exact = 4_268_435_456;
  const resize = (delta: number) => {
    for (const [pool, outside] of [
      ["gpu", 23],
      ["ram", 37],
    ] as const) {
      const result = workspace.dispatch({
        ...base,
        type: "UPDATE_DEVICE",
        target: pool,
        patch: { capacityBytes: exact + 100 + outside + delta, reservedBytes: 100 },
      });
      assert.ok(result.ok);
    }
  };
  resize(0);
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  for (const pool of ["gpu", "ram"] as const)
    assert.deepEqual(check()?.[pool], { requiredBytes: exact, availableBytes: exact, fits: true });
  const own = workspace.snapshot.allocations.filter((row) => row.ownerId === "engine");
  assert.equal(
    own
      .filter((row) => row.kind === "MODEL_WEIGHTS")
      .reduce((sum, row) => sum + row.allocatedBytes, 0),
    8_000_000_000,
  );
  assert.equal(
    own.filter((row) => row.kind === "KV_CACHE").reduce((sum, row) => sum + row.allocatedBytes, 0),
    536_870_912,
  );
  shell.execute("service stop");
  resize(-1);
  assert.equal(shell.execute("simulate"), "Simulation\nfailed");
  for (const pool of ["gpu", "ram"] as const)
    assert.deepEqual(check()?.[pool], {
      requiredBytes: exact,
      availableBytes: exact - 1,
      fits: false,
    });
  assert.deepEqual(
    workspace.snapshot.deployment?.events.slice(-2).map((event) => event.type),
    ["GPU_MEMORY_EXCEEDED", "SYSTEM_MEMORY_EXCEEDED"],
  );
  assert.deepEqual(workspace.snapshot.allocations, persistent);
});

test("invalid shell input and incomplete virtual deployments do not mutate state", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  for (const input of [
    "cmd.exe /c dir",
    "pwsh",
    "ollama pull example",
    "config set context 999999",
  ]) {
    const before = workspace.snapshot;
    assert.throws(() => shell.execute(input));
    assert.deepEqual(workspace.snapshot, before);
  }
  shell.execute("engine set ollama");
  const before = workspace.snapshot;
  assert.throws(() => shell.execute("simulate"), /Install the selected virtual engine/);
  assert.deepEqual(workspace.snapshot, before);
});
