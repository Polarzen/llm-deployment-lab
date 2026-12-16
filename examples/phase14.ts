import assert from "node:assert/strict";
import { compareDiagnosis, poolStatus } from "../src/deployment-diagnosis.ts";
import { workspaceModels } from "../src/model-registry.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import type { Action } from "../src/workspace.ts";
import { deviceLabels, modelOptions } from "../src/workspace-identity.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

type Input<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;
function fixture() {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  const act = (action: Input) => {
    const result = workspace.dispatch({ ...action, id: "example", source: "GUI" });
    assert(result.ok, JSON.stringify(result));
  };
  return { workspace, act, run: (command: string) => shell.execute(command) };
}
const ids = ["model-A-123456", "model-B-123456"];
for (const order of [ids, [...ids].reverse()]) {
  const { workspace, act, run } = fixture();
  for (const id of order)
    act({ type: "CREATE_DEVICE", device: { id, name: "本地模型", kind: "model", enabled: true } });
  const names = deviceLabels(workspace.snapshot.devices);
  assert.notEqual(names.get(ids[0]), names.get(ids[1]));
  act({ type: "DISCONNECT_DEVICES", target: "loads" });
  act({
    type: "CONNECT_DEVICES",
    connection: { id: "second", kind: "LOADS", from: "engine", to: ids[1] },
  });
  const plan = workspace.snapshot.deployment;
  assert(plan);
  const { status, events, ...settings } = plan;
  act({ type: "CONFIGURE_DEPLOYMENT", settings: { ...settings, modelDeviceId: ids[1] } });
  act({
    type: "PUT_FAULT",
    fault: {
      id: "hide",
      duration: "run",
      enabled: true,
      kind: "metadata-missing",
      target: ids[1],
      field: "kvHeads",
    },
  });
  run("simulate");
  const [record] = workspace.diagnoses;
  assert.equal(record.binding.modelDevice.id, ids[1]);
  assert.equal(record.events.find((e) => e.fault)?.ids[0], ids[1]);
  act({ type: "UPDATE_DEVICE", target: ids[1], patch: { name: "节点" } });
  act({ type: "UPDATE_DEVICE", target: "engine", patch: { name: "节点" } });
  const renamed = deviceLabels(workspace.snapshot.devices);
  assert.notEqual(renamed.get("engine"), renamed.get(ids[1]));
  assert.equal(workspace.snapshot.deployment?.modelDeviceId, ids[1]);
  assert.equal(workspace.diagnoses[0].binding.modelDevice.name, "本地模型");
  console.log(
    order.map((id) => [id, names.get(id)]),
    record.events.at(-1),
  );
}
const { workspace, run } = fixture();
for (const command of [
  "config set context 8192",
  "simulate",
  "gpu set --vram 12GiB",
  "simulate",
  "service stop",
])
  run(command);
const [failed, ready] = workspace.diagnoses;
assert.deepEqual(
  workspace.diagnoses.map((r) => [
    r.check,
    r.events.at(-1)?.id,
    r.accounts[0].margin,
    r.accounts[0].added,
  ]),
  [
    [5, 6, -483807232, 0],
    [5, 6, 3811160064, 9073741824],
  ],
);
assert.equal(workspace.snapshot.allocations.length, 0);
console.log(compareDiagnosis(failed, ready));
const cpu = fixture();
cpu.run("config set gpuLayers 0");
cpu.act({ type: "DISCONNECT_DEVICES", target: "has-gpu" });
cpu.run("simulate");
const [record] = cpu.workspace.diagnoses;
assert.equal(record.status, "ready");
assert.match(poolStatus(record.accounts[0], record.storageUnknown), /未挂载/);
console.log(modelOptions(workspaceModels).map((m) => [m.id, m.label]));

const direct = fixture();
direct.act({ type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 2 ** 32 } });
direct.run("config set context 8192");
direct.run("simulate");
direct.run("llama-server --model /models/gqa.gguf -c 4096 --gpu-layers 0");
const history = direct.workspace.diagnoses;
assert.deepEqual(
  history.map((r) => [r.serial, r.events.at(-1)?.id, r.events.at(-1)?.type]),
  [
    [1, 6, "GPU_MEMORY_EXCEEDED"],
    [2, 6, "SYSTEM_MEMORY_EXCEEDED"],
  ],
);
console.log(history.map((r) => [r.serial, r.events.at(-1)]));
direct.act({ type: "DISCONNECT_DEVICES", target: "has-gpu" });
direct.act({
  type: "CONNECT_DEVICES",
  connection: { id: "new-gpu", kind: "CONTAINS", from: "host", to: "gpu" },
});
direct.run("simulate");
const [before, after] = direct.workspace.diagnoses;
const comparison = compareDiagnosis(before, after);
assert.equal(comparison.differences[0].delta, null);
assert.equal(comparison.differences[1].delta, 0);
console.log(comparison);
