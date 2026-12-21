import assert from "node:assert/strict";
import { test } from "node:test";
import { type Action, type Device, Workspace } from "../src/workspace.ts";

type Payload<T = Action> = T extends Action ? Omit<T, "id" | "source" | "expectedRevision"> : never;

function dispatch(workspace: Workspace, action: Payload, expectedRevision?: number) {
  return workspace.dispatch({ ...action, id: "test-action", source: "INTERNAL", expectedRevision });
}

function add(
  workspace: Workspace,
  id: string,
  kind: Device["kind"],
  capacityBytes?: number,
  reservedBytes?: number,
) {
  assert.equal(
    dispatch(workspace, {
      type: "CREATE_DEVICE",
      device: { id, kind, name: id, enabled: true, capacityBytes, reservedBytes },
    }).ok,
    true,
  );
}

function setup() {
  const workspace = new Workspace();
  add(workspace, "host", "host");
  add(workspace, "gpu", "gpu", 10, 2);
  add(workspace, "ram", "ram", 20);
  add(workspace, "engine", "engine");
  add(workspace, "endpoint", "endpoint");
  return workspace;
}

test("workspace revises on success, rejects stale edits, and preserves stable references", () => {
  const workspace = setup();
  const link = { id: "host-gpu", kind: "CONTAINS", from: "host", to: "gpu" } as const;
  let calls = 0;
  const stop = workspace.subscribe(() => {
    calls += 1;
  });
  assert.equal(dispatch(workspace, { type: "CONNECT_DEVICES", connection: link }).ok, true);
  assert.equal(
    dispatch(workspace, { type: "UPDATE_DEVICE", target: "gpu", patch: { name: "New label" } }, 0)
      .ok,
    false,
  );
  assert.equal(
    dispatch(
      workspace,
      { type: "UPDATE_DEVICE", target: "gpu", patch: { name: "New label" } },
      workspace.snapshot.revision,
    ).ok,
    true,
  );
  assert.deepEqual(workspace.snapshot.connections, [link]);
  stop();
  assert.equal(dispatch(workspace, { type: "DELETE_DEVICE", target: "gpu" }).ok, true);
  assert.deepEqual(workspace.snapshot.connections, []);
  assert.equal(calls, 2);
});

test("workspace rejects invalid relationships, duplicate links and a fifth GPU", () => {
  const workspace = setup();
  assert.equal(
    dispatch(workspace, {
      type: "CONNECT_DEVICES",
      connection: { id: "bad", kind: "LOADS", from: "gpu", to: "host" },
    }).ok,
    false,
  );
  const connection = { id: "a", kind: "CONTAINS", from: "host", to: "gpu" } as const;
  assert.equal(dispatch(workspace, { type: "CONNECT_DEVICES", connection }).ok, true);
  assert.equal(
    dispatch(workspace, { type: "CONNECT_DEVICES", connection: { ...connection, id: "b" } }).ok,
    false,
  );
  for (let i = 2; i <= 5; i++) {
    assert.equal(
      dispatch(workspace, {
        type: "CREATE_DEVICE",
        device: { id: `gpu${i}`, kind: "gpu", name: `GPU ${i}`, enabled: true, capacityBytes: 1 },
      }).ok,
      i < 5,
    );
  }
});

test("ledger reserves exact bytes atomically and releases only the selected owner", () => {
  const workspace = setup();
  const weight = {
    id: "weight",
    deviceId: "gpu",
    ownerId: "engine",
    kind: "MODEL_WEIGHTS",
    requestedBytes: 8,
    method: "analytical",
  } as const;
  const excess = {
    id: "cache",
    deviceId: "gpu",
    ownerId: "engine",
    kind: "KV_CACHE",
    requestedBytes: 1,
    method: "analytical",
  } as const;
  const backup = workspace.snapshot;
  assert.equal(dispatch(workspace, { type: "ALLOCATE", allocations: [weight, excess] }).ok, false);
  assert.deepEqual(workspace.snapshot, backup);
  const other = { ...excess, deviceId: "ram", ownerId: "endpoint" };
  assert.equal(dispatch(workspace, { type: "ALLOCATE", allocations: [weight, other] }).ok, true);
  assert.equal(dispatch(workspace, { type: "ALLOCATE", allocations: [weight] }).ok, false);
  assert.equal(
    dispatch(workspace, { type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 9 } }).ok,
    false,
  );
  assert.equal(dispatch(workspace, { type: "DELETE_DEVICE", target: "gpu" }).ok, false);
  assert.equal(dispatch(workspace, { type: "RELEASE", target: "engine" }).ok, true);
  const revision = workspace.snapshot.revision;
  assert.equal(dispatch(workspace, { type: "RELEASE", target: "engine" }).revision, revision);
  assert.deepEqual(
    workspace.snapshot.allocations.map(({ id }) => id),
    ["cache"],
  );
  assert.equal(
    dispatch(workspace, { type: "UPDATE_DEVICE", target: "gpu", patch: { enabled: false } }).ok,
    true,
  );
  assert.equal(dispatch(workspace, { type: "ALLOCATE", allocations: [weight] }).ok, false);
});

test("virtual OS installs registry entries and stores bounded virtual environment variables", () => {
  const workspace = setup();
  add(workspace, "win", "os");
  add(workspace, "linux", "os");
  const before = process.env.OLLAMA_NUM_PARALLEL;
  assert.equal(
    dispatch(workspace, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "win", software: "ollama" }).ok,
    false,
  );
  assert.equal(
    dispatch(workspace, {
      type: "CONFIGURE_VIRTUAL_OS",
      target: "win",
      platform: "windows",
      version: "11",
      hostname: "lab-win",
    }).ok,
    true,
  );
  assert.equal(
    dispatch(workspace, {
      type: "CONFIGURE_VIRTUAL_OS",
      target: "linux",
      platform: "linux",
      version: null,
      hostname: "lab-linux",
    }).ok,
    true,
  );
  assert.equal(
    dispatch(workspace, {
      type: "SET_VIRTUAL_ENV",
      target: "win",
      key: "OLLAMA_NUM_PARALLEL",
      value: "2",
    }).ok,
    true,
  );
  assert.equal(process.env.OLLAMA_NUM_PARALLEL, before);
  assert.equal(
    dispatch(workspace, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "win", software: "ollama" }).ok,
    true,
  );
  assert.equal(
    dispatch(workspace, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "linux", software: "vllm" }).ok,
    true,
  );
  assert.equal(
    dispatch(workspace, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "win", software: "ollama" })
      .revision,
    workspace.snapshot.revision,
  );
  assert.deepEqual(
    workspace.snapshot.environments.map(({ variables, software }) => [
      variables.length,
      software[0].support,
    ]),
    [
      [1, "configuration-only"],
      [0, "metadata-only"],
    ],
  );
  assert.equal(
    dispatch(workspace, {
      type: "CONNECT_DEVICES",
      connection: { id: "runtime-os", kind: "RUNS_ON", from: "engine", to: "win" },
    }).ok,
    true,
  );
  assert.equal(
    dispatch(workspace, {
      type: "ALLOCATE",
      allocations: [
        {
          id: "a",
          ownerId: "engine",
          deviceId: "gpu",
          kind: "MODEL_WEIGHTS",
          requestedBytes: 5,
          method: "analytical",
        },
      ],
    }).ok,
    true,
  );
  assert.equal(
    dispatch(workspace, { type: "UNINSTALL_VIRTUAL_SOFTWARE", target: "win", software: "ollama" })
      .ok,
    false,
  );
  assert.equal(dispatch(workspace, { type: "RELEASE", target: "engine" }).ok, true);
  assert.equal(
    dispatch(workspace, { type: "UNINSTALL_VIRTUAL_SOFTWARE", target: "win", software: "ollama" })
      .ok,
    true,
  );
});
